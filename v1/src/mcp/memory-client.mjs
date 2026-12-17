import { readTokenFile } from '../config.mjs';

export class MemoryClient {
  constructor(cfg = {}) {
    this.memqUrl = (cfg.memqUrl || 'http://127.0.0.1:8951').replace(/\/$/, '');
    this.qmdUrl = cfg.qmdUrl || 'http://127.0.0.1:8995/mcp';
    this.mcpTokenFile = cfg.mcpTokenFile || '';
    this.curatorTokenFile = cfg.curatorTokenFile || '';
  }

  // One tool call on the memory service. Answers { ok, text } or { ok: false, error }.
  async #tool(name, args) {
    const token = readTokenFile(this.mcpTokenFile);
    try {
      const res = await fetch(`${this.memqUrl}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const data = await res.json();
      const text = String(data?.result?.content?.[0]?.text || data?.error?.message || '');
      if (data?.error || data?.result?.isError) return { ok: false, error: text.slice(0, 200) || 'no answer' };
      return { ok: true, text };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  /** Put a note in the review inbox (the owner approves it in Settings > Memory). */
  async propose(args) {
    const r = await this.#tool('memory_propose', args);
    if (r.ok && !/^proposed\b/i.test(r.text)) return { ok: false, error: r.text.slice(0, 200) || 'no answer' };
    return r;
  }

  /** Titles of the notes still waiting for review (empty if the service cannot say). */
  async pendingTitles() {
    const r = await this.#tool('memory_pending', {});
    return r.ok ? [...r.text.matchAll(/^\S+\s+\[[^\]]*\]\s+(.+)$/gm)].map((m) => m[1]) : [];
  }

  /**
   * File a note straight into the vault, no review (curator path; only the distill job uses it).
   * { ok, filed, refused? } — `refused` is about this one note; ok:false means the service could not take any.
   */
  async file(note) {
    const r = await this.curator('file', note, 15_000);
    if (r.ok && typeof r.data?.filed === 'boolean') return { ok: true, filed: r.data.filed, refused: r.data.refused };
    return { ok: false, error: String(r.data?.error || r.error || `HTTP ${r.status}`).slice(0, 200) };
  }

  /** Titles of the notes already in the vault (empty if the service cannot say; it still will not overwrite one). */
  async noteTitles() {
    const r = await this.curator('index', {}, 20_000);
    return r.ok && Array.isArray(r.data?.notes) ? r.data.notes.map((n) => String(n.title || '')) : [];
  }

  /** Read-only search over approved knowledge via qmd MCP (defaults to curated `vault` notes). */
  async search(query, { limit = 5, minScore = 0.15, timeoutMs = 2500, collections = ['vault'] } = {}) {
    const clean = String(query || '').trim().slice(0, 400);
    if (!clean || !this.qmdUrl) return { ok: false, text: '', error: 'empty query' };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const lexTerms = clean
        .replace(/[^\p{L}\p{N}\s_-]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 3)
        .slice(0, 10)
        .join(' ');
      const searches = [];
      if (lexTerms) searches.push({ type: 'lex', query: lexTerms });
      searches.push({ type: 'vec', query: clean });

      const queryArgs = {
        searches,
        limit,
        minScore,
        rerank: false,
      };
      if (Array.isArray(collections) && collections.length) {
        queryArgs.collections = collections;
      }

      const res = await fetch(this.qmdUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'query',
            arguments: queryArgs,
          },
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) return { ok: false, text: '', error: `HTTP ${res.status}` };
      const raw = await res.text();
      let data = null;
      const ctype = String(res.headers.get('content-type') || '').toLowerCase();
      if (ctype.includes('text/event-stream')) {
        const dataLines = raw
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        for (let i = dataLines.length - 1; i >= 0; i--) {
          try {
            const parsed = JSON.parse(dataLines[i]);
            if (parsed && (parsed.result || parsed.error)) { data = parsed; break; }
          } catch {}
        }
      } else {
        try { data = JSON.parse(raw); } catch {}
      }
      if (!data || data.error || data.result?.isError) {
        return { ok: false, text: '', error: data?.error?.message || 'search error' };
      }
      const text = (Array.isArray(data.result?.content) ? data.result.content : [])
        .filter((c) => c?.type === 'text' && c.text)
        .map((c) => c.text)
        .join('\n')
        .trim();
      return { ok: true, text };
    } catch (err) {
      return { ok: false, text: '', error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Automatic recall. Reviewed notes (`vault`) and notes filed without review (`filed`) are searched apart, so the many
   * filed ones cannot push the others out: reviewed notes get every place but `filedSlots`, and either group fills
   * whatever the other leaves empty.
   */
  async recall(query, { limit = 5, filedSlots = 1, minScore = 0.15, timeoutMs = 2500 } = {}) {
    const ask = (name) => this.search(query, { limit, minScore, timeoutMs, collections: [name] });
    const [reviewed, filed] = await Promise.all([ask('vault'), ask('filed')]);
    if (!reviewed.ok && !filed.ok) return reviewed;
    const rows = (hit) => (hit.ok ? hit.text.split('\n').filter((line) => /^#[0-9a-f]+\s/i.test(line)) : []);
    const a = rows(reviewed);
    const b = rows(filed);
    const fromFiled = Math.min(b.length, Math.max(filedSlots, limit - a.length));
    return { ok: true, text: [...a.slice(0, limit - fromFiled), ...b.slice(0, fromFiled)].join('\n') };
  }

  async curator(op, payload = {}, timeoutMs = 5000) {
    const token = readTokenFile(this.curatorTokenFile);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.memqUrl}/curator/${op}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      return { ok: false, status: 0, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  async health() {
    const memq = await this.curator('status');
    let qmdOk = false;
    let qmdError = null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      const res = await fetch(this.qmdUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'neon1-health', version: '1.0' } },
        }),
        signal: ctrl.signal,
      });
      qmdOk = res.ok;
      if (!res.ok) qmdError = `HTTP ${res.status}`;
    } catch (err) {
      qmdError = err.message;
    } finally {
      clearTimeout(timer);
    }
    return {
      memq: { ok: memq.ok, url: this.memqUrl, data: memq.data, error: memq.error },
      qmd: { ok: qmdOk, url: this.qmdUrl, error: qmdError },
    };
  }
}
