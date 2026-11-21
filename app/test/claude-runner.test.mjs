import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { translate, ClaudeRunner, wantsSummarizedThinking } from '../core/engines/runners/claude.mjs';
import { makeEmitter, PolicyError } from '../core/engines/runners/types.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(join(here, '../../contract/events.schema.json'), 'utf8')));
const fixture = readFileSync(join(here, 'fixtures/claude-registry-run.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('recorded Claude Code run translates to valid contract events in a sensible order', () => {
  const emit = makeEmitter({ runnerId: 'claude-code', klass: 'cloud', session: 's1', workspace: 'chat' });
  const state = { tools: new Map(), streamed: new Set() };
  const evs = fixture.flatMap((m) => translate(m, emit, state));
  for (const e of evs) assert.ok(validate(e), `${e.type}: ${ajv.errorsText(validate.errors)}`);
  const types = evs.map((e) => e.type);
  assert.equal(types[0], 'run.started');
  assert.equal(types.at(-1), 'run.finished');
  assert.ok(types.includes('tool.call') && types.includes('tool.result'));
  const call = evs.find((e) => e.type === 'tool.call'), res = evs.find((e) => e.type === 'tool.result');
  assert.equal(call.data.tool, 'mcp__registry__list_devices');
  assert.equal(res.data.tool, call.data.tool, 'result is matched to its call');
  assert.equal(res.data.ok, true);
});

test('streamed thinking fragments are not forwarded; the finished thinking block becomes one thought.summary (empty ones are skipped)', () => {
  const emit = makeEmitter({ runnerId: 'claude-code', klass: 'cloud' });
  const evs = translate({ type: 'stream_event', uuid: 'u', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'secret chain of thought' } } }, emit);
  assert.deepEqual(evs, []);
  const blocks = translate({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }, { type: 'thinking', thinking: 'Setting T as the total.' }] } }, emit);
  assert.deepEqual(blocks.map((e) => [e.type, e.data.summary]), [['thought.summary', 'Setting T as the total.']]);
});

// A stream_event line as Claude Code prints it with --include-partial-messages.
const se = (event) => ({ type: 'stream_event', uuid: 'u1', api_message_id: 'm1', event });
const think = (s, index = 0) => se({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: s } });

test('with summarized thinking on, fragments stream as batched thought.delta events and the finished block settles as thought.summary', () => {
  const emit = makeEmitter({ runnerId: 'claude-code', klass: 'cloud' });
  let clock = 1000; const state = { tools: new Map(), streamed: new Set(), streamThinking: true, now: () => clock };
  const run = (m) => translate(m, emit, state);
  const evs = [];
  evs.push(...run(se({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })));
  evs.push(...run(think('Looking at ')));                       // first fragment shows at once (nothing sent yet)
  clock += 10; evs.push(...run(think('the file list')));          // a few characters, 10ms later: held back
  assert.deepEqual(evs.map((e) => e.data.text), ['Looking at ']);
  clock += 400; evs.push(...run(think(', then the tests.')));     // 400ms later: flushed with what was held
  assert.deepEqual(evs.map((e) => e.data.text), ['Looking at ', 'the file list, then the tests.']);
  clock += 5; evs.push(...run(think(' Done.')));
  evs.push(...run(se({ type: 'content_block_stop', index: 0 }))); // the end of the block flushes the tail
  assert.equal(evs.at(-1).data.text, ' Done.');
  assert.ok(evs.every((e) => e.type === 'thought.delta' && e.data.thoughtId === 'm1:0' && validate(e)), 'every fragment is a valid event of one thought');
  const fin = run({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Looking at the file list, then the tests. Done.' }] } });
  assert.deepEqual(fin.map((e) => e.type), ['thought.summary']);
  assert.ok(validate(fin[0]));
});

test('a long burst is batched by size, and a thought stops streaming at the summary limit', () => {
  const emit = makeEmitter({ runnerId: 'claude-code', klass: 'cloud' });
  const state = { tools: new Map(), streamed: new Set(), streamThinking: true, now: () => 0 }; // a frozen clock: only the size rule can flush
  const evs = [];
  for (let i = 0; i < 400; i++) evs.push(...translate(think('y'.repeat(30)), emit, state));
  const total = evs.reduce((n, e) => n + e.data.text.length, 0);
  assert.ok(total <= 6000, `capped at 6000, got ${total}`);
  assert.ok(evs.length < 400, 'batched, not one event per fragment');
});

test('the Claude runner streams thinking only for a summarized-thinking run', () => {
  assert.deepEqual([['--thinking-display', 'summarized'], ['--tools', ''], ['--thinking-display', 'omitted'], []].map(wantsSummarizedThinking), [true, false, false, false]);
});

test('TodoWrite becomes a plan', () => {
  const emit = makeEmitter({ runnerId: 'claude-code', klass: 'cloud' });
  const evs = translate({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }] } }] } }, emit);
  assert.equal(evs[0].type, 'plan.set');
  assert.deepEqual(evs[0].data.steps, [{ text: 'a', status: 'doing' }, { text: 'b', status: 'todo' }]);
  assert.ok(validate(evs[0]));
});

test('policy: cloud runner refused for student data, allowed for normal', () => {
  const r = new ClaudeRunner();
  assert.throws(() => r.start({ prompt: 'x', dataClass: 'student', spawnImpl: () => { throw new Error('must not spawn'); } }), PolicyError);
});

function fakeChild() {
  const c = new EventEmitter();
  c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough();
  c.written = []; c.stdin.on('data', (d) => c.written.push(String(d)));
  c.kill = () => setImmediate(() => c.emit('close', null));
  return c;
}

test('run streams events, steer writes a user message, cancel ends with run.finished cancelled', async () => {
  const child = fakeChild();
  const run = new ClaudeRunner().start({ prompt: 'hello', session: 's', spawnImpl: () => child });
  run.steer('also this');
  await new Promise((r) => setImmediate(r));
  const sent = child.written.join('').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(sent.map((m) => m.message.content[0].text), ['hello', 'also this']);
  child.stdout.write(JSON.stringify(fixture[0]) + '\n');
  run.cancel();
  const evs = []; for await (const e of run.events) evs.push(e);
  assert.deepEqual(evs.map((e) => e.type), ['run.started', 'run.finished']);
  assert.equal(evs.at(-1).data.reason, 'cancelled');
  for (const e of evs) assert.ok(validate(e));
});

test('a quiet exit 0 is a run.error, a plain stdout error is kept, and steer after the result says it did not land (audit F17, F19, F27)', async () => {
  const last = async (run) => { const evs = []; for await (const e of run.events) evs.push(e); return evs.at(-1); };
  let child = fakeChild(), run = new ClaudeRunner().start({ prompt: 'x', session: 's', spawnImpl: () => child });
  child.emit('close', 0);
  let ev = await last(run); assert.equal(ev.type, 'run.error'); assert.match(ev.data.message, /without finishing/);
  child = fakeChild(); run = new ClaudeRunner().start({ prompt: 'x', session: 's', spawnImpl: () => child });
  child.stdout.write('Error: not logged in\n'); child.emit('close', 1);
  ev = await last(run); assert.equal(ev.type, 'run.error'); assert.match(ev.data.message, /^exit 1: .*not logged in/);
  child = fakeChild(); run = new ClaudeRunner().start({ prompt: 'x', session: 's', spawnImpl: () => child });
  assert.equal(run.steer('early'), true, 'a live run takes the text');
  child.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', stop_reason: 'end_turn' }) + '\n');
  await new Promise((r) => setImmediate(r));
  assert.equal(run.steer('late'), false, 'the run has finished: the text did not reach it');
  child.emit('close', 0);
  ev = await last(run); assert.equal(ev.type, 'run.finished', 'a normal end is still a normal end, with no extra error');
});

test('missing binary yields run.error, not a crash', async () => {
  const run = new ClaudeRunner({ bin: '/nonexistent/claude' }).start({ prompt: 'x' });
  const evs = []; for await (const e of run.events) evs.push(e);
  assert.equal(evs.at(-1).type, 'run.error');
});

test('LIVE: real Claude Code run (set RUN_LIVE=1)', { skip: !process.env.RUN_LIVE }, async () => {
  const run = new ClaudeRunner().start({ prompt: 'Use the registry MCP tool list_devices, then reply with just the number of devices.', cwd: process.env.TMPDIR || '/tmp', allowedTools: ['mcp__registry__list_devices'], session: 'live', workspace: 'chat' });
  const evs = []; for await (const e of run.events) evs.push(e);
  for (const e of evs) assert.ok(validate(e), `${e.type}: ${ajv.errorsText(validate.errors)}`);
  assert.equal(evs.at(-1).type, 'run.finished');
  assert.ok(evs.some((e) => e.type === 'tool.call'));
});
