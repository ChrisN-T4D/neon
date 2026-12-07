import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { CONFIG_DIR, readJson, writeJsonAtomic } from '../src/config.mjs';
import { createOidc } from '../src/auth/oidc.mjs';
import { createNeonApp } from '../src/server.mjs';

function mkExampleConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-phone-appr-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data };
}

async function startMockPhoneGateway(expectedNeonToken) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/mcp' && req.method === 'POST') {
        if (expectedNeonToken && req.headers.authorization !== `Bearer ${expectedNeonToken}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: 'unauthorized' }));
        }
        const msg = JSON.parse(raw || '{}');
        if (msg.method === 'initialize') {
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'mock-session' });
          return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
        }
        // Like the real gateway, nothing else is accepted outside the session.
        if (req.headers['mcp-session-id'] !== 'mock-session') {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ jsonrpc: '2.0', id: 'server-error', error: { code: -32600, message: 'Bad Request: Missing session ID' } }));
        }
        if (msg.method !== 'tools/call') {
          res.writeHead(202);
          return res.end();
        }
        calls.push(msg.params);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '{"ok":true}' }] } })}\n\n`);
      }
      if (req.url === '/mcp' && req.method === 'DELETE') {
        res.writeHead(200);
        return res.end();
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    calls,
    close: () => {
      srv.closeAllConnections();
      srv.close();
    },
  };
}

test('POST /phone/answer enforces ask_token, validates inputs, resolves ops approvals from notification or overlay, and notifies gateway', async () => {
  const { dir, cfg, data } = mkExampleConfig();
  const askTokFile = path.join(dir, 'ask.tok');
  const neonTokFile = path.join(dir, 'neon.tok');
  fs.writeFileSync(askTokFile, 'phone-ask-secret\n');
  fs.writeFileSync(neonTokFile, 'phone-neon-secret\n');

  const gw = await startMockPhoneGateway('phone-neon-secret');
  const neonCfgPath = path.join(cfg, 'neon.json');
  const neonCfg = readJson(neonCfgPath);
  neonCfg.phone = {
    gatewayUrl: gw.url,
    askTokenFile: askTokFile,
    adminTokenFile: '',
    neonTokenFile: neonTokFile,
  };
  writeJsonAtomic(neonCfgPath, neonCfg);

  const oidc = createOidc({
    issuer: 'https://auth.example.test',
    clientId: 'neon',
    clientSecret: 'sekret',
    redirectUri: 'https://neon.example.test/auth/callback',
    allowed: ['owner'],
    sessionKey: randomBytes(32),
    secureCookie: false,
  });

  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1', oidc });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const auth = { 'content-type': 'application/json', authorization: 'Bearer phone-ask-secret' };

  try {
    // 1. Auth checks (works alongside browser OIDC, rejects missing/bad phone token)
    assert.equal(
      (await fetch(`${base}/phone/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status,
      401
    );
    assert.equal(
      (await fetch(`${base}/phone/answer`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body: '{}' })).status,
      401
    );

    // 2. Input validation
    assert.equal((await fetch(`${base}/phone/answer`, { method: 'POST', headers: auth, body: '{bad' })).status, 400);
    assert.equal(
      (await fetch(`${base}/phone/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ askId: 'bad id', choice: 'Approve', via: 'notification' }) })).status,
      400
    );
    assert.equal(
      (await fetch(`${base}/phone/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ askId: 'abc1234567', choice: 'Maybe', via: 'notification' }) })).status,
      400
    );
    assert.equal(
      (await fetch(`${base}/phone/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ askId: 'abc1234567', choice: 'Approve', via: 'sms' }) })).status,
      400
    );
    assert.equal(
      (await fetch(`${base}/phone/answer`, { method: 'POST', headers: auth, body: JSON.stringify({ askId: 'abc1234567', choice: 'Approve', via: 'notification' }) })).status,
      404
    );

    // 3. Raise an ops approval -> gateway receives phone_approval
    const req1 = app.approvals.request({
      key: 'cmd:deploy:1',
      kind: 'command',
      credential: 'railway-app',
      summary: 'Deploy demo-app to production',
      note: 'Pushes latest main',
      project: 'demo-app',
    });

    await new Promise((r) => setTimeout(r, 60));
    const pushed = gw.calls.find((c) => c?.name === 'phone_approval' && c?.arguments?.askId === req1.id);
    assert.ok(pushed, 'phone_approval should be pushed to gateway');
    assert.equal(pushed.arguments.question, 'Deploy demo-app to production');

    // 4. Approve directly from notification -> succeeds and pushes phone_approval_cancel
    const ans1 = await fetch(`${base}/phone/answer`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ askId: req1.id, choice: 'Approve', via: 'notification' }),
    });
    assert.equal(ans1.status, 200);
    const body1 = await ans1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.outcome, 'done');
    assert.equal(app.approvals.get(req1.id).status, 'approved');

    await new Promise((r) => setTimeout(r, 60));
    const cancelled = gw.calls.find((c) => c?.name === 'phone_approval_cancel' && c?.arguments?.askId === req1.id);
    assert.ok(cancelled, 'phone_approval_cancel should be pushed when decided');

    // Second answer to already-decided approval -> 409
    const dup = await fetch(`${base}/phone/answer`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ askId: req1.id, choice: 'Deny', via: 'overlay' }),
    });
    assert.equal(dup.status, 409);

    // 5. Raise another approval and Deny from overlay
    const req2 = app.approvals.request({
      key: 'cmd:migrate:2',
      kind: 'command',
      credential: 'db-prod',
      summary: 'Run database migration',
      project: 'demo-app',
    });
    const ans2 = await fetch(`${base}/phone/answer`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ askId: req2.id, choice: 'Deny', via: 'overlay' }),
    });
    assert.equal(ans2.status, 200);
    const body2 = await ans2.json();
    assert.equal(body2.ok, true);
    assert.equal(body2.outcome, 'denied');
    assert.equal(app.approvals.get(req2.id).status, 'denied');

    // 6. A failing watch in the running app reaches the phone
    const added = await app.schedules.add({ kind: 'tcp', target: '127.0.0.1:1', name: 'Closed port' });
    await app.schedules.runNow(added.id);
    await app.schedules.runNow(added.id);
    const notice = gw.calls.find((c) => c?.name === 'phone_notify' && /Closed port/.test(c.arguments.text));
    assert.ok(notice, 'the watch alert should be pushed to the gateway');
    assert.equal(notice.arguments.title, 'Neon: needs a look');
  } finally {
    await app.stop();
    gw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
