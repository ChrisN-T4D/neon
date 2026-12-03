// pipeline_jobs (core/pipeline/jobs-tool.mjs): the chat engine sees the pipeline's jobs and steers a stuck or unfinished one
// (2026-11-30: after a job was cancelled the chat said "I can't see what happened to the job" and did the work itself).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { JOBS_TOOL, jobsNote, runJobsTool } from '../core/pipeline/jobs-tool.mjs';

const PLAN = { goal: 'Open Neon to the internet behind two-factor', repo: '/home/owner/lab', ship: { profile: 'lab' }, final_checks: [],
  steps: [{ id: 's1', kind: 'code1', title: 'Router file', spec: 'x', files: ['r.yml'], checks: [{ type: 'command', run: 'true' }] }] };

function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-jobs-tool-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runs = [], cards = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  const ports = {
    run: async ({ run, key, task }) => { let end; runs.push({ ...run, task, scope: keyring.resolve(key)?.pipeline, end: () => end({ ok: true }) }); return { done: new Promise((r) => { end = r; }) }; },
    card: async (c) => { cards.push(c); return `pcard-${cards.length}`; },
    worktree: { create: async () => { throw new Error('/home/owner/lab/sso is not the top folder of a git repository (that is /home/owner/lab)'); }, commit: async () => {}, discard: async () => {} },
  };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  const last = (p) => runs.filter((r) => r.purpose === p).at(-1);
  const plan = async (id, p = PLAN) => { await control.submit(last('plan').scope, 'submit_plan', p); last('plan').end(); await control.settled(id); };
  const tap = async (id, choice) => {
    const kind = control.get(id).card?.kind;
    await control.answer(id, control.get(id).card.id, choice); await control.settled(id);
    if (kind === 'plan' && /^approve/.test(choice) && control.get(id).state === 'awaiting_permissions_card') { await control.answer(id, control.get(id).card.id, 'approve'); await control.settled(id); } // every job: its permissions card
  };
  return { control, runs, cards, last, plan, tap };
}

test('the tool is offered with list, get, quotas, replan, restart, resend_card and retry', () => {
  assert.equal(JOBS_TOOL.name, 'pipeline_jobs');
  assert.deepEqual(JOBS_TOOL.inputSchema.properties.action.enum, ['list', 'get', 'read', 'steer', 'ready', 'cancel', 'quotas', 'replan', 'restart', 'resend_card', 'retry']);
});

test('list and get: state, why it stopped, and its events with a Retry loop folded into one block', async (t) => {
  const w = world(t);
  const id = await w.control.start({ lane: 'job', request: { text: 'make neon public' } }); await w.control.settled(id);
  await w.plan(id); await w.tap(id, 'approve'); // its working copy fails: Neon re-plans once on its own
  await w.plan(id); await w.tap(id, 'approve'); // fails again: blocked
  await w.tap(id, 'retry'); // straight back with no model run in between: that card has no Retry
  const short = id.slice(4);
  const list = await runJobsTool(w.control, { action: 'list' });
  assert.match(list, new RegExp(`^${short} · job · stuck, waiting on a card · .* · Open Neon to the internet behind two-factor · Neon couldn't make`));
  const got = JSON.parse(await runJobsTool(w.control, { action: 'get', job: short }));
  assert.equal(got.state, 'blocked'); assert.match(got.stuckBecause, /couldn't make the job's working copy of \/home\/owner\/lab: .*not the top folder/);
  assert.deepEqual(got.card, { kind: 'blocked', choices: ['replan', 'cancel'] }); assert.equal(got.youCan, 'resend_card, replan (with a note)');
  assert.ok(got.lastEvents.length <= 18); // 18: each approval is now two cards (plan, then permissions) assert.ok(got.lastEvents.some((l) => /replan-job: Neon couldn't make/.test(l)), got.lastEvents.join('\n'));
  await assert.rejects(runJobsTool(w.control, { action: 'get', job: 'nope' }), /There is no job nope/);
});

test('events: a block of lines that repeats is shown once with a count', async (t) => {
  const w = world(t);
  const id = await w.control.start({ lane: 'job', request: { text: 'x' } }); await w.control.settled(id);
  const evs = w.control.events(id);
  const fake = { ...w.control, get: () => ({ id, lane: 'job', state: 'blocked', request: { text: 'x' }, steps: [], blocked: { reason: 'r' }, card: null }),
    events: () => [...evs, ...Array.from({ length: 40 }, (_, i) => [{ at: `2026-11-30T15:14:${String(i).padStart(2, '0')}.000Z`, type: 'answer', choice: 'retry' }, { at: '2026-11-30T15:14:00.000Z', type: 'state', to: 'executing', reason: 'the owner asked to try again' }, { at: '2026-11-30T15:14:00.000Z', type: 'state', to: 'blocked', reason: 'same error' }, { at: '2026-11-30T15:14:00.000Z', type: 'card', kind: 'blocked' }]).flat()] };
  const got = JSON.parse(await runJobsTool(fake, { action: 'get', job: id }));
  const loop = got.lastEvents.find((l) => /answer retry \(this and the next 3 lines happened 40 times\)/.test(l));
  assert.ok(loop, got.lastEvents.join('\n')); assert.ok(got.lastEvents.length < 10);
});

test('replan and restart from the chat end at a plan card; a student-data job is shown and steered only by a local engine', async (t) => {
  const w = world(t);
  const id = await w.control.start({ lane: 'job', request: { text: 'x' } }); await w.control.settled(id);
  await w.plan(id); await w.tap(id, 'approve'); await w.plan(id); await w.tap(id, 'approve');
  assert.match(await runJobsTool(w.control, { action: 'replan', job: id.slice(4), note: 'Use /home/owner/lab with sso/ paths.' }), /went back to the orchestrator with your note\. The user gets the new plan as a card to approve/);
  assert.equal(w.control.get(id).state, 'planning'); assert.equal(w.last('plan').task.note, 'Use /home/owner/lab with sso/ paths.');
  await w.control.cancel(id); await w.control.settled(id);
  const text = await runJobsTool(w.control, { action: 'restart', job: id, note: 'Again, top folder.' });
  const newId = `job-${/Started job (\w+)/.exec(text)[1]}`;
  await w.control.settled(newId);
  assert.equal(w.control.get(newId).state, 'planning'); assert.equal(w.last('plan').task.from, id);
  await assert.rejects(runJobsTool(w.control, { action: 'restart', job: newId }), /only a job or quick fix that ended unfinished/);
  // Student data: hidden from a cloud engine, open to a local one.
  const lid = await w.control.start({ lane: 'job', request: { text: 'grade the essays in Course X' }, local: true }); await w.control.settled(lid);
  assert.doesNotMatch(await runJobsTool(w.control, { action: 'list' }), /grade the essays/);
  assert.match(await runJobsTool(w.control, { action: 'get', job: lid }), /only the private \(local\) chat can see its details/);
  await assert.rejects(runJobsTool(w.control, { action: 'replan', job: lid, note: 'x' }), /only the private \(local\) chat can steer it/);
  assert.match(await runJobsTool(w.control, { action: 'get', job: lid }, { local: true }), /grade the essays/);
});

test('the private note: jobs that matter now, no student-data text, nothing when there are none', async (t) => {
  const w = world(t);
  assert.equal(jobsNote(w.control), null);
  const id = await w.control.start({ lane: 'job', request: { text: 'make neon public' } }); await w.control.settled(id);
  await w.plan(id); await w.tap(id, 'approve'); await w.plan(id); await w.tap(id, 'approve');
  await w.control.start({ lane: 'job', request: { text: 'grade the essays' }, local: true });
  const note = jobsNote(w.control);
  assert.match(note, /^\[Neon pipeline, private\. Jobs right now:/);
  assert.match(note, new RegExp(`- Job ${id.slice(4)} "Open Neon to the internet behind two-factor": stuck, waiting on a card \\(Neon couldn't make the job's working copy`));
  assert.match(note, /\(touches student data\): being planned/); assert.doesNotMatch(note, /grade the essays/);
  assert.match(note, /use pipeline_jobs \(steer, ready, replan, restart, or cancel\)/);
  assert.ok(note.length < 2400, 'it fits the engine note');
  await w.control.cancel(id); await w.control.settled(id);
  assert.match(jobsNote(w.control), /: cancelled \(Cancelled\.\)/, 'a job that ended recently is still in the note');
  assert.equal(jobsNote(w.control, { now: Date.now() + 4 * 3600000 })?.includes(id.slice(4)) ?? false, false, 'hours later it is gone');
});

test('resend_card re-posts an open card without running any model; retry retries a retryable blocked card and refuses non-retryable ones', async (t) => {
  const w = world(t);
  const id = await w.control.start({ lane: 'job', request: { text: 'make neon public' } }); await w.control.settled(id);
  // While planning, there is no open card.
  await assert.rejects(runJobsTool(w.control, { action: 'resend_card', job: id }), /no open card/);
  await w.plan(id); // now awaiting_plan_card
  const runsBefore = w.runs.length, cardBefore = w.control.get(id).card.id;
  const resent = await runJobsTool(w.control, { action: 'resend_card', job: id });
  assert.match(resent, /Re-sent job .* open plan card/);
  assert.equal(w.runs.length, runsBefore, 'resend_card starts no model run');
  assert.notEqual(w.control.get(id).card.id, cardBefore, 'a fresh card id is raised');
  await assert.rejects(runJobsTool(w.control, { action: 'retry', job: id }), /isn't waiting on a blocked card/);
  // Drive to a retryable blocked card (worktree create fails twice -> blocked with retry offered).
  await w.tap(id, 'approve'); await w.plan(id); await w.tap(id, 'approve');
  const got1 = JSON.parse(await runJobsTool(w.control, { action: 'get', job: id }));
  assert.match(got1.youCan, /resend_card/); assert.match(got1.youCan, /retry/);
  const retried = await runJobsTool(w.control, { action: 'retry', job: id });
  await w.control.settled(id);
  assert.match(retried, /Retried job/);
  // Since worktree create failed again immediately with no model run in between, Retry is now off the card.
  await assert.rejects(runJobsTool(w.control, { action: 'retry', job: id }), /Retry isn't available/);
  // Student-data job: hidden from cloud caller for both resend_card and retry.
  const lid = await w.control.start({ lane: 'job', request: { text: 'grade essays' }, local: true }); await w.control.settled(lid);
  await assert.rejects(runJobsTool(w.control, { action: 'resend_card', job: lid }), /only the private \(local\) chat/);
  await assert.rejects(runJobsTool(w.control, { action: 'retry', job: lid }), /only the private \(local\) chat/);
});
