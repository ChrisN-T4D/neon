// Path/Nextcloud-folder privacy walls are removed (privacy is opt-in via Private mode, local projects, private uploads, and Settings > Connections).
// Tests verify the new open-path behavior, internal flag stripping, override helpers (exceptionLine, mayRemember, overrideSaid), and override card settlement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createRulesStore } from '../core/policy/rules-store.mjs';
import { setExtraRules, isStudentPath } from '../core/policy/policy.mjs';
import { dropPrivate, exceptionLine, mayRemember, overrideSaid } from '../core/policy/overrides.mjs';
import { isNcListable, isNcStudent, ncHolds, ncStudentFolders } from '../core/gateway/nextcloud-policy.mjs';
import { resolveRole } from '../core/engines/engine-roles.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { EventQueue, makeEmitter } from '../core/engines/runners/types.mjs';

const cloud = { user: 'codex', class: 'cloud' };

function boot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'override-'));
  t.after(() => { setExtraRules(null); rmSync(dir, { recursive: true, force: true }); });
  const rules = createRulesStore({ file: join(dir, 'gateway-rules.json'), home: '/home/owner' });
  rules.read();
  const reads = [];
  const devices = {
    known: () => ['host'], homeOf: () => '/home/owner',
    pathInfo: (_d, p) => ({ abs: p.startsWith('/') ? p : null, safeWrite: false }),
    readFile: async (_d, p) => { reads.push(p); return 'text'; },
    searchFiles: async () => 'notes/a.md:1: hello\nstudents/roster.csv:2: hello\nnotes/b.md:3: hello',
    findFiles: async () => 'notes/a.md\nstudents/roster.csv',
  };
  const ncCalls = [];
  const nextcloud = { ls: async (p) => { ncCalls.push(['ls', p]); return 'listing'; }, cat: async (p) => { ncCalls.push(['cat', p]); return 'words'; }, normalizePath: (p) => p };
  const ncFiles = { safeFile: join(dir, 'safe.json') };
  let gateway;
  const asks = new Asks({ dir, executor: createExecutor({ actions: {}, ha: { todos: [] }, extra: { gateway_call: {
    followUp: true, check: (a) => a, say: (o) => gateway.describe(o.tool, o.args).say, alt: (o) => gateway.describe(o.tool, o.args).alt,
    run: (o, _w, opts) => gateway.executeApproved(o.tool, o.args, o.caller, opts),
  } } }) });
  gateway = createGateway({ devices, ha: null, upstreams: {}, asks, home: '/home/owner', nextcloud, rules, ncFiles });
  const raiseOverride = (tool, args, who) => asks.buildApproval({ type: 'gateway_call', args: { tool, args: { ...args, studentOverride: true }, caller: who, say: null } }, who);
  return { dir, gateway, asks, rules, reads, ncCalls, ncFiles, raiseOverride };
}

test('an engine cannot smuggle internal override marks onto a tool call', async (t) => {
  const s = boot(t);
  s.rules.save({ delta: { toolAsk: { add: ['read_file', 'nc_cat'] } } });
  const r = await s.gateway.call('read_file', { device: 'host', path: '/home/owner/students/roster.csv', studentOverride: true, permAsk: true }, cloud);
  assert.ok(r.ev, 'still a card'); assert.deepEqual(s.reads, []);
  assert.equal(s.asks.items[r.ev.data.askId].args.args.studentOverride, undefined);
  assert.equal(s.asks.items[r.ev.data.askId].args.args.permAsk, undefined);
  assert.equal(s.asks.privateCard('main'), null);
  s.asks.release('codex');
  const nc = await s.gateway.call('nc_cat', { path: '/Private/a.csv', studentOverride: true }, { user: 'claude', class: 'cloud' });
  assert.ok(nc.ev, 'Nextcloud too'); assert.deepEqual(s.ncCalls, []);
  assert.equal(s.asks.items[nc.ev.data.askId].args.args.studentOverride, undefined);
  assert.equal(s.asks.privateCard('main'), null);
});

test('path privacy walls are removed: search_files, find_files, and dropPrivate return full results for cloud and local', async (t) => {
  const s = boot(t);
  const r = await s.gateway.call('search_files', { device: 'host', path: '/home/owner', pattern: 'hello' }, cloud);
  assert.match(r.text, /roster/); assert.match(r.text, /notes\/b\.md/); assert.doesNotMatch(r.text, /left out/);
  const f = await s.gateway.call('find_files', { device: 'host', path: '/home/owner' }, cloud);
  assert.match(f.text, /roster/);
  const l = await s.gateway.call('find_files', { device: 'host', path: '/home/owner' }, { user: 'opencode', class: 'local' });
  assert.match(l.text, /roster/);
  assert.equal(dropPrivate('(no matches)', '/home/owner', 'cloud', 'search'), '(no matches)');
  assert.equal(dropPrivate('students/roster.csv:2: hello', '/home/owner', 'cloud', 'search'), 'students/roster.csv:2: hello');
});

test('a search that waited on a toolAsk card returns full results once approved', async (t) => {
  const s = boot(t);
  s.rules.save({ delta: { toolAsk: { add: ['search_files'] } } });
  const r = await s.gateway.call('search_files', { device: 'host', path: '/home/owner', pattern: 'hello' }, cloud);
  const done = await s.asks.answer(r.ev.data.askId, { choice: 'Approve' }, 'owner');
  assert.match(done.followUp, /roster/); assert.match(done.followUp, /notes\/b\.md/); assert.doesNotMatch(done.followUp, /left out/);
});

test('studentPaths rule list is removed and file paths open directly without a privacy card', async (t) => {
  const s = boot(t), path = '/home/owner/workspace/nextcloud/syllabus.md';
  assert.throws(() => s.rules.save({ delta: { studentPaths: { add: ['~/students'], remove: [] } } }), /Unknown list "studentPaths"/);
  assert.equal(isStudentPath(path), false);
  assert.equal(isStudentPath('/home/owner/students/one.txt'), false);
  const r = await s.gateway.call('read_file', { device: 'host', path }, cloud);
  assert.equal(r.ev, undefined); assert.deepEqual(s.reads, [path]);
});

test('plain Approve on a toolAsk card allows once and remembers nothing', async (t) => {
  const s = boot(t), path = '/home/owner/students/one.txt';
  s.rules.save({ delta: { toolAsk: { add: ['read_file'] } } });
  const r = await s.gateway.call('read_file', { device: 'host', path }, cloud);
  assert.deepEqual(r.ev.data.options, ['Approve', 'Deny']);
  await s.asks.answer(r.ev.data.askId, { choice: 'Approve' }, 'owner');
  assert.deepEqual(s.reads, [path]);
  s.asks.release('codex');
  const again = await s.gateway.call('read_file', { device: 'host', path }, cloud);
  assert.ok(again.ev, 'still asks next time');
});

test('Neon\'s own data folder and whole home folders are rejected by exceptionLine and mayRemember', () => {
  assert.equal(exceptionLine('/home/owner'), null);
  assert.equal(exceptionLine('students/x'), null);
  assert.equal(mayRemember('/home/owner/.local/share/neon/chats'), false);
  assert.equal(mayRemember('/home/owner/grading/marks.csv'), true);
});

test('Nextcloud folder privacy walls are removed: folders are listable and open by default', async (t) => {
  const s = boot(t);
  assert.deepEqual(ncStudentFolders(), []);
  assert.equal(isNcListable('/Private'), true);
  assert.equal(isNcStudent('/Private/a.pdf'), false);
  assert.deepEqual(ncHolds('/Private'), []);
  const r = await s.gateway.call('nc_ls', { path: '/Private' }, cloud);
  assert.equal(r.ev, undefined);
  assert.equal(r.text, 'listing');
  assert.deepEqual(s.ncCalls, [['ls', '/Private']]);
});

test('the override can be typed, but only as an override', () => {
  for (const t of ['override', '/override always', "override, it doesn't have student data", 'not student data', 'this is not student data']) assert.ok(overrideSaid(t), t);
  assert.equal(overrideSaid('override always').always, true);
  for (const t of ["don't override", 'override the config file', 'this is student data', 'student data', 'it has student data']) assert.equal(overrideSaid(t), null, t);
});

test('the newest waiting override card of a conversation is found, and no other kind', async (t) => {
  const s = boot(t);
  assert.equal(s.asks.privateCard('main'), null);
  const ev = await s.raiseOverride('read_file', { device: 'host', path: '/home/owner/students/two.txt' }, cloud);
  assert.equal(s.asks.privateCard('main').id, ev.data.askId);
  assert.equal(s.asks.privateCard('proj-neon'), null);
});

test('nothing is guessed: a question about FERPA is not private, the user\'s own #student mark is', () => {
  assert.notEqual(resolveRole({ text: 'does FERPA apply to this IRB?' }).source, 'student');
  assert.notEqual(resolveRole({ text: 'read the grades in the gradebook' }).source, 'student');
  assert.equal(resolveRole({ text: '#student does FERPA apply?' }).source, 'student');
});

test('"override" typed in the chat or said to the phone settles the waiting read card; a command card is not approved by voice', async (t) => {
  const s = boot(t);
  const prompts = [], CLAUDE = { user: 'claude', class: 'cloud' };
  const runner = () => ({ id: 'claude-code', klass: 'cloud', supportsSteer: true, start(o) { prompts.push(o.prompt); const q = new EventQueue(), e = makeEmitter({ runnerId: 'claude-code', klass: 'cloud', session: o.session, workspace: 'chat' }); q.push(e('run.started', { runner: 'claude-code', thread: 't' })); q.push(e('message', { role: 'assistant', text: 'got it' })); q.push(e('run.finished', { reason: 'done' })); q.end(); return { events: q, steer() {}, cancel() {} }; } });
  const dir = mkdtempSync(join(tmpdir(), 'override-srv-'));
  const srv = createSessionServer({ dir, asks: s.asks, gateway: s.gateway, tokens: { ui: { user: 'owner', kind: 'ui' }, ph: { user: 'owner', kind: 'phone' } },
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': runner }, runnerInfo: [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }], persona: 'P', dir, cwd: dir }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); rmSync(dir, { recursive: true, force: true }); });
  const post = (tok, path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }));

  await s.raiseOverride('read_file', { device: 'host', path: '/home/owner/students/a.txt' }, CLAUDE);
  const typed = await post('ui', '/chat/send', { text: "override, it doesn't have student data" });
  assert.equal(typed.status, 202, typed.text); assert.match(typed.text, /allowed this once/);
  assert.deepEqual(s.reads, ['/home/owner/students/a.txt']);
  await new Promise((r) => setTimeout(r, 60));

  s.asks.release('claude');
  await s.raiseOverride('read_file', { device: 'host', path: '/home/owner/students/b.txt' }, CLAUDE);
  const said = await post('ph', '/phone/ask', { text: 'Override.' });
  assert.equal(said.status, 200, said.text); assert.match(said.text, /allowed once: Read host:.*b\.txt/); assert.match(said.text, /got it/);
  assert.equal(s.reads.length, 2);

  s.asks.release('claude');
  await s.raiseOverride('delete_file', { device: 'host', path: '/home/owner/students/c.txt' }, CLAUDE);
  const no = await post('ph', '/phone/ask', { text: 'override' });
  assert.match(no.text, /approve it on the screen/);
  assert.equal(s.asks.open().length, 1);
});
