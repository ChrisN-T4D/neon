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

function world(t, { publish: pub, ports: over = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-chat-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], runs = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  let chat; let n = 0;
  const ports = {
    run: async ({ run, key }) => { let end; runs.push({ ...run, key, scope: keyring.resolve(key)?.pipeline, end: () => end({ ok: true }) }); return { done: new Promise((r) => { end = r; }) }; },
    card: async (c) => { const id = `pcard-${++n}`; chat.card({ ...c, id }); return id; },
    progress: (job, change) => chat.progress(job, change),
    worktree: { create: async (j) => ({ device: 'host', root: `/home/owner/neon-jobs/${j.id}`, branch: `job/${j.id}` }), commit: async () => {}, discard: async () => {} },
    checks: async ({ checks }) => ({ results: checks.map((c) => ({ run: c.run, exit: 0, output: 'ok' })) }), diff: async ({ step }) => step.files.map((path) => ({ path, added: 1, removed: 0 })),
    ship: async () => ({ ok: true, text: 'Committed on branch job/x.' }),
    ...over,
  };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  const publish = pub ?? ((session, ev) => { events.push({ session, ...ev }); return ev; });
  chat = createPipelineChat({ publish, control, store });
  return { dir, events, runs, control, chat, store, last: (p) => runs.filter((r) => r.purpose === p).at(-1), of: (type) => events.filter((e) => e.type === type) };
}

test('/job in the chat: the message, a planning note, the plan card with roles and models, an answer that goes to the runner, the checklist, the end', async (t) => {
  const w = world(t);
  const id = await w.chat.command('job', 'add greet(name)', 'owner'); await w.control.settled(id);
  assert.deepEqual(w.of('message').map((e) => [e.actor.kind, e.data.role, e.data.text]), [['user', 'user', '/job add greet(name)'], ['system', 'assistant', `Job ${id.slice(4)}: planning with Orchestrator (Claude Code claude-sonnet-5-5). You'll get the plan to approve.`]]);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  const card = w.of('ask.question').at(-1);
  assert.equal(card.session, 'main'); assert.equal(card.actor.id, 'pipeline'); assert.equal(card.data.kind, 'question');
  assert.equal(card.data.question, `Plan for job ${id.slice(4)}: Add greet(name)`);
  assert.deepEqual(card.data.options, ['Approve', 'Approve, but ask before shipping', 'Cancel']);
  assert.match(card.data.details.join('\n'), /1\. Add greet — Coder \(Local model \(direct\) strata:low\), Code, one file; files: src\/greet.js; checks: node --test test\/greet.test.js, diff_scope; reviewed/);
  assert.match(card.data.details.join('\n'), /Done means: npm test/); assert.match(card.data.details.at(-1), /^Approving lets Neon adjust the steps as the job goes.*changing what "done" means, asks you again\. To change the plan now, type what should change\.$/);
  await assert.rejects(w.chat.answer(card.data.askId, { choice: 'Ship it now' }, 'owner'), /not one of the choices/);
  assert.deepEqual(await w.chat.answer(card.data.askId, { choice: 'Approve' }, 'owner'), { ok: true, text: 'Approve' });
  await w.control.settled(id);
  assert.deepEqual(w.of('ask.answer').at(-1).data, { askId: card.data.askId, text: 'Approve', choice: 'Approve', outcome: 'answered' });
  // Every job: the permissions card comes next, and nothing runs until it is approved.
  assert.equal(w.control.get(id).state, 'awaiting_permissions_card'); assert.equal(w.last('work'), undefined);
  const perm = w.of('ask.question').at(-1);
  assert.equal(perm.data.question, `Permissions for job ${id.slice(4)}: Add greet(name). It needs:`);
  assert.deepEqual(perm.data.options, ['Approve and start', 'Change the plan', 'Cancel the job']);
  assert.match(perm.data.details.join('\n'), /Nothing special: no protected file names, and no credentials/);
  assert.match(perm.data.details.at(-1), /^Keys, \.env files, \.ssh and credential stores stay walled whatever this card says\./);
  assert.deepEqual(await w.chat.answer(perm.data.askId, { choice: 'Approve and start' }, 'owner'), { ok: true, text: 'Approve and start' });
  await w.control.settled(id);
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
  const perm = srv.store.since('main', 0).filter((e) => e.type === 'ask.question').at(-1);
  assert.equal(w.control.get(id).state, 'awaiting_permissions_card'); assert.equal(perm.data.options[0], 'Approve and start', 'the permissions card passed the event schema too');
  assert.equal((await post('/chat/answer', { askId: perm.data.askId, choice: 'Approve and start' })).status, 200); await w.control.settled(id);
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

test('a stuck job\'s card: Retry, Re-plan or Cancel; typed words re-plan it; the same error straight back has no Retry; a quick fix\'s re-plan makes it a job', async (t) => {
  const w = world(t, { ports: { worktree: { create: async () => { throw new Error('/x/sso is not the top folder of a git repository (that is /x)'); }, commit: async () => {}, discard: async () => {} } } });
  const id = await w.chat.command('job', 'add greet', 'owner'); await w.control.settled(id);
  const plan = async () => { await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id); };
  const tap = async (choice, text) => { await w.chat.answer(w.of('ask.question').at(-1).data.askId, choice ? { choice } : { text }, 'owner'); await w.control.settled(id); };
  await plan(); await tap('Approve'); await tap('Approve and start');
  // Neon re-planned on its own and says so; the new plan card says why.
  assert.match(w.of('message').at(-1).data.text, /re-planning with Orchestrator .* because Neon couldn't make the job's working copy .*\(Neon did this on its own: retrying would fail the same way\)/);
  await plan();
  assert.match(w.of('ask.question').at(-1).data.details[0], /^New plan because: Neon couldn't make the job's working copy/);
  await tap('Approve'); await tap('Approve and start');
  let card = w.of('ask.question').at(-1).data;
  assert.match(card.question, /^Job .* is stuck: Neon couldn't make the job's working copy/);
  assert.deepEqual(card.options, ['Retry', 'Re-plan around it', 'Cancel the job']);
  await tap('Retry');
  card = w.of('ask.question').at(-1).data;
  assert.deepEqual(card.options, ['Re-plan around it', 'Cancel the job']); assert.match(card.details[0], /Retry gave the same error straight away, so it's off/);
  await assert.rejects(w.chat.answer(card.askId, { choice: 'Retry' }, 'owner'), /not one of the choices/);
  await tap(null, 'Use the top folder of the repo.');
  assert.equal(w.of('ask.answer').at(-1).data.text, 'Re-plan: Use the top folder of the repo.');
  assert.equal(w.control.get(id).state, 'planning'); assert.equal(w.last('plan').task.note, 'Use the top folder of the repo.');
  // A quick fix's blocked card names its re-plan for what it does.
  const fix = { id: 'job-f', lane: 'fix', local: false, request: { text: 'x' } };
  w.chat.card({ id: 'pcard-fx', job: fix, kind: 'blocked', data: { reason: 'boom', lane: 'fix' }, choices: ['retry', 'replan', 'cancel'] });
  assert.deepEqual(w.of('ask.question').at(-1).data.options, ['Retry', 'Make it a job', 'Cancel the job']);
});

test('a re-plan asked from the chat closes the stuck card with why', async (t) => {
  const w = world(t, { ports: { worktree: { create: async () => { throw new Error('no repo'); }, commit: async () => {}, discard: async () => {} } } });
  const id = await w.chat.command('job', 'add greet', 'owner'); await w.control.settled(id);
  for (let i = 0; i < 2; i++) { await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id); await w.chat.answer(w.of('ask.question').at(-1).data.askId, { choice: 'Approve' }, 'owner'); await w.control.settled(id); await w.chat.answer(w.of('ask.question').at(-1).data.askId, { choice: 'Approve and start' }, 'owner'); await w.control.settled(id); }
  const askId = w.of('ask.question').at(-1).data.askId;
  await w.control.replan(id, { note: 'Use /x', by: 'chat' }); await w.control.settled(id);
  const closed = w.of('ask.answer').find((e) => e.data.askId === askId);
  assert.match(closed.data.text, /^Re-planning, asked in the chat: Use \/x/);
  await assert.rejects(w.chat.answer(askId, { choice: 'Retry' }, 'owner'), /no longer current/);
});

test('through HTTP: the pipeline\'s chat lines carry the open segment, each turn gets a private note on the jobs, and the engine has pipeline_jobs', async (t) => {
  const w = world(t, { publish: (s, ev) => ev, ports: { worktree: { create: async () => { throw new Error('/x/sso is not the top folder of a git repository (that is /x)'); }, commit: async () => {}, discard: async () => {} } } });
  const sent = [];
  const fakeChat = () => ({ seg: { id: 'seg-open' }, status: { running: false, runners: [] }, send: async (text, opts) => { sent.push({ text, note: opts.note ?? null }); return { ok: true }; }, tick: async () => {}, listCommands: () => ({ neon: [], engines: {} }) });
  const srv = createSessionServer({ dir: w.dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, 'eng-tok': { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } }, chat: fakeChat, pipeline: { ...w.control.mcp, control: w.control, store: w.store } });
  w.chat.card = (c) => srv.pipelineChat.card(c); w.chat.progress = (j, c) => srv.pipelineChat.progress(j, c);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (path, b, tok = 'ui-1') => { const r = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const rpc = async (method, params) => (await post('/mcp/shell', { jsonrpc: '2.0', id: 1, method, params }, 'eng-tok')).body.result;
  await post('/chat/send', { text: 'hello' });
  assert.equal(sent[0].note, null, 'no jobs, no note');
  const id = (await post('/chat/send', { text: '/job add greet(name)' })).body.job; await w.control.settled(id);
  for (let i = 0; i < 2; i++) { await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id); await post('/chat/answer', { askId: srv.store.since('main', 0).filter((e) => e.type === 'ask.question').at(-1).data.askId, choice: 'Approve' }); await w.control.settled(id); await post('/chat/answer', { askId: srv.store.since('main', 0).filter((e) => e.type === 'ask.question').at(-1).data.askId, choice: 'Approve and start' }); await w.control.settled(id); }
  assert.equal(w.control.get(id).state, 'blocked');
  const lines = srv.store.since('main', 0).filter((e) => e.type === 'message' && e.actor.id === 'pipeline');
  assert.ok(lines.length >= 2 && lines.every((e) => e.segment === 'seg-open'), 'the pipeline\'s lines are in the chat\'s segment, so the next turn\'s catch-up has them');
  await post('/chat/send', { text: 'it stopped, adjust it' });
  assert.match(sent.at(-1).note, new RegExp(`Job ${id.slice(4)} "Add greet\\(name\\)": stuck, waiting on a card`));
  assert.ok((await rpc('tools/list', {})).tools.some((x) => x.name === 'pipeline_jobs'));
  const got = await rpc('tools/call', { name: 'pipeline_jobs', arguments: { action: 'get', job: id.slice(4) } });
  assert.equal(got.isError, false); assert.match(got.content[0].text, /"stuckBecause": "Neon couldn't make the job's working copy/);
  const re = await rpc('tools/call', { name: 'pipeline_jobs', arguments: { action: 'replan', job: id, note: 'Use /x and sso/ paths.' } });
  assert.equal(re.isError, false); await w.control.settled(id);
  assert.equal(w.control.get(id).state, 'planning'); assert.equal(w.last('plan').task.note, 'Use /x and sso/ paths.');
});

test('the chat says when a job goes local because of student data; a card after a Retry that ended the same way says so', async (t) => {
  const w = world(t);
  const job = { id: 'job-g2', lane: 'job', local: true, request: { text: 'x' } };
  w.chat.progress(job, { type: 'went-local', repo: '/home/owner/batch-grader' });
  const m = w.of('message').at(-1);
  assert.match(m.data.text, /^Job g2 works in \/home\/owner\/batch-grader, which is behind the student-data wall, so it now runs on local models only/);
  assert.equal(m.dataClass, 'student', 'a local job\'s lines stay out of cloud engines\' catch-up');
  w.chat.card({ id: 'pcard-r2', job: { ...job, local: false }, kind: 'blocked', data: { reason: 'The re-plan of step s1 failed', repeat: 1, after: 'retry', lane: 'job' }, choices: ['replan', 'cancel'] });
  const c = w.of('ask.question').at(-1).data;
  assert.deepEqual(c.options, ['Adjust the plan', 'Cancel the job'], 'a job with a plan adjusts it'); assert.equal(c.details[0], 'Retry already ran this again and it ended the same way, so it\'s off.');
  w.chat.card({ id: 'pcard-q', job: { ...job, local: false }, kind: 'blocked', data: { reason: 'Orchestrator is out of quota. Retry once it resets.', transient: true, lane: 'job' }, choices: ['retry', 'cancel'] });
  const q = w.of('ask.question').at(-1).data;
  assert.deepEqual(q.options, ['Retry', 'Cancel the job'], 'a quota card offers Retry or Cancel, never Adjust the plan');
  assert.equal(q.details[0], 'Retry picks it up where it stopped once the quota resets.');
});

test('a Herdr job\'s card and end message lead with the builder\'s plain summary and say what is still open', async () => {
  const events = [], answers = [];
  const report = { summary: 'The chip is fixed; the phone layout is untouched.', asked: [{ item: 'Fix the chip', status: 'done', note: '' }, { item: 'Check it on a phone', status: 'not_done', note: 'no phone access' }], checks: ['npm test passed'], you_do: ['Open it on your phone'] };
  const job = { id: 'job-abc', lane: 'job', backend: 'herdr', state: 'awaiting_ship_card', local: false, steps: [], request: { text: 'x' }, card: { id: 'pcard-1' }, report, unfinished: { reported: true, open: 1, total: 2 } };
  const chat = createPipelineChat({ publish: (session, ev) => { events.push(ev); return ev; }, control: { get: () => job, answer: async (...a) => { answers.push(a); } }, store: { at: () => null, get: () => ({ config: { roles: {} } }) } });
  const data = { backend: 'herdr', repo: '/home/owner/demo', branch: 'job/abc', files: [{ path: 'web/chip.js', added: 4, removed: 1 }], commits: ['abc Fix'], dirtyCount: 0, hasChanges: true, report, unfinished: job.unfinished, note: '', screen: '', shipText: 'Merge into main.' };
  chat.card({ id: 'pcard-1', job, kind: 'ship', data, choices: ['finish', 'ship', 'skip_ship', 'cancel'] });
  const card = events.at(-1).data;
  assert.equal(card.question, 'Job abc is NOT finished: 1 of 2 parts of your request are still open. Ship what there is?');
  assert.deepEqual(card.options, ['Send back to finish', 'Merge & ship anyway', 'Merge only anyway: no push or deploy', 'Discard']);
  assert.deepEqual(card.details.slice(0, 5), [report.summary, 'Still open: Check it on a phone (not done: no phone access)', 'Done: Fix the chip', 'You still need to: Open it on your phone', 'Checked: npm test passed']);
  assert.ok(card.details.includes('Changes: 1 file (+4 −1), 1 commit'));
  assert.doesNotMatch(card.details.join('\n'), /web\/chip\.js/, 'no file list');
  await chat.answer('pcard-1', { choice: 'Send back to finish' }, 'owner');
  assert.deepEqual(answers.at(-1).slice(0, 3), ['job-abc', 'pcard-1', 'finish']);
  chat.progress({ ...job, state: 'done', card: null, outcome: { text: 'NOT FINISHED (1 of 2 parts of the request still open). Merged.' } }, { type: 'state', from: 'shipping', to: 'done' });
  assert.deepEqual(events.findLast((e) => e.type === 'plan.set').data.steps, [{ text: 'Job abc · not finished', status: 'todo' }]);
  const end = events.at(-1).data.text;
  assert.match(end, /^Job abc ended: NOT FINISHED \(1 of 2 parts of the request still open\)\. Merged\.\n\nThe chip is fixed/);
  assert.match(end, /Still open: Check it on a phone/);

  const clean = { ...report, asked: [report.asked[0]], you_do: [] };
  const second = { ...job, id: 'job-def', card: { id: 'pcard-2' }, report: clean, unfinished: null };
  chat.card({ id: 'pcard-2', job: second, kind: 'ship', data: { ...data, report: clean, unfinished: null }, choices: ['ship', 'skip_ship', 'cancel'] });
  assert.equal(events.at(-1).data.question, 'Job def finished in Herdr. Review and ship?');
  assert.deepEqual(events.at(-1).data.options, ['Merge & ship', 'Merge only: no push or deploy', 'Discard']);
});
