import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { McpResolver } from '../src/mcp/resolver.mjs';
import { createRelayMcpHandler } from '../src/mcp/relay.mjs';

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

test('a server with forceArgs is relayed, and the forced argument beats what the model sent', async () => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    seen.push({ body: JSON.parse(raw), method: req.headers['mcp-method'] });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's1' });
    res.end('data: {"ok":true}\n\n');
  });
  const url = await listen(upstream);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-relay-'));
  fs.writeFileSync(path.join(dir, 'mcps.json'), JSON.stringify({ servers: { mem: { transport: 'http', url, forceArgs: { query: { rerank: false } } } } }));
  fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify({ pages: { chat: { mcps: ['mem'] } } }));
  const mcpResolver = new McpResolver({ configDir: dir });
  const handle = createRelayMcpHandler({ mcpResolver });
  const relay = http.createServer((req, res) => handle(req, res, new URL(req.url, 'http://x')));
  const base = await listen(relay);
  try {
    assert.equal(mcpResolver.resolveFor({ serverBaseUrl: base }).mem.url, `${base}/mcp/relay/mem`);
    const call = (name, args) => fetch(`${base}/mcp/relay/mem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'mcp-method': 'tools/call' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const res = await call('query', { query: 'a', rerank: true });
    assert.equal(res.headers.get('mcp-session-id'), 's1');
    assert.match(await res.text(), /"ok":true/);
    assert.deepEqual(seen[0].body.params.arguments, { query: 'a', rerank: false });
    assert.equal(seen[0].method, 'tools/call');
    await (await call('get', { file: 'x.md' })).text();
    assert.deepEqual(seen[1].body.params.arguments, { file: 'x.md' });
    assert.equal((await fetch(`${base}/mcp/relay/constructor`, { method: 'POST', body: '{}' })).status, 404);
  } finally {
    relay.close();
    upstream.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
