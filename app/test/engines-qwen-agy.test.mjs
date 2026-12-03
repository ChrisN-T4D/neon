import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translate as qwen, toolName as qwenTool } from '../core/engines/runners/qwen.mjs';
import { AgyRunner, translate as agy, toolName as agyTool } from '../core/engines/runners/agy.mjs';
import * as events from 'node:events';
import * as stream from 'node:stream';
const require_events = () => events, require_stream = () => stream;

// The lines below are the shapes documented by each CLI (qwen: headless stream-json; agy: headless stream-json), so this test
// pins the mapping from their events to Neon's contract without needing a model, an account, or a container.
const record = () => {
  const seen = [];
  const emit = (type, data = {}) => { const ev = { type, data }; seen.push(ev); return ev; };
  return { seen, emit };
};
const types = (seen) => seen.map((e) => e.type);

/* ---------------------------------- qwen ---------------------------------- */

test('qwen: tool names are normalized to the mcp__server__tool shape', () => {
  assert.equal(qwenTool('shell__read_file'), 'mcp__shell__read_file');
  assert.equal(qwenTool('read_file'), 'read_file'); // a built-in tool keeps its name
});

test('qwen: session start, assistant text and a tool call become contract events', () => {
  const { seen, emit } = record();
  const state = { started: false };
  qwen({ type: 'system', subtype: 'session_start', session_id: 's-1', model: 'qwen3-coder-plus' }, emit, state);
  qwen({ type: 'assistant', session_id: 's-1', message: { role: 'assistant', model: 'qwen3-coder-plus',
    content: [{ type: 'text', text: 'The capital of France is Paris.' }], usage: { input_tokens: 100, output_tokens: 20 } } }, emit, state);
  qwen({ type: 'assistant', session_id: 's-1', message: { role: 'assistant',
    content: [{ type: 'tool_use', id: 't1', name: 'shell__list_cards', input: { project: 'x' } }] } }, emit, state);
  qwen({ type: 'result', subtype: 'success', is_error: false, result: 'The capital of France is Paris.', usage: { input_tokens: 120, output_tokens: 40 } }, emit, state);

  assert.deepEqual(types(seen), ['run.started', 'message', 'tool.call', 'run.finished']);
  assert.equal(seen[0].data.thread, 's-1');
  assert.equal(seen[0].data.model, 'qwen3-coder-plus');
  assert.equal(seen[1].data.text, 'The capital of France is Paris.');
  assert.equal(seen[2].data.tool, 'mcp__shell__list_cards');
  assert.equal(seen[2].data.phase, 'start');
  assert.equal(seen[3].data.reason, 'done');
  assert.ok(seen[3].data.tokens > 0, 'token usage is carried to the context budget');
});

test('qwen: a failed result is a run.error, not a finished run', () => {
  const { seen, emit } = record();
  const state = { started: false };
  qwen({ type: 'system', subtype: 'session_start', session_id: 's-2' }, emit, state);
  qwen({ type: 'result', subtype: 'error_max_turns', is_error: true, error: 'hit the turn cap' }, emit, state);
  assert.deepEqual(types(seen), ['run.started', 'run.error']);
  assert.match(seen[1].data.message, /turn cap/);
});

/* ---------------------------------- agy ----------------------------------- */

test('agy: gateway tools are normalized, its own command execution is the shell chip', () => {
  assert.equal(agyTool('shell_list_cards'), 'mcp__shell__list_cards');
  assert.equal(agyTool('run_command'), 'shell'); // agy's built-in, shown as the shell chip like codex's command_execution
  assert.equal(agyTool('write_to_file'), 'write_to_file');
});

test('agy: init, response text, a finished tool step and a successful result', () => {
  const { seen, emit } = record();
  const state = { started: false };
  agy({ event: 'init', conversation_id: 'c-1', init: { cwd: '/w', tools: ['run_command'], permission_mode: 'request-review', model: 'gemini-3.6-flash' } }, emit, state);
  agy({ event: 'step_update', step_update: { conversation_id: 'c-1', step_index: 3, state: 'DONE', step_type: 'agent_response',
    text_delta: 'A git rebase rewrites the commit history.', usage: { total_tokens: 1100 } } }, emit, state);
  agy({ event: 'step_update', step_update: { conversation_id: 'c-1', step_index: 4, state: 'DONE', step_type: 'tool', tool_name: 'run_command',
    tool_info: { name: 'run_command', parameters: { CommandLine: 'echo hi' }, output: 'hi' } } }, emit, state);
  agy({ event: 'result', result: { conversation_id: 'c-1', status: 'SUCCESS', response: 'done', num_turns: 1, usage: { total_tokens: 1200 } } }, emit, state);

  assert.deepEqual(types(seen), ['run.started', 'message', 'tool.call', 'tool.result', 'run.finished']);
  assert.equal(seen[0].data.thread, 'c-1');
  assert.equal(seen[0].data.model, 'gemini-3.6-flash');
  assert.equal(seen[1].data.text, 'A git rebase rewrites the commit history.');
  assert.equal(seen[2].data.tool, 'shell');
  assert.equal(seen[3].data.ok, true);
  assert.equal(seen[4].data.tokens, 1200);
});

test('agy: a tool step that failed closes its chip as not ok', () => {
  const { seen, emit } = record();
  const state = { started: false };
  agy({ event: 'init', conversation_id: 'c-2', init: { cwd: '/w', tools: [] } }, emit, state);
  agy({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'run_command',
    tool_info: { name: 'run_command', parameters: {}, error: { type: 'exit', message: 'exit 1' } } } }, emit, state);
  const result = seen.find((e) => e.type === 'tool.result');
  assert.equal(result.data.ok, false);
});

test('agy: a failed status is a run.error', () => {
  const { seen, emit } = record();
  const state = { started: false };
  agy({ event: 'result', result: { status: 'ERROR', response: '', error: 'invalid model selection' } }, emit, state);
  assert.deepEqual(types(seen), ['run.error']);
  assert.match(seen[0].data.message, /invalid model/);
});

test('agy: the user_input step (the prompt itself) is never shown as the answer', () => {
  const { seen, emit } = record();
  agy({ event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input', text_delta: 'what is a rebase?' } }, emit, { started: true });
  const state = { started: true, answers: {} };
  agy({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'It rewrites history.' } }, emit, state);
  agy({ event: 'result', result: { status: 'SUCCESS' } }, emit, state);
  assert.deepEqual(seen.filter((e) => e.type === 'message').map((e) => e.data.text), ['It rewrites history.']);
});

test('agy: many text_delta fragments of one answer arrive as one message', () => {
  const { seen, emit } = record();
  const state = { started: true, answers: {} };
  agy({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'A git ' } }, emit, state);
  agy({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'rebase rewrites ' } }, emit, state);
  agy({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'the history.' } }, emit, state);
  assert.deepEqual(seen.map((e) => e.type), ['message']);
  assert.equal(seen[0].data.text, 'A git rebase rewrites the history.');
});

test('qwen and agy sign-in checks: a subscription, an OAuth file or a chosen provider for qwen; agy\'s own "Please sign in" for agy', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { qwenSignedIn, agyLooksSignedIn } = await import('../core/engines/agent.mjs');
  const home = mkdtempSync(`${tmpdir()}/qh-`); mkdirSync(`${home}/.qwen`);
  writeFileSync(`${home}/.qwen/settings.json`, JSON.stringify({ ui: { autoModeAcknowledged: true }, $version: 4 }));
  assert.equal(qwenSignedIn(home), false, 'a first start writes settings, but names no provider');
  writeFileSync(`${home}/.qwen/settings.json`, JSON.stringify({ security: { auth: { selectedType: 'openai' } } }));
  assert.equal(qwenSignedIn(home), true, 'an API-key provider');
  const h2 = mkdtempSync(`${tmpdir()}/qh-`); mkdirSync(`${h2}/.qwen`); writeFileSync(`${h2}/.qwen/subscription_credentials.json`, '{}');
  assert.equal(qwenSignedIn(h2), true, 'a Qwen subscription');
  assert.equal(agyLooksSignedIn('Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.'), false);
  assert.equal(agyLooksSignedIn('Fetching available models...\ngemini-3.6-pro\ngemini-3.6-flash'), true);
});

test('qwen runs on its own sign-in, with the gateway added as its system settings layer (trusted) and its sessions per conversation', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { buildChatRunners } = await import('../core/engines/runners.mjs');
  const home = mkdtempSync(`${tmpdir()}/qr-`), data = `${home}/data`;
  let spec = null;
  const engines = { status: { qwen: { installed: true, loggedIn: true } }, spawn: (bin, args, opts) => { spec = { bin, args, opts }; const { EventEmitter } = require_events(); const c = new EventEmitter(); const { PassThrough } = require_stream(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough(); c.kill = () => {}; setImmediate(() => { c.stdout.end(); c.emit('close', 0, null); }); return c; } };
  const r = buildChatRunners({ home, dataDir: data, cwd: `${data}/cwd`, cfgDir: home, shellMcp: { url: 'http://neon:8791/mcp/shell', tokens: { claude: 'a', codex: 'b', opencode: 'c', qwen: 'QWEN-TOKEN', agy: 'e' } }, toolNames: [], engines });
  const run = r.factories.qwen().start({ prompt: 'hi', cwd: `${data}/cwd` }); for await (const _ of run.events) { /* drain */ }
  assert.equal(spec.bin, 'qwen');
  assert.equal(spec.opts.env.QWEN_HOME, undefined, 'the real ~/.qwen (sign-in, provider) is used');
  assert.equal(spec.opts.env.QWEN_CODE_SYSTEM_SETTINGS_PATH, `${data}/qwen-home/system-settings.json`);
  assert.equal(spec.opts.env.QWEN_RUNTIME_DIR, `${data}/qwen-home/runtime`);
  const sys = JSON.parse(Buffer.from(spec.opts.files.find((f) => f.path === spec.opts.env.QWEN_CODE_SYSTEM_SETTINGS_PATH).b64, 'base64').toString());
  assert.deepEqual(sys.mcpServers.shell, { httpUrl: 'http://neon:8791/mcp/shell', headers: { Authorization: 'Bearer QWEN-TOKEN' }, trust: true, timeout: 900000 });
});

test('agy: cancel suppresses post-cancel run.error lines and does not push undefined when no answers are buffered', async () => {
  const { EventEmitter } = require_events();
  const { PassThrough } = require_stream();
  let child;
  const runner = new AgyRunner();
  const run = runner.start({
    prompt: 'hi',
    spawnImpl: () => {
      child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {
        // Simulate agy printing an ERROR result after SIGTERM, then exiting.
        child.stdout.write(`${JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'context canceled' } })}\n`);
        child.stdout.end();
        child.emit('close', 1, null);
      };
      return child;
    },
  });
  child.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'c-cancel', init: { model: 'gemini-3.6-flash' } })}\n`);
  run.cancel();
  const seen = [];
  for await (const ev of run.events) seen.push(ev);
  assert.ok(seen.every((ev) => ev && typeof ev.type === 'string'), 'every queued event is a real event object');
  assert.deepEqual(types(seen), ['run.started', 'run.finished']);
  assert.equal(seen[1].data.reason, 'cancelled');
});

test('agy: cancel flushes all buffered partial answers without dropping entries or emitting run.error', async () => {
  const { EventEmitter } = require_events();
  const { PassThrough } = require_stream();
  let child;
  const runner = new AgyRunner();
  const run = runner.start({
    prompt: 'hi',
    spawnImpl: () => {
      child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {
        child.stdout.write(`${JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'interrupted' } })}\n`);
        child.stdout.end();
        child.emit('close', 1, null);
      };
      return child;
    },
  });
  child.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'c-flush', init: {} })}\n`);
  child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'First part' } })}\n`);
  child.stdout.write(`${JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Second part' } })}\n`);
  run.cancel();
  const seen = [];
  for await (const ev of run.events) seen.push(ev);
  assert.deepEqual(types(seen), ['run.started', 'message', 'message', 'run.finished']);
  assert.deepEqual(seen.filter((e) => e.type === 'message').map((e) => e.data.text), ['First part', 'Second part']);
  assert.equal(seen.at(-1).data.reason, 'cancelled');
});
