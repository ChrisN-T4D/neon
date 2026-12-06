import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { ClaudeRunner } from '../core/engines/runners/claude.mjs';
import { CodexRunner, translate as codexTranslate } from '../core/engines/runners/codex.mjs';
import { OpenCodeRunner } from '../core/engines/runners/opencode.mjs';
import { EventQueue, PolicyError, isValidModelName, makeEmitter } from '../core/engines/runners/types.mjs';
import { createRolesStore, defaultConfig, readDefaults, resolveRole, validateConfig, effectiveView } from '../core/engines/engine-roles.mjs';
import { route, LOCAL, CLAUDE, CODEX } from '../core/engines/router.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';

// ---- synthetic fixtures only: invented task texts, fake CLIs, a fake Board, temp folders. No real student data, no real engines.
const tmp = (p = 'roles-') => mkdtempSync(join(tmpdir(), p));
const clone = (o) => JSON.parse(JSON.stringify(o));
const fakeChild = () => { const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.kill = () => setImmediate(() => c.emit('close', null)); return c; };
const argvOf = (runner, opts = {}) => { let argv; const run = runner.start({ prompt: 'x', spawnImpl: (_b, a) => { argv = a; return fakeChild(); }, ...opts }); run.cancel(); return argv; };
const after = (argv, flag) => argv[argv.indexOf(flag) + 1];

// ---- 1. each runner passes the chosen model flag; a blank model passes none ----
test('Claude: --model <name> when a model is chosen, none when blank, the per-run model beats the constructor one', () => {
  assert.equal(after(argvOf(new ClaudeRunner(), { model: 'opus' }), '--model'), 'opus');
  assert.ok(!argvOf(new ClaudeRunner(), { model: '' }).includes('--model'));
  assert.ok(!argvOf(new ClaudeRunner()).includes('--model'), 'no model at all: the CLI default');
  assert.equal(after(argvOf(new ClaudeRunner({ model: 'sonnet' })), '--model'), 'sonnet');
  assert.equal(after(argvOf(new ClaudeRunner({ model: 'sonnet' }), { model: 'haiku' }), '--model'), 'haiku');
  assert.equal(after(argvOf(new ClaudeRunner({ extraArgs: ['--tools', ''] }), { model: 'opus[1m]' }), '--model'), 'opus[1m]');
});

test('Codex: -m <name> right after exec (fresh and resumed), none when blank, and the started event names the model', () => {
  const fresh = argvOf(new CodexRunner(), { model: 'gpt-6.1-sol' });
  assert.equal(fresh[0], 'exec'); assert.equal(fresh[1], '-m'); assert.equal(fresh[2], 'gpt-6.1-sol');
  const resumed = argvOf(new CodexRunner(), { model: 'gpt-5.6-luna', resume: 'thread-1' });
  assert.ok(resumed.indexOf('-m') > 0 && resumed.indexOf('-m') < resumed.indexOf('resume'), '-m is an option of exec, before the resume subcommand');
  assert.ok(!argvOf(new CodexRunner(), { model: '' }).includes('-m'));
  assert.ok(!argvOf(new CodexRunner()).includes('-m'));
  assert.equal(after(argvOf(new CodexRunner({ model: 'gpt-5.6-luna' })), '-m'), 'gpt-5.6-luna');
  const emit = makeEmitter({ runnerId: 'codex', klass: 'cloud', session: 's' });
  assert.equal(codexTranslate({ type: 'thread.started', thread_id: 't1' }, emit, { tools: new Map(), model: 'gpt-5.6-luna' })[0].data.model, 'gpt-5.6-luna');
  assert.equal(codexTranslate({ type: 'thread.started', thread_id: 't1' }, emit, { tools: new Map() })[0].data.model, undefined);
});

test('OpenCode: -m <model> (default local/deep), a per-run model overrides it, a blank model passes none', () => {
  assert.equal(after(argvOf(new OpenCodeRunner()), '-m'), 'local/deep');
  assert.equal(after(argvOf(new OpenCodeRunner(), { model: 'local/voice' }), '-m'), 'local/voice');
  assert.ok(!argvOf(new OpenCodeRunner({ model: '' })).includes('-m'));
  assert.equal(after(argvOf(new OpenCodeRunner({ model: '' }), { model: 'local/deep' }), '-m'), 'local/deep');
});

test('an invalid model name is refused by every runner before anything is spawned', () => {
  const never = () => { throw new Error('must not spawn'); };
  for (const bad of ['--dangerously-skip-permissions', 'two words', 'a;b', '-x', 'x'.repeat(101)]) {
    assert.equal(isValidModelName(bad), false, bad);
    for (const r of [new ClaudeRunner(), new CodexRunner(), new OpenCodeRunner()]) assert.throws(() => r.start({ prompt: 'x', model: bad, spawnImpl: never }), /invalid model name/, `${r.id} ${bad}`);
  }
  for (const good of ['opus', 'opus[1m]', 'gpt-6.1-sol', 'gpt-5.6-luna', 'claude-opus-5-5', 'local/deep', 'claude-opus-4-1', 'o3']) assert.equal(isValidModelName(good), true, good);
});

test('OpenCode on a non-local model is cloud for that run: student data is refused, a local model is allowed', () => {
  assert.throws(() => new OpenCodeRunner().start({ prompt: 'x', dataClass: 'student', model: 'somecloud/model', spawnImpl: () => fakeChild() }), PolicyError);
  assert.doesNotThrow(() => argvOf(new OpenCodeRunner(), { dataClass: 'student', model: 'local/voice' }));
});

// ---- 2. the roles store: seeded defaults, local overrides, validation ----
// The local model is a helper the other roles call, not a card owner (the user, 2026-11-09). A saved table from before that day may still give it jobs.
const HELPER = 'local helper';
const legacy = () => { const c = clone(defaultConfig()); Object.assign(c.roles.find((r) => r.name === HELPER), { name: 'coder', jobs: ['boilerplate', 'test scaffolding', 'first drafts', 'reformatting', 'renames', 'summaries', 'first-pass review', 'bounded implementation from a spec'] }); return c; };

test('the tracked defaults are valid and seed orchestrator, a local helper with no jobs, designer and an unassigned reviewer', () => {
  const d = readDefaults(); assert.equal(d.problem, null);
  const byName = Object.fromEntries(d.config.roles.map((r) => [r.name, r]));
  assert.deepEqual(Object.keys(byName), ['orchestrator', HELPER, 'designer', 'reviewer']);
  assert.deepEqual([byName.orchestrator.engine, byName.orchestrator.model], ['claude', '']);
  assert.deepEqual([byName[HELPER].engine, byName[HELPER].model, byName[HELPER].jobs], ['opencode', '', []]);
  assert.match(byName[HELPER].description, /Helper on the local model, not an owner/);
  assert.deepEqual([byName.designer.engine, byName.designer.model], ['codex', '']);
  assert.equal(byName.reviewer.engine, '');
  for (const r of d.config.roles) { assert.ok(r.description, r.name); if (r.name !== HELPER) assert.ok(r.jobs.length, r.name); }
  assert.deepEqual(d.config.defaults, { chat: { engine: 'auto', model: '' }, card: { engine: 'auto', model: '' } });
  // Codex suggestions supplied by the user from a Google result on 2026-11-09 (screenshot), not verified against the installed Codex CLI.
  assert.deepEqual(d.config.knownModels, { claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'], codex: [], opencode: [], qwen: [], agy: [] });
});

test('a job maps to the right role, engine and model', () => {
  const cfg = defaultConfig(), at = (text, o = {}) => resolveRole({ surface: 'card', text, config: cfg, ...o });
  // grunt work goes to the orchestrator, who may delegate it to the local model; the local model is never the owner
  const grunt = at('Add unit test scaffolding for the importer');
  assert.deepEqual([grunt.role, grunt.engine, grunt.model, grunt.klass, grunt.source], ['orchestrator', 'claude', '', 'cloud', 'role']);
  assert.equal(grunt.reason, 'job: test scaffolding; the local model helps and owns no cards, so orchestrator owns this card and may delegate');
  assert.equal(at('Rename the helper functions in the parser').role, 'orchestrator');
  const designer = at('Redesign the layout and CSS of the settings page');
  assert.deepEqual([designer.role, designer.engine, designer.model, designer.klass], ['designer', 'codex', '', 'cloud']);
  assert.equal(at('Make a mockup of the new header').role, 'designer');
  const orch = at('Plan the work for next week and split it into cards');
  assert.deepEqual([orch.role, orch.engine, orch.klass], ['orchestrator', 'claude', 'cloud']);
  const none = at('What is on my calendar tomorrow');
  assert.deepEqual([none.role, none.engine, none.source], ['default card', 'auto', 'default']);
  assert.equal(at('Give a second opinion on this diff', {}).source, 'default', 'reviewer is unassigned, so its jobs match nothing');
  // hard-looking work is not grunt: the card default decides
  const hard = at('Add tests for the auth middleware');
  assert.equal(hard.source, 'default'); assert.match(hard.reason, /no role takes this work \(it looks hard: auth\)/);
});

test('a job word never picks the local model, even from a saved table that still gives it jobs; the saved table itself is untouched', () => {
  const old = legacy(), snapshot = JSON.stringify(old);
  for (const surface of ['card', 'chat']) {
    for (const text of ['Rename the helper functions in the parser', 'Add unit test scaffolding for the importer', 'Summarize the meeting notes', 'Implement the clamp helper from the spec', 'Write the first draft of the release notes']) {
      const r = resolveRole({ surface, text, config: old });
      assert.notEqual(r.engine, 'opencode', `${surface}: ${text}`); assert.notEqual(r.klass, 'local', `${surface}: ${text}`);
    }
  }
  const card = resolveRole({ surface: 'card', text: 'Rename the helper functions in the parser', config: old });
  assert.deepEqual([card.role, card.engine, card.helper], ['orchestrator', 'claude', 'coder']); assert.match(card.reason, /\(the coder role runs on it\), so orchestrator owns this card/);
  const chatPick = resolveRole({ surface: 'chat', text: 'Rename the helper functions in the parser', config: old });
  assert.deepEqual([chatPick.engine, chatPick.source, chatPick.helper], ['auto', 'default', 'coder']); assert.match(chatPick.reason, /coder \(renames\) runs on the local model/);
  // with no orchestrator to own it the card default applies
  const noOrch = clone(old); noOrch.roles = noOrch.roles.filter((r) => r.name !== 'orchestrator');
  assert.deepEqual([resolveRole({ surface: 'card', text: 'Rename the helper functions', config: noOrch }).source, resolveRole({ surface: 'card', text: 'Rename the helper functions', config: noOrch }).engine], ['default', 'auto']);
  // a card default on the local model would make it a card owner: ignored, and the reason says so; the chat default is the user's own choice and is kept
  const dflt = clone(defaultConfig()); dflt.defaults = { chat: { engine: 'opencode', model: '' }, card: { engine: 'opencode', model: 'local/deep' } };
  const dc = resolveRole({ surface: 'card', text: 'Make the home page nicer', config: dflt });
  assert.deepEqual([dc.engine, dc.source], ['auto', 'default']); assert.match(dc.reason, /card default on the local model is ignored/);
  assert.equal(resolveRole({ surface: 'chat', text: 'Make the home page nicer', config: dflt }).engine, 'opencode');
  assert.equal(JSON.stringify(old), snapshot, 'resolving never edits the table');
});

test('The user-edited jobs work with no code change: a custom job, a changed engine and model, and an unassigned role', () => {
  const cfg = clone(defaultConfig());
  cfg.roles.push({ name: 'writer', engine: 'claude', model: 'opus', jobs: ['changelog'], description: 'Release notes' });
  cfg.roles.find((r) => r.name === 'designer').engine = 'claude'; cfg.roles.find((r) => r.name === 'designer').model = 'sonnet';
  cfg.roles.find((r) => r.name === HELPER).engine = '';
  const v = validateConfig(cfg); assert.equal(v.ok, true, v.errors.join(' '));
  const w = resolveRole({ text: 'Write the changelog for 1.4', config: v.config });
  assert.deepEqual([w.role, w.engine, w.model], ['writer', 'claude', 'opus']);
  const d = resolveRole({ text: 'Polish the layout and CSS', config: v.config });
  assert.deepEqual([d.role, d.engine, d.model], ['designer', 'claude', 'sonnet']);
  assert.equal(resolveRole({ text: 'Write unit tests for gpu.mjs', config: v.config }).source, 'default', 'an unassigned helper takes nothing');
});

test('an invalid model, engine, name or duplicate is refused with a plain message', () => {
  const bad = (mut) => { const c = clone(defaultConfig()); mut(c); return validateConfig(c); };
  const m = bad((c) => { c.roles[1].model = '--bad flag'; });
  assert.equal(m.ok, false); assert.match(m.errors.join(' '), /not a valid model name/);
  assert.equal(bad((c) => { c.roles[0].engine = 'gemini'; }).ok, false);
  assert.match(bad((c) => { c.roles[0].model = 'local/deep'; }).errors.join(' '), /cannot run a local model/);
  assert.match(bad((c) => { c.roles[1].model = 'deep'; }).errors.join(' '), /provider\/model/);
  assert.match(bad((c) => { c.roles[1].name = 'designer'; }).errors.join(' '), /Two roles are called/);
  assert.equal(bad((c) => { c.roles[1].name = '  '; }).ok, false);
  assert.equal(bad((c) => { c.defaults.chat = { engine: 'claude', model: 'no good' }; }).ok, false);
  assert.equal(validateConfig({ roles: 'nope' }).ok, false);
  assert.equal(validateConfig(null).ok, false);
});

test('settings persist across a reload; a broken saved file falls back to the defaults and says so; reset deletes it', () => {
  const dir = tmp(), file = join(dir, 'engine-roles.json');
  const a = createRolesStore({ file });
  assert.equal(a.read().source, 'defaults'); assert.equal(existsSync(file), false);
  const cfg = clone(a.config());
  Object.assign(cfg.roles.find((r) => r.name === 'designer'), { engine: 'claude', model: 'sonnet', jobs: ['ui and ux', 'icons'] });
  cfg.roles.push({ name: 'reviewer 2', engine: 'codex', model: 'gpt-5.6-luna', jobs: ['second opinion on diffs'], description: 'x' });
  cfg.defaults.chat = { engine: 'claude', model: 'opus' };
  a.save(cfg);
  assert.equal(a.read().source, 'local');
  const b = createRolesStore({ file }); // a reload: a brand new store on the same file
  const got = b.read(); assert.equal(got.source, 'local');
  assert.deepEqual(got.config.roles.find((r) => r.name === 'designer'), { name: 'designer', engine: 'claude', model: 'sonnet', jobs: ['ui and ux', 'icons'], description: 'UI and UX, mockups, layout and CSS, visual polish.' });
  assert.equal(got.config.roles.length, 5); assert.deepEqual(got.config.defaults.chat, { engine: 'claude', model: 'opus' });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).roles.length, 5, 'plain JSON on disk, nothing secret');
  // an external edit is picked up without a restart
  writeFileSync(file, '{ not json');
  const broken = b.read(); assert.equal(broken.source, 'defaults'); assert.match(broken.problem, /could not be read/); assert.equal(broken.config.roles.length, 4);
  // a refused save leaves the old file alone
  a.save(cfg);
  assert.throws(() => a.save({ ...cfg, roles: [{ ...cfg.roles[0], model: 'bad model' }] }), (e) => e.status === 400 && /not a valid model name/.test(e.message));
  assert.equal(createRolesStore({ file }).read().config.roles.length, 5);
  const r = a.reset(); assert.equal(r.source, 'defaults'); assert.equal(existsSync(file), false); assert.equal(r.config.roles.length, 4);
});

// ---- 3. routing: chat and cards read the table; explicit picks win; every decision is a "role → engine/model (reason)" line ----
const idle = { paused: false, lanes: [{ id: '27b', running: [], waiting: 0 }] };
const chat = (o = {}) => ({ text: 'write unit tests for gpu.mjs', usage: {}, queue: idle, available: {}, ...o });

test('chat: the job picks the role, and the reason line is "role → engine/model (why)"', () => {
  const g = route(chat()); // grunt: the local model is a helper, so a cloud engine answers (and may call ask27b itself)
  assert.notEqual(g.runner, LOCAL); assert.match(g.reason, /^default chat → (claude|codex)\/default \(no role takes this work/);
  const old = route(chat({ roles: legacy() })); // a saved table that still gives the local model jobs does not route to it either
  assert.notEqual(old.runner, LOCAL); assert.match(old.reason, /coder \(test scaffolding\) runs on the local model, which helps and owns no work/);
  const d = route(chat({ text: 'redesign the layout and css of the header' }));
  assert.deepEqual([d.runner, d.role, d.model], [CODEX, 'designer', '']); assert.equal(d.reason, 'designer → codex/default (job: layout and css)');
  const o = route(chat({ text: 'plan the migration steps and split the work' }));
  assert.deepEqual([o.runner, o.role], [CLAUDE, 'orchestrator']);
  const other = route(chat({ text: 'what is on my calendar tomorrow' }));
  assert.equal(other.role, 'default chat'); assert.match(other.reason, /^default chat → (claude|codex)\/default \(no role takes this work; /);
});

test('chat: a changed table is used by the very next decision (a different engine and model for the same job)', () => {
  const cfg = clone(defaultConfig());
  Object.assign(cfg.roles.find((r) => r.name === 'designer'), { engine: 'claude', model: 'opus' });
  const d = route(chat({ text: 'redesign the layout and css of the header', roles: cfg }));
  assert.deepEqual([d.runner, d.role, d.model], [CLAUDE, 'designer', 'opus']); assert.equal(d.reason, 'designer → claude/opus (job: layout and css)');
});

test('explicit picks win in chat, and with the cloud flag', () => {
  const picked = route(chat({ want: CODEX }));
  assert.deepEqual([picked.runner, picked.auto, picked.role], [CODEX, false, 'explicit pick']); assert.match(picked.reason, /^explicit pick → codex\/default \(you picked Codex\)$/);
  assert.equal(route(chat({ want: CLAUDE, text: 'redesign the layout and css', roles: defaultConfig() })).runner, CLAUDE, 'beats the designer role');
  assert.equal(route(chat({ want: LOCAL })).runner, LOCAL, 'naming the local model in the chat picker still works');
});

test('a role whose engine is unavailable is reported, never swapped for another engine', () => {
  const r = route(chat({ text: 'redesign the layout and css of the header', available: { [CODEX]: false }, reasons: { [CODEX]: 'codex is not logged in' } }));
  assert.equal(r.runner, undefined); assert.equal(r.refused, true); assert.match(r.error, /designer role/); assert.match(r.error, /not available \(codex is not logged in\)/); assert.match(r.error, /no other engine was used/);
  const dflt = clone(defaultConfig()); dflt.defaults.chat = { engine: 'opencode', model: '' }; // The user made the local model the chat default and its broker is down
  const c = route(chat({ brokerUp: false, text: 'what is on my calendar tomorrow', roles: dflt }));
  assert.equal(c.runner, undefined); assert.match(c.error, /default engine for chat/); assert.match(c.error, /unreachable/); assert.match(c.error, /no cloud agent was used/);
});




// ---- 4. privacy: roles never relax it ----
test('work you marked private is not routed to cloud, whatever the role table says; nothing is guessed from the words', () => {
  const cfg = clone(defaultConfig()); // point every job and both defaults at cloud engines
  for (const r of cfg.roles) Object.assign(r, { engine: 'claude', model: '' });
  cfg.defaults = { chat: { engine: 'claude', model: '' }, card: { engine: 'codex', model: '' } };
  for (const text of ['#student summarize the submissions for the rubric', 'fix the css #student', '[student] plan the work']) {
    const r = resolveRole({ text, config: cfg }); assert.deepEqual([r.role, r.engine, r.model, r.klass, r.source], ['private', 'opencode', 'local/deep', 'local', 'student'], text);
  }
  // words that used to look like student data are just words now: the role table decides
  for (const text of ['summarize the submissions for the rubric', 'Draft feedback using the gradebook', 'ferpa review of the roster export']) {
    const r = resolveRole({ text, config: cfg }); assert.notEqual(r.source, 'student', text); assert.equal(r.klass, 'cloud', text);
  }
  assert.equal(resolveRole({ text: 'tidy the css', config: cfg, student: true }).klass, 'local', 'the caller says this is private (a private file, project or chat)');
  // chat: a private conversation, file or project stays on the local model, with the roles pointing at cloud
  const held = route(chat({ text: 'plan the work', heldStudent: true, roles: cfg }));
  assert.equal(held.runner, LOCAL); assert.match(held.reason, /^private → opencode\/local\/deep \(you marked this private/);
  const said = route(chat({ text: '[student] summarize submissions', roles: cfg }));
  assert.equal(said.runner, LOCAL);
  const guessed = route(chat({ text: 'summarize the student submissions', roles: cfg }));
  assert.notEqual(guessed.runner, LOCAL, 'no mark, so it is not held back');
  // and when the private engine is down: a visible refusal, never a cloud run
  for (const o of [{ available: { [LOCAL]: false } }, { brokerUp: false }]) {
    const r = route(chat({ text: '[student] summarize submissions', roles: cfg, ...o }));
    assert.equal(r.runner, undefined); assert.equal(r.refused, true); assert.match(r.error, /private engine/); assert.match(r.error, /no cloud engine was used/);
  }
});

test('a role with a "grading" or "student" job is not guessed to be private: it saves, and the user decides where it runs', () => {
  const cfg = clone(defaultConfig());
  cfg.roles.push({ name: 'grader', engine: 'claude', model: '', jobs: ['grading student work'], description: 'x' });
  const v = validateConfig(cfg); assert.equal(v.ok, true, v.errors?.join(' '));
  assert.doesNotThrow(() => createRolesStore({ file: join(tmp(), 'r.json') }).save(cfg));
  cfg.roles.at(-1).engine = 'opencode'; cfg.roles.at(-1).model = 'local/deep';
  assert.equal(validateConfig(cfg).ok, true, 'the same role on the private local model is fine too');
  cfg.roles.at(-1).model = 'somecloud/model';
  assert.equal(validateConfig(cfg).ok, true, 'and a model name is still checked on its own terms');
  cfg.roles.at(-1).model = '--oops now';
  assert.equal(validateConfig(cfg).ok, false, 'an invalid model name is still refused');
});




// ---- 5. the chat end to end: Settings changes a role, the next turn uses it, the started event says who answered ----
async function boot({ codexOk = true, rolesFile = join(tmp(), 'engine-roles.json'), brokerUp = true } = {}) {
  const log = [], store = createRolesStore({ file: rolesFile }), dir = tmp('roles-chat-');
  const fake = (rid, klass) => () => ({ id: rid, klass, supportsSteer: true, start(opts) {
    log.push({ rid, ...opts }); const q = new EventQueue(), emit = makeEmitter({ runnerId: rid, klass, session: opts.session, workspace: 'chat' });
    q.push(emit('run.started', { runner: rid, thread: `${rid}-t${log.length}` })); q.push(emit('message', { role: 'assistant', text: `ok ${rid}` })); q.push(emit('run.finished', { reason: 'done' })); q.end();
    return { events: q, steer() {}, cancel() {} };
  } });
  const info = [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', ok: codexOk, ...(codexOk ? {} : { reason: 'codex is not logged in' }) }, { id: 'opencode', label: 'OpenCode', klass: 'local', ok: true }];
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'a', kind: 'agent', class: 'cloud' } }, webDir: new URL('../web/', import.meta.url).pathname, engineRoles: { store, brokerUp: async () => brokerUp },
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': fake('claude-code', 'cloud'), codex: fake('codex', 'cloud'), opencode: fake('opencode', 'local') }, runnerInfo: info, defaultRunner: 'auto', roles: () => store.config(), routing: () => ({ brokerUp, usage: {}, queue: null }), persona: 'P', dir, cwd: dir }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const say = async (text, extra = {}) => { const r = await call('ui-1', 'POST', '/chat/send', { text, ...extra }); await settle(); return r; };
  const started = async () => (await call('ui-1', 'GET', '/sessions/main/tail')).body.events.filter((e) => e.type === 'run.started').map((e) => e.data);
  return { srv, base, call, log, say, started, store, rolesFile, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('chat: the run.started event shows the role, engine and model that answered, and the header record follows', async () => {
  const t = await boot();
  assert.equal((await t.say('[student] summarize the submissions for me')).status, 202); // the one thing that still goes to the local model by itself
  assert.equal(t.log[0].rid, 'opencode'); assert.equal(t.log[0].model, 'local/deep', 'the runner is told the model');
  assert.equal((await t.say('redesign the layout and css of the header')).status, 202);
  assert.equal(t.log[1].rid, 'codex'); assert.equal(t.log[1].model, undefined, 'a blank model passes none');
  const [a, b] = await t.started();
  assert.deepEqual([a.role, a.engine, a.model, a.class], ['private', 'opencode', 'local/deep', 'local']);
  assert.deepEqual([b.role, b.engine, b.model, b.class], ['designer', 'codex', undefined, 'cloud']);
  const st = (await t.call('ui-1', 'GET', '/chat/state')).body;
  assert.deepEqual([st.lastRun.role, st.lastRun.engine, st.lastRun.runner], ['designer', 'codex', 'codex']);
  // an explicit pick wins and says so
  assert.equal((await t.say('write unit tests for gpu.mjs', { runner: 'codex' })).status, 202);
  assert.equal(t.log[2].rid, 'codex'); assert.equal((await t.started())[2].role, 'explicit pick');
  t.close();
});

test('Settings changes a role over HTTP; the next chat turn uses it with no restart; it survives a reload', async () => {
  const t = await boot();
  const got = (await t.call('ui-1', 'GET', '/settings/roles')).body;
  assert.equal(got.source, 'defaults'); assert.deepEqual(got.effective.roles.map((r) => r.name), ['orchestrator', HELPER, 'designer', 'reviewer']);
  const eff = Object.fromEntries(got.effective.roles.map((r) => [r.name, r]));
  assert.deepEqual([eff[HELPER].engineLabel, eff[HELPER].modelLabel, eff[HELPER].klass, eff[HELPER].available, eff[HELPER].jobs], ['OpenCode', 'local/deep', 'local', true, []]);
  assert.deepEqual([eff.designer.engineLabel, eff.designer.modelLabel, eff.designer.klass], ['Codex', 'default', 'cloud']);
  assert.deepEqual([eff.reviewer.engineLabel, eff.reviewer.available], ['Unassigned', false]);
  assert.equal(got.effective.defaults.chat.engineLabel, 'Automatic (by plan headroom)');
  assert.ok(got.knownModels.claude.length);

  const cfg = clone(got.config); Object.assign(cfg.roles.find((r) => r.name === 'designer'), { engine: 'claude', model: 'opus' }); cfg.roles.find((r) => r.name === 'designer').jobs.push('icons');
  const saved = await t.call('ui-1', 'PUT', '/settings/roles', cfg);
  assert.equal(saved.status, 200); assert.equal(saved.body.source, 'local'); assert.equal(saved.body.effective.roles.find((r) => r.name === 'designer').modelLabel, 'opus');
  await t.say('redesign the layout and css of the header');
  assert.equal(t.log.at(-1).rid, 'claude-code'); assert.equal(t.log.at(-1).model, 'opus');
  const last = (await t.started()).at(-1); assert.deepEqual([last.role, last.engine, last.model], ['designer', 'claude', 'opus']);
  await t.say('make the icons nicer');
  assert.equal(t.log.at(-1).rid, 'claude-code', 'the job added in Settings is matched');
  t.close();

  const t2 = await boot({ rolesFile: t.rolesFile }); // the shell restarts: a new server and a new store on the same file
  const again = (await t2.call('ui-1', 'GET', '/settings/roles')).body;
  assert.equal(again.source, 'local'); assert.deepEqual([again.config.roles.find((r) => r.name === 'designer').engine, again.config.roles.find((r) => r.name === 'designer').model], ['claude', 'opus']);
  await t2.say('redesign the layout and css of the header'); assert.equal(t2.log[0].rid, 'claude-code');
  const reset = await t2.call('ui-1', 'POST', '/settings/roles/reset');
  assert.equal(reset.status, 200); assert.equal(reset.body.source, 'defaults');
  await t2.say('redesign the layout and css of the header'); assert.equal(t2.log.at(-1).rid, 'codex', 'reset to defaults applies to the next turn');
  t2.close();
});

test('Settings refuses an invalid model, keeps the old table, saves a "grading" role without guessing, and is for the signed-in user only', async () => {
  const t = await boot();
  const cfg = clone((await t.call('ui-1', 'GET', '/settings/roles')).body.config);
  const badModel = clone(cfg); badModel.roles[0].model = '--oops now';
  const r1 = await t.call('ui-1', 'PUT', '/settings/roles', badModel);
  assert.equal(r1.status, 400); assert.match(r1.body.error, /not a valid model name/); assert.ok(r1.body.errors.length >= 1);
  assert.equal((await t.call('ui-1', 'GET', '/settings/roles')).body.source, 'defaults', 'nothing was saved');
  const stud = clone(cfg); stud.roles.push({ name: 'grader', engine: 'codex', model: '', jobs: ['grading student work'], description: '' });
  const r2 = await t.call('ui-1', 'PUT', '/settings/roles', stud);
  assert.equal(r2.status, 200, 'a job name is not guessed to be private data');
  assert.ok((await t.call('ui-1', 'GET', '/settings/roles')).body.config.roles.some((r) => r.name === 'grader'));
  await t.call('ui-1', 'POST', '/settings/roles/reset');
  assert.equal((await t.call('ag', 'GET', '/settings/roles')).status, 403);
  assert.equal((await t.call('ag', 'PUT', '/settings/roles', cfg)).status, 403);
  const page = await fetch(`${t.base}/settings.js`, { headers: { authorization: 'Bearer ui-1' } });
  assert.equal(page.status, 200); assert.match(await page.text(), /neonSettings/);
  t.close();
});

test('chat: student-data work stays on the local model even when a saved role points everything at the cloud; an unavailable engine is a visible refusal', async () => {
  const t = await boot();
  const cfg = clone((await t.call('ui-1', 'GET', '/settings/roles')).body.config);
  cfg.roles.push({ name: 'summaries', engine: 'claude', model: 'opus', jobs: ['summaries'], description: '' }); cfg.defaults.chat = { engine: 'claude', model: 'opus' };
  assert.equal((await t.call('ui-1', 'PUT', '/settings/roles', cfg)).status, 200);
  await t.say('[student] summarize the submissions for me');
  assert.equal(t.log.at(-1).rid, 'opencode'); assert.equal(t.log.at(-1).model, 'local/deep');
  const s = (await t.started()).at(-1); assert.deepEqual([s.role, s.engine, s.class], ['private', 'opencode', 'local']);
  assert.ok(!t.log.some((l) => l.rid !== 'opencode'), 'no cloud engine ever ran');
  t.close();

  const down = await boot({ codexOk: false });
  const r = await down.say('redesign the layout and css of the header');
  assert.equal(r.status, 409); assert.match(r.body.error, /designer role/); assert.match(r.body.error, /not available \(codex is not logged in\)/); assert.equal(r.body.code, 'engine-unavailable');
  assert.equal(down.log.length, 0, 'nothing started on any engine');
  const view = (await down.call('ui-1', 'GET', '/settings/roles')).body.effective.roles.find((x) => x.name === 'designer');
  assert.deepEqual([view.available, view.reason], [false, 'codex is not logged in']);
  down.close();

  const nobroker = await boot({ brokerUp: false });
  const q = await nobroker.say('[student] summarize the submissions for me');
  assert.equal(q.status, 409); assert.match(q.body.error, /unreachable/); assert.equal(nobroker.log.length, 0);
  assert.equal((await nobroker.call('ui-1', 'GET', '/settings/roles')).body.effective.roles.find((x) => x.name === HELPER).available, false);
  nobroker.close();
});

test('effectiveView: engine, model, class and availability per role, and the defaults', () => {
  const v = effectiveView(defaultConfig(), { engines: [{ id: 'codex', ok: false, reason: 'not installed' }], brokerUp: false });
  const by = Object.fromEntries(v.roles.map((r) => [r.name, r]));
  assert.deepEqual([by[HELPER].available, by[HELPER].reason], [false, 'the local model is not answering']);
  assert.deepEqual([by.designer.available, by.designer.reason], [false, 'not installed']);
  assert.equal(by.orchestrator.available, true); assert.equal(by.orchestrator.modelLabel, 'default');
  assert.equal(v.defaults.card.engineLabel, "The card's own agent");
});
