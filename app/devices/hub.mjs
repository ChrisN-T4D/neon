import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync, statSync } from 'node:fs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const eq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

// Paired devices. Each has its own long random token; only the hash is stored, so a copy of this file cannot impersonate a node.
export class NodeRegistry {
  constructor({ file, now = () => new Date() }) { this.file = file; this.now = now; this.nodes = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; this.mtime = existsSync(file) ? statSync(file).mtimeMs : 0; }
  #save() { writeFileSync(this.file, JSON.stringify(this.nodes, null, 1), { mode: 0o600 }); chmodSync(this.file, 0o600); this.mtime = statSync(this.file).mtimeMs; }
  #fresh() { try { const m = statSync(this.file).mtimeMs; if (m !== this.mtime) { this.nodes = JSON.parse(readFileSync(this.file, 'utf8')); this.mtime = m; } } catch {} } // a node added by the CLI is seen without a restart
  add(name, { platform = 'linux', shell = platform === 'windows' ? 'powershell' : 'posix' } = {}) {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) throw new Error('node name: lowercase letters, digits, hyphens');
    this.#fresh(); if (this.nodes[name]) throw new Error(`node '${name}' already exists (remove it first to pair again)`);
    const token = randomBytes(32).toString('base64url');
    this.nodes[name] = { id: name, tokenHash: sha(token), platform, shell, createdAt: this.now().toISOString(), lastSeen: null, caps: [], hostname: null, version: null };
    this.#save(); return { id: name, token };
  }
  // A node whose token was made outside (./neon setup writes one per container): record its hash, or update it if the token changed.
  ensure(name, token, { platform = 'linux', shell = 'posix' } = {}) {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) throw new Error('node name: lowercase letters, digits, hyphens');
    if (typeof token !== 'string' || token.length < 20) throw new Error(`node '${name}': token too short`);
    this.#fresh(); const h = sha(token), n = this.nodes[name];
    if (n && eq(n.tokenHash, h)) return n;
    this.nodes[name] = { ...(n ?? { id: name, createdAt: this.now().toISOString(), lastSeen: null, caps: [], hostname: null, version: null }), tokenHash: h, platform, shell };
    this.#save(); return this.nodes[name];
  }
  remove(name) { const had = !!this.nodes[name]; delete this.nodes[name]; this.#save(); return had; }
  authenticate(token) { this.#fresh(); if (typeof token !== 'string' || token.length < 20) return null; const h = sha(token); return Object.values(this.nodes).find((n) => eq(n.tokenHash, h)) ?? null; }
  update(id, patch) { this.#fresh(); if (!this.nodes[id]) return; Object.assign(this.nodes[id], patch); this.#save(); }
  list() { this.#fresh(); return Object.values(this.nodes).map(({ tokenHash, ...n }) => n); }
}

// Live connections. A node dials OUT and holds an event stream open; the shell sends it calls on that stream and the node answers with
// POST /node/result. The shell therefore holds no credentials for the device, and the device decides what it will do.
export class NodeHub {
  constructor({ registry, now = () => Date.now(), heartbeatMs = 15000, defaultTimeoutMs = 60000 }) {
    Object.assign(this, { registry, now, heartbeatMs, defaultTimeoutMs }); this.conns = new Map(); this.pending = new Map(); this.seq = 0; this.presence = new Map();
  }
  attach(id, res) {
    this.conns.get(id)?.close?.(); // a node has one connection; a new one replaces the old
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const conn = { res, since: this.now(), close: () => { try { res.end(); } catch {} } };
    conn.timer = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, this.heartbeatMs); conn.timer.unref?.();
    this.conns.set(id, conn); res.write(`event: ready\ndata: ${JSON.stringify({ id, at: new Date(this.now()).toISOString() })}\n\n`);
    this.registry.update(id, { lastSeen: new Date(this.now()).toISOString() });
    res.on('close', () => { clearInterval(conn.timer); if (this.conns.get(id) === conn) { this.conns.delete(id); this.#failAll(id, 'node disconnected'); } });
  }
  #failAll(id, why) { for (const [cid, p] of this.pending) if (p.nodeId === id) { clearTimeout(p.timer); this.pending.delete(cid); p.reject(Object.assign(new Error(why), { nodeOffline: true })); } }
  online(id) { return this.conns.has(id); }
  // A removed device loses its live connection at once (its token no longer authenticates, so it cannot dial back).
  disconnect(id) { const c = this.conns.get(id); if (!c) return false; this.conns.delete(id); clearInterval(c.timer); c.close(); this.#failAll(id, 'node removed'); this.presence.delete(id); return true; }
  call(id, op, args = {}, { timeoutMs = this.defaultTimeoutMs } = {}) {
    const conn = this.conns.get(id); if (!conn) return Promise.reject(Object.assign(new Error(`node '${id}' is offline`), { nodeOffline: true }));
    const cid = `c${++this.seq}-${randomBytes(4).toString('hex')}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(cid); reject(Object.assign(new Error(`node '${id}' did not answer in ${Math.round(timeoutMs / 1000)}s`), { timeout: true })); }, timeoutMs);
      this.pending.set(cid, { nodeId: id, resolve, reject, timer });
      try { conn.res.write(`event: call\ndata: ${JSON.stringify({ id: cid, op, args })}\n\n`); } catch (e) { clearTimeout(timer); this.pending.delete(cid); reject(Object.assign(e, { nodeOffline: true })); }
    });
  }
  // a node can only answer calls that were sent to IT
  result(nodeId, { id, ok, data, error }) {
    const p = this.pending.get(id); if (!p || p.nodeId !== nodeId) return false;
    clearTimeout(p.timer); this.pending.delete(id); ok ? p.resolve(data) : p.reject(Object.assign(new Error(String(error ?? 'node error').slice(0, 500)), { fromNode: true })); return true;
  }
  // Presence: how long since the user touched a device, and the NAME of the program in front (no window titles). Fresh = reported in the last 90 s.
  setPresence(id, { idleSeconds, app }) { this.presence.set(id, { idleSeconds: Math.max(0, Math.min(Number(idleSeconds) || 0, 864000)), app: String(app ?? '').replace(/[^A-Za-z0-9._ -]/g, '').slice(0, 40), at: this.now() }); }
  activeNode() { let best = null; for (const [id, p] of this.presence) { if (this.now() - p.at > 90000 || !this.online(id)) continue; if (p.idleSeconds < 300 && (!best || p.idleSeconds < best.idleSeconds)) best = { id, ...p }; } return best; }
  presenceSummary() {
    const a = this.activeNode(); if (a) return `The user is at ${a.id} right now (active ${a.idleSeconds < 10 ? 'just now' : `${a.idleSeconds}s ago`}${a.app ? `, using ${a.app}` : ''}).`;
    const seen = [...this.presence].filter(([id]) => this.online(id)).map(([id, p]) => `${id} (idle ${Math.round(p.idleSeconds / 60)} min)`);
    return seen.length ? `The user is not active on a computer right now (${seen.join(', ')}).` : null;
  }
  status() { return this.registry.list().map((n) => ({ ...n, online: this.online(n.id), connectedSince: this.conns.get(n.id) ? new Date(this.conns.get(n.id).since).toISOString() : null })); }
}
