import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { DEFAULT_LAYOUT } from '../core/home/layout-store.mjs';

const layout = (places) => ({ v: 2, places: { need: null, today: null, done: null, run: null, lab: null, ...places } });

test('home layout routes: GET/PUT/reset per device', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-route-'));
  const srv = createSessionServer({ dir, webDir: new URL('../web', import.meta.url).pathname, tokens: { ui: { user: 'owner', kind: 'ui' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;

  try {
    const headers = (dev, json) => ({ authorization: 'Bearer ui', 'x-neon-device': dev || 'test-device-1', ...(json ? { 'content-type': 'application/json' } : {}) });
    const get = (p, dev) => fetch(base + p, { headers: headers(dev) });
    const put = (p, body, dev) => fetch(base + p, { method: 'PUT', headers: headers(dev, true), body: JSON.stringify(body) });
    const post = (p, dev) => fetch(base + p, { method: 'POST', headers: headers(dev) });

    let r = await get('/home/layout');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), DEFAULT_LAYOUT);

    const custom = layout({ need: 'k-goals', today: 'k-up', done: 'k-money', run: 'k-run', lab: 'k-dev' });
    r = await put('/home/layout', custom);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), custom);
    r = await get('/home/layout');
    assert.deepEqual(await r.json(), custom);

    // an old list layout from a client that has not reloaded is still accepted and comes back as places
    r = await put('/home/layout', [{ id: 'k-need', show: false }, { id: 'k-run', show: true }, { id: 'k-up', show: true }, { id: 'k-done', show: true }]);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).places.need, null);

    for (const bad of [layout({ need: 'k-bogus' }), layout({ need: 'k-up', today: 'k-up' }), { v: 2, places: { side: 'k-up' } }]) {
      r = await put('/home/layout', bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
    }

    r = await post('/home/layout/reset');
    assert.equal(r.status, 200);
    r = await get('/home/layout');
    assert.deepEqual(await r.json(), DEFAULT_LAYOUT);

    await put('/home/layout', layout({ need: 'k-money' }), 'test-device-phone');
    r = await get('/home/layout', 'test-device-phone');
    assert.equal((await r.json()).places.need, 'k-money');
    r = await get('/home/layout', 'test-device-1');
    assert.deepEqual(await r.json(), DEFAULT_LAYOUT);

    // Agent token cannot access layout
    const srv2 = createSessionServer({ dir, webDir: new URL('../web', import.meta.url).pathname, tokens: { ag: { user: 'a', kind: 'agent', class: 'local' } } });
    await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
    const base2 = `http://127.0.0.1:${srv2.address().port}`;
    r = await fetch(base2 + '/home/layout', { headers: { authorization: 'Bearer ag' } });
    assert.equal(r.status, 403);
    srv2.closeAllConnections(); srv2.close();
  } finally {
    srv.closeAllConnections(); srv.close();
  }
});
