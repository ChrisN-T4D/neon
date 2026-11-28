// Local MCP servers that live on THIS device, next to the user's files, reached by Neon through the node's own outbound link.
// Only Neon's workspace container offers them (mode `device`): that container holds the user's files and none of Neon's secrets, so a
// tool here can read no more than run_command already can. The shell itself never runs these programs (it holds every secret).
// The servers are a fixed allow-list (no program name ever comes from the call); each one is started on first use and kept running,
// one JSON-RPC message per line on stdin/stdout (the MCP stdio transport). Only tools/list and tools/call are relayed.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { HOME, SAFE_ENV, refuse } from '../lib/base.mjs';

const WORKSPACE = `${HOME}/workspace`;
const PATH = `/opt/engines/bin:${SAFE_ENV.PATH}`;
export const SERVERS = {
  rea: { command: '/opt/engines/bin/rea', args: ['mcp'], env: {} },
  'codebase-memory': { command: '/opt/engines/bin/codebase-memory-mcp', args: [], env: { CBM_ALLOWED_ROOT: WORKSPACE } },
};
const METHODS = new Set(['tools/list', 'tools/call']);

export function createMcpClient({ command, args = [], cwd, env, timeoutMs = 300000, label = command, spawnImpl = spawn }) {
  let child = null, ready = null, sequence = 0;
  const pending = new Map();
  const fail = (error) => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); } pending.clear(); child = null; ready = null; };
  const send = (msg) => child?.stdin.write(`${JSON.stringify(msg)}\n`);
  function request(method, params = {}) {
    if (!child) return Promise.reject(new Error(`${label} is not running`));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${label}: ${method} timed out`)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ jsonrpc: '2.0', id, method, params });
    });
  }
  function start() {
    if (ready) return ready;
    const cp = spawnImpl(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    child = cp;
    cp.stderr.on('data', () => {}); // servers log to stderr; nothing there is an answer
    createInterface({ input: cp.stdout }).on('line', (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      // A request FROM the server (it has a method and an id): this client offers no roots, sampling or elicitation, so say so instead of
      // leaving the server waiting. A notification (method, no id) needs no answer. Neither may be taken for an answer to one of ours.
      if (typeof m.method === 'string') { if (m.id != null) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported by this client' } }); return; }
      const p = m.id != null ? pending.get(m.id) : null; if (!p) return;
      pending.delete(m.id); clearTimeout(p.timer);
      if (m.error) p.reject(new Error(String(m.error.message || `${label} request failed`).slice(0, 500))); else p.resolve(m.result ?? {});
    });
    cp.once('error', (e) => fail(new Error(`cannot start ${label}: ${e.message}`)));
    cp.once('exit', (code, signal) => fail(new Error(`${label} exited (${signal || code})`)));
    cp.stdin.on('error', (e) => fail(e));
    ready = request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'neon', version: '1.0.0' } })
      .then(() => { send({ jsonrpc: '2.0', method: 'notifications/initialized' }); })
      .catch((e) => { try { cp.kill(); } catch {} fail(e); throw e; });
    return ready;
  }
  return {
    async request(method, params) { await start(); return request(method, params); },
    close() { try { child?.kill(); } catch {} },
  };
}

const clients = new Map();
export async function mcpHost(a = {}, { servers = SERVERS, make = createMcpClient } = {}) {
  const s = servers[a.server]; if (!s) refuse(`no local MCP server '${String(a.server).slice(0, 40)}' on this device`);
  if (!METHODS.has(a.method)) refuse(`only ${[...METHODS].join(' and ')} are relayed`);
  let c = clients.get(a.server);
  if (!c) { c = make({ command: s.command, args: s.args, cwd: WORKSPACE, env: { ...SAFE_ENV, PATH, ...s.env }, label: a.server }); clients.set(a.server, c); }
  const params = a.method === 'tools/call' ? { name: String(a.params?.name ?? ''), arguments: a.params?.arguments ?? {} } : {};
  return c.request(a.method, params);
}
export const closeMcpHost = () => { for (const c of clients.values()) c.close(); clients.clear(); };
