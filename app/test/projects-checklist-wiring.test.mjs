// The checklist as the rest of Neon uses it: the Next pane's route, the chat engines' tools and their walls, what a project chat
// is told, and the Job Board's tools no longer being given to chats.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevices } from '../devices/devices.mjs';
import { createRegistry } from '../core/projects/registry.mjs';
import { createChecklists, listBlock } from '../core/projects/checklist.mjs';
import { createChecklistKeeper } from '../core/projects/checklist-keeper.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'clw-home-')), data = mkdtempSync(join(tmpdir(), 'clw-data-'));
  t.after(() => { rmSync(home, { recursive: true, force: true }); rmSync(data, { recursive: true, force: true }); });
  for (const d of ['site', 'class', 'other']) mkdirSync(join(home, d));
  const devices = createDevices({ home, dataDir: data });
  const projects = createRegistry({ file: join(data, 'projects.json'), devices, device: 'neon' });
  projects.importSeed({ v: 1, projects: [
    { id: 'site', name: 'Site', aliases: ['website'], home: { device: 'neon', path: join(home, 'site') } },
    { id: 'class', name: 'Class', local: true, home: { device: 'neon', path: join(home, 'class') } },
    { id: 'other', name: 'Other', home: { device: 'neon', path: join(home, 'other') } },
  ] });
  const lists = createChecklists({ registry: projects, devices, dir: data, tz: 'America/Chicago' });
  const keeper = createChecklistKeeper({ lists, registry: projects, file: join(data, 'builds.json'), retryMs: 0 });
  const checklists = { ...lists, renamed: keeper.renamed };
  return { home, data, devices, projects, lists, keeper, checklists, file: (n) => readFileSync(join(home, 'checklists', `${n}.md`), 'utf8') };
}

const cards = [];
const asks = { checkPaused: () => null, buildApproval: async (a, who) => { cards.push({ a, who }); return { ev: { id: `card-${cards.length}` } }; } };
const gatewayFor = (w, extra = {}) => createGateway({ devices: w.devices, ha: null, asks, home: w.home, projects: () => w.projects, checklists: () => w.checklists, isSourcePrivate: (c) => c.user === 'tainted', ...extra });
const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'directlocal', class: 'local' };
const inSite = { ...cloud, projectSession: 'proj-site' };

test('chat tools: a project chat reaches its own list only; the main chat names one; document chats and pipeline runs have none', async (t) => {
  const w = setup(t), g = gatewayFor(w);
  await g.call('checklist_add', { task: 'Fix the layout' }, inSite);
  await g.call('checklist_add', { task: 'Pick a color', list: 'later' }, inSite);
  assert.match((await g.call('checklist_add', { task: 'fix the layout' }, inSite)).text, /already in the list/);
  const shown = (await g.call('checklist_show', {}, inSite)).text;
  assert.match(shown, /Open tasks:\n- \[ \] Fix the layout\nLater: 1; done: 0/);
  await g.call('checklist_now', { text: 'Testing on a phone' }, inSite);
  await g.call('checklist_edit', { task: 'layout', new_text: 'Fix the narrow layout' }, inSite);
  await g.call('checklist_edit', { task: 'color', move_to: 'tasks' }, inSite);
  await g.call('checklist_tick', { task: 'narrow' }, inSite);
  assert.match(w.file('site'), /## Now\n\nTesting on a phone[\s\S]*## Tasks\n\n- \[x\] Fix the narrow layout\n- \[ \] Pick a color/);
  await g.call('checklist_edit', { task: 'color', remove: true }, inSite);
  assert.doesNotMatch(w.file('site'), /color/);
  await assert.rejects(() => g.call('checklist_show', { project: 'other' }, inSite), /only that project's checklist/);
  await assert.rejects(() => g.call('checklist_show', {}, cloud), /say which project/);
  assert.match((await g.call('checklist_show', { project: 'website' }, cloud)).text, /Checklist of Site/);
  await assert.rejects(() => g.call('checklist_show', { project: 'site' }, { ...cloud, docSession: 'doc-1' }), /document chat/);
  await assert.rejects(() => g.call('checklist_add', { task: 'x' }, { ...inSite, pipeline: { job: 'j', tools: ['checklist_add'], lift: null } }), /pipeline|refused/);
});

test('a private project\'s list is for the local model only, and never lands where cloud engines read', async (t) => {
  const w = setup(t), g = gatewayFor(w);
  await assert.rejects(() => g.call('checklist_show', { project: 'class' }, cloud), /private project/);
  await assert.rejects(() => g.call('checklist_add', { project: 'class', task: 'x' }, cloud), /private project/);
  await g.call('checklist_add', { task: 'Mark the essays' }, { ...local, projectSession: 'proj-class' });
  assert.match(readFileSync(join(w.data, 'checklists', 'class.md'), 'utf8'), /Mark the essays/);
});

test('text from a conversation that may hold private data goes into an ordinary list only through a card', async (t) => {
  const w = setup(t), g = gatewayFor(w); cards.length = 0;
  for (const caller of [{ ...local, projectSession: 'proj-site' }, { ...inSite, user: 'tainted' }]) await g.call('checklist_add', { task: `from ${caller.user}` }, caller);
  assert.equal(cards.length, 2);
  assert.throws(() => w.file('site'), /ENOENT/);
  assert.match(g.describe('checklist_add', cards[0].a.args.args).say.join(' '), /add "from directlocal" to tasks[\s\S]*cloud assistants can read/);
  await g.executeApproved('checklist_add', cards[0].a.args.args, cards[0].a.args.caller);
  assert.match(w.file('site'), /from directlocal/);
});

test('the Job Board\'s tools are not given to chats', (t) => {
  const w = setup(t);
  const upstreams = { board: { url: 'http://board.invalid', tools: [{ name: 'board_create_card' }, { name: 'board_list_cards' }] }, other: { url: 'http://x.invalid', tools: [{ name: 'other_thing' }] } };
  const names = (g) => g.list().map((x) => x.name);
  const g = gatewayFor(w, { upstreams });
  assert.deepEqual(names(g).filter((n) => /^board_/.test(n)), []);
  assert.ok(names(g).includes('other_thing') && names(g).includes('checklist_add'));
  assert.equal(g.boardInChats, false);
});

test('a project chat is told the list, and told again when it changes under a resumed engine session', async (t) => {
  const w = setup(t);
  await w.lists.change('site', (x) => `${x}`.replace('## Tasks\n', '## Tasks\n\n- [ ] Fix the layout\n'));
  const seen = [], events = [];
  const runner = () => ({ id: 'codex', supportsSteer: false, start(o) { seen.push(o); return { events: (async function* () { yield { type: 'run.started', data: { thread: 'th-1' }, actor: { kind: 'agent', id: 'codex' } }; yield { type: 'run.finished', data: { reason: 'done' }, actor: { kind: 'agent', id: 'codex' } }; })(), cancel() {}, done: Promise.resolve() }; } });
  const dir = mkdtempSync(join(tmpdir(), 'clw-chat-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mgr = new ChatManager({ publish: (s, e) => events.push(e), history: () => events, runnerFactories: { codex: runner }, runnerInfo: [{ id: 'codex', label: 'Codex', class: 'cloud', ok: true }], persona: 'p', dir, cwd: dir, session: 'proj-site', project: w.projects.get('site'), checklist: () => w.lists.brief('site') });
  const turn = async (text) => { await mgr.send(text, { runner: 'codex' }); for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 5)); };
  await turn('one');
  assert.match(seen[0].systemPrompt, /checklist \(the user sees it in the Next pane\)[\s\S]*Open tasks:\n- \[ \] Fix the layout/);
  assert.doesNotMatch(seen[0].prompt, /changed since/);
  await turn('two');
  assert.equal(seen[1].resume, 'th-1');
  assert.doesNotMatch(seen[1].prompt, /changed since/);
  await w.lists.change('site', (x) => x.replace('Fix the layout', 'Fix the footer'));
  await turn('three');
  assert.match(seen[2].prompt, /changed since you last saw it:\]\nNow: nothing noted\nOpen tasks:\n- \[ \] Fix the footer[\s\S]*three/);
});

async function server(t, w, extra = {}) {
  const srv = createSessionServer({ dir: w.data, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, op: { user: 'operator', kind: 'operator', scope: 'pipeline' } }, projects: w.projects, checklists: w.checklists, checklistKeeper: w.keeper, buildDevice: 'neon', ...extra });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  return async (id, body = null, token = 'ui-1') => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/projects/${id}/next`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json() }; };
}

test('the Next pane\'s route: owner only; add, tick, edit, move, remove and Now', async (t) => {
  const w = setup(t), call = await server(t, w);
  assert.equal((await call('site', null, 'op')).status, 403);
  let r = await call('site');
  assert.deepEqual([r.status, r.body.exists, r.body.canBuild], [200, false, false]);
  r = await call('site', { action: 'add', text: 'Fix the layout' });
  assert.equal(r.status, 200);
  const ref = r.body.tasks[0];
  r = await call('site', { action: 'edit', ref, text: 'Fix the footer' });
  assert.equal(r.body.tasks[0].text, 'Fix the footer');
  assert.equal((await call('site', { action: 'tick', ref })).status, 409, 'the old wording is gone');
  r = await call('site', { action: 'move', ref: r.body.tasks[0], to: 'later' });
  r = await call('site', { action: 'tick', ref: r.body.later[0] });
  assert.deepEqual(r.body.done.map((x) => x.text), ['Fix the footer']);
  r = await call('site', { action: 'remove', ref: r.body.done[0] });
  r = await call('site', { action: 'now', text: 'Reading' });
  assert.deepEqual([r.body.now, r.body.done.length], ['Reading', 0]);
  assert.equal((await call('site', { action: 'nonsense' })).status, 400);
  assert.equal((await call('class', { action: 'add', text: 'private line' })).status, 200, 'the owner edits a private list too');
});

test('Build starts a job for that line; the pipeline\'s states then keep the list', async (t) => {
  const w = setup(t), started = [], live = new Map();
  const control = { list: () => [...live.values()], get: (id) => live.get(id) ?? null, status: () => [],
    start: async (o) => { const job = { id: `job-${started.length + 1}`, lane: o.lane, state: 'working', projectId: o.projectId, local: o.local, request: o.request }; started.push(o); live.set(job.id, job); w.keeper.progress(job, { type: 'state', from: 'new', to: 'working' }); return job.id; } };
  const call = await server(t, w, { pipeline: { control, store: { get: () => ({}) }, keys: { resolve: () => null } } });
  let r = await call('site', { action: 'add', text: 'Fix the layout' });
  const ref = r.body.tasks[0];
  r = await call('site', { action: 'build', ref });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([started[0].lane, started[0].projectId, started[0].local, started[0].request.task, started[0].request.repo], ['job', 'site', false, 'Fix the layout', join(w.home, 'site')]);
  assert.match(started[0].request.text, /^Fix the layout\n\n\(Project Site: work in the repo /);
  assert.equal(r.body.now, 'Building: Fix the layout');
  assert.deepEqual(r.body.builds.map((b) => [b.task, b.state]), [['Fix the layout', 'working']]);
  assert.match((await call('site', { action: 'build', ref })).body.error, /already has a build/);
  const job = live.get('job-1'); Object.assign(job, { state: 'done', landed: true });
  await w.keeper.progress(job, { type: 'state', from: 'shipping', to: 'done' });
  r = await call('site');
  await w.lists.view('site');
  assert.match(w.file('site'), /- \[x\] Fix the layout[\s\S]*## Log\n\n- `[^`]+` shipped: Fix the layout/);
  r = await call('class', { action: 'add', text: 'Mark essays' });
  await call('class', { action: 'build', ref: r.body.tasks[0] });
  assert.equal(started.at(-1).local, true, 'a private project builds on local models');
});

test('no Build for a project on another device', async (t) => {
  const w = setup(t), call = await server(t, w, { buildDevice: 'mainhost', pipeline: { control: { list: () => [], status: () => [], start: async () => { throw new Error('should not start'); } }, store: { get: () => ({}) }, keys: { resolve: () => null } } });
  const r = await call('site', { action: 'add', text: 'x' });
  assert.deepEqual([r.body.canBuild, r.body.buildNote], [false, 'Builds run on mainhost; this project lives on neon.']);
  assert.equal((await call('site', { action: 'build', ref: r.body.tasks[0] })).status, 409);
});

test('the block a chat is told is empty for a list that cannot be read', async (t) => {
  const w = setup(t);
  assert.equal(await w.lists.brief('missing'), null);
  assert.equal(listBlock(null), '');
});
