// The brainstorm lane (core/pipeline/brainstorm.mjs) on the real runner and the real pipeline chat, with stand-in engines:
// a thread on the thinker's read-only key, the conversation carried from turn to turn, "build it" only when the decider agrees
// (then the brief and the Build card), other models only when asked (named, or /panel) on keys of their own, student data
// keeping the thread on Strata and out of the vault, /save, Stop, /chat, and the same through /chat/send.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrainstorm, BUILD_HINT, CONSULT_HINT } from '../core/pipeline/brainstorm.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await f()) return true; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out'); };
const BRIEF = { goal: 'A camera on the bird feeder that tags which bird visited', decided: ['Frigate does the detection'], open: ['Night vision?'], suggest: 'fix' };

function world(t, { publish: pub = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-brainstorm-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], runs = [], proposed = [], decided = [], localCalls = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  let chat, n = 0;
  const ports = { run: async () => ({ done: new Promise(() => {}) }), card: async (c) => { const id = `pcard-${++n}`; chat.card({ ...c, id }); return id; }, progress: (job, change) => chat.progress(job, change),
    worktree: { create: async (j) => ({ device: 'host', root: `/x/${j.id}`, branch: `job/${j.id}` }), commit: async () => {}, discard: async () => {} }, checks: async () => ({ results: [] }), diff: async () => [], ship: async () => ({ ok: true }) };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  const publish = pub ?? ((session, ev) => { events.push({ session, ...ev }); return ev; });
  chat = createPipelineChat({ publish, control, store });
  // Stand-in engines. reply(rid, opts, scope) -> { text, brief?, hang? }
  let reply = () => ({ text: 'An answer.' });
  const forRun = (runId, tokens) => {
    const key = tokens.codex, run = { runId, key, scope: keyring.resolve(key)?.pipeline, cleaned: false };
    const make = (rid) => () => ({ start(opts) {
      Object.assign(run, { rid, opts }); runs.push(run);
      const r = reply(rid, opts, run.scope); let cancel;
      const stopped = new Promise((res) => { cancel = res; });
      const ev = (type, data) => ({ v: 1, id: `${rid}-${Math.random()}`, at: new Date().toISOString(), session: opts.session, workspace: opts.workspace, type, actor: { kind: 'agent', id: rid }, dataClass: opts.dataClass, data });
      async function* events() {
        yield ev('run.started', { runner: rid });
        if (r.hang) { await stopped; yield ev('run.finished', { reason: 'cancelled' }); return; }
        if (r.brief) await control.mcp.submit(run.scope, 'submit_brief', r.brief);
        yield ev('message', { role: 'assistant', text: r.text });
        yield ev('run.finished', { reason: 'done' });
      }
      return { events: events(), cancel: () => { run.cancelled = true; cancel(); } };
    } });
    return { factories: { codex: make('codex'), 'claude-code': make('claude-code'), opencode: make('opencode'), qwen: make('qwen'), agy: make('agy') }, cleanup: () => { run.cleaned = true; } };
  };
  let localText = 'Strata thinks so too.';
  const fetchImpl = async (url, init) => { localCalls.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: typeof localText === 'function' ? localText() : localText } }] }) }; };
  let decision = null;
  const decide = async (text) => { decided.push(text); return decision ? { ok: true, decision: { lane: 'brainstorm', consult: null, build: false, confidence: 0.9, why: 'x', ...decision(text) } } : { ok: false, error: 'no' }; };
  const deps = { forRun, llm: () => ({ baseUrl: 'http://local/v1', model: 'strata' }), decide, propose: async (note) => { proposed.push(note); return 'proposed p1'; }, dir: join(dir, 'jobs'), fetchImpl };
  const bs = createBrainstorm({ publish, control, store, cards: chat, ...deps });
  return { dir, events, runs, proposed, decided, localCalls, keyring, control, chat, store, bs, deps, ports,
    setReply: (f) => { reply = f; }, setLocal: (x) => { localText = x; }, setDecision: (f) => { decision = f; },
    idle: () => until(() => !bs.isBusy()), msgs: () => events.filter((e) => e.type === 'message').map((e) => e.data.text), of: (type) => events.filter((e) => e.type === type) };
}
const count = (s, sub) => s.split(sub).length - 1;

test('a thread on the thinker\'s read-only key; the conversation so far goes with each turn, once; one turn at a time; Stop; /chat ends it', async (t) => {
  const w = world(t);
  w.setReply((rid, opts) => ({ text: /night vision/.test(opts.prompt) ? 'Night vision needs IR.' : 'Frigate could tag each bird.' }));
  const id = await w.bs.start('ideas for the bird feeder camera', 'owner');
  assert.equal(w.bs.active(), id);
  assert.equal(w.msgs()[0], '/brainstorm ideas for the bird feeder camera');
  assert.match(w.msgs()[1], /^Brainstorming with Codex gpt-6-sol\. Everything you send goes to it until you end the thread with \/chat\..*\/panel asks the panel \(Claude Opus 5\.5, Strata\)/s);
  await w.idle();
  const r1 = w.runs[0];
  assert.deepEqual([r1.rid, r1.opts.model, r1.scope.purpose], ['codex', 'gpt-6-sol', 'think']);
  assert.ok(r1.scope.tools.includes('submit_brief') && r1.scope.tools.includes('read_file') && !r1.scope.tools.includes('write_file') && !r1.scope.tools.includes('run_command'), 'read-only, plus the brief');
  assert.equal(count(r1.opts.prompt, 'ideas for the bird feeder camera'), 1);
  const started = w.of('run.started')[0];
  assert.deepEqual([started.data.role, started.data.engine, started.data.model, started.session], ['Thinker', 'codex', 'gpt-6-sol', 'main'], 'shown in the main chat, not the engine\'s own session');
  assert.equal(w.msgs().at(-1), 'Frigate could tag each bird.');
  assert.equal(w.control.get(id).run, null, 'the turn is over: its key is gone'); assert.equal(r1.cleaned, true);
  assert.equal(w.keyring.resolve(r1.key), undefined);

  await w.bs.message('what about night vision?', 'owner'); await w.idle();
  const p2 = w.runs[1].opts.prompt;
  assert.match(p2, /You: ideas for the bird feeder camera\n\nThinker: Frigate could tag each bird\.\n\n\[The user now says\]\nwhat about night vision\?$/);
  assert.equal(count(p2, 'night vision'), 1, 'the new message is not in the transcript part too');

  w.setReply(() => ({ hang: true }));
  await w.bs.message('and the cost?', 'owner');
  await assert.rejects(w.bs.message('hello?', 'owner'), (e) => e.status === 409 && /still answering/.test(e.message));
  assert.equal(w.bs.cancel(), true); await w.idle();
  assert.equal(w.runs.at(-1).cancelled, true); assert.equal(w.bs.cancel(), false);
  assert.equal(w.control.get(id).state, 'thinking');

  await w.bs.message('/chat', 'owner');
  assert.equal(w.bs.active(), null); assert.equal(w.control.get(id).state, 'done');
  assert.match(w.msgs().at(-1), /^Brainstorm .* ended\. Your messages go to the chat again\.$/);
  assert.equal(w.of('plan.set').length, 0, 'no job checklist for a brainstorm');
  await assert.rejects(w.bs.message('hi', 'owner'), (e) => e.status === 404);
});

test('"build it" only when the decider agrees; the thinker writes the brief; the Build card; typing keeps brainstorming; Build it starts a quick fix', async (t) => {
  const w = world(t);
  w.setReply((rid, opts) => (/Call submit_brief/.test(opts.prompt) ? { text: 'Brief handed in.', brief: BRIEF } : { text: 'Sure.' }));
  w.setDecision((text) => ({ build: /build it/.test(text) }));
  const id = await w.bs.start('bird feeder camera', 'owner'); await w.idle();
  await w.bs.message('we could do it with Frigate', 'owner'); await w.idle(); // "do it" is a hint; the decider says no
  assert.deepEqual(w.decided, ['we could do it with Frigate']);
  assert.equal(w.control.get(id).state, 'thinking'); assert.equal(w.runs.length, 2);
  await w.bs.message('what about the cost', 'owner'); await w.idle();
  assert.equal(w.decided.length, 1, 'no hint, no decider');

  await w.bs.message('ok, build it', 'owner'); await w.idle();
  assert.equal(w.control.get(id).state, 'awaiting_build_card');
  const card = w.of('ask.question').at(-1);
  assert.equal(card.data.question, `Build this? ${BRIEF.goal}`);
  assert.deepEqual(card.data.options, ['Build it', 'Build it as a job', 'Keep brainstorming']);
  assert.ok(card.data.details.includes('Decided: Frigate does the detection') && card.data.details.includes('Looks like: a quick fix'));
  assert.ok(w.msgs().includes('Writing up what you settled. Nothing gets built until you pick on the card.'));

  await w.bs.message('actually, one more thing first', 'owner'); await w.idle(); // typing instead of tapping
  assert.equal(w.of('ask.answer').at(-1).data.text, 'Keep brainstorming');
  assert.equal(w.control.get(id).state, 'thinking'); assert.equal(w.msgs().at(-1), 'Sure.');

  await w.bs.message('/build', 'owner'); await w.idle();
  const card2 = w.of('ask.question').at(-1);
  await w.chat.answer(card2.data.askId, { choice: 'Build it' }, 'owner'); await w.control.settled(id);
  const job = w.control.get(id);
  assert.deepEqual([job.lane, job.state, job.request.brief?.goal], ['fix', 'scoping', BRIEF.goal]);
  assert.match(w.msgs().at(-1), /^Building it as a quick fix \(fix .*\): sizing the change with .* first\. The brainstorm is over/);
  assert.equal(w.bs.active(), null);
});

test('other models only when asked: a named model alone, /panel to every member, each on a read-only key of its own', async (t) => {
  const w = world(t);
  w.setReply((rid) => ({ text: rid === 'claude-code' ? 'Claude would use a PoE camera.' : 'Thinker here.' }));
  w.setDecision((text) => ({ consult: /Claude/.test(text) ? 'claude' : null }));
  const id = await w.bs.start('bird feeder camera', 'owner'); await w.idle();
  await w.bs.message('what does Claude think about this?', 'owner'); await w.idle();
  const c = w.runs.at(-1);
  assert.deepEqual([c.rid, c.opts.model, c.scope.purpose, c.scope.submit.length], ['claude-code', 'claude-opus-5-5', 'consult', 0]);
  assert.match(c.opts.prompt, /\[The user asks\]\nwhat does Claude think about this\?$/);
  assert.equal(w.keyring.resolve(c.key), undefined, 'its key went with the answer');
  assert.deepEqual(w.msgs().slice(-2), ['Asking Claude Opus 5.5, as you asked…', '**Claude Opus 5.5** (you asked):\n\nClaude would use a PoE camera.']);
  assert.equal(w.of('run.started').length, 1, 'a consulted model\'s run is not streamed as the thinker');

  await w.bs.message('/panel which camera?', 'owner'); await w.idle();
  assert.equal(w.msgs().at(-3), 'Asking the panel: Claude Opus 5.5, Strata…');
  assert.deepEqual(w.msgs().slice(-2), ['**Claude Opus 5.5** (panel):\n\nClaude would use a PoE camera.', '**Strata** (panel):\n\nStrata thinks so too.']);
  assert.match(w.localCalls.at(-1).messages[1].content, /\[The user asks the panel\]\nwhich camera\?$/);
  await w.bs.message('and the mount?', 'owner'); await w.idle();
  const p = w.runs.at(-1).opts.prompt;
  assert.ok(p.includes('Claude Opus 5.5 (you asked): Claude would use a PoE camera.') && p.includes('Strata (panel): Strata thinks so too.'), 'the thinker sees what the others said');
  assert.equal(w.control.get(id).state, 'thinking');
  assert.ok(BUILD_HINT.test('ok let\'s do it') && !BUILD_HINT.test('what about the cost') && CONSULT_HINT.test('ask ChatGPT') && !CONSULT_HINT.test('ask the dog'));
});

test('private thread: a local thread runs on Strata, cloud models are refused, nothing goes to the vault; /student mid-thread switches it', async (t) => {
  const w = world(t);
  w.setDecision((text) => ({ consult: /Claude/.test(text) ? 'claude' : null }));
  const id = await w.bs.start('grading rubric for Alex\'s paper', 'owner', { local: true });
  assert.match(w.msgs()[1], /^Brainstorming with Strata \(local only: this is private\)/);
  await w.idle();
  // the thinker's stand-in is the first local role: OpenCode on Strata, which can still read files
  const local = () => w.runs.every((r) => r.rid === 'opencode' && r.scope.purpose === 'think');
  assert.equal(w.runs.length, 1); assert.ok(local(), 'only local engines ran');
  assert.deepEqual([w.of('run.started')[0].data.role, w.of('run.started')[0].data.class], ['Thinker', 'local']);
  assert.ok(w.events.filter((e) => e.type === 'message').every((e) => e.dataClass === 'student'), 'every message of the thread is marked student data');
  await w.bs.message('/panel thoughts?', 'owner'); await w.idle();
  assert.match(w.msgs().find((m) => m.startsWith('Asking the panel')), /^Asking the panel: Strata… \(Not Claude Opus 5\.5: this thread is private\.\)$/);
  await w.bs.message('what would Claude say?', 'owner'); await w.idle();
  assert.match(w.msgs().at(-1), /didn't send that to Claude Opus 5\.5: only local models see this thread/);
  await w.bs.message('/save', 'owner'); await w.idle();
  assert.match(w.msgs().at(-1), /can't go to the vault/); assert.equal(w.proposed.length, 0);
  assert.ok(local(), 'still only local engines'); assert.equal(w.localCalls.length, 1, 'Strata answered the panel');
  assert.throws(() => w.control.consultKey(id, 'claude'), /only local models/);

  const w2 = world(t);
  await w2.bs.start('a new lesson plan', 'owner'); await w2.idle();
  assert.equal(w2.runs.length, 1);
  await w2.bs.markLocal();
  assert.equal(w2.msgs().at(-1), 'This brainstorm now stays on local models (marked private).');
  await w2.bs.message('with the class roster', 'owner', { local: true }); await w2.idle();
  assert.deepEqual(w2.runs.map((r) => r.rid), ['codex', 'opencode'], 'the next turn went to a local engine');
});

test('/save proposes the write-up as a vault note for review', async (t) => {
  const w = world(t);
  await w.bs.start('bird feeder camera', 'owner'); await w.idle();
  w.setReply((rid, opts) => ({ text: /vault/.test(opts.prompt) ? '# Bird feeder camera plan\n\n## Goal\nTag which bird visited.' : 'x' }));
  await w.bs.message('/save', 'owner'); await w.idle();
  assert.deepEqual(w.proposed, [{ scope: 'global', title: 'Bird feeder camera plan', body: '## Goal\nTag which bird visited.', agent: 'neon-brainstorm', kind: 'decision' }]);
  assert.equal(w.msgs().at(-1), 'Proposed "Bird feeder camera plan" for your vault. Review it in Settings > Memory.');
  assert.ok(!w.msgs().some((m) => m.includes('## Goal')), 'the note itself is not posted as a reply');
});

test('through /chat/send: /brainstorm opens it, messages go to the thinker (never the chat), other commands still reach the chat, Stop, /chat ends it', async (t) => {
  let srv;
  const w = world(t, { publish: (s, ev) => ev });
  const sent = [], cancels = [];
  const fakeChat = () => ({ status: { running: false, runners: [] }, isStudent: false, send: async (text) => { sent.push(text); return { ok: true }; }, cancel: () => { cancels.push(1); return true; }, tick: async () => {}, listCommands: () => ({ neon: [], engines: {} }) });
  w.setReply(() => ({ hang: true }));
  srv = createSessionServer({ dir: w.dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' } }, chat: fakeChat, pipeline: { ...w.control.mcp, control: w.control, store: w.store, brainstorm: w.deps } });
  w.ports.card = async (c) => { const id = `pcard-x${Math.random()}`; srv.pipelineChat.card({ ...c, id }); return id; };
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (path, b) => { const r = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: 'Bearer ui-1', 'content-type': 'application/json' }, body: JSON.stringify(b ?? {}) }); return { status: r.status, body: await r.json() }; };
  assert.equal((await post('/chat/send', { text: '/brainstorm' })).status, 400);
  const started = await post('/chat/send', { text: '/brainstorm bird feeder camera' });
  assert.deepEqual([started.status, started.body.handled], [202, 'brainstorm']);
  assert.equal((await post('/chat/send', { text: 'hello?' })).status, 409, 'the thinker is still answering');
  assert.deepEqual((await post('/chat/cancel')).body, { cancelled: true, brainstorm: true });
  await until(() => !srv.brainstorm.isBusy());
  assert.deepEqual((await post('/chat/cancel')).body, { cancelled: true }, 'nothing to stop in the thread: the chat\'s own Stop');
  assert.equal(cancels.length, 1);
  w.setReply(() => ({ text: 'ok' }));
  assert.equal((await post('/chat/send', { text: 'what about night?' })).body.handled, 'brainstorm');
  await until(() => !srv.brainstorm.isBusy());
  assert.equal((await post('/chat/send', { text: '/new' })).status, 202); assert.deepEqual(sent, ['/new'], 'Neon\'s own commands still reach the chat');
  assert.equal((await post('/chat/send', { text: 'a photo', attachments: ['a1'] })).status, 400);
  assert.equal((await post('/chat/send', { text: '/chat' })).body.handled, 'brainstorm');
  await post('/chat/send', { text: 'back to normal' });
  assert.deepEqual(sent, ['/new', 'back to normal']);
});
