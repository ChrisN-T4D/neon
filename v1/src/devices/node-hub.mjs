import crypto from 'node:crypto';
import path from 'node:path';
import EventEmitter from 'node:events';
import { DATA_DIR, ensureDir, readJson, writeJsonAtomic } from '../config.mjs';

const PING_INTERVAL_MS = 15000;
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function now() {
  return Date.now();
}

function makeError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeNode(node) {
  if (!node || typeof node !== 'object') return null;

  const id = String(node.id || '');
  if (!id) return null;

  return {
    id,
    hostname: String(node.hostname || ''),
    platform: String(node.platform || 'unknown'),
    tokenHash: String(node.tokenHash || ''),
    pairedAt: node.pairedAt ?? now(),
    lastSeen: node.lastSeen ?? node.pairedAt ?? now(),
    meta: node.meta && typeof node.meta === 'object' ? node.meta : {},
  };
}

function normalizeInfo(info) {
  if (!info || typeof info !== 'object') return {};

  const out = {};

  if (info.hostname !== undefined) out.hostname = String(info.hostname);
  if (info.os !== undefined) out.os = String(info.os);
  if (info.version !== undefined) out.version = String(info.version);
  if (info.home !== undefined) out.home = String(info.home);
  if (info.shell !== undefined) out.shell = String(info.shell);
  if (info.mode !== undefined) out.mode = String(info.mode);
  if (info.caps !== undefined) out.caps = info.caps;

  return out;
}

function safeEnd(res) {
  if (!res || res.writableEnded) return;

  try {
    res.end();
  } catch {
    // Ignore already-destroyed responses.
  }
}

function safeDestroy(res) {
  if (!res || res.destroyed) return;

  try {
    res.destroy();
  } catch {
    // Ignore already-destroyed responses.
  }
}

export class NodeHub extends EventEmitter {
  #dataDir;
  #nodesPath;
  #neonVersion;
  #nodes = {};
  #pendingCodes = new Map();
  #streams = new Map();
  #pendingCalls = new Map();
  #callSeq = 0;

  constructor({ dataDir = DATA_DIR, neonVersion = '1.0.0' } = {}) {
    super();

    this.#dataDir = ensureDir(dataDir);
    this.#nodesPath = path.join(this.#dataDir, 'nodes.json');
    this.#neonVersion = neonVersion;

    const raw = readJson(this.#nodesPath, { nodes: {} });

    if (raw && typeof raw === 'object' && raw.nodes && typeof raw.nodes === 'object') {
      for (const node of Object.values(raw.nodes)) {
        const normalized = normalizeNode(node);
        if (normalized) {
          this.#nodes[normalized.id] = normalized;
        }
      }
    }
  }

  createPairingCode({ name = 'my-pc', platform = 'windows' } = {}) {
    this.#prunePendingCodes();

    const code = String(crypto.randomInt(10000000, 99999999));
    const expiresAt = now() + CODE_TTL_MS;

    this.#pendingCodes.set(code, {
      name: String(name),
      platform: String(platform),
      expiresAt,
      attempts: 0,
    });

    return {
      code,
      name: String(name),
      platform: String(platform),
      expiresAt,
    };
  }

  pair({ code, hostname, version }) {
    this.#prunePendingCodes();

    const entry = this.#pendingCodes.get(String(code));

    if (!entry) {
      throw makeError('Invalid pairing code', 403);
    }

    if (now() > entry.expiresAt) {
      this.#pendingCodes.delete(String(code));
      throw makeError('Pairing code expired', 403);
    }

    if (entry.attempts >= MAX_CODE_ATTEMPTS) {
      this.#pendingCodes.delete(String(code));
      throw makeError('Too many pairing attempts', 403);
    }

    this.#pendingCodes.delete(String(code));

    const id = entry.name.toLowerCase().replace(/[^a-z0-9_-]/g, '-') || 'pc-node';
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(token);
    const ts = now();

    this.#nodes[id] = {
      id,
      hostname: String(hostname || id),
      platform: entry.platform,
      tokenHash,
      pairedAt: ts,
      lastSeen: ts,
      meta: version ? { version: String(version) } : {},
    };
    this.#save();
    this.emit('devices', this.list());

    return { id, token, platform: entry.platform };
  }

  authenticate(authHeader) {
    if (!authHeader || typeof authHeader !== 'string') return null;
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    const hash = sha256Hex(match[1].trim());
    for (const node of Object.values(this.#nodes)) {
      if (node.tokenHash && node.tokenHash.length === hash.length) {
        try {
          if (crypto.timingSafeEqual(Buffer.from(node.tokenHash), Buffer.from(hash))) {
            return node;
          }
        } catch {}
      }
    }
    return null;
  }

  hello(nodeId, info = {}) {
    const node = this.#nodes[nodeId];
    if (!node) throw makeError(`Unknown device: ${nodeId}`, 404);
    const norm = normalizeInfo(info);
    if (norm.hostname) node.hostname = norm.hostname;
    node.meta = { ...(node.meta || {}), ...norm };
    node.lastSeen = now();
    this.#save();
    this.emit('devices', this.list());
    return { ok: true, id: nodeId, neonVersion: this.#neonVersion };
  }

  attachStream(nodeId, req, res) {
    const prev = this.#streams.get(nodeId);
    if (prev) {
      clearInterval(prev.pingTimer);
      safeEnd(prev.res);
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`event: ready\ndata: ${JSON.stringify({ id: nodeId, at: new Date().toISOString() })}\n\n`);

    const pingTimer = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(pingTimer);
      }
    }, PING_INTERVAL_MS);

    const streamRec = {
      res,
      pingTimer,
      connectedAt: now(),
      presence: null,
      models: [],
    };
    this.#streams.set(nodeId, streamRec);
    if (this.#nodes[nodeId]) {
      this.#nodes[nodeId].lastSeen = now();
    }
    this.emit('devices', this.list());

    req.on('close', () => {
      clearInterval(pingTimer);
      if (this.#streams.get(nodeId) === streamRec) {
        this.#streams.delete(nodeId);
        this.emit('devices', this.list());
      }
    });
  }

  handleResult(nodeId, { id, ok, data, error } = {}) {
    const pending = this.#pendingCalls.get(id);
    if (!pending || pending.nodeId !== nodeId) return false;
    clearTimeout(pending.timer);
    this.#pendingCalls.delete(id);
    if (this.#nodes[nodeId]) this.#nodes[nodeId].lastSeen = now();
    if (ok) pending.resolve(data);
    else pending.reject(new Error(error || `Device ${nodeId} operation failed`));
    return true;
  }

  handleEvent(nodeId, ev = {}) {
    const stream = this.#streams.get(nodeId);
    if (this.#nodes[nodeId]) this.#nodes[nodeId].lastSeen = now();
    if (stream) {
      if (ev.type === 'presence') stream.presence = { idleSeconds: ev.idleSeconds, app: ev.app, at: now() };
      if (ev.type === 'models' && Array.isArray(ev.models)) stream.models = ev.models;
    }
    this.emit('telemetry', { nodeId, ...ev });
  }

  call(nodeId, op, args = {}, { timeoutMs = 60000 } = {}) {
    const stream = this.#streams.get(nodeId);
    if (!stream) {
      return Promise.reject(new Error(`Device "${nodeId}" is offline`));
    }
    this.#callSeq += 1;
    const id = `c${this.#callSeq}-${crypto.randomBytes(4).toString('hex')}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingCalls.delete(id);
        reject(new Error(`Device "${nodeId}" timed out on op "${op}" after ${timeoutMs}ms`));
      }, timeoutMs);
      this.#pendingCalls.set(id, { nodeId, resolve, reject, timer });
      try {
        stream.res.write(`event: call\ndata: ${JSON.stringify({ id, op, args })}\n\n`);
      } catch (err) {
        clearTimeout(timer);
        this.#pendingCalls.delete(id);
        reject(err);
      }
    });
  }

  list() {
    return Object.values(this.#nodes).map((n) => {
      const stream = this.#streams.get(n.id);
      return {
        id: n.id,
        hostname: n.hostname,
        platform: n.platform,
        online: Boolean(stream),
        pairedAt: n.pairedAt,
        lastSeen: n.lastSeen,
        meta: n.meta,
        presence: stream?.presence || null,
        models: stream?.models || [],
      };
    });
  }

  firstOnline(preferredId = null) {
    if (preferredId && this.#streams.has(preferredId)) return preferredId;
    const first = this.#streams.keys().next();
    return first.done ? null : first.value;
  }

  closeAll() {
    for (const pending of this.#pendingCalls.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('NodeHub closed'));
    }
    this.#pendingCalls.clear();
    for (const stream of this.#streams.values()) {
      clearInterval(stream.pingTimer);
      safeEnd(stream.res);
      safeDestroy(stream.res);
    }
    this.#streams.clear();
  }

  #prunePendingCodes() {
    const t = now();
    for (const [code, entry] of this.#pendingCodes.entries()) {
      if (t > entry.expiresAt) this.#pendingCodes.delete(code);
    }
  }

  #save() {
    writeJsonAtomic(this.#nodesPath, { nodes: this.#nodes });
  }
}
