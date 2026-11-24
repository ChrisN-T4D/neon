// "No exposed entities found in domain(s): automation": Home Assistant's Assist list is a wall that hides every automation the owner did not expose.
// ha_automations reads the automations from the states instead, so Neon can SEE them (name, on/off, last run); it cannot run, switch or change one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeAssistant } from '../core/home/ha.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';

const STATES = [
  { entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen' } },
  { entity_id: 'automation.porch_light_at_dusk', state: 'on', attributes: { friendly_name: 'Porch light at dusk', last_triggered: '2026-11-23T22:00:00+00:00' } },
  { entity_id: 'automation.garage_close_night', state: 'on', attributes: { friendly_name: 'Garage: close at night', last_triggered: null } },
  { entity_id: 'automation.old_thing', state: 'off', attributes: { friendly_name: 'An old thing', last_triggered: '2026-11-01T00:00:00+00:00' } },
  { entity_id: 'automation.no_name', state: 'on', attributes: {} },
  { entity_id: 'script.remind_me', state: 'off', attributes: { friendly_name: 'Remind me' } },
];
const client = (over = {}) => { const calls = []; const ha = new HomeAssistant({ base: 'http://ha.test:8123', token: () => 'T', fetchImpl: async (url, o) => { calls.push([o.method, url]); return over.fail ? { ok: false, status: 500, text: async () => '' } : { ok: true, text: async () => JSON.stringify(over.states ?? STATES) }; }, todos: ['todo.a'], calendars: [] }); return { ha, calls }; };
const caller = { user: 'claude', class: 'cloud' }, NOW = new Date('2026-11-24T00:00:00Z');
const world = (extra = {}) => { const log = []; const { ha, calls } = client(extra); const gw = createGateway({ devices: { known: () => ['neon'] }, ha, upstreams: {}, asks: null, home: '/home/neon', now: () => NOW, audit: (e) => log.push(e) }); return { gw, calls, log, ha }; };

test('automations(): only automation.* entities, with name, state and last run, sorted by name; nothing is written', async () => {
  const { ha, calls } = client(); const list = await ha.automations();
  assert.deepEqual(list.map((a) => a.name), ['An old thing', 'automation.no_name', 'Garage: close at night', 'Porch light at dusk']);
  assert.deepEqual(list.find((a) => a.id === 'automation.no_name'), { id: 'automation.no_name', name: 'automation.no_name', state: 'on', lastTriggered: null }, 'a missing name falls back to the id');
  assert.equal(list.find((a) => a.id === 'automation.old_thing').state, 'off');
  assert.equal(list.find((a) => a.id === 'automation.porch_light_at_dusk').lastTriggered, '2026-11-23T22:00:00+00:00');
  assert.deepEqual(calls, [['GET', 'http://ha.test:8123/api/states']], 'one read, no write');
});

test('ha_automations: lists them with state and when each last ran, counts the ones that are on, and shows only automations', async () => {
  const { gw, log } = world();
  assert.ok(gw.has('ha_automations'));
  const t = (await gw.call('ha_automations', {}, caller)).text;
  assert.match(t, /^4 automations \(3 on\):/);
  assert.match(t, /^on {2}Porch light at dusk \(automation\.porch_light_at_dusk; last ran 2 h ago\)$/m);
  assert.match(t, /^off An old thing \(automation\.old_thing; last ran 23 days ago\)$/m);
  assert.match(t, /^on {2}Garage: close at night \(automation\.garage_close_night; never ran\)$/m);
  assert.doesNotMatch(t, /Kitchen|Remind me|light\.kitchen|script\./, 'a light and a script are not automations');
  assert.equal(log.at(-1).tool, 'ha_automations');
});

test('ha_automations: a filter narrows by name or id; no match and an unreachable Home Assistant are plain sentences', async () => {
  const { gw } = world();
  const one = (await gw.call('ha_automations', { filter: 'GARAGE' }, caller)).text; assert.match(one, /^1 automation matching "garage"/); assert.ok(!/Porch/.test(one));
  assert.match((await gw.call('ha_automations', { filter: 'zzz' }, caller)).text, /No automation matches "zzz" \(Home Assistant has 4\)/);
  assert.match((await world({ states: [] }).gw.call('ha_automations', {}, caller)).text, /has no automations/);
  await assert.rejects(() => world({ fail: true }).gw.call('ha_automations', {}, caller), /ha_automations: Home Assistant GET \/api\/states failed: 500/);
});

test('ha_automations is a read: it is not offered without the Home Assistant add-on, and it holds no write path', async () => {
  const bare = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks: null, home: '/home/neon' });
  assert.ok(!bare.has('ha_automations'));
  const { calls, gw } = world(); await gw.call('ha_automations', {}, caller);
  assert.ok(calls.every(([method]) => method === 'GET'));
});
