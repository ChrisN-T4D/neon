// The pipeline in the main chat (core/pipeline/chat.mjs): /job and /fix, its cards as question cards answered by the
// job runner, typed words on a plan card as a change, the checklist row, and the end message. Then the same through HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const PLAN = { goal: 'Add greet(name)', repo: '/home/owner/demo', ship: { profile: 'demo' }, final_checks: [{ type: 'command', run: 'npm test' }],
  steps: [{ id: 's1', kind: 'code1', title: 'Add greet', spec: 'greet(name)', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test test/greet.test.js' }] }] };

function world(t, { publish: pub } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-chat-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], runs = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  let chat; let n = 0;
  const ports = {
    run: async ({ run, key }) => { let end; runs.push({ ...run, key, scope: keyring.resolve(key)?.pipeline, end: () => end({ ok: true }) }); return { done: new Promise((r) => { end = r; }) }; },
    card: async (c) => { const id = `pcard-${++n}`; chat.card({ ...c, id }); return id; },
    progress: (job, change) => chat.progress(job, change),
    worktree: { create: async (j) => ({ device: 'mainhost', root: `/home/owner/neon-jobs/${j.id}`, branch: `job/${j.id}` }), commit: async () => {}, discard: async () => {} },
    checks: async ({ checks }) => ({ results: checks.map((c) => ({ run: c.run, exit: 0, output: 'ok' })) }), diff: async ({ step }) => step.files.map((path) => ({ path, added: 1, removed: 0 })),
    ship: async () => ({ ok: true, text: 'Committed on branch job/x.' }),
  };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  const publish = pub ?? ((session, ev) => { events.push({ session, ...ev }); return ev; });
  chat = createPipelineChat({ publish, control, store });
  return { dir, events, runs, control, chat, store, last: (p) => runs.filter((r) => r.purpose === p).at(-1), of: (type) => events.filter((e) => e.type === type) };
}

test('/job in the chat: the message, a planning note, the plan card with roles and models, an answer that goes to the runner, the checklist, the end', async (t) => {
  const w = world(t);
  const id = await w.chat.command('job', 'add greet(name)', 'owner'); await w.control.settled(id);
  assert.deepEqual(w.of('message').map((e) => [e.actor.kind, e.data.role, e.data.text]), [['user', 'user', '/job add greet(name)'], ['system', 'assistant', `Job ${id.slice(4)}: planning with Orchestrator (Claude Code claude-opus-5-5). You'll get the plan to approve.`]]);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  const card = w.of('ask.question').at(-1);
  assert.equal(card.session, 'main'); assert.equal(card.actor.id, 'pipeline'); assert.equal(card.data.kind, 'question');
  assert.equal(card.data.question, `Plan for job ${id.slice(4)}: Add greet(name)`);
  assert.deepEqual(card.data.options, ['Approve', 'Approve, but ask before shipping', 'Cancel']);
  assert.match(card.data.details.join('\n'), /1\. Add greet — Coder \(Local model \(direct\) strata\), Code, one file; files: src\/greet.js; checks: node --test test\/greet.test.js, diff_scope; reviewed/);
  assert.match(card.data.details.join('\n'), /Then: npm test/); assert.match(card.data.details.at(-1), /To change the plan, type what should change/);
  await assert.rejects(w.chat.answer(card.data.askId, { choice: 'Ship it now' }, 'owner'), /not one of the choices/);
  assert.deepEqual(await w.chat.answer(card.data.askId, { choice: 'Approve' }, 'owner'), { ok: true, text: 'Approve' });
  await w.control.settled(id);
  assert.deepEqual(w.of('ask.answer').at(-1).data, { askId: card.data.askId, text: 'Approve', choice: 'Approve', outcome: 'answered' });
  assert.equal(w.control.get(id).state, 'executing');
  assert.deepEqual(w.of('plan.set').at(-1).data.steps, [{ text: `Job ${id.slice(4)}`, status: 'doing' }, { text: 'Add greet · Coder', status: 'doing' }, { text: 'Final checks and sign-off', status: 'todo' }]);
  await assert.rejects(w.chat.answer(card.data.askId, { choice: 'Approve' }, 'owner'), /no longer current/);
  await w.control.cancel(id, 'Cancelled by owner.'); await w.control.settled(id);
  assert.equal(w.of('message').at(-1).data.text, `Job ${id.slice(4)} was cancelled: Cancelled by owner.`);
});

test('typed words on a plan card send it back to the orchestrator as a change; the other cards take buttons only', async (t) => {
  const w = world(t);
  const id = await w.chat.command('job', 'add greet', 'owner'); await w.control.settled(id);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  const card = w.of('ask.question').at(-1);
  await w.chat.answer(card.data.askId, { text: 'Also handle a missing name' }, 'owner'); await w.control.settled(id);
  assert.equal(w.of('ask.answer').at(-1).data.text, 'Change: Also handle a missing name');
  assert.equal(w.control.get(id).state, 'planning'); assert.equal(w.last('plan').task.note, 'Also handle a missing name');
  await assert.rejects(w.chat.command('fix', '   ', 'owner'), /Say what to do: \/fix/);
  const fid = await w.chat.command('fix', 'header overflows on phones', 'owner'); await w.control.settled(fid);
  assert.match(w.of('message').at(-1).data.text, /Fix .*: sizing the change with Fixer \(OpenCode local\/strata\) before anything is edited/);
});

test('through HTTP: /job from the chat box starts a job; the card is answered on /chat/answer; an engine never sees either', async (t) => {
  const w = world(t, { publish: (s, ev) => srv.pipelineChat && ev }); // replaced below by the server's own publish
  const dir = w.dir, sent = [];
  const fakeChat = () => ({ status: { running: false, runners: [] }, send: async (text) => { sent.push(text); return { ok: true }; }, tick: async () => {}, listCommands: () => ({ neon: [], engines: {} }) });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' } }, chat: fakeChat, pipeline: { ...w.control.mcp, control: w.control, store: w.store } });
  w.chat.card = (c) => srv.pipelineChat.card(c); w.chat.progress = (j, c) => srv.pipelineChat.progress(j, c); // the runner's ports reach the server's chat face
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (path, b) => { const r = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: 'Bearer ui-1', 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const started = await post('/chat/send', { text: '/job add greet(name)' });
  assert.equal(started.status, 202); assert.equal(started.body.handled, 'pipeline');
  const id = started.body.job; await w.control.settled(id);
  assert.deepEqual(sent, [], 'no engine got the /job message');
  assert.equal((await post('/chat/send', { text: '/job' })).status, 400);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  const main = srv.store.since('main', 0), card = main.filter((e) => e.type === 'ask.question').at(-1);
  assert.ok(main.some((e) => e.type === 'message' && e.data.text === '/job add greet(name)'), 'the message is in the conversation');
  assert.ok(card, 'the plan card was published (it passed the event schema)');
  const ans = await post('/chat/answer', { askId: card.data.askId, choice: 'Approve' });
  assert.equal(ans.status, 200); assert.equal(ans.body.outcome, 'answered');
  await w.control.settled(id);
  assert.equal(w.control.get(id).state, 'executing');
  assert.ok(srv.store.since('main', 0).some((e) => e.type === 'plan.set'), 'the checklist row was published');
  assert.equal((await post('/chat/answer', { askId: card.data.askId, choice: 'Approve' })).status, 409);
});

test('a card answered elsewhere, or no longer needed, is closed in the chat too', async (t) => {
  const w = world(t);
  const id = await w.chat.command('job', 'add greet', 'owner'); await w.control.settled(id);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  const card = w.of('ask.question').at(-1).data.askId;
  await w.control.answer(id, card, 'approve'); w.chat.answered(card, 'approve', 'operator'); await w.control.settled(id);
  assert.deepEqual(w.of('ask.answer').at(-1).data, { askId: card, text: 'Approve', choice: 'Approve', outcome: 'answered' });
  const id2 = await w.chat.command('job', 'another', 'owner'); await w.control.settled(id2);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id2);
  const card2 = w.of('ask.question').at(-1).data.askId;
  await w.control.cancel(id2, 'Cancelled.'); await w.control.settled(id2);
  assert.deepEqual(w.of('ask.answer').at(-1).data, { askId: card2, text: 'No longer needed: the job ended.', outcome: 'answered' });
});
