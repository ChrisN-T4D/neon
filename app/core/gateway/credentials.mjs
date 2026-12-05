// The credential broker: lets an assistant USE a secret without ever READING it.
//
// The secret walls in policy.mjs stay exactly as they are (nobody reads a token file through the gateway). What this adds is a second door: the user
// writes a registry (~/.config/neon/credentials.json, mode 600, pointers only, no values), and an assistant asks for a credential by NAME.
// The shell then resolves the value itself, puts it in the environment of one allow-listed command (or in the Authorization header of one API
// call), and strips the exact value from whatever comes back. The assistant never sees the secret, and can only run the commands the registry names.
//
// A registry entry is either a command credential or an API credential:
//   "railway-shop": { "description": "...", "cwd": "~/workspace/shop",
//     "env":    { "RAILWAY_TOKEN": "file:~/workspace/shop/.railway-deploy/project-token" },   // where the value lives: store:NAME (pasted in Settings > Tokens) | file:PATH | envfile:PATH#KEY | bws:SECRET_KEY
//     "set":    { "GIT_CONFIG_COUNT": "1" },                                                // constant (non-secret) environment
//     "subst":  { "@db": "DATABASE_URL" },                                                  // an argument that is replaced by an env value at run time
//     "classes": ["cloud", "local"],
//     "commands": [ { "run": ["railway", "status"], "tier": "read", "flags": ["--json"], "valueFlags": ["-e"], "positional": 0 } ] }
//   "railway-api":   { "env": { "TOKEN": "store:railway" }, "api": { "kind": "graphql", "url": "https://...", "tokenEnv": "TOKEN" } }
//   A command that runs on another machine (a paired host node) names it and that machine's home folder, so "~" and the folder mean THAT machine's:
//   "host-shop": { "device": "myhost", "deviceHome": "/home/you", "cwd": "~/shop", "env": { ... }, "commands": [ ... ] }
//   The secret is still resolved here and sent for that one run. A folder on that machine is not looked for here (the node refuses to start a program
//   in a folder it does not have), but a `pin` or `reviewDir` script is still read and hashed HERE, so its folder must be visible to Neon at the same
//   path, read-only (on a side-by-side install, mount it in side-config/compose.local.yaml); a script this process cannot see never runs.
// `railway:PROJECT/ENV/SERVICE#VAR` (or a #template such as postgresql://{PGUSER|url}:{PGPASSWORD|url}@{HOST}:{PORT}/{DB}) is fetched from Railway by the shell with the
// railway-api credential, so a value the assistant may not read through railway_api can still be USED. A rule may also set `cwd` (its own folder), `note` (shown on
// the approval card), `valueRe` (a pattern per value flag) and `pin` ([{file, sha256}]): the file must hash to exactly that, checked when the command is
// validated and again just before it runs. Only the registry (which assistants cannot write) holds the hash, so a script an assistant edits stops running
// until the user has looked at it and pinned the new hash.
// A rule matches by argv prefix (`run`). After the prefix only the listed flags may follow; a flag in `valueFlags` takes one plain value (letters,
// digits and . _ : @ , + = -, so never a path); `textFlags` take free text checked against `textDeny`; `positional` is how many bare arguments
// (default 0) and `positionalRe` what they must look like. `tier` "read" runs directly, "act" (the default) shows the user an approval card first.
// Anything the rules do not name is refused, and approval never widens a rule: the command is validated again when it runs.
// `anyArgs: true` (tier "act" only) lets ANY words follow the prefix, for a credential whose every use the user reads on its card (sudo on a host:
// `"run": ["sudo", "-k", "-A"], "anyArgs": true`). The command after the prefix must start with a program name or absolute path (never an option or
// VAR=value the prefix program would take as its own, like sudo -E), every word is plain text, and the secret and student walls check every word.
//
// `tunnel: { "environment": ID, "service": ID, "port": 5432 }` on a command credential gives a database that has NO standing public proxy a way in: while ONE
// approved command runs, the shell opens a Railway TCP proxy to that service (unless it already has one), hands the proxy's host and port to the
// `railway:` template (RAILWAY_TCP_PROXY_DOMAIN / RAILWAY_TCP_PROXY_PORT), blanks the host from the output, and deletes the proxy afterwards. It only ever
// deletes a proxy it created itself, and records the id in tunnels.json (next to the registry) until it is gone, so a crash cannot leave one open
// unnoticed: sweepTunnels() closes leftovers at startup and before the next tunnel opens. The service must be the one a `railway:` source in the same entry reads.
import { readFileSync, writeFileSync, chmodSync, existsSync, statSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { connect as netConnect } from 'node:net';
import { posix } from 'node:path';
import { tokenize, policyHits } from '../policy/classify.mjs';
import { redact } from '../policy/policy.mjs';

const bad = (m) => Object.assign(new Error(m), { status: 400, tool: true });
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/, ENV = /^[A-Z_][A-Z0-9_]{0,63}$/, SUBST = /^@[a-z][a-z0-9_]{0,19}$/;
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._:@,+=-]{0,199}$/; // a flag value or bare argument: no path separator, never starts with - or +
const SOURCE = /^(file|envfile|bws|railway|store):(.+)$/s;
// railway:PROJECT/ENVIRONMENT/SERVICE#NAME  or  #template with {NAME} / {NAME|url} parts: the shell asks Railway for that service's variables itself
const RAILWAY_SPEC = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}#(?:[A-Z_][A-Z0-9_]*|[^\s#]*\{[A-Z_][A-Z0-9_]*(?:\|url)?\}[^\s#]*)$/;
const MAX_OUT = 60000, BWS_TTL = 10 * 60 * 1000;
const ANY_HEAD = /^(?:[A-Za-z0-9_][A-Za-z0-9._+-]{0,99}|\/[A-Za-z0-9._+\/-]{1,200})$/, ANY_WORD_MAX = 2000; // anyArgs: the first word is a program; no option, no VAR=value
const TUNNEL_ID = /^[0-9a-f-]{36}$/, TUNNEL_TRIES = 40, TUNNEL_POLL_MS = 3000, TUNNEL_SETTLE_MS = 2000; // 40 x 3s: Railway takes up to a minute or so to bring a proxy up
const defaultConnect = (host, port) => new Promise((resolve, reject) => {
  const s = netConnect({ host, port, timeout: 4000 });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('timeout', () => { s.destroy(); reject(new Error('timeout')); });
  s.once('error', (e) => { s.destroy(); reject(e); });
});
const own =(o, k) => Object.prototype.hasOwnProperty.call(o, k); // names come from the model: never resolve them through the prototype chain

// ---- secret values never leave: every value the shell resolved (and the obvious re-spellings of it) is blanked from output
export function scrub(text, values) {
  let t = String(text ?? '');
  const forms = new Set();
  for (const v of values ?? []) {
    if (typeof v !== 'string' || v.length < 6) continue;
    forms.add(v); forms.add(encodeURIComponent(v)); forms.add(JSON.stringify(v).slice(1, -1)); forms.add(Buffer.from(v).toString('base64'));
    try { const u = new URL(v); for (const p of [u.password, u.username]) if (p && p.length >= 6) { forms.add(p); try { forms.add(decodeURIComponent(p)); } catch { /* not encoded */ } } } catch { /* not a URL */ }
  }
  for (const f of [...forms].filter((x) => x.length >= 6).sort((a, b) => b.length - a.length)) t = t.split(f).join('***');
  return t;
}

// ---- the Railway GraphQL gate: reads run, mutations ask, and anything that can return a secret value is refused
const VARIABLE_MUTATIONS = new Set(['variableupsert', 'variablecollectionupsert', 'variabledelete']);
export function classifyGraphql(query) {
  if (typeof query !== 'string' || !query.trim() || query.length > 20000) return { ok: false, why: 'the query must be 1 to 20000 characters of GraphQL' };
  const doc = query.replace(/"""[\s\S]*?"""/g, '""').replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/#[^\n]*/g, ' ');
  if (!/^\s*(\{|query\b|mutation\b|fragment\b)/.test(doc)) return { ok: false, why: 'that is not a query or mutation' };
  if (/\bsubscription\b/.test(doc)) return { ok: false, why: 'subscriptions are not supported' };
  const sensitive = (doc.match(/[A-Za-z_]*(?:variable|token|secret|credential|password|privatekey)[A-Za-z_]*/gi) ?? []).filter((w) => !VARIABLE_MUTATIONS.has(w.toLowerCase()));
  if (sensitive.length) return { ok: false, why: `${sensitive[0]} can return secret values (variables, tokens, credentials), so it is never read through the assistant; the user reads those themselves` };
  return { ok: true, tier: /\bmutation\b/.test(doc) ? 'act' : 'read' };
}

// ---- review on the card: a one-off script the user READS in the approval card, instead of one they pinned beforehand.
// The card shows the whole file and its sha256; that hash is carried in the approval (reviewSha), checked again when the approval runs, and again
// just before the process starts (verifyPins), so only the bytes on the card can run. Because the user reads it on a phone, the file must be small and
// self-contained. reviewProblems is a TRIPWIRE for what a reviewed script has no business doing (network, child processes, dynamic code, writing files,
// requiring files nobody showed them). It is not a sandbox: a determined script could evade a text scan, so the card stays the real control.
export const REVIEW_MAX_BYTES = 12000, REVIEW_MAX_LINES = 400, REVIEW_MAX_LINE = 400;
const REVIEW_MODULES = new Set(['pg', 'fs', 'crypto', 'path', 'util', 'assert', 'buffer', 'zlib', 'node:fs', 'node:crypto', 'node:path', 'node:util', 'node:assert', 'node:buffer', 'node:zlib']);
const REVIEW_DENY = [
  [/\bimport\s*\(|^\s*import\s[^\n]*\sfrom\s|^\s*import\s*['"]/m, 'import (write require("pg") style CommonJS)'],
  [/\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(/, 'eval or Function'],
  [/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bnavigator\b/, 'network access'],
  [/\bglobalThis\b|\bglobal\s*[.[]|\bprocess\s*(?:\.\s*(?:binding|dlopen|mainModule|_linkedBinding|kill|chdir|reallyExit|abort)\b|\[)/, 'globalThis or process internals'],
  [/\bmodule\s*\.\s*(?:require|constructor|parent|children|paths)\b|\brequire\s*\.\s*(?:main|cache|resolve|extensions)\b|\bcreateRequire\b|\bconstructor\s*\.\s*constructor\b|__proto__/, 'a way around require'],
  [/\b(?:write|append)File(?:Sync)?\b|\bcreateWriteStream\b|\b(?:unlink|rmdir|rmSync|copyFile|chmod|chown|lchown|symlink|truncate|ftruncate|mkdtemp|mkdir|rename|utimes|futimes|fsync)(?:Sync)?\s*\(|\bfs\s*\.\s*(?:rm|cp|link|open|opendir)(?:Sync)?\b/, 'writing or changing files (the database is all a live script may write)'],
];
export function reviewProblems(text) {
  const out = [], bytes = Buffer.byteLength(text), lines = text.split('\n');
  if (!text.trim()) out.push('the file is empty');
  if (bytes > REVIEW_MAX_BYTES) out.push(`it is ${bytes} bytes; a script read on a card may be at most ${REVIEW_MAX_BYTES}`);
  if (lines.length > REVIEW_MAX_LINES) out.push(`it has ${lines.length} lines; at most ${REVIEW_MAX_LINES}`);
  if (lines.some((l) => l.length > REVIEW_MAX_LINE)) out.push(`a line is over ${REVIEW_MAX_LINE} characters (split it so it can be read)`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/.test(text)) out.push('it has control or non-text characters');
  // The scan reads the raw text, comments and strings included: stripping comments first would let `'http://x'; evil()` hide the evil part. So a comment that
  // trips it must be reworded, and every hit names its line so that is a one-minute fix.
  const at = (i) => ` (line ${text.slice(0, i).split('\n').length})`;
  for (const m of text.matchAll(/\brequire\s*\(([^)]*)\)/g)) {
    const lit = /^(['"])([^'"\\]+)\1$/.exec(m[1].trim());
    if (!lit) out.push(`require() with a computed name${at(m.index)}`); else if (!REVIEW_MODULES.has(lit[2])) out.push(`require('${lit[2].slice(0, 40)}')${at(m.index)}, not allowed (allowed: pg, fs, crypto, path, util, assert, buffer, zlib; no relative files, because only this one file is shown)`);
  }
  const bare = /\brequire\b(?!\s*\()/.exec(text); if (bare) out.push(`the word require used other than as a plain require("name") call${at(bare.index)}; a comment containing it counts, so reword it`);
  for (const [re, why] of REVIEW_DENY) { const m = re.exec(text); if (m) out.push(`${why}${at(m.index)}`); }
  return [...new Set(out)];
}

export function createCredentials({ file, home, devices, runBws = null, tokenStore = null, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), connectImpl = defaultConnect, sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const untilde = (p) => (p === '~' ? home : String(p).startsWith('~/') ? `${home}/${String(p).slice(2)}` : String(p));

  // ---- registry (re-read when the file changes, so editing it needs no restart; a bad entry is reported, it does not take the others down)
  const lines = (x) => (Array.isArray(x) ? x : []);
  function validate(name, e) {
    if (!NAME.test(name)) throw new Error('the name must be lowercase letters, digits and hyphens');
    if (!e || typeof e !== 'object') throw new Error('not an object');
    const env = e.env ?? {};
    for (const [k, v] of Object.entries(env)) { if (!ENV.test(k)) throw new Error(`env name ${k} is not valid`); if (typeof v !== 'string' || !SOURCE.test(v)) throw new Error(`env ${k}: source must start with store:NAME, file:, envfile:PATH#KEY or bws:`); if (v.startsWith('envfile:') && !v.includes('#')) throw new Error(`env ${k}: envfile needs #KEY`); if (v.startsWith('store:') && !NAME.test(v.slice(6))) throw new Error(`env ${k}: store:NAME needs a lowercase name (letters, digits, hyphens)`); if (v.startsWith('railway:') && !RAILWAY_SPEC.test(v.slice(8))) throw new Error(`env ${k}: railway source must be railway:PROJECT/ENVIRONMENT/SERVICE#NAME`); }
    for (const [k, v] of Object.entries(e.set ?? {})) if (!ENV.test(k) || typeof v !== 'string') throw new Error(`set ${k} is not valid`);
    for (const [k, v] of Object.entries(e.subst ?? {})) if (!SUBST.test(k) || !own(env, v)) throw new Error(`subst ${k} must name an env entry`);
    const classes = e.classes ?? ['cloud', 'local']; if (!classes.every((c) => c === 'cloud' || c === 'local')) throw new Error('classes are cloud and local');
    const out = { name, description: String(e.description ?? ''), env, set: e.set ?? {}, subst: e.subst ?? {}, classes, device: e.device ?? 'neon', cwd: e.cwd ?? null };
    if (e.api) {
      if (e.api.kind !== 'graphql' || !/^https:\/\//.test(e.api.url ?? '') || !own(env, e.api.tokenEnv)) throw new Error('api needs kind "graphql", an https url and a tokenEnv that names an env entry');
      return { ...out, api: { kind: 'graphql', url: e.api.url, tokenEnv: e.api.tokenEnv } };
    }
    // A command that runs on another machine (a paired host node) is placed by THAT machine's folders, not this one's: "~" means its home.
    if (out.device !== 'neon') {
      const h = e.deviceHome;
      if (typeof h !== 'string' || !/^\/[A-Za-z0-9._\/-]{0,200}$/.test(h) || h.split('/').includes('..')) throw new Error(`it runs on "${out.device}", so say that machine's home folder, like "deviceHome": "/home/you"`);
      out.deviceHome = h.replace(/\/+$/, '') || '/';
    }
    if (!lines(e.commands).length) throw new Error('needs "commands" or "api"');
    out.tunnel = null;
    if (e.tunnel != null) {
      const t = e.tunnel;
      if (typeof t !== 'object' || Array.isArray(t) || !TUNNEL_ID.test(t.environment ?? '') || !TUNNEL_ID.test(t.service ?? '') || !Number.isInteger(t.port) || t.port < 1 || t.port > 65535) throw new Error('tunnel needs {environment: ID, service: ID, port: number}');
      const same = Object.values(env).some((v) => { const m = /^railway:([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})#/.exec(v); return m && m[2] === t.environment && m[3] === t.service; });
      if (!same) throw new Error('tunnel must be for the same environment and service that a railway: source in this entry reads, or the URL would not point at the tunnel');
      out.tunnel = { environment: t.environment, service: t.service, port: t.port };
    }
    out.commands = e.commands.map((r, i) => {
      if (!Array.isArray(r.run) || !r.run.length || !r.run.every((x) => typeof x === 'string' && /^@?[A-Za-z0-9._\/-]+$/.test(x) && !x.startsWith('/') && !x.includes('..'))) throw new Error(`commands[${i}].run must be a list of plain words (a relative file like tools/x.js is fine)`);
      const tier = r.tier ?? 'act'; if (tier !== 'read' && tier !== 'act') throw new Error(`commands[${i}].tier is read or act`);
      // reviewDir: any NAME.js directly inside this folder may run as `node <dir>/NAME.js [flags]`, but only after its whole text was shown to the user on the approval card
      // (see readReview). It can only be a one-word `node` rule, always asks, and fixes its own argument shape so a registry typo cannot widen it.
      const reviewDir = r.reviewDir == null ? null : r.reviewDir;
      if (reviewDir !== null) {
        if (typeof reviewDir !== 'string' || reviewDir.length > 80 || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(reviewDir) || reviewDir.split('/').some((s) => s === '.' || s === '..')) throw new Error(`commands[${i}].reviewDir must be a plain relative folder such as tools/live`);
        if (tier !== 'act') throw new Error(`commands[${i}].reviewDir needs tier "act": a script nobody has read on a card may never run unasked`);
        if (r.run.length !== 1 || r.run[0] !== 'node') throw new Error(`commands[${i}].reviewDir is only for run: ["node"]`);
      }
      // anyArgs: any words after the prefix, so it can only ever ask, and nothing that narrows arguments (or puts a secret into them) may come with it
      const anyArgs = r.anyArgs === true;
      if (r.anyArgs != null && typeof r.anyArgs !== 'boolean') throw new Error(`commands[${i}].anyArgs is true or false`);
      if (anyArgs) {
        if (tier !== 'act') throw new Error(`commands[${i}].anyArgs needs tier "act": a command only the card shows may never run unasked`);
        if (reviewDir !== null || lines(r.pin).length || lines(r.flags).length || lines(r.valueFlags).length || lines(r.textFlags).length || r.positional || r.positionalRe) throw new Error(`commands[${i}].anyArgs takes any words after "run", so it has no flags, positional, pin or reviewDir`);
        if (Object.keys(e.subst ?? {}).length) throw new Error(`commands[${i}].anyArgs cannot be used in an entry with "subst" (a secret could be put into any argument)`);
      }
      const textDeny = r.textDeny ? new RegExp(r.textDeny, 'i') : null;
      const positionalRe = reviewDir ? new RegExp(`^${reviewDir.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/[A-Za-z0-9][A-Za-z0-9_-]{0,60}\\.js$`) : r.positionalRe ? new RegExp(r.positionalRe) : PLAIN;
      const valueRe = Object.create(null); for (const [f, re] of Object.entries(r.valueRe ?? {})) valueRe[f] = new RegExp(re);
      const pin = lines(r.pin).map((x) => { if (typeof x?.file !== 'string' || !/^[A-Za-z0-9._\/-]{1,120}$/.test(x.file) || x.file.startsWith('/') || x.file.includes('..') || !/^[0-9a-f]{64}$/.test(x.sha256 ?? '')) throw new Error(`commands[${i}].pin needs {file: relative path, sha256: 64 hex}`); return { file: x.file, sha256: x.sha256 }; });
      return { anyArgs, valueRe, pin, reviewDir, note: String(r.note ?? '').slice(0, 300), cwd: r.cwd ?? null, run: r.run, tier, flags: lines(r.flags), valueFlags: lines(r.valueFlags), textFlags: lines(r.textFlags), positional: reviewDir ? 1 : Math.min(Math.max(Number(r.positional) || 0, 0), 3), positionalRe, textDeny, textMax: Math.min(Number(r.textMax) || 4000, 8000) };
    });
    return out;
  }
  let cache = { stamp: null, creds: Object.create(null), problems: [] };
  function registry() {
    if (!existsSync(file)) return { creds: Object.create(null), problems: [] };
    const st = statSync(file), stamp = `${st.mtimeMs}:${st.size}`;
    if (cache.stamp === stamp) return cache;
    if (st.mode & 0o077) return { creds: Object.create(null), problems: [`${file} must be readable by its owner only (chmod 600); every credential is switched off until it is`] };
    let raw; try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { creds: Object.create(null), problems: [`credentials.json is not valid JSON: ${e.message}`] }; }
    const creds = Object.create(null), problems = [];
    for (const [name, e] of Object.entries(raw)) { try { creds[name] = validate(name, e); } catch (err) { problems.push(`${name}: ${err.message}`); } }
    return (cache = { stamp, creds, problems });
  }

  // ---- where values come from
  const bwsCache = new Map();
  const defaultRunBws = () => new Promise((resolve, reject) => {
    const tok = tokenStore?.get?.('bws') ?? null; // a Bitwarden Secrets Manager access token pasted in Settings > Tokens as "bws"
    if (!tok) return reject(bad('no Bitwarden access token: paste one in Settings > Tokens as "bws"'));
    const p = spawn('bws', ['secret', 'list'], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: `/usr/local/bin:/usr/bin:/bin:${home}/.local/bin`, HOME: home, BWS_ACCESS_TOKEN: tok } });
    let out = '', done = false; const finish = (fn, v) => { if (!done) { done = true; clearTimeout(t); fn(v); } };
    const t = setTimeout(() => { p.kill('SIGKILL'); finish(reject, bad('Bitwarden did not answer in time')); }, 20000);
    p.stdout.on('data', (d) => { if (out.length < 2_000_000) out += d; });
    p.on('error', () => finish(reject, bad('bws could not be started')));
    p.on('close', (code) => (code ? finish(reject, bad('Bitwarden refused the request')) : finish(resolve, out)));
  });
  async function bwsValue(key) {
    const hit = bwsCache.get(key); if (hit && now() - hit.at < BWS_TTL) return hit.v;
    let list; try { list = JSON.parse(await (runBws ?? defaultRunBws)()); } catch (e) { throw e.tool ? e : bad('Bitwarden returned something unreadable'); }
    const s = Array.isArray(list) ? list.find((x) => x.key === key) : null;
    if (!s?.value) throw bad(`the Bitwarden secret "${key}" was not found`);
    bwsCache.set(key, { v: s.value, at: now() }); return s.value;
  }
  // extra: values that override a fetched Railway variable of the same name (the tunnel's own host and port, which a fresh proxy may not have published yet)
  async function source(spec, side = [], extra = null) {
    const [, kind, rest] = SOURCE.exec(spec);
    if (kind === 'bws') return bwsValue(rest);
    if (kind === 'store') { // a token the user pasted into Settings > Tokens (gateway/token-store.mjs); the name is safe to say, the value never is
      const v = tokenStore?.get(rest); if (!v) throw bad(`the token "${rest}" has not been saved yet: the user adds it in Settings > Tokens`);
      return v;
    }
    if (kind === 'railway') {
      const hash = rest.indexOf('#'), [pr, en, sv] = rest.slice(0, hash).split('/'), tpl = rest.slice(hash + 1);
      const api = registry().creds['railway-api']; if (!api?.api) throw bad('the Railway API credential is not set up, so a railway: source cannot be read');
      const token = await source(api.env[api.api.tokenEnv], side);
      let r; try { r = await fetchImpl(api.api.url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query($p:String!,$e:String!,$s:String!){variables(projectId:$p,environmentId:$e,serviceId:$s)}', variables: { p: pr, e: en, s: sv } }), signal: AbortSignal.timeout(30000) }); }
      catch { throw bad('the Railway API did not answer'); }
      const vars = (await r.json().catch(() => null))?.data?.variables; if (!vars || typeof vars !== 'object') throw bad('Railway did not return that service\'s variables');
      for (const [k, v] of Object.entries(vars)) if (/pass|secret|token|key|url/i.test(k) && typeof v === 'string' && v) side.push(v); // whatever else came back is scrubbed from output too
      const fill = (n, enc) => { const v = extra && own(extra, n) ? extra[n] : vars[n]; if (typeof v !== 'string' || !v) throw bad(`Railway has no variable ${n} on that service`); return enc ? encodeURIComponent(v) : v; };
      return /^[A-Z_][A-Z0-9_]*$/.test(tpl) ? fill(tpl, false) : tpl.replace(/\{([A-Z_][A-Z0-9_]*)(\|url)?\}/g, (_m, n, e) => fill(n, !!e));
    }
    if (kind === 'file') { const p = untilde(rest); const st = statSync(p); if (!st.isFile() || st.size > 8192) throw new Error('not a small file'); return readFileSync(p, 'utf8').trim(); }
    const [path, key] = rest.split('#'); const m = readFileSync(untilde(path), 'utf8').match(new RegExp(`^(?:export\\s+)?${key.replace(/[^A-Za-z0-9_]/g, '')}=(.*)$`, 'm'));
    if (!m) throw new Error('key not in file'); return m[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  async function resolveEnv(c, extra = null) {
    const env = {}, values = [];
    for (const [k, spec] of Object.entries(c.env)) {
      let v; try { v = await source(spec, values, extra); } catch (e) { throw e.tool ? e : bad(`credential "${c.name}": could not read the value for ${k} (${spec.split(':')[0]} source)`); }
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
        const eq = a.startsWith('--') ? a.indexOf('=') : -1, f = eq > 0 ? a.slice(0, eq) : a; let v = eq > 0 ? a.slice(eq + 1) : undefined;
        if (rule.flags.includes(f) && v === undefined) { plain.push(f); continue; }
        if (rule.valueFlags.includes(f)) { if (v === undefined) v = rest[++i]; if (v !== undefined && rule.valueRe[f] && !rule.valueRe[f].test(v)) return { why: `${f} must look like ${rule.valueRe[f]}` }; if (v === undefined || !PLAIN.test(v)) return { why: `${f} needs a plain value (letters, digits and . _ : @ , + = -; no paths)` }; plain.push(f, v); continue; }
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
  // An anyArgs rule: whatever follows is judged by the user on the card. What is still checked: it starts with a program (so the prefix program takes no more
  // options: `sudo -k -A -E env` would keep the secret in the environment), its words are plain text, and the walls refuse secret and student paths in any word.
  function matchAny(rest, c, klass) {
    if (!rest.length) return { why: 'say the command that follows it' };
    if (!ANY_HEAD.test(rest[0])) return { why: `the command must start with a program name or an absolute path, not "${rest[0].slice(0, 40)}" (no options or VAR=value before it)` };
    if (rest.some((a) => a.length > ANY_WORD_MAX || /[\u0000-\u001f\u007f]/.test(a))) return { why: `each word must be plain text of at most ${ANY_WORD_MAX} characters` };
    const hit = policyHits([rest], klass, { home: c.deviceHome ?? home });
    if (hit) return { why: `it names ${hit.kind === 'student' ? 'student data' : 'a protected path or secret'} ("${String(hit.arg ?? '').slice(0, 60)}"), which a credential command may never touch` };
    return { ok: true };
  }
  const describeRule = (r) => r.anyArgs ? `${r.run.join(' ')} <any command> (needs approval every time)${r.note ? ` - ${r.note}` : ''}` : `${r.run.join(' ')}${[...r.flags, ...r.valueFlags.map((f) => `${f} <v>`), ...r.textFlags.map((f) => `${f} <text>`)].length ? ' [' + [...r.flags, ...r.valueFlags.map((f) => `${f} <v>`), ...r.textFlags.map((f) => `${f} <text>`)].join(' ') + ']' : ''}${r.positional ? ` (+${r.positional} arg)` : ''} (${r.tier === 'read' ? 'runs directly' : 'needs approval'})${r.pin.length ? ` [file pinned: ${r.pin.map((x) => x.file).join(', ')}]` : ''}${r.reviewDir ? ` [any ${r.reviewDir}/NAME.js you write there: the user reads its full text on the card and only those exact bytes run, once per approval. It must be self-contained (require only pg, fs, crypto, path, util, assert, buffer, zlib; no relative files, network, child processes, eval or file writes), at most ${REVIEW_MAX_LINES} lines; make it preview by default and write only with --apply]` : ''}${r.note ? ` - ${r.note}` : ''}`;

  const folder = (c, cwd, klass) => {
    const h = c.deviceHome ?? home, tilde = (p) => (p === '~' ? h : String(p).startsWith('~/') ? `${h}/${String(p).slice(2)}` : String(p));
    let dir;
    if (c.cwd) { dir = tilde(c.cwd); if (cwd && posix.normalize(tilde(cwd)) !== posix.normalize(dir)) throw bad(`"${c.name}" always runs in ${c.cwd}; leave cwd out`); }
    else {
      if (!cwd) throw bad('say which folder to run in (cwd: a project folder inside the home folder)');
      dir = posix.normalize(tilde(cwd));
      const rel = dir.startsWith(`${h}/`) ? dir.slice(h.length + 1).split('/') : null;
      if (!rel || rel.some((s) => !s || s.startsWith('.'))) throw bad('cwd must be a normal (not hidden) folder inside the home folder');
    }
    if (policyHits([['ls', dir]], klass)) throw bad('cwd is a protected folder');
    // On another machine this process cannot see the folder; the node will not start a program in one that is not there. (Pinned and reviewed
    // scripts are still read HERE, so those folders must be visible at the same path, read-only: see examples/compose.local.example.yaml.)
    if (!c.deviceHome && (!existsSync(dir) || !statSync(dir).isDirectory())) throw bad(`there is no folder ${dir}`);
    return dir;
  };

  // A pinned file must hash to exactly what the user reviewed (and stay inside the folder: no symlink out of it).
  const verifyPins = (rule, dir) => {
    for (const { file, sha256 } of rule.pin) {
      let real, base; try { base = realpathSync(dir); real = realpathSync(posix.join(dir, file)); } catch { throw bad(`${file} does not exist in ${dir.replace(home, '~')}`); }
      if (!real.startsWith(`${base}/`)) throw bad(`${file} points outside its folder`);
      const st = statSync(real); if (!st.isFile() || st.size > 1_000_000) throw bad(`${file} is not a small file`);
      if (createHash('sha256').update(readFileSync(real)).digest('hex') !== sha256) throw bad(`${file} has changed since the user pinned it: this credential only runs the exact file they reviewed. Ask the user to read it and re-pin it (sha256sum ${file}).`);
    }
  };

  // The script a reviewDir rule names: it must be a plain file directly inside the review folder (no subfolder, no symlink out), small, and pass the tripwire.
  // Read ONCE: the hash and the text the user sees are the same bytes.
  const readReview = (rule, argv, dir) => {
    const rel = argv[rule.run.length] ?? '';
    if (!rule.positionalRe.test(rel)) throw bad(`the script comes first and must be ${rule.reviewDir}/NAME.js (letters, digits, - and _), e.g. node ${rule.reviewDir}/fix-prices.js [--apply]`);
    let rdir, real; try { rdir = realpathSync(posix.join(dir, rule.reviewDir)); real = realpathSync(posix.join(dir, rel)); } catch { throw bad(`${rel} does not exist in ${dir.replace(home, '~')} (put the script in ${rule.reviewDir}/ first)`); }
    if (!rdir.startsWith(`${realpathSync(dir)}/`) || posix.dirname(real) !== rdir) throw bad(`${rel} must be a plain file directly inside ${rule.reviewDir}/ (no subfolder, no symlink elsewhere)`);
    const st = statSync(real); if (!st.isFile()) throw bad(`${rel} is not a file`);
    if (st.size > REVIEW_MAX_BYTES) throw bad(`${rel} is ${st.size} bytes; a script the user reads on a card may be at most ${REVIEW_MAX_BYTES}. Split it, or ask them to pin it by hand.`);
    const buf = readFileSync(real), text = buf.toString('utf8'), problems = reviewProblems(text);
    if (problems.length) throw bad(`${rel} cannot run from an approval card: ${problems.join('; ')}. Scripts in ${rule.reviewDir}/ must be self-contained and only touch the database. Fix the script, or ask the user to pin it by hand.`);
    return { file: rel, sha256: createHash('sha256').update(buf).digest('hex'), text };
  };

  // ---- the on-demand database tunnel (see the header). Everything below talks to Railway with the railway-api credential and never puts a host, port or id in an error.
  const stateFile = posix.join(posix.dirname(file), 'tunnels.json');
  const readState = () => { try { const o = JSON.parse(readFileSync(stateFile, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
  const writeState = (o) => { writeFileSync(stateFile, JSON.stringify(o), { mode: 0o600 }); chmodSync(stateFile, 0o600); };
  const tunnels = new Map(); // "env/service/port" -> { users, id (null when the proxy was already there: never ours to close), ready, closing }
  const heldIds = () => new Set([...tunnels.values()].map((t) => t.id).filter(Boolean));
  const leftoverIds = () => Object.keys(readState()).filter((id) => !heldIds().has(id));

  async function railwayGql(query) {
    const a = registry().creds['railway-api']; if (!a?.api) throw bad('the Railway API credential is not set up, so a database tunnel cannot be opened or closed');
    const values = []; const token = await source(a.env[a.api.tokenEnv], values);
    let r; try { r = await fetchImpl(a.api.url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(30000) }); }
    catch { throw bad('the Railway API did not answer'); }
    const body = await r.json().catch(() => null), msg = String(body?.errors?.[0]?.message ?? '');
    if (!r.ok || !body || body.errors?.length || !body.data) throw Object.assign(bad(`Railway refused the tunnel request${msg ? ` (${scrub(msg, [token, ...values]).slice(0, 100)})` : ''}`), { notFound: /not found|does not exist/i.test(msg) });
    return body.data;
  }
  // true once Railway no longer has the proxy (deleted now, or already gone); false when it may still be open
  async function deleteProxy(id) {
    if (!TUNNEL_ID.test(id)) return false;
    for (let i = 0; i < 3; i++) {
      let gone = false;
      try { await railwayGql(`mutation { tcpProxyDelete(id:"${id}") }`); gone = true; } catch (e) { gone = e.notFound === true; }
      if (gone) { try { const o = readState(); delete o[id]; writeState(o); } catch { /* a stale line is harmless: the next sweep gets "not found" and drops it */ } return true; }
      if (i < 2) await sleepImpl(2000);
    }
    return false;
  }
  // Close proxies an earlier run opened and never confirmed closed (a crash, or Railway refusing the delete). Never touches one that is in use right now.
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
      try { const o = readState(); o[made] = { at: now() }; writeState(o); } catch { await deleteProxy(made); throw bad('the shell could not record the tunnel it opened (so it closed it again); check that the shell config folder is writable'); }
    }
    try {
      let reached = false;
      for (let i = 0; i < TUNNEL_TRIES && !reached; i++) {
        if (!px.domain || !px.proxyPort) px = ((await railwayGql(find)).tcpProxies ?? []).find((x) => x?.id === made) ?? px;
        if (px.domain && px.proxyPort) { try { await connectImpl(px.domain, Number(px.proxyPort)); reached = true; } catch { /* not up yet */ } }
        if (!reached) await sleepImpl(TUNNEL_POLL_MS);
      }
      if (!reached) throw bad(`the database tunnel did not become reachable in time${made ? ' (it was closed again)' : ''}; try again in a minute`);
      if (made) await sleepImpl(TUNNEL_SETTLE_MS); // reachable at the edge a moment before it forwards to Postgres
    } catch (err) { if (made) await deleteProxy(made); throw err; }
    return { id: made, domain: String(px.domain), port: String(px.proxyPort) };
  }
  // -> { vars, domain, release() }; several commands at once share one proxy, and the last one out closes it
  async function openTunnel(t) {
    const key = `${t.environment}/${t.service}/${t.port}`;
    let e; for (;;) { e = tunnels.get(key); if (e?.closing) { await e.closing; continue; } break; }
    if (!e) {
      e = { users: 0, id: null, ready: null, closing: null };
      e.ready = bringUp(t).then((info) => { e.id = info.id; return info; }, (err) => { if (tunnels.get(key) === e) tunnels.delete(key); throw err; });
      tunnels.set(key, e);
    }
    e.users++;
    let info; try { info = await e.ready; } catch (err) { e.users--; throw err; }
    let done = false;
    const release = async () => {
      if (done) return { closed: true }; done = true;
      if (--e.users > 0) return { closed: true };
      if (!e.id) { tunnels.delete(key); return { closed: true }; }
      e.closing = deleteProxy(e.id); const closed = await e.closing; tunnels.delete(key);
      return { closed };
    };
    return { vars: { RAILWAY_TCP_PROXY_DOMAIN: info.domain, RAILWAY_TCP_PROXY_PORT: info.port }, domain: info.domain, release };
  }

  const api = {
    problems: () => registry().problems,
    sweepTunnels,
    // What an assistant may learn: names, what they are for, and the exact commands. Never a value, a path to one, or a source.
    list(klass) {
      const { creds, problems } = registry();
      const items = Object.values(creds).filter((c) => c.classes.includes(klass)).map((c) => ({
        name: c.name, description: c.description + (c.tunnel ? ' (its database connection is opened only while a command runs, then closed)' : ''), kind: c.api ? 'api' : 'command', device: c.api ? null : c.device, folder: c.cwd ? c.cwd : c.api ? null : 'you choose (cwd)',
        commands: c.api ? ['use the railway_api tool'] : c.commands.map(describeRule),
      }));
      return { items, problems };
    },
    hasApi: () => Object.values(registry().creds).some((c) => c.api),
    // For Settings > Tokens: which saved-token names the registry asks for, and which credentials use each: { railway: ['railway-api', 'shop-deploy'] }. Names only.
    storeWants() {
      const out = Object.create(null);
      for (const c of Object.values(registry().creds)) for (const spec of Object.values(c.env)) if (spec.startsWith('store:')) (out[spec.slice(6)] ??= []).push(c.name);
      return out;
    },

    // For a pipeline job's permissions card: can every value this credential needs be read right now? { ok, missing: [why] }.
    // Values are read and dropped here, never returned. A railway: source is only checked as far as the Railway API token (the
    // variable itself, and a tunnel's, are read when the command runs). Unknown credential: { ok: false, unknown: true }.
    async readiness(name) {
      const c = registry().creds[name]; if (!c) return { ok: false, unknown: true, missing: [`there is no credential "${name}"`] };
      const missing = [];
      const check = async (spec, k) => {
        const kind = spec.split(':')[0];
        if (kind === 'store') { if (!tokenStore?.has(spec.slice(6))) missing.push(`${k}: the token "${spec.slice(6)}" isn't saved yet (Settings > Tokens)`); return; }
        if (kind === 'railway') { const api = registry().creds['railway-api']; if (!api?.api) { missing.push(`${k}: the Railway API credential isn't set up`); return; } return check(api.env[api.api.tokenEnv], `${k} (Railway API token)`); }
        try { if (!(await source(spec, []))) missing.push(`${k}: its ${kind} source is empty`); } catch (e) { missing.push(`${k}: ${e.tool ? String(e.message).slice(0, 200) : `its ${kind} source can't be read`}`); }
      };
      for (const [k, spec] of Object.entries(c.env)) await check(spec, k);
      return { ok: !missing.length, missing, device: c.device ?? null, api: !!c.api };
    },
    // Validates one command without touching any secret. Throws a plain explanation when it is refused.
    // reviewSha: for a reviewDir script, the sha256 shown on the card the user approved. Without it the script is "unconfirmed" and exec() refuses it.
    prepare({ name, device, command, cwd, klass, reviewSha }) {
      const c = registry().creds[name];
      if (!c) throw bad(`there is no credential "${name}". Call list_credentials to see what is set up.`);
      if (c.api) throw bad(`"${name}" is an API credential; use its own tool instead of run_command`);
      if (!c.classes.includes(klass)) throw bad(`credential "${name}" is not available in this mode`);
      if (device !== c.device) throw bad(`credential "${name}" only runs on ${c.device}`);
      const t = tokenize(String(command ?? ''));
      if (!t.ok || t.tokens.some((x) => typeof x !== 'string')) throw bad(`with a credential, write ONE plain command: no pipes, ; && ||, redirects, $variables, globs or backticks${t.reason ? ` (${t.reason})` : ''}`);
      const argv = t.tokens; if (!argv.length || argv.length > 40) throw bad('the command must have 1 to 40 words');
      const rule = [...c.commands].sort((x, y) => y.run.length - x.run.length).find((r) => r.run.every((w, i) => argv[i] === w));
      if (!rule) throw bad(`"${argv.slice(0, 3).join(' ')}" is not something credential "${name}" may run. Allowed: ${c.commands.map((r) => r.run.join(' ')).join('; ')}`);
      const m = rule.anyArgs ? matchAny(argv.slice(rule.run.length), c, klass) : matchRule(rule, argv.slice(rule.run.length), c); if (!m.ok) throw bad(`${m.why}. "${rule.run.join(' ')}" accepts: ${describeRule(rule)}`);
      const dir = folder(rule.cwd ? { ...c, cwd: rule.cwd } : c, cwd, klass);
      let use = rule, review = null;
      if (rule.reviewDir) {
        const r = readReview(rule, argv, dir);
        if (reviewSha !== undefined && reviewSha !== r.sha256) throw bad(`${r.file} has changed since the card the user approved was raised, so it will not run. Ask again so they read the new text.`);
        use = { ...rule, pin: [...rule.pin, { file: r.file, sha256: r.sha256 }] }; // from here on it is an ordinary pinned file: exec() re-hashes it just before the process starts
        review = { file: r.file, sha256: r.sha256, lines: r.text.replace(/\n$/, '').split('\n'), confirmed: reviewSha === r.sha256 };
      }
      verifyPins(use, dir);
      return { name, tier: use.tier, argv, dir, cred: c, rule: use, pins: use.pin, note: use.note, review };
    },
    // Runs a prepared command. The value is resolved here, injected here, and removed from the result here.
    async exec(p, { timeout = 30000 } = {}) {
      if (p.review && !p.review.confirmed) throw bad(`${p.review.file} was not shown to the user on an approval card with this exact content, so it does not run. Use run_command so the card is raised.`);
      if (p.rule) verifyPins(p.rule, p.dir); // checked again at the last moment: an approval waits, and a file can change meanwhile
      const tun = p.cred.tunnel ? await openTunnel(p.cred.tunnel) : null; // before the clock starts: opening a proxy can take a minute
      let r, values, t0, tunnelClosed = true;
      try {
        let env; ({ env, values } = await resolveEnv(p.cred, tun?.vars));
        if (tun) values.push(tun.domain); // the connection details stay out of the output too, not only the password
        const argv = p.argv.map((a) => (own(p.cred.subst, a) ? env[p.cred.subst[a]] : a));
        t0 = now(); r = await devices.runArgv(p.cred.device, argv, { env: { ...p.cred.set, ...env }, cwd: p.dir, timeout });
      } finally {
        if (tun) tunnelClosed = (await tun.release().catch(() => ({ closed: false }))).closed && !leftoverIds().length;
      }
      const text = redact(scrub(`${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`, values));
      const warn = tunnelClosed ? '' : '\n[WARNING: the temporary database tunnel could not be confirmed closed. The shell retries on the next live command and when it starts; tell the user so they can check the Postgres service in Railway.]';
      return { ok: r.code === 0, code: r.code, text: (text.length > MAX_OUT ? `${text.slice(0, MAX_OUT)}\n… output cut at ${MAX_OUT} characters` : text) + warn, ms: now() - t0 };
    },

    // ---- the Railway API credential
    prepareGraphql({ query, variables, klass, name = 'railway-api' }) {
      const c = registry().creds[name]; if (!c?.api) throw bad('the Railway API credential is not set up on this shell');
      if (!c.classes.includes(klass)) throw bad(`credential "${name}" is not available in this mode`);
      const g = classifyGraphql(query); if (!g.ok) throw bad(`refused: ${g.why}`);
      if (variables !== undefined && (typeof variables !== 'object' || variables === null || Array.isArray(variables) || JSON.stringify(variables).length > 8000)) throw bad('variables must be a small JSON object');
      return { name, tier: g.tier, query, variables, cred: c };
    },
    async execGraphql(p) {
      const { env, values } = await resolveEnv(p.cred);
      const t0 = now(); let r;
      try { r = await fetchImpl(p.cred.api.url, { method: 'POST', headers: { authorization: `Bearer ${env[p.cred.api.tokenEnv]}`, 'content-type': 'application/json' }, body: JSON.stringify({ query: p.query, ...(p.variables ? { variables: p.variables } : {}) }), signal: AbortSignal.timeout(30000) }); }
      catch (e) { throw bad(`the Railway API did not answer (${scrub(String(e.message), values).slice(0, 100)})`); }
      const body = redact(scrub(await r.text(), values));
      return { ok: r.ok, status: r.status, text: body.length > MAX_OUT ? `${body.slice(0, MAX_OUT)}\n… cut at ${MAX_OUT} characters` : body, ms: now() - t0 };
    },
  };
  return api;
}
