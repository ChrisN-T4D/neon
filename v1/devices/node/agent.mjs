#!/usr/bin/env node
// Neon node: a small program on a device that DIALS OUT to Neon and runs what Neon asks, inside the device's own rules.
// One program for every kind of device (Node 20+, no dependencies):
//   paired   a PC or Linux machine you pair from Settings > Devices. Commands, files, a sandbox (WSL2 on Windows), and on Windows
//            desktop control (with the red border and stop key) and presence. Config: ~/.neon-node/config.json
//   device   Neon's workspace container: commands, files, credential runs. Config from the environment (below).
//   sandbox  Neon's sandbox containers: throwaway workspaces only.
// Pair a device once:  node agent.mjs pair https://neon.example.com 1234-5678 [--name my-pc]
// Environment (containers): NEON_NODE_URL, NEON_NODE_TOKEN_FILE, NEON_NODE_MODE=device|sandbox, NEON_NODE_CONFIG (another config file)
// Protocol: POST /node/hello, GET /node/stream (server-sent events: "call" {id, op, args}), POST /node/result {id, ok, data|error}, POST /node/event
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { hostname, platform, arch, release, uptime } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION, WIN, HOME, CFG, SAFE_ENV, exec, psArgs, isProtected, liftOf, protectedWhy, protectedText, refuse, log } from './lib/base.mjs';
import { readFile, listDir, findFiles, searchFiles, gitInfo, writeFileSafe, editFileSafe, deleteFileSafe, undoWrite } from './ops/files.mjs';
import { sandboxIso } from './ops/sandbox-iso.mjs';
import { sandboxContainer, SANDBOX_DIR } from './ops/sandbox-container.mjs';
import { desktop, guardStart, guardStop, guard, hasDesktop } from './ops/desktop.mjs';
import { startPresence, getPresence } from './ops/presence.mjs';
import { modelReport } from './ops/engines.mjs';
import { mcpHost, closeMcpHost } from './ops/mcp-host.mjs';
import { update, canUpdate } from './ops/update.mjs';
import { loadSettings, permissionFor, remoteSave, PERMISSIONS } from './lib/settings.mjs';

const CFG_FILE = process.env.NEON_NODE_CONFIG || join(HOME, '.neon-node', 'config.json');

// ---- the operations, per mode. Anything not listed for a mode is refused by the node itself.
const run = (a) => {
  if (typeof a.cmd !== 'string' || !a.cmd.trim() || a.cmd.length > 8000) refuse('cmd must be 1-8000 characters');
  const why = protectedWhy(a.cmd, liftOf(a), { command: true }); if (why) refuse(protectedText(why, 'refused: that command names a protected path on this device'));
  const timeout = Math.min(Number(a.timeout) || 60, CFG.mode === 'device' ? 600 : 300);
  if (WIN) return exec('powershell.exe', psArgs(a.cmd), { cwd: a.cwd, timeout });
  return CFG.mode === 'device'
    ? exec('bash', ['-c', a.cmd], { cwd: a.cwd || HOME, timeout, env: { ...SAFE_ENV, PATH: `${HOME}/.local/bin:${SAFE_ENV.PATH}` } })
    : exec('sh', ['-c', a.cmd], { cwd: a.cwd, timeout });
};
// One program, no shell, with environment Neon injected (a credential). The output goes back raw: Neon blanks the values.
const runArgv = (a) => {
  if (!Array.isArray(a.argv) || !a.argv.length || a.argv.some((x) => typeof x !== 'string')) refuse('argv must be a list of strings');
  const env = CFG.fullEnv ? { ...process.env } : { ...SAFE_ENV, PATH: `${HOME}/.local/bin:${SAFE_ENV.PATH}` };
  for (const [k, v] of Object.entries(a.env ?? {})) if (/^[A-Z_][A-Z0-9_]{0,63}$/.test(k) && typeof v === 'string') env[k] = v;
  return exec(a.argv[0], a.argv.slice(1), { cwd: a.cwd || HOME, timeout: Math.min(Number(a.timeout) || 30, 900), env, raw: true });
};
const files = { read_file: readFile, list_dir: listDir, find_files: findFiles, search_files: searchFiles, git_info: gitInfo, write_file: (a) => writeFileSafe(a.path, a.content, liftOf(a)), edit_file: (a) => editFileSafe(a.path, a.old_text, a.new_text, { replaceAll: !!a.replace_all, lift: liftOf(a) }), delete_file: (a) => deleteFileSafe(a.path, liftOf(a)), undo: undoWrite };
const OPS = {
  sandbox: { sandbox: (op, a) => sandboxContainer(op, a) },
  // mcp: the local MCP servers in ops/mcp-host.mjs (REA, Codebase Memory). Only the workspace container offers them: never a paired PC.
  device: { run, run_argv: runArgv, ...files, mcp: (a) => mcpHost(a) },
  paired: { run, run_argv: runArgv, ...files, sandbox: (op, a) => sandboxIso(op, a), update: (a) => update(a),
    desktop: (a) => desktop(a.argv), guard_start: (a) => guardStart(a.seconds, a.label), guard_stop: () => guardStop(), guard_status: () => ({ guard: guard.proc ? 'up' : 'down', halted: guard.halted }),
    // this PC's own settings, for Neon's Settings page (the tray app's Settings window edits the same file on the PC itself)
    settings_get: () => { const c = loadSettings(); return { settings: c.value, error: c.error, labels: PERMISSIONS }; },
    settings_set: (a) => remoteSave(a.settings) },
};

// Which coding CLIs this device has: `<name> --version` for each plain program name Neon lists in the call. Answers { name: first line | null }.
// A sandbox container reports none. Names are checked, so nothing here is a shell string. Only asked for when Neon sends `clis` (other `info` calls stay quick).
const CLI_NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
async function cliVersions(names) {
  const out = {};
  if (CFG.mode === 'sandbox') return out;
  for (const n of names.filter((x) => typeof x === 'string' && CLI_NAME.test(x)).slice(0, 12)) {
    const r = await (WIN ? exec('cmd.exe', ['/d', '/s', '/c', `${n} --version`], { timeout: 10 }) : exec(n, ['--version'], { timeout: 8 })); // .cmd shims on Windows need cmd.exe
    out[n] = r.code === 0 ? (`${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 80) ?? null) : null;
  }
  return out;
}

async function info(a = {}) {
  const tool = async (c, args = ['--version']) => (await exec(c, args, { timeout: 8 })).stdout.split('\n')[0].trim() || null;
  const wsl = WIN && CFG.mode === 'paired' ? (await exec('wsl.exe', ['-e', 'sh', '-c', 'echo ok'], { timeout: 15 })).stdout.trim() === 'ok' : false;
  let freeDisk = null; if (!WIN) try { freeDisk = (await exec('df', ['-h', CFG.mode === 'sandbox' ? SANDBOX_DIR : HOME], { timeout: 8 })).stdout.trim().split('\n').at(-1).split(/\s+/)[3]; } catch {}
  return { hostname: hostname(), os: `${platform()} ${release()}`, arch: arch(), node: process.version, uptimeHours: Math.round(uptime() / 3600), version: VERSION, mode: CFG.mode,
    shell: WIN ? 'powershell' : 'posix', desktop: CFG.mode === 'paired' && hasDesktop(), sandbox: CFG.mode === 'sandbox' ? 'container' : CFG.mode === 'device' ? 'none' : WIN ? (wsl ? 'wsl' : 'none') : 'namespaces',
    toolchain: { python: await tool(WIN ? 'python' : 'python3'), git: await tool('git'), node: process.version, ...(WIN ? {} : { gcc: await tool('gcc') }) }, ...(Array.isArray(a.clis) ? { clis: await cliVersions(a.clis) } : {}), freeDisk };
}

export async function handle(op, a = {}) {
  if (op === 'info') return info(a);
  const ops = OPS[CFG.mode] ?? refuse(`unknown node mode '${CFG.mode}'`);
  if (CFG.mode === 'paired') { // this PC's own settings: a switch that is off refuses the operation here, whatever Neon allowed
    const need = permissionFor(op), c = loadSettings();
    if (need && !c.value.permissions[need]) refuse(c.error ? `this PC's settings file is broken (${c.error}), so it allows nothing until that is fixed` : `this PC's settings turn off "${PERMISSIONS[need]}"`);
  }
  if (op.startsWith('sandbox_')) { if (!ops.sandbox) refuse(`this node has no sandbox; '${op}' is not offered here`); return ops.sandbox(op, a); }
  if (!ops[op]) refuse(CFG.mode === 'sandbox' ? `this node is a sandbox; '${op}' is not offered here` : `unknown operation '${op}'`);
  return ops[op](a);
}

// ---- config: the containers get theirs from the environment; a paired device from ~/.neon-node/config.json (written by `pair`)
export function loadConfig() {
  const envMode = process.env.NEON_NODE_MODE;
  if (envMode === 'device' || envMode === 'sandbox') {
    const tokenFile = process.env.NEON_NODE_TOKEN_FILE || '/run/secrets/node/token';
    if (!existsSync(tokenFile)) throw new Error(`missing ${tokenFile}`);
    return { mode: envMode, url: (process.env.NEON_NODE_URL || 'http://neon:8791').replace(/\/$/, ''), token: readFileSync(tokenFile, 'utf8').trim(), name: process.env.NEON_NODE_NAME || envMode, fullEnv: false };
  }
  if (!existsSync(CFG_FILE)) throw new Error(`missing ${CFG_FILE}: pair this device first (node agent.mjs pair <Neon address> <code>)`);
  const c = JSON.parse(readFileSync(CFG_FILE, 'utf8'));
  return { ...c, mode: 'paired', url: String(c.url).replace(/\/$/, ''), fullEnv: true };
}

// ---- pairing: trade the one-time code from Settings > Devices for this device's own token, and keep it in a file only this user can read
export async function pair(url, code, { file = CFG_FILE, fetchImpl = fetch } = {}) {
  if (!/^https?:\/\//.test(url ?? '')) throw new Error('give Neon\'s address, like https://neon.example.com');
  if (!/^\d{4}[-\s]?\d{4}$/.test(code ?? '')) throw new Error('give the 8-digit code from Settings > Devices');
  const base = url.replace(/\/$/, '');
  const r = await fetchImpl(`${base}/node/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, hostname: hostname(), version: VERSION }), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Neon refused the code: ${j.error ?? r.status}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ url: base, token: j.token, name: j.id, platform: j.platform }, null, 1), { mode: 0o600 }); try { chmodSync(file, 0o600); } catch {}
  return { name: j.id, file };
}

// ---- connection: hello, hold the stream, answer calls, reconnect forever
export async function main() {
  process.on('exit', closeMcpHost); // the local MCP servers end with the node
  Object.assign(CFG, loadConfig());
  const H = { authorization: `Bearer ${CFG.token}`, 'content-type': 'application/json' };
  const post = (path, body) => fetch(`${CFG.url}${path}`, { method: 'POST', headers: H, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const maxRunning = CFG.mode === 'paired' ? 4 : 6;
  let delay = 1000, running = 0;
  if (CFG.mode === 'paired') startPresence();
  // what this device offers, from what it can do and (paired) what its settings allow; worked out again at every hello
  const capsNow = () => {
    if (CFG.mode !== 'paired') return CFG.mode === 'sandbox' ? ['sandbox'] : ['control'];
    const p = loadSettings().value.permissions;
    return [...(p.commands || p.readFiles || p.writeFiles ? ['control'] : []), ...(p.sandbox ? ['sandbox'] : []), ...(hasDesktop() && (p.desktopLook || p.desktopAct) ? ['desktop'] : []),
      ...(WIN && CFG.presence !== false && p.presence ? ['presence'] : []), ...(canUpdate() ? ['update'] : []), ...(CFG.caps ?? [])];
  };
  for (;;) {
    try {
      const i = await info();
      const caps = capsNow(), seenSettings = loadSettings().mtime;
      const hr = await post('/node/hello', { hostname: i.hostname, os: i.os, version: VERSION, home: HOME, shell: i.shell, mode: CFG.mode, caps: i.sandbox === 'none' ? caps.filter((c) => c !== 'sandbox') : caps });
      if (!hr.ok) throw new Error(`hello refused (${hr.status})`);
      // Neon, the phone app and this node share one version; say Neon's, so the tray (which reads these lines) can offer the update.
      { const nv = (await hr.json().catch(() => ({})))?.neonVersion; if (typeof nv === 'string' && /^\d+\.\d+\.\d+$/.test(nv)) log(`neon version ${nv} (this device ${VERSION})`); }
      const ac = new AbortController(); let lastData = Date.now();
      // a dead stream ends after a minute of silence; a change to this PC's settings reconnects at once, so the next hello carries the new caps
      const watchdog = setInterval(() => { if (Date.now() - lastData > 60000) ac.abort(); else if (CFG.mode === 'paired' && loadSettings().mtime !== seenSettings) { log('settings changed: reconnecting'); ac.abort(); } }, 3000);
      const r = await fetch(`${CFG.url}/node/stream`, { headers: { authorization: H.authorization }, signal: ac.signal });
      if (!r.ok) { clearInterval(watchdog); throw new Error(`stream refused (${r.status})`); }
      log(`connected to ${CFG.url} as ${CFG.name ?? 'a'} ${CFG.mode} node`); delay = 1000; let buf = ''; const dec = new TextDecoder();
      const presenceTimer = setInterval(() => { const p = getPresence(); if (CFG.mode === 'paired' && !loadSettings().value.permissions.presence) return; if (p && Date.now() - p.at < 60000) post('/node/event', { type: 'presence', idleSeconds: p.idleSeconds, app: p.app }).catch(() => {}); }, 20000);
      // The models this PC serves (only engines it offers in its settings), for Neon's model slots: now, then every 15 s while connected.
      const reportModels = () => modelReport().then((models) => post('/node/event', { type: 'models', models })).catch(() => {});
      let modelsTimer = null; if (CFG.mode === 'paired') { reportModels(); modelsTimer = setInterval(reportModels, 15000); }
      try {
        for await (const chunk of r.body) {
          lastData = Date.now(); buf += dec.decode(chunk, { stream: true }); let n;
          while ((n = buf.indexOf('\n\n')) >= 0) {
            const blk = buf.slice(0, n); buf = buf.slice(n + 2);
            if (!/^event: call$/m.test(blk)) continue; const call = JSON.parse(/^data: (.*)$/m.exec(blk)[1]);
            if (running >= maxRunning) { post('/node/result', { id: call.id, ok: false, error: `node is busy (${maxRunning} calls running)` }).catch(() => {}); continue; }
            running++;
            handle(call.op, call.args).then((data) => post('/node/result', { id: call.id, ok: true, data }), (e) => post('/node/result', { id: call.id, ok: false, error: e.message }))
              .catch((e) => log('result failed', e.message)).finally(() => { running--; });
          }
        }
      } finally { clearInterval(watchdog); clearInterval(presenceTimer); clearInterval(modelsTimer); }
      log('stream ended');
    } catch (e) { log('disconnected:', String(e.message || e).slice(0, 120)); }
    await new Promise((r) => setTimeout(r, delay)); delay = Math.min(delay * 2, 30000);
  }
}

export { isProtected };
export const _setConfig = (c) => { for (const k of Object.keys(CFG)) delete CFG[k]; Object.assign(CFG, { mode: 'paired', fullEnv: true, ...c }); }; // tests

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'pair') {
    pair(rest[0], rest[1]).then((r) => console.log(`Paired as '${r.name}'. The token is in ${r.file} (only you can read it). Start the node: node agent.mjs`), (e) => { console.error(e.message); process.exit(1); });
  } else main().catch((e) => { console.error(e.message); process.exit(2); });
}
