import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { settingsRoutes } from '../core/server/routes/settings.mjs';

test('engine settings includes fresh reports and marks disconnected nodes', async () => {
  const now = Date.now();
  const nodes = {
    registry: { list: () => [{ id: 'desk' }, { id: 'offline' }, { id: 'workspace' }] },
    online: (id) => id === 'desk',
    reports: () => [
      { id: 'desk', at: now, available: true, unavailableEngines: [], models: [{ id: 'qwen', engine: 'strata', running: 0, concurrency: 1, endpoint: 'private' }] },
      { id: 'offline', at: now, available: true, models: [{ id: 'old', engine: 'strata' }] },
    ],
  };
  const ctx = { nodes, engineControl: { status: async () => ({ engines: {} }) }, json: (_res, status, value) => ({ status, value }) };
  const out = await settingsRoutes(ctx, { req: { method: 'GET' }, res: {}, url: new URL('http://localhost/settings/engines'), parts: ['settings', 'engines'], who: { kind: 'ui' } });
  assert.equal(out.value.nodes.length, 2);
  assert.deepEqual(out.value.nodes[0].report.models, [{ id: 'qwen', engine: 'strata', running: 0, concurrency: 1 }]);
  assert.equal(out.value.nodes[1].online, false);
  assert.equal(out.value.nodes[1].report, null);
});

test('settings displays engine groups and disconnected nodes', async () => {
  const make = (tag) => ({ tag, nodeType: 1, children: [], setAttribute() {}, append(...a) { this.children.push(...a); }, replaceChildren(...a) { this.children = a; } });
  const document = { createElement: make, createTextNode: (text) => ({ nodeType: 1, textContent: text }) };
  let panel;
  const window = { neonSettings: { register: (p) => { panel = p; } } };
  const data = { engines: { claude: { availability: { state: 'available' } }, codex: { availability: { state: 'available' } } }, nodes: [{ id: 'desk', online: false, report: null }], helper: { available: true } };
  vm.runInNewContext(readFileSync(new URL('../web/settings-engines.js', import.meta.url), 'utf8'), { document, window, fetch: async () => ({ ok: true, json: async () => data }) });
  const host = make('div'); panel.mount(host);
  await new Promise((resolve) => setImmediate(resolve));
  const words = (n) => [n.textContent ?? '', ...(n.children ?? []).flatMap(words)];
  const text = words(host).join(' ');
  for (const expected of ['Local engines', 'Strata', 'Cloud engines', 'Claude', 'Codex', 'desk', 'disconnected']) assert.ok(text.includes(expected), expected);
});
