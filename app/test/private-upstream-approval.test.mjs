import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createGateway } from '../core/gateway/gateway.mjs';

test('private upstream stays private when it also requires approval', async () => {
  let calls = 0, cards = 0;
  const server = createServer((req, res) => {
    calls++; req.resume(); req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const gw = createGateway({
      devices: { known: () => ['neon'] }, ha: null, home: '/home/neon',
      asks: { checkPaused: () => null, buildApproval: async () => { cards++; return { id: 'approval' }; } },
      upstreams: { phone: { url: `http://127.0.0.1:${server.address().port}/mcp`, tools: [
        { name: 'phone_private', upstream: 'phone_private', localOnly: true, approveIf: '.', inputSchema: { type: 'object', properties: {} } }
      ] } }
    });
    const cloud = { user: 'test', class: 'cloud' }, local = { user: 'test', class: 'local' };
    await assert.rejects(() => gw.call('phone_private', { action: 'read' }, cloud), /private/i);
    await assert.rejects(() => gw.executeApproved('phone_private', { action: 'read' }, cloud), /Private mode/);
    assert.equal(cards, 0); assert.equal(calls, 0);
    const card = await gw.call('phone_private', { action: 'read' }, local);
    assert.ok(card.ev); assert.equal(cards, 1); assert.equal(calls, 0);
    assert.match(await gw.executeApproved('phone_private', { action: 'read' }, local), /ok/);
    assert.equal(calls, 1);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
