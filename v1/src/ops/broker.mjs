/**
 * Credential broker for Neon 1.0: a session USES a secret by NAME and never has to hold it.
 *
 * The owner writes a registry (config/credentials.json: pointers only, never values). A session asks for a credential
 * by name; the broker resolves the value itself, puts it in the environment of ONE allow-listed command (or the
 * Authorization header of one API call), and blanks the value (and its obvious re-spellings) from what comes back.
 * This is a guard against accidents and leaks into transcripts, not a sandbox: a session runs as the same OS user.
 *
 * Registry entry (command credential):
 *   "railway-app": {
 *     "description": "...", "projects": ["my-app"],                 // projects that may use it (omit = every project)
 *     "cwd": "~/my-app",                                            // fixed folder (omit = the caller names one under ~)
 *     "confirm": true,                                              // act-tier commands wait for the owner's tap (default false)
 *     "env": { "RAILWAY_TOKEN": "store:railway-app-token" },        // store:NAME | file:PATH | envfile:PATH#KEY | railway:PROJ/ENV/SVC#VAR-or-{template}
 *     "set": { "GIT_CONFIG_COUNT": "1" },                           // constant, non-secret environment
 *     "subst": { "@db": "DATABASE_URL" },                           // an argument replaced by an env value at run time
 *     "tunnel": { "environment": ID, "service": ID, "port": 5432 }, // open a temporary Railway TCP proxy around one command
 *     "commands": [ { "run": ["railway","status"], "tier": "read", "flags": ["--json"], "valueFlags": ["-e"], "positional": 0 } ]
 *   }
 * API credential: "railway-api": { "env": { "TOKEN": "store:railway" }, "api": { "kind": "graphql", "url": "https://...", "tokenEnv": "TOKEN" } }
 *
 * A rule matches by argv prefix (`run`). After it only the listed `flags` may follow; `valueFlags` take one plain value
 * (checked against `valueRe[flag]` when given); `textFlags` take free text checked against `textDeny`; `positional` is how many
 * bare words (default 0) matching `positionalRe`; `anyArgs: true` allows any words after the prefix (act tier only);
 * `pin: [{file, sha256}]` means the file must hash exactly to that. `tier` "read" runs; "act" (default) runs too unless the
 * credential or rule says `confirm: true`, in which case the owner approves each one first. Anything the rules do not name is refused.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { connect as netConnect } from 'node:net';

const bad = (m) => Object.assign(new Error(m), { tool: true });
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DEVICE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ENV = /^[A-Z_][A-Z0-9_]{0,63}$/;
const SUBST = /^@[a-z][a-z0-9_]{0,19}$/;
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._:@,+=-]{0,199}$/; // a flag value or bare word: no path separator, never starts with - or +
const SOURCE = /^(file|envfile|railway|store):(.+)$/s;
const TUNNEL_ID = /^[0-9a-f-]{36}$/;
const ANY_HEAD = /^(?:[A-Za-z0-9_][A-Za-z0-9._+-]{0,99}|\/[A-Za-z0-9._+/-]{1,200})$/;
const ANY_WORD_MAX = 2000;
const MAX_OUT = 60000;
const TUNNEL_TRIES = 40, TUNNEL_POLL_MS = 3000, TUNNEL_SETTLE_MS = 2000;

const defaultConnect = (host, port) => new Promise((resolve, reject) => {
  const s = netConnect({ host, port, timeout: 4000 });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('timeout', () => { s.destroy(); reject(new Error('timeout')); });
  s.once('error', (e) => { s.destroy(); reject(e); });
});

/** Blank every resolved value (and the obvious re-spellings of it) from text. */
export function scrub(text, values) {
  let t = String(text ?? '');
  const forms = new Set();
  for (const v of values ?? []) {
    if (typeof v !== 'string' || v.length < 6) continue;
    forms.add(v);
    forms.add(encodeURIComponent(v));
    forms.add(JSON.stringify(v).slice(1, -1));
    forms.add(Buffer.from(v).toString('base64'));
    try {
      const u = new URL(v);
      for (const p of [u.password, u.username]) {
        if (p && p.length >= 6) { forms.add(p); try { forms.add(decodeURIComponent(p)); } catch { /* not encoded */ } }
      }
    } catch { /* not a URL */ }
  }
  for (const f of [...forms].filter((x) => x.length >= 6).sort((a, b) => b.length - a.length)) t = t.split(f).join('***');
  return t;
}

/**
 * Railway GraphQL gate: reads run, mutations are act tier, anything that can return a secret value is refused.
 * Only names outside parentheses can bring data back. Inside them are arguments, variable types and input values,
 * which only send data, so `$input: VariableUpsertInput!` is fine. The text is read in one pass, as the server reads
 * it: a comment ends at \n or \r, and neither a comment nor a string can open the other. Anything unknown is refused.
 */
const VARIABLE_MUTATIONS = new Set(['variableupsert', 'variablecollectionupsert', 'variabledelete']);
const SECRET_NAME = /variable|token|secret|credential|password|privatekey/i;
// skipped | string | name | punctuation and number characters
const GQL_TOKEN = /([ \t\r\n,\uFEFF]+|#[^\r\n]*)|("""(?:\\"""|(?!""")[\s\S])*"""|(?!""")"(?:\\[^\r\n]|[^"\\\r\n])*")|([A-Za-z_][A-Za-z0-9_]*)|([!$&()\-+.:=@[\]{|}0-9])/y;
function graphqlNames(query) {
  const names = [];
  let depth = 0, first = null;
  for (let at = 0; at < query.length; at = GQL_TOKEN.lastIndex) {
    GQL_TOKEN.lastIndex = at;
    const m = GQL_TOKEN.exec(query);
    if (!m) return null;
    if (m[1]) continue;
    first ??= m[3] ?? m[4] ?? '"';
    if (m[3]) names.push({ name: m[3], inside: depth > 0 });
    else if (m[4] === '(') depth += 1;
    else if (m[4] === ')' && --depth < 0) return null;
  }
  return depth ? null : { names, first };
}
export function classifyGraphql(query) {
  if (typeof query !== 'string' || !query.trim() || query.length > 20000) return { ok: false, why: 'the query must be 1 to 20000 characters of GraphQL' };
  const doc = graphqlNames(query);
  if (!doc || !['{', 'query', 'mutation', 'fragment'].includes(doc.first)) return { ok: false, why: 'that is not a query or mutation' };
  if (doc.names.some((n) => n.name === 'subscription')) return { ok: false, why: 'subscriptions are not supported' };
  const sensitive = doc.names.find((n) => !n.inside && SECRET_NAME.test(n.name) && !VARIABLE_MUTATIONS.has(n.name.toLowerCase()));
  if (sensitive) return { ok: false, why: `${sensitive.name} can return secret values (variables, tokens, credentials), so it is never read through a session; the owner reads those themselves` };
  return { ok: true, tier: doc.names.some((n) => n.name === 'mutation') ? 'act' : 'read' };
}

/** Split ONE plain command into words: quotes group, but no pipes, redirects, expansion or chaining. */
export function tokenize(line) {
  const s = String(line ?? '');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s)) return { ok: false, reason: 'control characters' };
  const out = []; let cur = null, q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur ??= ''; continue; }
    if (/\s/.test(ch)) { if (cur !== null) { out.push(cur); cur = null; } continue; }
    if (/[|&;<>$`(){}*?!\\]/.test(ch)) return { ok: false, reason: `"${ch}" is not allowed outside quotes` };
    cur = (cur ?? '') + ch;
  }
  if (q) return { ok: false, reason: 'unclosed quote' };
  if (cur !== null) out.push(cur);
  return { ok: true, tokens: out };
}

export function createBroker({
  file,
  tokenStore = null,
  home = os.homedir(),
  dataDir,
  approvals = null,
  nodeHub = null,
  fetchImpl = (...a) => fetch(...a),
  now = () => Date.now(),
  connectImpl = defaultConnect,
  sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)),
  approvalWaitMs = 100_000,
  extraPath = [],
}) {
  const untilde = (p) => (p === '~' ? home : String(p).startsWith('~/') ? `${home}/${String(p).slice(2)}` : String(p));
  const lines = (x) => (Array.isArray(x) ? x : []);
  const stateDir = dataDir ? path.join(dataDir, 'ops') : null;
  const auditFile = stateDir ? path.join(stateDir, 'audit.jsonl') : null;
  const stateFile = stateDir ? path.join(stateDir, 'tunnels.json') : null;
  const spawnPath = [...extraPath, `${home}/.local/bin`, '/usr/local/bin', '/usr/bin', '/bin'].join(':');

  // ---- registry (re-read when the file changes; a bad entry is reported, it does not take the others down)
  function validate(name, e) {
    if (!NAME.test(name)) throw new Error('the name must be lowercase letters, digits and hyphens');
    if (!e || typeof e !== 'object') throw new Error('not an object');
    const env = e.env ?? {};
    for (const [k, v] of Object.entries(env)) {
      if (!ENV.test(k)) throw new Error(`env name ${k} is not valid`);
      if (typeof v !== 'string' || !SOURCE.test(v)) throw new Error(`env ${k}: source must start with store:NAME, file:PATH, envfile:PATH#KEY or railway:`);
      if (v.startsWith('envfile:') && !v.includes('#')) throw new Error(`env ${k}: envfile needs PATH#KEY`);
    }
    for (const [k, v] of Object.entries(e.set ?? {})) if (!ENV.test(k) || typeof v !== 'string') throw new Error(`set ${k} is not valid`);
    for (const [k, v] of Object.entries(e.subst ?? {})) if (!SUBST.test(k) || !own(env, v)) throw new Error(`subst ${k} must name an env entry`);
    const projects = e.projects == null ? null : lines(e.projects).map(String);
    const device = e.device == null ? null : String(e.device);
    if (device !== null && !DEVICE.test(device)) throw new Error('device must be a paired node id (lowercase letters, digits, hyphens, underscores)');
    const out = { name, description: String(e.description ?? ''), env, set: e.set ?? {}, subst: e.subst ?? {}, cwd: e.cwd ?? null, projects, confirm: e.confirm === true, device, deviceHome: null };
    if (e.api) {
      if (e.api.kind !== 'graphql' || !/^https:\/\//.test(e.api.url ?? '') || !own(env, e.api.tokenEnv)) throw new Error('api needs kind "graphql", an https url and a tokenEnv that names an env entry');
      return { ...out, api: { kind: 'graphql', url: e.api.url, tokenEnv: e.api.tokenEnv } };
    }
    if (device) {
      const h = e.deviceHome;
      if (typeof h !== 'string' || !/^\/[A-Za-z0-9._/-]{0,200}$/.test(h) || h.split('/').includes('..')) {
        throw new Error(`it runs on "${device}", so say that machine's home folder, like "deviceHome": "/home/you"`);
      }
      out.deviceHome = h.replace(/\/+$/, '') || '/';
    }
    if (!lines(e.commands).length) throw new Error('needs "commands" or "api"');
    out.tunnel = null;
    if (e.tunnel != null) {
      const t = e.tunnel;
      if (typeof t !== 'object' || Array.isArray(t) || !TUNNEL_ID.test(t.environment ?? '') || !TUNNEL_ID.test(t.service ?? '') || !Number.isInteger(t.port) || t.port < 1 || t.port > 65535) throw new Error('tunnel needs {environment: ID, service: ID, port: number}');
      const same = Object.values(env).some((v) => { const m = /^railway:([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})#/.exec(v); return m && m[2] === t.environment && m[3] === t.service; });
      if (!same) throw new Error('tunnel must be for the same environment and service that a railway: source in this entry reads');
      out.tunnel = { environment: t.environment, service: t.service, port: t.port };
    }
    out.commands = e.commands.map((r, i) => {
      if (!Array.isArray(r.run) || !r.run.length || !r.run.every((x) => typeof x === 'string' && /^@?[A-Za-z0-9._/-]+$/.test(x) && !x.startsWith('/') && !x.includes('..'))) throw new Error(`commands[${i}].run must be a list of plain words`);
      const tier = r.tier ?? 'act';
      if (tier !== 'read' && tier !== 'act') throw new Error(`commands[${i}].tier is read or act`);
      const anyArgs = r.anyArgs === true;
      if (anyArgs) {
        if (tier !== 'act') throw new Error(`commands[${i}].anyArgs needs tier "act"`);
        if (lines(r.pin).length || lines(r.flags).length || lines(r.valueFlags).length || lines(r.textFlags).length || r.positional || r.positionalRe) throw new Error(`commands[${i}].anyArgs takes any words after "run", so it has no flags, positional or pin`);
        if (Object.keys(e.subst ?? {}).length) throw new Error(`commands[${i}].anyArgs cannot be used in an entry with "subst"`);
      }
      const valueRe = Object.create(null);
      for (const [f, re] of Object.entries(r.valueRe ?? {})) valueRe[f] = new RegExp(re);
      const pin = lines(r.pin).map((x) => {
        if (typeof x?.file !== 'string' || !/^[A-Za-z0-9._/-]{1,120}$/.test(x.file) || x.file.startsWith('/') || x.file.includes('..') || !/^[0-9a-f]{64}$/.test(x.sha256 ?? '')) throw new Error(`commands[${i}].pin needs {file: relative path, sha256: 64 hex}`);
        return { file: x.file, sha256: x.sha256 };
      });
      return {
        anyArgs, valueRe, pin, tier, run: r.run, cwd: r.cwd ?? null, note: String(r.note ?? '').slice(0, 300),
        confirm: typeof r.confirm === 'boolean' ? r.confirm : null,
        flags: lines(r.flags), valueFlags: lines(r.valueFlags), textFlags: lines(r.textFlags),
        positional: Math.min(Math.max(Number(r.positional) || 0, 0), 3),
        positionalRe: r.positionalRe ? new RegExp(r.positionalRe) : PLAIN,
        textDeny: r.textDeny ? new RegExp(r.textDeny, 'i') : null,
        textMax: Math.min(Math.max(Number(r.textMax) || 2000, 1), 8000),
      };
    });
    return out;
  }
  let cache = { stamp: null, creds: Object.create(null), problems: [] };
  function registry() {
    if (!fs.existsSync(file)) return { creds: Object.create(null), problems: [] };
    const st = fs.statSync(file), stamp = `${st.mtimeMs}:${st.size}`;
    // the permission check runs every time: a chmod does not change mtime or size, so the cache must not hide it
    if (!(st.mode & 0o022) && cache.stamp === stamp) return cache;
    if (st.mode & 0o022) return { creds: Object.create(null), problems: [`${file} must not be writable by group or others (chmod 600); every credential is switched off until it is`] };
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { creds: Object.create(null), problems: [`credentials.json is not valid JSON: ${e.message}`] }; }
    if (raw && typeof raw === 'object' && raw.credentials && typeof raw.credentials === 'object') raw = raw.credentials;
    const creds = Object.create(null), problems = [];
    for (const [name, e] of Object.entries(raw || {})) { try { creds[name] = validate(name, e); } catch (err) { problems.push(`${name}: ${err.message}`); } }
    return (cache = { stamp, creds, problems });
  }
  const allowedIn = (c, project) => !c.projects || (project && c.projects.includes(project));

  // ---- where values come from
  async function railwayGql(query, variables, extra = []) {
    const a = registry().creds['railway-api'];
    if (!a?.api) throw bad('the Railway API credential ("railway-api") is not set up, so this cannot be read');
    const token = await source(a.env[a.api.tokenEnv], []);
    let r;
    try {
      r = await fetchImpl(a.api.url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, ...(variables ? { variables } : {}) }), signal: AbortSignal.timeout(30000) });
    } catch { throw bad('the Railway API did not answer'); }
    const body = await r.json().catch(() => null), msg = String(body?.errors?.[0]?.message ?? '');
    if (!r.ok || !body || body.errors?.length || !body.data) {
      throw Object.assign(bad(`Railway refused the request${msg ? ` (${scrub(msg, [token, ...extra]).slice(0, 100)})` : ''}`), { notFound: /not found|does not exist/i.test(msg) });
    }
    return body.data;
  }
  async function source(spec, side = [], extra = null) {
    const [, kind, rest] = SOURCE.exec(spec);
    if (kind === 'store') {
      const v = tokenStore?.get(rest);
      if (!v) throw bad(`the token "${rest}" has not been saved yet: add it in Settings > Tokens`);
      return v;
    }
    if (kind === 'railway') {
      const hash = rest.indexOf('#'), [pr, en, sv] = rest.slice(0, hash).split('/'), tpl = rest.slice(hash + 1);
      const data = await railwayGql('query($p:String!,$e:String!,$s:String!){variables(projectId:$p,environmentId:$e,serviceId:$s)}', { p: pr, e: en, s: sv });
      const vars = data.variables;
      if (!vars || typeof vars !== 'object') throw bad("Railway did not return that service's variables");
      for (const [k, v] of Object.entries(vars)) if (/pass|secret|token|key|url/i.test(k) && typeof v === 'string' && v) side.push(v); // scrub whatever else came back too
      const fill = (n, enc) => {
        const v = extra && own(extra, n) ? extra[n] : vars[n];
        if (typeof v !== 'string' || !v) throw bad(`Railway has no variable ${n} on that service`);
        return enc ? encodeURIComponent(v) : v;
      };
      return /^[A-Z_][A-Z0-9_]*$/.test(tpl) ? fill(tpl, false) : tpl.replace(/\{([A-Z_][A-Z0-9_]*)(\|url)?\}/g, (_m, n, e) => fill(n, !!e));
    }
    if (kind === 'file') {
      const p = untilde(rest), st = fs.statSync(p);
      if (!st.isFile() || st.size > 8192) throw new Error('not a small file');
      return fs.readFileSync(p, 'utf8').trim();
    }
    const [p, key] = rest.split('#');
    const m = fs.readFileSync(untilde(p), 'utf8').match(new RegExp(`^(?:export\\s+)?${key.replace(/[^A-Za-z0-9_]/g, '')}=(.*)$`, 'm'));
    if (!m) throw new Error('key not in file');
    return m[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  async function resolveEnv(c, extra = null) {
    const env = {}, values = [];
    for (const [k, spec] of Object.entries(c.env)) {
      let v;
      try { v = await source(spec, values, extra); } catch (e) { throw e.tool ? e : bad(`credential "${c.name}": could not read the value for ${k} (${spec.split(':')[0]} source)`); }
      if (!v) throw bad(`credential "${c.name}": the value for ${k} is empty`);
      env[k] = v; values.push(v);
    }
    return { env, values };
  }

  // ---- matching one command against the rules
  function matchRule(rule, rest, c) {
    const plain = []; let positional = 0;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (own(c.subst, a)) { plain.push(a); continue; }
      if (a === '--') return { why: '"--" is not allowed' };
      if (a.startsWith('-')) {
        const eq = a.startsWith('--') ? a.indexOf('=') : -1, f = eq > 0 ? a.slice(0, eq) : a;
        let v = eq > 0 ? a.slice(eq + 1) : undefined;
        if (rule.flags.includes(f) && v === undefined) { plain.push(f); continue; }
        if (rule.valueFlags.includes(f)) {
          if (v === undefined) v = rest[++i];
          if (v !== undefined && rule.valueRe[f] && !rule.valueRe[f].test(v)) return { why: `${f} must look like ${rule.valueRe[f]}` };
          if (v === undefined || !PLAIN.test(v)) return { why: `${f} needs a plain value (letters, digits and . _ : @ , + = -)` };
          continue;
        }
        if (rule.textFlags.includes(f)) {
          if (v === undefined) v = rest[++i];
          if (typeof v !== 'string' || !v.length || v.length > rule.textMax || /\u0000/.test(v)) return { why: `${f} needs text of 1 to ${rule.textMax} characters` };
          if (rule.textDeny?.test(v)) return { why: `${f} text contains something this credential never allows` };
          continue;
        }
        return { why: `the flag ${f} is not allowed here` };
      }
      if (++positional > rule.positional) return { why: `unexpected argument "${a.slice(0, 40)}"` };
      if (!rule.positionalRe.test(a)) return { why: `argument "${a.slice(0, 40)}" is not in an allowed form` };
      plain.push(a);
    }
    return { ok: true, plain };
  }
  function matchAny(rest) {
    if (!rest.length) return { why: 'say the command that follows it' };
    if (!ANY_HEAD.test(rest[0])) return { why: `the command must start with a program name or an absolute path, not "${rest[0].slice(0, 40)}"` };
    if (rest.some((a) => a.length > ANY_WORD_MAX || /[\u0000-\u001f\u007f]/.test(a))) return { why: `each word must be plain text of at most ${ANY_WORD_MAX} characters` };
    return { ok: true };
  }
  const describeRule = (r) => {
    const parts = [...r.flags, ...r.valueFlags.map((f) => `${f} <v>`), ...r.textFlags.map((f) => `${f} <text>`)];
    const base = r.anyArgs ? `${r.run.join(' ')} <any command>` : `${r.run.join(' ')}${parts.length ? ` [${parts.join(' ')}]` : ''}${r.positional ? ` (+${r.positional} arg)` : ''}`;
    return `${base}${r.tier === 'read' ? '' : ' (changes things)'}${r.note ? ` - ${r.note}` : ''}`;
  };

  function folder(c, ruleCwd, cwd) {
    const h = c.deviceHome ?? home;
    const expand = (p) => (p === '~' ? h : String(p).startsWith('~/') ? `${h}/${String(p).slice(2)}` : String(p));
    let dir;
    const fixed = ruleCwd ?? c.cwd;
    if (fixed) {
      dir = path.posix.normalize(expand(fixed));
      if (cwd && path.posix.normalize(expand(cwd)) !== dir) throw bad(`"${c.name}" always runs in ${fixed}; leave cwd out`);
    } else {
      if (!cwd) throw bad('say which folder to run in (cwd: a project folder inside the home folder)');
      dir = path.posix.normalize(expand(cwd));
      const rel = dir.startsWith(`${h}/`) ? dir.slice(h.length + 1).split('/') : null;
      if (!rel || rel.some((s) => !s || s.startsWith('.'))) throw bad('cwd must be a normal (not hidden) folder inside the home folder');
    }
    if (!c.device && (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())) throw bad(`there is no folder ${dir.replace(home, '~')}`);
    return dir;
  }
  function verifyPins(rule, dir) {
    for (const { file: f, sha256 } of rule.pin) {
      let real, base;
      try { base = fs.realpathSync(dir); real = fs.realpathSync(path.posix.join(dir, f)); } catch { throw bad(`${f} does not exist in ${dir.replace(home, '~')}`); }
      if (!real.startsWith(`${base}/`)) throw bad(`${f} points outside its folder`);
      const st = fs.statSync(real);
      if (!st.isFile() || st.size > 1_000_000) throw bad(`${f} is not a small file`);
      if (crypto.createHash('sha256').update(fs.readFileSync(real)).digest('hex') !== sha256) {
        throw bad(`${f} has changed since the owner pinned it: this credential only runs the exact file they reviewed (re-pin with sha256sum ${f})`);
      }
    }
  }

  // ---- the on-demand database tunnel: a Railway TCP proxy opened around one command, then deleted
  const tunnels = new Map();
  const readState = () => { try { const o = JSON.parse(fs.readFileSync(stateFile, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
  const writeState = (o) => { if (!stateFile) return; fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(o), { mode: 0o600 }); };
  const heldIds = () => new Set([...tunnels.values()].map((t) => t.id).filter(Boolean));
  const leftoverIds = () => Object.keys(readState()).filter((id) => !heldIds().has(id));
  async function deleteProxy(id) {
    if (!TUNNEL_ID.test(id)) return false;
    for (let i = 0; i < 3; i++) {
      let gone = false;
      try { await railwayGql(`mutation { tcpProxyDelete(id:"${id}") }`); gone = true; } catch (e) { gone = e.notFound === true; }
      if (gone) { try { const o = readState(); delete o[id]; writeState(o); } catch { /* a stale line is harmless */ } return true; }
      if (i < 2) await sleepImpl(2000);
    }
    return false;
  }
  async function sweepTunnels() {
    let closed = 0, left = 0;
    for (const id of leftoverIds()) {
      if (!TUNNEL_ID.test(id)) { try { const o = readState(); delete o[id]; writeState(o); } catch { /* ignore */ } continue; }
      if (await deleteProxy(id)) closed++; else left++;
    }
    return { closed, left };
  }
  async function bringUp(t) {
    await sweepTunnels();
    const find = `{ tcpProxies(environmentId:"${t.environment}", serviceId:"${t.service}") { id domain proxyPort } }`;
    let px = ((await railwayGql(find)).tcpProxies ?? []).find((x) => x?.domain && x?.proxyPort), made = null;
    if (!px) {
      const r = (await railwayGql(`mutation { tcpProxyCreate(input:{environmentId:"${t.environment}", serviceId:"${t.service}", applicationPort:${t.port}}) { id domain proxyPort } }`)).tcpProxyCreate;
      if (!r?.id || !TUNNEL_ID.test(r.id)) throw bad('Railway did not return the tunnel it was asked to open');
      made = r.id; px = r;
      try { const o = readState(); o[made] = { at: now() }; writeState(o); } catch { await deleteProxy(made); throw bad('could not record the tunnel it opened (so it closed it again)'); }
    }
    try {
      let reached = false;
      for (let i = 0; i < TUNNEL_TRIES && !reached; i++) {
        if (!px.domain || !px.proxyPort) px = ((await railwayGql(find)).tcpProxies ?? []).find((x) => x?.id === made) ?? px;
        if (px.domain && px.proxyPort) { try { await connectImpl(px.domain, Number(px.proxyPort)); reached = true; } catch { /* not up yet */ } }
        if (!reached) await sleepImpl(TUNNEL_POLL_MS);
      }
      if (!reached) throw bad(`the database tunnel did not become reachable in time${made ? ' (it was closed again)' : ''}; try again in a minute`);
      if (made) await sleepImpl(TUNNEL_SETTLE_MS);
    } catch (err) { if (made) await deleteProxy(made); throw err; }
    return { id: made, domain: String(px.domain), port: String(px.proxyPort) };
  }
  async function openTunnel(t) {
    const key = `${t.environment}/${t.service}/${t.port}`;
    let e;
    for (;;) { e = tunnels.get(key); if (e?.closing) { await e.closing; continue; } break; }
    if (!e) {
      e = { users: 0, id: null, ready: null, closing: null };
      e.ready = bringUp(t).then((info) => { e.id = info.id; return info; }, (err) => { if (tunnels.get(key) === e) tunnels.delete(key); throw err; });
      tunnels.set(key, e);
    }
    e.users++;
    let info;
    try { info = await e.ready; } catch (err) { e.users--; throw err; }
    let done = false;
    const release = async () => {
      if (done) return { closed: true }; done = true;
      if (--e.users > 0) return { closed: true };
      if (!e.id) { tunnels.delete(key); return { closed: true }; }
      e.closing = deleteProxy(e.id);
      const closed = await e.closing; tunnels.delete(key);
      return { closed };
    };
    return { vars: { RAILWAY_TCP_PROXY_DOMAIN: info.domain, RAILWAY_TCP_PROXY_PORT: info.port }, domain: info.domain, release };
  }

  // ---- running things
  function runProcess(argv, { env, cwd, timeout }) {
    return new Promise((resolve) => {
      let out = '', err = '', done = false;
      const p = spawn(argv[0], argv.slice(1), { cwd, env: { PATH: spawnPath, HOME: home, LANG: 'C.UTF-8', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      const finish = (r) => { if (!done) { done = true; clearTimeout(t); resolve(r); } };
      const t = setTimeout(() => { p.kill('SIGKILL'); finish({ code: null, stdout: out, stderr: `${err}\n[timed out after ${Math.round(timeout / 1000)}s]` }); }, timeout);
      p.stdout.on('data', (d) => { if (out.length < 2_000_000) out += d; });
      p.stderr.on('data', (d) => { if (err.length < 2_000_000) err += d; });
      p.on('error', (e) => finish({ code: null, stdout: out, stderr: `${err}\n[could not start ${argv[0]}: ${e.code || e.message}]` }));
      p.on('close', (code) => finish({ code, stdout: out, stderr: err }));
    });
  }
  const cut = (text) => (text.length > MAX_OUT ? `${text.slice(0, MAX_OUT)}\n… output cut at ${MAX_OUT} characters` : text);
  function audit(rec) {
    if (!auditFile) return;
    try { fs.mkdirSync(stateDir, { recursive: true }); fs.appendFileSync(auditFile, `${JSON.stringify({ ts: new Date(now()).toISOString(), ...rec })}\n`, { mode: 0o600 }); } catch { /* the audit must never break a run */ }
  }
  const keyOf = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

  /** Validate one command without touching any secret. Throws a plain explanation when refused. */
  function prepare({ credential, argv, command, cwd, project }) {
    const c = registry().creds[credential];
    if (!c || !allowedIn(c, project)) throw bad(`there is no credential "${credential}" for this project. Call list_credentials to see what is set up.`);
    if (c.api) throw bad(`"${credential}" is an API credential; use the railway_api tool instead of run_command`);
    let words = argv;
    if (!Array.isArray(words)) {
      const t = tokenize(command);
      if (!t.ok) throw bad(`with a credential, write ONE plain command: no pipes, ; && ||, redirects, $variables, globs or backticks (${t.reason})`);
      words = t.tokens;
    }
    if (!words.length || words.length > 40 || words.some((w) => typeof w !== 'string')) throw bad('the command must have 1 to 40 words');
    const rule = [...c.commands].sort((x, y) => y.run.length - x.run.length).find((r) => r.run.every((w, i) => words[i] === w));
    if (!rule) throw bad(`"${words.slice(0, 3).join(' ')}" is not something credential "${credential}" may run. Allowed: ${c.commands.map((r) => r.run.join(' ')).join('; ')}`);
    const m = rule.anyArgs ? matchAny(words.slice(rule.run.length)) : matchRule(rule, words.slice(rule.run.length), c);
    if (!m.ok) throw bad(`${m.why}. "${rule.run.join(' ')}" accepts: ${describeRule(rule)}`);
    const dir = folder(c, rule.cwd, cwd);
    verifyPins(rule, dir);
    const confirm = rule.tier === 'act' && (rule.confirm ?? c.confirm);
    return { kind: 'command', credential, tier: rule.tier, confirm, argv: words, dir, cred: c, rule, note: rule.note, summary: `${credential}: ${words.join(' ')}`, key: keyOf('cmd', credential, words, dir) };
  }
  async function execPrepared(p, { timeout = 120_000 } = {}) {
    verifyPins(p.rule, p.dir); // an approval waits, and a file can change meanwhile
    const tun = p.cred.tunnel ? await openTunnel(p.cred.tunnel) : null;
    let r, values, t0, tunnelClosed = true;
    try {
      let env;
      ({ env, values } = await resolveEnv(p.cred, tun?.vars));
      if (tun) values.push(tun.domain);
      const argv = p.argv.map((a) => (own(p.cred.subst, a) ? env[p.cred.subst[a]] : a));
      t0 = now();
      if (p.cred.device) {
        if (!nodeHub) throw bad(`credential "${p.cred.name}" runs on device "${p.cred.device}", but device dispatch is not available`);
        try {
          const raw = await nodeHub.call(
            p.cred.device,
            'run_argv',
            { argv, env: { ...p.cred.set, ...env }, cwd: p.dir, timeout: Math.ceil(timeout / 1000) },
            { timeoutMs: timeout + 10_000 },
          );
          r = raw && typeof raw === 'object' ? raw : { code: 1, stdout: '', stderr: '' };
        } catch (e) {
          throw bad(scrub(String(e?.message || `device "${p.cred.device}" failed`), values));
        }
      } else {
        r = await runProcess(argv, { env: { ...p.cred.set, ...env }, cwd: p.dir, timeout });
      }
    } finally {
      if (tun) tunnelClosed = (await tun.release().catch(() => ({ closed: false }))).closed && !leftoverIds().length;
    }
    const text = scrub(`${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`, values);
    const warn = tunnelClosed ? '' : '\n[WARNING: the temporary database tunnel could not be confirmed closed. It is retried on the next live command and at startup; tell the owner so they can check the Postgres service in Railway.]';
    return { ok: r.code === 0, code: r.code, text: cut(text) + warn, ms: now() - t0 };
  }

  function prepareGraphql({ query, variables, credential = 'railway-api', project }) {
    const c = registry().creds[credential];
    if (!c?.api || !allowedIn(c, project)) throw bad(`there is no API credential "${credential}" for this project`);
    const g = classifyGraphql(query);
    if (!g.ok) throw bad(`refused: ${g.why}`);
    if (variables !== undefined && (typeof variables !== 'object' || variables === null || Array.isArray(variables) || JSON.stringify(variables).length > 8000)) throw bad('variables must be a small JSON object');
    const confirm = g.tier === 'act' && c.confirm;
    const oneLine = query.replace(/\s+/g, ' ').trim();
    return { kind: 'api', credential, tier: g.tier, confirm, query, variables, cred: c, summary: `${credential} API: ${oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine}`, key: keyOf('api', credential, query, variables ?? null) };
  }
  async function execGraphql(p) {
    const { env, values } = await resolveEnv(p.cred);
    const t0 = now(); let r;
    try {
      r = await fetchImpl(p.cred.api.url, { method: 'POST', headers: { authorization: `Bearer ${env[p.cred.api.tokenEnv]}`, 'content-type': 'application/json' }, body: JSON.stringify({ query: p.query, ...(p.variables ? { variables: p.variables } : {}) }), signal: AbortSignal.timeout(30000) });
    } catch (e) { throw bad(`the API did not answer (${scrub(String(e.message), values).slice(0, 100)})`); }
    const body = scrub(await r.text(), values);
    return { ok: r.ok, code: r.status, text: cut(body), ms: now() - t0 };
  }

  /**
   * Gate + run. A confirm-tier action waits (up to approvalWaitMs) for the owner's tap; if it is still pending the
   * result says so and the session calls again with the approval id. Never throws for "waiting"/"denied".
   */
  async function dispatch(p, { approval = null, scope = null, project = null, timeout } = {}) {
    const run = () => (p.kind === 'api' ? execGraphql(p) : execPrepared(p, { timeout }));
    const record = (outcome, extra = {}) => audit({ scope, project, kind: p.kind, credential: p.credential, summary: p.summary, tier: p.tier, outcome, ...extra });
    if (p.confirm) {
      if (!approvals) throw bad('this action needs the owner to approve it, but approvals are not enabled');
      let item = approval ? approvals.get(approval) : null;
      if (approval && (!item || item.key !== p.key)) throw bad('that approval id does not belong to this exact action; ask again without it');
      if (!item) item = approvals.request({ key: p.key, kind: p.kind, credential: p.credential, summary: p.summary, note: p.note ?? '', scope, project });
      if (item.status === 'pending') item = await approvals.wait(item.id, approvalWaitMs);
      if (item.status === 'pending') {
        record('waiting', { approval: item.id });
        return { state: 'waiting', approval: item.id, text: `Waiting for the owner to approve: ${p.summary}\nApproval id: ${item.id}. They approve it with one tap in the project chat. Tell them it is waiting, then call this tool again with approval: "${item.id}" to continue.` };
      }
      if (item.status === 'denied') { record('denied', { approval: item.id }); return { state: 'denied', text: `The owner denied: ${p.summary}. Do not retry it; ask what they want instead.` }; }
      if (!approvals.consume(item.id, p.key)) throw bad('that approval was already used or has expired; ask again');
    }
    let r;
    try { r = await run(); } catch (e) { record('error', { error: String(e.message).slice(0, 200) }); throw e; }
    record(r.ok ? 'ok' : 'failed', { code: r.code, ms: r.ms });
    return { state: 'ran', ...r };
  }

  return {
    problems: () => registry().problems,
    sweepTunnels,
    prepare, prepareGraphql, dispatch, tokenize,
    /** What a session may learn: names, what they are for, and the exact commands. Never a value or a source. */
    list(project) {
      const { creds, problems } = registry();
      const items = Object.values(creds).filter((c) => allowedIn(c, project)).map((c) => ({
        name: c.name,
        description: c.description + (c.tunnel ? ' (its database connection is opened only while a command runs, then closed)' : ''),
        kind: c.api ? 'api' : 'command',
        ...(c.device ? { device: c.device } : {}),
        folder: c.cwd ?? (c.api ? null : 'you choose (cwd)'),
        owner_approval: c.confirm ? 'every command that changes something waits for the owner to tap Approve' : 'none',
        commands: c.api ? ['use the railway_api tool (reads run; mutations follow the approval setting above)'] : c.commands.map(describeRule),
      }));
      return { items, problems };
    },
    /** For the system prompt: just the names usable in this project. */
    namesFor(project) { return Object.values(registry().creds).filter((c) => allowedIn(c, project)).map((c) => c.name); },
    /** Which saved-token names the registry asks for (names only), for a readiness view. */
    async readiness(name) {
      const c = registry().creds[name];
      if (!c) return { ok: false, missing: [`there is no credential "${name}"`] };
      const missing = [];
      for (const [k, spec] of Object.entries(c.env)) {
        const kind = spec.split(':')[0];
        if (kind === 'store') { if (!tokenStore?.get(spec.slice(6))) missing.push(`${k}: the token "${spec.slice(6)}" isn't saved yet (Settings > Tokens)`); continue; }
        if (kind === 'railway') { const api = registry().creds['railway-api']; if (!api?.api) missing.push(`${k}: the "railway-api" credential isn't set up`); continue; }
        try { if (!(await source(spec, []))) missing.push(`${k}: its ${kind} source is empty`); } catch { missing.push(`${k}: its ${kind} source can't be read`); }
      }
      return { ok: !missing.length, missing };
    },
  };
}
