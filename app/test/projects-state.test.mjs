// Tests for createProjectState: git status, worktrees, jobs, plans, and local engine notes.
// Covers edge cases like quoting paths with single quotes and handling git failures gracefully.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectState } from '../core/projects/state.mjs';

const NOW = Date.parse('2026-11-30T20:00:00Z');
const PROJECTS = {
  rental: { id: 'rental', name: 'Rental', status: 'active', local: false, home: { device: 'mainhost', path: "/home/owner/mre-custom" }, worktrees: ['/home/owner/mre-custom-prodtest', '/tmp/agentboard-a', '/tmp/agentboard-b', '/tmp/agentboard-c', '/tmp/agentboard-d'], goals: ['g1', 'g2', 'gone'], board: [] },
  grading: { id: 'grading', name: 'Grading', status: 'active', local: true, home: { device: 'mainhost', path: "/home/owner/grader's engine" }, worktrees: [], goals: [], board: [] },
};
const registry = { get: (id) => PROJECTS[id] ?? null, byPath: (path) => (path.startsWith('/home/owner/mre-custom') ? PROJECTS.rental : null) };
function fakeDevices(answer) { const calls = []; return { calls, runCommand: async (device, cmd, opts) => { calls.push({ device, cmd, opts }); if (answer instanceof Error) throw answer; return answer; } }; }
const GIT_OK = { ok: true, code: 0, output: 'main\n4\nc2f6ef6 step harness (2 hours ago)\n[stderr]\nwarning: ignore me' };
const goals = { get: (id) => ({ g1: { id: 'g1', title: 'Rental app ready for the new lease', status: 'active', objectives: [{ title: 'a', done: true }, { title: 'b', done: false }, { title: 'c', done: true }] }, g2: { id: 'g2', title: 'Railway build', status: 'done', objectives: [{ title: 'x', done: true }] }, gone: null })[id] ?? null };

test('Unknown project id returns null and runs no command', async () => {
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals, now: () => NOW });
  const result = await state('nonexistent');
  assert.equal(result, null);
  assert.equal(devices.calls.length, 0);
});

test('Git line formats correctly with GIT_OK', async () => {
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals, now: () => NOW });
  const result = await state('rental');
  assert.ok(result.startsWith('Repo: mainhost:/home/owner/mre-custom, branch main, 4 uncommitted files, last commit c2f6ef6 step harness (2 hours ago).'));
  assert.equal(devices.calls.length, 1);
  const call = devices.calls[0];
  assert.equal(call.device, 'mainhost');
  assert.equal(call.opts.approved, true);
  assert.ok(call.cmd.startsWith("cd '/home/owner/mre-custom' && git rev-parse --abbrev-ref HEAD"));
});

test('One dirty file says "1 uncommitted file"; zero says "no uncommitted changes"', async () => {
  const devices1 = fakeDevices({ ok: true, code: 0, output: 'main\n1\nabc x (now)' });
  const state1 = createProjectState({ registry, devices: devices1, jobs: () => [], goals, now: () => NOW });
  const result1 = await state1('rental');
  assert.ok(result1.includes('1 uncommitted file'));

  const devices0 = fakeDevices({ ok: true, code: 0, output: 'main\n0\nabc x (now)\n' });
  const state0 = createProjectState({ registry, devices: devices0, jobs: () => [], goals, now: () => NOW });
  const result0 = await state0('rental');
  assert.ok(result0.includes('no uncommitted changes'));
  assert.equal(result0.split('\n')[0], 'Repo: mainhost:/home/owner/mre-custom, branch main, no uncommitted changes, last commit abc x (now).'); // real git output ends with a newline
});

test('A path with a single quote is quoted for sh', async () => {
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals, now: () => NOW });
  await state('grading');
  assert.ok(devices.calls[0].cmd.startsWith("cd '/home/owner/grader'\\''s engine' &&"));
});

test('Git failure and thrown Error both give fallback line', async () => {
  const devicesFail = fakeDevices({ ok: false, code: 128, output: '' });
  const stateFail = createProjectState({ registry, devices: devicesFail, jobs: () => [], goals, now: () => NOW });
  const resultFail = await stateFail('rental');
  assert.ok(resultFail.includes('Repo: mainhost:/home/owner/mre-custom (git status unavailable just now).'));

  const devicesThrow = fakeDevices(new Error('boom'));
  const stateThrow = createProjectState({ registry, devices: devicesThrow, jobs: () => [], goals, now: () => NOW });
  const resultThrow = await stateThrow('rental');
  assert.ok(resultThrow.includes('Repo: mainhost:/home/owner/mre-custom (git status unavailable just now).'));
});

test('Worktrees line shows count and first four names with ellipsis', async () => {
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals, now: () => NOW });
  const result = await state('rental');
  assert.ok(result.includes('Other working copies: 5 (mre-custom-prodtest, agentboard-a, agentboard-b, agentboard-c, …)'));
});

test('Jobs are filtered, sorted newest first, and formatted correctly', async () => {
  const devices = fakeDevices(GIT_OK);
  const jobsList = [
    { id: 'job-old', lane: 'job', state: 'done', repo: '/home/owner/mre-custom', steps: [], updatedAt: '2026-11-01T00:00:00Z', plan: { goal: 'old work' } },
    { id: 'job-1c33be0b26', lane: 'job', state: 'stopped', repo: '/home/owner/mre-custom', steps: [{ state: 'passed' }, { state: 'skipped' }, { state: 'pending' }], card: { kind: 'blocked' }, outcome: { text: 'Stopped: the job used its 20 cloud runs.' }, updatedAt: '2026-11-30T21:05:29Z', plan: { goal: 'Build the Railway version of the rental app' } },
    { id: 'job-other', lane: 'fix', state: 'running', repo: '/home/owner/class-tools', steps: [], updatedAt: '2026-11-30T21:00:00Z', request: { text: 'other project' } },
    { id: 'job-tagged', lane: 'fix', state: 'running', projectId: 'rental', repo: '/elsewhere', steps: [{ state: 'running' }], updatedAt: '2026-11-30T19:00:00Z', request: { text: 'tagged by id' } },
  ];
  const state = createProjectState({ registry, devices, jobs: () => jobsList, goals, now: () => NOW });
  const result = await state('rental');

  assert.ok(result.includes('Jobs:'));
  const lines = result.split('\n');
  const jobLines = lines.filter(l => l.startsWith('- Job '));
  assert.equal(jobLines.length, 2);
  assert.ok(jobLines[0].includes('Job 1c33be0b26 (job): stopped, 2/3 steps done — Build the Railway version of the rental app Waiting on the user: a blocked card. Outcome: Stopped: the job used its 20 cloud runs.'));
  assert.ok(jobLines[1].startsWith('- Job tagged (fix): running, 0/1 steps done — tagged by id'));
  assert.ok(!result.includes('job-old'));
  assert.ok(!result.includes('other project'));
});

test('With no jobs the result contains "Jobs: none."', async () => {
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals, now: () => NOW });
  const result = await state('rental');
  assert.ok(result.includes('Jobs: none.'));
});

test('Plans section lists goals with completion counts', async () => {
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals, now: () => NOW });
  const result = await state('rental');
  assert.ok(result.includes('Plans:'));
  assert.ok(result.includes('- Rental app ready for the new lease (2/3 done)'));
  assert.ok(result.includes('- Railway build (1/1 done, finished)'));

  const stateNoGoals = createProjectState({ registry, devices, jobs: () => [], goals: null, now: () => NOW });
  const resultNoGoals = await stateNoGoals('rental');
  assert.ok(!resultNoGoals.includes('Plans:'));
});

test('Local project ends with local engine note', async () => {
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals, now: () => NOW });
  const result = await state('grading');
  assert.ok(result.endsWith('Student data: this project runs on the private local engine only.'));
});

test('Goal title longer than 90 characters is cut to 90 with ellipsis', async () => {
  const longTitle = 'A'.repeat(100);
  const customGoals = { get: (id) => ({ g1: { id: 'g1', title: longTitle, status: 'active', objectives: [] } })[id] ?? null };
  const devices = fakeDevices(GIT_OK);
  const state = createProjectState({ registry, devices, jobs: () => [], goals: customGoals, now: () => NOW });
  const result = await state('rental');
  assert.ok(result.includes('- ' + 'A'.repeat(89) + '…'));
});

test('the repo grant shows in the project state while it is on', async () => {
  const on = createProjectState({ registry, devices: fakeDevices(GIT_OK), jobs: () => [], goals: null, grants: { status: () => ({ on: true, until: '2026-12-01T22:00:00.000Z' }) }, now: () => NOW });
  assert.match(await on('rental'), /^Repo grant: on until 2026-12-01T22:00:00\.000Z\. Commands inside this repo run without an approval card; pushes, deploys, deletes and anything outside the repo still ask\.$/m);
  const off = createProjectState({ registry, devices: fakeDevices(GIT_OK), jobs: () => [], goals: null, grants: { status: () => ({ on: false }) }, now: () => NOW });
  assert.doesNotMatch(await off('rental'), /Repo grant/);
});
