// Pipeline keys and the write fence, end to end: the real server's /mcp/shell, the real gateway, a real job runner.
// A key sees and may call only its run's tools; writes land only on the step's files in the job's worktree; commands
// only from the plan; a handed-in key stops working; a card in the main chat never pauses a job's run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { checkFence, inside } from '../core/pipeline/fence.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { setExtraRules } from '../core/policy/policy.mjs';
import { applySecretMarks, secretMarksForFile } from './user-marks.mjs';

// Opt-in secret path/name rules for pipeline fence and secret-lift checks.
secretMarksForFile({ home: '/home/owner' });

const ROOT = '/home/owner/neon-jobs/job-1';
const scopeOf = (o = {}) => ({ job: 'job-1', run: 'run-1', step: 's1', purpose: 'work', tools: ['read_file', 'write_file', 'run_command', 'submit_result'], submit: ['submit_result'], fence: { device: 'host', root: ROOT, files: ['src/greet.js'], commands: ['node --test test/greet.test.js'] }, ...o });

test('the fence: only listed tools; writes only to the step\'s files inside the worktree; only the plan\'s commands, run in the worktree', () => {
  const s = scopeOf();
  assert.throws(() => checkFence('sandbox_run', {}, s), /refused: this step's key can't use sandbox_run/);
  assert.deepEqual(checkFence('write_file', { device: 'host', path: `${ROOT}/src/greet.js`, content: 'x' }, s).path, `${ROOT}/src/greet.js`);
  assert.throws(() => checkFence('write_file', { device: 'host', path: `${ROOT}/package.json`, content: 'x' }, s), /package.json isn't one of this step's files \(src\/greet.js\)/);
  assert.throws(() => checkFence('write_file', { device: 'host', path: `${ROOT}/src/../../job-2/src/greet.js`, content: 'x' }, s), /outside this job's worktree/);
  assert.throws(() => checkFence('write_file', { device: 'host', path: 'src/greet.js', content: 'x' }, s), /outside this job's worktree/);
  assert.throws(() => checkFence('write_file', { device: 'host', path: '~/neon-jobs/job-1/src/greet.js', content: 'x' }, s), /outside this job's worktree/);
  assert.throws(() => checkFence('write_file', { device: 'neon', path: `${ROOT}/src/greet.js`, content: 'x' }, s), /worktree is on host, not neon/);
  assert.deepEqual(checkFence('run_command', { device: 'host', command: ' node --test test/greet.test.js ' }, s), { device: 'host', command: `cd '${ROOT}' && node --test test/greet.test.js` });
  assert.throws(() => checkFence('run_command', { device: 'host', command: 'git push' }, s), /only this step's own check commands may run/);
  assert.throws(() => checkFence('run_command', { device: 'host', command: 'node --test test/greet.test.js', credential: 'host-sudo' }, s), /permissions card didn't approve credential/);
  assert.throws(() => checkFence('write_file', { device: 'host', path: `${ROOT}/src/greet.js` }, scopeOf({ fence: null })), /may not write files/);
  assert.deepEqual(checkFence('read_file', { device: 'host', path: '/etc/hosts' }, s), { device: 'host', path: '/etc/hosts' }, 'reading is not fenced (the gateway\'s own walls still apply)');
  assert.equal(inside(ROOT, ROOT), null); assert.equal(inside(ROOT, `${ROOT}x/a`), null); assert.equal(inside(ROOT, `${ROOT}/a/./b`), 'a/b');
});

test('the keyring: a run that edits needs a fence, one that doesn\'t may not have one; revoke by run and by job', () => {
  const k = createKeyring();
  assert.throws(() => k.mint({ job: 'j', run: 'r', purpose: 'work', engine: 'codex', cls: 'cloud' }), /a work run needs a fence/);
  assert.throws(() => k.mint({ job: 'j', run: 'r', purpose: 'plan', engine: 'claude', cls: 'cloud', fence: { device: 'host', root: '/x', files: [] } }), /may not edit/);
  assert.throws(() => k.mint({ job: 'j', run: 'r', purpose: 'fix', engine: 'opencode', cls: 'local', fence: { device: 'host', root: 'relative', files: [] } }), /absolute root/);
  const a = k.mint({ job: 'j', run: 'r1', purpose: 'plan', engine: 'claude', cls: 'cloud' }), b = k.mint({ job: 'j', run: 'r2', purpose: 'review', engine: 'codex', cls: 'cloud' }), c = k.mint({ job: 'k', run: 'r3', purpose: 'think', engine: 'codex', cls: 'cloud' });
  assert.deepEqual(k.resolve(a), { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell', docSession: 'job:j', pipeline: k.resolve(a).pipeline });
  assert.equal(Object.isFrozen(k.resolve(a).pipeline.tools), true);
  k.revokeRun('r1'); assert.equal(k.resolve(a), undefined); assert.ok(k.resolve(b));
  k.revokeJob('j'); assert.equal(k.resolve(b), undefined); assert.ok(k.resolve(c));
  assert.equal(k.resolve('constructor'), undefined); assert.equal(k.resolve(undefined), undefined);
});

async function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-keys-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ran = [], wrote = [];
  const lifts = []; // what reached the device layer as a job's lift (the node checks it again)
  const devices = { known: () => ['neon', 'host'], activeDevice: () => 'neon', homeOf: () => '/home/owner',
    runCommand: async (d, c, o = {}) => { ran.push(`${d}: ${c}`); if (o.lift) lifts.push(['run', o.lift]); return { ok: true, code: 0, output: 'pass 3' }; },
    readFile: async (d, p, o = {}) => { if (o.lift) lifts.push(['read', o.lift]); return `contents of ${p}`; }, listDir: async () => 'a\nb',
    findFiles: async (d, p) => `${p}/src/greet.js`,
    searchFiles: async (d, p, o) => `${p}/src/greet.js:1:${o.pattern}`,
    gitInfo: async (d, r, o) => `git ${o.action} ${r}`,
    writeFile: async (d, p, content, o = {}) => { wrote.push(`${d}:${p}`); if (o.lift) lifts.push(['write', o.lift]); return { bytes: content.length, backedUp: false, undoId: 'u1' }; },
    editFile: async (d, p, oldText, newText, o = {}) => { wrote.push(`edit:${d}:${p}`); if (o.lift) lifts.push(['edit', o.lift]); return { bytes: newText.length, backedUp: true, undoId: 'u2', replacements: 1 }; },
    deleteFile: async (d, p, o = {}) => { wrote.push(`delete:${d}:${p}`); if (o.lift) lifts.push(['delete', o.lift]); return { deleted: true, backedUp: true, undoId: 'u3' }; }, undoWrite: async () => ({}) };
  const asks = new Asks({ dir, executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x' }) });
  const gateway = createGateway({ devices, ha: null, upstreams: {}, asks, home: '/home/owner' });
  const keyring = createKeyring(), runs = [], cards = [];
  const ports = {
    run: async ({ run, key }) => { let end; runs.push({ ...run, key, end: () => end({ ok: true }) }); return { done: new Promise((r) => { end = r; }) }; },
    checks: async ({ checks }) => ({ results: checks.map((c) => ({ run: c.run, exit: 0, output: 'ok' })) }),
    diff: async ({ step }) => step.files.map((path) => ({ path, added: 1, removed: 0 })),
    apply: async () => {}, card: async ({ kind }) => { cards.push(kind); return `card-${cards.length}`; },
    worktree: { create: async (job) => ({ device: 'host', root: `/home/owner/neon-jobs/${job.id}` }), commit: async () => {}, discard: async () => {} },
    ship: async () => ({ ok: true, text: 'shipped' }),
  };
  let n = 0;
  const pipeline = createPipeline({ dir: join(dir, 'jobs'), store: createPipelineStore({ file: join(dir, 'p.json') }), keyring, ports, newId: (k) => `${k}-${++n}` });
  const srv = createSessionServer({ dir, tokens: { 'main-codex': { user: 'codex', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } }, asks, gateway, pipeline: pipeline.mcp });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const rpc = async (token, method, params = {}) => { const r = await fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return { status: r.status, body: r.status === 200 ? await r.json() : null }; };
  const call = async (token, name, args) => { const r = await rpc(token, 'tools/call', { name, arguments: args }); return r.status === 200 ? { text: r.body.result.content[0].text, isError: r.body.result.isError } : { status: r.status }; };
  return { pipeline, keyring, gateway, runs, cards, ran, wrote, lifts, asks, rpc, call, last: (p) => runs.filter((r) => r.purpose === p).at(-1) };
}

const PLAN = { goal: 'Add a greeting', repo: '/home/owner/demo', steps: [{ id: 's1', kind: 'code1', title: 'Add greet()', spec: 'export function greet(name)', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test test/greet.test.js' }] }], ship: { profile: 'demo' } };

test('/mcp/shell with a pipeline key: a short tool list, out-of-scope calls refused, the submit lands in the runner, then the key is dead', async (t) => {
  const w = await world(t);
  const id = await w.pipeline.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.pipeline.settled(id);
  const planKey = w.last('plan').key;
  const tools = (await w.rpc(planKey, 'tools/list')).body.result.tools.map((x) => x.name).sort();
  assert.deepEqual(tools, ['find_files', 'git_info', 'lab_map', 'list_dir', 'list_nodes', 'read_file', 'search_files', 'skill_list', 'skill_get', 'submit_plan', 'web_fetch', 'web_search'].sort().filter((x) => tools.includes(x)));
  assert.ok(tools.includes('submit_plan') && tools.includes('read_file') && tools.includes('find_files') && tools.includes('search_files') && tools.includes('git_info'));
  for (const hidden of ['write_file', 'edit_file', 'delete_file', 'run_command', 'ask_user', 'propose_action', 'conversation_history', 'open_workspace', 'sandbox_run', 'elevation_status']) assert.ok(!tools.includes(hidden), `${hidden} is not listed`);
  const refused = await w.call(planKey, 'write_file', { device: 'host', path: '/home/owner/demo/x.js', content: 'x' });
  assert.equal(refused.isError, true); assert.match(refused.text, /refused: this step's key can't use write_file/);
  assert.match((await w.call(planKey, 'ask_user', { question: 'ok?' })).text, /can't use ask_user/);
  assert.match((await w.call(planKey, 'read_file', { device: 'host', path: '/home/owner/demo/README.md' })).text, /contents of \/home\/owner\/demo\/README.md/);
  const bad = await w.call(planKey, 'submit_plan', { goal: 'x' });
  assert.equal(bad.isError, true); assert.match(bad.text, /Not accepted:[\s\S]*required property 'repo'/);
  const ok = await w.call(planKey, 'submit_plan', PLAN);
  assert.equal(ok.isError, false); assert.match(ok.text, /Plan accepted/);
  assert.equal((await w.rpc(planKey, 'tools/list')).status, 401, 'a key that handed in no longer works at all');
  await w.pipeline.settled(id);
  assert.equal(w.pipeline.get(id).state, 'awaiting_plan_card');
});

test('/mcp/shell with a worker key: the fence holds through the real gateway; a main-chat card never pauses the job', async (t) => {
  const w = await world(t);
  const id = await w.pipeline.start({ lane: 'job', request: { text: 'add a greeting' } }); await w.pipeline.settled(id);
  await w.call(w.last('plan').key, 'submit_plan', PLAN); w.last('plan').end(); await w.pipeline.settled(id);
  await w.pipeline.answer(id, 'card-1', 'approve'); await w.pipeline.settled(id);
  await w.pipeline.answer(id, w.pipeline.get(id).card.id, 'approve'); await w.pipeline.settled(id); // its permissions card
  const key = w.last('work').key, root = `/home/owner/neon-jobs/${id}`;
  const tools = (await w.rpc(key, 'tools/list')).body.result.tools.map((x) => x.name);
  assert.ok(['write_file', 'edit_file', 'delete_file', 'run_command', 'submit_result', 'read_file', 'find_files', 'search_files', 'git_info'].every((x) => tools.includes(x)));
  assert.ok(!tools.includes('submit_plan') && !tools.includes('sandbox_run') && !tools.includes('undo_change'));
  // A card waiting in the main chat for Codex pauses the main chat's Codex, not this job's Codex worker.
  w.asks.buildQuestion({ question: 'Which colour?' }, { user: 'codex', kind: 'agent', class: 'cloud' });
  assert.match((await w.call('main-codex', 'read_file', { device: 'host', path: '/home/owner/a' })).text, /waiting|paused|answer/i);
  const write = await w.call(key, 'write_file', { device: 'host', path: `${root}/src/greet.js`, content: 'export const greet = (n) => `Hello, ${n}!`;\n' });
  assert.equal(write.isError, false, write.text); assert.deepEqual(w.wrote, [`host:${root}/src/greet.js`]);
  const edit = await w.call(key, 'edit_file', { device: 'host', path: `${root}/src/greet.js`, old_text: 'Hello', new_text: 'Hi' });
  assert.equal(edit.isError, false, edit.text); assert.ok(w.wrote.includes(`edit:host:${root}/src/greet.js`));
  const del = await w.call(key, 'delete_file', { device: 'host', path: `${root}/src/greet.js` });
  assert.equal(del.isError, false, del.text); assert.ok(w.wrote.includes(`delete:host:${root}/src/greet.js`));
  const outsideDel = await w.call(key, 'delete_file', { device: 'host', path: `${root}/package.json` });
  assert.equal(outsideDel.isError, true); assert.match(outsideDel.text, /package.json isn't one of this step's files/);
  const outsideEdit = await w.call(key, 'edit_file', { device: 'host', path: `${root}/package.json`, old_text: 'a', new_text: 'b' });
  assert.equal(outsideEdit.isError, true); assert.match(outsideEdit.text, /package.json isn't one of this step's files/);
  const outside = await w.call(key, 'write_file', { device: 'host', path: `${root}/package.json`, content: '{}' });
  assert.equal(outside.isError, true); assert.match(outside.text, /package.json isn't one of this step's files/);
  const escape = await w.call(key, 'write_file', { device: 'host', path: '/home/owner/.bashrc', content: 'x' });
  assert.match(escape.text, /outside this job's worktree/);
  assert.equal(w.wrote.length, 3, 'nothing else was written');
  const cmd = await w.call(key, 'run_command', { device: 'host', command: 'node --test test/greet.test.js' });
  assert.equal(cmd.isError, false, cmd.text); assert.deepEqual(w.ran, [`host: cd '${root}' && node --test test/greet.test.js`]);
  assert.match((await w.call(key, 'run_command', { device: 'host', command: 'git push origin main' })).text, /only this step's own check commands may run/);
  assert.equal(w.ran.length, 1);
  assert.match((await w.call(key, 'submit_result', { summary: 'Added greet()' })).text, /running the step's checks/);
  assert.equal((await w.rpc(key, 'tools/list')).status, 401);
});

test('the job grant: a fenced write or command runs without a card even where one would normally be raised; a pipeline key never raises a card', async (t) => {
  const w = await world(t);
  const plan = { ...PLAN, steps: [{ id: 's1', kind: 'codeN', title: 'Add greet and its script', spec: 'greet + an npm script', files: ['src/greet.js', 'package.json'], checks: [{ type: 'command', run: 'node --test > out.txt' }] }] };
  const id = await w.pipeline.start({ lane: 'job', request: { text: 'x' } }); await w.pipeline.settled(id);
  await w.call(w.last('plan').key, 'submit_plan', plan); w.last('plan').end(); await w.pipeline.settled(id);
  await w.pipeline.answer(id, 'card-1', 'approve'); await w.pipeline.settled(id);
  await w.pipeline.answer(id, w.pipeline.get(id).card.id, 'approve'); await w.pipeline.settled(id); // its permissions card
  const key = w.last('work').key, root = `/home/owner/neon-jobs/${id}`;
  const cardsBefore = w.asks.open().length;
  // package.json normally needs a card (it runs as code); the plan card already approved it.
  const pkg = await w.call(key, 'write_file', { device: 'host', path: `${root}/package.json`, content: '{"scripts":{"test":"node --test"}}' });
  assert.equal(pkg.isError, false, pkg.text); assert.ok(w.wrote.includes(`host:${root}/package.json`));
  // A redirect into a file normally makes a command risky (a card); this exact command was on the plan card.
  const risky = await w.call(key, 'run_command', { device: 'host', command: 'node --test > out.txt' });
  assert.equal(risky.isError, false, risky.text); assert.deepEqual(w.ran.at(-1), `host: cd '${root}' && node --test > out.txt`);
  assert.equal(w.asks.open().length, cardsBefore, 'no card was raised');
});

test('a pipeline key never raises a card: what would need one is refused (here an always-ask tool rule)', async (t) => {
  const w = await world(t);
  applySecretMarks({ home: '/home/owner', extra: { toolAsk: { add: ['write_file'], remove: [] } } });
  t.after(() => setExtraRules(null));
  const plan = { ...PLAN, steps: [{ id: 's1', kind: 'code1', title: 'x', spec: 'x', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test' }] }] };
  const id = await w.pipeline.start({ lane: 'job', request: { text: 'x' } }); await w.pipeline.settled(id);
  await w.call(w.last('plan').key, 'submit_plan', plan); w.last('plan').end(); await w.pipeline.settled(id);
  await w.pipeline.answer(id, 'card-1', 'approve'); await w.pipeline.settled(id);
  await w.pipeline.answer(id, w.pipeline.get(id).card.id, 'approve'); await w.pipeline.settled(id); // its permissions card
  const before = w.asks.open().length, root = `/home/owner/neon-jobs/${id}`;
  const scope = w.keyring.resolve(w.last('work').key).pipeline;
  const r = await w.gateway.call('write_file', { device: 'host', path: `${root}/src/greet.js`, content: 'x' }, { user: 'codex', class: 'cloud', docSession: `job:${id}`, pipeline: scope }).catch((e) => e);
  assert.match(String(r.message ?? r.text), /refused: write_file would need the user's approval/); assert.equal(w.asks.open().length, before, 'no card');
  assert.equal(w.wrote.length, 0);
});

test('fence: a path in a job\'s working copy is walled as the repo path it stands for (opt-in secret repos stay walled; path names alone no longer block cloud)', () => {
  const keyring = createKeyring(), WT = '/home/owner/neon-jobs/job-s1', SECRET_REPO = '/home/owner/agent-bridge';
  const scopeFor = (repo, wt, cls, purpose = 'work') => keyring.resolve(keyring.mint({ job: 'job-1', run: `run-${repo}-${cls}-${purpose}`, purpose, engine: cls === 'local' ? 'opencode' : 'codex', cls,
    fence: purpose === 'work' ? { device: 'host', root: wt, files: ['app.py'], commands: ['true'] } : null, worktree: { root: wt, repo } })).pipeline;
  const secretCloud = scopeFor(SECRET_REPO, WT, 'cloud'), secretLocal = scopeFor(SECRET_REPO, WT, 'local'), secretReview = scopeFor(SECRET_REPO, WT, 'cloud', 'review');
  assert.equal(secretCloud.cls, 'cloud'); assert.deepEqual(secretCloud.worktree, { root: WT, repo: SECRET_REPO });
  assert.throws(() => checkFence('read_file', { device: 'host', path: `${WT}/app.py` }, secretCloud), /is \/home\/owner\/agent-bridge\/app\.py in the repo, which is behind the secrets wall/);
  assert.throws(() => checkFence('list_dir', { device: 'host', path: WT }, secretReview), /behind the secrets wall/, 'a reviewer or orchestrator is walled too, not only a worker');
  assert.throws(() => checkFence('git_info', { device: 'host', repo: WT, action: 'status' }, secretReview), /behind the secrets wall/, 'git_info checks repo against worktree secret wall');
  assert.throws(() => checkFence('delete_file', { device: 'host', path: `${WT}/app.py` }, secretCloud), /behind the secrets wall/);
  assert.throws(() => checkFence('write_file', { device: 'host', path: `${WT}/app.py`, content: 'x' }, secretCloud), /behind the secrets wall/);
  assert.throws(() => checkFence('read_file', { device: 'host', path: `${WT}/app.py` }, secretLocal), /behind the secrets wall/, 'secrets stay walled for local models too');
  // Path-only privacy walls are removed: a repo named grading/ is not blocked by path alone, while secret files inside it stay walled.
  const GWT = '/home/owner/neon-jobs/job-g1', GRADING_REPO = '/home/owner/grading';
  const gradingCloud = scopeFor(GRADING_REPO, GWT, 'cloud'), gradingLocal = scopeFor(GRADING_REPO, GWT, 'local');
  assert.deepEqual(checkFence('read_file', { device: 'host', path: `${GWT}/app.py` }, gradingCloud), { device: 'host', path: `${GWT}/app.py` });
  assert.equal(checkFence('write_file', { device: 'host', path: `${GWT}/app.py`, content: 'x' }, gradingCloud).path, `${GWT}/app.py`);
  assert.equal(checkFence('run_command', { device: 'host', command: 'true' }, gradingCloud).command, `cd '${GWT}' && true`);
  assert.throws(() => checkFence('git_info', { device: 'host', repo: GWT, action: 'diff', path: '.env' }, gradingLocal), /behind the secrets wall/, 'git_info checks relative path against secrets wall');
  assert.throws(() => checkFence('read_file', { device: 'host', path: `${GWT}/.env` }, gradingLocal), /behind the secrets wall/, 'secrets stay walled for everyone');
  // A plain repo: its copy reads as usual.
  const plain = keyring.resolve(keyring.mint({ job: 'job-p', run: 'run-p', purpose: 'review', engine: 'codex', cls: 'cloud', worktree: { root: '/home/owner/neon-jobs/job-p', repo: '/home/owner/demo' } })).pipeline;
  assert.equal(checkFence('read_file', { device: 'host', path: '/home/owner/neon-jobs/job-p/src/a.js' }, plain).path, '/home/owner/neon-jobs/job-p/src/a.js');
});

test('a job\'s approved lift reaches the gateway: a file that is a "secret" only by a word in its name can be read, written and named in a check; a real secret never', async (t) => {
  const w = await world(t);
  const root = '/home/owner/neon-jobs/job-77', rel = 'src/ChangePasswordForm.js', check = 'node --test test/token.test.js';
  const key = (lift) => w.keyring.resolve(w.keyring.mint({ job: 'job-77', run: `r${Math.random()}`, step: 's1', purpose: 'work', engine: 'codex', cls: 'cloud', fence: { device: 'host', root, files: [rel, '.env'], commands: [check] }, worktree: { root, repo: '/home/owner/demo' }, lift })).pipeline;
  const as = (scope) => ({ user: 'codex', kind: 'agent', class: 'cloud', docSession: 'job:job-77', pipeline: scope });
  const call = (name, args, scope) => w.gateway.call(name, args, as(scope)).then((r) => ({ ok: true, text: r.text }), (e) => ({ ok: false, text: e.message }));
  // Without the card's lift: refused, and the refusal says a card can allow it.
  const none = key(null);
  const r0 = await call('write_file', { device: 'host', path: `${root}/${rel}`, content: 'x' }, none);
  assert.equal(r0.ok, false); assert.match(r0.text, /secrets wall \(only because of a word in its name: a job can have it allowed on its permissions card/);
  assert.equal((await call('run_command', { device: 'host', command: check }, none)).ok, false);
  // With it: the exact paths, and the device layer gets the lift too (the node checks it again).
  const lifted = key({ root, paths: [rel, 'test/token.test.js'] });
  assert.equal((await call('write_file', { device: 'host', path: `${root}/${rel}`, content: 'x' }, lifted)).ok, true);
  assert.equal((await call('read_file', { device: 'host', path: `${root}/${rel}` }, lifted)).text, `contents of ${root}/${rel}`);
  const ran = await call('run_command', { device: 'host', command: check }, lifted);
  assert.equal(ran.ok, true, ran.text); assert.equal(w.ran.at(-1), `host: cd '${root}' && ${check}`);
  assert.deepEqual(w.lifts.map(([op]) => op), ['write', 'read', 'run']); assert.deepEqual(w.lifts[0][1], { root, paths: [rel, 'test/token.test.js'] });
  // A path the card didn't name, the same name outside the job copy, and a real secret stay refused.
  assert.match((await call('read_file', { device: 'host', path: `${root}/src/token-store.js` }, lifted)).text, /token-store\.js in the repo, which is behind the secrets wall/);
  assert.match((await call('read_file', { device: 'host', path: `/home/owner/demo/${rel}` }, lifted)).text, /holds secrets/);
  const env = key({ root, paths: ['.env'] });
  assert.match((await call('write_file', { device: 'host', path: `${root}/.env`, content: 'A=1' }, env)).text, /secrets wall\.$/, '.env is never liftable, and the refusal doesn\'t suggest a card');
});
