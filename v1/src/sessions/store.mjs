import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from '../config.mjs';

export class EventStore {
  constructor(dir) {
    this.dir = ensureDir(dir);
    this.logPath = path.join(this.dir, 'events.jsonl');
    this.seq = this.#scanLastSeq();
  }

  #scanLastSeq() {
    if (!fs.existsSync(this.logPath)) return 0;
    const raw = fs.readFileSync(this.logPath, 'utf8');
    const lines = raw.trim().split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const ev = JSON.parse(lines[i]);
        if (typeof ev.seq === 'number') return ev.seq;
      } catch {}
    }
    return 0;
  }

  append(event) {
    this.seq += 1;
    const record = {
      seq: this.seq,
      ts: new Date().toISOString(),
      ...event,
    };
    fs.appendFileSync(this.logPath, JSON.stringify(record) + '\n', 'utf8');
    return record;
  }

  readAll() {
    if (!fs.existsSync(this.logPath)) return [];
    const raw = fs.readFileSync(this.logPath, 'utf8');
    const out = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch {}
    }
    return out;
  }

  readSince(afterSeq = 0) {
    return this.readAll().filter((e) => e.seq > afterSeq);
  }

  readRecent(limit = 60) {
    const all = this.readAll();
    return all.slice(Math.max(0, all.length - limit));
  }

  query({ query = '', fromSeq = 0, offset = 0, maxChars = 8000, includePrivate = true } = {}) {
    const cap = Math.max(1000, Math.min(24000, Number(maxChars) || 8000));
    const q = (query || '').trim().toLowerCase();
    const filtered = this.readAll().filter((ev) => {
      if (ev.seq < (Number(fromSeq) || 0)) return false;
      if (ev.type !== 'user' && ev.type !== 'assistant') return false;
      if (ev.private && !includePrivate) return false;
      if (!q) return true;
      return String(ev.text || '').toLowerCase().includes(q);
    });

    const start = Math.max(0, Number(offset) || 0);
    const items = [];
    let chars = 0;
    let nextOffset = null;

    for (let i = start; i < filtered.length; i++) {
      const ev = filtered[i];
      const item = {
        seq: ev.seq,
        ts: ev.ts,
        role: ev.type,
        engine: ev.engine || null,
        text: String(ev.text || ''),
        ...(Array.isArray(ev.tools) && ev.tools.length ? { tools: ev.tools } : {}),
      };
      const len = item.text.length + 80;
      if (items.length > 0 && chars + len > cap) {
        nextOffset = i;
        break;
      }
      items.push(item);
      chars += len;
    }

    return {
      totalMatched: filtered.length,
      returned: items.length,
      nextOffset,
      items,
    };
  }
}
