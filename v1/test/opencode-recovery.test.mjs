import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOpenCodeRunner } from '../src/engines/opencode.mjs';

const bin = fileURLToPath(new URL('./fixtures/fake-opencode.mjs', import.meta.url));
async function run(mode, options = {}) {
  const handle = createOpenCodeRunner({ id: 'opencode', bin }).start({
    prompt: 'Answer this diagnostic.', cwd: '/tmp', interactive: true, env: { FAKE_OC_MODE: mode }, ...options,
  });
  const events = [];
  const timeout = setTimeout(() => handle.cancel(), 8000);
  try { for await (const event of handle.events) events.push(event); }
  finally { clearTimeout(timeout); }
  return {
    events,
    text: events.filter((event) => event.type === 'text_delta').map((event) => event.text).join(''),
    errors: events.filter((event) => event.type === 'error').map((event) => event.message),
  };
}

for (const mode of ['normal', 'missing-text', 'partial-text', 'disconnect', 'disconnect-complete', 'offline-complete', 'wire-format', 'resume']) {
  test(`OpenCode preserves exactly one answer: ${mode}`, async () => {
    const result = await run(mode, mode === 'resume' ? { resume: 'ses_fake' } : {});
    assert.deepEqual(result.errors, []);
    assert.equal(result.text, 'answer');
    assert.equal(result.events.filter((event) => event.type === 'done').length, 1);
    assert.equal(result.events.at(-1).text, 'answer');
  });
}

test('successful retries show diagnostic progress without failing the turn', async () => {
  const result = await run('retry');
  assert.deepEqual(result.errors, []);
  assert.equal(result.text, 'answer');
  assert.match(result.events.filter((event) => event.type === 'thinking_delta').map((event) => event.text).join(''), /retrying: upstream disconnected/);
});

test('a mid-block disconnect recovers the missing middle without appending a broken continuation', async () => {
  const result = await run('disconnect-partial');
  assert.deepEqual(result.errors, []);
  assert.equal(result.text, 'complete answer');
});

test('terminal failures retain the preceding upstream error', async () => {
  const result = await run('failed');
  assert.deepEqual(result.errors, ['upstream disconnected']);
});

test('question forms wait for a structured answer and resume the same turn', async () => {
  const handle = createOpenCodeRunner({ id: 'opencode', bin }).start({ prompt: 'question', cwd: '/tmp', interactive: true, env: { FAKE_OC_MODE: 'form' } });
  const events = [];
  const timeout = setTimeout(() => handle.cancel(), 8000);
  try {
    for await (const event of handle.events) {
      events.push(event);
      if (event.type === 'user_input') {
        assert.equal(event.kind, 'question');
        assert.equal(event.fields.length, 2); // hidden defaults never leave the engine
        assert.equal(event.fields[0].options[0].value, 'here');
        await assert.rejects(handle.answer(event.id, { answer: {} }), /HTTP 400/);
        assert.equal(await handle.answer(event.id, { answer: { destination: 'there' } }), true);
        assert.equal(await handle.answer(event.id, { answer: { destination: 'here' } }), false);
      }
    }
    assert.equal(events.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'destination: there');
    assert.equal(events.filter((e) => e.type === 'user_input_resolved').length, 1);
    assert.equal(events.some((e) => e.type === 'error'), false);
  } finally { clearTimeout(timeout); handle.cancel(); }
});

for (const choice of ['Approve', 'Deny']) test(`permission requests wait for ${choice}`, async () => {
  const handle = createOpenCodeRunner({ id: 'opencode', bin, autoApprove: false }).start({ prompt: 'permission', cwd: '/tmp', interactive: true, env: { FAKE_OC_MODE: 'permission' } });
  const events = [];
  const timeout = setTimeout(() => handle.cancel(), 8000);
  try {
    for await (const event of handle.events) {
      events.push(event);
      if (event.type === 'user_input') {
        assert.equal(event.kind, 'approval');
        assert.deepEqual(event.details, ['echo hello']);
        assert.equal(await handle.answer(event.id, { choice }), true);
      }
    }
    assert.equal(events.find((e) => e.type === 'user_input_resolved').outcome, choice === 'Approve' ? 'approved' : 'denied');
    assert.equal(events.some((e) => e.type === 'error'), false);
  } finally { clearTimeout(timeout); handle.cancel(); }
});

test('explicit cancellation stays stopped instead of recovering an old answer', async () => {
  const handle = createOpenCodeRunner({ id: 'opencode', bin }).start({ prompt: 'HOLD', cwd: '/tmp' });
  const events = [];
  for await (const event of handle.events) {
    events.push(event);
    if (event.type === 'thinking_delta') handle.cancel();
  }
  assert.deepEqual(events.filter((event) => event.type === 'error').map((event) => event.message), ['Stopped.']);
  assert.equal(events.at(-1).type, 'done');
});

async function configFor(options = {}, spec = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-websearch-'));
  const dump = path.join(dir, 'config.json');
  try {
    const handle = createOpenCodeRunner({ id: 'opencode', bin, lease: false, ...spec }).start({
      prompt: 'Answer this diagnostic.', cwd: '/tmp', interactive: true, env: { FAKE_OC_DUMP_CONFIG: dump }, ...options,
    });
    for await (const event of handle.events) void event;
    return JSON.parse(fs.readFileSync(dump, 'utf8'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const denied = (config) => config.policies.filter((p) => p.effect === 'deny').map((p) => p.resource);

test('an ordinary turn pins a web search provider so OpenCode never asks which one to use', async () => {
  const config = await configFor({ webSearch: true });
  assert.deepEqual(config.websearch, { provider: 'exa' });
  assert.ok(!denied(config).includes('question'));
  assert.ok(!denied(config).includes('websearch'));
});

test('the web search provider can be changed in the engine config', async () => {
  const config = await configFor({ webSearch: true }, { webSearchProvider: 'tavily' });
  assert.deepEqual(config.websearch, { provider: 'tavily' });
});

test('a private turn has web search switched off and denied, and so does a caller that says nothing', async () => {
  for (const options of [{ webSearch: false }, {}]) {
    const config = await configFor(options);
    assert.equal(config.websearch, false);
    assert.ok(denied(config).includes('websearch'));
  }
});

test('automatic approval still records the permission request and its outcome', async () => {
  const result = await run('permission');
  assert.equal(result.events.filter((e) => e.type === 'user_input').length, 1);
  assert.equal(result.events.filter((e) => e.type === 'user_input_resolved').length, 1);
  assert.equal(result.text, 'permission: once');
  assert.deepEqual(result.errors, []);
});

test('cancelling a native form answers that form without fabricating a text reply', async () => {
  const handle = createOpenCodeRunner({ id:'opencode', bin }).start({ prompt:'ask', cwd:'/tmp', interactive:true, env:{ FAKE_OC_MODE:'form' } });
  const timeout = setTimeout(() => handle.cancel(), 8000);
  const events = [];
  try {
    for await (const ev of handle.events) {
      events.push(ev);
      if (ev.type === 'user_input') assert.equal(await handle.answer(ev.id, { cancel:true }), true);
    }
    assert.equal(events.find((e) => e.type === 'user_input_resolved').outcome, 'cancelled');
    assert.equal(events.some((e) => e.type === 'error'), false);
  } finally { clearTimeout(timeout); handle.cancel(); }
});
