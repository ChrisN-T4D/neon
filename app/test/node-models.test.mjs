import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeHub, NodeRegistry } from '../devices/hub.mjs';
import { modelReport } from '../devices/agents/node/ops/engines.mjs';
import { _setConfig } from '../devices/agents/node/agent.mjs';

const model = { id: 'local-model', engine: 'ollama', endpoint: 'Ollama :11434', concurrency: 2, running: 1, loaded: true };

test('NodeHub keeps a previously seen model when a later engine report is empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-models-'));
  try {
    const registry = new NodeRegistry({ file: join(dir, 'nodes.json') });
    registry.add('test-pc');
    const hub = new NodeHub({ registry, now: () => 1000 });
    hub.setModels('test-pc', [model]);
    hub.setModels('test-pc', []);
    const [report] = hub.reports();
    assert.deepEqual(report.models.map((m) => m.id), ['local-model']);
    assert.equal(report.available, false);
    assert.deepEqual(report.unavailableEngines, ['ollama']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('NodeHub retains models from an engine missing from a partial report as unavailable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-models-'));
  try {
    const registry = new NodeRegistry({ file: join(dir, 'nodes.json') });
    registry.add('test-pc');
    const hub = new NodeHub({ registry });
    hub.setModels('test-pc', [model, { ...model, id: 'other-model', engine: 'llamacpp' }]);
    hub.setModels('test-pc', [model]);
    const [report] = hub.reports();
    assert.deepEqual(report.models.map((m) => m.id), ['local-model', 'other-model']);
    assert.deepEqual(report.unavailableEngines, ['llamacpp']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('NodeHub does not invent a model for an initial empty report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-models-'));
  try {
    const registry = new NodeRegistry({ file: join(dir, 'nodes.json') });
    registry.add('test-pc');
    const hub = new NodeHub({ registry });
    hub.setModels('test-pc', []);
    assert.deepEqual(hub.reports()[0].models, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('local discovery reports only an offered engine that is actually answering', async () => {
  _setConfig({ mode: 'paired', engines: { ollama: { offer: true }, lmstudio: { offer: false }, llamacpp: { offer: true } } });
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'ollama-model' }] }) };
    if (url.endsWith('/api/ps')) return { ok: true, json: async () => ({ models: [{ name: 'ollama-model' }] }) };
    throw new Error('engine unavailable');
  };
  try {
    const models = await modelReport({ fetchImpl, run: async () => { throw new Error('no GPU'); } });
    assert.deepEqual(models.map((m) => [m.engine, m.id, m.running]), [['ollama', 'ollama-model', 0]]);
  } finally { _setConfig({ mode: 'paired', engines: {} }); }
});
