import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRelay } from '../core/relay/host-relay.mjs';
import { startContainerRelay } from '../core/relay/container-relay.mjs';
import { mcpTools } from '../core/home/mcp.mjs';

test('relayed MCP keeps upstream authentication and reaches only the fixed service', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-mcp-relay-'));
  const service = createServer((req, res) => {
    req.resume(); req.on('end', () => {
      if (req.headers.authorization !== 'Bearer fixture-value') { res.writeHead(401); return res.end(); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'device_status' }] } }));
    });
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  let host = [], container = [];
  try {
    host = await startRelay({ dir, targets: { registry: service.address().port } });
    container = await startContainerRelay({ dir, targets: { registry: 0 } });
    const url = `http://127.0.0.1:${container[0].address().port}/mcp`;
    await assert.rejects(() => mcpTools({ url }), /HTTP 401/);
    assert.deepEqual((await mcpTools({ url, token: 'fixture-value' })).map((t) => t.name), ['device_status']);
  } finally {
    container.forEach((s) => s.closeAllConnections?.());
    await Promise.all(container.map((s) => new Promise((resolve) => s.close(resolve))));
    await Promise.all(host.map((s) => new Promise((resolve) => s.close(resolve))));
    service.closeAllConnections();
    await new Promise((resolve) => service.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
