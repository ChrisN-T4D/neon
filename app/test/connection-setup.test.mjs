import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { connectionTokenWants } from '../core/gateway/connections.mjs';

test('configured connections list exact names and share a name when needed', () => {
  const wants = connectionTokenWants({ servers: { registry: { token: 'lab-registry' }, another: { token: 'lab-registry' }, invalid: { token: 'Bad name' }, open: {} } });
  assert.deepEqual(wants['lab-registry'], ['Connection: registry', 'Connection: another']);
  assert.equal(Object.keys(wants).length, 1);
});

test('guided setup selects the configured name and saves only through the token endpoint', async () => {
  const requests = [], registered = {};
  const make = (tag) => ({ tag, nodeType: 1, children: [], listeners: {}, value: '', hidden: false, className: '', classList: { contains: () => false }, setAttribute(k,v) { this[k] = v; }, append(...a) { this.children.push(...a); }, replaceChildren(...a) { this.children = a; }, addEventListener(k, f) { this.listeners[k] = f; }, focus() {} });
  const doc = { createElement: make, createTextNode: (text) => ({ nodeType: 1, textContent: text }) };
  const response = { tokens: [{ name: 'lab-registry', set: false, usedBy: ['Connection: registry'] }], limits: { descriptionMax: 200 } };
  const fetch = async (url, opts = {}) => { requests.push({ url, opts }); return { ok: true, json: async () => response }; };
  vm.runInNewContext(readFileSync(new URL('../web/settings-tokens.js', import.meta.url), 'utf8'), { document: doc, window: { neonSettings: { register: (v) => { registered.tab = v; } } }, fetch, confirm: () => true, setTimeout });
  const host = make('host'); registered.tab.mount(host);
  await new Promise((r) => setImmediate(r));
  const all = (n) => [n, ...(n.children ?? []).flatMap(all)];
  const nodes = all(host);
  const select = nodes.find((n) => n['aria-label'] === 'Connection or token purpose');
  for (const name of ['lab-registry', 'homeassistant', 'nextcloud', 'railway']) assert.ok(select.children.some((n) => n.value === name), name);
  select.value = 'lab-registry'; select.listeners.change();
  nodes.find((n) => n['aria-label'] === 'Token value').value = 'synthetic-value-only';
  nodes.find((n) => n.textContent === 'Save token').onclick();
  await new Promise((r) => setImmediate(r));
  const put = requests.find((r) => r.opts.method === 'PUT');
  assert.equal(put.url, '/settings/tokens/lab-registry');
  assert.equal(JSON.parse(put.opts.body).value, 'synthetic-value-only');
});
