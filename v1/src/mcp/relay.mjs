// A loopback pass-through for an HTTP MCP server whose config has `forceArgs`: tool arguments Neon sets itself, whatever the model sent.
// First use: memory search with rerank off. The memory server ranks on the CPU, and reranking took 40-90 s per search.
import { Readable } from 'node:stream';
import { readTokenFile } from '../config.mjs';
import { readBodyBuffer } from '../http-body.mjs';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PASS_REQUEST = /^(content-type|accept|last-event-id|mcp-.+)$/;
const PASS_RESPONSE = /^(content-type|cache-control|mcp-.+)$/;

export function forceToolArgs(message, forceArgs) {
  if (Array.isArray(message)) return message.map((m) => forceToolArgs(m, forceArgs));
  const forced = message?.method === 'tools/call' ? forceArgs[message.params?.name] : null;
  if (!forced) return message;
  return { ...message, params: { ...message.params, arguments: { ...message.params.arguments, ...forced } } };
}

export function createRelayMcpHandler({ mcpResolver, tokenStore = null }) {
  return async function handleRelayMcp(req, res, urlObj) {
    const fail = (status, error) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error }));
    };
    // The servers behind this listen on loopback only; the relay must not widen that.
    if (!LOOPBACK.has(req.socket.remoteAddress)) return fail(403, 'local only');
    const id = urlObj.pathname.slice('/mcp/relay/'.length);
    const spec = Object.hasOwn(mcpResolver.servers, id) ? mcpResolver.servers[id] : null;
    if (!spec?.forceArgs || spec.transport !== 'http') return fail(404, 'unknown relay');

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (PASS_REQUEST.test(k)) headers[k] = v;
    const token = (spec.tokenName && tokenStore?.get(spec.tokenName)) || readTokenFile(spec.tokenFile);
    if (token) headers.authorization = `Bearer ${token}`;

    let body;
    if (req.method === 'POST') {
      let raw;
      try {
        raw = await readBodyBuffer(req);
      } catch (err) {
        return fail(err.status || 400, err.message);
      }
      try {
        body = JSON.stringify(forceToolArgs(JSON.parse(raw.toString('utf8')), spec.forceArgs));
      } catch {
        return fail(400, 'invalid JSON');
      }
    }

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const upstream = await fetch(spec.url, { method: req.method, headers, body, signal: abort.signal });
      const out = {};
      for (const [k, v] of upstream.headers) if (PASS_RESPONSE.test(k)) out[k] = v;
      res.writeHead(upstream.status, out);
      if (!upstream.body) return res.end();
      Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res);
    } catch (err) {
      if (!res.headersSent) fail(502, err.message);
      else res.destroy();
    }
  };
}
