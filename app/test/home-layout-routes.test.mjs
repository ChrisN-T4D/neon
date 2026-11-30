import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { createLayoutStore, DEFAULT_LAYOUT } from '../core/home/layout-store.mjs';
import { homeRoutes } from '../core/server/routes/home.mjs';

const layout = (places) => ({ v: 2, places: { need: null, today: null, done: null, run: null, lab: null, ...places } });

test('socket-free home layout routes enforce target validation and user scoping', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-unit-route-'));
  const store = createLayoutStore({ dir });
  const call = (user, device, path, method = 'GET', payload) => {
    const url = new URL(path, 'http://local');
    return homeRoutes({ layoutStore: store, json: (_res, status, value) => ({ status, value }), body: async () => payload },
      { req: { method, headers: { 'x-neon-device': device, 'x-neon-device-label': device } }, res: {}, url,
        parts: url.pathname.slice(1).split('/'), who: { user, kind: 'ui' } });
  };
  try {
    assert.equal((await call('owner', 'phone', '/home/layout?device=../bad', 'PUT', layout({ need: 'k-money' }))).status, 400);
    assert.equal((await call('owner', '../bad', '/home/layout', 'PUT', layout({ need: 'k-money' }))).status, 400);
    assert.equal((await call('owner', 'phone', '/home/layout', 'PUT', layout({ need: 'k-money' }))).status, 200);
    assert.equal((await call('owner', 'phone', '/home/layout?device=desktop', 'PUT', layout({ need: 'k-goals' }))).status, 200);
    assert.deepEqual((await call('owner', 'phone', '/home/layout/devices')).value.map((d) => d.id).sort(), ['desktop', 'phone']);
    assert.deepEqual((await call('another', 'phone', '/home/layout/devices')).value, []);
    assert.equal((await call('owner', 'phone', '/home/layout/apply-all', 'POST', layout({ need: 'bad-card' }))).status, 400);
    assert.equal((await call('owner', 'phone', '/home/layout?device=desktop')).value.places.need, 'k-goals');
    assert.deepEqual((await call('owner', 'phone', '/home/layout/apply-all', 'POST', layout({ need: 'k-money' }))).value, { written: 2 });
    assert.equal((await call('owner', 'phone', '/home/layout?device=desktop')).value.places.need, 'k-money');
    assert.equal((await call('owner', 'new', '/home/layout')).value.places.need, DEFAULT_LAYOUT.places.need);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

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

test('home layout device list, target save and apply-all stay within the signed-in user', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-devices-'));
  const srv = createSessionServer({ dir, webDir: new URL('../web', import.meta.url).pathname,
    tokens: { owner: { user: 'owner', kind: 'ui' }, other: { user: 'other', kind: 'ui' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const request = (token, device, path, method = 'GET', value, label) => fetch(base + path, {
    method, headers: { authorization: `Bearer ${token}`, 'x-neon-device': device,
      ...(label ? { 'x-neon-device-label': label } : {}), ...(value === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(value === undefined ? {} : { body: JSON.stringify(value) })
  });
  const desk = layout({ need: 'k-money' }), phone = layout({ today: 'k-goals' });
  try {
    assert.equal((await request('owner', 'never-opened', '/home/layout/devices').then((r) => r.json())).length, 0);
    await request('owner', 'desktop', '/home/layout', 'PUT', desk, 'Desktop (Chrome on Windows)');
    await request('owner', 'phone', '/home/layout', 'PUT', phone, 'Phone (Android app)');
    await request('other', 'desktop', '/home/layout', 'PUT', layout({ need: 'k-dev' }), 'Other desktop');
    let list = await request('owner', 'phone', '/home/layout/devices').then((r) => r.json());
    assert.deepEqual(list.map((d) => d.id).sort(), ['desktop', 'phone']);
    assert.equal(list.find((d) => d.id === 'phone').label, 'Phone (Android app)');
    assert.deepEqual(list.find((d) => d.id === 'desktop').layout, desk);
    assert.ok(list.every((d) => !Number.isNaN(Date.parse(d.savedAt))));
    assert.deepEqual((await request('other', 'desktop', '/home/layout/devices').then((r) => r.json())).map((d) => d.id), ['desktop']);

    await request('owner', 'phone', '/home/layout?device=desktop', 'PUT', phone, 'Phone (Android app)');
    list = await request('owner', 'phone', '/home/layout/devices').then((r) => r.json());
    assert.equal(list.find((d) => d.id === 'desktop').label, 'Desktop (Chrome on Windows)');
    assert.deepEqual((await request('owner', 'phone', '/home/layout').then((r) => r.json())), phone);
    assert.deepEqual((await request('other', 'desktop', '/home/layout').then((r) => r.json())).places.need, 'k-dev');

    for (const path of ['/home/layout?device=../escape', '/home/layout?device=', '/home/layout?device=bad.id']) {
      assert.equal((await request('owner', 'phone', path, 'PUT', desk)).status, 400);
    }
    assert.equal((await request('owner', '../escape', '/home/layout', 'PUT', desk)).status, 400);
    const ownerDir = join(dir, 'home-layouts', readdirSync(join(dir, 'home-layouts')).find((d) =>
      readdirSync(join(dir, 'home-layouts', d)).includes('phone.json')));
    const before = readFileSync(join(ownerDir, 'desktop.json'), 'utf8');
    assert.equal((await request('owner', 'phone', '/home/layout/apply-all', 'POST', layout({ need: 'bogus' }))).status, 400);
    assert.equal(readFileSync(join(ownerDir, 'desktop.json'), 'utf8'), before);

    const applied = await request('owner', 'phone', '/home/layout/apply-all', 'POST', desk).then((r) => r.json());
    assert.equal(applied.written, 2);
    assert.deepEqual((await request('owner', 'desktop', '/home/layout').then((r) => r.json())), desk);
    assert.deepEqual((await request('owner', 'phone', '/home/layout').then((r) => r.json())), desk);
    assert.deepEqual((await request('owner', 'never-opened', '/home/layout').then((r) => r.json())), DEFAULT_LAYOUT);
    assert.deepEqual((await request('other', 'desktop', '/home/layout').then((r) => r.json())).places.need, 'k-dev');
  } finally { srv.closeAllConnections(); srv.close(); }
});
