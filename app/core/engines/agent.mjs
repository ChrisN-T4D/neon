#!/usr/bin/env node
// Neon's engine agent, in the `engines` container. Neon asks it to start Codex or OpenCode for one chat turn and streams the output back.
// The container holds only the engines' own sign-ins and the files Neon sends for that turn; none of Neon's tokens, the workspace or the
// chat history. The engines reach Neon's gateway over the network with their own tool-scoped token, exactly as before.
//   NEON_ENGINE_PORT 8792     NEON_ENGINE_TOKEN_FILE /run/secrets/engines/token
//   GET  /status                        which engines are installed and signed in
//   POST /spawn {bin, args, env, cwd, files:[{path, b64, keep}], stdin}   -> NDJSON stream: {t:"start",id} {t:"o"|"e",d:base64} {t:"x",code,signal}
//   POST /stdin/<id>  raw body (header x-end: 1 closes stdin)      POST /kill/<id> {signal}
import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, chmodSync, symlinkSync, lstatSync } from 'node:fs';
import { dirname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { codexUsageSource } from '../home/codex-usage.mjs';
import { connectOpenRouter, disconnectOpenRouter, openRouterState } from './qwen-provider.mjs';

const HOME = homedir();
const MODULES = process.env.NEON_ENGINE_MODULES || '/opt/engines/lib/node_modules';
// The only programs this agent starts. Anything else is refused.
export const PROGRAMS = {
  claude: { bin: `${MODULES}/@anthropic-ai/claude-code/cli.js`, pre: [], check: '/opt/engines/bin/claude' },
  codex: { bin: process.execPath, pre: [`${MODULES}/@openai/codex/bin/codex.js`], check: `${MODULES}/@openai/codex/bin/codex.js` },
  opencode: { bin: '/opt/engines/bin/opencode', pre: [], check: '/opt/engines/bin/opencode' },
  qwen: { bin: '/opt/engines/bin/qwen', pre: [], check: '/opt/engines/bin/qwen' },
  agy: { bin: '/opt/engines/bin/agy', pre: [], check: '/opt/engines/bin/agy' },
  'opencode-bridge': { bin: process.execPath, pre: ['/opt/neon/app/core/engines/bridge/opencode-v2.mjs'], check: '/opt/neon/app/core/engines/bridge/opencode-v2.mjs' },
};
export const LOGIN_ENGINES = ['claude', 'codex', 'opencode'];
const ENV_KEYS = /^(CODEX_HOME|QWEN_CODE_SYSTEM_SETTINGS_PATH|QWEN_RUNTIME_DIR|OPENCODE_CONFIG|XDG_CONFIG_HOME|XDG_CACHE_HOME|XDG_DATA_HOME|LANG|NO_COLOR|TERM)$/;
const sha = (s) => createHash('sha256').update(String(s)).digest();
const underHome = (p) => { const n = normalize(String(p ?? '')); return n.startsWith(`${HOME}/`) && !n.split('/').includes('..') ? n : null; };

// Qwen is signed in when it holds a subscription or OAuth credential, or its settings name a provider (an API-key sign-in keeps the key there).
export function qwenSignedIn(home = HOME) {
  if (existsSync(`${home}/.qwen/subscription_credentials.json`) || existsSync(`${home}/.qwen/oauth_creds.json`)) return true;
  try { return !!JSON.parse(readFileSync(`${home}/.qwen/settings.json`, 'utf8')).security?.auth?.selectedType; } catch { return false; }
}
// agy keeps its sign-in in the keyring, which no file check can see, and its folders appear on the first start, signed in or not. So ask agy:
// `agy models` says "Please sign in" when it is signed out. The answer is kept 10 minutes once signed in, 1 minute until then (so a new
// sign-in shows soon); status() stays instant and starts a fresh check in the background when the answer is stale.
const agyAuth = { at: 0, ok: false, busy: false };
export const agyLooksSignedIn = (out) => !/please sign in|not signed in|authentication required|sign in to/i.test(out) && /\S/.test(out);
function agySignedIn() {
  if (!agyAuth.busy && Date.now() - agyAuth.at > (agyAuth.ok ? 600000 : 60000) && existsSync(PROGRAMS.agy.check)) {
    agyAuth.busy = true;
    const env = { PATH: '/opt/engines/bin:/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8', AGY_CLI_DISABLE_AUTO_UPDATE: 'true', ...(process.env.DBUS_SESSION_BUS_ADDRESS ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}) };
    execFile(PROGRAMS.agy.bin, ['models'], { env, cwd: '/tmp', timeout: 30000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      Object.assign(agyAuth, { at: Date.now(), ok: !err && agyLooksSignedIn(`${stdout}\n${stderr}`), busy: false });
    });
  }
  return agyAuth.ok;
}

export function status() {
  return {
    claude: { installed: existsSync(PROGRAMS.claude.check) || existsSync('/usr/local/bin/claude'), loggedIn: existsSync(`${HOME}/.claude/.credentials.json`) || existsSync(`${HOME}/.claude.json`) },
    codex: { installed: existsSync(PROGRAMS.codex.check), loggedIn: existsSync(`${HOME}/.codex/auth.json`) },
    opencode: { installed: existsSync(PROGRAMS.opencode.check), signedIn: existsSync(`${HOME}/.local/share/opencode/auth.json`) },
    qwen: { installed: existsSync(PROGRAMS.qwen.check), loggedIn: qwenSignedIn(), ...openRouterState(HOME) }, // provider/model only, never the key
    agy: { installed: existsSync(PROGRAMS.agy.check), loggedIn: agySignedIn() },
  };
}

// Login is deliberately a separate, short-lived process. Its output is kept in memory only
// long enough to extract device-auth instructions; API keys are never put in an event or log.
export function createLoginController({ spawnImpl = spawn, log = () => {}, timeoutMs = 300000, unrefTimeout = true, programs = PROGRAMS } = {}) {
  const jobs = new Map();
  const start = ({ engine, provider = '' , key = '' }) => {
    if (!LOGIN_ENGINES.includes(engine)) throw new Error('engine login is not offered here');
    if (engine === 'opencode' && (!provider || typeof key !== 'string' || !key)) throw new Error('OpenCode provider and API key are required');
    const id = randomBytes(9).toString('base64url');
    const p = engine === 'codex'
      ? spawnImpl(process.execPath, [`${MODULES}/@openai/codex/bin/codex.js`, 'login', '--device-auth'], { cwd: HOME, env: { PATH: '/opt/engines/bin:/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
      : engine === 'claude'
        ? spawnImpl(programs.claude?.bin || 'claude', [...(programs.claude?.pre || []), 'setup-token'], { cwd: HOME, env: { PATH: '/opt/engines/bin:/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
        : spawnImpl(programs.opencode.bin, [...programs.opencode.pre, 'auth', 'login'], { cwd: HOME, env: { PATH: '/opt/engines/bin:/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    const job = { id, engine, process: p, events: [], waiters: new Set(), done: false };
    jobs.set(id, job);
    const publish = (event) => { job.events.push(event); for (const wake of job.waiters) wake(); job.waiters.clear(); };
    if (engine === 'opencode') p.stdin.write(`${provider}\n${key}\n`); // key is never published
    const output = (d, stream) => {
      if (engine === 'opencode') return;
      const s = String(d);
      const url = s.match(/https?:\/\/[^\s)]+/i)?.[0];
      const code = s.match(/(?:code|device code|paste.*?code)\s*[:=]?\s*([A-Z0-9-]{4,80})/i)?.[1];
      if (url || code) publish({ type: 'device', ...(url ? { url } : {}), ...(code ? { code } : {}) });
      void stream;
    };
    p.stdout?.on('data', (d) => output(d, 'stdout')); p.stderr?.on('data', (d) => output(d, 'stderr'));
    p.on('error', (e) => { publish({ type: 'error', error: String(e.message).slice(0, 200) }); finish(1); });
    p.on('close', (code, signal) => finish(code ?? 1, signal));
    const stop = (signal, reason) => { finish(1, reason); try { if (p.pid) process.kill(-p.pid, signal); else p.kill(signal); } catch { try { p.kill(signal); } catch {} } };
    const timeout = setTimeout(() => stop('SIGTERM', 'TIMEOUT'), timeoutMs); job.timeout = timeout; if (unrefTimeout) timeout.unref();
    function finish(code, signal) { if (job.done) return; clearTimeout(timeout); job.done = true; publish({ type: 'done', ok: code === 0, code, signal }); setTimeout(() => jobs.delete(id), 60000).unref(); }
    job.finish = finish;
    return { id };
  };
  const get = (id) => jobs.get(id);
  const cancel = (id) => { const j = jobs.get(id); if (!j || j.done) return false; j.finish?.(1, 'CANCELLED'); try { if (j.process.pid) process.kill(-j.process.pid, 'SIGTERM'); else j.process.kill('SIGTERM'); } catch { try { j.process.kill('SIGTERM'); } catch {} } return true; };
  const events = async function* (id) { const j = jobs.get(id); if (!j) return; let i = 0; while (true) { while (i < j.events.length) yield j.events[i++]; if (j.done) return; await new Promise((r) => j.waiters.add(r)); } };
  return { start, get, cancel, events };
}

export function createEngineAgent({ token, log = console.log, loginOptions = {}, codexUsage = codexUsageSource(), heartbeatMs = 15000 }) {
  const want = sha(token); const procs = new Map(); const logins = createLoginController({ log, ...loginOptions });
  const authed = (req) => { const got = sha(String(req.headers.authorization ?? '').replace(/^Bearer /, '')); return timingSafeEqual(got, want); };
  const body = (req, max = 64e6) => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
  const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };

  return createServer(async (req, res) => {
    try {
      if (!authed(req)) return json(res, 401, { error: 'unauthorized' });
      const url = new URL(req.url, 'http://x'), parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && url.pathname === '/status') return json(res, 200, status());
      // Settings > Engines > Qwen > Connect OpenRouter (qwen-provider.mjs): the shell checked the key with OpenRouter first.
      if (url.pathname === '/qwen/openrouter' && req.method === 'PUT') return json(res, 200, connectOpenRouter(HOME, JSON.parse((await body(req, 10000)).toString('utf8'))));
      if (url.pathname === '/qwen/openrouter' && req.method === 'DELETE') return json(res, 200, disconnectOpenRouter(HOME));
      // Codex plan usage for Home, read here because the sign-in lives here only. Percentages, reset times and the plan name: never the token.
      if (req.method === 'GET' && url.pathname === '/usage/codex') return json(res, 200, { usage: (await codexUsage()) ?? null });
      if (req.method === 'POST' && url.pathname === '/login/start') {
        const b = JSON.parse((await body(req, 10000)).toString('utf8')); return json(res, 202, logins.start(b));
      }
      if (req.method === 'POST' && parts[0] === 'login' && parts[1] === 'cancel') return json(res, 200, { cancelled: logins.cancel(parts[2]) });
      if (req.method === 'GET' && parts[0] === 'login' && parts[1] === 'events') {
        const j = logins.get(parts[2]); if (!j) return json(res, 404, { error: 'no such login' });
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
        for await (const event of logins.events(parts[2])) res.write(`${JSON.stringify(event)}\n`); return res.end();
      }
      if (req.method === 'POST' && url.pathname === '/spawn') {
        const b = JSON.parse((await body(req)).toString('utf8'));
        const prog = PROGRAMS[b.bin]; if (!prog) return json(res, 400, { error: `program '${b.bin}' is not offered here` });
        if (!Array.isArray(b.args) || b.args.some((a) => typeof a !== 'string')) return json(res, 400, { error: 'args must be strings' });
        const env = { PATH: '/opt/engines/bin:/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8' };
        // agy keeps its sign-in in the Secret Service: the private session bus the entrypoint started. It also must not replace itself mid-run.
        if (b.bin === 'agy') { if (process.env.DBUS_SESSION_BUS_ADDRESS) env.DBUS_SESSION_BUS_ADDRESS = process.env.DBUS_SESSION_BUS_ADDRESS; env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'; }
        for (const [k, v] of Object.entries(b.env ?? {})) { if (!ENV_KEYS.test(k) || typeof v !== 'string') continue; if (/HOME|CONFIG|XDG|_PATH$|_DIR$/.test(k) && !underHome(v) && v !== HOME) continue; env[k] = v; }
        const temp = [];
        for (const f of b.files ?? []) { // config files and this turn's attachments, written at the same path Neon uses; attachments are removed after the run
          const p = underHome(f.path); if (!p || typeof f.b64 !== 'string') return json(res, 400, { error: 'files must be under the home folder' });
          mkdirSync(dirname(p), { recursive: true, mode: 0o700 }); writeFileSync(p, Buffer.from(f.b64, 'base64'), { mode: 0o600 }); chmodSync(p, 0o600); if (!f.keep) temp.push(p);
        }
        // Each Neon conversation has its own CODEX_HOME (its own threads); they all use the one sign-in from `codex login`, linked in, never copied.
        if (env.CODEX_HOME && env.CODEX_HOME !== `${HOME}/.codex` && existsSync(`${HOME}/.codex/auth.json`)) {
          mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 }); const link = `${env.CODEX_HOME}/auth.json`;
          let have = false; try { lstatSync(link); have = true; } catch {} if (!have) symlinkSync(`${HOME}/.codex/auth.json`, link);
        }
        const cwd = underHome(b.cwd) ?? HOME; mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const id = randomBytes(9).toString('base64url');
        const child = spawn(prog.bin, [...prog.pre, ...b.args], { cwd, env, stdio: [b.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: true });
        procs.set(id, child);
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
        const send = (o) => { try { res.write(`${JSON.stringify(o)}\n`); } catch {} };
        send({ t: 'start', id });
        // Keep long, silent model calls from losing the HTTP stream between chunks.
        const heartbeat = setInterval(() => send({ t: 'h' }), heartbeatMs);
        heartbeat.unref();
        child.stdout.on('data', (d) => send({ t: 'o', d: d.toString('base64') })); child.stderr.on('data', (d) => send({ t: 'e', d: d.toString('base64') }));
        child.stdin?.on('error', () => {});
        const killAll = (sig = 'SIGKILL') => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch {} } };
        let closed = false;
        child.on('error', (e) => { send({ t: 'x', code: 127, signal: null, error: e.message }); });
        child.on('close', (code, signal) => { closed = true; clearInterval(heartbeat); procs.delete(id); for (const p of temp) rmSync(p, { force: true }); send({ t: 'x', code, signal }); res.end(); });
        res.on('close', () => { clearInterval(heartbeat); if (!closed) killAll(); }); // Neon went away: the run ends with it
        return;
      }
      if (req.method === 'POST' && parts[0] === 'stdin' && parts[1]) {
        const c = procs.get(parts[1]); const data = await body(req); if (!c?.stdin) return json(res, 404, { error: 'no such process' });
        if (data.length) c.stdin.write(data); if (req.headers['x-end'] === '1') c.stdin.end(); return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && parts[0] === 'kill' && parts[1]) {
        const c = procs.get(parts[1]); if (!c) return json(res, 404, { error: 'no such process' });
        let sig = 'SIGTERM'; try { sig = JSON.parse((await body(req)).toString('utf8') || '{}').signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM'; } catch {}
        try { process.kill(-c.pid, sig); } catch { try { c.kill(sig); } catch {} } return json(res, 200, { ok: true });
      }
      json(res, 404, { error: 'not found' });
    } catch (e) { log(`engine agent: ${e.message}`); try { json(res, 400, { error: String(e.message).slice(0, 200) }); } catch {} }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const tokenFile = process.env.NEON_ENGINE_TOKEN_FILE || '/run/secrets/engines/token';
  if (!existsSync(tokenFile)) { console.error(`missing ${tokenFile}`); process.exit(2); }
  const port = Number(process.env.NEON_ENGINE_PORT || 8792);
  createEngineAgent({ token: readFileSync(tokenFile, 'utf8').trim() }).listen(port, '0.0.0.0', () => console.log(`engine agent listening on :${port}; ${JSON.stringify(status())}`));
}
