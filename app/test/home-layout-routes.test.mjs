import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';

test('home layout routes: GET/PUT/reset per device', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-route-'));
  const srv = createSessionServer({ dir, webDir: new URL('../web', import.meta.url).pathname, tokens: { ui: { user: 'owner', kind: 'ui' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;

  try {
    const get = (p, dev) => fetch(base + p, { headers: { authorization: 'Bearer ui', 'x-neon-device': dev || 'test-device-1' } });
    const put = (p, body, dev) => fetch(base + p, { method: 'PUT', credentials: 'same-origin', headers: { authorization: 'Bearer ui', 'content-type': 'application/json', 'x-neon-device': dev || 'test-device-1' }, body: JSON.stringify(body) });
    const post = (p, dev) => fetch(base + p, { method: 'POST', headers: { authorization: 'Bearer ui', 'x-neon-device': dev || 'test-device-1' } });

    // GET returns default
    let r = await get('/home/layout');
    assert.equal(r.status, 200);
    let layout = await r.json();
    assert.equal(layout.length, 5);
    assert.ok(layout.every((l) => l.show));

    // PUT saves a custom layout
    const custom = [{ id: 'k-run', show: true }, { id: 'k-need', show: true }, { id: 'k-up', show: false }, { id: 'k-done', show: true }];
    r = await put('/home/layout', custom);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), custom);

    // GET returns saved layout
    r = await get('/home/layout');
    assert.deepEqual(await r.json(), custom);

    // PUT with invalid layout returns 400
    r = await put('/home/layout', [{ id: 'k-bogus', show: true }]);
    assert.equal(r.status, 400);

    // POST /reset returns to default
    r = await post('/home/layout/reset');
    assert.equal(r.status, 200);
    r = await get('/home/layout');
    assert.ok((await r.json()).every((l) => l.show));

    // Per-device: different device id gets its own layout
    await put('/home/layout', [{ id: 'k-need', show: true }, { id: 'k-run', show: false }, { id: 'k-up', show: true }, { id: 'k-done', show: true }], 'test-device-phone');
    r = await get('/home/layout', 'test-device-phone');
    let phoneLayout = await r.json();
    assert.equal(phoneLayout.find((l) => l.id === 'k-run').show, false);
    r = await get('/home/layout', 'test-device-1');
    assert.ok((await r.json()).every((l) => l.show));

    // Agent token cannot access layout
    const srv2 = createSessionServer({ dir, webDir: new URL('../web', import.meta.url).pathname, tokens: { ag: { user: 'a', kind: 'agent', class: 'local' } } });
    await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
    const base2 = `http://127.0.0.1:${srv2.address().port}`;
    const agGet = (p) => fetch(base2 + p, { headers: { authorization: 'Bearer ag' } });
    r = await agGet('/home/layout');
    assert.equal(r.status, 403);
    srv2.closeAllConnections(); srv2.close();
  } finally {
    srv.closeAllConnections(); srv.close();
  }
});