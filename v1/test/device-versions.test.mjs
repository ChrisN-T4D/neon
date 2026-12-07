import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createPhoneHandler } from '../src/phone/routes.mjs';

// Like the real gateway: every call after initialize needs the session id, and answers come back as server-sent events.
async function startSessionGateway() {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.method === 'DELETE') return res.writeHead(200).end();
      const msg = JSON.parse(raw);
      const reply = (result, headers = {}) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', ...headers });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`);
      };
      if (msg.method === 'initialize') return reply({}, { 'mcp-session-id': 's1' });
      if (req.headers['mcp-session-id'] !== 's1') return res.writeHead(400).end('Missing session ID');
      if (msg.method === 'notifications/initialized') return res.writeHead(202).end();
      const status = { ok: true, gateway_version: '0.9.15', data: [{ device: 'my-phone', app_version: '0.9.13' }] };
      reply({ content: [{ type: 'text', text: JSON.stringify(status) }] });
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('phone status carries the gateway version and each connected phone app version', async () => {
  const gw = await startSessionGateway();
  try {
    const handler = createPhoneHandler({ phoneConfig: { gatewayUrl: gw.url } });
    let body;
    await handler.handleStatus({}, { writeHead() {}, end(text) { body = JSON.parse(text); } });
    assert.equal(body.ok, true);
    assert.equal(body.gatewayVersion, '0.9.15');
    assert.deepEqual(body.phones, [{ name: 'my-phone', version: '0.9.13' }]);
  } finally {
    gw.close();
  }
});
