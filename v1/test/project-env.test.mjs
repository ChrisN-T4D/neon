import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TokenStore } from '../src/tokens/store.mjs';
import { ProjectRegistry, cleanEnvMap } from '../src/projects/registry.mjs';
import { buildSystemPrompt } from '../src/sessions/budget.mjs';
import { createClaudeRunner } from '../src/engines/claude.mjs';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-env-'));
}

test('TokenStore.envFor maps env names to saved token values and skips the rest', () => {
  const dir = tmp();
  const store = new TokenStore({ dataDir: dir });
  store.set('deploy-token', 'abc123');
  const env = store.envFor({
    DEPLOY_TOKEN: 'deploy-token',
    MISSING: 'not-saved',
    'bad name': 'deploy-token',
    lower: 'deploy-token',
  });
  assert.deepEqual(env, { DEPLOY_TOKEN: 'abc123' });
  assert.deepEqual(store.envFor(null), {});
  assert.deepEqual(store.envFor(['x']), {});
  // list() still never exposes values
  assert.ok(!JSON.stringify(store.list()).includes('abc123'));
});

test('cleanEnvMap keeps only valid ENV_NAME -> token name pairs', () => {
  assert.deepEqual(cleanEnvMap({ A_B: ' Tok-1 ', c: 'x', D: '', E: 5 }), { A_B: 'tok-1' });
  assert.deepEqual(cleanEnvMap(undefined), {});
});

test('ProjectRegistry stores and updates a project env map', () => {
  const dir = tmp();
  const reg = new ProjectRegistry({ configDir: dir });
  reg.add({ id: 'demo', path: dir, env: { RAILWAY_TOKEN: 'railway-demo', bad: 'x' } });
  assert.deepEqual(reg.get('demo').env, { RAILWAY_TOKEN: 'railway-demo' });
  reg.update('demo', { env: { API_KEY: 'demo-key' } });
  const again = new ProjectRegistry({ configDir: dir });
  assert.deepEqual(again.get('demo').env, { API_KEY: 'demo-key' });
});

test('system prompt names the available credentials but never a value', () => {
  const project = { id: 'demo', name: 'Demo', path: '/tmp/demo' };
  const withEnv = buildSystemPrompt({ page: 'projects', project, credentialEnv: ['RAILWAY_TOKEN'] });
  assert.match(withEnv, /RAILWAY_TOKEN is already set in your shell environment/);
  const without = buildSystemPrompt({ page: 'projects', project, credentialEnv: [] });
  assert.doesNotMatch(without, /already set in your shell environment/);
});

test('claude runner merges the run env into the child process environment', async () => {
  const dir = tmp();
  const bin = path.join(dir, 'fake-claude.sh');
  // prints one stream-json result line that reports the value of the env var it was given
  fs.writeFileSync(bin, '#!/bin/sh\nread _line\nprintf \'{"type":"result","subtype":"success","result":"%s","session_id":"s1"}\\n\' "$NEON_TEST_TOKEN"\n', { mode: 0o755 });
  const runner = createClaudeRunner({ id: 'claude', label: 'Claude', bin });
  const handle = runner.start({ prompt: 'hi', cwd: dir, env: { NEON_TEST_TOKEN: 'sekrit-value' } });
  let text = '';
  for await (const ev of handle.events) {
    if (ev.type === 'final' || ev.type === 'done' || ev.text) text += ev.text || ev.finalText || '';
  }
  assert.match(text, /sekrit-value/);
});
