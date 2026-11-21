import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { createProxy, PROXY_CSP } from '../core/proxy/proxy.mjs';

async function boot() {
  const seen = [];
  const up = createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.url.startsWith('/events')) { res.writeHead(200, { 'content-type': 'text/event-stream', 'set-cookie': 'wb=1' }); res.write('data: one\n\n'); setTimeout(() => res.write('data: two\n\n'), 150); return; }
      if (req.url === '/down') { req.socket.destroy(); return; }
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'wb=secret', 'x-frame-options': 'DENY', 'content-security-policy': "default-src *", etag: '"e1"' });
      res.end(`<p>hello ${req.method} ${req.url}</p>`);
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const proxy = createProxy({ prefix: '/wb', port: up.address().port, token: 'WORKBENCH-UI-TOKEN' });
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'px-')), tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'a', kind: 'agent', class: 'local' } }, proxies: [proxy] });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  return { base, seen, close: () => { srv.closeAllConnections(); srv.close(); up.closeAllConnections(); up.close(); } };
}
const get = (t, path, tok = 'ui-1', extra = {}, init = {}) => fetch(t.base + path, { redirect: 'manual', ...init, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...extra } });

test('serves the app under /wb/ with its own credential attached and the shell credential removed', async () => {
  const t = await boot();
  const r = await get(t, '/wb/api/doc?path=Documents%2Fa.docx', 'ui-1', { cookie: 'shell_session=SECRET', origin: 'https://evil.example' });
  assert.equal(r.status, 200); assert.equal(await r.text(), '<p>hello GET /api/doc?path=Documents%2Fa.docx</p>', 'prefix stripped, query kept');
  const h = t.seen[0].headers;
  assert.equal(h.authorization, 'Bearer WORKBENCH-UI-TOKEN', 'the app credential is added by the proxy'); assert.equal(h.cookie, undefined, 'the shell cookie never reaches the app'); assert.equal(h.origin, undefined);
  assert.equal(r.headers.get('set-cookie'), null, 'the app cannot set cookies on the shell origin'); assert.equal(r.headers.get('content-security-policy'), PROXY_CSP); assert.equal(r.headers.get('x-frame-options'), null);
  assert.equal(r.headers.get('etag'), '"e1"', 'other headers pass through');
  t.close();
});

test('only the signed-in person: nobody, agents, and browsers without a session are refused or sent to sign-in', async () => {
  const t = await boot();
  assert.equal((await get(t, '/wb/', null)).status, 401); assert.equal((await get(t, '/wb/', 'ag')).status, 403);
  assert.equal(t.seen.length, 0, 'nothing reached the app');
  t.close();
});

test('/wb redirects to /wb/; request bodies and methods are forwarded (saving a document)', async () => {
  const t = await boot();
  const red = await get(t, '/wb?x=1'); assert.equal(red.status, 302); assert.equal(red.headers.get('location'), '/wb/?x=1');
  const put = await get(t, '/wb/api/doc?path=a', 'ui-1', { 'if-match': '"e1"', 'content-type': 'application/octet-stream' }, { method: 'PUT', body: 'DOCBYTES' });
  assert.equal(put.status, 200); const s = t.seen.at(-1); assert.equal(s.method, 'PUT'); assert.equal(s.body, 'DOCBYTES'); assert.equal(s.headers['if-match'], '"e1"');
  t.close();
});

test('live streams pass through as they arrive, not at the end', async () => {
  const t = await boot();
  const r = await get(t, '/wb/events?path=a'); const rd = r.body.getReader(), dec = new TextDecoder();
  const t0 = Date.now(); const first = dec.decode((await rd.read()).value); const dFirst = Date.now() - t0;
  assert.match(first, /data: one/); assert.ok(dFirst < 120, `first chunk arrived promptly (${dFirst} ms)`);
  assert.match(dec.decode((await rd.read()).value), /data: two/); await rd.cancel(); t.close();
});

test('an app that is down gives a clear 502; a dropped upstream does not crash the shell', async () => {
  const t = await boot();
  const r = await get(t, '/wb/down'); assert.equal(r.status, 502, 'upstream dropped the connection');
  assert.equal((await get(t, '/wb/ok')).status, 200, 'the shell still serves afterwards'); t.close();
  const dead = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'px-')), tokens: { 'ui-1': { user: 'owner', kind: 'ui' } }, proxies: [createProxy({ prefix: '/wb', port: 1, token: 't', name: 'the workbench' })] });
  await new Promise((r2) => dead.listen(0, '127.0.0.1', r2));
  const r2 = await fetch(`http://127.0.0.1:${dead.address().port}/wb/`, { headers: { authorization: 'Bearer ui-1' } });
  assert.equal(r2.status, 502); assert.match((await r2.json()).error, /not answering/); dead.closeAllConnections(); dead.close();
});
