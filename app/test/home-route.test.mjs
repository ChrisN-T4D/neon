import test from 'node:test';
import assert from 'node:assert/strict';
import { homeRoutes, refreshHome, HOME_MAX_STALE_MS } from '../core/server/routes/home.mjs';

// Opening Home answers from the last build at once and rebuilds behind it; only a first build, a very old one, or ?fresh=1 makes the person wait.
const ui = { kind: 'ui', user: 'owner' };
function rig({ ttl = 15000, delay = 0 } = {}) {
  let n = 0; const cache = { home: null }, builds = [];
  const home = async () => { n += 1; const id = n; builds.push(id); if (delay) await new Promise((r) => setTimeout(r, delay)); return { build: id }; };
  const json = (_res, status, value) => ({ status, value });
  const get = (query = '', who = ui) => homeRoutes({ home, homeTtlMs: ttl, cache, json, dismissals: null, body: async () => ({}) }, { req: { method: 'GET', headers: {} }, res: {}, url: new URL(`http://x/home${query}`), parts: ['home'], who });
  return { cache, builds, get, home };
}
const settle = async (c) => { while (c.building) await c.building.catch(() => {}); };

test('the first request builds Home and waits for it; the next one within the lifetime is the same answer with no new build', async () => {
  const { get, builds } = rig();
  assert.deepEqual((await get()).value, { build: 1 });
  assert.deepEqual((await get()).value, { build: 1 }); assert.deepEqual(builds, [1]);
});

test('an answer older than the lifetime is served AT ONCE, says it is refreshing, and a new build is made behind it', async () => {
  const { get, cache, builds } = rig({ delay: 40 });
  await get(); cache.home.at -= 20000;
  const t0 = Date.now(), r = await get();
  assert.ok(Date.now() - t0 < 30, 'did not wait for the new build'); assert.deepEqual(r.value, { build: 1, refreshing: true });
  await settle(cache); assert.deepEqual(builds, [1, 2]);
  assert.deepEqual((await get()).value, { build: 2 }, 'the next open has the new build, with no refreshing flag');
});

test('a build older than the limit, or ?fresh=1, is waited for', async () => {
  const { get, cache, builds } = rig();
  await get(); cache.home.at -= HOME_MAX_STALE_MS + 1000; assert.deepEqual((await get()).value, { build: 2 });
  assert.deepEqual((await get('?fresh=1')).value, { build: 3 }); assert.deepEqual(builds, [1, 2, 3]);
});

test('two requests at once start one build', async () => {
  const { get, builds } = rig({ delay: 30 });
  const [a, b] = await Promise.all([get(), get()]); assert.deepEqual([a.value.build, b.value.build], [1, 1]); assert.deepEqual(builds, [1]);
});

test('?fresh=1 while an older build is still running waits for it and then builds again (that build may predate what the person just did)', async () => {
  const { get, cache, builds } = rig({ delay: 50 });
  await get(); cache.home.at -= 20000;
  await get(); // starts a background build (build 2)
  assert.ok(cache.building, 'a build is running');
  const r = await get('?fresh=1'); assert.deepEqual(builds, [1, 2, 3]); assert.deepEqual(r.value, { build: 3 });
});

test('a build that finishes after the cache was dropped on purpose is not kept (a card was answered while it ran)', async () => {
  const { get, cache, builds } = rig({ delay: 40 });
  await get(); cache.home.at -= 20000; await get(); // background build 2 running
  cache.home = null; // what answering a card does
  await settle(cache); assert.equal(cache.home, null, 'the older build was not put back');
  assert.deepEqual((await get()).value, { build: 3 }); assert.deepEqual(builds, [1, 2, 3]);
});

test('only the signed-in person may read Home, and a missing Home is a 404', async () => {
  const { get } = rig(); assert.equal((await get('', { kind: 'agent', user: 'claude' })).status, 403);
  const r = await homeRoutes({ home: null, homeTtlMs: 1, cache: {}, json: (_a, s, v) => ({ status: s, value: v }) }, { req: { method: 'GET', headers: {} }, res: {}, url: new URL('http://x/home'), parts: ['home'], who: ui });
  assert.equal(r.status, 404);
});

test('refreshHome shares one build and clears itself even when the build fails', async () => {
  const cache = { home: null }; let n = 0; const home = async () => { n += 1; throw new Error('sources down'); };
  await assert.rejects(refreshHome({ cache, home }), /sources down/); assert.equal(cache.building, null);
  await assert.rejects(refreshHome({ cache, home }), /sources down/); assert.equal(n, 2, 'it can be tried again');
});
