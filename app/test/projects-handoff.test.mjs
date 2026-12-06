// Project switching, handoff drafts, and project creation via approval card
// (core/chat/open-tool.mjs, core/server/routes/mcp.mjs, core/gateway/tools/projects.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../core/projects/registry.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createRulesStore } from '../core/policy/rules-store.mjs';
import { setExtraRules, isStudentPath } from '../core/policy/policy.mjs';
import { applySecretMarks } from './user-marks.mjs';

const TEACH = { id: 'teaching', name: 'Teaching', aliases: ['courses'], home: { device: 'host', path: '/home/owner/teaching' } };
const MM = { id: 'methods-market', name: 'Methods Market', aliases: ['mm', 'statassignments'], home: { device: 'host', path: '/home/owner/statassignments' } };
const GRADE = { id: 'grading', name: 'Grading', aliases: ['grader'], local: true, home: { device: 'host', path: '/home/owner/grader-engine' } };
const GRADE2 = { id: 'grading-notes', name: 'Grading Notes', local: true, home: { device: 'host', path: '/home/owner/grading-notes' } };
const OLD = { id: 'old-thing', name: 'Old Thing', status: 'archive', home: { device: 'host', path: '/home/owner/old-thing' } };

const ENG_CLOUD = { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' };
const ENG_LOCAL = { user: 'opencode', kind: 'agent', class: 'local', scope: 'mcp-shell' };

async function boot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'projho-'));
  t.after(() => { setExtraRules(null); rmSync(dir, { recursive: true, force: true }); });
  const rules = createRulesStore({ file: join(dir, 'gateway-rules.json'), home: '/home/owner' }); rules.read();
  const projects = createRegistry({ file: join(dir, 'projects.json') });
  projects.importSeed({ v: 1, projects: [TEACH, MM, GRADE, GRADE2, OLD] });

  const ranCommands = [], wrote = [];
  const devices = {
    writeFile: async (device, path, content) => { wrote.push({ device, path, content }); return { undoId: 'u', bytes: content.length }; },
    known: () => ['host'],
    homeOf: () => '/home/owner',
    runCommand: async (device, command, opts) => {
      ranCommands.push({ device, command, opts });
      return { ok: true, code: 0, output: 'Initialized empty Git repository' };
    },
  };

  let gateway = null;
  let srv = null;
  const asks = new Asks({
    dir,
    executor: createExecutor({
      actions: {},
      ha: { todos: [] },
      extra: {
        gateway_call: {
          followUp: true,
          check: (a) => {
            if (!gateway?.needsApproval?.(a.tool) || !a.caller?.user) throw Object.assign(new Error('not approvable'), { tool: true });
            return {
              tool: a.tool,
              args: a.args,
              caller: {
                user: a.caller.user,
                class: a.caller.class,
                ...(typeof a.caller.projectSession === 'string' ? { projectSession: a.caller.projectSession } : {}),
                ...(typeof a.caller.docSession === 'string' ? { docSession: a.caller.docSession } : {}),
              },
            };
          },
          say: (o) => gateway.describe(o.tool, o.args).say,
          alt: (o) => gateway.describe(o.tool, o.args).alt,
          run: (o, _who, opts) => gateway.executeApproved(o.tool, o.args, o.caller, opts),
        },
      },
    }),
  });

  gateway = createGateway({
    rules,
    devices,
    ha: { todos: [] },
    upstreams: {},
    asks,
    home: '/home/owner',
    projects: () => projects,
    openProject: (caller, args, opts) => srv?.openProjectFor?.(caller, args, opts),
    isSourcePrivate: (caller) => srv?.isSourcePrivate?.(caller) ?? false,
  });

  srv = createSessionServer({
    dir,
    projects,
    asks,
    gateway,
    tokens: {
      ui: { user: 'owner', kind: 'ui' },
      main: ENG_CLOUD,
      mainLocal: ENG_LOCAL,
      teach: { ...ENG_CLOUD, projectSession: 'proj-teaching' },
      mm: { ...ENG_CLOUD, projectSession: 'proj-methods-market' },
      grade: { ...ENG_LOCAL, projectSession: 'proj-grading' },
      doc: { ...ENG_CLOUD, docSession: 'doc:x' },
    },
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const rpc = (tok, method, params) => fetch(`${base}/mcp/shell`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }).then((r) => r.json());
  const call = async (tok, name, args) => (await rpc(tok, 'tools/call', { name, arguments: args })).result;
  const tail = async (session) => (await fetch(`${base}/sessions/${session}/tail`, { headers: { authorization: 'Bearer ui' } }).then((r) => r.json())).events ?? [];
  const answer = (askId, choice) => fetch(`${base}/chat/answer`, {
    method: 'POST',
    headers: { authorization: 'Bearer ui', 'content-type': 'application/json' },
    body: JSON.stringify({ askId, choice }),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  return { projects, asks, ranCommands, wrote, rules, rpc, call, tail, answer };
}

test('a project chat can switch to another project by name or alias and carry a handoff draft', async (t) => {
  const s = await boot(t);
  const r = await s.call('teach', 'open_workspace', {
    workspace: 'project',
    project: 'Methods Market',
    message: 'Canvas v10 is set. Un-gate SPSS next.',
    reason: 'Pick up SPSS work in Methods Market',
  });
  assert.equal(r.isError, false, r.content[0].text);
  assert.match(r.content[0].text, /Methods Market/);
  assert.match(r.content[0].text, /handoff note prefilled/);

  const evs = (await s.tail('proj-teaching')).filter((e) => e.type === 'workspace.open');
  assert.equal(evs.length, 1);
  assert.equal(evs[0].data.workspace, 'project');
  assert.equal(evs[0].data.project, 'methods-market');
  assert.equal(evs[0].data.link, '#/projects?p=methods-market');
  assert.equal(evs[0].data.label, 'Methods Market');
  assert.equal(evs[0].data.draft, 'Canvas v10 is set. Un-gate SPSS next.');
  assert.equal(evs[0].data.reason, 'Pick up SPSS work in Methods Market');
  assert.equal((await s.tail('main')).filter((e) => e.type === 'workspace.open').length, 0, 'lands in the source project session, not main');
});

test('main chat can open a project with a handoff draft, and a project chat can return to main chat', async (t) => {
  const s = await boot(t);
  const toProj = await s.call('main', 'open_workspace', { workspace: 'project', project: 'mm', message: 'Check branch rm/semester-timeline.' });
  assert.equal(toProj.isError, false, toProj.content[0].text);
  const mainEvs = (await s.tail('main')).filter((e) => e.type === 'workspace.open');
  assert.equal(mainEvs.length, 1);
  assert.equal(mainEvs[0].data.project, 'methods-market');
  assert.equal(mainEvs[0].data.draft, 'Check branch rm/semester-timeline.');

  const toMain = await s.call('teach', 'open_workspace', { workspace: 'chat', message: 'Cross-project summary ready.' });
  assert.equal(toMain.isError, false, toMain.content[0].text);
  const teachEvs = (await s.tail('proj-teaching')).filter((e) => e.type === 'workspace.open');
  assert.equal(teachEvs.length, 1);
  assert.equal(teachEvs[0].data.workspace, 'chat');
  assert.equal(teachEvs[0].data.draft, 'Cross-project summary ready.');
});

test('open_workspace validates project target: refuses same project, archived project, unknown project (listing options), and bad args', async (t) => {
  const s = await boot(t);
  const same = await s.call('teach', 'open_workspace', { workspace: 'project', project: 'teaching' });
  assert.equal(same.isError, true); assert.match(same.content[0].text, /already in Teaching/);

  const archived = await s.call('teach', 'open_workspace', { workspace: 'project', project: 'old-thing' });
  assert.equal(archived.isError, true); assert.match(archived.content[0].text, /archived/);

  const unknown = await s.call('teach', 'open_workspace', { workspace: 'project', project: 'nope-project' });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /Methods Market \(methods-market\)/);
  assert.match(unknown.content[0].text, /project_create/);

  const tooLong = await s.call('teach', 'open_workspace', { workspace: 'project', project: 'mm', message: 'x'.repeat(4001) });
  assert.equal(tooLong.isError, true); assert.match(tooLong.content[0].text, /4000/);

  const wrongWs = await s.call('teach', 'open_workspace', { workspace: 'home' });
  assert.equal(wrongWs.isError, true); assert.match(wrongWs.content[0].text, /cannot switch the user's other screens/);
});

test('student-data privacy wall: a local/student conversation cannot carry a handoff message to a cloud project or main chat, but can switch without a message or hand off to another local project', async (t) => {
  const s = await boot(t);
  const blockedCloud = await s.call('grade', 'open_workspace', { workspace: 'project', project: 'methods-market', message: 'Student Alice scored 82.' });
  assert.equal(blockedCloud.isError, true);
  assert.match(blockedCloud.content[0].text, /conversation is private/i);

  const blockedMain = await s.call('grade', 'open_workspace', { workspace: 'chat', message: 'Student Alice scored 82.' });
  assert.equal(blockedMain.isError, true);
  assert.match(blockedMain.content[0].text, /conversation is private/i);

  const blockedMainLocal = await s.call('mainLocal', 'open_workspace', { workspace: 'project', project: 'methods-market', message: 'Private note' });
  assert.equal(blockedMainLocal.isError, true);

  const okNoMsg = await s.call('grade', 'open_workspace', { workspace: 'project', project: 'methods-market' });
  assert.equal(okNoMsg.isError, false, okNoMsg.content[0].text);

  const okLocalToLocal = await s.call('grade', 'open_workspace', { workspace: 'project', project: 'grading-notes', message: 'Rubric check for Section 2.' });
  assert.equal(okLocalToLocal.isError, false, okLocalToLocal.content[0].text);
  const evs = (await s.tail('proj-grading')).filter((e) => e.type === 'workspace.open');
  assert.equal(evs.length, 2);
  assert.equal(evs[1].data.project, 'grading-notes');
  assert.equal(evs[1].data.draft, 'Rubric check for Section 2.');
  assert.equal(evs[1].dataClass, 'student');
});

test('project_list lists registered projects read-only', async (t) => {
  const s = await boot(t);
  const r = await s.call('teach', 'project_list', {});
  assert.equal(r.isError, false, r.content[0].text);
  assert.match(r.content[0].text, /Methods Market \(id: methods-market/);
  assert.match(r.content[0].text, /Grading \(id: grading, active, local-only\)/);
  assert.doesNotMatch(r.content[0].text, /old-thing/);

  const all = await s.call('teach', 'project_list', { include_archived: true });
  assert.match(all.content[0].text, /old-thing/);
});

test('project_create proposes an approval card, creates the project (and folder) on Approve, and opens it with the handoff draft', async (t) => {
  const s = await boot(t);
  const r = await s.call('teach', 'project_create', {
    name: 'Fall 2027 Lab',
    home: '~/fall-2027-lab',
    create_dir: true,
    aliases: ['f27 lab'],
    message: 'Set up the Fall 2027 lab repo and syllabus.',
    reason: 'New standalone course repo',
  });
  assert.equal(r.isError, false, r.content[0].text);
  assert.match(r.content[0].text, /approval/i);
  assert.equal(s.projects.get('fall-2027-lab'), null, 'not created before approval');
  assert.equal(s.ranCommands.length, 0, 'no mkdir/git init before approval');

  const cards = (await s.tail('proj-teaching')).filter((e) => e.type === 'ask.question');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].data.kind, 'approval');
  assert.match(cards[0].data.question, /Create project "Fall 2027 Lab" \(fall-2027-lab\)/);
  assert.ok(cards[0].data.details.some((d) => d.includes('/home/owner/fall-2027-lab')));
  assert.ok(cards[0].data.details.some((d) => d.includes('prefilled handoff draft')));

  const approved = await s.answer(cards[0].data.askId, 'Approve');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.outcome, 'done', JSON.stringify(approved.body));

  const created = s.projects.get('fall-2027-lab');
  assert.ok(created, 'project registered after Approve');
  assert.equal(created.home.path, '/home/owner/fall-2027-lab');
  assert.equal(s.ranCommands.length, 1);
  assert.match(s.ranCommands[0].command, /mkdir -p '\/home\/owner\/fall-2027-lab'/);
  assert.match(s.ranCommands[0].command, /git -C '\/home\/owner\/fall-2027-lab' init/);

  const opens = (await s.tail('proj-teaching')).filter((e) => e.type === 'workspace.open');
  assert.equal(opens.length, 1, 'workspace.open published into the session that requested project_create');
  assert.equal(opens[0].data.project, 'fall-2027-lab');
  assert.equal(opens[0].data.draft, 'Set up the Fall 2027 lab repo and syllabus.');
});

test('project_create enforces walls: opt-in secret paths, home clashes, doc chat, and private->cloud draft leak', async (t) => {
  const s = await boot(t);
  applySecretMarks({ home: '/home/owner' });
  const secret = await s.call('teach', 'project_create', { name: 'SSH', home: '/home/owner/.ssh' });
  assert.equal(secret.isError, true); assert.match(secret.content[0].text, /secrets wall/);

  const clash = await s.call('teach', 'project_create', { name: 'Dup', home: '/home/owner/statassignments' });
  assert.equal(clash.isError, true); assert.match(clash.content[0].text, /already the home of project/);

  const outsideCreate = await s.call('teach', 'project_create', { name: 'Etc', home: '/tmp/nope', create_dir: true });
  assert.equal(outsideCreate.isError, true); assert.match(outsideCreate.content[0].text, /only creates folders inside/);

  const fromDoc = await s.call('doc', 'project_create', { name: 'DocProj', home: '~/docproj' });
  assert.equal(fromDoc.isError, true); assert.match(fromDoc.content[0].text, /document chat/);

  assert.equal(s.asks.open().length, 0, 'no approval card raised for any refused call');

  // Material leaving a private conversation: private unless the user, who sees all of it, says otherwise.
  const long = `Plan: ${'x'.repeat(600)} END`;
  const r = await s.call('grade', 'project_create', { name: 'CloudNew', home: '~/cloudnew', message: long });
  assert.equal(r.isError, false, r.content[0].text);
  const card = (await s.tail('proj-grading')).find((e) => e.type === 'ask.question');
  assert.deepEqual(card.data.options, ['Approve', 'Not private: cloud allowed', 'Deny']);
  assert.ok(card.data.details.some((d) => d.includes(long)), 'the whole text is on the card');
  assert.ok(card.data.details.some((d) => /PRIVATE MODEL ONLY/.test(d)));
});

const cardIn = async (s, session) => (await s.tail(session)).filter((e) => e.type === 'ask.question').at(-1);

test('a model saying "local" decides nothing: the IRB project is open unless the user picks private, and its plan is saved', async (t) => {
  const s = await boot(t);
  await s.call('main', 'project_create', { name: 'School IRB', home: '~/school-irb', local: true, create_dir: true, files: [{ path: 'docs/plan.md', content: '# IRB plan\n' }] });
  const card = await cardIn(s, 'main');
  assert.deepEqual(card.data.options, ['Approve', 'Private model only', 'Deny']);
  assert.ok(card.data.details.some((d) => /assistant suggested keeping it private/.test(d)));
  const done = await s.answer(card.data.askId, 'Approve');
  assert.equal(done.body.outcome, 'done', JSON.stringify(done.body));
  assert.equal(s.projects.get('school-irb').local, false);
  assert.deepEqual(s.wrote.map((w) => w.path), ['/home/owner/school-irb/docs/plan.md']);
  assert.ok(s.ranCommands.some((c) => /commit -qm 'Initial project files'/.test(c.command)));
});

test('the second button flips it: private on request', async (t) => {
  const s = await boot(t);
  await s.call('main', 'project_create', { name: 'Notes', home: '~/notes-x' });
  await s.answer((await cardIn(s, 'main')).data.askId, 'Alt');
  assert.equal(s.projects.get('notes').local, true);
});

test('paths alone never force a project private (studentPaths is removed; privacy is opt-in on the card)', async (t) => {
  const s = await boot(t);
  assert.throws(() => s.rules.save({ delta: { studentPaths: { add: ['~/students'], remove: [] } } }), /Unknown list "studentPaths"/);
  assert.equal(isStudentPath('/home/owner/students/method-course/a.md'), false);
  await s.call('main', 'project_create', { name: 'Method', home: '~/students/method-course' });
  const card = await cardIn(s, 'main');
  assert.deepEqual(card.data.options, ['Approve', 'Private model only', 'Deny']);
  assert.ok(card.data.details.some((d) => /Open to every assistant/.test(d)));
  const done = await s.answer(card.data.askId, 'Approve');
  assert.equal(done.body.outcome, 'done', JSON.stringify(done.body));
  assert.equal(s.projects.get('method').local, false);
  await s.call('teach', 'project_create', { name: 'Marks', home: '~/marks/grading' });
  const unlisted = await cardIn(s, 'proj-teaching');
  assert.deepEqual(unlisted.data.options, ['Approve', 'Private model only', 'Deny'], 'nothing is guessed from a folder name: it opens to every assistant unless the user picks private');
  assert.ok(unlisted.data.details.some((d) => /Open to every assistant/.test(d)));
  const priv = await s.answer(unlisted.data.askId, 'Alt');
  assert.equal(priv.body.outcome, 'done', JSON.stringify(priv.body));
  assert.equal(s.projects.get('marks').local, true);
});

test('handoff out of a private conversation: opening it to cloud assistants carries the text the user read', async (t) => {
  const s = await boot(t);
  await s.call('grade', 'project_create', { name: 'Syllabus', home: '~/syllabus-x', message: 'Draft the syllabus from the textbook outline.' });
  const done = await s.answer((await cardIn(s, 'proj-grading')).data.askId, 'Alt');
  assert.equal(done.body.outcome, 'done', JSON.stringify(done.body));
  const open = (await s.tail('proj-grading')).filter((e) => e.type === 'workspace.open').at(-1);
  assert.equal(open.data.draft, 'Draft the syllabus from the textbook outline.');
  assert.notEqual(open.dataClass, 'student');
});

test('project_update switches private off on a card, and project_remove only unlists', async (t) => {
  const s = await boot(t);
  const grading = await s.call('main', 'project_update', { project: 'grading', private: false });
  assert.equal(grading.isError, false, 'a project the user kept private can be opened up: it is their call, on a card'); await s.answer((await cardIn(s, 'main')).data.askId, 'Deny');
  assert.equal(s.projects.get('grading').local, true, 'denying leaves it private');
  await s.call('main', 'project_create', { name: 'Notes', home: '~/notes-y' });
  await s.answer((await cardIn(s, 'main')).data.askId, 'Alt');
  const r = await s.call('main', 'project_update', { project: 'notes', private: false, name: 'IRB Notes' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(s.projects.get('notes').local, true, 'nothing before approval');
  const card = await cardIn(s, 'main');
  assert.ok(card.data.details.some((d) => /ON → OFF/.test(d)));
  await s.answer(card.data.askId, 'Approve');
  assert.equal(s.projects.get('notes').local, false); assert.equal(s.projects.get('notes').name, 'IRB Notes');
  await s.call('main', 'project_remove', { project: 'notes' });
  await s.answer((await cardIn(s, 'main')).data.askId, 'Approve');
  assert.equal(s.projects.get('notes'), null);
});
