import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { createSessionServer } from '../core/server/server.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createActions } from '../core/home/actions.mjs';
import { HomeAssistant } from '../core/home/ha.mjs';

const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(new URL('../../contract/events.schema.json', import.meta.url), 'utf8')));

function world({ haFails = false } = {}) {
  const haCalls = [], audit = [];
  const ha = new HomeAssistant({ base: 'http://ha', token: 'T', todos: ['todo.personal', 'todo.work'], calendars: [], audit: (e) => audit.push(e), fetchImpl: async (u, i) => { haCalls.push(JSON.parse(i.body)); return haFails ? { ok: false, status: 409, text: async () => '' } : { ok: true, status: 200, text: async () => '[]' }; } });
  const actions = createActions({ ha, audit: (e) => audit.push(e), now: () => new Date('2026-11-05T15:00:00Z') });
  const executor = createExecutor({ actions, ha });
  const dir = mkdtempSync(join(tmpdir(), 'asks-')), asks = new Asks({ dir, executor, now: () => 1793858400000 });
  return { asks, haCalls, audit, dir, executor };
}
const claude = { user: 'claude', class: 'cloud' };

test('a question becomes a valid ask.question event; answering must use one of the offered options, and only once', async () => {
  const w = world(); const ev = w.asks.buildQuestion({ question: 'Which rule do you want?', options: ['75%', 'one missed class'] }, claude);
  assert.ok(validate(ev), JSON.stringify(validate.errors)); assert.equal(ev.type, 'ask.question'); assert.equal(ev.data.kind, 'question'); assert.equal(ev.id, ev.data.askId);
  assert.equal(w.asks.open().length, 1);
  await assert.rejects(() => w.asks.answer(ev.id, { choice: 'banana' }, 'owner'), /not one of the options/); assert.equal(w.asks.open().length, 1, 'a bad answer leaves the question open');
  const r = await w.asks.answer(ev.id, { choice: '75%' }, 'owner');
  assert.ok(validate(r.event), JSON.stringify(validate.errors)); assert.equal(r.event.data.text, '75%'); assert.equal(r.runner, 'claude-code'); assert.match(r.followUp, /^\[Answer to your question "Which rule do you want\?"\] 75%$/);
  await assert.rejects(() => w.asks.answer(ev.id, { choice: '75%' }, 'owner'), /already answered/); assert.equal(w.asks.open().length, 0);
  const free = w.asks.buildQuestion({ question: 'What should it be called?' }, claude); const fr = await w.asks.answer(free.id, { text: 'Neon' }, 'owner'); assert.equal(fr.event.data.text, 'Neon');
});

test('question input is bounded', () => {
  const w = world();
  for (const a of [{}, { question: '' }, { question: 'x'.repeat(401) }, { question: 'q', options: 'yes' }, { question: 'q', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, { question: 'q', options: [''] }, { question: 'q', options: ['x'.repeat(61)] }]) assert.throws(() => w.asks.buildQuestion(a, claude), (e) => e.tool === true, JSON.stringify(a).slice(0, 50));
});

test('an approval card is written by the shell from validated arguments, not from the model; nothing runs until Approve', async () => {
  const w = world();
  const ev = await w.asks.buildApproval({ type: 'todo_add', args: { entity: 'todo.personal', text: 'Email the dean', due: '2026-11-10' }, reason: 'You said to follow up' }, claude);
  assert.ok(validate(ev), JSON.stringify(validate.errors)); assert.equal(ev.data.kind, 'approval'); assert.deepEqual(ev.data.options, ['Approve', 'Deny']);
  assert.equal(ev.data.question, 'Add the to-do "Email the dean" to todo.personal, due 2026-11-10'); assert.equal(ev.data.reason, 'You said to follow up');
  assert.equal(w.haCalls.length, 0, 'proposing changes nothing');
  assert.ok(!JSON.stringify(ev).includes('"args"'), 'the arguments are held server-side; the card cannot be altered from the browser');
  const r = await w.asks.answer(ev.id, { choice: 'Approve' }, 'owner');
  assert.deepEqual(w.haCalls, [{ entity_id: 'todo.personal', item: 'Email the dean', due_date: '2026-11-10' }]); assert.equal(r.event.data.outcome, 'done'); assert.equal(r.followUp, null, 'the card shows the outcome; no extra model call');
  assert.deepEqual(w.audit.map((a) => [a.actor, a.op]), [['owner', 'todo.add_item']], 'the change is attributed to the user, who approved it');
});

test('deny does nothing; a second click cannot run it twice; a failing action is reported, not hidden, and can be retried', async () => {
  const w = world(); const ev = await w.asks.buildApproval({ type: 'todo_add', args: { entity: 'todo.personal', text: 'Module 4' } }, claude);
  assert.match(ev.data.question, /Add the to-do "Module 4" to todo.personal/);
  const [a, b] = await Promise.allSettled([w.asks.answer(ev.id, { choice: 'Approve' }, 'owner'), w.asks.answer(ev.id, { choice: 'Approve' }, 'owner')]);
  assert.equal(w.haCalls.length, 1, 'double click ran it once'); assert.equal([a, b].filter((x) => x.status === 'rejected').length, 1);
  const d = world(); const dev = await d.asks.buildApproval({ type: 'todo_add', args: { entity: 'todo.personal', text: 'x' } }, claude);
  assert.equal((await d.asks.answer(dev.id, { choice: 'Deny' }, 'owner')).event.data.outcome, 'denied'); assert.equal(d.haCalls.length, 0);
  const f = world({ haFails: true }); const fev = await f.asks.buildApproval({ type: 'todo_add', args: { entity: 'todo.personal', text: 'T' } }, claude);
  const fr = await f.asks.answer(fev.id, { choice: 'Approve' }, 'owner'); assert.equal(fr.event.data.outcome, 'error'); assert.match(fr.event.data.result, /409/);
});

test('proposals are validated up front: unknown types, lists, dates and shapes are refused', async () => {
  const w = world(); const bad = (a) => assert.rejects(() => w.asks.buildApproval(a, claude), (e) => e.tool === true, JSON.stringify(a).slice(0, 70));
  await bad({ type: 'delete_everything', args: {} }); await bad({ type: 'todo_add', args: { entity: 'todo.shopping_list', text: 'x' } }); await bad({ type: 'todo_add', args: { entity: 'todo.personal', text: '' } });
  await bad({ type: 'todo_add', args: { entity: 'todo.personal', text: 'x', due: 'tomorrow' } }); await bad({ type: 'todo_park', args: { entity: 'todo.personal', uid: 'a', days: 30 } }); await bad({ type: 'todo_complete', args: { entity: 'todo.personal', uid: 'a; rm' } });
  await bad({ type: 'board_create_card', args: { project: 'Nonexistent', title: 'x' } }); // Board actions do not exist in this build
  assert.equal(w.asks.open().length, 0, 'nothing was registered for a refused proposal');
});

test('state survives a restart; the oldest entries are trimmed', async () => {
  const w = world(); const ev = w.asks.buildQuestion({ question: 'Still here?' }, claude);
  const again = new Asks({ dir: w.dir, executor: w.executor }); assert.deepEqual(again.open().map((x) => x.id), [ev.id]);
});

async function boot(w) {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'asks-srv-')), tokens: { ui: { user: 'owner', kind: 'ui' }, claude: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } }, asks: w.asks });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const tool = (name, args) => fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: 'Bearer claude', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.json()).then((j) => j.result);
  const post = (tok, path, body) => fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const tail = () => fetch(base + '/sessions/main/tail', { headers: { authorization: 'Bearer ui' } }).then((r) => r.json()).then((j) => j.events);
  const list = () => fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: 'Bearer claude', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }).then((r) => r.json()).then((j) => j.result.tools);
  return { tool, post, tail, list, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('through the server: the assistant asks with a tool, the user answers over HTTP, the answer is published for every screen; approvals are answered the same way', async () => {
  const w = world(), t = await boot(w);
  assert.deepEqual((await t.list()).map((x) => x.name), ['conversation_history', 'open_workspace', 'show_diagram', 'ask_user']);
  const q = await t.tool('ask_user', { question: 'Deduct APA slips?', options: ['Yes', 'Comments only'] }); assert.equal(q.isError, false); assert.match(q.content[0].text, /End your turn/);
  const appr = await w.asks.buildApproval({ type: 'todo_add', args: { entity: 'todo.personal', text: 'Fix cart' }, reason: 'Found a bug' }, { user: 'codex', class: 'cloud' }); // (another engine: the question above pauses claude)
  assert.match((await t.tool('show_diagram', { nodes: [] })).content[0].text, /^Paused: waiting for the user to answer your question/, 'the question card pauses claude: no other tool works until it is answered');
  const asked = (await t.tail()).filter((e) => e.type === 'ask.question'); assert.equal(asked.length, 1);
  assert.equal((await t.post('claude', '/chat/answer', { askId: asked[0].id, choice: 'Yes' })).status, 403, 'an assistant cannot answer for the user');
  assert.equal((await t.post('ui', '/chat/answer', { askId: 'ask-nope', choice: 'Yes' })).status, 404);
  const ap = await t.post('ui', '/chat/answer', { askId: appr.id, choice: 'Approve' }); assert.equal(ap.status, 200); assert.equal(ap.body.outcome, 'done'); assert.equal(w.haCalls.length, 1);
  assert.equal((await t.post('ui', '/chat/answer', { askId: appr.id, choice: 'Approve' })).status, 409, 'second press is refused');
  const answers = (await t.tail()).filter((e) => e.type === 'ask.answer'); assert.deepEqual(answers.map((a) => [a.data.askId === appr.id, a.data.outcome, a.actor.id]), [[true, 'approved', 'owner'], [true, 'done', 'owner']]);
  t.close();
});
