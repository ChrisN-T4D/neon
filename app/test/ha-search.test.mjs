import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeAssistant } from '../core/home/ha.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';

const states = [
  { entity_id: 'sensor.kitchen_temperature', state: '21', attributes: { friendly_name: 'Kitchen temperature', unit_of_measurement: '°C' } },
  { entity_id: 'automation.kitchen_night', state: 'on', attributes: { friendly_name: 'Kitchen at night', id: 'night/one' } },
  { entity_id: 'script.kitchen', state: 'off', attributes: { friendly_name: 'Kitchen routine', token: 'hidden' } },
];
function world() {
  const calls = [], audit = [], wsCalls = [];
  class Socket extends EventTarget {
    constructor(url) { super(); assert.equal(url, 'ws://ha/api/websocket'); queueMicrotask(() => this.reply({ type: 'auth_required' })); }
    reply(body) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(body) })); }
    send(raw) {
      const msg = JSON.parse(raw); wsCalls.push(msg);
      queueMicrotask(() => this.reply(msg.type === 'auth' ? { type: 'auth_ok' } : { id: 1, type: 'result', success: true, result: { config: { triggers: [{ trigger: 'time', at: '22:00:00' }], actions: [{ action: 'light.turn_off' }], password: 'hidden' } } }));
    }
    close() { this.dispatchEvent(new Event('close')); }
  }
  const ha = new HomeAssistant({ base: 'http://ha', token: 'SECRET', WebSocketImpl: Socket, fetchImpl: async (url, init) => {
    calls.push([init.method, url]);
    let body = url.endsWith('/api/states') ? states : url.includes('/api/config/automation/config/') ? { triggers: [{ trigger: 'time', at: '22:00:00' }], actions: [{ action: 'light.turn_off' }], password: 'hidden' } : states.find((x) => url.endsWith('/' + x.entity_id));
    return { ok: !!body, status: body ? 200 : 404, text: async () => JSON.stringify(body) };
  } });
  const gw = createGateway({ devices: { known: () => [] }, ha, home: '/home/neon', audit: (e) => audit.push(e) });
  return { ha, gw, calls, audit, wsCalls };
}
const caller = { user: 'owner', class: 'cloud' };

test('all-state search includes unexposed domains, combines words, and paginates without losing matches', async () => {
  const { ha, calls } = world();
  const page = await ha.search({ query: 'KITCHEN', limit: 2 });
  assert.equal(page.total, 3); assert.equal(page.nextOffset, 2);
  const next = await ha.search({ query: 'kitchen', offset: page.nextOffset, limit: 2 });
  assert.equal(next.entities.length, 1); assert.equal(next.nextOffset, null);
  assert.equal(new Set([...page.entities, ...next.entities].map((x) => x.id)).size, 3);
  assert.equal((await ha.search({ query: 'kitchen temp', domain: 'sensor' })).entities[0].unit, '°C');
  assert.equal((await ha.search({ query: 'nothing' })).total, 0);
  assert.ok(calls.every(([method, url]) => method === 'GET' && url === 'http://ha/api/states'));
});

test('entity details use GET; automation logic uses only the runtime read command, independent of editor ids', async () => {
  const { ha, calls, wsCalls } = world();
  assert.equal((await ha.entity('sensor.kitchen_temperature')).attributes.unit_of_measurement, '°C');
  const config = await ha.automationConfig('automation.kitchen_night');
  assert.equal(config.triggers[0].at, '22:00:00');
  assert.deepEqual(calls, [['GET', 'http://ha/api/states/sensor.kitchen_temperature']]);
  assert.deepEqual(wsCalls, [{ type: 'auth', access_token: 'SECRET' }, { id: 1, type: 'automation/config', entity_id: 'automation.kitchen_night' }]);
  await assert.rejects(() => ha.entity('sensor.missing'), /404/);
});

test('invalid inputs never reach Home Assistant', async () => {
  const { ha, calls } = world();
  for (const args of [{ limit: 101 }, { offset: -1 }, { domain: '../services' }, { query: 42 }]) await assert.rejects(() => ha.search(args));
  for (const id of ['../services/light/turn_on', 'sensor.x?y', '', null]) await assert.rejects(() => ha.entity(id));
  await assert.rejects(() => ha.automationConfig('script.kitchen'), /automation/);
  assert.equal(calls.length, 0);
});

test('runtime lookup reports authentication, permissions and missing definitions without leaking server details', async () => {
  for (const [reply, error] of [
    [{ type: 'auth_invalid', message: 'SECRET' }, /refused the token/],
    [{ type: 'result', id: 1, success: false, error: { code: 'not_found', message: 'SECRET' } }, /not_found/],
    [{ type: 'result', id: 1, success: true, result: { config: null } }, /no runtime definition/],
  ]) {
    let closed = false;
    class Socket extends EventTarget {
      constructor() { super(); queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(reply) }))); }
      close() { closed = true; }
    }
    const ha = new HomeAssistant({ base: 'http://ha', token: 'SECRET', WebSocketImpl: Socket });
    await assert.rejects(() => ha.automationConfig('automation.test'), (e) => error.test(e.message) && !e.message.includes('SECRET'));
    assert.equal(closed, true);
  }
});

test('gateway offers direct reads, masks credentials, audits without values, and omits tools when HA is off', async () => {
  const { gw, calls, audit } = world();
  assert.equal(JSON.parse((await gw.call('ha_search', { domain: 'automation' }, caller)).text).total, 1);
  const entity = (await gw.call('ha_entity', { entity: 'script.kitchen' }, caller)).text;
  assert.doesNotMatch(entity, /hidden|SECRET/);
  const config = (await gw.call('ha_automation', { entity: 'automation.kitchen_night' }, caller)).text;
  assert.match(config, /light.turn_off/); assert.doesNotMatch(config, /hidden|SECRET/);
  assert.ok(calls.every(([method]) => method === 'GET'));
  assert.doesNotMatch(JSON.stringify(audit), /hidden|SECRET|22:00/);
  const off = createGateway({ devices: { known: () => [] }, ha: null, home: '/home/neon' });
  for (const name of ['ha_search', 'ha_entity', 'ha_automation']) assert.equal(off.has(name), false);
});
