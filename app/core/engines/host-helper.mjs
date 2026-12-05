// Host-side, unprivileged compose helper. It accepts one JSON line per request on a
// private UNIX socket. The compose file list is captured when the service starts;
// callers cannot supply paths, images, flags, or shell text.
import { connect, createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ACTIONS = Object.freeze({
  status: ['ps'],
  services: ['--profile', '*', 'config', '--services'], // every service the compose files define, whatever profile it is in
  running: ['ps', '--services', '--status', 'running'],
  'install-engines': ['up', '-d', 'engines'],
  'install-board': ['up', '-d', 'board'],
  'install-maintenance': ['up', '-d', 'maintenance'],
  'restart-engines': ['restart', 'engines'],
  'restart-board': ['restart', 'board'],
  'restart-maintenance': ['restart', 'maintenance'],
  'restart-neon': ['restart', 'neon'],
});

// Actions that answer first and run after: restarting Neon cuts the connection of whoever asked.
export const REPLY_FIRST = Object.freeze(new Set(['restart-neon']));

// One install action per module that runs in containers: `install-addon-<id>` starts that module's profile and services. The words come from this
// install's own module manifests (never from a request), and only plain names are accepted, so a manifest cannot smuggle in a flag.
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export function moduleActions(modulesDir = fileURLToPath(new URL('../../../modules/', import.meta.url))) {
  const out = {};
  if (!existsSync(modulesDir)) return out;
  for (const d of readdirSync(modulesDir).sort()) {
    const f = join(modulesDir, d, 'module.json');
    if (!existsSync(f)) continue;
    let m; try { m = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    const c = m?.compose, services = c?.services;
    if (m?.core || !NAME.test(m?.id ?? '') || !NAME.test(c?.profile ?? '') || !Array.isArray(services) || !services.length || !services.every((x) => NAME.test(x ?? ''))) continue;
    out[`install-addon-${m.id}`] = ['--profile', c.profile, 'up', '-d', ...services];
  }
  return out;
}

// A module that keeps its containers' tokens in secrets/<dir>/<file> (compose.secrets in its manifest) gets `prepare-addon-<id>`: it makes the files that are
// missing (random, owner-only) and never touches one that exists. Native, not a shell command: only names from the manifest, checked, can reach the disk.
export function moduleSecrets(modulesDir = fileURLToPath(new URL('../../../modules/', import.meta.url))) {
  const out = {};
  if (!existsSync(modulesDir)) return out;
  for (const d of readdirSync(modulesDir).sort()) {
    const f = join(modulesDir, d, 'module.json');
    if (!existsSync(f)) continue;
    let m; try { m = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    const s = m?.compose?.secrets;
    if (m?.core || !NAME.test(m?.id ?? '') || !s || !NAME.test(s.dir ?? '') || !Array.isArray(s.files) || !s.files.length || !s.files.every((x) => NAME.test(x ?? ''))) continue;
    out[`prepare-addon-${m.id}`] = { dir: s.dir, files: [...s.files] };
  }
  return out;
}

export function ensureSecrets({ root, dir, files, rand = () => randomBytes(32).toString('hex') }) {
  const base = join(root, 'secrets', dir), created = [], kept = [];
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (!lstatSync(base).isDirectory()) throw new Error(`secrets/${dir} is not a folder`);
  for (const name of files) {
    const f = join(base, name);
    let st = null; try { st = lstatSync(f); } catch { /* not there yet */ }
    if (st) {
      if (!st.isFile()) throw new Error(`secrets/${dir}/${name} is not a plain file`); // a link or folder: refuse, never follow it
      if (st.size > 0) { kept.push(name); continue; }
    }
    writeFileSync(f, `${rand()}\n`, { mode: 0o600 }); chmodSync(f, 0o600); created.push(name);
  }
  return { created, kept };
}

export function validateHelperRequest(input, actions = ACTIONS) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error('request must be a plain object');
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== 'action' || typeof input.action !== 'string' || !Object.hasOwn(actions, input.action)) throw new Error('action is not allowed');
  return { action: input.action };
}

export function createHostHelper({ socketPath, composeFiles = [], docker = 'docker', run = spawn, log = () => {}, root = process.cwd(), natives = moduleSecrets(), actions = { ...moduleActions(), ...ACTIONS } } = {}) {
  if (!socketPath) throw new Error('socketPath is required');
  const files = [...composeFiles].filter((x) => typeof x === 'string' && x.length > 0);
  // A side-by-side install's own compose file (untracked) goes last, so nothing the helper recreates loses this machine's mounts.
  const local = 'side-config/compose.local.yaml';
  const compose = () => ['compose', ...[...files, ...(files.some((f) => f.includes('compose.side-')) && existsSync(join(root, local)) ? [local] : [])].flatMap((f) => ['-f', f])];
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let buf = '', handled = false;
    socket.setEncoding('utf8');
    socket.on('end', () => { if (!handled) socket.end(); });
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); handle(line, socket); }
    });
  });
  async function handle(line, socket) {
    let request;
    try { request = JSON.parse(line); const { action } = validateHelperRequest(request, { ...actions, ...natives }); log({ action }); await execute(action, socket); }
    catch (e) { log({ rejected: true, reason: String(e.message).slice(0, 120) }); write(socket, { ok: false, error: String(e.message).slice(0, 200) }); }
  }
  function write(socket, value) { if (socket.writable) socket.end(`${JSON.stringify(value)}\n`); }
  function execute(action, socket) {
    if (Object.hasOwn(natives, action)) { // a native action: no compose command, just the module's token files
      try { const r = ensureSecrets({ root, ...natives[action] }); write(socket, { ok: true, code: 0, output: `${r.created.length ? `made ${r.created.join(', ')}` : 'nothing to make'}${r.kept.length ? `; kept ${r.kept.join(', ')}` : ''}` }); }
      catch (e) { write(socket, { ok: false, error: String(e.message).slice(0, 200) }); }
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const first = REPLY_FIRST.has(action); if (first) write(socket, { ok: true, started: true });
      const child = run(docker, [...compose(), ...actions[action]], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
      child.stdout?.on('data', (d) => { out += d; }); child.stderr?.on('data', (d) => { err += d; });
      child.on('error', (e) => { if (!first) write(socket, { ok: false, error: e.message.slice(0, 200) }); else log({ action, error: e.message.slice(0, 120) }); resolve(); });
      child.on('close', (code) => { if (!first) write(socket, { ok: code === 0, code, output: `${out}${err}`.slice(-4000) }); else log({ action, code }); resolve(); });
    });
  }
  async function listen() {
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
    // The folders for module tokens exist (owner-only) before any container is created: if Docker made a missing bind-mount folder it would be root's, and the tokens could not be written.
    for (const n of Object.values(natives)) { try { mkdirSync(join(root, 'secrets', n.dir), { recursive: true, mode: 0o700 }); } catch { /* the prepare action reports it */ } }
    // Only remove a socket left by a stopped helper. A live helper must keep its socket.
    await new Promise((resolve, reject) => {
      const probe = connect(socketPath);
      probe.setTimeout(500);
      probe.once('connect', () => { probe.destroy(); reject(new Error('helper socket is already in use')); });
      probe.once('timeout', () => { probe.destroy(); reject(new Error('helper socket probe timed out')); });
      probe.once('error', (error) => {
        probe.destroy();
        if (error.code === 'ENOENT') return resolve();
        if (error.code !== 'ECONNREFUSED') return reject(error);
        try {
          if (!lstatSync(socketPath).isSocket()) throw new Error('helper socket path is not a socket');
          unlinkSync(socketPath);
          resolve();
        } catch (e) {
          if (e.code === 'ENOENT') resolve();
          else reject(e);
        }
      });
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.off('error', reject);
        try { chmodSync(socketPath, 0o600); resolve(server); }
        catch (e) { server.close(); reject(e); }
      });
    });
  }
  return { server, listen, execute };
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const socketPath = process.env.NEON_HELPER_SOCKET || `${process.env.XDG_RUNTIME_DIR || '/tmp'}/neon-compose.sock`;
  const composeFiles = String(process.env.NEON_COMPOSE_FILES || 'compose.yaml').split(',').filter(Boolean);
  createHostHelper({ socketPath, composeFiles, log: (event) => console.log(`helper ${JSON.stringify(event)}`) }).listen();
}
