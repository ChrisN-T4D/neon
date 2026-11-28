import test from 'node:test';
import assert from 'node:assert/strict';
import { devicesRoutes } from '../core/server/routes/devices.mjs';
import { nodeRoutes } from '../core/server/routes/node.mjs';
import { neonVersion } from '../core/version.mjs';

const V = neonVersion();
const older = V.replace(/\d+$/, (n) => String(Math.max(0, Number(n) - 1)));
const call = async (route, deps, { method = 'GET', parts, who, payload } = {}) => {
  let out = null;
  const json = (_res, status, obj) => { out = { status, obj }; return true; };
  await route({ ...deps, json, body: async () => payload ?? {} }, { req: { method }, res: {}, parts, who, url: new URL('http://x/') });
  return out;
};
const nodes = (list) => ({ registry: { list: () => list, update: (id, v) => Object.assign(list.find((n) => n.id === id), v) }, presence: new Map(), online: () => true });

test('Settings > Devices says Neon\'s version and marks every PC and phone that is not on it', async () => {
  const devs = [
    { id: 'workspace', platform: 'linux', version: V, caps: [] },
    { id: 'my-pc', platform: 'windows', version: older, caps: [] },
    { id: 'old-pc', platform: 'windows', version: '2', caps: [] },
  ];
  const phoneStatus = async () => ({ gatewayVersion: V, phones: [{ device: 's23', app_version: V, last_seen_s: 3 }, { device: 'friend', app_version: older }] });
  const r = await call(devicesRoutes, { nodes: nodes(devs), phoneStatus, apkStore: { info: () => ({ available: true, url: '/downloads/neon-phone.apk' }) } },
    { parts: ['settings', 'devices'], who: { kind: 'ui' } });
  assert.equal(r.status, 200);
  assert.equal(r.obj.neonVersion, V);
  assert.deepEqual(r.obj.devices.map((d) => [d.id, d.versionState]), [['workspace', 'same'], ['my-pc', 'older'], ['old-pc', 'unknown']]);
  assert.equal(r.obj.phones.known, true);
  assert.equal(r.obj.phones.gatewayState, 'same');
  assert.deepEqual(r.obj.phones.list.map((p) => [p.name, p.version, p.versionState]), [['s23', V, 'same'], ['friend', older, 'older']]);
  assert.equal(r.obj.phoneApp.url, '/downloads/neon-phone.apk');
});

test('a phone gateway that does not answer is said plainly; no Phone module means no phone block', async () => {
  const down = await call(devicesRoutes, { nodes: nodes([]), phoneStatus: async () => null }, { parts: ['settings', 'devices'], who: { kind: 'ui' } });
  assert.deepEqual(down.obj.phones, { known: false });
  const throws = await call(devicesRoutes, { nodes: nodes([]), phoneStatus: async () => { throw new Error('ECONNREFUSED'); } }, { parts: ['settings', 'devices'], who: { kind: 'ui' } });
  assert.deepEqual(throws.obj.phones, { known: false });
  const none = await call(devicesRoutes, { nodes: nodes([]) }, { parts: ['settings', 'devices'], who: { kind: 'ui' } });
  assert.equal(none.obj.phones, null);
});

test('a node\'s hello is answered with Neon\'s version, and the node\'s own is kept', async () => {
  const devs = [{ id: 'my-pc', platform: 'windows', caps: [] }];
  const r = await call(nodeRoutes, { nodes: nodes(devs) }, { method: 'POST', parts: ['node', 'hello'], who: { kind: 'node', nodeId: 'my-pc' }, payload: { hostname: 'PC', version: older } });
  assert.equal(r.status, 200);
  assert.equal(r.obj.neonVersion, V);
  assert.equal(devs[0].version, older);
});
