import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createSessionServer } from '../core/server/server.mjs';
import { Asks, createExecutor, modeOf, EXPIRY_MS } from '../core/chat/asks.mjs';
import { createPhoneApprovals } from '../core/chat/phone-approvals.mjs';
import { createActions } from '../core/home/actions.mjs';
import { HomeAssistant } from '../core/home/ha.mjs';

const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(new URL('../../contract/events.schema.json', import.meta.url), 'utf8')));
const T0 = 1793858400000;
const claude = { user: 'claude', class: 'cloud' };

// A world with a movable clock, a to-do list, the Board, and a gateway_call-style action (a `details` card whose result goes back to the assistant).
function world() {
  const clock = { t: T0 }, haCalls = [], boardCalls = [], ran = [];
  const ha = new HomeAssistant({ base: 'http://ha', token: 'T', todos: ['todo.alex'], calendars: [], audit: () => {}, fetchImpl: async (u, i) => { haCalls.push(JSON.parse(i.body)); return { ok: true, status: 200, text: async () => '[]' }; } });
  const actions = createActions({ ha, memq: { list: async () => [] }, audit: () => {}, now: () => new Date('2026-11-05T15:00:00Z') });
  const board = async (name, args) => { boardCalls.push({ name, args }); return 'card abc12345'; };
  const extra = { gateway_call: { followUp: true, check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => [`Run on box1: ${o.args.cmd}`, 'in /home/alex'], run: async (o) => { ran.push(o); return 'exit 0'; } } };
  const executor = createExecutor({ actions, ha, board, boardProjects: async () => ['Shop'], extra });
  const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'pa-')), executor, now: () => clock.t });
  return { asks, clock, haCalls, boardCalls, ran };
}
const quickCard = (w, who = claude) => w.asks.buildApproval({ type: 'todo_add', args: { entity: 'todo.alex', text: 'Email the dean' } }, who);
const detailsCard = (w, who = { user: 'codex', class: 'cloud' }) => w.asks.buildApproval({ type: 'gateway_call', args: { tool: 'run_command', args: { cmd: 'ls' }, caller: { user: 'codex', class: 'cloud' } } }, who);

test('mode: the five small actions are quick; gateway_call and any unknown type are details', () => {
  for (const t of ['todo_add', 'todo_complete', 'todo_park', 'board_create_card', 'board_move_card']) assert.equal(modeOf(t), 'quick', t);
  for (const t of ['gateway_call', 'delete_everything', '', undefined, null, 'TODO_ADD']) assert.equal(modeOf(t), 'details', String(t));
});

test('the approval event carries mode and expires (ten minutes out) and still validates; an open card lists them for Home', async () => {
  const w = world(); assert.equal(EXPIRY_MS, 600000);
  const q = await quickCard(w), d = await detailsCard(w);
  assert.ok(validate(q), JSON.stringify(validate.errors)); assert.ok(validate(d), JSON.stringify(validate.errors));
  assert.deepEqual([q.data.mode, q.data.expires], ['quick', T0 + 600000]); assert.deepEqual([d.data.mode, d.data.expires], ['details', T0 + 600000]);
  assert.deepEqual(w.asks.open().map((x) => [x.mode, x.expires]), [['quick', T0 + 600000], ['details', T0 + 600000]]);
  assert.deepEqual(w.asks.peek(q.id), { kind: 'approval', status: 'open', type: 'todo_add', mode: 'quick', expires: T0 + 600000 });
  assert.equal(w.asks.peek('ask-nope'), null);
  assert.ok(!JSON.stringify(w.asks.peek(q.id)).includes('Email the dean'), 'peek never hands out the held arguments');
});

test('expiry: an answer after ten minutes is a denial with outcome expired, whatever was pressed, and nothing runs', async () => {
  const early = world(), eq = await quickCard(early); early.clock.t = T0 + EXPIRY_MS - 1; // one millisecond early still counts
  assert.equal((await early.asks.answer(eq.id, { choice: 'Approve' }, 'alex')).event.data.outcome, 'done'); assert.equal(early.haCalls.length, 1);
  const w = world(), q = await quickCard(w); w.clock.t = T0 + EXPIRY_MS;
  const r = await w.asks.answer(q.id, { choice: 'Approve' }, 'alex');
  assert.ok(validate(r.event), JSON.stringify(validate.errors));
  assert.deepEqual([r.event.data.outcome, r.event.data.choice, r.event.data.text], ['expired', 'Deny', 'Expired, denied']);
  assert.equal(w.haCalls.length, 0, 'an expired Approve does nothing');
  await assert.rejects(() => w.asks.answer(q.id, { choice: 'Approve' }, 'alex'), /already answered/); assert.equal(w.asks.open().length, 0);
});

test('expiry: the sweep denies every overdue approval once, tells a waiting assistant, lifts its pause, and leaves questions and fresh cards alone', async () => {
  const w = world(), q = await quickCard(w), d = await detailsCard(w), question = w.asks.buildQuestion({ question: 'Which one?' }, { user: 'opencode', class: 'local' });
  assert.deepEqual(w.asks.expireDue(), [], 'nothing is overdue yet');
  assert.ok(w.asks.checkPaused('codex'), 'the details card pauses the assistant that raised it');
  w.clock.t = T0 + EXPIRY_MS + 5;
  const out = w.asks.expireDue();
  assert.deepEqual(out.map((r) => r.event.data.askId).sort(), [q.id, d.id].sort());
  for (const r of out) { assert.ok(validate(r.event), JSON.stringify(validate.errors)); assert.equal(r.event.data.outcome, 'expired'); assert.deepEqual(r.event.actor, { kind: 'system', id: 'timeout' }); }
  assert.equal(out.find((r) => r.event.data.askId === d.id).followUp.startsWith('[Your proposal "Run on box1: ls" expired'), true, 'the assistant that waits for the result is told');
  assert.equal(out.find((r) => r.event.data.askId === q.id).followUp, null);
  assert.equal(w.asks.checkPaused('codex'), null, 'the pause is lifted');
  assert.equal(w.ran.length, 0); assert.equal(w.haCalls.length, 0);
  assert.deepEqual(w.asks.open().map((x) => x.id), [question.id], 'the open question never expires');
  assert.deepEqual(w.asks.expireDue(), [], 'a card is denied once');
});

test('cards saved before expiries existed never expire', async () => {
  const w = world(), q = await quickCard(w); delete w.asks.items[q.id].expires; w.clock.t = T0 + 5 * EXPIRY_MS;
  assert.deepEqual(w.asks.expireDue(), []); assert.equal((await w.asks.answer(q.id, { choice: 'Approve' }, 'alex')).event.data.outcome, 'done');
});

async function boot(w, { onPublish } = {}) {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'pa-srv-')), asks: w.asks, onPublish,
    tokens: { ui: { user: 'alex', kind: 'ui' }, claude: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, ph: { user: 'alex', kind: 'phone', scope: 'phone' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const answers = () => call('ui', 'GET', '/sessions/main/tail').then((r) => r.body.events.filter((e) => e.type === 'ask.answer'));
  return { call, answers, srv, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const phoneAnswer = (t, askId, choice, via) => t.call('ph', 'POST', '/phone/answer', { askId, choice, via });

test('/phone/answer: a notification may Approve a quick card; the answer is attributed to Alex and published', async () => {
  const w = world(), t = await boot(w), q = await quickCard(w);
  const r = await phoneAnswer(t, q.id, 'Approve', 'notification');
  assert.equal(r.status, 200); assert.deepEqual([r.body.ok, r.body.outcome], [true, 'done']);
  assert.deepEqual(w.haCalls, [{ entity_id: 'todo.alex', item: 'Email the dean' }]);
  const a = await t.answers(); assert.deepEqual(a.map((e) => [e.data.askId, e.data.outcome, e.actor.id]), [[q.id, 'approved', 'alex'], [q.id, 'done', 'alex']]);
  assert.equal((await phoneAnswer(t, q.id, 'Approve', 'notification')).status, 409, 'once only');
  t.close();
});

test('/phone/answer: a notification cannot Approve a details card (nothing runs, the card stays open); Deny from a notification, and Approve from the overlay, work', async () => {
  const w = world(), t = await boot(w);
  const d1 = await detailsCard(w); // codex
  const refused = await phoneAnswer(t, d1.id, 'Approve', 'notification');
  assert.equal(refused.status, 403); assert.match(refused.body.error, /opened on the phone/); assert.equal(w.ran.length, 0);
  assert.deepEqual(w.asks.open().map((x) => x.id), [d1.id], 'the card is still waiting');
  const denied = await phoneAnswer(t, d1.id, 'Deny', 'notification'); assert.equal(denied.status, 200); assert.equal(denied.body.outcome, 'denied'); assert.equal(w.ran.length, 0);
  const d2 = await w.asks.buildApproval({ type: 'gateway_call', args: { tool: 'run_command', args: { cmd: 'uptime' }, caller: { user: 'opencode', class: 'local' } } }, { user: 'opencode', class: 'local' });
  const ok = await phoneAnswer(t, d2.id, 'Approve', 'overlay'); assert.equal(ok.status, 200); assert.equal(ok.body.outcome, 'done'); assert.equal(w.ran.length, 1);
  t.close();
});

test('/phone/answer: an unknown card type is a details card, so a notification cannot approve it either', async () => {
  const w = world(), t = await boot(w), q = await quickCard(w);
  w.asks.items[q.id].type = 'some_future_action'; // as if an engine type this shell version does not list
  assert.equal((await phoneAnswer(t, q.id, 'Approve', 'notification')).status, 403); assert.equal(w.haCalls.length, 0);
  t.close();
});

test('/phone/answer: only the phone token; every other token, and no token, is refused', async () => {
  const w = world(), t = await boot(w), q = await quickCard(w);
  const body = { askId: q.id, choice: 'Deny', via: 'notification' };
  assert.equal((await t.call('ui', 'POST', '/phone/answer', body)).status, 403, 'the signed-in token is not the phone');
  assert.equal((await t.call('claude', 'POST', '/phone/answer', body)).status, 403, 'an assistant token cannot answer for Alex');
  assert.equal((await t.call(null, 'POST', '/phone/answer', body)).status, 401);
  assert.equal((await t.call('nope', 'POST', '/phone/answer', body)).status, 401);
  assert.equal(w.asks.open().length, 1, 'still waiting after every refusal');
  assert.equal((await t.call('ph', 'POST', '/chat/answer', { askId: q.id, choice: 'Approve' })).status, 403, 'the phone token reaches /phone/* and nothing else');
  assert.equal((await t.call('ph', 'GET', '/home')).status, 403);
  t.close();
});

test('/phone/answer: the request is validated; only approval cards; unknown ids', async () => {
  const w = world(), t = await boot(w), q = await quickCard(w), question = w.asks.buildQuestion({ question: 'Which?', options: ['a', 'b'] }, { user: 'opencode', class: 'local' });
  for (const b of [{}, { askId: q.id }, { askId: q.id, choice: 'Approve' }, { askId: q.id, choice: 'approve', via: 'notification' }, { askId: q.id, choice: 'Maybe', via: 'overlay' }, { askId: q.id, choice: 'Approve', via: 'sms' },
    { askId: 7, choice: 'Deny', via: 'overlay' }, { askId: '../x', choice: 'Deny', via: 'overlay' }, { askId: 'a'.repeat(121), choice: 'Deny', via: 'overlay' }, { askId: q.id, choice: ['Deny'], via: 'overlay' }, [], 'nope']) {
    const r = await t.call('ph', 'POST', '/phone/answer', typeof b === 'string' ? '{bad' : b); assert.equal(r.status, 400, JSON.stringify(b));
  }
  assert.equal((await phoneAnswer(t, 'ask-nope', 'Deny', 'overlay')).status, 404);
  const qr = await phoneAnswer(t, question.id, 'Deny', 'overlay'); assert.equal(qr.status, 403); assert.match(qr.body.error, /only approval cards/); assert.equal(w.asks.open().length, 2, 'a question is not answered from the phone');
  assert.equal((await t.call('ph', 'GET', '/phone/answer')).status, 404);
  assert.equal(w.haCalls.length, 0);
  t.close();
});

test('/phone/answer: after the ten minutes the answer is a denial (outcome expired), even an Approve', async () => {
  const w = world(), t = await boot(w), q = await quickCard(w); w.clock.t = T0 + EXPIRY_MS + 1;
  const r = await phoneAnswer(t, q.id, 'Approve', 'notification'); assert.equal(r.status, 200); assert.equal(r.body.outcome, 'expired'); assert.equal(w.haCalls.length, 0);
  assert.deepEqual((await t.answers()).map((e) => e.data.outcome), ['expired']);
  t.close();
});

test('the server sweep publishes the expiry denial to every screen', async () => {
  const w = world(), t = await boot(w), q = await quickCard(w);
  t.srv.sweepAsks(); assert.deepEqual(await t.answers(), [], 'not yet');
  w.clock.t = T0 + EXPIRY_MS; t.srv.sweepAsks();
  assert.deepEqual((await t.answers()).map((e) => [e.data.askId, e.data.outcome]), [[q.id, 'expired']]);
  t.close();
});

test('onPublish sees an answer whichever screen gave it (web, phone, or the expiry sweep), so the phone is told to take the notification down', async () => {
  const w = world(), seen = [], t = await boot(w, { onPublish: (s, ev) => seen.push([s, ev.type, ev.data.askId]) });
  const web = await quickCard(w);
  assert.equal((await t.call('ui', 'POST', '/chat/answer', { askId: web.id, choice: 'Deny' })).status, 200);
  const q2 = await detailsCard(w); assert.equal((await phoneAnswer(t, q2.id, 'Deny', 'overlay')).status, 200);
  const q3 = await w.asks.buildApproval({ type: 'todo_park', args: { entity: 'todo.alex', uid: 'u1', days: 1 } }, { user: 'opencode', class: 'local' }); w.clock.t = T0 + EXPIRY_MS; t.srv.sweepAsks();
  assert.deepEqual(seen, [['main', 'ask.answer', web.id], ['main', 'ask.answer', q2.id], ['main', 'ask.answer', q3.id]]);
  t.close();
});

test('an approval that expires pushes a notice saying what ran out; an ordinary denial does not (audit F24)', async () => {
  const w = world(), calls = [];
  const hook = createPhoneApprovals({ asks: w.asks, now: () => w.clock.t, call: async (name, args) => { calls.push([name, args]); return 'ok'; } });
  const settle = () => new Promise((r) => setImmediate(r));
  await detailsCard(w); w.clock.t = T0 + EXPIRY_MS;
  const [r] = w.asks.expireDue(); assert.equal(r.event.data.outcome, 'expired');
  hook('main', r.event); await settle();
  assert.deepEqual(calls.map((c) => c[0]), ['phone_approval_cancel', 'phone_notify']);
  assert.match(calls[1][1].title, /expired/); assert.match(calls[1][1].text, /Run on box1: ls/); assert.match(calls[1][1].text, /denied/);
  const q = await quickCard(w), ans = await w.asks.answer(q.id, { choice: 'Deny' }, 'alex'); calls.length = 0;
  hook('main', ans.event); await settle();
  assert.deepEqual(calls.map((c) => c[0]), ['phone_approval_cancel'], 'a decision Alex made himself needs no notice');
});

test('a throwing onPublish never breaks answering a card', async () => {
  const w = world(), t = await boot(w, { onPublish: () => { throw new Error('phone down'); } }), q = await quickCard(w);
  const r = await phoneAnswer(t, q.id, 'Deny', 'overlay'); assert.equal(r.status, 200); assert.equal((await t.answers()).length, 1);
  t.close();
});

test('phone approvals: a raised approval card becomes a phone_approval call, an answer a phone_approval_cancel; failures are logged, never thrown', async () => {
  const w = world(), calls = [], logs = []; let fail = false;
  const hook = createPhoneApprovals({ asks: w.asks, now: () => T0, log: (m) => logs.push(m), call: async (name, args) => { calls.push([name, args]); if (fail) throw new Error('gateway answered 502'); return 'ok'; } });
  const q = await quickCard(w), d = await detailsCard(w);
  hook('main', q); hook('main', d); await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls[0], ['phone_approval', { askId: q.id, question: 'Add the to-do "Email the dean" to todo.alex', details: [], mode: 'quick', expires_ms: 600000 }]);
  assert.deepEqual(calls[1][1], { askId: d.id, question: 'Run on box1: ls', details: ['in /home/alex'], mode: 'details', expires_ms: 600000 });
  const dr = await w.asks.buildApproval({ type: 'board_create_card', args: { project: 'Shop', title: 'T', description: 'x'.repeat(300) } }, { user: 'opencode', class: 'local' }).catch(() => null);
  assert.ok(dr, 'a card with a reason'); const withReason = { ...dr, data: { ...dr.data, reason: 'r'.repeat(400), details: Array.from({ length: 15 }, () => 'z'.repeat(900)), mode: 'surprise', expires: T0 + 5 } };
  hook('main', withReason); await new Promise((r) => setImmediate(r)); const a = calls[2][1];
  assert.deepEqual([a.reason.length, a.details.length, a.details[0].length, a.mode, a.expires_ms], [300, 10, 500, 'details', 1000], 'clamped to what the gateway accepts; an unknown mode is details; a nearly-expired card still gets at least a second');
  const ans = await w.asks.answer(q.id, { choice: 'Deny' }, 'alex'); hook('main', ans.event); await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls[3], ['phone_approval_cancel', { askId: q.id }]);
  const qu = w.asks.buildQuestion({ question: 'Which?' }, { user: 'claude', class: 'cloud' }); const qa = await w.asks.answer(qu.id, { text: 'this' }, 'alex'); const n = calls.length;
  hook('main', qu); hook('main', qa.event); await new Promise((r) => setImmediate(r)); assert.equal(calls.length, n, 'plain questions are not sent to the phone');
  fail = true; hook('main', { ...q, id: 'x2' }); assert.doesNotThrow(() => hook('main', ans.event)); await new Promise((r) => setImmediate(r)); assert.equal(logs.length, 2); assert.match(logs[0], /not sent: gateway answered 502/);
});
