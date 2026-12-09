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

  /** Read-only search over approved knowledge and non-private archives via qmd MCP. */
  async search(query, { limit = 5, minScore = 0.15, timeoutMs = 2500 } = {}) {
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
            arguments: {
              searches,
              limit,
              minScore,
              rerank: false,
            },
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
