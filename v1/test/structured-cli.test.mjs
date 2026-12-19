import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliInvocation, createCliTranslator, createStructuredCliRunner } from '../src/engines/structured-cli.mjs';
import { interactionEvents } from '../src/engines/interaction.mjs';
import { createGenericCliRunner } from '../src/engines/generic-cli.mjs';

const bin = fileURLToPath(new URL('./fixtures/fake-structured-cli.mjs', import.meta.url));
test('Codex commands and file changes retain code details, including details provided at completion', async () => {
  const translator = createCliTranslator('codex');
  const normalize = async function* () {
    for (const msg of [
      { type: 'item.started', item: { type: 'command_execution', id: 'cmd', command: 'node example.mjs' } },
      { type: 'item.completed', item: { type: 'command_execution', id: 'cmd', command: 'node example.mjs', aggregated_output: 'ready', exit_code: 0 } },
      { type: 'item.started', item: { type: 'file_change', id: 'edit' } },
      { type: 'item.completed', item: { type: 'file_change', id: 'edit', changes: [{ path: 'example.mjs', kind: 'update', diff: '-const ready = false;\n+const ready = true;' }] } },
    ]) yield* translator.translate(msg);
  };
  const events = await Array.fromAsync(interactionEvents(normalize(), 'run'));
  assert.equal(events.filter((e) => e.type === 'tool_use').length, 2);
  assert.equal(events.find((e) => e.type === 'tool_use' && e.id === 'cmd').input, 'node example.mjs');
  assert.equal(events.find((e) => e.type === 'tool_result' && e.id === 'cmd').output, 'ready');
  assert.match(events.find((e) => e.type === 'tool_result' && e.id === 'edit').input[0].diff, /\+const ready = true;/);
});
for (const driver of ['codex', 'gemini', 'qwen']) {
  test(`${driver}: native CLI events produce the common contract without protocol text`, async () => {
    const runner = createStructuredCliRunner({ id: driver, bin }, driver);
    const handle = runner.start({ prompt: 'test task', env: { NEON_TEST_DRIVER: driver } });
    const events = await Array.fromAsync(interactionEvents(handle.events, 'turn'));
    assert.equal(events.filter((e) => e.type === 'tool_use').length, 1);
    assert.equal(events.find((e) => e.type === 'tool_result').isError, true);
    assert.equal(events.find((e) => e.type === 'session').threadId, 'native-thread');
    assert.equal(events.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'Ready.\n\n## Options\n- One\n- Two');
    assert.equal(events.at(-1).threadId, 'native-thread');
    assert.ok(!events.some((e) => e.type === 'error'));
    assert.equal(handle.steer('later'), false);
  });
}

test('invocations preserve policies and resume with no presentation prompt or output schema', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-cli-test-'));
  try {
    for (const driver of ['codex', 'gemini', 'qwen']) {
      const result = cliInvocation(driver, {}, { prompt: 'Task', systemPrompt: 'Policy', resume: 'session', nativeTools: false, webSearch: false, mcpConfig: { neon: { transport: 'http', url: 'http://127.0.0.1/mcp' } } }, tmp);
      assert.equal(result.input || result.args.at(-1), 'Policy\n\n---\n\nTask');
      assert.ok(result.args.includes('session'));
      assert.doesNotMatch(JSON.stringify(result), /DETAIL|output-schema|What I need|Summary|json_schema/);
      if (driver === 'codex') assert.ok(result.args.includes('features.shell_tool=false'));
      else if (driver === 'qwen') assert.ok(result.args.includes('--exclude-tools'));
      else assert.ok(JSON.parse(fs.readFileSync(result.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH)).tools.exclude.includes('run_shell_command'));
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('unsupported CLI output fails clearly rather than rendering transport envelopes', async () => {
  const runner = createStructuredCliRunner({ id: 'codex', bin }, 'codex');
  const events = await Array.fromAsync(runner.start({ prompt: 'test', env: { NEON_TEST_PLAIN: '1' } }).events);
  assert.match(events.find((e) => e.type === 'error').message, /CLI version|generic text driver/);
  assert.equal(events.filter((e) => e.type === 'text_delta').length, 0);
});

test('spawn errors and cancellation end the stream', async () => {
  const missing = createStructuredCliRunner({ id: 'codex', bin: '/nonexistent/neon-test-cli' }, 'codex');
  const errors = await Array.fromAsync(missing.start({ prompt: 'test' }).events);
  assert.match(errors.find((e) => e.type === 'error').message, /ENOENT/);
  const waiting = createStructuredCliRunner({ id: 'codex', bin }, 'codex').start({ prompt: 'test', env: { NEON_TEST_WAIT: '1' } });
  const reading = Array.fromAsync(waiting.events);
  setTimeout(() => waiting.cancel(), 50);
  const events = await reading;
  assert.equal(events.at(-1).status, 'cancelled');
  assert.equal(events.find((e) => e.type === 'error').message, 'Stopped.');
});

test('Qwen duplicate message envelopes do not duplicate text', () => {
  const translator = createCliTranslator('qwen');
  const msg = { type: 'assistant', uuid: 'same', message: { content: [{ type: 'text', text: 'One' }] } };
  assert.equal(translator.translate(msg).length, 1);
  assert.equal(translator.translate(msg).length, 0);
  assert.equal(translator.state.text, 'One');
});

test('text-only fallback keeps stdout intact and handles a missing executable', async () => {
  const runner = createGenericCliRunner({ id: 'custom', bin });
  const events = await Array.fromAsync(runner.start({ prompt: 'test', env: { NEON_TEST_PLAIN: '1' } }).events);
  assert.equal(events.at(-1).text, 'An old CLI without a JSON protocol.\n');
  assert.ok(!events.some((e) => e.type === 'tool_use' || e.type === 'thinking_delta'));
  const missing = createGenericCliRunner({ id: 'missing', bin: '/nonexistent/neon-test-cli' });
  const failed = await Array.fromAsync(missing.start({ prompt: 'test' }).events);
  assert.match(failed.find((e) => e.type === 'error').message, /ENOENT/);
});
