import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, ensureDir, readJson, writeJsonAtomic } from '../config.mjs';

const WATCH_KINDS = new Set(['http', 'tcp', 'device']);
const PROMPT_KINDS = new Set(['prompt', 'ask']);

async function probeHttp(target, timeoutMs = 4000) {
  const url = /^https?:\/\//i.test(target) ? target : `http://${target}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (res.status < 500) return { ok: true, detail: `HTTP ${res.status}` };
  return { ok: false, detail: `HTTP ${res.status}` };
}

function probeTcp(target, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const idx = target.lastIndexOf(':');
    if (idx <= 0) return resolve({ ok: false, detail: 'Expected host:port' });
    const host = target.slice(0, idx).replace(/^\[|\]$/g, '');
    const port = Number(target.slice(idx + 1));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      return resolve({ ok: false, detail: 'Invalid host:port' });
    }
    const sock = net.createConnection({ host, port });
    let settled = false;
    const done = (ok, detail) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve({ ok, detail });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true, 'Port open'));
    sock.once('timeout', () => done(false, 'Timed out'));
    sock.once('error', (err) => done(false, err.code || err.message));
  });
}

/**
 * Clean recurring scheduler for Neon 1.0 (lightweight native watches + local-first prompts).
 * Native watches (http, tcp, device) probe directly without invoking an LLM or spamming chat.
 */
export class ScheduleManager {
  constructor({ dataDir = DATA_DIR, getWiredSession, nodeHub = null, probeDevice = null }) {
    this.filePath = path.join(ensureDir(dataDir), 'schedules.json');
    this.getWiredSession = getWiredSession;
    this.nodeHub = nodeHub;
    this.probeDevice = probeDevice;
    this.items = (readJson(this.filePath, { items: [] }).items || []).map((it) => ({
      ...it,
      lastStatus: it.lastStatus === 'running' ? 'pending' : it.lastStatus,
    }));
    this.timer = null;
    this.runningIds = new Set();
  }

  #save() {
    writeJsonAtomic(this.filePath, { items: this.items });
  }

  list() {
    return this.items;
  }

  listWatches() {
    return this.items.filter((it) => WATCH_KINDS.has(it.kind));
  }

  add({ name, kind = 'prompt', target = null, prompt = '', everyMin = 60, scope = 'main', engine = 'opencode', paused = false }) {
    const cleanKind = String(kind || 'prompt').trim().toLowerCase();
    const cleanName = String(name || '').trim();
    const cleanTarget = target != null ? String(target).trim() : null;
    const cleanPrompt = String(prompt || '').trim();

    if (WATCH_KINDS.has(cleanKind)) {
      if (!cleanTarget) throw new Error('Watch target is required');
      const mins = Math.max(1, Math.min(10080, Number(everyMin) || 5));
      const item = {
        id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name: cleanName || `${cleanKind} ${cleanTarget}`.slice(0, 60),
        kind: cleanKind,
        target: cleanTarget,
        prompt: '',
        everyMin: mins,
        scope: 'lab',
        engine: 'native',
        paused: Boolean(paused),
        lastRunAt: null,
        lastStatus: 'pending',
        lastSnippet: '',
        createdAt: new Date().toISOString(),
      };
      this.items.push(item);
      this.#save();
      return item;
    }

    if (!cleanName || !cleanPrompt) throw new Error('Schedule name and prompt are required');
    const mins = Math.max(5, Math.min(10080, Number(everyMin) || 60));
    const item = {
      id: `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      kind: cleanKind,
      target: cleanTarget,
      prompt: cleanPrompt,
      everyMin: mins,
      scope: String(scope || 'main'),
      engine: String(engine || 'opencode'),
      paused: Boolean(paused),
      lastRunAt: null,
      lastStatus: null,
      lastSnippet: '',
      createdAt: new Date().toISOString(),
    };
    this.items.push(item);
    this.#save();
    return item;
  }

  setPaused(id, paused) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error(`Unknown schedule: ${id}`);
    it.paused = Boolean(paused);
    this.#save();
    return it;
  }

  remove(id) {
    this.items = this.items.filter((x) => x.id !== id);
    this.#save();
    return { removed: id };
  }

  async #runWatch(it) {
    const target = String(it.target || '').trim();
    if (!target) return { ok: false, detail: 'Missing target' };
    if (it.kind === 'http') return probeHttp(target);
    if (it.kind === 'tcp') return probeTcp(target);
    if (it.kind === 'device') {
      const host = os.hostname().toLowerCase();
      if (target.toLowerCase() === host) return { ok: true, detail: 'Local host online' };
      if (this.nodeHub) {
        const dev = this.nodeHub.list().find(
          (d) => d.id.toLowerCase() === target.toLowerCase() || String(d.hostname || '').toLowerCase() === target.toLowerCase(),
        );
        if (dev) {
          return dev.online
            ? { ok: true, detail: 'Connected via node' }
            : { ok: false, detail: 'Node offline' };
        }
      }
      if (this.probeDevice) {
        return this.probeDevice(target);
      }
      return { ok: false, detail: 'Device not paired' };
    }
    return { ok: false, detail: `Unsupported watch kind: ${it.kind}` };
  }

  async runNow(id) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error(`Unknown schedule: ${id}`);
    if (this.runningIds.has(id)) return it;
    this.runningIds.add(id);
    it.lastRunAt = new Date().toISOString();
    it.lastStatus = 'running';
    this.#save();

    try {
      if (WATCH_KINDS.has(it.kind)) {
        const res = await this.#runWatch(it);
        it.lastStatus = res.ok ? 'ok' : 'failing';
        it.lastSnippet = String(res.detail || '').slice(0, 160);
      } else if (PROMPT_KINDS.has(it.kind || 'prompt')) {
        const promptText = it.kind === 'ask' && it.target ? it.target : it.prompt;
        const mgr = this.getWiredSession(it.scope || 'main');
        const res = await mgr.send(`[Scheduled: ${it.name}]\n${promptText}`, {
          engine: it.engine || 'opencode',
          mode: 'direct_action',
        });
        it.lastStatus = 'ok';
        it.lastSnippet = String(res.assistantEvent?.text || '').slice(0, 200);
      } else {
        // Legacy housekeeping jobs not handled by LLM prompts stay clean without spamming chat
        it.lastStatus = 'ok';
        it.lastSnippet = 'Handled natively by services';
      }
    } catch (err) {
      it.lastStatus = WATCH_KINDS.has(it.kind) ? 'failing' : 'error';
      it.lastSnippet = String(err?.message || err).slice(0, 160);
    } finally {
      this.runningIds.delete(id);
      this.#save();
    }
    return it;
  }

  start() {
    if (this.timer) return;
    // Run watches shortly after startup so Lab card has fresh readings right away
    setTimeout(() => {
      for (const it of this.listWatches()) {
        if (!it.paused) this.runNow(it.id).catch(() => {});
      }
    }, 1500).unref();

    this.timer = setInterval(() => {
      const now = Date.now();
      for (const it of this.items) {
        if (it.paused || this.runningIds.has(it.id)) continue;
        // Only auto-tick native watches and explicit prompt/ask schedules
        if (!WATCH_KINDS.has(it.kind) && !PROMPT_KINDS.has(it.kind || 'prompt')) continue;
        const last = it.lastRunAt ? Date.parse(it.lastRunAt) : 0;
        if (now - last >= it.everyMin * 60_000) {
          this.runNow(it.id).catch(() => {});
        }
      }
    }, 30_000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
