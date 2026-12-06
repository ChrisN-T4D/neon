import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const web = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');

test('the shared top bar has an accessible Settings button and loads settings on every page', () => {
  const html = web('index.html');
  assert.match(html, /<button[^>]+id="settings-open"[^>]+type="button"[^>]+aria-label="Open Settings"[^>]*>Settings<\/button>/);
  for (const script of ['settings.js', 'settings-engines.js', 'settings-rules.js', 'settings-connections.js', 'settings-tokens.js', 'settings-devices.js', 'settings-memory.js', 'settings-instructions.js', 'settings-schedules.js', 'settings-maintenance.js', 'settings-autoreview.js']) assert.match(html, new RegExp(`src="/${script}"`), script);
});

test('clicking the top-bar Settings button opens the settings dialog', async () => {
  const listeners = new Map();
  const make = () => ({ nodeType: 1, children: [], dataset: {}, append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; }, setAttribute(k, v) { if (k.startsWith('data-')) this.dataset[k.slice(5)] = v; }, addEventListener(type, fn) { listeners.set(type, fn); }, classList: { toggle() {} }, showModal() { this.open = true; }, close() { this.open = false; } });
  const button = make();
  const document = { body: make(), getElementById(id) { return id === 'settings-open' ? button : null; }, createElement: make, createTextNode(text) { return { textContent: text }; } };
  const context = vm.createContext({ document, window: {}, fetch: async () => ({ ok: true, json: async () => ({ config: { roles: [], defaults: {} }, engines: [] }) }), confirm: () => true });
  vm.runInContext(web('settings.js'), context);
  listeners.get('click')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.body.children.length, 1);
  assert.equal(document.body.children[0].open, true);
});
