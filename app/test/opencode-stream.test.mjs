// OpenCode 2 live output: the bridge's event translator (bridge/opencode-events.mjs) and the runner's mapping to contract events
// (runners/opencode-v2.mjs). The event sequence below is a trimmed recording of a real OpenCode 2.4.2 turn on the local model
// (2026-11-27): two `execute` code-tool steps (a hidden tool search, then shell.device_status), then the reply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createTranslator, createSseParser, nestedToolName, THOUGHT_MAX } from '../core/engines/bridge/opencode-events.mjs';
import { bridgeEvent } from '../core/engines/runners/opencode-v2.mjs';
import { makeEmitter } from '../core/engines/runners/types.mjs';

const S = 'ses_1', M1 = 'msg_a', M2 = 'msg_b', M3 = 'msg_c';
const ev = (type, data) => ({ id: `evt_${type}`, created: 1, type, data: { sessionID: S, ...data } });
const recorded = [
  ev('session.execution.started', {}),
  ev('session.inbox.delivered', { inboxID: 'i1' }),
  ev('session.step.started', { assistantMessageID: M1 }),
  ev('session.reasoning.started', { assistantMessageID: M1, ordinal: 0 }),
  ev('session.reasoning.delta', { assistantMessageID: M1, ordinal: 0, delta: 'Find the tool ' }),
  ev('session.reasoning.delta', { assistantMessageID: M1, ordinal: 0, delta: 'first.\n' }),
  ev('session.tool.input.started', { assistantMessageID: M1, id: 'call_1', name: 'execute' }),
  ev('session.reasoning.ended', { assistantMessageID: M1, ordinal: 0, text: 'Find the tool first.\n' }),
  ev('session.tool.called', { assistantMessageID: M1, id: 'call_1', input: { code: 'return await tools.search("device_status")' }, executed: false }),
  ev('session.tool.progress', { assistantMessageID: M1, id: 'call_1', metadata: { toolCalls: [{ tool: 'search', status: 'running', input: { query: 'device_status' } }] } }),
  ev('session.tool.success', { assistantMessageID: M1, id: 'call_1', content: [{ type: 'text', text: '{"items":[]}' }], executed: false }),
  ev('session.step.ended', { assistantMessageID: M1, finish: 'tool-calls' }),
  ev('session.step.started', { assistantMessageID: M2 }),
  ev('session.reasoning.started', { assistantMessageID: M2, ordinal: 0 }),
  ev('session.reasoning.delta', { assistantMessageID: M2, ordinal: 0, delta: 'Calling it.\n' }),
  ev('session.tool.input.started', { assistantMessageID: M2, id: 'call_2', name: 'execute' }),
  ev('session.reasoning.ended', { assistantMessageID: M2, ordinal: 0, text: 'Calling it.\n' }),
  ev('session.tool.called', { assistantMessageID: M2, id: 'call_2', input: { code: 'return await tools.shell.device_status({})' }, executed: false }),
  ev('session.tool.progress', { assistantMessageID: M2, id: 'call_2', metadata: { toolCalls: [{ tool: 'shell.device_status', status: 'running' }] } }),
  ev('session.tool.progress', { assistantMessageID: M2, id: 'call_2', metadata: { toolCalls: [{ tool: 'shell.device_status', status: 'completed' }] } }),
  ev('session.tool.success', { assistantMessageID: M2, id: 'call_2', content: [{ type: 'text', text: '{"mainhost":{"overall":"up"}}' }], executed: false }),
  ev('session.step.ended', { assistantMessageID: M2, finish: 'tool-calls' }),
  ev('session.step.started', { assistantMessageID: M3 }),
  ev('session.reasoning.started', { assistantMessageID: M3, ordinal: 0 }),
  ev('session.reasoning.delta', { assistantMessageID: M3, ordinal: 0, delta: 'All up but the printer.\n' }),
  ev('session.text.started', { assistantMessageID: M3, ordinal: 0 }),
  ev('session.text.delta', { assistantMessageID: M3, ordinal: 0, delta: 'All devices are up except ' }),
  ev('session.text.delta', { assistantMessageID: M3, ordinal: 0, delta: 'the printer.' }),
  // Recorded order: the thinking block's `ended` arrives after its reply text has started.
  ev('session.reasoning.ended', { assistantMessageID: M3, ordinal: 0, text: 'All up but the printer.\n' }),
  ev('session.text.ended', { assistantMessageID: M3, ordinal: 0, text: 'All devices are up except the printer.' }),
  ev('session.step.ended', { assistantMessageID: M3, finish: 'stop' }),
  ev('session.execution.succeeded', {}),
];

const run = (events, t = createTranslator()) => { t.setSession(S); return { t, out: events.flatMap((e) => t.handle(e)) }; };

test('a recorded OpenCode turn becomes live thinking, real tool names and streamed reply text, in chat order', () => {
  const { t, out } = run(recorded);
  assert.deepEqual(out, [
    { kind: 'thought.delta', id: `${M1}:0`, text: 'Find the tool ' },
    { kind: 'thought.delta', id: `${M1}:0`, text: 'first.\n' },
    { kind: 'reasoning', text: 'Find the tool first.\n' }, // settled when the tool started: the chat ends the thinking card then
    { kind: 'thought.delta', id: `${M2}:0`, text: 'Calling it.\n' },
    { kind: 'reasoning', text: 'Calling it.\n' },
    { kind: 'tool', phase: 'start', tool: 'mcp__shell__device_status' }, // the code tool's own `search` is not shown
    { kind: 'tool', phase: 'end', tool: 'mcp__shell__device_status', ok: true },
    { kind: 'thought.delta', id: `${M3}:0`, text: 'All up but the printer.\n' },
    { kind: 'reasoning', text: 'All up but the printer.\n' }, // settled at text.started; the late reasoning.ended adds no second card
    { kind: 'delta', id: `${M3}:0`, text: 'All devices are up except ' },
    { kind: 'delta', id: `${M3}:0`, text: 'the printer.' },
    { kind: 'message', text: 'All devices are up except the printer.' },
  ]);
  assert.equal(t.busy, false);
  assert.deepEqual(t.terminal, { type: 'succeeded' });
  assert.equal(t.said('All devices are up except the printer.'), true, 'the end-of-turn read must not send it again');
  assert.equal(t.said('something else'), false);
});

test('busy stays true until the turn end event arrives (the wait reply comes first)', () => {
  const { t } = run(recorded.slice(0, -1));
  assert.equal(t.busy, true);
  t.handle(recorded.at(-1));
  assert.equal(t.busy, false);
});

test('other sessions, non-session events and events before the session is known are ignored', () => {
  const t = createTranslator();
  assert.deepEqual(t.handle(ev('session.text.ended', { assistantMessageID: M1, ordinal: 0, text: 'early' })), []);
  t.setSession(S);
  assert.deepEqual(t.handle({ type: 'session.text.ended', data: { sessionID: 'ses_other', assistantMessageID: M1, ordinal: 0, text: 'x' } }), []);
  assert.deepEqual(t.handle({ type: 'provider.updated', data: {} }), []);
  assert.deepEqual(t.handle(null), []);
});

test('a failed turn keeps the provider message, and retries keep the last error', () => {
  const { t } = run([
    ev('session.execution.started', {}),
    ev('session.retry.scheduled', { assistantMessageID: M1, attempt: 1, at: 0, error: { type: 'api', message: 'connection refused' } }),
    ev('session.execution.failed', { error: { type: 'api', message: 'context length exceeded' } }),
  ]);
  assert.deepEqual(t.terminal, { type: 'failed', message: 'context length exceeded' });
  assert.equal(t.lastError, 'connection refused');
  assert.equal(t.busy, false);
  const { t: t2 } = run([ev('session.execution.started', {}), ev('session.execution.interrupted', { reason: 'inactivity' })]);
  assert.deepEqual(t2.terminal, { type: 'interrupted', reason: 'inactivity' });
});

test('a text block whose deltas were missed is still sent whole; an empty one is not', () => {
  const { out } = run([
    ev('session.text.ended', { assistantMessageID: M1, ordinal: 0, text: 'Whole reply.' }),
    ev('session.text.ended', { assistantMessageID: M1, ordinal: 1, text: '  ' }),
    ev('session.text.ended', { assistantMessageID: M1, ordinal: 0, text: 'Whole reply.' }), // a repeat is not sent twice
  ]);
  assert.deepEqual(out, [{ kind: 'message', text: 'Whole reply.' }]);
});

test('each text block is settled by its own message, so two blocks never share one chat bubble', () => {
  const { out } = run([
    ev('session.text.delta', { assistantMessageID: M1, ordinal: 0, delta: 'Checking.' }),
    ev('session.text.ended', { assistantMessageID: M1, ordinal: 0, text: 'Checking.' }),
    ev('session.tool.input.started', { assistantMessageID: M1, id: 'c', name: 'execute' }),
    ev('session.text.delta', { assistantMessageID: M2, ordinal: 0, delta: 'Done.' }),
    ev('session.text.ended', { assistantMessageID: M2, ordinal: 0, text: 'Done.' }),
  ]);
  assert.deepEqual(out.map((o) => o.kind), ['delta', 'message', 'delta', 'message']);
});

test('a failed code tool fails its unfinished inner calls; direct tools are reported by their own name', () => {
  const { out } = run([
    ev('session.tool.input.started', { assistantMessageID: M1, id: 'c1', name: 'execute' }),
    ev('session.tool.progress', { assistantMessageID: M1, id: 'c1', metadata: { toolCalls: [{ tool: 'board.board_list_cards', status: 'running' }, { tool: 'shell.device_status', status: 'running' }] } }),
    ev('session.tool.failed', { assistantMessageID: M1, id: 'c1', error: { type: 'x', message: 'boom' } }),
    ev('session.tool.input.started', { assistantMessageID: M1, id: 'c2', name: 'shell_device_status' }),
    ev('session.tool.success', { assistantMessageID: M1, id: 'c2' }),
  ]);
  assert.deepEqual(out, [
    { kind: 'tool', phase: 'start', tool: 'mcp__board__board_list_cards' },
    { kind: 'tool', phase: 'start', tool: 'mcp__shell__device_status' },
    { kind: 'tool', phase: 'end', tool: 'mcp__board__board_list_cards', ok: false },
    { kind: 'tool', phase: 'end', tool: 'mcp__shell__device_status', ok: false },
    { kind: 'tool', phase: 'start', tool: 'shell_device_status' },
    { kind: 'tool', phase: 'end', tool: 'shell_device_status', ok: true },
  ]);
  assert.equal(nestedToolName('shell.device_status'), 'mcp__shell__device_status');
  assert.equal(nestedToolName('plain'), 'plain');
});

test('thinking is cut at THOUGHT_MAX', () => {
  const big = 'x'.repeat(THOUGHT_MAX + 500);
  const { out } = run([
    ev('session.reasoning.delta', { assistantMessageID: M1, ordinal: 0, delta: big }),
    ev('session.reasoning.delta', { assistantMessageID: M1, ordinal: 0, delta: 'more' }),
    ev('session.reasoning.ended', { assistantMessageID: M1, ordinal: 0, text: big }),
  ]);
  assert.equal(out[0].text.length, THOUGHT_MAX);
  assert.equal(out.filter((o) => o.kind === 'thought.delta').length, 1);
  assert.equal(out.at(-1).kind, 'reasoning');
  assert.equal(out.at(-1).text.length, THOUGHT_MAX);
});

test('the SSE parser handles heartbeats, CRLF and blocks split across chunks', () => {
  const parse = createSseParser();
  assert.deepEqual(parse('data: {"type":"server.connected","data":{}}\n\n: heartbeat\n\n'), [{ type: 'server.connected', data: {} }]);
  assert.deepEqual(parse('data: {"type":"a",'), []);
  assert.deepEqual(parse('"data":{}}\r\n\r\ndata: not json\n\n'), [{ type: 'a', data: {} }]);
});

test('the runner turns every bridge line into a valid contract event', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
  const validate = ajv.compile(JSON.parse(readFileSync(join(here, '..', '..', 'contract', 'events.schema.json'), 'utf8')));
  const emit = makeEmitter({ runnerId: 'opencode', klass: 'local', session: 'main' });
  const { out } = run(recorded);
  const events = out.map((line) => bridgeEvent(line, emit));
  assert.deepEqual(events.map((e) => e.type), ['thought.delta', 'thought.delta', 'thought.summary', 'thought.delta', 'thought.summary', 'tool.call', 'tool.result', 'thought.delta', 'thought.summary', 'message.delta', 'message.delta', 'message']);
  for (const e of events) assert.ok(validate(e), `${e.type}: ${ajv.errorsText(validate.errors)}`);
  assert.equal(events[5].data.tool, 'mcp__shell__device_status');
  assert.equal(bridgeEvent({ kind: 'delta', text: '' }, emit), null);
  assert.equal(bridgeEvent({ kind: 'tool', tool: 'shell_device_status', phase: 'start' }, emit).data.tool, 'mcp__shell__device_status');
  assert.equal(bridgeEvent({ kind: 'nonsense' }, emit), null);
});

// 2026-11-27: OpenCode's own `question` tool waited for an answer in OpenCode's UI; Neon showed only a "question" tool line and the turn
// hung. The tool is now off in Neon's OpenCode config; if a form appears anyway it goes to chat as text and the bridge cancels it.
const form = {
  id: 'frm_1', sessionID: S, title: 'Questions',
  fields: [{ key: 'q0', type: 'string', title: 'Unlinked cards', description: 'What should I do with the 143 cards that have no objective linked?',
    options: [{ value: 'a', label: 'Link the main sub-cards to existing objectives (Recommended)' }, { value: 'b', label: 'Just flag them for tomorrow' }] }],
};

test('an OpenCode question form is shown in chat as text and cancelled, never left waiting', () => {
  const { t, out } = run([
    ev('session.reasoning.delta', { assistantMessageID: M1, ordinal: 0, delta: 'Ask them.' }),
    ev('session.tool.input.started', { assistantMessageID: M1, id: 'cq', name: 'question' }),
    { id: 'evt_f', type: 'form.created', data: { form } },
    ev('session.tool.failed', { assistantMessageID: M1, id: 'cq', error: { type: 'x', message: 'cancelled' } }),
  ]);
  assert.deepEqual(out.map((o) => o.kind), ['thought.delta', 'reasoning', 'message', '_cancelForm'], 'no tool line for question, thinking settled first');
  assert.match(out[2].text, /What should I do with the 143 cards/);
  assert.match(out[2].text, /- Link the main sub-cards to existing objectives \(Recommended\)\n- Just flag them for tomorrow/);
  assert.match(out[2].text, /Reply here with your answer\.$/);
  assert.equal(out[3].id, 'frm_1');
  assert.equal(t.said(out[2].text), true, 'the end-of-turn read must not send it again');
  assert.equal(t.asked, true, 'OpenCode stops the turn when the form is cancelled; the bridge treats that as a normal end');
  t.handle(ev('session.execution.interrupted', { reason: 'shutdown' }));
  assert.deepEqual(t.terminal, { type: 'interrupted', reason: 'shutdown' });
  assert.equal(createTranslator().asked, false);
});

test('forms and permission prompts of other sessions are left alone; ours are refused', () => {
  const t = createTranslator(); t.setSession(S);
  assert.deepEqual(t.handle({ type: 'form.created', data: { form: { ...form, sessionID: 'ses_other' } } }), []);
  assert.deepEqual(t.handle({ type: 'permission.asked', data: { id: 'per_x', sessionID: 'ses_other', action: 'bash', resources: [] } }), []);
  assert.deepEqual(t.handle({ type: 'permission.asked', data: { id: 'per_1', sessionID: S, action: 'bash', resources: ['rm -rf'] } }), [{ kind: '_rejectPermission', id: 'per_1' }]);
});

test('bridge-only lines never become chat events', () => {
  const emit = makeEmitter({ runnerId: 'opencode', klass: 'local', session: 'main' });
  assert.equal(bridgeEvent({ kind: '_cancelForm', id: 'frm_1' }, emit), null);
  assert.equal(bridgeEvent({ kind: '_rejectPermission', id: 'per_1' }, emit), null);
});
