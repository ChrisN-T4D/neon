// Quota-aware routing: a role or default engine that is out gives the work to another one and says why; a reading that cannot be refreshed is
// remembered until its window resets; limit errors are remembered; Herdr builds move to an engine with quota; every engine has one context cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { route, outOf, spent, LOCAL, CLAUDE, CODEX, AGY } from '../core/engines/router.mjs';
import { defaultConfig } from '../core/engines/engine-roles.mjs';
import { createRoutingSnapshot } from '../core/engines/routing-snapshot.mjs';
import { createUsageMemory } from '../core/quotas/memory.mjs';
import { parseAgyUsage, agyUsageSource } from '../core/home/agy-usage.mjs';
import { createQuotaGuard, parseQuotaError, isQuotaError } from '../core/pipeline/quota.mjs';
import { createHerdrRunner } from '../core/pipeline/herdr-runner.mjs';
import { defaultPipeline } from '../core/pipeline/config.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { CodexAppRunner } from '../core/engines/runners/codex-app.mjs';
import { ClaudeRunner } from '../core/engines/runners/claude.mjs';
import { CONTEXT_CAP, CLAUDE_COMPACT_WINDOW } from '../core/engines/context-cap.mjs';

const NOW = Date.parse('2026-12-04T18:00:00Z'); // noon in Chicago
const H = 3600_000, D = 86400_000;
const at = (ms) => new Date(NOW + ms).toISOString();
const u = (s, w, extra = {}) => ({ session: s == null ? null : { pct: s, resetsAt: at(2 * H) }, weekly: w == null ? null : { pct: w, resetsAt: at(3 * D) }, stale: false, ...extra });
const base = (o = {}) => ({ text: 'what is the plan for dinner', usage: { [CLAUDE]: u(100, 12), [CODEX]: u(13, 8) }, available: {}, now: NOW, when: (iso) => `<${iso}>`, ...o });

test('a role whose engine is out of quota gives the work to another engine and says why', () => {
  const r = route(base()); // "plan" is orchestrator work, and the orchestrator is on Claude
  assert.equal(r.runner, CODEX); assert.equal(r.role, 'orchestrator'); assert.equal(r.model, '');
  assert.match(r.reason, /job: planning; Claude is out \(5-hour window at 100%, resets </);
  assert.match(r.notice, /^Claude, the orchestrator role's engine, is out \(5-hour window at 100%.*\), so Codex is answering\.$/);
  const fine = route(base({ usage: { [CLAUDE]: u(95, 12), [CODEX]: u(13, 8) } })); // nearly spent is still the role's choice
  assert.equal(fine.runner, CLAUDE); assert.equal(fine.notice, undefined);
});

test('a limit error still cooling down counts as out, whatever the meter says, and ends on time', () => {
  const cooldowns = { [CLAUDE]: { scope: 'weekly', until: NOW + D, resetsAt: at(D) } };
  const r = route(base({ usage: { [CLAUDE]: u(0, 12), [CODEX]: u(13, 8) }, cooldowns }));
  assert.equal(r.runner, CODEX); assert.match(r.notice, /it hit its weekly limit/);
  assert.equal(route(base({ usage: { [CLAUDE]: null, [CODEX]: u(0, 60) }, cooldowns, text: 'hello there' })).runner, CODEX, 'no reading is not the same as no limit');
  assert.equal(route(base({ usage: { [CLAUDE]: u(0, 12), [CODEX]: u(13, 8) }, cooldowns, now: NOW + 2 * D })).runner, CLAUDE);
});

test('a reading whose window has reset since is not held against the engine', () => {
  const old = { [CLAUDE]: { session: { pct: 100, resetsAt: at(-H) }, weekly: { pct: 12, resetsAt: at(D) } }, [CODEX]: u(60, 8) };
  assert.equal(outOf(CLAUDE, { usage: old, now: NOW }), null); assert.equal(spent(old[CLAUDE], NOW), 12);
  assert.equal(route(base({ usage: old })).runner, CLAUDE);
});

test('Auto never picks a maxed plan; switching away from the last engine is explained once', () => {
  const r = route(base({ text: 'hello there', last: CLAUDE }));
  assert.equal(r.runner, CODEX); assert.match(r.notice, /^Claude is out \(5-hour window/);
  assert.equal(route(base({ text: 'hello there', last: CODEX })).notice, undefined);
  const stale = route(base({ text: 'hello there', usage: { [CLAUDE]: u(0, 100, { stale: true, lastKnown: true }), [CODEX]: u(0, 55) } }));
  assert.equal(stale.runner, CODEX); assert.match(stale.reason, /weekly limit at 100% at the last reading/);
});

test('every cloud plan out: the local model, and without it a plain refusal rather than a maxed engine', () => {
  const usage = { [CLAUDE]: u(100, 12), [CODEX]: u(5, 100) };
  const local = route(base({ usage, text: 'hello there' }));
  assert.equal(local.runner, LOCAL); assert.match(local.reason, /both cloud plans are out/);
  const none = route(base({ usage, available: { [LOCAL]: false } }));
  assert.equal(none.refused, true); assert.match(none.error, /Every cloud plan is out of quota \(Claude: .*Codex: /); assert.equal(none.runner, undefined);
  const nearly = route(base({ usage: { [CLAUDE]: u(100, 12), [CODEX]: u(5, 93) }, available: { [LOCAL]: false }, text: 'hello there' }));
  assert.equal(nearly.runner, CODEX, 'nearly spent beats out');
});

test('Antigravity is ranked by its own reading', () => {
  const r = route(base({ text: 'hello there', usage: { [CLAUDE]: u(100, 12), [CODEX]: u(100, 8), [AGY]: u(0, 100) }, available: { [AGY]: true } }));
  assert.equal(r.runner, LOCAL);
  assert.equal(route(base({ text: 'hello there', usage: { [CLAUDE]: u(100, 12), [CODEX]: u(80, 8), [AGY]: u(0, 20) }, available: { [AGY]: true } })).runner, AGY);
});

test('student work never moves to a cloud engine, whatever the quotas say', () => {
  const r = route(base({ heldStudent: true, cooldowns: { [CLAUDE]: { scope: '5h', until: NOW + H } } }));
  assert.equal(r.runner, LOCAL); assert.equal(r.kind, 'student');
  assert.ok(route(base({ heldStudent: true, available: { [LOCAL]: false } })).error);
});

test('usage memory: a source that goes quiet is answered with the last reading until each window resets, across a restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-memory-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'known.json');
  let answer = { plan: 'Pro', session: { pct: 100, resetsAt: at(H) }, weekly: { pct: 40, resetsAt: at(3 * D) }, windows: [{ kind: '5h', percent: 100, resetsAt: at(H) }, { kind: 'weekly', percent: 40, resetsAt: at(3 * D) }], stale: false, problems: [] };
  const first = createUsageMemory({ file }).wrap('claude', async () => answer);
  assert.equal((await first({ now: new Date(NOW) })).session.pct, 100);
  // Neon restarted and the token has expired: the source knows nothing.
  answer = { plan: null, session: null, weekly: null, windows: [], stale: true, ageSeconds: null, problems: [] };
  const again = createUsageMemory({ file }).wrap('claude', async () => answer);
  const held = await again({ now: new Date(NOW + 0.5 * H) });
  assert.equal(held.session.pct, 100); assert.equal(held.weekly.pct, 40); assert.equal(held.stale, true); assert.equal(held.lastKnown, true); assert.equal(held.ageSeconds, 1800); assert.equal(held.plan, 'Pro');
  const later = await again({ now: new Date(NOW + 2 * H) });
  assert.equal(later.session, null, 'the 5-hour window has reset'); assert.equal(later.weekly.pct, 40);
  assert.equal((await again({ now: new Date(NOW + 4 * D) })).weekly, null);
  const out = createUsageMemory({ file }).wrap('claude', async () => null);
  assert.equal(await out({ now: new Date(NOW) }), null, 'signed out stays signed out');
  const broken = createUsageMemory({ file }).wrap('claude', async () => { throw new Error('offline'); });
  assert.equal((await broken({ now: new Date(NOW) })).weekly.pct, 40);
});

test('the routing snapshot keeps a remembered reading, drops other stale ones, and reads cooldowns live', async () => {
  let cooling = {};
  const snap = createRoutingSnapshot({ claude: async () => ({ ...u(0, 100), stale: true, lastKnown: true }), codex: async () => ({ ...u(0, 4), stale: true }), agy: async () => u(0, 99), queue: async () => null, cooldowns: () => cooling });
  await snap.refresh();
  assert.equal(snap.read().usage[CLAUDE].weekly.pct, 100); assert.equal(snap.read().usage.codex, null); assert.equal(snap.read().usage.agy.weekly.pct, 99);
  cooling = { codex: { scope: '5h', until: NOW + H } };
  assert.equal(snap.read().cooldowns.codex.scope, '5h');
});

const AGY_JSON = JSON.stringify({ command: { name: 'usage', data: { groups: [
  { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.0043, reset_time: '2026-12-08T12:52:19Z' }, { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-12-05T08:11:51Z' }] },
  { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } } });

test('Antigravity usage: its own report becomes windows; a failure keeps the last one; a missing CLI shows nothing', async () => {
  const w = parseAgyUsage(`${AGY_JSON}\n\n[stderr]\nwarn`).windows;
  assert.deepEqual(w.map((x) => [x.kind, x.percent, x.resetsAt]), [['weekly', 99.6, '2026-12-08T12:52:19.000Z'], ['5h', 0, '2026-12-05T08:11:51.000Z'], ['weekly-3p', 0, null]]);
  assert.equal(parseAgyUsage(JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', reset_time: '2026-12-08T12:52:19Z' }] }] } } })).windows[0].percent, 100, 'an omitted fraction is zero left');
  assert.equal(parseAgyUsage('Error: unexpected argument "usage"'), null);
  let output = AGY_JSON, calls = 0;
  const src = agyUsageSource({ run: async () => { calls += 1; return { ok: true, output }; } });
  const r = await src({ now: new Date(NOW) });
  assert.equal(r.weekly.pct, 100); assert.equal(r.session.pct, 0); assert.equal(r.stale, false);
  await src({ now: new Date(NOW + 60_000) }); assert.equal(calls, 1, 'cached');
  output = 'broken';
  const kept = await src({ now: new Date(NOW + 10 * 60_000) });
  assert.equal(kept.stale, true); assert.equal(kept.weekly.pct, 100); assert.match(kept.problems[0], /^Antigravity usage:/);
  assert.equal(await agyUsageSource({ run: async () => ({ ok: true, output: 'NEON_NO_AGY\n' }) })({ now: new Date(NOW) }), null);
  assert.equal(await agyUsageSource({ enabled: () => false, run: async () => { throw new Error('not called'); } })(), null);
});

test('limit messages from each engine give the real reset time', () => {
  const agy = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 110h38m12s.';
  const a = parseQuotaError(agy, NOW);
  assert.equal(a.scope, 'weekly'); assert.equal(a.until, NOW + 110 * H + 38 * 60_000 + 12_000);
  const cx = parseQuotaError('You’ve hit your usage limit. Upgrade to Pro, visit x to purchase more credits or try again at 4:36 PM.', NOW);
  assert.equal(cx.scope, '5h'); assert.equal(cx.until, Date.parse('2026-12-04T22:36:00Z'));
  const cd = parseQuotaError('You’ve hit your usage limit. ... or try again at Dec 9th, 2026 1:35 AM.', NOW);
  assert.equal(cd.scope, 'weekly'); assert.equal(cd.until, Date.parse('2026-12-09T07:35:00Z'));
  const cl = parseQuotaError("You've hit your 5-hour limit · resets 3pm (America/Chicago)", NOW, { tz: 'UTC' });
  assert.equal(cl.scope, '5h'); assert.equal(cl.until, Date.parse('2026-12-04T21:00:00Z'));
  const next = parseQuotaError("You've hit your weekly limit · resets 3am (America/Chicago)", NOW);
  assert.equal(next.until, Date.parse('2026-12-05T09:00:00Z'));
  const dated = parseQuotaError("You've hit your weekly limit · resets Dec 7, 3am (America/Chicago)", NOW, { tz: 'UTC' });
  assert.equal(dated.until, Date.parse('2026-12-07T09:00:00Z'));
  for (const m of [agy, "You've hit your weekly limit · resets 3am", 'You’ve hit your usage limit.', 'RESOURCE_EXHAUSTED (code 429)', 'rate limit exceeded']) assert.equal(isQuotaError(m), true, m);
  for (const m of ['claude exited with code 1', 'No output for 15 minutes', 'permission denied', 'port 4290 is in use']) assert.equal(isQuotaError(m), false, m);
});

test('the guard says what is used up, apart from its reserve ceilings, and lists running cooldowns', async () => {
  const guard = createQuotaGuard({ now: () => NOW, readUsage: { claude: async () => ({ windows: [{ kind: '5h', percent: 92, resetsAt: at(H) }] }), agy: async () => ({ windows: [{ kind: 'weekly', percent: 99.6, resetsAt: at(3 * D) }] }) } });
  assert.equal(await guard.blocked('claude'), null); assert.equal((await guard.check('claude')).kind, 'reserve');
  assert.equal((await guard.blocked('agy')).kind, 'exhausted');
  await guard.recordError('codex', 'You’ve hit your usage limit. Try again in 2 hours.');
  assert.deepEqual(Object.keys(guard.active()), ['codex']); assert.equal(guard.active().codex.until, NOW + 2 * H);
  let answer; const slow = createQuotaGuard({ now: () => NOW, readUsage: { claude: () => new Promise((r) => { answer = r; }) } });
  const done = slow.recordError('claude', "You've hit your 5-hour limit. Try again in 1 hour.");
  assert.equal(slow.active().claude.until, NOW + H, 'held before the usage read answers');
  await new Promise((r) => setImmediate(r));
  answer({ windows: [{ kind: '5h', percent: 100, resetsAt: at(3 * H) }] });
  assert.equal((await done).until, NOW + 3 * H, 'then the provider\'s own reset time');
});

function chat({ error = null, routing = () => ({}), onLimit = null } = {}) {
  const log = []; let seq = 0;
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const runner = (id) => () => ({ id, klass: 'cloud', supportsSteer: true, start: () => ({ id: 'r', steer() {}, cancel() {}, events: (async function* () {
    yield { v: 1, type: 'run.started', data: { runner: id, thread: 't1' } };
    if (error) yield { v: 1, type: 'run.error', data: error }; else yield { v: 1, type: 'run.finished', data: { reason: 'done' } };
  })() }) });
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { [CLAUDE]: runner(CLAUDE), [CODEX]: runner(CODEX) }, runnerInfo: [{ id: CLAUDE, klass: 'cloud', ok: true }, { id: CODEX, klass: 'cloud', ok: true }], defaultRunner: 'auto', persona: 'p', dir: mkdtempSync(join(tmpdir(), 'quota-chat-')), cwd: '/tmp', brief: async () => ({ text: 'brief', openQuestions: [] }), routing, onLimit, roles: () => defaultConfig(), now: () => NOW });
  const settle = async () => { for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 10)); };
  return { mgr, log, settle };
}

test('chat: a limit error is recorded, and the run that moved says why', async () => {
  const hits = [];
  const bad = chat({ error: { message: "You've hit your 5-hour limit · resets 12pm (America/Chicago)", diagnosticHint: { kind: 'unknown', source: 'provider' } }, onLimit: (r, m) => hits.push([r, m]) });
  await bad.mgr.send('hello', { runner: CLAUDE }); await bad.settle();
  assert.equal(hits.length, 1); assert.equal(hits[0][0], CLAUDE);
  const slow = chat({ error: { message: 'rate limit exceeded', diagnosticHint: { kind: 'unknown', source: 'provider' } }, onLimit: () => new Promise(() => {}) });
  await slow.mgr.send('hello', { runner: CLAUDE }); await slow.settle();
  assert.ok(slow.log.some((e) => e.type === 'run.error'), 'the error does not wait for the record');
  const other = chat({ error: { message: 'claude exited with code 1', diagnosticHint: { kind: 'process_error', source: 'runner' } }, onLimit: () => hits.push('no') });
  await other.mgr.send('hello', { runner: CLAUDE }); await other.settle();
  assert.equal(hits.length, 1);
  const moved = chat({ routing: () => ({ usage: { [CLAUDE]: u(100, 12), [CODEX]: u(1, 1) } }) });
  await moved.mgr.send('what is the plan for dinner'); await moved.settle();
  const started = moved.log.find((e) => e.type === 'run.started');
  assert.equal(started.data.runner, CODEX); assert.match(started.data.notice, /Claude, the orchestrator role's engine, is out \(5-hour window at 100%.*\), so Codex is answering\./);
  assert.equal(moved.mgr.maxContext, CONTEXT_CAP);
});

test('context cap: Codex reports how full its thread is, and Claude Code is told to compact at the cap', async () => {
  assert.equal(CONTEXT_CAP, 125_000);
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const send = (m) => child.stdout.write(`${JSON.stringify(m)}\n`);
  let started; const turn = new Promise((r) => { started = r; });
  child.stdin = new Writable({ write(chunk, _e, done) { for (const line of String(chunk).trim().split('\n')) { const m = JSON.parse(line); const result = m.method === 'thread/start' ? { thread: { id: 'th' } } : m.method === 'turn/start' ? { turn: { id: 'tu' } } : {}; if (m.method === 'turn/start') started(); if (m.id != null) setImmediate(() => send({ id: m.id, result })); } done(); } });
  child.kill = () => true;
  const run = new CodexAppRunner().start({ prompt: 'x', cwd: '/tmp', session: 'main', workspace: 'chat', spawnImpl: () => child });
  await turn; await new Promise((r) => setImmediate(r));
  send({ method: 'thread/tokenUsage/updated', params: { threadId: 'th', turnId: 'tu', tokenUsage: { last: { totalTokens: 130500 }, total: { totalTokens: 900000 } } } });
  send({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'tu', status: 'completed' } } });
  const events = []; for await (const e of run.events) events.push(e);
  assert.equal(events.at(-1).data.usage.contextTokens, 130500);
  let env;
  const fake = new EventEmitter(); fake.stdout = new PassThrough(); fake.stderr = new PassThrough(); fake.stdin = new PassThrough();
  new ClaudeRunner().start({ prompt: 'x', cwd: '/tmp', session: 'main', workspace: 'chat', spawnImpl: (_b, _a, o) => { env = o.env; return fake; } });
  assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? String(CLAUDE_COMPACT_WINDOW));
  assert.equal(env.PATH, process.env.PATH);
});

// A build with a fake Herdr, up to the lead starting (or not).
async function build(t, usage) {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-quota-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [], cards = [], progress = [];
  let made = 0;
  const herdr = {
    snapshot: async () => ({ workspaces: [], tabs: [], panes: [{ pane_id: 'p1', agent_status: 'idle' }], agents: [{ pane_id: 'p1', agent_status: 'idle' }] }),
    workspaceCreate: async () => ({ workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } }),
    agentStart: async (p) => { calls.push(p); }, agentPrompt: async (_n, text) => { calls.push({ prompt: text }); },
    paneRead: async () => ({ text: '' }), paneSendKeys: async () => {}, paneSendText: async () => {}, workspaceClose: async () => {},
  };
  const devices = { homeOf: () => '/home/dev', runCommand: async () => ({ ok: true, code: 0, output: '' }) };
  const quota = createQuotaGuard({ now: () => NOW, readUsage: Object.fromEntries(Object.keys(usage).map((e) => [e, async () => ({ windows: [{ kind: '5h', percent: usage[e], resetsAt: at(H) }] })])) });
  const ports = { quota, checkRepo: async () => null, worktree: { create: async (job) => { made += 1; return { root: `/tmp/${job.id}`, branch: `job/${job.id}`, base: 'x' }; } }, card: async (c) => { cards.push(c); return 'c1'; }, progress: (job, change) => progress.push({ job, change }) };
  const runner = createHerdrRunner({ dir, herdr, devices, ports, pollMs: 0, store: { get: () => ({ config: defaultPipeline() }) } });
  const id = await runner.start({ lane: 'job', request: { text: 'Fix the header', repo: '/home/dev/app' } });
  await runner.settled(id);
  const started = () => calls.find((c) => c.kind);
  return { job: runner.get(id), start: started(), prompt: calls.find((c) => c.prompt)?.prompt, cards, progress, runner, started, made: () => made };
}

test('Herdr: the lead takes the pipeline role\'s model and the context cap', async (t) => {
  const b = await build(t, { claude: 10, codex: 10 });
  assert.equal(b.start.kind, 'claude');
  assert.deepEqual(b.start.args, ['--permission-mode', 'auto', '--autocompact', String(CLAUDE_COMPACT_WINDOW), '--model', 'claude-sonnet-5-5']);
  assert.ok(!b.progress.some((p) => p.change.type === 'lead-switched'));
});

test('Herdr: an orchestrator out of quota hands the lead to its fallback, and the chat is told why', async (t) => {
  const b = await build(t, { claude: 100, codex: 10 });
  assert.equal(b.start.kind, 'codex');
  assert.deepEqual(b.start.args, ['-c', `model_auto_compact_token_limit=${CONTEXT_CAP}`, '--model', 'gpt-6-sol']);
  assert.match(b.prompt, /Out of quota right now, so start no panes for them: Claude Code 5h quota is at 100%/);
  const moved = b.progress.find((p) => p.change.type === 'lead-switched');
  const said = [];
  createPipelineChat({ publish: (_s, ev) => said.push(ev), history: () => [], pipeline: () => null })?.progress?.(moved.job, moved.change);
  assert.equal(moved.change.from, 'Claude Code'); assert.equal(moved.change.to, 'Codex'); assert.match(moved.change.why, /100%/);
});

test('Herdr: nothing left to lead with blocks the build with the reset times; a reserve ceiling alone does not', async (t) => {
  const none = await build(t, { claude: 100, codex: 100, agy: 100 });
  assert.equal(none.job.state, 'blocked'); assert.equal(none.start, undefined); assert.match(none.job.blocked.reason, /out of quota \(.*resets/);
  const soft = await build(t, { claude: 87, codex: 100, agy: 100 });
  assert.equal(soft.start.kind, 'claude');
});

test('Herdr: Retry on a build blocked for quota starts the lead once there is quota again, in the same worktree', async (t) => {
  const usage = { claude: 100, codex: 100, agy: 100 };
  const b = await build(t, usage);
  assert.equal(b.job.state, 'blocked'); assert.equal(b.made(), 1);
  usage.codex = 5;
  await b.runner.answer(b.job.id, 'c1', 'retry'); await b.runner.settled(b.job.id);
  assert.equal(b.started().kind, 'codex'); assert.equal(b.runner.get(b.job.id).state, 'working'); assert.equal(b.made(), 1);
});
