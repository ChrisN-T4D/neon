import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createStreamProxy } from '../src/proxy/stream.mjs';

const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)),
  );

const closeServer = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

// One temp dir per run holding the fake stream password. Nothing real is ever written here.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-office-stream-'));
const tokenFile = path.join(root, 'office-token');
fs.writeFileSync(tokenFile, 'test-secret-value', 'utf8');

const EXPECTED_AUTH = `Basic ${Buffer.from('streamer:test-secret-value').toString('base64')}`;

const servers = [];

after(async () => {
  for (const s of servers) await closeServer(s);
  fs.rmSync(root, { recursive: true, force: true });
});

// Fresh upstream per test: records every request, answers 200 "stream-ok", and echoes bytes on an upgrade.
function startUpstream(recHttp, recUpgrade) {
  const upstream = http.createServer((req, res) => {
    recHttp.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    res.writeHead(200, {
      'content-type': 'text/plain',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
    });
    res.end('stream-ok');
  });
  upstream.on('upgrade', (req, socket) => {
    recUpgrade.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (chunk) => socket.write(chunk));
    // http servers keep half-open sockets alive, so close our side when the client finishes.
    socket.on('end', () => socket.end());
  });
  return listen(upstream).then((url) => {
    servers.push(upstream);
    return { upstream, url };
  });
}

function startFront(proxy) {
  const front = http.createServer((req, res) => proxy.proxyHttp(req, res, new URL(req.url, 'http://x')));
  front.on('upgrade', (req, socket, head) => proxy.proxyUpgrade(req, socket, head));
  return listen(front).then((base) => {
    servers.push(front);
    return { front, base, port: new URL(base).port };
  });
}

// Send a raw HTTP/1.1 upgrade request and hand back the 101 (or 403) head plus the live socket.
function rawUpgrade(port, reqPath, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const lines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
      ];
      sock.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const end = buf.indexOf('\r\n\r\n');
      if (end >= 0) {
        sock.removeListener('data', onData);
        resolve({ head: buf.slice(0, end + 4), sock });
      }
    };
    sock.on('data', onData);
    sock.on('error', reject);
  });
}

test('mapPath maps stream paths, keeps the query, and refuses paths that could escape /office', () => {
  const proxy = createStreamProxy({ url: 'http://127.0.0.1:9', prefix: '/office', loginEnforced: true });

  assert.deepEqual(proxy.mapPath('/office/', ''), { pathname: '/', search: '' });
  assert.deepEqual(proxy.mapPath('/office/websockify', '?a=1'), { pathname: '/websockify', search: '?a=1' });
  assert.deepEqual(proxy.mapPath('/office'), { pathname: '/', search: '' });

  for (const p of [
    '/office/api/x',
    '/office/API',
    '/office/%61pi/x',
    '/office//evil.example/x',
    '/office/%2e%2e/x',
    '/office/a%5Cb',
    '/other',
  ]) {
    assert.equal(proxy.mapPath(p), null, `${p} should not be proxied`);
  }

  assert.equal(proxy.matches('/officex'), false);
});

test('HTTP forwarding injects the stream password and strips Neon identity headers', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);
  const proxy = createStreamProxy({ url, user: 'streamer', tokenFile, loginEnforced: true });
  const { base } = await startFront(proxy);

  const r = await fetch(`${base}/office/`, {
    headers: {
      authorization: 'Bearer neon-user-token',
      cookie: 'shell_session=abc',
      'x-neon-user': 'streamer',
      'x-forwarded-for': '1.2.3.4',
    },
  });

  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'stream-ok');

  const seen = recHttp.at(-1);
  assert.equal(recHttp.length, 1);
  assert.equal(seen.method, 'GET');
  assert.equal(seen.url, '/');
  assert.equal(seen.headers.authorization, EXPECTED_AUTH);
  assert.equal(seen.headers.cookie, undefined);
  assert.equal(seen.headers['x-neon-user'], undefined);
  assert.equal(seen.headers['x-forwarded-for'], undefined);
  assert.equal(seen.headers.host, new URL(url).host);

  assert.equal(r.headers.get('x-frame-options'), null);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.ok(!/frame-ancestors/i.test(csp), 'frame-ancestors must be stripped');
});

test('GET /office redirects to /office/ and keeps the query, without touching the stream', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);
  const proxy = createStreamProxy({ url, user: 'streamer', tokenFile, loginEnforced: true });
  const { base } = await startFront(proxy);

  const r1 = await fetch(`${base}/office`, { redirect: 'manual' });
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.get('location'), '/office/');

  const r2 = await fetch(`${base}/office?x=1`, { redirect: 'manual' });
  assert.equal(r2.status, 302);
  assert.equal(r2.headers.get('location'), '/office/?x=1');

  assert.equal(recHttp.length, 0);
});

test('the KasmVNC admin API and encoded escapes get 403 and never reach the stream', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);
  const proxy = createStreamProxy({ url, user: 'streamer', tokenFile, loginEnforced: true });
  const { base } = await startFront(proxy);

  for (const p of ['/office/api/create_user', '/office/%2e%2e/etc', '/office//evil.example/x']) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 403, `${p} should be refused`);
  }

  assert.equal(recHttp.length, 0);
});

test('a missing token file stops forwarding with 503', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);
  const missing = path.join(root, 'no-such-token-file');
  const proxy = createStreamProxy({ url, user: 'streamer', tokenFile: missing, loginEnforced: true });
  const { base } = await startFront(proxy);

  const r = await fetch(`${base}/office/`);
  assert.equal(r.status, 503);
  assert.equal(recHttp.length, 0);
});

test('the stream stays closed when Neon sign-in is off, unless allowWithoutLogin is set on purpose', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);

  const closed = createStreamProxy({ url, user: 'streamer', tokenFile });
  const closedBase = (await startFront(closed)).base;
  const r1 = await fetch(`${closedBase}/office/`);
  assert.equal(r1.status, 503);
  assert.match(JSON.parse(await r1.text()).error, /sign-in/);
  assert.equal(recHttp.length, 0);

  const openProxy = createStreamProxy({ url, user: 'streamer', tokenFile, allowWithoutLogin: true });
  const openBase = (await startFront(openProxy)).base;
  const r2 = await fetch(`${openBase}/office/`);
  assert.equal(r2.status, 200);
  assert.equal(await r2.text(), 'stream-ok');
  assert.equal(recHttp.length, 1);
});

test('the websockify upgrade gets the stream password, keeps the query, and streams bytes both ways', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);
  const proxy = createStreamProxy({ url, user: 'streamer', tokenFile, loginEnforced: true });
  const { port } = await startFront(proxy);

  const { head, sock } = await rawUpgrade(port, '/office/websockify?x=1', {
    Cookie: 'shell_session=abc',
    Authorization: 'Bearer neon-user-token',
  });

  assert.match(head, /^HTTP\/1\.1 101 /);

  const echoed = await new Promise((resolve, reject) => {
    let acc = '';
    sock.on('data', (chunk) => {
      acc += chunk.toString('utf8');
      if (acc.includes('ping-bytes')) {
        sock.end();
        resolve(acc);
      }
    });
    sock.on('error', reject);
    sock.write('ping-bytes');
  });

  assert.match(echoed, /ping-bytes/);

  const seen = recUpgrade.at(-1);
  assert.equal(recUpgrade.length, 1);
  assert.equal(seen.method, 'GET');
  assert.equal(seen.url, '/websockify?x=1');
  assert.equal(seen.headers.authorization, EXPECTED_AUTH);
  assert.equal(seen.headers.cookie, undefined);
  assert.equal(seen.headers.upgrade, 'websocket');
});

test('upgrades to a blocked path, and upgrades with sign-in off, are refused before the stream sees them', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);

  const enforced = createStreamProxy({ url, user: 'streamer', tokenFile, loginEnforced: true });
  const enforcedPort = (await startFront(enforced)).port;
  const r1 = await rawUpgrade(enforcedPort, '/office/api/x', { Cookie: 'shell_session=abc' });
  assert.match(r1.head, /^HTTP\/1\.1 403/);
  r1.sock.end();

  const unenforced = createStreamProxy({ url, user: 'streamer', tokenFile });
  const unenforcedPort = (await startFront(unenforced)).port;
  const r2 = await rawUpgrade(unenforcedPort, '/office/websockify', { Cookie: 'shell_session=abc' });
  assert.match(r2.head, /^HTTP\/1\.1 403/);
  r2.sock.end();

  assert.equal(recUpgrade.length, 0);
  assert.equal(recHttp.length, 0);
});

test('health reports the upstream status and says when the stream is not configured', async () => {
  const recHttp = [];
  const recUpgrade = [];
  const { url } = await startUpstream(recHttp, recUpgrade);

  const proxy = createStreamProxy({ url, user: 'streamer', tokenFile, loginEnforced: true });
  const h = await proxy.health();
  assert.equal(h.ok, true);
  assert.equal(h.status, 200);
  assert.equal(h.configured, true);

  const off = createStreamProxy({ url: '', user: 'streamer', tokenFile });
  const h2 = await off.health();
  assert.equal(h2.ok, false);
  assert.equal(h2.configured, false);
});
