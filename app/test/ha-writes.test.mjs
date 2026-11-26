import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HomeAssistant } from '../core/home/ha.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';

const definition = { alias: 'Winter', triggers: [{ trigger: 'time', at: '07:00:00' }], conditions: [], actions: [{ action: 'climate.set_temperature', data: { temperature: 71 } }] };
const caller = { user: 'test-owner', class: 'cloud' };
function world({ backupDir = mkdtempSync(join(tmpdir(), 'ha-write-')) } = {}) {
  const configs = new Map([['existing', { ...definition, id: 'existing' }]]), calls = [], audit = [];
  const states = [{ entity_id: 'automation.package', state: 'on', attributes: { id: 'package' } }, { entity_id: 'climate.hall', state: 'cool', attributes: { hvac_modes: ['heat', 'cool', 'heat_cool', 'off'], min_temp: 50, max_temp: 90 } }];
  const ha = new HomeAssistant({ base: 'http://ha', token: 'SECRET', backupDir, audit: (e) => audit.push({ ...e, sent: calls.filter((x) => x.method === 'POST').length }), fetchImpl: async (url, init) => {
    const path = new URL(url).pathname, method = init.method, body = init.body && JSON.parse(init.body); calls.push({ path, method, body });
    let value = null;
    if (path.startsWith('/api/config/automation/config/')) {
      const id = path.split('/').at(-1);
      if (method === 'POST') { assert.ok(readdirSync(backupDir).length, 'backup precedes write'); configs.set(id, body); value = { result: 'ok' }; }
      else value = configs.get(id);
    } else if (path === '/api/states') value = states;
    else if (path.startsWith('/api/states/')) value = states.find((x) => x.entity_id === path.split('/').at(-1));
    else if (path.startsWith('/api/services/')) value = [];
    return { ok: value != null, status: value != null ? 200 : 404, text: async () => JSON.stringify(value) };
  } });
  const asks = { buildApproval: async (action) => ({ id: 'card', action }) };
  const gw = createGateway({ ha, asks, devices: { known: () => [] }, home: '/home/neon' });
  return { ha, gw, calls, configs, audit, backupDir };
}

test('changes create approval cards without requests, then run through approved executor', async () => {
  const { gw, calls } = world();
  for (const [tool, args] of [
    ['ha_climate_set', { entity: 'climate.hall', hvac_mode: 'heat', temperature: 71 }],
    ['ha_automation_save', { id: 'winter', config: definition, expected_version: null }],
    ['ha_automation_enabled', { entity: 'automation.package', enabled: false }],
  ]) {
    const card = await gw.call(tool, args, caller); assert.equal(card.ev.id, 'card');
    assert.equal(gw.needsApproval(tool), true);
  }
  assert.equal(calls.length, 0);
  await gw.executeApproved('ha_climate_set', { entity: 'climate.hall', hvac_mode: 'heat', temperature: 71 }, caller);
  assert.deepEqual(calls.find((x) => x.method === 'POST'), { method: 'POST', path: '/api/services/climate/set_temperature', body: { entity_id: 'climate.hall', hvac_mode: 'heat', temperature: 71 } });
});

test('create/update backup first, audit before write, and read back; stale version and creation collisions fail closed', async () => {
  const { ha, calls, configs, audit, backupDir } = world();
  const args = { id: 'winter', config: definition, expected_version: null };
  const saved = await ha.saveAutomation('owner', args); assert.equal(saved.saved, true);
  const file = join(backupDir, saved.backup), backup = JSON.parse(readFileSync(file));
  assert.equal(backup.before, null); assert.equal(statSync(file).mode & 0o077, 0);
  assert.equal(audit[0].sent, 0); assert.equal(configs.get('winter').id, 'winter');
  await assert.rejects(() => ha.saveAutomation('owner', args), /changed|exists/);
  const before = await ha.editorAutomation('winter');
  await ha.saveAutomation('owner', { ...args, config: { ...definition, alias: 'Updated winter' }, expected_version: before.version });
  assert.equal(configs.get('winter').alias, 'Updated winter');
  await assert.rejects(() => ha.saveAutomation('owner', { ...args, expected_version: before.version }), /changed/);
  assert.equal(calls.filter((x) => x.method === 'POST').length, 2);
});

test('package ids are never shadowed; disabling uses a fixed single-entity service', async () => {
  const { ha, calls } = world();
  assert.equal((await ha.editorAutomation('package')).editable, false);
  await assert.rejects(() => ha.saveAutomation('owner', { id: 'package', config: definition, expected_version: null }), /package\/include/);
  assert.equal(calls.filter((x) => x.method === 'POST').length, 0);
  await ha.setAutomationEnabled('owner', 'automation.package', false);
  assert.deepEqual(calls.find((x) => x.method === 'POST').body, { entity_id: 'automation.package', stop_actions: true });
});

test('invalid args cannot become approval cards or writes; supported modes and limits rechecked on execution', async () => {
  const { gw, ha, calls } = world();
  for (const args of [{ entity: 'light.x', hvac_mode: 'heat' }, { entity: 'climate.hall', temperature: 0 / 0 }, { entity: 'climate.hall', target_temp_low: 70 }, { entity: 'climate.hall', hvac_mode: 'bogus' }]) await assert.rejects(() => gw.call('ha_climate_set', args, caller));
  await assert.rejects(() => gw.call('ha_automation_save', { id: '../bad', config: definition, expected_version: null }, caller));
  await assert.rejects(() => ha.saveAutomation('owner', { id: 'ok', config: definition }), /expected_version/);
  assert.equal(calls.length, 0);
  await assert.rejects(() => ha.setClimate('owner', { entity: 'climate.hall', hvac_mode: 'dry' }), /not supported/);
  await assert.rejects(() => ha.setClimate('owner', { entity: 'climate.hall', temperature: 100 }), /outside/);
  await assert.rejects(() => ha.setClimate('', { entity: 'climate.hall', hvac_mode: 'heat' }), /actor/);
  assert.equal(calls.filter((x) => x.method === 'POST').length, 0);
});

test('mode-only and range changes select the correct service, and unavailable backups block saves', async () => {
  const { ha, calls } = world();
  await ha.setClimate('owner', { entity: 'climate.hall', hvac_mode: 'heat' });
  await ha.setClimate('owner', { entity: 'climate.hall', hvac_mode: 'heat_cool', target_temp_low: 69, target_temp_high: 75 });
  assert.deepEqual(calls.filter((x) => x.method === 'POST').map((x) => x.path), ['/api/services/climate/set_hvac_mode', '/api/services/climate/set_temperature']);
  const noBackup = world({ backupDir: null });
  await assert.rejects(() => noBackup.ha.saveAutomation('owner', { id: 'winter', config: definition, expected_version: null }), /backup/);
  assert.equal(noBackup.calls.length, 0);
});
