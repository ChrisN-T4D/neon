import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../core/config/index.mjs';
import { createEngineControl } from '../core/engines/control.mjs';

test('saved local model settings survive refreshed host configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-model-settings-'));
  const file = join(dir, 'neon.json');
  try {
    writeFileSync(file, JSON.stringify({ addons: { localModel: true }, localModel: { baseUrl: 'http://first.example/v1', model: 'old', visionModel: 'vision' }, modules: { memory: { mode: 'external' } } }));
    writeFileSync(join(dir, 'local-model.json'), JSON.stringify({ localModel: { baseUrl: 'http://second.example/v1', model: 'new' } }));
    const config = loadConfig(file);
    assert.equal(config.localModel.baseUrl, 'http://second.example/v1');
    assert.equal(config.localModel.model, 'new');
    assert.equal(config.localModel.visionModel, 'vision');
    assert.equal(config.modules.memory.mode, 'external');
    assert.equal(config.addons.localModel, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('malformed local model overrides stop startup with the filename', () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-model-settings-'));
  try {
    writeFileSync(join(dir, 'local-model.json'), '{');
    assert.throws(() => loadConfig(join(dir, 'neon.json')), /local-model\.json is not valid JSON/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('saving through engine settings updates the persistent override', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-model-save-'));
  const file = join(dir, 'neon.json');
  try {
    writeFileSync(file, JSON.stringify({ addons: { localModel: true }, localModel: { baseUrl: 'http://first.example/v1', model: 'old' } }));
    const config = loadConfig(file);
    const control = createEngineControl({ home: dir, config, localModel: config.localModel, configFile: join(dir, 'local-model.json') });
    const result = await control.saveLocalModel({ baseUrl: 'http://second.example/v1', model: 'new' });
    assert.equal(result.ok, true);
    const reloaded = loadConfig(file);
    assert.equal(reloaded.localModel.baseUrl, 'http://second.example/v1');
    assert.equal(reloaded.localModel.model, 'new');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
