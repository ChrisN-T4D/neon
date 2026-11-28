import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createMcpClient, mcpHost } from '../devices/agents/node/ops/mcp-host.mjs';

// A fake stdio MCP server: answers initialize, tools/list and tools/call, and (when asked) first sends a request of its own, the way a
// server asks its client for roots. `sent` keeps every line the client wrote.
function fakeServer({ askRoots = false } = {}) {
  const sent = [];
  const spawnImpl = () => {
    const cp = new EventEmitter(); cp.stdout = new PassThrough(); cp.stderr = new PassThrough(); cp.stdin = new PassThrough(); cp.kill = () => {};
    let buf = '';
    cp.stdin.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); sent.push(m);
        const reply = (result) => cp.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n`);
        if (m.method === 'initialize') reply({ protocolVersion: '2025-03-26', capabilities: {} });
        else if (m.method === 'tools/list') {
          // the server's own request reuses id 2, the same id as this tools/list: it must not be taken for the answer
          if (askRoots) cp.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, method: 'roots/list' })}\n`);
          reply({ tools: [{ name: 'inspect', annotations: { readOnlyHint: true } }] });
        } else if (m.method === 'tools/call') reply({ content: [{ type: 'text', text: `ran ${m.params.name}` }] });
      }
    });
    return cp;
  };
  return { sent, spawnImpl };
}

test('workspace MCP client: initialize once, then list and call; a request from the server is refused, not taken for an answer', async () => {
  const f = fakeServer({ askRoots: true });
  const c = createMcpClient({ command: 'x', spawnImpl: f.spawnImpl, timeoutMs: 2000 });
  const listed = await c.request('tools/list', {});
  assert.deepEqual(listed.tools.map((t) => t.name), ['inspect']);
  assert.deepEqual(await c.request('tools/call', { name: 'inspect', arguments: {} }), { content: [{ type: 'text', text: 'ran inspect' }] });
  assert.equal(f.sent.filter((m) => m.method === 'initialize').length, 1, 'started once, kept running');
  const refusal = f.sent.find((m) => m.error); assert.equal(refusal?.error.code, -32601, 'the roots/list request got a "not supported" answer');
});

test('workspace mcp op: only allow-listed servers and only tools/list and tools/call', async () => {
  const f = fakeServer();
  const servers = { rea: { command: '/x/rea', args: ['mcp'], env: {} } };
  const make = (o) => createMcpClient({ ...o, spawnImpl: f.spawnImpl, timeoutMs: 2000 });
  await assert.rejects(() => mcpHost({ server: 'bash', method: 'tools/list' }, { servers, make }), /no local MCP server 'bash'/);
  await assert.rejects(() => mcpHost({ server: 'rea', method: 'initialize' }, { servers, make }), /only tools\/list and tools\/call/);
  const r = await mcpHost({ server: 'rea', method: 'tools/call', params: { name: 'inspect', arguments: { path: 'a' }, extra: 'dropped' } }, { servers, make });
  assert.equal(r.content[0].text, 'ran inspect');
  assert.deepEqual(f.sent.at(-1).params, { name: 'inspect', arguments: { path: 'a' } });
});
