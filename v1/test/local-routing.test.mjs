import test from 'node:test';
import assert from 'node:assert/strict';
import { selectLocalEngine } from '../src/engines/local-routing.mjs';
import { EngineRouter } from '../src/engines/router.mjs';

function setup() {
  const engines = {
    mi50: { id: 'mi50', tier: 'local', driver: 'opencode', routing: { tasks: ['text'] } },
    pc: { id: 'pc', tier: 'local', driver: 'opencode', routing: { tasks: ['code'] } },
    cloud: { id: 'cloud', tier: 'frontier' },
  };
  return { engines, status: {}, list: () => Object.values(engines), getSpec: (id) => engines[id] };
}

test('local routing honors pins, task fit, free capacity, and shortest busy queue', () => {
  const registry = setup();
  assert.equal(selectLocalEngine(registry, { task: 'implement tests' }).engineId, 'pc');
  assert.equal(selectLocalEngine(registry, { task: 'summarize notes' }).engineId, 'mi50');
  assert.equal(selectLocalEngine(registry, { requested: 'mi50', task: 'implement tests' }).engineId, 'mi50');
  assert.equal(selectLocalEngine(registry, { taskType: 'code', loads: new Map([['pc', 1]]) }).engineId, 'mi50');
  assert.equal(selectLocalEngine(registry, { taskType: 'code', loads: new Map([['pc', 3], ['mi50', 1]]) }).engineId, 'mi50');
});

test('local routing excludes disabled, offline and privacy-disallowed workers without cloud fallback', () => {
  const registry = setup();
  registry.engines.pc.status = { endpoint: { ok: false } };
  assert.equal(selectLocalEngine(registry).engineId, 'mi50');
  assert.throws(() => selectLocalEngine(registry, { requested: 'pc' }), /unavailable/);
  registry.engines.mi50.routing.privateAllowed = false;
  assert.throws(() => selectLocalEngine(registry, { privateOnly: true }), /No eligible local engine/);
  registry.engines.mi50.enabled = false;
  assert.throws(() => selectLocalEngine(registry), /No eligible local engine/);
  assert.throws(() => selectLocalEngine(registry, { requested: 'cloud' }), /unavailable/);
});

test('chat routing keeps a specific second local assignment in private mode', () => {
  const registry = setup();
  const router = new EngineRouter({ registry, defaults: { localEngine: 'mi50' } });
  assert.equal(router.pick({ requested: 'pc', localOnly: true }).engineId, 'pc');
  assert.equal(router.pick({ prompt: 'implement tests' }).engineId, 'pc');
  registry.engines.pc.routing.privateAllowed = false;
  registry.engines.mi50.routing.privateAllowed = false;
  assert.throws(() => router.pick({ localOnly: true }), /No eligible local engine/);
});
