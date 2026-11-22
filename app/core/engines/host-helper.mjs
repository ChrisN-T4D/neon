// Host-side, unprivileged compose helper. It accepts one JSON line per request on a
// private UNIX socket. The compose file list is captured when the service starts;
// callers cannot supply paths, images, flags, or shell text.
import { connect, createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

export const ACTIONS = Object.freeze({
  status: ['ps'],
  'install-engines': ['up', '-d', 'engines'],
  'install-board': ['up', '-d', 'board'],
  'install-maintenance': ['up', '-d', 'maintenance'],
  'restart-engines': ['restart', 'engines'],
  'restart-board': ['restart', 'board'],
  'restart-maintenance': ['restart', 'maintenance'],
});

export function validateHelperRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error('request must be a plain object');
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== 'action' || typeof input.action !== 'string' || !Object.hasOwn(ACTIONS, input.action)) throw new Error('action is not allowed');
  return { action: input.action };
}

export function createHostHelper({ socketPath, composeFiles = [], docker = 'docker', run = spawn, log = () => {} } = {}) {
  if (!socketPath) throw new Error('socketPath is required');
  const files = [...composeFiles].filter((x) => typeof x === 'string' && x.length > 0);
  const compose = ['compose', ...files.flatMap((f) => ['-f', f])];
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
    try { request = JSON.parse(line); const { action } = validateHelperRequest(request); log({ action }); await execute(action, socket); }
    catch (e) { log({ rejected: true, reason: String(e.message).slice(0, 120) }); write(socket, { ok: false, error: String(e.message).slice(0, 200) }); }
  }
  function write(socket, value) { if (socket.writable) socket.end(`${JSON.stringify(value)}\n`); }
  function execute(action, socket) {
    return new Promise((resolve) => {
      const child = run(docker, [...compose, ...ACTIONS[action]], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
      child.stdout?.on('data', (d) => { out += d; }); child.stderr?.on('data', (d) => { err += d; });
      child.on('error', (e) => { write(socket, { ok: false, error: e.message.slice(0, 200) }); resolve(); });
      child.on('close', (code) => { write(socket, { ok: code === 0, code, output: `${out}${err}`.slice(-4000) }); resolve(); });
    });
  }
  async function listen() {
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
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
