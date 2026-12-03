// Passive intake (the owner, 2026-11-29): a System One decision model (decider-s1.mjs) reads each message; past the threshold the chat
// engine gets a private note and may ask; hand_off only puts up a card, and only the user's tap starts anything; what the user
// starts (or not) becomes a labelled example, so it learns over time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSystemOneDecider, stateOf } from '../core/pipeline/decider-s1.mjs';
import { createIntakeRouter, noteText, DEFAULT_THRESHOLD } from '../core/pipeline/intake-router.mjs';
import { createIntakeLabels } from '../core/pipeline/intake-labels.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await f()) return true; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out'); };
const answer = (pChat, choice = pChat >= 0.5 ? 'chat' : 'job', yes = 1 - pChat) => ({ model: 'ggml-org/Kev-4B-GGUF:Q8_0', answers: { route: { type: 'choice', choice, probabilities: { chat: pChat, brainstorm: 0, fix: (1 - pChat) / 2, job: (1 - pChat) / 2 }, confidence: 0.5 }, work: { type: 'noul', noul: yes } } });

test('the decision model client: one request, two questions, the context as text; work = 1 - P(chat)', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push([url, JSON.parse(init.body)]); return { ok: true, json: async () => answer(0.2, 'fix', 0.7) }; };
  const d = createSystemOneDecider({ url: 'http://192.168.1.10:8160/', fetchImpl });
  const r = await d.decide('the save button is misaligned on phones', { context: { you: 'deploy the editor', neon: 'Deployed.', gapMin: 40 } });
  assert.equal(sent[0][0], 'http://192.168.1.10:8160/v1/systemone');
  assert.deepEqual(Object.keys(sent[0][1].questions), ['route', 'work']);
  assert.equal(sent[0][1].questions.route.type, 'choice'); assert.equal(sent[0][1].questions.work.type, 'noul');
  assert.equal(sent[0][1].state, 'The user\'s newest message:\nthe save button is misaligned on phones\n\nJust before, for context only:\nThe user: deploy the editor\nNeon: Deployed.');
  assert.deepEqual([r.ok, r.decision.lane, r.decision.work, r.decision.workYes, r.model], [true, 'fix', 0.8, 0.7, 'ggml-org/Kev-4B-GGUF:Q8_0']);
  assert.equal(stateOf('hi', { hidden: true }), 'The user\'s newest message:\nhi', 'hidden context is never sent');
  const bad = createSystemOneDecider({ url: 'http://x', fetchImpl: async () => ({ ok: true, json: async () => ({ answers: {} }) }) });
  assert.match((await bad.decide('x')).error, /no usable answer/);
  assert.equal((await createSystemOneDecider({ url: 'http://x', fetchImpl: async () => ({ ok: false, status: 503 }) }).decide('x')).error, 'HTTP 503');
});

function world(t, { pChat = 0.2, delay = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'suggest-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], recorded = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  writeFileSync(join(dir, 'main.jsonl'), '');
  let chat;
  const ports = { run: async () => ({ done: new Promise(() => {}) }), card: async (c) => { const id = `pcard-${Math.random()}`; chat.card({ ...c, id }); return id; }, progress: (j, c) => chat.progress(j, c),
    worktree: { create: async (j) => ({ device: 'mainhost', root: `/x/${j.id}`, branch: `job/${j.id}` }), commit: async () => {}, discard: async () => {} }, checks: async () => ({ results: [] }), diff: async () => [], ship: async () => ({ ok: true }) };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  const publish = (s, ev) => { events.push(ev); return ev; };
  chat = createPipelineChat({ publish, control, store });
  let p = pChat;
  const decider = { url: 'http://192.168.1.10:8160', model: 'Kev-4B', decide: async () => { if (delay) await new Promise((r) => setTimeout(r, delay)); return { ok: true, ms: 800, decision: { lane: p >= 0.5 ? 'chat' : 'job', work: 1 - p, workYes: 1 - p } }; } };
  const intake = { shadow() {}, decide: async () => ({ ok: false }), record: (text, d, o) => recorded.push(o.acted) };
  const labels = createIntakeLabels({ chatLog: join(dir, 'main.jsonl'), file: join(dir, 'labels.json'), decide: decider.decide });
  let events2 = [];
  const router = createIntakeRouter({ file: join(dir, 'intake.json'), intake, decider, labels, control, cards: chat, recent: () => events2 });
  chat.setLaneStarter((lane, text, user, local) => router.start(lane, text, user, local)); chat.setOutcome((k, o) => router.outcome(k, o));
  return { dir, events, recorded, control, chat, router, labels, setP: (x) => { p = x; }, setRecent: (e) => { events2 = e; }, msgs: () => events.filter((e) => e.type === 'message').map((e) => e.data.text) };
}

test('suggest: no bar to switch on; a private note past the threshold, none below; a late answer rides on the next message', async (t) => {
  const w = world(t);
  assert.equal(await w.router.noteFor('build me a printer page'), null, 'shadow: no note');
  assert.equal(w.router.setMode('suggest', 'owner').mode, 'suggest', 'suggest needs no bar');
  assert.equal(w.router.status().threshold, DEFAULT_THRESHOLD);
  assert.equal(await w.router.noteFor('build me a printer page'), noteText('job'));
  assert.match(noteText('job'), /^\[Neon intake, private: .* may be something to build over several steps \(a job\)\. It is often wrong\. Only if you agree, and it isn't already under way .* call hand_off .*never mention it\.\]$/);
  w.setP(0.7);
  assert.equal(await w.router.noteFor('what time is it'), null);
  assert.deepEqual(w.recorded, ['note', 'chat'], 'each decision logged with what was done');
  w.router.setThreshold(0.25); w.setP(0.7);
  assert.equal(await w.router.noteFor('hmm'), noteText(null), 'P(work) 0.3 >= 0.25: a note, without a lane when the model says chat');
  assert.throws(() => w.router.setThreshold(0.99), (e) => e.status === 400);
  const slow = world(t, { pChat: 0.1, delay: 150 }); slow.router.setMode('suggest');
  assert.equal(await slow.router.noteFor('build a dashboard', { waitMs: 20 }), null, 'too slow: the chat does not wait');
  await new Promise((r) => setTimeout(r, 200));
  slow.setP(0.9);
  const next = await slow.router.noteFor('ok thanks', { waitMs: 500 });
  assert.equal(next, noteText('job', { earlier: true }), 'it rides on the next message, about the previous one');
  assert.equal(w.router.status().outcomes.notes, 2);
});

test('it learns: what you start becomes a labelled example; your own label wins; Not now and student chats never become labels', async (t) => {
  const w = world(t); w.router.setMode('suggest');
  w.setRecent([{ type: 'message', at: new Date(Date.now() - 60000).toISOString(), segment: 's', actor: { kind: 'user', id: 'owner' }, data: { role: 'user', text: 'deploy the editor' } }, { type: 'message', segment: 's', at: new Date().toISOString(), actor: { kind: 'agent', id: 'claude' }, data: { role: 'assistant', text: 'Deployed.' } }]);
  await w.router.noteFor('add a CSV export to the grades page');
  // the chat engine offered hand_off; the user taps Start
  const id = w.chat.handoffCard({ lane: 'job', request: 'Add a CSV export of grades to the Methods Market grades page, with tests.', by: 'the claude chat engine' });
  const card = w.events.find((e) => e.data?.askId === id);
  assert.deepEqual([card.data.question, card.data.options], ['Start this as a job?', ['Start it', 'Not now']]);
  assert.match(card.data.details.join(' '), /What: Add a CSV export.*Suggested by the claude chat engine\. Neon opens an isolated worktree in Herdr and lets the builder run; you approve before anything merges or ships\./);
  assert.equal(w.control.list().length, 0, 'nothing started yet');
  await w.chat.answer(id, { choice: 'Start it' }, 'owner');
  await until(() => w.control.list().length === 1);
  assert.equal(w.control.list()[0].request.text, 'Add a CSV export of grades to the Methods Market grades page, with tests.');
  await until(() => w.labels.get().fromOutcomes === 1);
  const learned = w.labels.get().items.find((i) => i.source === 'outcome');
  assert.deepEqual([learned.text, learned.label, learned.context.you], ['add a CSV export to the grades page', 'job', 'deploy the editor'], 'the user\'s own message, with what came before');
  assert.deepEqual(w.router.status().outcomes, { notes: 1, started: 1, startedAfterNote: 1, declined: 0 });
  // Not now: counted, never a label
  const id2 = w.chat.handoffCard({ lane: 'fix', request: 'Fix the misaligned save button on phones in the rental app.' });
  await w.chat.answer(id2, { choice: 'Not now' }, 'owner');
  assert.equal(w.router.status().outcomes.declined, 1); assert.equal(w.labels.get().fromOutcomes, 1);
  // a command the user typed themselves: those words are the example; a label they gave by hand wins
  w.router.outcome('started', { lane: 'fix', text: 'the header overflows on phones' });
  assert.equal(w.labels.get().items.find((i) => i.text === 'the header overflows on phones').label, 'fix');
  w.labels.label(w.labels.get().items.find((i) => i.text === 'the header overflows on phones').id, 'chat');
  w.router.outcome('started', { lane: 'job', text: 'the header overflows on phones' });
  assert.equal(w.labels.get().items.find((i) => i.text === 'the header overflows on phones').label, 'chat', 'the owner\'s label wins');
  w.router.outcome('started', { lane: 'job', text: 'grade Maya\'s essay with the rubric', local: true });
  assert.equal(w.labels.get().items.some((i) => i.text.includes('Maya')), false, 'never from a student or private chat');
  assert.equal(w.router.outcome('started', { lane: 'chat', text: 'x' }), null);
  // learned examples survive a re-pick, even mid-conversation
  await w.labels.sample({ size: 10 });
  assert.ok(w.labels.get().items.some((i) => i.text === 'add a CSV export to the grades page'));
});

test('the check shows notes at each threshold and suggests one once there are enough labels', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'suggest-check-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'main.jsonl'), '');
  const P = {}; const decide = async (text) => ({ ok: true, ms: 5, decision: { lane: 'chat', work: P[text], workYes: P[text] } });
  const L = createIntakeLabels({ chatLog: join(dir, 'main.jsonl'), file: join(dir, 'l.json'), decide });
  for (let i = 0; i < 30; i += 1) { const work = i < 15, text = `made-up message ${i}`; P[text] = work ? (i < 12 ? 0.8 : 0.35) : (i < 27 ? 0.1 : 0.6); L.addOutcome({ text, label: work ? 'job' : 'fix' }); }
  for (const it of L.get().items.slice(15)) L.label(it.id, 'chat');
  L.check(); await until(() => !L.get().check.running);
  const r = L.get().results;
  assert.deepEqual(r.notes['0.5'], { notes: 15, right: 12, caught: 12, work: 15, chat: 3 });
  assert.deepEqual(r.notes['0.3'], { notes: 18, right: 15, caught: 15, work: 15, chat: 3 });
  assert.equal(r.suggestedThreshold, 0.35, 'the best balance of right notes and work caught');
});

test('through HTTP: the chat engine is handed the note privately; hand_off is a card for the main chat only; /job teaches it', async (t) => {
  const w = world(t); w.router.setMode('suggest');
  const sent = [];
  const fakeChat = () => ({ status: { running: false, runners: [] }, isStudent: false, send: async (text, o) => { sent.push([text, o.note ?? null]); return { ok: true }; }, cancel: () => true, tick: async () => {}, listCommands: () => ({ neon: [], engines: {} }) });
  const store = createPipelineStore({ file: join(w.dir, 'p2.json') });
  const srv = createSessionServer({ dir: w.dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, eng: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, doc: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell', docSession: 'doc:x' } },
    chat: fakeChat, pipeline: { ...w.control.mcp, control: w.control, store, intake: { shadow() {}, decide: async () => ({ ok: false }), record() {} }, decider: { url: 'http://d', decide: async () => ({ ok: true, ms: 1, decision: { lane: 'job', work: 0.9 } }) }, intakeLabels: w.labels, intakeModeFile: join(w.dir, 'intake.json') } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, path, b) => { const r = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  assert.equal((await call('ui-1', '/chat/send', { text: 'build a printer dashboard' })).status, 202);
  assert.equal(sent[0][0], 'build a printer dashboard'); assert.equal(sent[0][1], noteText('job'), 'the engine gets the note; the message itself is unchanged');
  await call('ui-1', '/chat/send', { text: '/chat just this' });
  assert.deepEqual(sent[1], ['just this', null], '/chat skips the decision model');
  const tools = async (tok) => (await call(tok, '/mcp/shell', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools.map((x) => x.name);
  assert.ok((await tools('eng')).includes('hand_off')); assert.equal((await tools('doc')).includes('hand_off'), false, 'not in a document chat');
  const use = (tok, args) => call(tok, '/mcp/shell', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hand_off', arguments: args } });
  assert.match((await use('eng', { lane: 'job', request: 'too short' })).body.result.content[0].text, /20 to 4000 characters/);
  const ok = await use('eng', { lane: 'brainstorm', request: 'Think through how the dog door camera could tag which dog went out.' });
  assert.equal(ok.body.result.isError, false); assert.match(ok.body.result.content[0].text, /Only their tap on Start begins it/);
  assert.equal(w.control.list().length, 0, 'hand_off itself starts nothing');
  await call('ui-1', '/chat/send', { text: '/job add a CSV export of grades with tests' });
  await until(() => w.labels.get().items.some((i) => i.text === 'add a CSV export of grades with tests'));
});
