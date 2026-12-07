import { readTokenFile } from '../config.mjs';

export class MemoryClient {
  constructor(cfg = {}) {
    this.memqUrl = (cfg.memqUrl || 'http://127.0.0.1:8951').replace(/\/$/, '');
    this.qmdUrl = cfg.qmdUrl || 'http://127.0.0.1:8995/mcp';
    this.mcpTokenFile = cfg.mcpTokenFile || '';
    this.curatorTokenFile = cfg.curatorTokenFile || '';
  }

  async curator(op, payload = {}) {
    const token = readTokenFile(this.curatorTokenFile);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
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
