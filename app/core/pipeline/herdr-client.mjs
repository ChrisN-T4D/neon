// Minimal Unix-socket client for Herdr's protocol 22 NDJSON API (herdr --session neon server).
// Opens a fresh local Unix socket per request so Herdr restarts never leave stale half-open sockets.
import { createConnection } from 'node:net';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export function createHerdrClient({ socketPath, timeoutMs = 30000, connect = createConnection } = {}) {
  let seq = 0;
  const nextId = () => `neon-${++seq}-${randomBytes(3).toString('hex')}`;

  function call(method, params = {}, opts = {}) {
    const ms = opts.timeoutMs ?? timeoutMs;
    return new Promise((resolve, reject) => {
      if (!socketPath) return reject(new Error('Herdr socket path is not configured.'));
      let done = false, buf = '';
      const id = nextId();
      const sock = connect(socketPath);
      const finish = (err, val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { sock.destroy(); } catch {}
        if (err) reject(err); else resolve(val);
      };
      const timer = setTimeout(() => finish(new Error(`Herdr ${method} timed out after ${Math.round(ms / 1000)}s`)), ms);
      timer.unref?.();

      sock.on('connect', () => {
        try { sock.write(`${JSON.stringify({ id, method, params })}\n`); }
        catch (e) { finish(e); }
      });
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.id && msg.id !== id) continue;
          if (msg.error) {
            const code = msg.error.code ? `${msg.error.code}: ` : '';
            return finish(Object.assign(new Error(`Herdr ${method} failed (${code}${msg.error.message ?? 'unknown error'})`), { herdrCode: msg.error.code ?? null }));
          }
          if (msg.result !== undefined) return finish(null, msg.result);
        }
      });
      sock.on('error', (e) => finish(new Error(`Cannot reach Herdr at ${socketPath}: ${e.message}`)));
      sock.on('close', () => { if (!done) finish(new Error(`Herdr closed the connection before answering ${method}`)); });
    });
  }

  return {
    socketPath,
    available: () => !!socketPath && existsSync(socketPath),
    call,
    ping: () => call('ping', {}, { timeoutMs: 5000 }),
    snapshot: async () => (await call('session.snapshot', {}, { timeoutMs: 10000 })).snapshot,
    workspaceCreate: ({ cwd = null, label = null, env = {}, focus = false } = {}) =>
      call('workspace.create', { cwd, label, env, focus }),
    workspaceClose: (workspaceId, { closeGroup = false } = {}) =>
      call('workspace.close', { workspace_id: workspaceId, close_group: closeGroup }),
    workspaceFocus: (workspaceId) =>
      call('workspace.focus', { workspace_id: workspaceId }),
    agentStart: ({ name, kind, paneId, args = [], timeoutMs: startMs = 60000 }) =>
      call('agent.start', { name, kind, pane_id: paneId, args, timeout_ms: startMs }, { timeoutMs: startMs + 15000 }),
    agentPrompt: (target, text) =>
      call('agent.prompt', { target, text, wait: null }, { timeoutMs: 20000 }),
    agentRead: async (target, { source = 'recent_unwrapped', lines = 120 } = {}) =>
      (await call('agent.read', { target, source, format: 'text', lines, strip_ansi: true }, { timeoutMs: 15000 })).read,
    agentSendKeys: (target, keys) =>
      call('agent.send_keys', { target, keys }, { timeoutMs: 10000 }),
    paneRead: async (paneId, { source = 'recent_unwrapped', lines = 120 } = {}) =>
      (await call('pane.read', { pane_id: paneId, source, format: 'text', lines, strip_ansi: true }, { timeoutMs: 15000 })).read,
    paneSendText: (paneId, text) =>
      call('pane.send_text', { pane_id: paneId, text }, { timeoutMs: 10000 }),
    paneSendKeys: (paneId, keys) =>
      call('pane.send_keys', { pane_id: paneId, keys }, { timeoutMs: 10000 }),
  };
}
