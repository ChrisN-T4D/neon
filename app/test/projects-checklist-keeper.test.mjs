// The checklist's bookkeeping (core/projects/checklist-keeper.mjs): what a build's state changes write into its project's list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addItem, editItem, readList, setNow, template } from '../core/projects/checklist.mjs';
import { createChecklistKeeper, requestLine } from '../core/projects/checklist-keeper.mjs';

const PROJECTS = { site: { id: 'site', home: { path: '/home/owner/site' } }, grading: { id: 'grading', local: true, home: { path: '/home/owner/grader' } } };
const registry = { get: (id) => PROJECTS[id] ?? null, byPath: (p) => Object.values(PROJECTS).find((x) => x.home.path === p) ?? null };
function setup({ tasks = ['Fix the layout', 'Check it on a phone'] } = {}) {
  const files = {}; for (const id of Object.keys(PROJECTS)) files[id] = tasks.reduce((t, x) => addItem(t, 'Tasks', x), template(id));
  const away = new Set();
  const lists = {
    stamp: () => 'Dec 4 14:05',
    change: async (id, fn) => { if (away.has(id)) throw new Error('host is not answering'); files[id] = fn(files[id]); return readList(files[id]); },
  };
  const file = join(mkdtempSync(join(tmpdir(), 'keeper-')), 'builds.json');
  const make = () => createChecklistKeeper({ lists, registry, file, retryMs: 0 });
  const keeper = make();
  const job = (over = {}) => ({ id: 'job-1', lane: 'job', state: 'new', projectId: 'site', repo: null, local: false, request: { text: 'Fix the layout', task: 'Fix the layout' }, ...over });
  const go = async (state, over = {}) => { const j = job({ state, ...over }); await keeper.progress(j, { type: 'state', from: 'x', to: state }); };
  return { files, lists, keeper, make, go, job, away, file, v: (id = 'site') => readList(files[id]) };
}

test('a build writes Now when it starts, and ticks its task and logs it when it ships', async () => {
  const t = setup();
  await t.go('working');
  assert.equal(t.v().now, 'Building: Fix the layout');
  assert.deepEqual(t.keeper.running('site').map((b) => b.task), ['Fix the layout']);
  await t.go('shipping');
  await t.go('done', { landed: true });
  const v = t.v();
  assert.equal(v.now, '');
  assert.deepEqual(v.tasks.map((x) => x.text), ['Check it on a phone']);
  assert.deepEqual(v.done.map((x) => x.text), ['Fix the layout']);
  assert.deepEqual(v.recent, ['Dec 4 14:05 shipped: Fix the layout']);
  assert.deepEqual(t.keeper.running('site'), []);
  await t.go('done', { landed: true });
  assert.equal(t.v().recent.length, 1, 'told twice, written once');
});

test('failed, cancelled and not-landed builds are logged and the task stays open', async () => {
  for (const [state, extra, line] of [
    ['failed', { outcome: { text: 'Shipping failed: tests broke. More detail.' } }, 'build failed: Fix the layout (Shipping failed: tests broke.)'],
    ['cancelled', {}, 'build cancelled: Fix the layout'],
    ['stopped', {}, 'build stopped: Fix the layout'],
    ['done', {}, 'finished without shipping: Fix the layout'],
    ['done', { landed: false }, 'finished without shipping: Fix the layout'],
  ]) {
    const t = setup();
    await t.go('working');
    await t.go(state, extra);
    assert.equal(t.v().tasks.length, 2, state);
    assert.equal(t.v().recent[0], `Dec 4 14:05 ${line}`);
    assert.equal(t.v().now, '');
  }
});

test('a build that ends unfinished leaves its task open, even when its work was merged', async () => {
  const unfinished = { reported: true, open: 1, total: 2 };
  for (const [landed, line] of [[true, 'merged, but not finished: Fix the layout'], [false, 'ended unfinished, nothing merged: Fix the layout']]) {
    const t = setup();
    await t.go('working');
    await t.go('done', { landed, unfinished });
    assert.equal(t.v().tasks.length, 2);
    assert.deepEqual(t.v().done, []);
    assert.equal(t.v().recent[0], `Dec 4 14:05 ${line}`);
    assert.equal(t.v().now, '');
  }
});

test('a /job whose text is a task is that task; the pipeline\'s project suffix is not part of it', async () => {
  const t = setup();
  const request = { text: 'check it on a phone\n\n(Project Site: work in the repo /home/owner/site on host.)' };
  await t.go('working', { request });
  assert.equal(t.v().now, 'Building: Check it on a phone');
  await t.go('done', { request, landed: true });
  assert.deepEqual(t.v().done.map((x) => x.text), ['Check it on a phone']);
  assert.equal(requestLine(request.text), 'check it on a phone');
});

test('a build for no line is logged under its first line and ticks nothing; a job with no project is left alone', async () => {
  const t = setup();
  const request = { text: 'Add a footer\nwith the year' };
  await t.go('working', { request, projectId: null, repo: '/home/owner/site' });
  assert.equal(t.v().now, 'Building: Add a footer');
  await t.go('done', { request, projectId: null, repo: '/home/owner/site', landed: true });
  assert.equal(t.v().tasks.length, 2);
  assert.equal(t.v().recent[0], 'Dec 4 14:05 shipped: Add a footer');
  const before = t.files.site;
  await t.go('working', { id: 'job-2', projectId: null, repo: '/elsewhere' });
  await t.keeper.progress(t.job({ id: 'job-3', lane: 'brainstorm', state: 'working' }), { type: 'state' });
  await t.keeper.progress(t.job({ id: 'job-4', state: 'working' }), { type: 'step' });
  assert.equal(t.files.site, before);
});

test('Now is only taken back if it still says what the build wrote; another build under way takes it over', async () => {
  const t = setup();
  await t.go('working');
  t.files.site = setNow(t.files.site, 'Owner is testing by hand');
  await t.go('done', { landed: true });
  assert.equal(t.v().now, 'Owner is testing by hand');
  const u = setup();
  await u.go('working');
  const second = { id: 'job-2', request: { text: 'x', task: 'Check it on a phone' } };
  await u.go('working', second);
  assert.equal(u.v().now, 'Building: Check it on a phone');
  await u.go('failed', second);
  assert.equal(u.v().now, 'Building: Fix the layout');
});

test('a private build of an ordinary project puts none of its request into the list', async () => {
  const t = setup();
  const request = { text: 'Fix the report for Pat Student' };
  await t.go('working', { local: true, request });
  await t.go('failed', { local: true, request, outcome: { text: 'Pat Student\'s file is broken.' } });
  assert.doesNotMatch(t.files.site, /Pat/);
  assert.equal(t.v().recent[0], 'Dec 4 14:05 build failed: a private build');
  await t.go('working', { id: 'job-5', local: true, projectId: 'grading', request });
  assert.equal(t.v('grading').now, 'Building: Fix the report for Pat Student', 'a private project keeps its own list inside Neon');
});

test('a reworded line keeps its build; a removed one is said in the log', async () => {
  const t = setup();
  await t.go('working');
  t.files.site = editItem(t.files.site, { section: 'Tasks', text: 'Fix the layout' }, 'Fix the narrow layout');
  t.keeper.renamed('site', 'Fix the layout', 'Fix the narrow layout');
  await t.go('done', { landed: true });
  assert.deepEqual(t.v().done.map((x) => x.text), ['Fix the narrow layout']);
  const u = setup();
  await u.go('working');
  u.files.site = u.files.site.replace('- [ ] Fix the layout\n', '');
  await u.go('done', { landed: true });
  assert.equal(u.v().recent[0], 'Dec 4 14:05 shipped: Fix the layout (its task is no longer in the list)');
});

test('what could not be written is kept and written later, also after a restart', async () => {
  const t = setup();
  t.away.add('site');
  await t.go('working');
  await t.go('done', { landed: true });
  assert.deepEqual(t.v().recent, []);
  assert.match(readFileSync(t.file, 'utf8'), /job-1/);
  t.away.delete('site');
  await t.make().retry();
  assert.deepEqual(t.v().done.map((x) => x.text), ['Fix the layout']);
  assert.equal(t.v().recent.length, 1);
});
