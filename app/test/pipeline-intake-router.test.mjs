// Live intake (core/pipeline/intake-router.mjs): shadow until switched on, and live only past the bar (enforced on the
// server); live acts on the decider's answer (a sure job/fix/brainstorm stops the reply and starts it; an unsure one gets a
// lane card; chat does nothing); student data starts lanes local-only; and through /chat/send, `/chat <message>` and messages
// with files never reach the decider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIntakeRouter, meetsBar, BAR } from '../core/pipeline/intake-router.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await f()) return true; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out'); };
const GOOD = { valid: 40, right: 37, chatToWork: 0 };

function world(t, { results = GOOD, publish: pub = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'intake-router-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], shadowed = [], decided = [], recorded = [], started = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  let chat;
  const ports = { run: async () => ({ done: new Promise(() => {}) }), card: async (c) => { const id = `pcard-${started.length}-${Math.random()}`; chat.card({ ...c, id }); return id; }, progress: (j, c) => chat.progress(j, c),
    worktree: { create: async (j) => ({ device: 'mainhost', root: `/x/${j.id}`, branch: `job/${j.id}` }), commit: async () => {}, discard: async () => {} }, checks: async () => ({ results: [] }), diff: async () => [], ship: async () => ({ ok: true }) };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  const publish = pub ?? ((s, ev) => { events.push(ev); return ev; });
  chat = createPipelineChat({ publish, control, store });
  let answer = null;
  const intake = { shadow: (text) => { shadowed.push(text); return true; }, decide: async (text) => { decided.push(text); return answer ? answer(text) : { ok: false, error: 'no', ms: 1 }; }, record: (text, d, o) => recorded.push([text, o.acted]) };
  let lab = results;
  const labels = { get: () => ({ results: lab }) };
  let bsActive = null;
  const brainstorm = { active: () => bsActive, start: async (text, user, o) => { started.push(['brainstorm', text, o]); return 'job-bs'; } };
  const file = join(dir, 'intake.json');
  const router = createIntakeRouter({ file, intake, labels, control, brainstorm, cards: chat });
  chat.setLaneStarter((lane, text, user, local) => router.start(lane, text, user, local));
  const say = (lane, confidence = 0.9) => { answer = () => ({ ok: true, decision: { lane, consult: null, build: false, confidence, why: `looks like ${lane}` }, ms: 1500 }); };
  return { dir, file, events, shadowed, decided, recorded, started, control, chat, router, intake, labels, store, keyring, say, setResults: (r) => { lab = r; }, setBrainstorm: (x) => { bsActive = x; },
    msgs: () => events.filter((e) => e.type === 'message').map((e) => e.data.text), jobs: () => control.list().map((j) => [j.lane, j.request.text, j.local]) };
}

test('the bar for going live', () => {
  assert.deepEqual(BAR, { agree: 0.9, chatToWork: 0, minChecked: 30 });
  assert.match(meetsBar(null).why, /Run a check/);
  assert.match(meetsBar({ valid: 20, right: 20, chatToWork: 0 }).why, /at least 30/);
  assert.match(meetsBar({ valid: 40, right: 34, chatToWork: 0 }).why, /85%; the bar is 90%/);
  assert.match(meetsBar({ valid: 40, right: 39, chatToWork: 1 }).why, /turned 1 chat message into work/);
  assert.deepEqual(meetsBar(GOOD), { ok: true, why: 'It agrees with you on 93% of 40 and turned no chat into work.' });
});

test('shadow until switched on; live only past the bar, kept on disk; shadow any time', async (t) => {
  const w = world(t, { results: { valid: 40, right: 30, chatToWork: 0 } });
  assert.equal(w.router.status().mode, 'shadow');
  assert.throws(() => w.router.setMode('live', 'owner'), (e) => e.status === 409 && /Not yet: It agrees with you on 75%/.test(e.message));
  assert.throws(() => w.router.setMode('loud'), (e) => e.status === 400);
  assert.deepEqual(await w.router.handle('build me a printer page', { user: 'owner' }), { acted: 'shadow' });
  assert.deepEqual([w.shadowed, w.decided], [['build me a printer page'], []]);
  await w.router.handle('hi', { localRunner: true }); assert.equal(w.shadowed.length, 1, 'shadow skips a local chat (the one slot)');
  w.setResults(GOOD);
  assert.equal(w.router.setMode('live', 'owner').mode, 'live');
  const again = createIntakeRouter({ file: w.file, intake: w.intake, labels: w.labels, control: w.control, cards: w.chat });
  assert.deepEqual([again.status().mode, again.status().setBy], ['live', 'owner']);
  w.setResults({ valid: 40, right: 10, chatToWork: 3 });
  assert.equal(w.router.setMode('shadow', 'owner').mode, 'shadow', 'back to shadow needs no bar');
});

test('live: a sure job stops the reply and starts; unsure gets the lane card; chat and failures do nothing', async (t) => {
  const w = world(t); w.router.setMode('live', 'owner');
  let cancels = 0; const cancel = async () => { cancels += 1; };
  w.say('job', 0.92);
  assert.deepEqual(await w.router.handle('build a printer dashboard with alerts', { user: 'owner', cancel }), { acted: 'job' });
  assert.equal(cancels, 1);
  assert.deepEqual(w.jobs(), [['job', 'build a printer dashboard with alerts', false]]);
  assert.match(w.msgs().find((m) => m.startsWith('That reads like')), /^That reads like a job, so I stopped the chat reply and started it\./);
  assert.equal(w.msgs().filter((m) => m.includes('build a printer dashboard')).length, 0, 'the message is not shown again');

  w.say('fix', 0.5);
  assert.deepEqual(await w.router.handle('the save button looks off', { user: 'owner', cancel }), { acted: 'card' });
  assert.equal(cancels, 1, 'an unsure answer leaves the reply alone');
  const card = w.events.filter((e) => e.type === 'ask.question').at(-1);
  assert.deepEqual(card.data.options, ['Make it a job', 'Quick fix', 'Brainstorm it', 'Just chat']);
  assert.match(card.data.details.join(' '), /Your message: the save button looks off.*leans to a quick fix, but isn't sure/);
  await w.chat.answer(card.data.askId, { choice: 'Quick fix' }, 'owner');
  await until(() => w.jobs().length === 2);
  assert.deepEqual(w.jobs()[1], ['fix', 'the save button looks off', false]);
  await assert.rejects(w.chat.answer(card.data.askId, { choice: 'Quick fix' }, 'owner'), (e) => e.status === 409, 'answered once');

  w.say('ask', 0.3);
  await w.router.handle('hmm what about that', { user: 'owner', cancel });
  const card2 = w.events.filter((e) => e.type === 'ask.question').at(-1);
  assert.match(card2.data.details.join(' '), /The decider isn't sure\./);
  await w.chat.answer(card2.data.askId, { choice: 'Just chat' }, 'owner');
  assert.equal(w.jobs().length, 2, 'just chat starts nothing');

  w.say('chat', 0.99);
  assert.deepEqual(await w.router.handle('what time is it', { cancel }), { acted: 'chat' });
  w.say('job', 0.69);
  assert.deepEqual(await w.router.handle('maybe a job', { cancel }), { acted: 'card' }, 'below the confidence line it asks');
  const before = w.events.length;
  w.intake.decide = async () => ({ ok: false, error: 'timed out', ms: 60000 });
  assert.deepEqual(await w.router.handle('anything', { cancel }), { acted: 'none' });
  assert.equal(w.events.length, before); assert.equal(cancels, 1);
  assert.deepEqual(w.recorded.map((r) => r[1]), ['job', 'card', 'card', 'chat', 'card', 'none'], 'every live decision is logged with what was done');
});

test('live: a brainstorm hands the message to the thinker (unless one is open); student data stays local', async (t) => {
  const w = world(t); w.router.setMode('live', 'owner');
  w.say('brainstorm', 0.95);
  await w.router.handle('ideas for the garden sensors', { user: 'owner', local: false });
  assert.deepEqual(w.started[0], ['brainstorm', 'ideas for the garden sensors', { local: false, echo: false }]);
  w.setBrainstorm('job-open');
  assert.deepEqual(await w.router.handle('more garden ideas', { user: 'owner' }), { acted: 'card' }, 'a thread is already open');
  w.say('job', 0.95);
  await w.router.handle('build a grading helper for my class', { user: 'owner', local: true });
  assert.deepEqual(w.jobs().at(-1), ['job', 'build a grading helper for my class', true]);
  assert.equal(w.events.filter((e) => e.type === 'message').at(-2).dataClass, 'student', 'the note about it is marked student data');
  w.say('fix', 0.4);
  await w.router.handle('tweak the rubric for Maya', { user: 'owner', local: true });
  assert.equal(w.events.filter((e) => e.type === 'ask.question').at(-1).dataClass, 'student');
});

test('through HTTP: the mode for the owner only; /chat/send routes live; /chat <message> and files skip the decider', async (t) => {
  let srv;
  const w = world(t, { publish: (s, ev) => ev });
  const sent = []; let cancels = 0;
  const fakeChat = () => ({ status: { running: false, runners: [] }, isStudent: false, send: async (text) => { sent.push(text); return { ok: true }; }, cancel: () => { cancels += 1; return true; }, tick: async () => {}, listCommands: () => ({ neon: [], engines: {} }) });
  srv = createSessionServer({ dir: w.dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, op: { user: 'operator', kind: 'operator', scope: 'pipeline' } }, chat: fakeChat,
    pipeline: { ...w.control.mcp, control: w.control, store: w.store, intake: w.intake, intakeLabels: w.labels, intakeModeFile: join(w.dir, 'mode.json') } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json() }; };
  assert.equal((await call('ui-1', 'GET', '/pipeline/intake/mode')).body.mode, 'shadow');
  assert.equal((await call('op', 'GET', '/pipeline/intake/mode')).status, 403);
  w.setResults({ valid: 10, right: 10, chatToWork: 0 });
  assert.equal((await call('ui-1', 'PUT', '/pipeline/intake/mode', { mode: 'live' })).status, 409);
  w.setResults(GOOD);
  assert.equal((await call('ui-1', 'PUT', '/pipeline/intake/mode', { mode: 'live' })).body.mode, 'live');
  assert.ok(existsSync(join(w.dir, 'mode.json')));
  w.say('job', 0.9);
  await call('ui-1', 'POST', '/chat/send', { text: 'build me a printer dashboard' });
  await until(() => w.control.list().length === 1);
  assert.deepEqual([sent, cancels, w.control.list()[0].request.text], [['build me a printer dashboard'], 1, 'build me a printer dashboard']);
  await call('ui-1', 'POST', '/chat/send', { text: '/chat build me another one' });
  await call('ui-1', 'POST', '/chat/send', { text: 'look at this', attachments: ['a1'] });
  assert.deepEqual(sent.slice(1), ['build me another one', 'look at this'], '/chat sends the message itself');
  assert.equal(w.decided.length, 1, 'neither reached the decider');
});

test('a student-data job\'s cards, checklist and messages are all marked student, so a cloud chat never gets them as context', async (t) => {
  const w = world(t);
  const PLAN = { goal: 'Grade helper for Maya\'s class', repo: '/home/owner/demo', ship: { profile: 'demo' }, steps: [{ id: 's1', kind: 'docs', title: 'Rubric notes for Maya', spec: 's', files: ['README.md'], checks: [{ type: 'nonempty' }] }] };
  const id = await w.control.start({ lane: 'job', request: { text: 'x', from: 'owner' }, plan: PLAN, local: true }); await w.control.settled(id);
  const card = w.events.filter((e) => e.type === 'ask.question').at(-1);
  assert.equal(card.dataClass, 'student');
  await w.chat.answer(card.data.askId, { choice: 'Approve' }, 'owner'); await w.control.settled(id);
  const mine = w.events.filter((e) => ['message', 'plan.set', 'ask.question', 'ask.answer'].includes(e.type));
  assert.ok(mine.length >= 3 && mine.every((e) => e.dataClass === 'student'), mine.map((e) => `${e.type}:${e.dataClass}`).join(' '));
  const n = await w.control.start({ lane: 'job', request: { text: 'y', from: 'owner' }, plan: { ...PLAN, goal: 'Printer page' } }); await w.control.settled(n);
  assert.equal(w.events.filter((e) => e.type === 'ask.question').at(-1).dataClass, 'normal', 'an ordinary job stays normal');
});

test('a message that carries on the conversation is never routed or even asked about; a starter gets its context', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'intake-cont-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now(), at = (minAgo) => new Date(now - minAgo * 60000).toISOString();
  const ev = (minAgo, role, text, seg = 's1') => ({ type: 'message', at: at(minAgo), segment: seg, actor: role === 'user' ? { kind: 'user', id: 'owner' } : { kind: 'agent', id: 'codex' }, data: { role, text } });
  let events = [];
  const shadowed = [], decided = [];
  const intake = { shadow: (text, o) => shadowed.push([text, o.context]), decide: async (text, o) => { decided.push([text, o.context]); return { ok: true, decision: { lane: 'chat', consult: null, build: false, confidence: 1, why: 'x' }, ms: 1 }; }, record() {} };
  const r = createIntakeRouter({ file: join(dir, 'm.json'), intake, labels: { get: () => ({ results: GOOD }) }, control: {}, cards: { note() {}, laneCard() {} }, recent: () => events });
  events = [ev(5, 'user', 'deploy the editor'), ev(4, 'assistant', 'Deployed. Push too?'), ev(0, 'user', 'yes push it')];
  assert.deepEqual(await r.handle('yes push it'), { acted: 'continuation' });
  assert.deepEqual([shadowed, decided], [[], []], 'shadow does not even log it');
  events = [ev(45, 'user', 'deploy the editor'), ev(44, 'assistant', 'Deployed.'), ev(0, 'user', 'build a printer page')];
  await r.handle('build a printer page');
  assert.deepEqual(shadowed, [['build a printer page', { you: 'deploy the editor', neon: 'Deployed.', gapMin: 45, newSegment: false }]]);
  r.setMode('live', 'owner');
  events = [ev(3, 'user', 'deploy the editor'), ev(2, 'assistant', 'Deployed.'), ev(0, 'user', 'and the next one', 's2')];
  assert.deepEqual(await r.handle('and the next one'), { acted: 'chat' }, 'first after /new counts as a starter');
  assert.equal(decided[0][1].newSegment, true);
  events = [ev(3, 'user', 'deploy the editor'), ev(2, 'assistant', 'Deployed.')]; // the chat hasn't stored the new message yet
  assert.deepEqual(await r.handle('push'), { acted: 'continuation' }, 'still judged against the previous message');
});
