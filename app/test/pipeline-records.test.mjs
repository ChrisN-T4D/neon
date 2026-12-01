// What a job leaves behind (core/pipeline/records.mjs): its plan in Plans & objectives, kept in step with the job, and for
// a job that ends unfinished one sticky-note card on the Board with what's left, linked to the plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecords } from '../core/pipeline/records.mjs';
import { createGoalsStore } from '../core/home/goals-store.mjs';

const PROJECTS = [{ id: 'default', name: 'Default', repoPath: null }, { id: 'p-neon-0001', name: 'Neon', repoPath: '/home/owner/neon' }, { id: 'p-trial-001', name: 'Trial', repoPath: '/home/owner/pipeline-trial' }];
function world(t, { board = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-records-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const goals = createGoalsStore({ dir }), cards = [];
  const boardFn = async (name, args) => { if (name === 'board_projects') return JSON.stringify(PROJECTS); if (name === 'board_create_card') { cards.push(args); return JSON.stringify({ id: `card-${String(cards.length).padStart(4, '0')}` }); } throw new Error(name); };
  const records = createRecords({ goals, board: board ? boardFn : null, file: join(dir, 'records.json') });
  return { dir, goals, cards, records };
}
const step = (id, title, state = 'pending', o = {}) => ({ id, title, state, spec: `spec of ${title}`, files: [`${id}.js`], defects: [], ...o });
const job = (o = {}) => ({ id: 'job-abc123', lane: 'job', state: 'executing', repo: '/home/owner/pipeline-trial', grant: { at: 'x' }, plan: { goal: 'Add farewell(name) with a test' },
  steps: [step('s1', 'Add farewell'), step('s2', 'Document it')], worktree: { branch: 'job/job-abc123', root: '/home/owner/neon-jobs/job-abc123', device: 'mainhost' }, ...o });

test('an approved job\'s plan goes to Plans & objectives and is kept in step; a finished job\'s plan is marked done', async (t) => {
  const w = world(t);
  await w.records.sync(job({ grant: null }));
  await w.records.sync(job({ state: 'cancelled', grant: { at: 'x', lift: [], credentials: {} } })); // plan approved, permissions card not yet: cancelled there, nothing to record
  assert.equal(w.records.get('job-abc123'), null, 'a job cancelled on its permissions card leaves no plan and no Board card');
  assert.equal(w.goals.list({ status: 'all' }).length, 0, 'no plan before the owner approves it');
  await w.records.sync(job());
  const [g] = w.goals.list();
  assert.equal(g.title, 'Add farewell(name) with a test'); assert.match(g.why, /Neon pipeline job job-abc123 in \/home\/owner\/pipeline-trial/);
  assert.deepEqual(g.objectives.map((o) => [o.text, o.done]), [['Add farewell', false], ['Document it', false], ['Final checks and sign-off', false]]);
  await w.records.sync(job({ steps: [step('s1', 'Add farewell', 'passed'), step('s2', 'Document it', 'running')] }));
  assert.deepEqual(w.goals.get(g.id).objectives.map((o) => o.done), [true, false, false]);
  // A re-plan swapped s2 for s2b: its objective is swapped too.
  await w.records.sync(job({ steps: [step('s1', 'Add farewell', 'passed'), step('s2b', 'Document it in the README')] }));
  assert.deepEqual(w.goals.get(g.id).objectives.map((o) => o.text), ['Add farewell', 'Document it in the README', 'Final checks and sign-off']);
  await w.records.sync(job({ state: 'done', steps: [step('s1', 'Add farewell', 'passed'), step('s2b', 'Document it in the README', 'passed')] }));
  const done = w.goals.get(g.id);
  assert.equal(done.status, 'done'); assert.ok(done.objectives.every((o) => o.done));
  assert.equal(w.cards.length, 0, 'a finished job leaves no card');
  assert.equal(w.goals.list({ status: 'all' }).length, 1, 'one plan per job, however many updates');
});

test('a job that ends unfinished leaves one sticky-note card with what\'s left, in its repo\'s Board project, linked to the plan', async (t) => {
  const w = world(t);
  await w.records.sync(job());
  const ended = job({ state: 'stopped', outcome: { text: 'Stopped: the job ran past its 2 hours.' }, steps: [step('s1', 'Add farewell', 'passed'), step('s2', 'Document it', 'pending', { defects: [{ what: 'README section missing' }] })] });
  const r = await w.records.sync(ended);
  assert.equal(w.cards.length, 1);
  const c = w.cards[0];
  assert.deepEqual([c.project, c.title, c.priority, c.profile], ['Trial', 'Unfinished: Add farewell(name) with a test', 'medium', 'Code']);
  assert.match(c.description, /Left over from Neon pipeline job job-abc123 \(stopped\): Stopped: the job ran past its 2 hours\./);
  assert.match(c.description, /Done:\n- Add farewell/); assert.match(c.description, /What's left:\n- Document it: spec of Document it \(last problem: README section missing\)\n- Final checks and sign-off/);
  assert.match(c.description, /Partial work: branch job\/job-abc123/); assert.match(c.description, /This is a note, not a task for an agent/);
  assert.deepEqual(r.card, { projectId: 'p-trial-001', cardId: 'card-0001', project: 'Trial' });
  const g = w.goals.list()[0], linked = g.objectives.find((o) => o.cards?.length);
  assert.equal(linked.text, 'Document it', 'linked to the first unfinished objective'); assert.deepEqual(linked.cards, [{ projectId: 'p-trial-001', cardId: 'card-0001' }]);
  assert.equal(g.status, 'active', 'its plan stays open: the work is not done');
  await w.records.sync(ended); assert.equal(w.cards.length, 1, 'only ever one card per job');
  // A repo no Board project owns: the Default board.
  await w.records.sync(job({ id: 'job-def456', repo: '/home/owner/elsewhere' }));
  await w.records.sync(job({ id: 'job-def456', repo: '/home/owner/elsewhere', state: 'failed', outcome: { text: 'Shipping failed' } }));
  assert.equal(w.cards.at(-1).project, 'Default');
});

test('no Board connected: the plan is still recorded, no card, no error; a quick fix has no plan', async (t) => {
  const w = world(t, { board: false });
  await w.records.sync(job()); await w.records.sync(job({ state: 'failed', outcome: { text: 'x' } }));
  assert.equal(w.goals.list().length, 1); assert.equal(w.cards.length, 0);
  await w.records.sync(job({ id: 'job-fix1', lane: 'fix', grant: null, plan: null }));
  assert.equal(w.goals.list({ status: 'all' }).length, 1);
});
