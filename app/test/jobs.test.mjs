import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Scheduler, cleanSettings } from '../jobs/scheduler.mjs';
import { TASKS } from '../jobs/kinds/index.mjs';
import { collectDocuments, indexDocuments } from '../jobs/kinds/documents.mjs';
import { parseNotes, distillSessions } from '../jobs/kinds/distill.mjs';
import { dueScan } from '../jobs/kinds/board.mjs';
import { repoPaths } from '../jobs/kinds/snapshot.mjs';
import { ensureCard } from '../jobs/card.mjs';
import { isSecretPath, isStudentPath } from '../core/policy/policy.mjs';
import { jobsRoutes } from '../core/server/routes/jobs.mjs';
import { NEXT } from '../core/server/routes/next.mjs';
import { secretMarksForFile } from './user-marks.mjs';

// Opt-in secret path/name rules for document-indexing secret exclusion checks.
secretMarksForFile({ home: '/home/neon' });

const dir = () => mkdtempSync(`${tmpdir()}/jobs-`);
const fakeTask = (over = {}) => ({ id: 'tidy', builtin: true, label: 'Tidy up', schedule: { cron: '0 3 * * *' }, settings: [{ key: 'n', label: 'Count', type: 'number', default: 2, min: 1, max: 5 }], available: (c) => c.on !== false, run: async () => ({ ok: true, detail: 'fine' }), ...over });

test('built-in tasks are seeded once, keep their id, can be paused but not removed', () => {
  const d = dir(), s = new Scheduler({ dir: d, tasks: { tidy: fakeTask() } });
  assert.equal(s.seed(), 1); assert.equal(s.seed(), 0);
  const again = new Scheduler({ dir: d, tasks: { tidy: fakeTask() } }); assert.equal(again.seed(), 0, 'not added twice after a restart');
  const [j] = again.list(); assert.equal(j.id, 'b-tidy'); assert.equal(j.cron, '0 3 * * *'); assert.deepEqual(j.settings, { n: 2 });
  assert.throws(() => again.remove('b-tidy'), /built in: pause it/);
  assert.equal(again.pause('b-tidy', true).paused, true); assert.equal(again.list()[0].next, null);
});

test('a task whose module is off shows as off and never runs', async () => {
  let ran = 0; const s = new Scheduler({ dir: dir(), tasks: { tidy: fakeTask({ run: async () => { ran++; return { ok: true }; } }) }, ctx: { on: false }, now: () => new Date('2026-11-21T09:00:00Z'), tz: 'UTC' });
  s.seed(); assert.equal(s.list()[0].status, 'off'); assert.equal(s.list()[0].next, null);
  await s.tick(); assert.equal((await s.runNow('b-tidy')).status, 'off'); assert.equal(ran, 0);
});

test('a failing task alerts once, says when it recovers, keeps history and state, and passes its own alert on', async () => {
  const sent = [], t = { ok: false };
  const task = fakeTask({ run: async ({ state }) => ({ ok: t.ok, detail: t.ok ? 'back' : 'broken', state: { runs: (state.runs ?? 0) + 1 }, alert: t.say ? { text: 'look at this', urgency: 'high' } : undefined }) });
  const s = new Scheduler({ dir: dir(), tasks: { tidy: task }, notify: async (x, u) => sent.push([x, u]) }); s.seed();
  await s.runNow('b-tidy'); await s.runNow('b-tidy');
  assert.deepEqual(sent, [['Tidy up is failing: broken.', 'high']], 'one alert, not one per run');
  t.ok = true; t.say = true; await s.runNow('b-tidy');
  assert.deepEqual(sent.slice(1), [['Tidy up is back (back).', 'normal'], ['look at this', 'high']]);
  const j = s.get('b-tidy'); assert.equal(j.state.runs, 3); assert.deepEqual(j.history.map((h) => h.ok), [true, false, false]);
});

test('a task that throws is a failed run, not a crash', async () => {
  const s = new Scheduler({ dir: dir(), tasks: { tidy: fakeTask({ run: async () => { throw new Error('no route to host'); } }) } }); s.seed();
  const j = await s.runNow('b-tidy'); assert.equal(j.status, 'failing'); assert.equal(j.lastDetail, 'no route to host');
});

test('settings are coerced to each field, and edits keep what was not changed', () => {
  const fields = [{ key: 'n', label: 'Count', type: 'number', default: 2, min: 1, max: 5 }, { key: 'on', label: 'On', type: 'boolean', default: false }, { key: 'dirs', label: 'Folders', type: 'list', default: [] }, { key: 'p', label: 'Board', type: 'text', default: 'Neon' }];
  assert.deepEqual(cleanSettings(fields, { n: '3', on: 'true', dirs: 'a\n b \n\n', junk: 1 }), { n: 3, on: true, dirs: ['a', 'b'], p: 'Neon' });
  assert.throws(() => cleanSettings(fields, { n: 9 }), /Count: a number from 1 to 5/);
  const s = new Scheduler({ dir: dir(), tasks: { tidy: fakeTask() } }); s.seed();
  s.update('b-tidy', { settings: { n: 4 } }); assert.equal(s.get('b-tidy').settings.n, 4);
  s.update('b-tidy', { everyMin: 30 }); assert.equal(s.get('b-tidy').everyMin, 30); assert.equal(s.get('b-tidy').cron, undefined);
  assert.throws(() => s.update('b-tidy', { cron: '61 * * * *' }), /out of range/);
  assert.equal(s.get('b-tidy').everyMin, 30, 'a refused edit changes nothing');
});

test('every built-in kind has a form the scheduler accepts', () => {
  const s = new Scheduler({ dir: dir(), tasks: TASKS, ctx: {} });
  assert.equal(s.seed(), Object.values(TASKS).filter((t) => t.builtin).length);
  for (const j of s.list()) assert.equal(j.status, 'off', `${j.kind} is off with nothing wired in`);
  for (const k of s.kinds().filter((x) => x.group === 'task')) assert.ok(k.label && k.about, k.id);
});

test('index documents: opt-in secret walls apply to every file; links are not followed; folders outside the workspace are refused; path names alone do not wall folders', async () => {
  const root = dir(); const w = (p, t = 'x') => { mkdirSync(`${root}/${p}`.replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(`${root}/${p}`, t); };
  w('notes/plan.md', '# plan'); w('notes/todo.txt', 'todo'); w('notes/.env', 'KEY=1'); w('notes/api_secret.md', 'secret'); w('notes/students/paper.md', 'a note'); w('notes/pic.png'); w('notes/node_modules/x.md');
  w('.ssh/config.md', 'host x'); w('other/extra.md', 'linked'); symlinkSync(`${root}/other`, `${root}/notes/linked`);
  const r = collectDocuments({ root, folders: ['notes', '.ssh', '../etc', 'missing'], isSecretPath, isStudentPath });
  assert.deepEqual(r.files.sort(), ['notes/plan.md', 'notes/students/paper.md', 'notes/todo.txt']);
  assert.deepEqual(r.refused, ['.ssh (walled: secrets or student data)', '../etc (outside the workspace)', 'missing (not found)']);
  const out = dir(); let asked = 0;
  const res = await indexDocuments.run({ settings: { folders: ['notes'] }, ctx: { documents: { root, out, isSecretPath, isStudentPath }, reindex: async () => { asked++; } } });
  assert.equal(res.ok, true); assert.equal(asked, 1);
  assert.deepEqual(readdirSync(`${out}/notes`).sort(), ['plan.md', 'students', 'todo.txt.md']);
  await indexDocuments.run({ settings: { folders: [] }, ctx: { documents: { root, out, isSecretPath, isStudentPath } } });
  assert.deepEqual(readdirSync(out), [], 'no folders chosen: the copy is emptied');
});

test('index documents: a note with a password typed into it is not made searchable, whatever its path', async () => {
  const root = dir(), out = dir(); mkdirSync(`${root}/notes`, { recursive: true });
  writeFileSync(`${root}/notes/fine.md`, 'The guest wifi is called Cottage.'); writeFileSync(`${root}/notes/router.md`, 'The admin password: correcthorsebatterystaple99 (do not share)');
  writeFileSync(`${root}/notes/key.md`, 'deploy with sk-abcdefghijklmnop1234'); writeFileSync(`${root}/notes/tips.md`, 'Passwords should be long and unique.');
  const res = await indexDocuments.run({ settings: { folders: ['notes'] }, ctx: { documents: { root, out, isSecretPath, isStudentPath }, reindex: async () => {} } });
  assert.deepEqual(readdirSync(`${out}/notes`).sort(), ['fine.md', 'tips.md'], 'only files without a secret are copied');
  assert.match(res.detail, /2 files/); assert.match(res.detail, /2 left out because they look like they hold a secret \(/); assert.ok(res.detail.includes('notes/router.md') && res.detail.includes('notes/key.md'));
  assert.ok(!readdirSync(`${out}/notes`).includes('router.md'));
});

test('distill: only the archive rendering reaches the local model; notes are proposed; a conversation is read once', async () => {
  const d = dir(), log = `${d}/main.jsonl`, old = '2026-11-20T15:00:00Z';
  const ev = (type, data, dataClass = 'normal', at = old) => JSON.stringify({ segment: 'seg-1', type, at, data, dataClass });
  writeFileSync(log, [ev('message', { role: 'user', text: 'We decided the backups run at 3 AM.' }), ev('message', { role: 'user', text: 'PRIVATE-CANARY' }, 'private'), ev('message', { role: 'assistant', text: 'Noted.' })].join('\n'));
  const prompts = [], proposed = [];
  const fetchImpl = async (url, o) => { prompts.push(JSON.parse(o.body).messages[1].content); return { ok: true, json: async () => ({ choices: [{ message: { content: '{"notes":[{"title":"Backups at 3 AM","body":"Backups run at 3 AM.","kind":"decision","scope":"profile:ops"}]}' } }] }) }; };
  const ctx = { memory: {}, llm: { url: 'http://lm/v1', model: 'm' }, chatLog: log, fetchImpl, propose: async (n) => { proposed.push(n); return 'proposed x'; } };
  const now = () => new Date('2026-11-21T12:00:00Z');
  const r = await distillSessions.run({ settings: { maxSessions: 6, maxNotes: 3 }, state: {}, ctx, now });
  assert.equal(r.ok, true); assert.match(r.detail, /1 conversation read, 1 note proposed/);
  assert.equal(prompts.length, 1); assert.match(prompts[0], /backups run at 3 AM/); assert.doesNotMatch(prompts[0], /PRIVATE-CANARY/);
  assert.deepEqual(proposed[0], { title: 'Backups at 3 AM', body: 'Backups run at 3 AM.', kind: 'decision', scope: 'profile:ops', agent: 'neon-distill', sources: [proposed[0].sources[0]] });
  const again = await distillSessions.run({ settings: { maxSessions: 6, maxNotes: 3 }, state: r.state, ctx, now });
  assert.equal(again.detail, 'no new conversations'); assert.equal(prompts.length, 1);
  assert.deepEqual(parseNotes('thinking... {"notes":[{"title":"a","body":"b","scope":"student:x","kind":"weird"}]}', 3), [{ title: 'a', body: 'b', kind: 'fact', scope: 'global' }]);
  assert.deepEqual(parseNotes('no json here', 3), []);
});

const fakeBoard = (cards) => {
  const calls = [];
  const board = async (name, a) => {
    calls.push([name, a]);
    if (name === 'board_projects') return JSON.stringify([{ name: 'Home' }, { name: 'Neon' }]);
    if (name === 'board_list_cards') return JSON.stringify(cards[a.project] ?? []);
    return '{}';
  };
  return { board, calls };
};

test('due soon: cards with a due date make one report card; urgent ones are sent once a day', async () => {
  const { board, calls } = fakeBoard({ Home: [{ id: 'c1', title: 'Pay the water bill', columnId: 'backlog', description: 'Due: 2026-11-22' }, { id: 'c2', title: 'Far off', columnId: 'backlog', description: 'Due: 2027-03-01' }, { id: 'c3', title: 'Done thing', columnId: 'done', description: 'Due: 2026-11-21' }] });
  const now = () => new Date('2026-11-21T15:00:00Z'), settings = { days: 14, urgentDays: 3, project: 'Neon' };
  const r = await dueScan.run({ settings, state: {}, ctx: { board }, now });
  assert.equal(r.detail, '1 due, 1 urgent'); assert.match(r.alert.text, /Pay the water bill \(1d\)/);
  const made = calls.find(([n]) => n === 'board_create_card')[1]; assert.equal(made.title, 'Due soon'); assert.equal(made.priority, 'high'); assert.match(made.description, /\*\*Home\*\*: Pay the water bill - due in 1 day \(2026-11-22\)/);
  const r2 = await dueScan.run({ settings, state: r.state, ctx: { board }, now }); assert.equal(r2.alert, undefined, 'not sent twice the same day');
});

test('a report card is updated in place, and its board is created when missing', async () => {
  const calls = []; const board = async (n, a) => { calls.push([n, a]); if (n === 'board_projects') return '[]'; if (n === 'board_list_cards') return JSON.stringify([{ id: 'r1', title: 'Due soon', columnId: 'review' }]); return '{}'; };
  assert.equal(await ensureCard(board, 'Neon', 'Due soon', 'text'), 'updated');
  assert.deepEqual(calls.map(([n]) => n), ['board_projects', 'board_create_project', 'board_projects', 'board_list_cards', 'board_update_card']); // after creating it, its id is read back: names can be ambiguous
});

test('repo snapshot only reaches repos inside the workspace', () => {
  assert.deepEqual(repoPaths(['proj', '/home/neon/workspace/other/', './x'], '/home/neon/workspace'), ['/home/neon/workspace/proj', '/home/neon/workspace/other', '/home/neon/workspace/x']);
  assert.throws(() => repoPaths(['../.ssh'], '/home/neon/workspace'), /inside your workspace/);
  assert.throws(() => repoPaths(['/etc'], '/home/neon/workspace'), /inside your workspace/);
});

test('Settings > Schedules: owner only; add, edit, pause, run and remove', async () => {
  const jobs = new Scheduler({ dir: dir(), tasks: { tidy: fakeTask() } }); jobs.seed();
  const out = []; const json = (res, code, body) => { out.push([code, body]); return code; };
  const call = (method, path, b) => jobsRoutes({ jobs, json, body: async () => b }, { req: { method }, res: {}, parts: path.split('/').filter(Boolean), who: { kind: 'ui', user: 'alex' } });
  assert.equal(await jobsRoutes({ jobs, json }, { req: { method: 'GET' }, res: {}, parts: ['settings', 'jobs'], who: { kind: 'engine' } }), 403);
  assert.equal(await jobsRoutes({ jobs, json }, { req: { method: 'GET' }, res: {}, parts: ['settings', 'memory'], who: { kind: 'ui' } }), NEXT);
  await call('GET', '/settings/jobs'); assert.equal(out.at(-1)[1].jobs.length, 1); assert.ok(out.at(-1)[1].kinds.some((k) => k.id === 'tidy' && k.builtin));
  await call('POST', '/settings/jobs', { name: 'Blog', kind: 'http', target: 'https://example.com', everyMin: 10 }); const id = out.at(-1)[1].job.id;
  await call('PUT', `/settings/jobs/${id}`, { cron: '*/5 * * * *' }); assert.equal(out.at(-1)[1].job.cron, '*/5 * * * *');
  assert.equal(await call('PUT', `/settings/jobs/${id}`, { cron: 'bad' }), 400);
  await call('POST', `/settings/jobs/${id}/pause`, { paused: true }); assert.equal(jobs.get(id).paused, true);
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (...args) => origSetTimeout(...args).unref();
  try { await call('POST', '/settings/jobs/b-tidy/run'); } finally { globalThis.setTimeout = origSetTimeout; }
  assert.equal(out.at(-1)[1].finished, true); assert.equal(out.at(-1)[1].job.lastDetail, 'fine');
  assert.equal(await call('DELETE', '/settings/jobs/b-tidy'), 400, 'a built-in job is not removed');
  await call('DELETE', `/settings/jobs/${id}`); assert.equal(jobs.list().length, 1);
});

test('agents keep their narrower clock tools: watches and asks only', async () => {
  const { register } = await import('../core/gateway/tools/clock.mjs');
  const tools = {}; const s = new Scheduler({ dir: dir(), tasks: { tidy: fakeTask() } });
  register({ now: () => new Date(), scheduler: s, add: (name, d, p, r, h) => { tools[name] = h; }, log: () => {} });
  await assert.rejects(tools.schedule_add({ name: 'x', kind: 'tidy', everyMin: 5 }, {}), /Settings > Schedules/);
});

test('common schedules read as plain words; others fall back to the cron text', async () => {
  const { describeCron } = await import('../jobs/cron.mjs');
  assert.equal(describeCron('0 6,21 * * *'), '6:00 AM and 9:00 PM, every day');
  assert.equal(describeCron('0 7 * * 1-5'), '7:00 AM, on weekdays');
  assert.equal(describeCron('0 */6 * * *'), 'every 6 hours');
  assert.equal(describeCron('15 8 * * 1'), '8:15 AM, on Mondays');
  assert.equal(describeCron('*/5 * * * *'), null);
  assert.equal(describeCron('0 9 * 6 *'), null, 'a month restriction is not hidden');
});

test('the maintenance channel: Neon links and probes it, never proxies it; owner only', async () => {
  const { createMaintenance } = await import('../core/maintenance.mjs');
  const { maintenanceRoutes } = await import('../core/server/routes/maintenance.mjs');
  const answer = (status) => async (url, o) => { assert.equal(url, 'https://maint.example.test/health'); assert.equal(o.redirect, 'manual'); return { status }; };
  assert.deepEqual(await createMaintenance({ url: 'https://maint.example.test/', fetchImpl: answer(200) }).probe(), { ok: true, detail: 'answering' });
  assert.equal((await createMaintenance({ url: 'https://maint.example.test', fetchImpl: answer(302) }).probe()).ok, true);
  assert.deepEqual(await createMaintenance({ url: 'https://maint.example.test', fetchImpl: answer(502) }).probe(), { ok: false, detail: 'HTTP 502' });
  assert.equal((await createMaintenance({ url: 'https://maint.example.test', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }).probe()).ok, false);
  assert.equal(createMaintenance({ url: '' }), null);
  const out = []; const json = (res, code, body) => { out.push(body); return code; };
  const m = createMaintenance({ mode: 'bundled', url: 'https://maint.example.test', fetchImpl: answer(200) });
  assert.equal(await maintenanceRoutes({ maintenance: m, json }, { req: { method: 'GET' }, res: {}, parts: ['settings', 'maintenance'], who: { kind: 'engine' } }), 403);
  assert.equal(await maintenanceRoutes({ maintenance: null, json }, { req: { method: 'GET' }, res: {}, parts: ['settings', 'maintenance'], who: { kind: 'ui' } }), 404);
  assert.equal(await maintenanceRoutes({ maintenance: m, json }, { req: { method: 'GET' }, res: {}, parts: ['settings', 'maintenance'], who: { kind: 'ui' } }), 200);
  assert.deepEqual(out.at(-1), { mode: 'bundled', url: 'https://maint.example.test', status: { ok: true, detail: 'answering' } });
});
