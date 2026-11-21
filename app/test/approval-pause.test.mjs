import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { EventQueue, makeEmitter } from '../core/engines/runners/types.mjs';

// The rule under test: once a card (approval or question) is waiting for the user, the engine that raised it is paused, whichever engine it is.
// Every further tool call it makes is refused, the shell ends its run, and the user's answer starts a NEW turn with the result.
// The fake engine below talks to the real /mcp/shell endpoint over HTTP like Claude, Codex and OpenCode do, and misbehaves on purpose.

const PAUSED = /^Paused: waiting for the user/;
// What the next turn's prompt carries when the user's decision arrives (a resumed thread also gets a time line in front of it).
const FOLLOW_UP = /\[(Result of the action the user approved|the user denied your proposal|Answer to your question)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(10); } throw new Error(`timed out waiting for: ${f}`); };

async function world({ rid = 'claude-code', user = 'claude', manager = {}, script } = {}) {
  const ran = [], runs = [], tokens = { 'ui-1': { user: 'owner', kind: 'ui' }, 'eng-tok': { user, kind: 'agent', class: 'cloud', scope: 'mcp-shell' } };
  const devices = { known: () => ['neon'], activeDevice: () => 'neon', runCommand: async (d, c) => { ran.push(c); return { ok: true, code: 0, output: `ran: ${c}` }; }, readFile: async (d, p) => { ran.push(`read ${p}`); return 'contents'; }, listDir: async () => 'a' };
  let gateway; const dir = mkdtempSync(join(tmpdir(), 'pause-'));
  const asks = new Asks({ dir, executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gateway.describe(o.tool, o.args).say, run: (o) => gateway.executeApproved(o.tool, o.args, o.caller) } } }) });
  gateway = createGateway({ devices, ha: null, upstreams: {}, asks, home: '/home/test' });
  let base; const rpc = (name, args) => fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: 'Bearer eng-tok', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.json()).then((j) => j.result.content[0].text);
  // the engine: one scripted "model" per turn, with a handle shaped like a real runner's
  const runner = () => ({ id: rid, klass: 'cloud', supportsSteer: false, start(opts) {
    const q = new EventQueue(), emit = makeEmitter({ runnerId: rid, klass: 'cloud', session: opts.session, workspace: 'chat' }); const rec = { prompt: opts.prompt, results: [], cancelled: false }; runs.push(rec);
    let done = false; const finish = (reason) => { if (!done) { done = true; q.push(emit('run.finished', { reason })); q.end(); } };
    q.push(emit('run.started', { runner: rid, thread: `${rid}-t1` }));
    (async () => { await script(rec, { rpc, say: (t) => q.push(emit('message', { role: 'assistant', text: t })), alive: () => !done && !rec.cancelled }); if (!rec.cancelled) finish('done'); })().catch((e) => { rec.error = e; finish('done'); });
    return { events: q, steer: () => { throw new Error('no steer'); }, cancel: () => { rec.cancelled = true; finish('cancelled'); } };
  } });
  const srv = createSessionServer({ dir, tokens, asks, gateway,
    chat: ({ publish, history }) => new ChatManager({ publish, history, asks, runnerFactories: { [rid]: runner }, runnerInfo: [{ id: rid, label: rid, klass: 'cloud', ok: true }], persona: 'PERSONA', dir, cwd: dir, holdGraceMs: 400, refuseGraceMs: 40, ...manager }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  const ui = (method, path, body) => fetch(base + path, { method, headers: { authorization: 'Bearer ui-1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const events = async () => (await ui('GET', '/sessions/main/tail')).body.events;
  return { srv, ui, asks, ran, runs, events, mgr: srv.chat, rpc, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const NEEDS_APPROVAL = { device: 'neon', command: 'echo hi > /tmp/out.txt' };
const openCard = async (w) => (await until(async () => (await w.events()).find((e) => e.type === 'ask.question')))?.data.askId;

// A model that ignores "end your turn": proposes, then fires more calls in the same turn, in parallel, and keeps going.
const unruly = async (rec, { rpc, alive }) => {
  if (FOLLOW_UP.test(rec.prompt)) return; // turn 2: the result arrives as his message; it just answers
  // The proposal, then the rest of a parallel batch right behind it. (A call that lands in the same millisecond as the proposal, before the card
  // exists, cannot be known to be "after" it; a second CARD from such a call is still refused, see Asks. The rest are refused here.)
  rec.first = await rpc('run_command', NEEDS_APPROVAL);
  rec.more = await Promise.all([rpc('list_dir', { device: 'neon', path: '/home/test' }), rpc('run_command', { device: 'neon', command: 'ls' }), rpc('run_command', { device: 'neon', command: 'echo again > /tmp/two.txt' })]);
  rec.later = await rpc('read_file', { device: 'neon', path: '/home/test/x.txt' }); // and one more, after the batch
  while (alive()) await sleep(10); // would run on forever
};

test('an approval card stops the engine: the rest of the batch is refused, nothing else runs, the shell ends the run', async () => {
  const w = await world({ script: unruly });
  await w.ui('POST', '/chat/send', { text: 'do the thing' });
  const askId = await openCard(w);
  await until(() => w.runs[0]?.later);
  assert.match(w.runs[0].first, /^This needs the user's approval/); assert.ok(w.runs[0].more.every((t) => PAUSED.test(t)), `refused: ${w.runs[0].more}`); assert.match(w.runs[0].later, PAUSED);
  assert.deepEqual(w.ran, [], 'not even the safe calls ran, and the approved command has not run');
  await until(async () => !w.mgr.status.running); // the shell ended the run itself; the engine never stopped on its own
  assert.equal(w.runs[0].cancelled, true); assert.equal(w.mgr.status.waiting.askId, askId);
  const fin = (await w.events()).filter((e) => e.type === 'run.finished'); assert.deepEqual(fin.map((e) => e.data.reason), ['waiting'], 'shown as waiting, not as the user pressing Stop');
  assert.equal(w.runs.length, 1, 'no second run yet'); w.close();
});

test('after the user decides, their result starts exactly one new turn; the old run is not resumed and nothing is lost or run twice', async () => {
  const w = await world({ script: unruly });
  await w.ui('POST', '/chat/send', { text: 'do the thing' }); const askId = await openCard(w);
  await until(async () => !w.mgr.status.running);
  const r = await w.ui('POST', '/chat/answer', { askId, choice: 'Approve' }); assert.equal(r.status, 200); assert.equal(r.body.outcome, 'done'); assert.equal(r.body.delivered, true);
  await until(() => w.runs.length === 2);
  assert.match(w.runs[1].prompt, /\[Result of the action the user approved \("Run on neon: echo hi > \/tmp\/out\.txt"\)\]\nDone\.\nran: echo hi/); assert.equal(w.mgr.status.waiting, null);
  assert.deepEqual(w.ran, ['echo hi > /tmp/out.txt'], 'the approved command ran once, when approved');
  await sleep(100); assert.equal(w.runs.length, 2, 'no double run'); assert.equal(w.runs[1].error, undefined);
  assert.equal(w.asks.checkPaused('claude'), null, 'the engine may use tools again');
  assert.equal((await w.ui('POST', '/chat/answer', { askId, choice: 'Approve' })).status, 409); assert.deepEqual(w.ran, ['echo hi > /tmp/out.txt']);
  w.close();
});

test('answering fast, while the engine is still winding down, ends that run first and then starts the new turn', async () => {
  // A polite-but-slow engine: it stays alive after the approval (no more calls), as if composing its closing sentence.
  const w = await world({ manager: { holdGraceMs: 10000 }, script: async (rec, { rpc, alive }) => { if (FOLLOW_UP.test(rec.prompt)) return; rec.first = await rpc('run_command', NEEDS_APPROVAL); while (alive()) await sleep(10); } });
  await w.ui('POST', '/chat/send', { text: 'go' }); const askId = await openCard(w); await until(() => w.runs[0]?.first);
  assert.equal(w.mgr.status.running, true, 'still alive inside the grace period');
  const r = await w.ui('POST', '/chat/answer', { askId, choice: 'Deny' }); assert.equal(r.body.delivered, true);
  await until(() => w.runs.length === 2); assert.equal(w.runs[0].cancelled, true); assert.match(w.runs[1].prompt, /\[The user denied your proposal/);
  assert.deepEqual(w.ran, []); w.close();
});

test('Stop works while paused: during the wind-down it cancels the run (shown as stopped); afterwards it clears the waiting mark; the card can still be answered', async () => {
  const w = await world({ manager: { holdGraceMs: 10000 }, script: async (rec, { rpc, alive }) => { if (FOLLOW_UP.test(rec.prompt)) return; rec.first = await rpc('run_command', NEEDS_APPROVAL); while (alive()) await sleep(10); } });
  await w.ui('POST', '/chat/send', { text: 'go' }); const askId = await openCard(w); await until(() => w.runs[0]?.first);
  assert.deepEqual((await w.ui('POST', '/chat/cancel')).body, { cancelled: true });
  await until(async () => !w.mgr.status.running); assert.equal(w.mgr.status.waiting, null); assert.equal(w.asks.checkPaused('claude'), null);
  assert.deepEqual((await w.events()).filter((e) => e.type === 'run.finished').map((e) => e.data.reason), ['cancelled']);
  // the card is still open and still works
  assert.equal(w.asks.open().length, 1); assert.equal((await w.ui('POST', '/chat/answer', { askId, choice: 'Approve' })).body.delivered, true); await until(() => w.runs.length === 2);
  w.close();

  // and once the run has already ended on its own, Stop still clears the pause
  const v = await world({ script: async (rec, { rpc }) => { rec.first = await rpc('run_command', NEEDS_APPROVAL); /* ends itself, like a well-behaved engine */ } });
  await v.ui('POST', '/chat/send', { text: 'go' }); await openCard(v); await until(async () => !v.mgr.status.running);
  assert.ok(v.mgr.status.waiting, 'waiting for the user'); assert.ok(v.asks.checkPaused('claude'));
  assert.deepEqual((await v.ui('POST', '/chat/cancel')).body, { cancelled: true }); assert.equal(v.mgr.status.waiting, null); assert.equal(v.asks.checkPaused('claude'), null);
  v.close();
});

test('a new message from the user while a card is waiting starts a new turn; the card stays open', async () => {
  const w = await world({ script: async (rec, { rpc }) => { if (rec.prompt === 'go') rec.first = await rpc('run_command', NEEDS_APPROVAL); else rec.second = await rpc('run_command', { device: 'neon', command: 'ls' }); } });
  await w.ui('POST', '/chat/send', { text: 'go' }); await openCard(w); await until(async () => !w.mgr.status.running);
  assert.equal((await w.ui('POST', '/chat/send', { text: 'never mind, what is on disk?' })).status, 202); await until(() => w.runs[1]?.second);
  assert.equal(w.runs[1].second, 'ran: ls', 'the new turn is not blocked by the old card'); assert.equal(w.asks.open().length, 1); assert.equal(w.mgr.status.waiting, null); w.close();
});

test('ask_user pauses the same way, for any engine', async () => {
  for (const [rid, user] of [['codex', 'codex'], ['opencode', 'opencode']]) {
    const w = await world({ rid, user, script: async (rec, { rpc, alive }) => {
      if (FOLLOW_UP.test(rec.prompt)) return;
      rec.first = await rpc('ask_user', { question: 'Which one?', options: ['a', 'b'] }); rec.shown = await rpc('show_diagram', { nodes: [{ id: 'x', label: 'X' }] }); rec.open = await rpc('open_workspace', { target: 'board' }); rec.ask2 = await rpc('ask_user', { question: 'And this?' });
      while (alive()) await sleep(10);
    } });
    await w.ui('POST', '/chat/send', { text: 'go', runner: rid }); const askId = await openCard(w); await until(() => w.runs[0]?.ask2);
    assert.match(w.runs[0].first, /^Asked/); for (const k of ['shown', 'open', 'ask2']) assert.match(w.runs[0][k], PAUSED, `${rid} ${k}`);
    assert.equal(w.asks.open().length, 1, 'no second card');
    await until(async () => !w.mgr.status.running);
    await w.ui('POST', '/chat/answer', { askId, choice: 'b' }); await until(() => w.runs.length === 2); assert.match(w.runs[1].prompt, /\[Answer to your question "Which one\?"\] b$/);
    w.close();
  }
});

test('the pause is per engine: another engine, and a card that was answered, are not blocked', async () => {
  const w = await world({ script: async () => {} });
  const a = await w.asks.buildApproval({ type: 'gateway_call', args: { tool: 'run_command', args: NEEDS_APPROVAL, caller: { user: 'claude', class: 'cloud' } } }, { user: 'claude', class: 'cloud' });
  assert.ok(w.asks.checkPaused('claude')); assert.equal(w.asks.checkPaused('codex'), null);
  assert.throws(() => w.asks.buildQuestion({ question: 'q' }, { user: 'claude', class: 'cloud' }), /Paused: waiting for the user/, 'a second card from the same engine is refused');
  await w.asks.answer(a.id, { choice: 'Deny' }, 'owner'); assert.equal(w.asks.checkPaused('claude'), null);
  w.close();
});
