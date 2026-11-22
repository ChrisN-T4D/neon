import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync, statSync } from 'node:fs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const text = (v, n) => String(v ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, n);
const count = (v, max) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(n, max)) : 0; };
// A node's model report, cleaned: strings trimmed and capped, counts whole numbers in range, vram kept only when it is real numbers.
export function cleanModels(list) {
  if (!Array.isArray(list)) return [];
  const out = [], seen = new Set();
  for (const m of list.slice(0, 80)) {
    if (!m || typeof m !== 'object') continue;
    const id = text(m.id, 120), engine = text(m.engine, 40), key = `${engine}\n${id}`;
    if (!id || seen.has(key)) continue; seen.add(key);
    const v = m.vram, used = Number(v?.usedMiB), total = Number(v?.totalMiB);
    out.push({ id, engine, endpoint: text(m.endpoint, 80), concurrency: Math.max(1, count(m.concurrency, 64)), running: count(m.running, 1000), loaded: m.loaded === true,
      ...(v && Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= 0 ? { vram: { name: text(v.name, 60), usedMiB: Math.round(used), totalMiB: Math.round(total) } } : {}) });
  }
  return out;
}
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
    Object.assign(this, { registry, now, heartbeatMs, defaultTimeoutMs }); this.conns = new Map(); this.pending = new Map(); this.seq = 0; this.presence = new Map(); this.models = new Map(); this.listeners = new Set();
  }
  attach(id, res) {
    this.conns.get(id)?.close?.(); // a node has one connection; a new one replaces the old
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const conn = { res, since: this.now(), close: () => { try { res.end(); } catch {} } };
    conn.timer = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, this.heartbeatMs); conn.timer.unref?.();
    this.conns.set(id, conn); res.write(`event: ready\ndata: ${JSON.stringify({ id, at: new Date(this.now()).toISOString() })}\n\n`);
    this.registry.update(id, { lastSeen: new Date(this.now()).toISOString() });
    this.#emit('connect', id);
    res.on('close', () => { clearInterval(conn.timer); if (this.conns.get(id) === conn) { this.conns.delete(id); this.#failAll(id, 'node disconnected'); this.#emit('disconnect', id); } });
  }
  #failAll(id, why) { for (const [cid, p] of this.pending) if (p.nodeId === id) { clearTimeout(p.timer); this.pending.delete(cid); p.reject(Object.assign(new Error(why), { nodeOffline: true })); } }
  online(id) { return this.conns.has(id); }
  // Change feed for the model slots: fn(kind, nodeId) runs after a node connects, disconnects, is removed, or reports its models. A listener that throws is ignored.
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  #emit(kind, id) { for (const fn of this.listeners) { try { fn(kind, id); } catch {} } }
  // What a node says it serves: [{ id, engine, endpoint, concurrency, running, loaded, vram? }] from the node's own offered engines. Checked and capped here, never trusted as-is.
  setModels(id, models) {
    const cleaned = cleanModels(models), previous = this.models.get(id);
    const reportedEngines = new Set(cleaned.map((m) => m.engine));
    const unavailableEngines = new Set(cleaned.length ? (previous?.models ?? []).filter((m) => !reportedEngines.has(m.engine)).map((m) => m.engine) : (previous?.models ?? []).map((m) => m.engine));
    const retained = (previous?.models ?? []).filter((m) => unavailableEngines.has(m.engine));
    // Keep identities already discovered when a later probe finds no engine.
    // Slots can then mark them unavailable instead of making them look gone or idle.
    this.models.set(id, { at: this.now(), models: cleaned.length ? [...cleaned, ...retained] : (previous?.models ?? []), available: cleaned.length > 0, unavailableEngines: [...unavailableEngines] });
    this.#emit('models', id);
  }
  // One entry per paired device that has reported. The last report stays when the node goes offline (the slot list shows it as unknown). A removed device is not listed.
  reports() { return this.registry.list().filter((n) => this.models.has(n.id)).map((n) => ({ id: n.id, hostname: n.hostname ?? null, online: this.online(n.id), ...this.models.get(n.id) })); }
  // A removed device loses its live connection at once (its token no longer authenticates, so it cannot dial back).
  disconnect(id) {
    const c = this.conns.get(id); this.models.delete(id); this.presence.delete(id);
    if (c) { this.conns.delete(id); clearInterval(c.timer); c.close(); this.#failAll(id, 'node removed'); }
    this.#emit('disconnect', id); return !!c;
  }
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
