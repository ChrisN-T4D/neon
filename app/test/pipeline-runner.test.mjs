// The job runner's state machine (core/pipeline/runner.mjs), every path, with fake runs, checks, cards and ship.
// A "run" here is what a model would do: it gets a key, hands in one submit_* call through that key's scope, and ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore, defaultPipeline } from '../core/pipeline/config.mjs';
import { setExtraRules } from '../core/policy/policy.mjs';
import { applySecretMarks } from './user-marks.mjs';

const T0 = Date.parse('2026-11-29T12:00:00Z');
const STEP1 = { id: 's1', kind: 'code1', title: 'Add greet()', spec: 'export function greet(name)', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test test/greet.test.js' }] };
const STEP2 = { id: 's2', kind: 'docs', title: 'Document it', spec: 'A README section', files: ['README.md'], depends_on: ['s1'], checks: [{ type: 'nonempty' }] };
const PLAN = { goal: 'Add a greeting', repo: '/home/owner/demo', steps: [STEP1, STEP2], final_checks: [{ type: 'command', run: 'npm test' }], ship: { profile: 'demo' } };
const SCOPE = { repo: '/home/owner/demo', files: ['src/header.css'], est_lines: 6, new_deps: false, migration: false, change: 'Stop the header overflowing on phones' };

function world({ config = null, ports: over = {}, dir: reuse = null, clock: start = T0 } = {}) {
  const dir = reuse ?? mkdtempSync(join(tmpdir(), 'pipeline-run-'));
  const store = createPipelineStore({ file: join(dir, 'pipeline.json') }); if (config) store.save(config);
  const keyring = createKeyring(), runs = [], cards = [], checkQueue = [], diffQueue = [], shipQueue = [];
  const calls = { checks: [], diff: [], apply: [], commit: 0, discard: 0, ship: 0, reports: [], worktrees: 0 };
  const w = { clock: start };
  const ports = {
    run: async ({ run, role, roleId, key, task }) => { let end; const done = new Promise((r) => { end = r; }); const rec = { ...run, roleId, engine: role.engine, model: role.model, key, task, scope: keyring.resolve(key)?.pipeline, cancelled: false, end: (res = { ok: true }) => end(res) }; runs.push(rec); return { done, cancel: () => { rec.cancelled = true; end({ ok: false, error: 'cancelled' }); } }; },
    checks: async ({ step, checks }) => { calls.checks.push({ step: step?.id ?? null, runs: checks.map((c) => c.run) }); const r = checkQueue.shift() ?? 0; return { results: checks.map((c, i) => ({ run: c.run, exit: Array.isArray(r) ? r[i] ?? 0 : r, output: r ? 'AssertionError: expected 2, got 3' : 'ok' })) }; },
    diff: async ({ step }) => { calls.diff.push(step?.id ?? null); return diffQueue.shift() ?? (step ? step.files.map((path) => ({ path, added: 3, removed: 1 })) : SCOPE.files.map((path) => ({ path, added: 4, removed: 2 }))); },
    apply: async ({ step }) => { calls.apply.push(step?.id ?? 'fix'); },
    card: async ({ kind, data, choices }) => { const id = `card-${cards.length + 1}`; cards.push({ id, kind, data, choices }); return id; },
    worktree: { create: async (job) => { calls.worktrees += 1; return { device: 'host', root: `/home/owner/neon-jobs/${job.id}` }; }, commit: async () => { calls.commit += 1; }, discard: async () => { calls.discard += 1; } },
    ship: async () => { calls.ship += 1; return shipQueue.shift() ?? { ok: true, text: 'Pushed, deployed and verified.' }; },
    repoChecks: async () => ['npm test'],
    isWalled: (p) => (p.startsWith('secrets/') ? 'secrets' : null),
    report: async (job) => { calls.reports.push(job.state); },
    ...over,
  };
  let n = 0;
  const p = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports, now: () => w.clock, newId: (k) => `${k}-${++n}` });
  Object.assign(w, { p, dir, store, keyring, runs, cards, calls, checkQueue, diffQueue, shipQueue,
    last: (purpose) => runs.filter((r) => r.purpose === purpose).at(-1),
    card: () => cards.at(-1),
    job: (id) => p.get(id),
    states: (id) => p.events(id).filter((e) => e.type === 'state').map((e) => e.to),
    cleanup: () => rmSync(dir, { recursive: true, force: true }) });
  return w;
}
// A run hands in its result and ends its turn; then everything that follows settles.
async function hand(w, id, run, tool, args) { const text = await w.p.submit(run.scope, tool, args); run.end(); await w.p.settled(id); return text; }
async function answer(w, id, choice, note) {
  const kind = w.card().kind;
  await w.p.answer(id, w.card().id, choice, { note }); await w.p.settled(id);
  // An approved plan is followed by its permissions card on every job; a test about something else approves it as it comes.
  if (kind === 'plan' && /^approve/.test(choice) && w.job(id).state === 'awaiting_permissions_card' && w.card().choices.includes('approve')) { await w.p.answer(id, w.card().id, 'approve'); await w.p.settled(id); }
}
// Drive a job from start to the plan card being approved.
async function approved(w, plan = PLAN, choice = 'approve', opts = {}) {
  const id = await w.p.start({ lane: 'job', request: { text: 'add a greeting' }, ...opts }); await w.p.settled(id);
  await hand(w, id, w.last('plan'), 'submit_plan', plan);
  await answer(w, id, choice);
  return id;
}

test('job, happy path: plan, one card, each step handed to its role, checks, review, final checks, sign-off, commit, ship', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.p.settled(id);
  const plan = w.last('plan');
  assert.deepEqual([plan.roleId, plan.engine], ['orchestrator', 'claude']);
  assert.ok(plan.scope.tools.includes('submit_plan') && plan.scope.tools.includes('read_file'));
  assert.ok(!plan.scope.tools.includes('write_file') && !plan.scope.tools.includes('run_command'), 'the orchestrator can read but not write, so work has to be handed off');
  assert.match(await hand(w, id, plan, 'submit_plan', PLAN), /Plan accepted/);
  assert.equal(w.keyring.resolve(plan.key), undefined, 'a key is revoked as soon as its run hands in');
  assert.equal(w.job(id).state, 'awaiting_plan_card');
  assert.equal(w.card().kind, 'plan');
  assert.deepEqual(w.card().data.steps.map((s) => [s.id, s.role, s.review]), [['s1', 'coder', true], ['s2', 'coder', false]]);
  assert.deepEqual(w.card().choices, ['approve', 'approve_ask_ship', 'change', 'cancel']);

  await answer(w, id, 'approve');
  assert.deepEqual(w.job(id).grant.files, ['src/greet.js', 'README.md']);
  assert.deepEqual(w.job(id).grant.commands, ['node --test test/greet.test.js', 'npm test']);
  const s1 = w.last('work');
  assert.deepEqual([s1.roleId, s1.engine, s1.step], ['coder', 'local', 's1']);
  assert.deepEqual(s1.scope.fence, { device: 'host', root: `/home/owner/neon-jobs/${id}`, files: ['src/greet.js'], commands: ['node --test test/greet.test.js'], symlinks: [] });
  assert.match(await hand(w, id, s1, 'submit_result', { step: 's1', summary: 'Added greet()' }), /running the step's checks/);
  assert.deepEqual(w.calls.checks[0], { step: 's1', runs: ['node --test test/greet.test.js'] });
  const rev = w.last('review');
  assert.deepEqual([rev.roleId, rev.engine, rev.step], ['reviewer', 'agy', 's1']);
  assert.ok(!rev.scope.tools.includes('write_file'));
  await hand(w, id, rev, 'submit_review', { verdict: 'pass', defects: [] });
  const s2 = w.last('work'); assert.equal(s2.step, 's2');
  await hand(w, id, s2, 'submit_result', { summary: 'Wrote the README section' });
  const acc = w.last('accept');
  assert.deepEqual(w.calls.checks.at(-1), { step: null, runs: ['npm test'] }, 'final checks run before sign-off');
  assert.equal(acc.roleId, 'orchestrator');
  assert.deepEqual([acc.task.root, acc.task.branch, acc.task.repo], [`/home/owner/neon-jobs/${id}`, undefined, '/home/owner/demo'], 'sign-off is told where the work is (the fake worktree has no branch)');
  await hand(w, id, acc, 'submit_acceptance', { accept: true, reasons: 'Both steps do what the goal says.' });
  const job = w.job(id);
  assert.equal(job.state, 'done'); assert.equal(job.outcome.text, 'Pushed, deployed and verified.');
  assert.deepEqual([w.calls.commit, w.calls.ship, w.calls.worktrees], [1, 1, 1]);
  assert.deepEqual(w.calls.reports, ['done']);
  assert.deepEqual(w.states(id), ['planning', 'awaiting_plan_card', 'awaiting_permissions_card', 'executing', 'accepting', 'shipping', 'done']);
  assert.equal(w.keyring.size, 0, 'no key outlives the job');
});

test('job: an invalid plan goes back with the errors; the third bad try fails the job', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'x' } }); await w.p.settled(id);
  const run = w.last('plan');
  await assert.rejects(w.p.submit(run.scope, 'submit_plan', { ...PLAN, steps: [{ ...STEP1, files: ['a.js', 'b.js'] }] }), /Not accepted:\n- Step s1: a one-file code step lists exactly one file[\s\S]*call submit_plan again/);
  await assert.rejects(w.p.submit(run.scope, 'submit_plan', { goal: 'x' }), /must have required property 'repo'/);
  assert.equal(w.job(id).state, 'planning');
  await assert.rejects(w.p.submit(run.scope, 'submit_plan', { ...PLAN, steps: [{ ...STEP1, files: ['secrets/k.json'] }] }), /that was the last try, so the job stops[\s\S]*behind a wall \(secrets\)/);
  run.end(); await w.p.settled(id);
  assert.equal(w.job(id).state, 'failed');
  assert.match(w.job(id).outcome.text, /rejected 3 times/);
});

test('job: a plan run that ends without a plan is started again, up to three tries', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'x' } }); await w.p.settled(id);
  w.last('plan').end({ ok: false, error: 'the engine crashed' }); await w.p.settled(id);
  assert.equal(w.runs.filter((r) => r.purpose === 'plan').length, 2);
  assert.match(w.last('plan').task.errors[0], /ended without a valid plan: the run ended without submit_plan \(the engine crashed\)/);
  w.last('plan').end(); await w.p.settled(id);
  w.last('plan').end(); await w.p.settled(id);
  assert.equal(w.job(id).state, 'failed');
});

test('job: the plan card can send the plan back with a note, or cancel it', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'x' } }); await w.p.settled(id);
  await hand(w, id, w.last('plan'), 'submit_plan', PLAN);
  await answer(w, id, 'change', 'Skip the README; add a test instead.');
  assert.equal(w.job(id).state, 'planning');
  assert.equal(w.last('plan').task.note, 'Skip the README; add a test instead.');
  assert.equal(w.last('plan').task.previous.goal, 'Add a greeting');
  await hand(w, id, w.last('plan'), 'submit_plan', PLAN);
  await answer(w, id, 'cancel');
  assert.equal(w.job(id).state, 'cancelled'); assert.equal(w.keyring.size, 0);
});

test('job: a failing step gets one plain retry, then the orchestrator adjusts the plan, which carries on as its next version', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: `try ${i + 1}` }); }
  const works = w.runs.filter((r) => r.purpose === 'work');
  assert.deepEqual(works.map((r) => r.roleId), ['coder', 'coder']);
  assert.match(works[1].task.defects[0].what, /`node --test test\/greet.test.js` exited 1 \(expected 0\): AssertionError/, 'the plain retry gets the exact errors');
  assert.equal(w.job(id).state, 'adapting');
  const ad = w.last('adapt');
  assert.deepEqual([ad.roleId, ad.engine], ['orchestrator', 'claude']);
  assert.ok(ad.scope.tools.includes('submit_adjust') && !ad.scope.tools.includes('write_file') && !ad.scope.tools.includes('run_command'), 'it adjusts the plan; it never does the work');
  assert.deepEqual([ad.task.trigger.kind, ad.task.trigger.step], ['step_failed', 's1']); assert.match(ad.task.trigger.text, /step s1 kept failing: `node --test/);
  assert.deepEqual(ad.task.steps.map((s) => [s.id, s.state]), [['s1', 'pending'], ['s2', 'pending']]);
  assert.deepEqual(ad.task.scope, ['README.md', 'src/']); assert.deepEqual(ad.task.programs.sort(), ['node', 'npm']); assert.deepEqual(ad.task.finalChecks, ['npm test']);
  assert.deepEqual(ad.task.budget, { adjustmentsLeft: 5, stepsLeft: 10 });
  assert.match(await hand(w, id, ad, 'submit_adjust', { reason: 'The coder keeps missing the template literal.', actions: [{ type: 'retry', step: 's1', guidance: 'Use a template literal.', use_fallback: true }] }), /Adjusted/);
  const job = w.job(id);
  assert.deepEqual([job.state, job.plan.version], ['executing', 2]);
  assert.deepEqual(job.planLog.map((h) => [h.version, h.ops, h.trigger, h.reason]), [[2, 'retry s1 on its fallback engine', 'step_failed', 'The coder keeps missing the template literal.']]);
  assert.deepEqual([w.last('work').roleId, w.last('work').task.guidance], ['codexcoder', 'Use a template literal.']);
  assert.ok(w.p.events(id).some((e) => e.type === 'amended' && e.version === 2));
  assert.deepEqual(w.cards.map((c) => c.kind), ['plan', 'permissions'], 'no card for the adjustment: only the plan card and its permissions, ever');
});

test('job: a changed check counts only once a reviewer on another engine agrees; an added check needs no review', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  const fail = async () => { for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); } };
  await fail();
  assert.match(await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'The check ran the wrong test file.', actions: [{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: 'node --test test/greet2.test.js' }] }] }), /reviewer on another engine/);
  const rv = w.last('review');
  assert.ok(rv.task.checkChange); assert.notEqual(rv.engine, 'claude', 'not the orchestrator\'s engine');
  assert.deepEqual([rv.task.checkChange[0].before, rv.task.checkChange[0].after], [['node --test test/greet.test.js'], ['node --test test/greet2.test.js']]);
  assert.equal(w.job(id).steps[0].checks[0].run, 'node --test test/greet.test.js', 'nothing changes before the reviewer agrees');
  await hand(w, id, rv, 'submit_review', { verdict: 'fail', defects: [{ severity: 'blocker', what: 'greet2 does not test greet' }] });
  assert.equal(w.job(id).state, 'adapting'); assert.match(w.last('adapt').task.trigger.text, /didn't accept the changed check: greet2 does not test greet/);
  assert.equal(w.job(id).plan.version, 1);
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Run both.', actions: [{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: 'node --test test/greet.test.js test/extra.test.js' }] }] });
  await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  assert.equal(w.job(id).plan.version, 2); assert.equal(w.job(id).steps[0].checks[0].run, 'node --test test/greet.test.js test/extra.test.js');
  assert.equal(w.last('work').step, 's1');
  await fail();
  const reviews = w.runs.filter((r) => r.purpose === 'review').length;
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Also check it parses.', actions: [{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: 'node --test test/greet.test.js test/extra.test.js' }, { type: 'command', run: 'node --check src/greet.js' }] }] });
  assert.deepEqual([w.job(id).plan.version, w.job(id).state, w.runs.filter((r) => r.purpose === 'review').length], [3, 'executing', reviews], 'stricter, not weaker: no review');
});

test('job: a review fail climbs the same ladder, and a reviewer never reviews its own engine', async (t) => {
  const cfg = defaultPipeline(); cfg.routes.codeN = 'codexcoder';
  const w = world({ config: cfg }); t.after(w.cleanup);
  const id = await approved(w, { ...PLAN, steps: [{ ...STEP1, kind: 'codeN', files: ['a.js', 'b.js'] }, { id: 'r1', kind: 'research', title: 'Research', spec: 'read', files: ['notes.md'], review: true, checks: [{ type: 'nonempty' }] }] });
  assert.equal(w.last('work').roleId, 'codexcoder');
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'done' });
  const rev = w.last('review');
  assert.deepEqual([rev.roleId, rev.engine], ['reviewer', 'agy'], 'Codex work goes to Antigravity (reviewer), saving Claude quota');
  await assert.rejects(w.p.submit(rev.scope, 'submit_review', { verdict: 'fail', defects: [] }), /A fail needs at least one defect/);
  await hand(w, id, rev, 'submit_review', { verdict: 'fail', defects: [{ file: 'a.js', line: 3, severity: 'major', what: 'off by one' }] });
  assert.equal(w.last('work').roleId, 'codexcoder');
  assert.equal(w.last('work').task.defects[0].what, 'Review: off by one');
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'fixed' });
  await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  assert.equal(w.last('work').roleId, 'researcher');
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'notes' });
  assert.deepEqual([w.last('review').roleId, w.last('review').engine], ['orchestrator', 'claude'], 'Antigravity work goes to the orchestrator\'s engine for review');
});

test('job: a step that changes a file outside its list fails its scope check', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  w.diffQueue.push([{ path: 'src/greet.js', added: 2, removed: 0 }, { path: 'package.json', added: 1, removed: 0 }]);
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'done' });
  assert.match(w.last('work').task.defects.map((d) => d.what).join(), /Scope: it changed files outside its scope: package.json/);
});

test('job: a run that ends without handing in, or keeps handing in nonsense, counts as a failed attempt', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  await assert.rejects(w.p.submit(w.last('work').scope, 'submit_result', { step: 's2', summary: 'wrong step' }), /This run is for step s1, not s2/);
  w.last('work').end({ ok: false, error: 'context window full' }); await w.p.settled(id);
  assert.match(w.last('work').task.defects[0].what, /ended without submit_result \(context window full\)/);
  const run = w.last('work');
  for (let i = 0; i < 2; i++) await assert.rejects(w.p.submit(run.scope, 'submit_result', { summary: '' }), /Not accepted/);
  await assert.rejects(w.p.submit(run.scope, 'submit_result', { summary: '' }), /Not accepted 3 times, so this run is over/);
  run.end(); await w.p.settled(id);
  assert.equal(w.job(id).state, 'adapting', 'the second failure: the orchestrator adjusts the plan');
  assert.match(w.last('adapt').task.trigger.text, /3 invalid submissions/);
  await assert.rejects(w.p.submit(run.scope, 'submit_result', { summary: 'late' }), /no longer the current one/);
});

test('job: an adjustment outside the scope, or with a program the plan never ran, waits on the user\'s card', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  const add = { type: 'add_step', after: 's1', new_step: { id: 'loc', kind: 'codeN', title: 'Locale table', spec: 'x', files: ['lib/locale.js', 'src/locale.js'], checks: [{ type: 'command', run: 'ruby check_locale.rb' }] } };
  assert.match(await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Greetings need a locale table.', actions: [add] }), /goes to the user on a card/);
  assert.equal(w.job(id).state, 'awaiting_adjust_card');
  const c = w.card();
  assert.deepEqual([c.kind, c.choices, c.data.paths, c.data.commands], ['adjust', ['approve', 'decline', 'cancel'], ['lib/locale.js'], ['ruby check_locale.rb']]);
  assert.equal(w.job(id).steps.length, 2, 'nothing changed yet');
  await answer(w, id, 'decline', 'Keep it in src/.');
  assert.equal(w.job(id).state, 'adapting'); assert.match(w.last('adapt').task.trigger.text, /the user said no to: .*lib\/locale\.js.*their note: Keep it in src\//);
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'It really needs lib/.', actions: [add] });
  await answer(w, id, 'approve');
  const job = w.job(id);
  assert.ok(job.grant.scope.includes('lib/locale.js')); assert.ok(job.grant.programs.includes('ruby'));
  assert.deepEqual([job.steps.map((s) => s.id), job.plan.version, w.last('work').step], [['s1', 'loc', 's2'], 2, 's1']);
});

test('job: the final checks are the definition of done: when they fail the plan adapts; changing them takes the user\'s OK', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'a' }); await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'b' }); // s2 (no command checks) passes; the final npm test fails
  assert.equal(w.job(id).state, 'adapting'); assert.equal(w.last('adapt').task.trigger.kind, 'final_checks_failed');
  await assert.rejects(w.p.submit(w.last('adapt').scope, 'submit_adjust', { reason: 'x', actions: [{ type: 'edit_step', step: 's1', spec: 'y' }] }), /step s1 is passed; to change its work, add a step after it/);
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'The suite is too strict for this change.', actions: [{ type: 'change_done', final_checks: [{ type: 'command', run: 'node --test test/greet.test.js' }], why: 'npm test also runs slow e2e tests' }] });
  assert.equal(w.card().kind, 'adjust'); assert.deepEqual(w.card().data.finalChecks.map((c) => c.run), ['node --test test/greet.test.js']);
  await answer(w, id, 'approve');
  assert.deepEqual(w.job(id).plan.final_checks.map((c) => c.run), ['node --test test/greet.test.js']);
  assert.equal(w.last('accept').purpose, 'accept', 'done (as now defined): on to sign-off');
});

test('job: skipping a step, the adjustment budget, and the user asking always getting one more', async (t) => {
  const w = world({ config: Object.assign(defaultPipeline(), { adjust: 1 }) }); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'The README can wait.', actions: [{ type: 'skip_step', step: 's2', why: 'docs come later' }] });
  assert.deepEqual(w.job(id).steps.map((s) => s.state), ['running', 'skipped']);
  w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' });
  assert.equal(w.job(id).state, 'blocked'); assert.match(w.card().data.reason, /The plan was adjusted 1 times and the job still isn't through: step s1 kept failing/);
  await answer(w, id, 'replan', 'Try a shorter greeting.');
  assert.equal(w.job(id).state, 'adapting', 'the user asked: one more'); assert.equal(w.last('adapt').task.trigger.note, 'Try a shorter greeting.');
  // A skipped step counts as done for the steps that depend on it.
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'greet() is already there.', actions: [{ type: 'skip_step', step: 's1', why: 'src/greet.js already has it' }, { type: 'retry', step: 's2' }] });
  assert.deepEqual(w.job(id).steps.map((s) => s.state), ['skipped', 'running']);
});

test('job: ask_user goes alone; a restart while adjusting picks it up again', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await assert.rejects(w.p.submit(w.last('adapt').scope, 'submit_adjust', { reason: 'x', actions: [{ type: 'ask_user', question: 'Trim?' }, { type: 'retry', step: 's1' }] }), /ask_user and give_up go alone/);
  const w2 = world({ dir: w.dir, clock: w.clock });
  await w2.p.resumeAll(); await w2.p.settled(id);
  assert.equal(w2.job(id).state, 'adapting'); assert.equal(w2.last('adapt').task.trigger.kind, 'step_failed', 'the same adjustment, started again');
});

test('job: the plan sizes its cloud budget (3 per step + 4) and shows it on the plan card', async (t) => {
  const cfg = defaultPipeline(); cfg.budget.cloud = 1;
  const w = world({ config: cfg }); t.after(w.cleanup);
  const id = await approved(w);
  assert.equal(w.job(id).budget.cloud, 10);
  const planCard = w.cards.find((c) => c.kind === 'plan');
  assert.ok(planCard);
  assert.equal(planCard.data.budget.cloud, 10);
});

test('job: out of cloud runs it asks instead of stopping; Add continues with the held run', async (t) => {
  const cfg = defaultPipeline(); cfg.budget.cloud = 1;
  const w = world({ config: cfg }); t.after(w.cleanup);
  const id = await approved(w);

  for (let i = 0; i < 40 && w.job(id).state !== 'awaiting_budget_card'; i++) {
    const r = w.runs.filter((x) => !x.ended).at(-1);
    if (!r) break;
    if (r.purpose === 'work') await hand(w, id, r, 'submit_result', { summary: 'done' });
    else if (r.purpose === 'review') await hand(w, id, r, 'submit_review', { verdict: 'fail', defects: [{ severity: 'major', what: 'again' }] });
    else if (r.purpose === 'adapt') await hand(w, id, r, 'submit_adjust', { reason: 'Try it again.', actions: [{ type: 'retry', step: 's1', guidance: 'Again.' }] });
    else break;
  }

  assert.equal(w.job(id).state, 'awaiting_budget_card');
  const card = w.card();
  assert.equal(card.kind, 'budget');
  assert.equal(card.data.kind, 'cloud');
  assert.ok(card.data.add >= 5);
  assert.ok(card.data.left > 0);

  const before = w.runs.length, budget = w.job(id).budget.cloud, used = w.job(id).counters.cloudRuns;
  assert.ok(used <= budget, 'the run that would go past the budget was not started or counted');
  await answer(w, id, 'more');
  assert.notEqual(w.job(id).state, 'awaiting_budget_card');
  assert.equal(w.job(id).budget.cloud, budget + card.data.add, 'the budget grew by what the card offered');
  assert.equal(w.runs.length, before + 1, 'the held run started, and only it');
});

test('job: Stop on the budget card ends it stopped', async (t) => {
  const cfg = defaultPipeline(); cfg.budget.cloud = 1;
  const w = world({ config: cfg }); t.after(w.cleanup);
  const id = await approved(w);

  for (let i = 0; i < 40 && w.job(id).state !== 'awaiting_budget_card'; i++) {
    const r = w.runs.filter((x) => !x.ended).at(-1);
    if (!r) break;
    if (r.purpose === 'work') await hand(w, id, r, 'submit_result', { summary: 'done' });
    else if (r.purpose === 'review') await hand(w, id, r, 'submit_review', { verdict: 'fail', defects: [{ severity: 'major', what: 'again' }] });
    else if (r.purpose === 'adapt') await hand(w, id, r, 'submit_adjust', { reason: 'Try it again.', actions: [{ type: 'retry', step: 's1', guidance: 'Again.' }] });
    else break;
  }

  assert.equal(w.job(id).state, 'awaiting_budget_card');
  await answer(w, id, 'stop');
  assert.equal(w.job(id).state, 'stopped');
  assert.match(w.job(id).outcome.text, /Stopped on its budget card with \d of \d steps left/);
});

test('job: past its hours it asks; Add an hour starts the run again', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  const going = w.last('work');
  w.clock += 2 * 3600000 + 1;
  await w.p.tick();
  await w.p.settled(id);

  assert.equal(w.job(id).state, 'awaiting_budget_card');
  const card = w.card();
  assert.equal(card.kind, 'budget');
  assert.equal(card.data.kind, 'hours');
  assert.equal(going.cancelled, true);
  assert.equal(w.runs.filter((r) => r.cancelled).length, 1);

  await answer(w, id, 'more');
  assert.equal(w.job(id).budget.hours, 3);
  const restarted = w.last('work');
  assert.ok(restarted && restarted !== going && !restarted.ended);
});

test('job: a student-data job stays local: Strata plans, cloud roles are refused in the plan and skipped as fallbacks', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'grade summary table' }, local: true }); await w.p.settled(id);
  const plan = w.last('plan');
  assert.deepEqual([plan.roleId, plan.scope.purpose], ['fixer', 'plan'], 'the local stand-in plans');
  await assert.rejects(w.p.submit(plan.scope, 'submit_plan', { ...PLAN, steps: [{ ...STEP1, kind: 'research', files: ['notes.md'], checks: [{ type: 'nonempty' }] }] }), /must stay local/);
  await hand(w, id, plan, 'submit_plan', { ...PLAN, steps: [{ ...STEP1, kind: 'tables', files: ['out.csv'], checks: [{ type: 'command', run: 'node check.js' }] }], final_checks: [] });
  await answer(w, id, 'approve');
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  assert.ok(w.runs.filter((r) => r.purpose === 'work').every((r) => r.engine === 'local' || r.engine === 'opencode'), 'no cloud engine ever ran');
  assert.equal(w.job(id).state, 'adapting');
  assert.equal(w.last('adapt').roleId, 'fixer', 'a local orchestrator adjusts it');
});

test('job: "approve, but ask me before shipping", a refused sign-off, and a failed ship', async (t) => {
  const w = world(); t.after(w.cleanup);
  const finishSteps = async (id) => { await hand(w, id, w.last('work'), 'submit_result', { summary: 'a' }); await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] }); await hand(w, id, w.last('work'), 'submit_result', { summary: 'b' }); };
  const id = await approved(w, PLAN, 'approve_ask_ship');
  await finishSteps(id);
  await hand(w, id, w.last('accept'), 'submit_acceptance', { accept: false, reasons: 'The README example is wrong.' });
  assert.equal(w.job(id).state, 'adapting'); assert.match(w.last('adapt').task.trigger.text, /didn't sign off: The README example is wrong/);
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Looked again: the example is right.', actions: [{ type: 'retry' }] });
  await hand(w, id, w.last('accept'), 'submit_acceptance', { accept: true, reasons: 'ok now' });
  assert.equal(w.job(id).state, 'awaiting_ship_card'); assert.equal(w.calls.ship, 0);
  await answer(w, id, 'skip_ship'); // Merge only: the shipper merges, and pushes or deploys nothing
  assert.equal(w.job(id).state, 'done'); assert.equal(w.calls.ship, 1); assert.equal(w.job(id).landOnly, true);
  const id2 = await approved(w);
  await finishSteps(id2);
  w.shipQueue.push({ ok: false, text: 'Health check failed; rolled back to the previous image.' });
  await hand(w, id2, w.last('accept'), 'submit_acceptance', { accept: true, reasons: 'ok' });
  assert.equal(w.job(id2).state, 'failed'); assert.match(w.job(id2).outcome.text, /rolled back/);
});

test('fix: scope check first (read-only), then a fenced edit, checks, one diff card after the work, ship', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'fix', request: { text: 'the header overflows on phones' } }); await w.p.settled(id);
  const sc = w.last('scope');
  assert.deepEqual([sc.roleId, sc.engine], ['fixer', 'opencode']);
  assert.ok(sc.scope.tools.includes('submit_scope') && !sc.scope.tools.includes('write_file'), 'scoping can read, not write');
  assert.equal(w.calls.worktrees, 0, 'nothing is set up before the scope fits');
  assert.match(await hand(w, id, sc, 'submit_scope', SCOPE), /Scope accepted/);
  const fx = w.last('fix');
  assert.deepEqual(fx.scope.fence.files, ['src/header.css']); assert.deepEqual(fx.scope.fence.commands, ['npm test']);
  await hand(w, id, fx, 'submit_result', { summary: 'max-width on the header' });
  assert.deepEqual(w.calls.checks.at(-1).runs, ['npm test']);
  assert.equal(w.runs.filter((r) => r.purpose === 'review').length, 0, 'the repo has tests, so no review by default');
  assert.equal(w.job(id).state, 'awaiting_diff_card');
  assert.deepEqual([w.card().kind, w.card().choices], ['diff', ['apply_ship', 'apply', 'discard', 'make_job']]);
  assert.deepEqual(w.card().data.diff, [{ path: 'src/header.css', added: 4, removed: 2 }]);
  await answer(w, id, 'apply_ship');
  assert.equal(w.job(id).state, 'done'); assert.deepEqual([w.calls.commit, w.calls.ship], [1, 1]);
  assert.deepEqual(w.states(id), ['scoping', 'fixing', 'fix_checking', 'awaiting_diff_card', 'shipping', 'done']);
});

test('fix: too big at the scope check becomes a job before anything is edited', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'fix', request: { text: 'rename the API everywhere' } }); await w.p.settled(id);
  assert.match(await hand(w, id, w.last('scope'), 'submit_scope', { ...SCOPE, files: ['a.js', 'b.js', 'c.js', 'd.js'], est_lines: 200 }), /bigger than a quick fix/);
  const job = w.job(id);
  assert.deepEqual([job.lane, job.state], ['job', 'planning']);
  assert.match(job.promotedFrom.reason, /changes 4 files .* about 200 lines/);
  assert.equal(w.runs.filter((r) => r.purpose === 'fix').length, 0); assert.equal(w.calls.worktrees, 0);
  assert.equal(w.last('plan').task.promotedFrom.scope.files.length, 4, 'the orchestrator gets what the fixer found');
});

test('fix: the real diff is checked again; growing past the scope makes it a job', async (t) => {
  const w = world(); t.after(w.cleanup);
  for (const diff of [[{ path: 'src/header.css', added: 50, removed: 30 }], [{ path: 'src/header.css', added: 1, removed: 0 }, { path: 'src/nav.css', added: 1, removed: 0 }]]) {
    const id = await w.p.start({ lane: 'fix', request: { text: 'x' } }); await w.p.settled(id);
    await hand(w, id, w.last('scope'), 'submit_scope', SCOPE);
    w.diffQueue.push(diff);
    await hand(w, id, w.last('fix'), 'submit_result', { summary: 'done' });
    assert.equal(w.job(id).state, 'planning'); assert.match(w.job(id).promotedFrom.reason, /grew past its scope: (80 lines changed|it changed files outside its scope: src\/nav.css)/);
  }
  assert.equal(w.calls.discard, 2, 'the fix\'s scratch copy is thrown away');
});

test('fix: failing checks: retry, then the fallback, then it becomes a job; out of time also becomes a job', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'fix', request: { text: 'x' } }); await w.p.settled(id);
  await hand(w, id, w.last('scope'), 'submit_scope', SCOPE);
  for (let i = 0; i < 4; i++) { w.checkQueue.push(1); await hand(w, id, w.last('fix'), 'submit_result', { summary: 'no' }); }
  assert.deepEqual(w.runs.filter((r) => r.purpose === 'fix').map((r) => r.roleId), ['fixer', 'fixer', 'codexcoder', 'codexcoder']);
  assert.equal(w.job(id).state, 'planning'); assert.match(w.job(id).promotedFrom.reason, /kept failing/);
  const id2 = await w.p.start({ lane: 'fix', request: { text: 'x' } }); await w.p.settled(id2);
  await hand(w, id2, w.last('scope'), 'submit_scope', SCOPE);
  w.clock += 16 * 60000; await w.p.tick(); await w.p.settled(id2);
  assert.equal(w.job(id2).state, 'planning'); assert.match(w.job(id2).promotedFrom.reason, /ran past its 15 minutes/);
});

test('fix: review stands in when the repo has no tests; the diff card\'s other choices', async (t) => {
  const w = world({ ports: { repoChecks: async () => [] } }); t.after(w.cleanup);
  const run = async () => { const id = await w.p.start({ lane: 'fix', request: { text: 'x' } }); await w.p.settled(id); await hand(w, id, w.last('scope'), 'submit_scope', SCOPE); await hand(w, id, w.last('fix'), 'submit_result', { summary: 'ok' }); return id; };
  const id = await run();
  assert.equal(w.job(id).state, 'fix_reviewing');
  assert.deepEqual([w.last('review').roleId, w.last('review').engine], ['reviewer', 'agy']);
  await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  assert.equal(w.job(id).state, 'awaiting_diff_card');
  await answer(w, id, 'apply'); // Apply only: merged, not pushed or deployed
  assert.equal(w.job(id).state, 'done'); assert.deepEqual([w.calls.commit, w.calls.ship, w.job(id).landOnly], [1, 1, true]);
  const id2 = await run(); await hand(w, id2, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  await answer(w, id2, 'discard');
  assert.equal(w.job(id2).state, 'cancelled'); assert.equal(w.calls.discard, 1);
  const id3 = await run(); await hand(w, id3, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  await answer(w, id3, 'make_job');
  assert.deepEqual([w.job(id3).lane, w.job(id3).state], ['job', 'planning']);
});

test('brainstorm: the thinker is read-only; its brief puts up the build card; build, job or keep going', async (t) => {
  const w = world(); t.after(w.cleanup);
  const brief = { goal: 'Show lanes in the pipeline editor', decided: ['four lanes'], open: [], suggest: 'fix' };
  const id = await w.p.start({ lane: 'brainstorm', request: { text: 'what about brainstorming?' } });
  assert.equal(w.job(id).state, 'thinking');
  const key = w.p.thinkerKey(id), scope = w.keyring.resolve(key).pipeline;
  assert.deepEqual([scope.purpose, scope.tools.includes('submit_brief'), scope.tools.includes('write_file'), scope.fence], ['think', true, false, null]);
  assert.match(await w.p.submit(scope, 'submit_brief', brief), /asks the user whether to build it/);
  await w.p.settled(id);
  assert.deepEqual([w.job(id).state, w.card().kind, w.card().data.brief.goal], ['awaiting_build_card', 'build', brief.goal]);
  await answer(w, id, 'keep'); assert.equal(w.job(id).state, 'thinking');
  await w.p.submit(w.keyring.resolve(w.p.thinkerKey(id)).pipeline, 'submit_brief', brief); await w.p.settled(id);
  await answer(w, id, 'build');
  assert.deepEqual([w.job(id).lane, w.job(id).state, w.last('scope').task.request.brief.goal], ['fix', 'scoping', brief.goal]);
  const id2 = await w.p.start({ lane: 'brainstorm', request: { text: 'y' } });
  await w.p.submit(w.keyring.resolve(w.p.thinkerKey(id2)).pipeline, 'submit_brief', { ...brief, suggest: 'job' }); await w.p.settled(id2);
  await answer(w, id2, 'job');
  assert.deepEqual([w.job(id2).lane, w.job(id2).state], ['job', 'planning']);
});

test('restart: an unfinished run starts again with a new key, a card is shown again, and shipping is never repeated blindly', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  const before = w.last('work');
  // Neon restarts: a new runner over the same folder, with a new (empty) keyring.
  const w2 = world({ dir: w.dir, clock: w.clock });
  await w2.p.resumeAll(); await w2.p.settled(id);
  const again = w2.last('work');
  assert.deepEqual([again.step, again.roleId], ['s1', 'coder']);
  assert.notEqual(again.key, before.key); assert.equal(w2.keyring.resolve(before.key), undefined);
  assert.equal(w2.job(id).steps[0].roleAttempts, 1, 'the restart does not count against the step');
  // A job waiting on its plan card gets the card again after a restart.
  const id2 = await w2.p.start({ lane: 'job', request: { text: 'y' } }); await w2.p.settled(id2);
  await hand(w2, id2, w2.last('plan'), 'submit_plan', PLAN);
  const w3 = world({ dir: w.dir, clock: w.clock });
  await w3.p.resumeAll(); await w3.p.settled(id2);
  assert.deepEqual([w3.card().kind, w3.card().data.goal], ['plan', 'Add a greeting']);
  // A restart in the middle of shipping asks first.
  const w4 = world({ ports: { ship: () => new Promise(() => {}) } }); t.after(w4.cleanup);
  const id3 = await approved(w4);
  await hand(w4, id3, w4.last('work'), 'submit_result', { summary: 'a' }); await hand(w4, id3, w4.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  await hand(w4, id3, w4.last('work'), 'submit_result', { summary: 'b' });
  await w4.p.submit(w4.last('accept').scope, 'submit_acceptance', { accept: true, reasons: 'ok' }); w4.last('accept').end();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(w4.job(id3).state, 'shipping');
  const w5 = world({ dir: w4.dir, clock: w4.clock });
  await w5.p.resumeAll(); await w5.p.settled(id3);
  assert.equal(w5.job(id3).state, 'blocked'); assert.match(w5.card().data.reason, /restarted while shipping/);
  await answer(w5, id3, 'retry');
  assert.equal(w5.job(id3).state, 'done'); assert.equal(w5.calls.ship, 1);
});

test('an error inside the runner blocks the job with a card instead of losing it, and retry picks it up', async (t) => {
  let fail = true;
  const w = world({ ports: { diff: async ({ step }) => { if (fail) { fail = false; throw new Error('git diff: index.lock exists'); } return step.files.map((path) => ({ path, added: 1, removed: 0 })); } } }); t.after(w.cleanup);
  const id = await approved(w);
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'done' });
  assert.equal(w.job(id).state, 'blocked'); assert.match(w.card().data.reason, /Neon hit an error: git diff: index.lock exists/);
  await answer(w, id, 'retry');
  assert.equal(w.last('review').step, 's1', 'the step\'s checks ran again and it went on to review');
});

test('out of quota: the role\'s stand-in model first, a step\'s fallback engine next, otherwise a card that waits; nothing counts as a failed attempt', async (t) => {
  const cfg = defaultPipeline(); cfg.roles.orchestrator.model = 'claude-opus-5-5'; cfg.roles.orchestrator.standin = 'claude-sonnet-5-5'; cfg.routes.codeN = 'codexcoder';
  const w = world({ config: cfg }); t.after(w.cleanup);
  const QUOTA = { ok: false, error: "You've hit your 5-hour limit · resets 12:40pm" };
  const id = await w.p.start({ lane: 'job', request: { text: 'x' } }); await w.p.settled(id);
  w.last('plan').end(QUOTA); await w.p.settled(id);
  assert.deepEqual([w.last('plan').roleId, w.last('plan').model, w.last('plan').standin], ['orchestrator', 'claude-sonnet-5-5', true], 'Opus out of quota: its stand-in, Sonnet');
  assert.equal(w.job(id).counters.planTries, 0, 'not counted as a failed plan');
  await hand(w, id, w.last('plan'), 'submit_plan', { ...PLAN, steps: [{ ...STEP1, kind: 'codeN', files: ['a.js', 'b.js'] }] });
  await answer(w, id, 'approve');
  // Codex out of quota with no stand-in and no fallback: a re-plan would route it to Codex again, so the job waits on a card instead.
  w.last('work').end(QUOTA); await w.p.settled(id);
  assert.equal(w.job(id).state, 'blocked'); assert.match(w.card().data.reason, /Codex coder is out of quota/);
  await answer(w, id, 'retry');
  assert.deepEqual([w.runs.filter((r) => r.purpose === 'work').length, w.last('work').roleId], [2, 'codexcoder'], 'Retry runs the step again on the same role');
  // Strata's coder out of quota: straight to its fallback (Codex), no same-role retry.
  const id2 = await approved(w);
  w.last('work').end(QUOTA); await w.p.settled(id2);
  assert.deepEqual(w.runs.filter((r) => r.purpose === 'work' && r.step === 's1').slice(-2).map((r) => r.roleId), ['coder', 'codexcoder']);
});

test('out of quota on a review with no stand-in waits on a card; Retry runs the review again, not the step', async (t) => {
  const cfg = defaultPipeline(); delete cfg.roles.reviewer.fallback;
  const w = world({ config: cfg }); t.after(w.cleanup);
  const id = await approved(w, { ...PLAN, steps: [{ ...STEP1, kind: 'codeN', files: ['a.js', 'b.js'] }] });
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'done' });
  assert.equal(w.last('review').roleId, 'reviewer');
  w.last('review').end({ ok: false, error: "You've hit your 5-hour limit · resets 12:40pm" }); await w.p.settled(id);
  assert.equal(w.job(id).state, 'blocked'); assert.match(w.card().data.reason, /Reviewer is out of quota .*Retry once it resets/);
  const works = w.runs.filter((r) => r.purpose === 'work').length;
  await answer(w, id, 'retry');
  assert.equal(w.runs.filter((r) => r.purpose === 'work').length, works, 'the step was not redone');
  assert.equal(w.last('review').step, 's1'); assert.equal(w.job(id).steps[0].state, 'reviewing');
  await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  assert.equal(w.job(id).steps[0].state, 'passed');
});

test('the job\'s clock pauses while a card waits for Owner', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  w.last('work').end({ ok: false, error: 'boom' }); await w.p.settled(id); // the plain retry
  w.clock += 30 * 60000;
  w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); // second failure: the orchestrator adjusts
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'The spec is unclear.', actions: [{ type: 'ask_user', question: 'Should greet() trim the name?' }] });
  assert.equal(w.job(id).state, 'blocked'); assert.match(w.card().data.reason, /The orchestrator asks: Should greet\(\) trim the name\?/);
  w.clock += 5 * 3600000; await w.p.tick(); await w.p.settled(id);   // five hours waiting on the card
  assert.equal(w.job(id).state, 'blocked', 'waiting on a card does not use up the job\'s hours');
  await answer(w, id, 'replan', 'Yes, trim it.');
  assert.equal(w.last('adapt').task.trigger.note, 'Yes, trim it.');
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Trim.', actions: [{ type: 'retry', step: 's1', guidance: 'Trim the name.' }] });
  assert.equal(w.job(id).state, 'executing', 'it carries on after the wait');
  w.clock += 2 * 3600000; await w.p.tick(); await w.p.settled(id);
  assert.equal(w.job(id).state, 'awaiting_budget_card', 'working time still counts: out of hours, it asks');
  assert.equal(w.card().kind, 'budget'); assert.equal(w.card().data.kind, 'hours');
});

// ---- adjusting to errors (2026-11-30: a plan named a subfolder of a repo; every Retry failed the same way at once, the
// blocked card offered only Retry or Cancel, and nothing sent the error back to the orchestrator)
const SUB = '/home/owner/lab/sso';
const notTop = (r) => (r === SUB ? `${SUB} is a folder inside the git repository /home/owner/lab, not its top folder.` : null);

test('a plan whose repo can\'t make a working copy goes back to the orchestrator before the user sees it', async (t) => {
  const w = world({ ports: { checkRepo: async (r) => notTop(r) } }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'x' } }); await w.p.settled(id);
  const plan = w.last('plan');
  await assert.rejects(w.p.submit(plan.scope, 'submit_plan', { ...PLAN, repo: SUB }), /not its top folder/);
  assert.equal(w.job(id).state, 'planning'); assert.equal(w.cards.length, 0, 'no card for a plan that can\'t start');
  assert.match(await hand(w, id, plan, 'submit_plan', PLAN), /Plan accepted/);
  assert.equal(w.card().kind, 'plan');
});

test('a quick fix\'s scope with an unusable repo goes back to the fixer', async (t) => {
  const w = world({ ports: { checkRepo: async (r) => notTop(r) } }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'fix', request: { text: 'x' } }); await w.p.settled(id);
  await assert.rejects(w.p.submit(w.last('scope').scope, 'submit_scope', { ...SCOPE, repo: SUB }), /not its top folder/);
  assert.equal(w.job(id).state, 'scoping');
});

test('no working copy: Neon re-plans on its own once; then a blocked card; the same error straight back drops Retry; Re-plan takes a note', async (t) => {
  let bad = true;
  const w = world({ ports: { worktree: { create: async (job) => { if (bad) throw new Error(`${job.repo} is not the top folder of a git repository (that is /home/owner)`); return { device: 'host', repo: job.repo, root: `/home/owner/neon-jobs/${job.id}` }; }, commit: async () => {}, discard: async () => { w.calls.discard += 1; } } } }); t.after(w.cleanup);
  const id = await approved(w);
  // 1. On its own: back to planning with the error, the grant gone, a plan run that knows what went wrong.
  assert.equal(w.job(id).state, 'planning'); assert.ok(w.job(id).grant, 'the old grant stays until the new plan card is answered (nothing runs before)');
  assert.equal(w.runs.filter((r) => r.purpose === 'work').length, 0, 'no step ran');
  const p2 = w.last('plan');
  assert.match(p2.task.problem, /Neon couldn't make the job's working copy of \/home\/owner\/demo: .*not the top folder/);
  assert.equal(p2.task.previous.repo, '/home/owner/demo'); assert.deepEqual(p2.task.done, []);
  assert.ok(w.p.events(id).some((e) => e.type === 'replan-job' && e.by === 'neon'));
  await hand(w, id, p2, 'submit_plan', PLAN);
  assert.equal(w.card().kind, 'plan'); assert.match(w.card().data.redo.why, /working copy/); assert.equal(w.card().data.redo.by, 'neon');
  // 2. Approved again and it still fails: only once on its own, so now a card, with all three choices.
  await answer(w, id, 'approve');
  assert.equal(w.job(id).state, 'blocked'); assert.deepEqual(w.card().choices, ['retry', 'replan', 'cancel']); assert.equal(w.card().data.repeat, undefined);
  // 3. Retry fails the same way at once (no model ran): that card has no Retry.
  await answer(w, id, 'retry');
  assert.equal(w.job(id).state, 'blocked'); assert.deepEqual(w.card().choices, ['replan', 'cancel']); assert.equal(w.card().data.repeat, 1);
  await assert.rejects(w.p.answer(id, w.card().id, 'retry'), /isn't a choice on this blocked card/);
  // 4. Re-plan with a note: the orchestrator gets the error and the note; the next plan is approved and the work starts.
  await answer(w, id, 'replan', 'Use the repo\'s top folder.');
  assert.equal(w.job(id).state, 'planning');
  assert.equal(w.last('plan').task.note, 'Use the repo\'s top folder.'); assert.match(w.last('plan').task.problem, /not the top folder/);
  bad = false;
  await hand(w, id, w.last('plan'), 'submit_plan', PLAN); await answer(w, id, 'approve');
  assert.equal(w.job(id).state, 'executing'); assert.equal(w.last('work').step, 's1');
});

test('Retry stays on a card whose error came back after a model ran (a quota that hadn\'t reset is worth retrying)', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  const quota = () => { w.last('work').end({ ok: false, error: 'You\'ve hit your usage limit' }); return w.p.settled(id); };
  await quota(); await quota(); // the coder's stand-in, then its fallback
  while (w.job(id).state !== 'blocked') await quota();
  const first = w.card(); assert.ok(first.choices.includes('retry'));
  await answer(w, id, 'retry'); await quota();
  assert.equal(w.job(id).state, 'blocked'); assert.ok(w.card().choices.includes('retry'), 'a run went in between, so Retry is still offered');
});

test('a stuck job\'s "Adjust the plan": the orchestrator sees what passed and carries on from there', async (t) => {
  let diffFails = false;
  const w = world({ ports: { diff: async ({ step }) => { if (diffFails) throw new Error('git diff: index.lock exists'); return step.files.map((path) => ({ path, added: 1, removed: 0 })); } } }); t.after(w.cleanup);
  const id = await approved(w);
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'Added greet()' }); await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  diffFails = true;
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'README' });
  assert.equal(w.job(id).state, 'blocked'); assert.deepEqual(w.card().choices, ['retry', 'replan', 'cancel']);
  await answer(w, id, 'replan', 'The lock is gone now.');
  const a = w.last('adapt');
  assert.equal(w.job(id).state, 'adapting');
  assert.deepEqual(a.task.steps.map((s) => [s.id, s.state, s.summary ?? null]), [['s1', 'passed', 'Added greet()'], ['s2', 'pending', 'README']]);
  assert.equal(a.task.trigger.note, 'The lock is gone now.'); assert.match(a.task.trigger.text, /index\.lock exists/);
  diffFails = false;
  await hand(w, id, a, 'submit_adjust', { reason: 'It was a stale lock.', actions: [{ type: 'retry', step: 's2' }] });
  assert.deepEqual([w.job(id).plan.version, w.last('work').step], [2, 's2']);
});

test('from the chat: replan a blocked job or a plan on its card; restart one that ended; a running job can\'t be re-planned', async (t) => {
  const w = world({ ports: { worktree: { create: async () => { throw new Error('no such repo'); }, commit: async () => {}, discard: async () => {} } } }); t.after(w.cleanup);
  const id = await approved(w);
  // Waiting on the re-plan's card: send it back with a note (one is required).
  await hand(w, id, w.last('plan'), 'submit_plan', PLAN);
  await assert.rejects(w.p.replan(id, {}), /Say what should change/);
  await w.p.replan(id, { note: 'Smaller, please.', by: 'chat' }); await w.p.settled(id);
  assert.equal(w.job(id).state, 'planning'); assert.equal(w.last('plan').task.note, 'Smaller, please.'); assert.equal(w.job(id).card, null);
  // Blocked: re-planned around the reason.
  await hand(w, id, w.last('plan'), 'submit_plan', PLAN); await answer(w, id, 'approve');
  assert.equal(w.job(id).state, 'blocked');
  await w.p.replan(id, { note: 'Pick a real repo.', by: 'chat' }); await w.p.settled(id);
  assert.equal(w.job(id).state, 'planning'); assert.match(w.last('plan').task.problem, /no such repo/); assert.equal(w.job(id).redo.by, 'chat');
  await assert.rejects(w.p.replan(id, { note: 'x' }), /isn't stuck/, 'a job being planned is not stuck');
  await assert.rejects(w.p.restart(id), /only a job or quick fix that ended unfinished/);
  // Ended: restart is a new job, planned with the old plan and what ended it.
  await w.p.cancel(id, 'Cancelled.'); await w.p.settled(id);
  await assert.rejects(w.p.replan(id, { note: 'x' }), /has ended \(cancelled\)\. Use restart/);
  const id2 = await w.p.restart(id, { note: 'Try again in the top folder.', by: 'chat' }); await w.p.settled(id2);
  assert.notEqual(id2, id); assert.equal(w.job(id2).state, 'planning'); assert.equal(w.job(id2).from.job, id);
  const p = w.last('plan');
  assert.equal(p.task.from, id); assert.equal(p.task.previous.goal, 'Add a greeting'); assert.equal(p.task.problem, 'Cancelled.'); assert.equal(p.task.note, 'Try again in the top folder.');
  await hand(w, id2, p, 'submit_plan', PLAN);
  assert.equal(w.card().data.from, id);
});

// ---- student data and walls (2026-11-30: a cloud job on batch-grader, a repo walled as student data by name. The first plan's
// files were checked without its repo, so the wall missed them; Codex then worked in the job's copy, which the wall didn't
// recognise; and every re-plan was rejected for the wall, which a cloud orchestrator can't plan around.)
const GRADER = '/home/owner/batch-grader';
const graderWall = (p, job) => { const abs = `${job.repo ?? ''}/${p}`; if (/(^|\/)\.env/.test(p)) return 'secrets'; return !job.local && abs.startsWith(GRADER) ? 'student data' : null; };

test('a first plan\'s files are checked against the walls of the plan\'s own repo', async (t) => {
  const seen = [];
  const w = world({ ports: { isWalled: (p, job) => { seen.push(`${job.repo}/${p}`); return graderWall(p, job); } } }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'x' } }); await w.p.settled(id);
  await assert.rejects(w.p.submit(w.last('plan').scope, 'submit_plan', { ...PLAN, steps: [{ ...STEP1, files: ['.env.example'] }] }), /\.env\.example is behind a wall \(secrets\)/);
  assert.ok(seen.includes('/home/owner/demo/.env.example'), 'checked as a path in the plan\'s repo, not as "/.env.example"');
});

test('a cloud job that reaches student data goes local: the cloud run stops and a local orchestrator plans it; the plan card says so', async (t) => {
  const w = world({ ports: { isWalled: graderWall } }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'point the grader at flash' } }); await w.p.settled(id);
  const cloud = w.last('plan'); assert.equal(cloud.engine, 'claude');
  const text = await hand(w, id, cloud, 'submit_plan', { ...PLAN, repo: GRADER, steps: [{ ...STEP1, files: ['app/config.py'] }] });
  assert.match(text, /This repo is private, so Neon moved the job to local models/);
  assert.equal(w.job(id).local, true); assert.equal(w.keyring.resolve(cloud.key), undefined);
  const local = w.last('plan');
  assert.notEqual(local, cloud); assert.equal(local.scope.purpose, 'plan');
  assert.notEqual(local.engine, 'claude'); assert.notEqual(local.engine, 'codex');
  assert.match(local.task.problem, /batch-grader matches the private-data list, so this job runs on local models only/);
  assert.equal(local.task.previous.repo, GRADER);
  await hand(w, id, local, 'submit_plan', { ...PLAN, repo: GRADER, steps: [{ ...STEP1, files: ['app/config.py'] }] });
  assert.equal(w.card().kind, 'plan'); assert.equal(w.card().data.local, true);
  await answer(w, id, 'approve');
  const work = w.last('work'); assert.notEqual(work.engine, 'codex'); assert.notEqual(work.engine, 'claude');
  assert.equal(work.scope.cls, 'local');
});

test('a quick fix whose scope reaches student data: a local fixer carries on; a cloud fixer hands it to a local one', async (t) => {
  const w = world({ ports: { isWalled: graderWall } }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'fix', request: { text: 'x' } }); await w.p.settled(id);
  const scope = w.last('scope'); assert.equal(scope.scope.cls, 'local', 'the default fixer is local');
  await hand(w, id, scope, 'submit_scope', { ...SCOPE, repo: GRADER, files: ['app/config.py'] });
  assert.equal(w.job(id).local, true); assert.equal(w.job(id).state, 'fixing', 'the local fixer\'s scope stands');
  // A fixer on a cloud engine: its run stops, and the scope is sized again by a local role.
  const cfg = defaultPipeline(); cfg.roles.fixer = { ...cfg.roles.fixer, engine: 'codex', model: cfg.roles.codexcoder?.model ?? 'default', fallback: null };
  const w2 = world({ config: cfg, ports: { isWalled: graderWall } }); t.after(w2.cleanup);
  const id2 = await w2.p.start({ lane: 'fix', request: { text: 'x' } }); await w2.p.settled(id2);
  const cloud = w2.last('scope'); assert.equal(cloud.scope.cls, 'cloud');
  assert.match(await hand(w2, id2, cloud, 'submit_scope', { ...SCOPE, repo: GRADER, files: ['app/config.py'] }), /moved the fix to a local model/);
  assert.equal(w2.job(id2).local, true); const again = w2.last('scope'); assert.notEqual(again, cloud); assert.equal(again.scope.cls, 'local');
});

test('a plan whose check command can\'t run there goes back before the card; an adjustment that keeps being rejected says why it stopped', async (t) => {
  const w = world({ ports: { checkCommands: async (cmds) => cmds.filter((c) => c.startsWith('python ')).map((c) => `\`python\` isn't installed on host, so the check \`${c}\` could only fail (exit 127). Use python3.`) } }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'x' } }); await w.p.settled(id);
  const bad = { ...PLAN, steps: [{ ...STEP1, checks: [{ type: 'command', run: 'python -m pytest -q' }] }, STEP2] };
  await assert.rejects(w.p.submit(w.last('plan').scope, 'submit_plan', bad), /`python` isn't installed on host.*Use python3/);
  assert.equal(w.cards.length, 0);
  await hand(w, id, w.last('plan'), 'submit_plan', PLAN); await answer(w, id, 'approve');
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  const retryWithPython = { reason: 'x', actions: [{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: 'node --test test/greet.test.js' }, { type: 'command', run: 'python x.py' }] }] };
  for (let k = 0; k < 2; k++) { const a = w.last('adapt'); await assert.rejects(w.p.submit(a.scope, 'submit_adjust', retryWithPython), /isn't installed/); a.end(); await w.p.settled(id); }
  assert.equal(w.job(id).state, 'blocked');
  assert.match(w.card().data.reason, /The orchestrator couldn't adjust the plan: the run ended without submit_adjust; its last try was rejected: `python` isn't installed on host/);
});

test('Retry that ran the models again and ended the same way is off on the next card', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  const giveUp = () => hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'No way.', actions: [{ type: 'give_up', why: 'the API it needs is gone' }] });
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await giveUp();
  assert.equal(w.job(id).state, 'blocked'); assert.deepEqual(w.card().choices, ['retry', 'replan', 'cancel']); assert.match(w.card().data.reason, /couldn't find a way on: the API it needs is gone/);
  assert.equal(w.card().data.asked, true, 'its Retry is "Carry on as planned"');
  const works = w.runs.filter((r) => r.purpose === 'work').length;
  await answer(w, id, 'retry'); // carries on with the plan: s1 runs again (a plain retry, then the orchestrator)
  assert.deepEqual([w.job(id).state, w.runs.filter((r) => r.purpose === 'work').length], ['executing', works + 1]);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await giveUp();
  assert.equal(w.job(id).state, 'blocked'); assert.deepEqual(w.card().choices, ['replan', 'cancel']); assert.equal(w.card().data.after, 'retry');
});

test('live progress for the header chip: a run\'s tool calls are counted; status lists jobs going now and ones that ended in the last 15 minutes', async (t) => {
  const w = world({ ports: { checkCommands: async () => [] } }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.p.settled(id);
  const plan = w.last('plan');
  w.p.activity(plan.scope, 'read_file'); w.p.activity(plan.scope, 'list_dir');
  w.p.activity({ job: id, run: 'run-old' }, 'read_file'); // a run that isn't the current one doesn't count
  let s = w.p.status().find((x) => x.id === id);
  assert.deepEqual([s.state, s.run.purpose, s.run.role, s.run.engine, s.run.calls, s.run.lastTool], ['planning', 'plan', 'Orchestrator', 'Claude Code', 2, 'list_dir']);
  assert.equal(s.title, 'add a greeting'); assert.equal(s.run.startedAt, new Date(T0).toISOString());
  await assert.rejects(w.p.submit(plan.scope, 'submit_plan', { ...PLAN, steps: [{ ...STEP1, files: ['secrets/x'] }] }));
  s = w.p.status().find((x) => x.id === id);
  assert.equal(s.run.rejected, 1); assert.match(s.run.lastRejection, /secrets/); assert.equal(s.planTries, 1);
  await hand(w, id, plan, 'submit_plan', PLAN);
  s = w.p.status().find((x) => x.id === id);
  assert.equal(s.run, null); assert.deepEqual(s.card, { kind: 'plan' }); assert.equal(s.title, 'Add a greeting', 'the plan\'s goal once there is one');
  await answer(w, id, 'approve');
  s = w.p.status().find((x) => x.id === id);
  assert.deepEqual(s.steps, { done: 0, total: 2, current: { id: 's1', title: 'Add greet()', state: 'running' } });
  await w.p.cancel(id); await w.p.settled(id);
  assert.equal(w.p.status().find((x) => x.id === id).state, 'cancelled', 'an ended job stays a while');
  w.clock += 16 * 60000;
  assert.equal(w.p.status().find((x) => x.id === id), undefined, 'and then goes');
});

test('job: done means landed: work the checkout cannot take waits on a card (retry the merge, or keep it on its branch)', async (t) => {
  const w = world(); t.after(w.cleanup);
  w.shipQueue.push({ ok: true, text: 'Not merged: the checkout has uncommitted edits in docker-compose.yml. The work is on branch job/x in /home/owner/demo.', unmerged: { why: 'the checkout has uncommitted edits in docker-compose.yml', branch: 'job/x', repo: '/home/owner/demo' } });
  const id = await approved(w);
  await hand(w, id, w.last('work'), 'submit_result', { step: 's1', summary: 'Added greet()' });
  await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'Wrote the README section' });
  await hand(w, id, w.last('accept'), 'submit_acceptance', { accept: true, reasons: 'Both steps do what the goal says.' });

  const job = w.job(id);
  assert.equal(job.state, 'awaiting_merge_card');
  const card = w.card();
  assert.equal(card.kind, 'unmerged');
  assert.deepEqual(card.data, { why: 'the checkout has uncommitted edits in docker-compose.yml', branch: 'job/x', repo: '/home/owner/demo' });
  assert.deepEqual(card.choices, ['retry_merge', 'keep_branch']);
  assert.equal(w.calls.ship, 1);

  await answer(w, id, 'retry_merge');
  const done = w.job(id);
  assert.equal(done.state, 'done');
  assert.equal(done.outcome.text, 'Pushed, deployed and verified.');
  assert.equal(w.calls.ship, 2);

  const w2 = world(); t.after(w2.cleanup);
  w2.shipQueue.push({ ok: true, text: 'Not merged: the checkout has uncommitted edits in docker-compose.yml. The work is on branch job/x in /home/owner/demo.', unmerged: { why: 'the checkout has uncommitted edits in docker-compose.yml', branch: 'job/x', repo: '/home/owner/demo' } });
  const id2 = await approved(w2);
  await hand(w2, id2, w2.last('work'), 'submit_result', { step: 's1', summary: 'Added greet()' });
  await hand(w2, id2, w2.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  await hand(w2, id2, w2.last('work'), 'submit_result', { summary: 'Wrote the README section' });
  await hand(w2, id2, w2.last('accept'), 'submit_acceptance', { accept: true, reasons: 'Both steps do what the goal says.' });

  await answer(w2, id2, 'keep_branch');
  const done2 = w2.job(id2);
  assert.equal(done2.state, 'done');
  assert.match(done2.outcome.text, /^Done, not merged: the checkout has uncommitted edits in docker-compose\.yml\. The work stays on branch job\/x in \/home\/owner\/demo\.$/);
  assert.equal(w2.calls.ship, 1);
});

// ---- the permissions card (core/pipeline/permissions.mjs): after the plan card on every job, before anything runs.
const permPorts = (over = {}) => ({ rootOf: (job) => job.worktree?.root ?? `/home/owner/neon-jobs/${job.id}`, homeDir: () => '/home/owner', checkCredentials: () => [], credentialStatus: async () => ({ ok: true, missing: [] }),
  pushAccess: async () => null, credentialDevice: () => 'host', credentialsFor: () => [{ name: 'railway-mre', description: 'Rental app deploys', device: 'host', commands: ['railway status (runs directly)'] }], ...over });
const withSecretMarks = (t) => { applySecretMarks({ home: '/home/owner' }); t.after(() => setExtraRules(null)); };
const tap = async (w, id, choice, note) => { await w.p.answer(id, w.card().id, choice, { note }); await w.p.settled(id); }; // one card only (answer() also approves the permissions card)
const PW_STEP = { ...STEP1, kind: 'codeN', files: ['src/greet.js', 'src/ChangePasswordForm.js'] };

test('permissions: with default empty secret rules, name-matching files need no lift on the permissions card', async (t) => {
  const w = world({ ports: permPorts() }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.p.settled(id);
  await hand(w, id, w.last('plan'), 'submit_plan', { ...PLAN, steps: [PW_STEP, STEP2] });
  await tap(w, id, 'approve');
  assert.deepEqual(w.card().data.lift, []);
});

test('permissions: every job gets the card after its plan card; a file matched by opted-in secret name rules is listed, approved once, and carried on the job\'s keys', async (t) => {
  withSecretMarks(t);
  const w = world({ ports: permPorts() }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.p.settled(id);
  assert.equal(w.last('plan').task.credentials[0].name, 'railway-mre', 'the orchestrator is told which credentials it may name');
  await hand(w, id, w.last('plan'), 'submit_plan', { ...PLAN, steps: [PW_STEP, STEP2] });
  await tap(w, id, 'approve');
  assert.equal(w.job(id).state, 'awaiting_permissions_card'); assert.equal(w.last('work'), undefined, 'nothing runs before it is approved');
  const c = w.card();
  assert.deepEqual([c.kind, c.choices, c.data.ready, c.data.step], ['permissions', ['approve', 'change', 'cancel'], true, null]);
  assert.deepEqual(c.data.lift, [{ path: 'src/ChangePasswordForm.js', why: 'a file step s1 changes' }]);
  await tap(w, id, 'approve');
  const job = w.job(id);
  assert.deepEqual([job.state, job.grant.lift], ['executing', ['src/ChangePasswordForm.js']]);
  assert.deepEqual(w.last('work').scope.lift, { root: `/home/owner/neon-jobs/${id}`, paths: ['src/ChangePasswordForm.js'] }, 'the worker\'s key carries it to the device');
  assert.equal(w.last('work').scope.credentials, null);
  w.checkQueue.push(0); await hand(w, id, w.last('work'), 'submit_result', { summary: 'done' });
  assert.deepEqual(w.last('review').scope.lift, { root: `/home/owner/neon-jobs/${id}`, paths: ['src/ChangePasswordForm.js'] }, 'a reviewer reads it too');
  assert.deepEqual(w.cards.map((x) => x.kind), ['plan', 'permissions'], 'one permissions card, not one per step');
});

test('permissions: what no card can allow (a .env file, a word matched by opted-in secret rules outside a path) goes back to the orchestrator before the user sees anything', async (t) => {
  withSecretMarks(t);
  const w = world({ ports: permPorts({ checkCredentials: (needs) => needs.filter((n) => n.name === 'nope').map(() => 'needs.credentials: there is no credential "nope" open to this job.') }) }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.p.settled(id);
  const bad = { ...PLAN, steps: [{ ...STEP1, kind: 'codeN', files: ['src/greet.js', 'config/.env.example'], checks: [{ type: 'command', run: 'node --test test/greet.test.js --test-name-pattern=password' }] }, STEP2], needs: { credentials: [{ name: 'nope', commands: ['nope deploy'], why: 'ship it' }] } };
  const err = await w.p.submit(w.last('plan').scope, 'submit_plan', bad).then(() => null, (e) => e.message);
  assert.match(err, /config\/\.env\.example is a kind of file Neon and the device never let anyone read or change/);
  assert.match(err, /--test-name-pattern=password` has "token", "secret", "credential" or "password" in it outside a path in the repo/);
  assert.match(err, /there is no credential "nope"/);
  assert.deepEqual([w.job(id).state, w.cards.length], ['planning', 0]);
  // A test file named for what it tests is a path: that is something the user can allow, so it goes on the card instead.
  await hand(w, id, w.last('plan'), 'submit_plan', { ...PLAN, steps: [{ ...STEP1, checks: [{ type: 'command', run: 'node --test test/token.test.js' }] }, STEP2] });
  await tap(w, id, 'approve');
  assert.deepEqual(w.card().data.lift, [{ path: 'test/token.test.js', why: 'named by step s1: node --test test/token.test.js' }]);
});

test('permissions: a credential whose token isn\'t saved blocks the start until Check again finds it; approved, only its exact commands reach the worker', async (t) => {
  let saved = false;
  const w = world({ ports: permPorts({ credentialStatus: async (name) => (saved ? { ok: true, missing: [] } : { ok: false, missing: [`RAILWAY_TOKEN: the token "${name}" isn't saved yet (Settings > Tokens)`] }) }) }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'deploy the rental app' } }); await w.p.settled(id);
  await hand(w, id, w.last('plan'), 'submit_plan', { ...PLAN, needs: { credentials: [{ name: 'railway-mre', commands: ['railway status'], why: 'check the deploy' }] } });
  assert.deepEqual(w.card().data.needs, { credentials: [{ name: 'railway-mre', commands: ['railway status'], why: 'check the deploy' }] }, 'the plan card shows it too');
  await tap(w, id, 'approve');
  let c = w.card();
  assert.deepEqual([c.kind, c.choices, c.data.ready], ['permissions', ['recheck', 'change', 'cancel'], false], 'no Approve while something is missing');
  assert.deepEqual(c.data.credentials, [{ name: 'railway-mre', commands: ['railway status'], why: 'check the deploy', ok: false, missing: ['RAILWAY_TOKEN: the token "railway-mre" isn\'t saved yet (Settings > Tokens)'] }]);
  await tap(w, id, 'recheck');
  assert.deepEqual([w.job(id).state, w.card().choices], ['awaiting_permissions_card', ['recheck', 'change', 'cancel']], 'still missing: the card comes back as it was');
  saved = true; await tap(w, id, 'recheck');
  c = w.card(); assert.deepEqual([c.choices, c.data.ready, c.data.credentials[0].ok], [['approve', 'change', 'cancel'], true, true]);
  await tap(w, id, 'approve');
  assert.deepEqual(w.job(id).grant.credentials, { 'railway-mre': ['railway status'] });
  const work = w.last('work');
  assert.deepEqual(work.scope.credentials, { 'railway-mre': ['railway status'] });
  assert.deepEqual(work.task.credentials, [{ name: 'railway-mre', device: 'host', commands: ['railway status'] }], 'and the worker is told');
  const { checkFence } = await import('../core/pipeline/fence.mjs');
  assert.deepEqual(checkFence('run_command', { device: 'host', command: 'railway status', credential: 'railway-mre' }, work.scope), { device: 'host', command: 'railway status', credential: 'railway-mre' });
  assert.throws(() => checkFence('run_command', { device: 'host', command: 'railway up', credential: 'railway-mre' }, work.scope), /approved only these commands with railway-mre: railway status/);
  assert.throws(() => checkFence('run_command', { device: 'host', command: 'railway status', credential: 'horde-db' }, work.scope), /didn't approve credential horde-db \(it approved: railway-mre\)/);
  w.checkQueue.push(0); await hand(w, id, work, 'submit_result', { summary: 'ok' });
  assert.equal(w.last('review').scope.credentials, null, 'only a run that edits may use a credential');
});

test('permissions: a push that can\'t reach its remote blocks the start; Change the plan sends it back with what the card asked for', async (t) => {
  const w = world({ ports: permPorts({ pushAccess: async () => ({ ok: false, text: 'origin can\'t be reached with this machine\'s login: Permission denied (publickey)' }) }) }); t.after(w.cleanup);
  const id = await approved(w);
  assert.deepEqual([w.job(id).state, w.card().choices, w.card().data.push.ok], ['awaiting_permissions_card', ['recheck', 'change', 'cancel'], false], 'the test helper could not approve it: nothing is ready');
  await tap(w, id, 'change', 'Don\'t push; I will.');
  assert.equal(w.job(id).state, 'planning');
  const task = w.last('plan').task;
  assert.match(task.problem, /sent the plan back from its permissions card\. It asked for: push: origin can't be reached .*publickey/);
  assert.equal(task.note, 'Don\'t push; I will.');
  await hand(w, id, w.last('plan'), 'submit_plan', { ...PLAN, ship: { profile: 'demo', push: false } });
  assert.match(w.card().data.redo.why, /permissions card/, 'the new plan card says why it was redone');
});

test('permissions: a step that gains a protected path mid-job gets a card for just that, before it runs', async (t) => {
  withSecretMarks(t);
  const w = world({ ports: permPorts() }); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  const add = { type: 'add_step', after: 's1', new_step: { id: 'tok', kind: 'codeN', title: 'Token store', spec: 'x', files: ['src/token-store.js'], checks: [{ type: 'command', run: 'node --test test/token-store.test.js' }] } };
  const said = await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'The greeting needs a token store first.', actions: [{ type: 'skip_step', step: 's1', why: 'replaced by tok' }, add] });
  assert.match(said, /Adjusted/);
  const c = w.card();
  assert.deepEqual([w.job(id).state, c.kind, c.data.step, c.choices], ['awaiting_permissions_card', 'permissions', 'tok', ['approve', 'change', 'cancel']]);
  assert.deepEqual(c.data.lift.map((l) => l.path), ['src/token-store.js', 'test/token-store.test.js']);
  assert.equal(w.runs.filter((r) => r.purpose === 'work').length, 2, 'the new step hasn\'t started');
  await tap(w, id, 'approve');
  assert.deepEqual([w.job(id).state, w.last('work').step, w.last('work').scope.lift.paths], ['executing', 'tok', ['src/token-store.js', 'test/token-store.test.js']]);
});

test('permissions: "No, find another way" on a mid-job card adjusts the plan; a restart shows the waiting card again', async (t) => {
  withSecretMarks(t);
  const w = world({ ports: permPorts() }); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'x', actions: [{ type: 'skip_step', step: 's1', why: 'replaced' }, { type: 'add_step', after: 's1', new_step: { id: 'pw', kind: 'code1', title: 'Password form', spec: 'x', files: ['src/password.js'], checks: [{ type: 'command', run: 'npm test' }] } }] });
  assert.deepEqual([w.card().kind, w.card().data.step, w.card().data.lift.map((l) => l.path)], ['permissions', 'pw', ['src/password.js']]);
  const w2 = world({ dir: w.dir, clock: w.clock, ports: permPorts() }); // Neon restarts while the card waits
  await w2.p.resumeAll(); await w2.p.settled(id);
  assert.deepEqual([w2.job(id).state, w2.card().kind, w2.card().data.step], ['awaiting_permissions_card', 'permissions', 'pw']);
  await tap(w2, id, 'change', 'Leave the password form alone.');
  assert.equal(w2.job(id).state, 'adapting');
  assert.match(w2.last('adapt').task.trigger.text, /the user didn't approve what step pw needs .*Find a way that doesn't need it \(their note: Leave the password form alone\.\)/);
});

test('permissions: a quick fix that touches a file matched by opted-in secret name rules becomes a job (a fix has no permissions card)', async (t) => {
  withSecretMarks(t);
  const w = world({ ports: permPorts() }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'fix', request: { text: 'fix the password form' } }); await w.p.settled(id);
  assert.match(await hand(w, id, w.last('scope'), 'submit_scope', { ...SCOPE, files: ['src/ChangePasswordForm.js'] }), /bigger than a quick fix/);
  assert.deepEqual([w.job(id).lane, w.job(id).state], ['job', 'planning']);
  assert.match(w.job(id).promotedFrom.reason, /src\/ChangePasswordForm\.js, which needs the user's OK on a job's permissions card/);
});

test('permissions: the chat can send a job back from its permissions card with a note (pipeline_jobs replan), like "Change the plan"', async (t) => {
  withSecretMarks(t);
  const w = world({ ports: permPorts() }); t.after(w.cleanup);
  const id = await w.p.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.p.settled(id);
  await hand(w, id, w.last('plan'), 'submit_plan', { ...PLAN, steps: [PW_STEP, STEP2] });
  await tap(w, id, 'approve');
  await assert.rejects(w.p.replan(id, { note: '' }), /Say what should change/);
  await w.p.replan(id, { note: 'Leave the password form out.', by: 'claude' }); await w.p.settled(id);
  const job = w.job(id);
  assert.deepEqual([job.state, job.card, job.pendingPermissions], ['planning', null, null]);
  assert.match(w.last('plan').task.problem, /permissions card\. It asked for: src\/ChangePasswordForm\.js/); assert.equal(w.last('plan').task.note, 'Leave the password form out.');
  assert.ok(w.p.events(id).some((e) => e.type === 'answer' && e.kind === 'permissions' && e.choice === 'change' && e.by === 'claude'));
});

test('the orchestrator asks and the user taps Retry ("Carry on as planned"): the plan runs on as it stands, no adjustment spent, not the same question again (job-b37d458dc6)', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Blocked outside the code.', actions: [{ type: 'ask_user', question: 'Allow that path in the gateway, then tell me.' }] });
  const adapts = w.runs.filter((r) => r.purpose === 'adapt').length, used = w.job(id).counters.adjustments;
  assert.deepEqual([w.job(id).state, w.card().data.asked], ['blocked', true]);
  await answer(w, id, 'retry'); // the user fixed it outside the job
  assert.equal(w.runs.filter((r) => r.purpose === 'adapt').length, adapts, 'the orchestrator is not asked the same thing again');
  assert.equal(w.job(id).counters.adjustments, used, 'no adjustment spent');
  assert.deepEqual([w.job(id).state, w.last('work').step], ['executing', 's1']);
  w.checkQueue.push(0); await hand(w, id, w.last('work'), 'submit_result', { summary: 'works now' });
  assert.equal(w.job(id).steps[0].state === 'reviewing' || w.job(id).steps[0].state === 'passed', true, 'and the step goes on through its checks');
});

test('a question card raised before that change (resume "adapt") also carries on after a restart, and says so on its button', async (t) => {
  const w = world(); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'x', actions: [{ type: 'ask_user', question: 'Allow the path?' }] });
  const file = join(w.dir, 'jobs', id, 'state.json'), st = JSON.parse(readFileSync(file, 'utf8'));
  st.blocked.resume = 'adapt'; delete st.card.data.asked; writeFileSync(file, JSON.stringify(st)); // how job-b37d458dc6's card was stored
  const w2 = world({ dir: w.dir, clock: w.clock }); await w2.p.resumeAll(); await w2.p.settled(id);
  assert.deepEqual([w2.job(id).state, w2.card().kind, w2.card().data.asked], ['blocked', 'blocked', true]);
  const adapts = w2.runs.filter((r) => r.purpose === 'adapt').length;
  await w2.p.answer(id, w2.card().id, 'retry'); await w2.p.settled(id);
  assert.deepEqual([w2.job(id).state, w2.last('work')?.step, w2.runs.filter((r) => r.purpose === 'adapt').length], ['executing', 's1', adapts]);
});

test('orchestrator out of quota: stand-in then fallback engine, cloudRuns refunded, and check-change review falls back to an adjust card (job-b37d458dc6)', async (t) => {
  const cfg = defaultPipeline(); cfg.roles.orchestrator.model = 'claude-opus-5-5'; cfg.roles.orchestrator.standin = 'claude-sonnet-5-5'; cfg.roles.reviewer.fallback = 'orchestrator';
  const w = world({ config: cfg }); t.after(w.cleanup);
  const QUOTA = { ok: false, error: "You've hit your 5-hour limit · resets 11:50am (America/Chicago)" };
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  assert.equal(w.job(id).state, 'adapting');
  const cloudBefore = w.job(id).counters.cloudRuns; // Opus adapt run is in flight (already counted once)
  w.last('adapt').end(QUOTA); await w.p.settled(id); // Opus out -> Sonnet stand-in
  assert.deepEqual([w.last('adapt').roleId, w.last('adapt').model, w.last('adapt').standin], ['orchestrator', 'claude-sonnet-5-5', true]);
  assert.equal(w.job(id).counters.cloudRuns, cloudBefore, 'quota failure refunded its cloud run');
  w.last('adapt').end(QUOTA); await w.p.settled(id); // Sonnet out too -> fallback role (codexcoder on Codex)
  assert.deepEqual([w.last('adapt').roleId, w.last('adapt').engine], ['codexcoder', 'codex']);
  assert.equal(w.job(id).counters.cloudRuns, cloudBefore, 'second quota failure also refunded');
  // Fallback changes a step's check -> reviewer (agy) reviews it, hits quota -> falls back to orchestrator (claude), hits quota -> user gets an adjust card instead of waiting for quota.
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Fix broken node --test folder check.', actions: [{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: `node --test 'test/*.test.js'` }] }] });
  assert.equal(w.last('review').roleId, 'reviewer');
  w.last('review').end(QUOTA); await w.p.settled(id); // reviewer (agy) out -> orchestrator (claude)
  assert.equal(w.last('review').roleId, 'orchestrator');
  w.last('review').end(QUOTA); await w.p.settled(id); // Opus out -> Sonnet
  w.last('review').end(QUOTA); await w.p.settled(id); // Sonnet out; no third engine -> adjust card
  assert.equal(w.job(id).state, 'awaiting_adjust_card');
  assert.equal(w.card().data.noReviewer, true); assert.match(w.card().data.why[0], /out of quota, so you decide/);
  await answer(w, id, 'approve');
  assert.deepEqual([w.job(id).state, w.job(id).plan.version, w.last('work').step], ['executing', 2, 's1']);
});

test('quota block: drops Adjust the plan, refuses chat replan, preserves adaptTrigger, and upgrades saved cards on restart (job-b37d458dc6)', async (t) => {
  const cfg = defaultPipeline(); cfg.roles.orchestrator.fallback = '';
  const w = world({ config: cfg }); t.after(w.cleanup);
  const QUOTA = { ok: false, error: "You've hit your 5-hour limit · resets 11:50am" };
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  const triggerBefore = w.job(id).adaptTrigger;
  w.last('adapt').end(QUOTA); await w.p.settled(id); // Sonnet (no standin, no fallback) -> blocked (transient)
  assert.equal(w.job(id).state, 'blocked');
  assert.deepEqual(w.card().choices, ['retry', 'cancel'], 'no Adjust the plan on a quota block');
  assert.equal(w.card().data.transient, true);
  await assert.rejects(w.p.answer(id, w.card().id, 'replan'), /isn't a choice on this blocked card/);
  await assert.rejects(w.p.replan(id, { note: 'try again' }), /waiting for quota to reset/);
  assert.deepEqual(w.job(id).adaptTrigger, triggerBefore, 'adaptTrigger stays intact');
  // A legacy quota card saved before this fix (with replan still in choices) drops replan after a restart.
  const file = join(w.dir, 'jobs', id, 'state.json'), st = JSON.parse(readFileSync(file, 'utf8'));
  delete st.blocked.transient; delete st.card.data.transient; st.card.choices = ['retry', 'replan', 'cancel'];
  writeFileSync(file, JSON.stringify(st));
  const w2 = world({ dir: w.dir, clock: w.clock, config: cfg }); await w2.p.resumeAll(); await w2.p.settled(id);
  assert.deepEqual([w2.card().choices, w2.card().data.transient], [['retry', 'cancel'], true]);
});

test('ask_user does not consume the job\'s adjustment budget', async (t) => {
  const w = world({ config: Object.assign(defaultPipeline(), { adjust: 1 }) }); t.after(w.cleanup);
  const id = await approved(w);
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  await hand(w, id, w.last('adapt'), 'submit_adjust', { reason: 'Need clarification.', actions: [{ type: 'ask_user', question: 'Use v2?' }] });
  assert.equal(w.job(id).counters.adjustments, 0, 'asking the user did not spend an adjustment');
  await answer(w, id, 'retry');
  // Next real failure still gets its automatic adjustment instead of immediately hitting the cap.
  for (let i = 0; i < 2; i++) { w.checkQueue.push(1); await hand(w, id, w.last('work'), 'submit_result', { summary: 'no' }); }
  assert.equal(w.job(id).state, 'adapting');
  assert.equal(w.job(id).counters.adjustments, 1);
});

test('commit failure after checks and review pass: Retry retries only git commit without re-running worker or reviewer (job-b37d458dc6)', async (t) => {
  let failCommit = true, commits = 0;
  const w = world({ ports: { stepPassed: async () => { commits += 1; if (failCommit) throw new Error('index.lock exists'); } } }); t.after(w.cleanup);
  const id = await approved(w);
  await hand(w, id, w.last('work'), 'submit_result', { summary: 'added greet' });
  await hand(w, id, w.last('review'), 'submit_review', { verdict: 'pass', defects: [] });
  assert.equal(w.job(id).state, 'blocked');
  assert.equal(w.job(id).steps[0].state, 'committing');
  assert.match(w.card().data.reason, /Step s1 passed checks and review, but committing failed: index\.lock exists/);
  const worksBefore = w.runs.filter((r) => r.purpose === 'work').length;
  const reviewsBefore = w.runs.filter((r) => r.purpose === 'review').length;
  failCommit = false;
  await answer(w, id, 'retry');
  assert.equal(commits, 2, 'only the commit was retried');
  assert.equal(w.runs.filter((r) => r.purpose === 'work' && r.step === 's1').length, worksBefore, 'step s1 was not re-coded');
  assert.equal(w.runs.filter((r) => r.purpose === 'review').length, reviewsBefore, 'step s1 was not re-reviewed');
  assert.deepEqual([w.job(id).steps[0].state, w.last('work').step], ['passed', 's2']);
});
