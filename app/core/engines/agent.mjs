#!/usr/bin/env node
// Neon's engine agent, in the `engines` container. Neon asks it to start Codex or OpenCode for one chat turn and streams the output back.
// The container holds only the engines' own sign-ins and the files Neon sends for that turn; none of Neon's tokens, the workspace or the
// chat history. The engines reach Neon's gateway over the network with their own tool-scoped token, exactly as before.
//   NEON_ENGINE_PORT 8792     NEON_ENGINE_TOKEN_FILE /run/secrets/engines/token
//   GET  /status                        which engines are installed and signed in
//   POST /spawn {bin, args, env, cwd, files:[{path, b64, keep}], stdin}   -> NDJSON stream: {t:"start",id} {t:"o"|"e",d:base64} {t:"x",code,signal}
//   POST /stdin/<id>  raw body (header x-end: 1 closes stdin)      POST /kill/<id> {signal}
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, chmodSync, symlinkSync, lstatSync } from 'node:fs';
import { dirname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HOME = homedir();
const MODULES = process.env.NEON_ENGINE_MODULES || '/opt/engines/lib/node_modules';
// The only programs this agent starts. Anything else is refused.
export const PROGRAMS = {
  codex: { bin: process.execPath, pre: [`${MODULES}/@openai/codex/bin/codex.js`], check: `${MODULES}/@openai/codex/bin/codex.js` },
  opencode: { bin: `${MODULES}/opencode-ai/bin/opencode.exe`, pre: [], check: `${MODULES}/opencode-ai/bin/opencode.exe` },
};
const ENV_KEYS = /^(CODEX_HOME|OPENCODE_CONFIG|XDG_CONFIG_HOME|XDG_CACHE_HOME|XDG_DATA_HOME|LANG|NO_COLOR|TERM)$/;
const sha = (s) => createHash('sha256').update(String(s)).digest();
const underHome = (p) => { const n = normalize(String(p ?? '')); return n.startsWith(`${HOME}/`) && !n.split('/').includes('..') ? n : null; };

export function status() {
  return {
    codex: { installed: existsSync(PROGRAMS.codex.check), loggedIn: existsSync(`${HOME}/.codex/auth.json`) },
    opencode: { installed: existsSync(PROGRAMS.opencode.check), signedIn: existsSync(`${HOME}/.local/share/opencode/auth.json`) },
  };
}

export function createEngineAgent({ token, log = console.log }) {
  const want = sha(token); const procs = new Map();
  const authed = (req) => { const got = sha(String(req.headers.authorization ?? '').replace(/^Bearer /, '')); return timingSafeEqual(got, want); };
  const body = (req, max = 64e6) => new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
  const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };

  return createServer(async (req, res) => {
    try {
      if (!authed(req)) return json(res, 401, { error: 'unauthorized' });
      const url = new URL(req.url, 'http://x'), parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && url.pathname === '/status') return json(res, 200, status());
      if (req.method === 'POST' && url.pathname === '/spawn') {
        const b = JSON.parse((await body(req)).toString('utf8'));
        const prog = PROGRAMS[b.bin]; if (!prog) return json(res, 400, { error: `program '${b.bin}' is not offered here` });
        if (!Array.isArray(b.args) || b.args.some((a) => typeof a !== 'string')) return json(res, 400, { error: 'args must be strings' });
        const env = { PATH: '/opt/engines/bin:/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8' };
        for (const [k, v] of Object.entries(b.env ?? {})) { if (!ENV_KEYS.test(k) || typeof v !== 'string') continue; if (/HOME|CONFIG|XDG/.test(k) && !underHome(v) && v !== HOME) continue; env[k] = v; }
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
        child.stdout.on('data', (d) => send({ t: 'o', d: d.toString('base64') })); child.stderr.on('data', (d) => send({ t: 'e', d: d.toString('base64') }));
        child.stdin?.on('error', () => {});
        const killAll = (sig = 'SIGKILL') => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch {} } };
        let closed = false;
        child.on('error', (e) => { send({ t: 'x', code: 127, signal: null, error: e.message }); });
        child.on('close', (code, signal) => { closed = true; procs.delete(id); for (const p of temp) rmSync(p, { force: true }); send({ t: 'x', code, signal }); res.end(); });
        res.on('close', () => { if (!closed) killAll(); }); // Neon went away: the run ends with it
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
