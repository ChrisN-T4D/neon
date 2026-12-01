// A project's own conversation (core/projects/sessions.mjs + the `project` option of chat/manager.mjs): its prompt says whose conversation it
// is and carries the code-built project state; a local (student-data) project stays on the private engine; the server keeps each project's
// messages in its own session and refuses agents reading it; cards from a project engine belong to that project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatManager } from '../core/chat/manager.mjs';
import { Asks } from '../core/chat/asks.mjs';
import { createRegistry } from '../core/projects/registry.mjs';
import { createProjectSessions, isProjectSession, projectOfSession, projectSessionId } from '../core/projects/sessions.mjs';
import { createSessionServer } from '../core/server/server.mjs';

function fakeRunner(id, klass, starts) {
  return () => ({ id, klass, supportsSteer: true,
    start: (opts) => { starts.push({ id, ...opts }); return { id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: id, thread: 't1' } }; yield { v: 1, type: 'run.finished', data: { reason: 'done', usage: { contextTokens: 1000 } } }; })() }; } });
}
function setup(project, projectState = async () => 'Repo: mainhost:/home/owner/mre-custom, branch main, no uncommitted changes.') {
  const log = [], starts = []; let seq = 0;
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { fake: fakeRunner('fake', 'cloud', starts), opencode: fakeRunner('opencode', 'local', starts) }, defaultRunner: 'auto',
    runnerInfo: [{ id: 'fake', klass: 'cloud', ok: true, label: 'Fake' }, { id: 'opencode', klass: 'local', ok: true, label: 'Private' }], persona: 'p', dir: mkdtempSync(join(tmpdir(), 'projchat-')), cwd: '/tmp',
    brief: async () => ({ text: 'brief', openQuestions: [] }), session: projectSessionId(project.id), project, projectState });
  const settle = async () => { for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 10)); };
  return { mgr, log, starts, settle };
}
const RENTAL = { id: 'rental', name: 'Rental', home: { device: 'mainhost', path: '/home/owner/mre-custom' }, local: false };
const GRADING = { id: 'grading', name: 'Grading', home: { device: 'mainhost', path: '/home/owner/grader-engine' }, local: true };

test('session ids: proj-<id>, recognised, and mapped back to the project', () => {
  assert.equal(projectSessionId('rental'), 'proj-rental');
  assert.ok(isProjectSession('proj-rental')); assert.ok(!isProjectSession('main')); assert.ok(!isProjectSession('doc-0123456789abcdef01234567')); assert.ok(!isProjectSession('proj-../x'));
  assert.equal(projectOfSession('proj-class-tools'), 'class-tools'); assert.equal(projectOfSession('main'), null);
});

test('a project conversation tells the model whose it is and gives it the project state, built fresh each turn', async () => {
  let n = 0;
  const { mgr, starts, settle } = setup(RENTAL, async () => `Repo: mainhost:/home/owner/mre-custom, branch main, ${++n} uncommitted files.`);
  await mgr.send('hello', { runner: 'fake' }); await settle();
  await mgr.send('again', { runner: 'fake' }); await settle();
  assert.match(starts[0].systemPrompt, /This is the Rental project's own conversation \(project rental\)\. Its home is the git repository \/home\/owner\/mre-custom on mainhost/);
  assert.match(starts[0].systemPrompt, /cannot see the user's main Neon chat or any other project's conversation/);
  assert.match(starts[0].systemPrompt, /Project state, built by Neon .*branch main, 1 uncommitted files\./s);
  assert.equal(mgr.status.project, 'rental');
  // A resumed thread keeps its first system prompt in the CLI, but the manager computed the state again for the second turn.
  assert.equal(n, 2);
});

test('a failing project-state builder never stops the turn', async () => {
  const { mgr, starts, settle } = setup(RENTAL, async () => { throw new Error('git is down'); });
  await mgr.send('hello', { runner: 'fake' }); await settle();
  assert.equal(starts.length, 1); assert.doesNotMatch(starts[0].systemPrompt, /Project state/);
});

test('a local (student-data) project: every segment is student, the cloud engine is refused, the private engine answers, /student off is refused', async () => {
  const { mgr, log, starts, settle } = setup(GRADING);
  await assert.rejects(mgr.send('grade this', { runner: 'fake' }), (e) => e.code === 'student-data');
  assert.ok(mgr.isStudent);
  await mgr.send('grade this', { runner: 'opencode' }); await settle();
  assert.equal(starts.length, 1); assert.equal(starts[0].id, 'opencode');
  assert.ok(log.filter((e) => e.type === 'message').every((e) => e.dataClass === 'student'));
  await assert.rejects(mgr.send('/student off'), (e) => e.code === 'student-data' && /can't be turned off/.test(e.message));
  // The router picks the private engine by itself.
  await mgr.send('and this one'); await settle();
  assert.equal(starts.at(-1).id, 'opencode');
});

test('project sessions: one manager per project, archived projects refused, a changed project gets a fresh manager, idle ones are let go', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projsess-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = createRegistry({ file: join(dir, 'projects.json') });
  registry.importSeed({ v: 1, projects: [RENTAL, GRADING, { id: 'old', name: 'Old', status: 'archive', home: { device: 'mainhost', path: '/x/old' } }] });
  const made = [], released = []; let clock = 0;
  const sessions = createProjectSessions({ dir, registry, now: () => clock, idleMs: 1000, onRelease: (id) => released.push(id),
    make: ({ session, project, dir: d }) => { made.push({ session, project: project.id, dir: d }); return { session, status: { running: false }, idle: true, tick: async () => {}, dispose() {} }; } });
  const a = sessions.get('rental'); assert.equal(sessions.get('rental'), a);
  assert.deepEqual(made, [{ session: 'proj-rental', project: 'rental', dir: join(dir, 'project-chats', 'rental') }]);
  assert.throws(() => sessions.get('nope'), (e) => e.status === 404);
  assert.throws(() => sessions.get('old'), (e) => e.status === 409);
  registry.update('rental', { name: 'Rental house' });
  assert.notEqual(sessions.get('rental'), a); assert.deepEqual(released, ['proj-rental']);
  clock = 5000; await sessions.tick();
  assert.deepEqual(sessions.sessions(), []); assert.equal(released.length, 2);
});

test('cards from a project engine belong to that project session', () => {
  assert.equal(Asks.session({ user: 'claude', projectSession: 'proj-rental' }), 'proj-rental');
  assert.equal(Asks.session({ user: 'claude', docSession: 'doc-0123456789abcdef01234567' }), 'doc-0123456789abcdef01234567');
  assert.equal(Asks.session({ user: 'claude' }), 'main');
});

test('server: a message to a project lands in its own session, not main; agents cannot read it; archived projects are refused', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projsrv-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = createRegistry({ file: join(dir, 'projects.json') });
  projects.importSeed({ v: 1, projects: [RENTAL, { id: 'old', name: 'Old', status: 'archive', home: { device: 'mainhost', path: '/x/old' } }] });
  const starts = [];
  const projectChat = ({ publish, history, session, project, dir: d }) => new ChatManager({ publish, history, session, project, projectState: async () => `state of ${project.id}`,
    runnerFactories: { fake: fakeRunner('fake', 'cloud', starts) }, defaultRunner: 'fake', runnerInfo: [{ id: 'fake', klass: 'cloud', ok: true, label: 'Fake' }], persona: 'p', dir: d, cwd: '/tmp', brief: async () => ({ text: 'b', openQuestions: [] }) });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, agent: { user: 'claude', kind: 'agent', class: 'cloud' } }, projects, projectChat });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json() }; };
  const sent = await call('ui-1', 'POST', '/projects/rental/chat', { text: 'where is the railway job at?' });
  assert.equal(sent.status, 200); assert.equal(sent.body.session, 'proj-rental');
  for (let i = 0; i < 100 && starts.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.match(starts[0].systemPrompt, /state of rental/);
  const tail = await call('ui-1', 'GET', '/sessions/proj-rental/tail');
  assert.ok(tail.body.events.some((e) => e.type === 'message' && e.data.text === 'where is the railway job at?'));
  const mainTail = await call('ui-1', 'GET', '/sessions/main/tail');
  assert.ok(!(mainTail.body.events ?? []).some((e) => e.type === 'message' && e.data?.text === 'where is the railway job at?'));
  assert.equal((await call('agent', 'GET', '/sessions/proj-rental/tail')).status, 403);
  assert.equal((await call('agent', 'POST', '/projects/rental/chat', { text: 'x' })).status, 403);
  assert.equal((await call('ui-1', 'POST', '/projects/old/chat', { text: 'x' })).status, 409);
  assert.equal((await call('ui-1', 'POST', '/projects/rental/chat', { text: '  ' })).status, 400);
  const st = await call('ui-1', 'GET', '/projects/rental/chat');
  assert.equal(st.body.session, 'proj-rental'); assert.equal(st.body.status.project, 'rental');
});

test('chat routes take ?project=<id>: state, send and cancel reach that project; /job there names its repo; /authorize is refused there', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projroutes-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = createRegistry({ file: join(dir, 'projects.json') });
  projects.importSeed({ v: 1, projects: [RENTAL] });
  const starts = [], jobCommands = [];
  const mk = ({ publish, history, session, project, dir: d }) => new ChatManager({ publish, history, session, project, projectState: async () => 'state',
    runnerFactories: { fake: fakeRunner('fake', 'cloud', starts) }, defaultRunner: 'fake', runnerInfo: [{ id: 'fake', klass: 'cloud', ok: true, label: 'Fake' }], persona: 'p', dir: d, cwd: '/tmp', brief: async () => ({ text: 'b', openQuestions: [] }) });
  const chat = ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { fake: fakeRunner('fake', 'cloud', starts) }, defaultRunner: 'fake', runnerInfo: [{ id: 'fake', klass: 'cloud', ok: true, label: 'Fake' }], persona: 'p', dir: mkdtempSync(join(tmpdir(), 'projmain-')), cwd: '/tmp', brief: async () => ({ text: 'b', openQuestions: [] }) });
  const pipeline = { keys: { resolve: () => undefined }, toolDefs: () => [], submit: async () => '', control: { start: async (o) => { jobCommands.push(o); return 'job-1'; }, list: () => [], get: () => null, answer: async () => {} }, store: { get: () => ({ version: 1, config: { roles: {} } }), at: () => null } };
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' } }, chat, projects, projectChat: mk, pipeline });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: 'Bearer ui-1', 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json() }; };
  const state = await call('GET', '/chat/state?project=rental');
  assert.equal(state.status, 200); assert.equal(state.body.session, 'proj-rental'); assert.equal(state.body.project, 'rental');
  assert.equal((await call('GET', '/chat/state')).body.session, 'main');
  assert.equal((await call('GET', '/chat/state?project=nope')).status, 404);
  const sent = await call('POST', '/chat/send', { text: 'how is the railway work going?', project: 'rental' });
  assert.equal(sent.status, 202); assert.equal(sent.body.segment !== undefined, true);
  for (let i = 0; i < 100 && starts.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.match(starts[0].systemPrompt, /Rental project's own conversation/);
  assert.equal((await call('POST', '/chat/cancel?project=rental')).status, 200);
  const job = await call('POST', '/chat/send', { text: '/job finish the runbook', project: 'rental' });
  assert.equal(job.status, 202); assert.equal(job.body.handled, 'pipeline');
  assert.match(jobCommands[0].request.text, /^finish the runbook\n\n\(Project Rental: work in the repo \/home\/owner\/mre-custom on mainhost\.\)$/);
  const before = starts.length, auth = await call('POST', '/chat/send', { text: '/authorize 123456', project: 'rental' });
  assert.ok([400, 404].includes(auth.status)); await new Promise((r) => setTimeout(r, 50)); assert.equal(starts.length, before, 'the admin code never reaches an engine');
  assert.equal((await call('POST', '/chat/send', { text: 'x', project: 'rental', document: { path: '/a.docx' } })).status, 400);
});

test('a Board notice for a card that is running again is dropped (the Board is asked at delivery); a finished card\'s notice is delivered', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'notice-stale-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const starts = [], asked = [];
  const status = { 'aaaaaaaa-0000-0000-0000-000000000001': { agentStatus: 'executing', columnId: 'review' }, 'aaaaaaaa-0000-0000-0000-000000000002': { agentStatus: 'complete', columnId: 'review' } };
  const chat = ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { fake: fakeRunner('fake', 'cloud', starts) }, defaultRunner: 'fake', runnerInfo: [{ id: 'fake', klass: 'cloud', ok: true, label: 'Fake' }], persona: 'p', dir: mkdtempSync(join(tmpdir(), 'notice-main-')), cwd: '/tmp', brief: async () => ({ text: 'b', openQuestions: [] }) });
  const srv = createSessionServer({ dir, chat, tokens: { hook: { user: 'board', kind: 'agent', class: 'cloud', scope: 'board-hook' } }, boardCard: async (project, card) => { asked.push([project, card]); return status[card] ?? null; }, restartDelayMs: 0 });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const hook = (card, title) => fetch(`${base}/hooks/board`, { method: 'POST', headers: { authorization: 'Bearer hook', 'content-type': 'application/json' }, body: JSON.stringify({ event: 'review', title, project: '117557a6', card }) });
  assert.equal((await hook('aaaaaaaa-0000-0000-0000-000000000001', 'Restarted card')).status, 202);
  for (let i = 0; i < 100 && asked.length < 1; i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(asked[0], ['117557a6', 'aaaaaaaa-0000-0000-0000-000000000001'], 'the Board was asked about that card, in its project');
  assert.equal(starts.length, 0, 'no engine turn for a stale "finished"');
  assert.equal((await hook('aaaaaaaa-0000-0000-0000-000000000002', 'Finished card')).status, 202);
  for (let i = 0; i < 200 && starts.length < 1; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(starts.length, 1, 'a real result is delivered'); assert.match(starts[0].prompt, /Finished card/);
});
