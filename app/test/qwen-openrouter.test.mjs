import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connectOpenRouter, disconnectOpenRouter, openRouterState, OPENROUTER_BASE_URL } from '../core/engines/qwen-provider.mjs';
import { createEngineControl } from '../core/engines/control.mjs';

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const home = () => { const h = mkdtempSync(`${tmpdir()}/qor-`); mkdirSync(`${h}/.qwen`); return h; };
const settings = (h) => JSON.parse(readFileSync(`${h}/.qwen/settings.json`, 'utf8'));

test("Qwen on OpenRouter: writes the setup Qwen's own menu writes, keeps the rest of the file, and never hands the key back", () => {
  const h = home();
  writeFileSync(`${h}/.qwen/settings.json`, JSON.stringify({ ui: { autoModeAcknowledged: true }, $version: 4,
    modelProviders: { openai: [{ id: 'mine', baseUrl: 'http://other/v1', envKey: 'OTHER_KEY' }, { id: 'old/model:free', baseUrl: `${OPENROUTER_BASE_URL}/`, envKey: 'OPENROUTER_API_KEY' }] } }));
  const state = connectOpenRouter(h, { apiKey: KEY, model: 'google/gemma-4-31b-it:free', name: 'Google: Gemma 4 31B (free)' });
  assert.deepEqual(state, { provider: 'openrouter', model: 'google/gemma-4-31b-it:free' });
  assert.ok(!JSON.stringify(state).includes(KEY), 'the key is never returned');
  const s = settings(h);
  assert.deepEqual(s.modelProviders.openai, [
    { id: 'google/gemma-4-31b-it:free', name: 'Google: Gemma 4 31B (free)', baseUrl: OPENROUTER_BASE_URL, envKey: 'OPENROUTER_API_KEY' },
    { id: 'mine', baseUrl: 'http://other/v1', envKey: 'OTHER_KEY' }], 'an older OpenRouter entry is replaced; other providers are kept');
  assert.equal(s.env.OPENROUTER_API_KEY, KEY);
  assert.equal(s.security.auth.selectedType, 'openai');
  assert.deepEqual(s.model, { name: 'google/gemma-4-31b-it:free', baseUrl: OPENROUTER_BASE_URL });
  assert.equal(s.ui.autoModeAcknowledged, true); assert.equal(s.$version, 4);
  assert.equal(statSync(`${h}/.qwen/settings.json`).mode & 0o777, 0o600, 'owner-only: it holds the key');
});

test('Qwen on OpenRouter: change the model and keep the saved key; refuse a wrong key, a missing model, and a file that is not plain JSON', () => {
  const h = home();
  assert.throws(() => connectOpenRouter(h, { model: 'x/y:free', keepKey: true }), /No OpenRouter key is saved yet/);
  connectOpenRouter(h, { apiKey: KEY, model: 'a/b:free' });
  assert.deepEqual(connectOpenRouter(h, { model: 'nvidia/nemotron-3.5-lightning:free', keepKey: true }), { provider: 'openrouter', model: 'nvidia/nemotron-3.5-lightning:free' });
  assert.equal(settings(h).env.OPENROUTER_API_KEY, KEY, 'the key stayed');
  assert.throws(() => connectOpenRouter(h, { apiKey: 'sk-proj-abc', model: 'a/b:free' }), /start with sk-or-/);
  assert.throws(() => connectOpenRouter(h, { apiKey: KEY, model: '' }), /Pick a model/);
  const h2 = home(); writeFileSync(`${h2}/.qwen/settings.json`, '{ // a comment\n "ui": {} }');
  assert.throws(() => connectOpenRouter(h2, { apiKey: KEY, model: 'a/b:free' }), /not plain JSON/);
  assert.equal(readFileSync(`${h2}/.qwen/settings.json`, 'utf8'), '{ // a comment\n "ui": {} }', 'that file is left untouched');
});

test('Qwen on OpenRouter: disconnect removes the key, the entry and the selection, and nothing else', () => {
  const h = home();
  writeFileSync(`${h}/.qwen/settings.json`, JSON.stringify({ ui: { x: 1 }, env: { OTHER: 'keep' }, modelProviders: { openai: [{ id: 'mine', baseUrl: 'http://other/v1' }] } }));
  connectOpenRouter(h, { apiKey: KEY, model: 'a/b:free' });
  assert.deepEqual(disconnectOpenRouter(h), { provider: null });
  const s = settings(h);
  assert.equal(s.env.OPENROUTER_API_KEY, undefined); assert.equal(s.env.OTHER, 'keep');
  assert.deepEqual(s.modelProviders.openai, [{ id: 'mine', baseUrl: 'http://other/v1' }]);
  assert.equal(s.model.name, undefined); assert.equal(s.security.auth.selectedType, undefined); assert.deepEqual(s.ui, { x: 1 });
  assert.deepEqual(openRouterState(mkdtempSync(`${tmpdir()}/qor-`)), { provider: null }, 'no settings file at all');
});

test('Settings control: the key is checked with OpenRouter before the engines container saves it; the model list is free tool models, then paid Qwen ones', async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method ?? 'GET', auth: opts.headers?.authorization, body: opts.body });
    if (url === `${OPENROUTER_BASE_URL}/models`) return Response.json({ data: [
      { id: 'google/gemma-4-31b-it:free', name: 'Google: Gemma 4 31B (free)', supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } },
      { id: 'liquid/no-tools:free', name: 'No tools (free)', supported_parameters: [] },
      { id: 'qwen/qwen3.6-coder', name: 'Qwen: Qwen3.6 Coder', supported_parameters: ['tools'], pricing: { prompt: '0.0000003', completion: '0.0000012' } },
      { id: 'openai/gpt-6', name: 'paid, not qwen', supported_parameters: ['tools'], pricing: { prompt: '0.00001', completion: '0.00003' } }] });
    if (url === `${OPENROUTER_BASE_URL}/key`) return opts.headers.authorization === `Bearer ${KEY}` ? Response.json({ data: { label: 'x' } }) : new Response('{"error":{"message":"User not found."}}', { status: 401 });
    if (String(url).endsWith('/qwen/openrouter')) return Response.json({ provider: 'openrouter', model: JSON.parse(opts.body).model });
    return new Response('{}', { status: 404 });
  };
  const ec = createEngineControl({ engines: { url: 'http://engines:8792', token: 'T' }, home: '/nonexistent', fetchImpl, helperSocket: '/nonexistent.sock' });
  const models = await ec.openRouterModels();
  assert.deepEqual(models.map((m) => [m.id, m.free]), [['google/gemma-4-31b-it:free', true], ['qwen/qwen3.6-coder', false]]);
  assert.deepEqual([models[1].in, models[1].out], [0.3, 1.2], 'dollars per million tokens');
  await assert.rejects(() => ec.connectQwenOpenRouter({ apiKey: 'sk-or-v1-wrongwrongwrongwrongwrong', model: 'google/gemma-4-31b-it:free' }), /did not accept that key/);
  assert.ok(!calls.some((c) => c.url.endsWith('/qwen/openrouter')), 'a refused key never reaches the engines container');
  assert.deepEqual(await ec.connectQwenOpenRouter({ apiKey: KEY, model: 'google/gemma-4-31b-it:free' }), { ok: true, provider: 'openrouter', model: 'google/gemma-4-31b-it:free' });
  const put = calls.find((c) => c.url.endsWith('/qwen/openrouter'));
  assert.equal(put.method, 'PUT'); assert.equal(put.auth, 'Bearer T');
  assert.deepEqual(JSON.parse(put.body), { apiKey: KEY, model: 'google/gemma-4-31b-it:free', name: 'Google: Gemma 4 31B (free)' });
  const before = calls.length; await ec.connectQwenOpenRouter({ model: 'qwen/qwen3.6-coder' });
  assert.ok(!calls.slice(before).some((c) => c.url.endsWith('/key')), 'changing only the model sends no key anywhere');
  assert.deepEqual(JSON.parse(calls.at(-1).body), { model: 'qwen/qwen3.6-coder', name: 'Qwen: Qwen3.6 Coder', keepKey: true });
});
