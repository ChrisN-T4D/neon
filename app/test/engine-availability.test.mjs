import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineAvailability, localAvailability } from '../core/engines/availability.mjs';
import { createEngineControl } from '../core/engines/control.mjs';

test('never set up engines offer setup; ones seen before say why they are unavailable', () => {
  assert.deepEqual(engineAvailability('codex', { installed: false }), { state: 'setup', action: 'install' });
  assert.deepEqual(engineAvailability('codex', { installed: true, loggedIn: false }), { state: 'setup', action: 'signin' });
  assert.deepEqual(engineAvailability('codex', { installed: true, loggedIn: true }), { state: 'available' });
  assert.deepEqual(engineAvailability('opencode', { installed: true, signedIn: true }), { state: 'available' });
  assert.deepEqual(engineAvailability('codex', { installed: true, loggedIn: false }, { seen: true }), { state: 'unavailable', reason: 'signed out', action: 'signin' });
  assert.deepEqual(engineAvailability('codex', { installed: false }, { seen: true }), { state: 'unavailable', reason: 'no longer installed', action: 'install' });
});

test('engines container missing or down: setup if never seen, otherwise unavailable with restart', () => {
  assert.equal(engineAvailability('codex', {}, { agentMissing: true }).state, 'setup');
  assert.deepEqual(engineAvailability('codex', {}, { agentDown: true, seen: true }), { state: 'unavailable', reason: 'the engines container is not answering', action: 'restart' });
  assert.equal(engineAvailability('claude', { installed: true, loggedIn: true }, { agentDown: true }).state, 'available', 'Claude runs in the Neon container itself');
  assert.equal(engineAvailability('claude', { installed: false }).action, 'none', 'a missing Claude is an image rebuild, not a panel button');
});

test('local model: setup until configured, then live probe decides', () => {
  assert.deepEqual(localAvailability(null), { state: 'setup' });
  assert.deepEqual(localAvailability({ baseUrl: 'http://x/v1', model: 'deep' }, { ok: true }), { state: 'available' });
  assert.deepEqual(localAvailability({ baseUrl: 'http://x/v1', model: 'deep' }, { ok: false, error: 'no answer from x' }), { state: 'unavailable', reason: 'no answer from x' });
});

function fakeFetch({ agent = null, models = null } = {}) {
  return async (url) => {
    if (url.startsWith('http://engines')) { if (!agent) throw new Error('down'); return new Response(JSON.stringify(agent), { status: 200 }); }
    if (url.startsWith('http://llm')) { if (!models) throw new Error('down'); return new Response(JSON.stringify(models.body ?? {}), { status: models.status ?? 200 }); }
    throw new Error(`unexpected ${url}`);
  };
}

test('status: green when connected, remembers it, and later reports why it is not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-avail-'));
  try {
    const seenFile = join(dir, 'engines-seen.json'), helperSocket = join(dir, 'none.sock');
    const engines = { url: 'http://engines:8790', token: 't' };
    const localModel = { baseUrl: 'http://llm:8080/v1', model: 'deep' };
    const up = createEngineControl({ engines, home: dir, helperSocket, seenFile, localModel, fetchImpl: fakeFetch({ agent: { codex: { installed: true, loggedIn: true }, opencode: { installed: false, signedIn: false } }, models: { body: { data: [{ id: 'deep' }] } } }) });
    let s = (await up.status()).engines;
    assert.equal(s.codex.availability.state, 'available');
    assert.equal(s.opencode.availability.state, 'setup');
    assert.equal(s.claude.availability.state, 'setup');
    assert.equal(s.localModel.availability.state, 'available');
    assert.deepEqual(JSON.parse(readFileSync(seenFile, 'utf8')).seen, ['codex']);

    const down = createEngineControl({ engines, home: dir, helperSocket, seenFile, localModel, fetchImpl: fakeFetch({ models: { body: { data: [{ id: 'other' }] } } }) });
    s = (await down.status()).engines;
    assert.deepEqual(s.codex.availability, { state: 'unavailable', reason: 'the engines container is not answering', action: 'restart' });
    assert.equal(s.opencode.availability.state, 'setup', 'never set up stays setup even when the container is down');
    assert.deepEqual(s.localModel.availability, { state: 'unavailable', reason: 'llm:8080 is up but has no model named deep' });

    const gone = createEngineControl({ engines, home: dir, helperSocket, seenFile, localModel, fetchImpl: fakeFetch({ agent: {} }) });
    s = (await gone.status()).engines;
    assert.deepEqual(s.localModel.availability, { state: 'unavailable', reason: 'no answer from llm:8080' });
    assert.equal(s.codex.availability.state, 'unavailable', 'container answers but Codex is gone');

    const none = createEngineControl({ home: dir, helperSocket, fetchImpl: fakeFetch() });
    s = (await none.status()).engines;
    assert.deepEqual(s.localModel.availability, { state: 'setup' });
    assert.equal(s.codex.availability.reason, 'the engines container is not part of this install');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
