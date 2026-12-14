import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createNeonApp } from '../src/server.mjs';
import { createSttProxy, parseSttUrl, STT_PATH } from '../src/voice/stt-proxy.mjs';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const accept = (key) => crypto.createHash('sha1').update(key + GUID).digest('base64');

function mkTempApp(neonPatch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-stt-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  for (const d of [cfg, data]) fs.mkdirSync(d, { recursive: true });
  const srcCfg = path.resolve(import.meta.dirname, '..', 'config');
  for (const name of ['neon', 'engines', 'mcps', 'pages']) fs.copyFileSync(path.join(srcCfg, `${name}.example.json`), path.join(cfg, `${name}.json`));
  fs.writeFileSync(path.join(cfg, 'projects.json'), JSON.stringify({ projects: [] }));
  if (neonPatch) {
    const file = path.join(cfg, 'neon.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...neonPatch }));
  }
  return { dir, cfg, data };
}

// A stand-in for the Kyutai server: it records the handshake it was sent, answers it, and then sends one binary websocket
// frame and echoes any raw bytes it gets.
function fakeUpstream() {
  const seen = { handshakes: [], bytes: [] };
  const socks = new Set();
  const server = net.createServer((sock) => {
    socks.add(sock); sock.on('close', () => socks.delete(sock));
    let head = '';
    let shaken = false;
    sock.on('data', (chunk) => {
      if (shaken) { seen.bytes.push(chunk); sock.write(chunk); return; }
      head += chunk.toString('latin1');
      if (!head.includes('\r\n\r\n')) return;
      shaken = true;
      seen.handshakes.push(head);
      const key = /Sec-WebSocket-Key: (.+)\r\n/i.exec(head)?.[1]?.trim() || '';
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept(key)}\r\n\r\n`);
      sock.write(Buffer.from([0x82, 0x03, 1, 2, 3])); // one unmasked binary frame, three bytes
    });
    sock.on('error', () => {});
  });
  const closeAll = () => { for (const sock of socks) sock.destroy(); server.close(); };
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port, closeAll })));
}

const rawSockets = new Set();
const dropRaw = () => { for (const sock of rawSockets) sock.destroy(); rawSockets.clear(); };
function rawUpgrade(port, urlPath, extra = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => {
      const headers = { Host: `127.0.0.1:${port}`, Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13', ...extra };
      sock.write(`GET ${urlPath} HTTP/1.1\r\n${Object.entries(headers).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    });
    rawSockets.add(sock);
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); });
    sock.on('error', reject);
    const finish = () => resolve({ sock, text: () => buf.toString('latin1'), bytes: () => buf });
    setTimeout(finish, 300);
  });
}

test.afterEach(dropRaw);

test('parseSttUrl: websocket and http addresses, a default path, junk is null', () => {
  assert.deepEqual(parseSttUrl('ws://host.example:10302/api/asr-streaming'), { secure: false, host: 'host.example', port: 10302, path: '/api/asr-streaming' });
  assert.deepEqual(parseSttUrl('wss://host.example'), { secure: true, host: 'host.example', port: 443, path: '/api/asr-streaming' });
  assert.equal(parseSttUrl(''), null);
  assert.equal(parseSttUrl('not a url'), null);
  assert.equal(parseSttUrl('ftp://host'), null);
});

test('status follows the setting: off when no address is set, on when there is one, and the env var wins', () => {
  assert.deepEqual(createSttProxy({ getConfig: () => ({}), env: {} }).status(), { available: false });
  assert.deepEqual(createSttProxy({ getConfig: () => ({ url: 'ws://a.example:1' }), env: {} }).status(), { available: true });
  assert.deepEqual(createSttProxy({ getConfig: () => ({}), env: { KYUTAI_STT_URL: 'ws://a.example:1' } }).status(), { available: true });
});

test('the proxy hands the page to Kyutai with only the key, and bytes flow both ways', async () => {
  const up = await fakeUpstream();
  const { dir, cfg, data } = mkTempApp({ stt: { url: `ws://127.0.0.1:${up.port}/api/asr-streaming`, apiKey: 'k-for-test' } });
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const port = app.server.address().port;
  try {
    assert.deepEqual(await fetch(`http://127.0.0.1:${port}/api/voice/stt/status`).then((r) => r.json()), { available: true });

    // A real websocket client (Node's own) goes through and receives the frame Kyutai sent.
    const got = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${STT_PATH}`);
      ws.binaryType = 'arraybuffer';
      const t = setTimeout(() => reject(new Error('no frame')), 3000);
      ws.onmessage = (ev) => { clearTimeout(t); ws.close(); resolve([...new Uint8Array(ev.data)]); };
      ws.onerror = () => { clearTimeout(t); reject(new Error('websocket error')); };
    });
    assert.deepEqual(got, [1, 2, 3]);

    // What Kyutai was sent: the path, the key, and nothing from the page (no cookie, no origin).
    const hs = up.seen.handshakes.at(-1);
    assert.match(hs, /^GET \/api\/asr-streaming HTTP\/1\.1\r\n/);
    assert.match(hs, /kyutai-api-key: k-for-test\r\n/i);
    const withPage = await rawUpgrade(port, STT_PATH, { Cookie: 'neon_session=SECRET', Origin: 'http://page.example' });
    assert.match(withPage.text(), /^HTTP\/1\.1 101 /);
    const hs2 = up.seen.handshakes.at(-1);
    assert.doesNotMatch(hs2, /cookie|origin|secret/i);
    // Bytes from the page reach Kyutai and come back.
    withPage.sock.write(Buffer.from([9, 8, 7, 6]));
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual([...Buffer.concat(up.seen.bytes)].slice(-4), [9, 8, 7, 6]);
    assert.ok(withPage.bytes().includes(Buffer.from([9, 8, 7, 6])));
    withPage.sock.destroy();
  } finally {
    dropRaw(); up.closeAll();
    await app.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the proxy says no when it is off, when the request is not a websocket, and when too many are open', async () => {
  // Off: no address set.
  {
    const { dir, cfg, data } = mkTempApp();
    const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
    await app.start();
    const port = app.server.address().port;
    try {
      assert.deepEqual(await fetch(`http://127.0.0.1:${port}/api/voice/stt/status`).then((r) => r.json()), { available: false });
      assert.match((await rawUpgrade(port, STT_PATH)).text(), /^HTTP\/1\.1 404 /);
    } finally { await app.stop?.(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // On: a request without the websocket key is refused, and the fifth stream is turned away.
  const up = await fakeUpstream();
  const { dir, cfg, data } = mkTempApp({ stt: { url: `ws://127.0.0.1:${up.port}` } });
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const port = app.server.address().port;
  const open = [];
  try {
    assert.match((await rawUpgrade(port, STT_PATH, { 'Sec-WebSocket-Key': null })).text(), /^HTTP\/1\.1 400 /);
    for (let i = 0; i < 4; i += 1) { const s = await rawUpgrade(port, STT_PATH); assert.match(s.text(), /^HTTP\/1\.1 101 /); open.push(s); }
    assert.match((await rawUpgrade(port, STT_PATH)).text(), /^HTTP\/1\.1 503 /);
    // A closed stream frees its place.
    open.pop().sock.destroy();
    await new Promise((r) => setTimeout(r, 200));
    const again = await rawUpgrade(port, STT_PATH);
    assert.match(again.text(), /^HTTP\/1\.1 101 /);
    open.push(again);
  } finally {
    for (const s of open) s.sock.destroy();
    dropRaw(); up.closeAll();
    await app.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Kyutai that is down gives the page a 502 it can fall back from', async () => {
  const dead = net.createServer(); // find a port nobody is listening on
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const deadPort = dead.address().port;
  await new Promise((r) => dead.close(r));
  const { dir, cfg, data } = mkTempApp({ stt: { url: `ws://127.0.0.1:${deadPort}` } });
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  try {
    const res = await rawUpgrade(app.server.address().port, STT_PATH);
    assert.match(res.text(), /^HTTP\/1\.1 502 /);
  } finally { await app.stop?.(); fs.rmSync(dir, { recursive: true, force: true }); }
});
