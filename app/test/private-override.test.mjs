// The way out of a private-data block (core/policy/overrides.mjs, gateway.mjs, chat/asks.mjs, chat/student-ask.mjs), and the two holes closed with it:
// engine arguments could carry the override mark themselves, and a recursive search walked into private folders for cloud engines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createRulesStore } from '../core/policy/rules-store.mjs';
import { setExtraRules, isStudentPath } from '../core/policy/policy.mjs';
import { dropPrivate, exceptionLine, isGradingRecords, overrideSaid } from '../core/policy/overrides.mjs';
import { isNcListable, isNcStudent, ncSafePaths, ncStudentFolders } from '../core/gateway/nextcloud-policy.mjs';
import { studentQuestion } from '../core/chat/student-ask.mjs';
import { resolveRole } from '../core/engines/engine-roles.mjs';

const cloud = { user: 'codex', class: 'cloud' };

function boot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'override-'));
  t.after(() => { setExtraRules(null); rmSync(dir, { recursive: true, force: true }); });
  const rules = createRulesStore({ file: join(dir, 'gateway-rules.json'), home: '/home/owner' });
  rules.read();
  const reads = [];
  const devices = {
    known: () => ['mainhost'], homeOf: () => '/home/owner',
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
  return { dir, gateway, asks, rules, reads, ncCalls, ncFiles };
}

test('an engine cannot put the override mark on its own call', async (t) => {
  const s = boot(t);
  const r = await s.gateway.call('read_file', { device: 'mainhost', path: '/home/owner/students/roster.csv', studentOverride: true }, cloud);
  assert.ok(r.ev, 'still a card'); assert.deepEqual(s.reads, []);
  s.asks.release('codex');
  const nc = await s.gateway.call('nc_cat', { path: '/Private/a.csv', studentOverride: true }, { user: 'claude', class: 'cloud' });
  assert.ok(nc.ev, 'Nextcloud too'); assert.deepEqual(s.ncCalls, []);
});

test('recursive results from private folders are left out for cloud engines only', async (t) => {
  const s = boot(t);
  const r = await s.gateway.call('search_files', { device: 'mainhost', path: '/home/owner', pattern: 'hello' }, cloud);
  assert.doesNotMatch(r.text, /roster/); assert.match(r.text, /notes\/b\.md/); assert.match(r.text, /1 line from private folders left out/);
  const f = await s.gateway.call('find_files', { device: 'mainhost', path: '/home/owner' }, cloud);
  assert.doesNotMatch(f.text, /roster/);
  const l = await s.gateway.call('find_files', { device: 'mainhost', path: '/home/owner' }, { user: 'opencode', class: 'local' });
  assert.match(l.text, /roster/);
  assert.equal(dropPrivate('(no matches)', '/home/owner', 'cloud', 'search'), '(no matches)');
});

test('"Always" on a card remembers the path, and the next call needs no card', async (t) => {
  const s = boot(t), path = '/home/owner/workspace/nextcloud/syllabus.md';
  s.rules.save({ delta: { studentPaths: { add: ['re:(^|[\\\\/])nextcloud([\\\\/]|$)'] } } });
  const r = await s.gateway.call('read_file', { device: 'mainhost', path }, cloud);
  assert.deepEqual(r.ev.data.options, ['Approve', 'Always: not student data', 'Deny']);
  const done = await s.asks.answer(r.ev.data.askId, { choice: 'Alt' }, 'owner');
  assert.equal(done.event.data.outcome, 'done', JSON.stringify(done.event.data));
  assert.match(done.event.data.text, /Always/);
  assert.equal(isStudentPath(path), false);
  assert.equal(isStudentPath('/home/owner/workspace/nextcloud/other.md'), true, 'only what was on the card');
  const again = await s.gateway.call('read_file', { device: 'mainhost', path }, cloud);
  assert.equal(again.ev, undefined); assert.equal(s.reads.length, 2);
});

test('plain Approve allows once and remembers nothing', async (t) => {
  const s = boot(t), path = '/home/owner/students/one.txt';
  const r = await s.gateway.call('read_file', { device: 'mainhost', path }, cloud);
  await s.asks.answer(r.ev.data.askId, { choice: 'Approve' }, 'owner');
  assert.equal(isStudentPath(path), true);
});

test('grading records and whole home folders get no one-tap "always"', async (t) => {
  const s = boot(t);
  const r = await s.gateway.call('read_file', { device: 'mainhost', path: '/home/owner/grader-engine/grading/marks.csv' }, cloud);
  assert.deepEqual(r.ev.data.options, ['Approve', 'Deny']);
  await assert.rejects(s.asks.answer(r.ev.data.askId, { choice: 'Alt' }, 'owner'), /Approve or Deny/);
  assert.equal(exceptionLine('/home/owner'), null);
  assert.equal(exceptionLine('students/x'), null);
  assert.equal(isGradingRecords('/Student datasets/x'), true);
});

test('Nextcloud: a file inside a private folder can be marked for good; the folder itself only for listing', async (t) => {
  const s = boot(t);
  // The wall reads the real list, so use a folder the default list holds.
  s.ncFiles.folders = ncStudentFolders();
  const top = s.ncFiles.folders[0];
  const r = await s.gateway.call('nc_ls', { path: top }, cloud);
  assert.deepEqual(r.ev.data.options, ['Approve', 'Always allow listing (names only)', 'Deny']);
  await s.asks.answer(r.ev.data.askId, { choice: 'Alt' }, 'owner');
  const safe = ncSafePaths(s.ncFiles.safeFile);
  assert.equal(isNcListable(top, [top], safe), true);
  assert.equal(isNcStudent(`${top}/a.pdf`, [top], safe), true, 'contents stay private');
  assert.equal(isNcStudent(top, [top], safe), true);
});

test('the override can be typed, but only as an override', () => {
  for (const t of ['override', '/override always', "override, it doesn't have student data", 'not student data', 'this is not student data']) assert.ok(overrideSaid(t), t);
  assert.equal(overrideSaid('override always').always, true);
  for (const t of ["don't override", 'override the config file', 'this is student data', 'student data', 'it has student data']) assert.equal(overrideSaid(t), null, t);
});

test('the newest waiting override card of a conversation is found, and no other kind', async (t) => {
  const s = boot(t);
  assert.equal(s.asks.privateCard('main'), null);
  const r = await s.gateway.call('read_file', { device: 'mainhost', path: '/home/owner/students/two.txt' }, cloud);
  assert.equal(s.asks.privateCard('main').id, r.ev.data.askId);
  assert.equal(s.asks.privateCard('proj-neon'), null);
});

test('a guess is asked about; the user\'s own mark is not', () => {
  assert.equal(studentQuestion({ text: 'does FERPA apply to this IRB?' }).why, 'words');
  assert.equal(studentQuestion({ text: 'does FERPA apply?', runner: 'claude-code', klass: 'cloud' }), null);
  assert.equal(studentQuestion({ text: '[student] FERPA' }), null);
  assert.equal(studentQuestion({ text: 'read it', files: [{ name: 'irb.docx', student: true }] }).why, 'files');
  assert.equal(studentQuestion({ text: 'read it', files: [{ name: 'irb.docx', student: true, decided: true }] }), null);
  assert.equal(studentQuestion({ text: 'read it', files: [{ name: 'a.png', student: false }] }), null);
  assert.equal(studentQuestion({ text: 'FERPA', marked: true }), null);
  assert.equal(resolveRole({ text: 'does FERPA apply?' }).source, 'student');
  assert.notEqual(resolveRole({ text: 'does FERPA apply?', cleared: true }).source, 'student');
  assert.equal(resolveRole({ text: '#student does FERPA apply?', cleared: true }).source, 'student');
});
