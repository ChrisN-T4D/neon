// The rest of the owner's way out (2026-12-04): private-looking web pages and build-job repos ask instead of refusing, and the tools that were
// missing (schedule_update, skill_save/skill_remove, calendar_change/calendar_delete) wait for a card where they change things.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createBrowser } from '../core/gateway/browser.mjs';
import { createSkills } from '../core/gateway/skills.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createRulesStore, validateRules } from '../core/policy/rules-store.mjs';
import { setExtraRules, setPrivateSites, isSecretPath, isStudentPath, looksStudentUrl } from '../core/policy/policy.mjs';
import { createWeb } from '../core/gateway/web.mjs';
import { classify, policyHits } from '../core/policy/classify.mjs';
import { createPorts } from '../core/pipeline/ports.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createHerdrRunner } from '../core/pipeline/herdr-runner.mjs';
import { Scheduler } from '../jobs/scheduler.mjs';
import { HomeAssistant } from '../core/home/ha.mjs';
import { applySecretMarks } from './user-marks.mjs';

const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };

function boot(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'more-'));
  t.after(() => { setExtraRules(null); rmSync(dir, { recursive: true, force: true }); });
  const rules = createRulesStore({ file: join(dir, 'rules.json'), home: '/home/owner' }); rules.read();
  let gw;
  const asks = new Asks({ dir, executor: createExecutor({ actions: {}, ha: { todos: [] }, extra: { gateway_call: { followUp: true, check: (a) => a, say: (o) => gw.describe(o.tool, o.args).say, alt: (o) => gw.describe(o.tool, o.args).alt, run: (o, _w, opts) => gw.executeApproved(o.tool, o.args, o.caller, opts) } } }) });
  gw = createGateway({ devices: { known: () => ['host'] }, ha: null, upstreams: {}, asks, home: '/home/owner', rules, ...extra });
  const answer = async (r, choice = 'Approve') => { const done = await asks.answer(r.ev.data.askId, { choice }, 'owner'); asks.release('claude-code'); asks.release('opencode'); return done.event.data; };
  const release = () => { asks.release('claude-code'); asks.release('opencode'); };
  return { dir, gw, asks, rules, answer, release };
}

const fakeBrowser = (opened) => ({
  classifyUrl: async (u) => (/\.lan\b/.test(u) ? 'lab' : 'public'),
  reach: async (u) => (u.includes('cloud.home') ? 'own' : /\.lan\b/.test(u) ? 'lab' : 'public'),
  open: async (u, s, o) => { opened.push({ u, o }); return `Title: T\nURL: ${u}\n\nbody`; },
  pageUrl: () => opened.at(-1)?.u ?? null, studentPage: () => false, close: async () => true,
});

test('a public page opens with no card, whatever its address looks like', async (t) => {
  const opened = [], s = boot(t, { browser: fakeBrowser(opened) });
  for (const url of ['https://docs.nextcloud.com/admin/', 'https://docs.nextcloud.com/files?dir=/Grading', 'https://example.edu/guides/grading']) {
    const r = await s.gw.call('browser', { action: 'open', url }, cloud);
    assert.equal(r.ev, undefined, `${url} needs no card`);
    assert.match(r.text, /body/);
  }
  assert.equal(opened.length, 3);
});

test('studentUrlText list is removed; looksStudentUrl only checks sites set via Settings > Connections (setPrivateSites)', async (t) => {
  const opened = [], s = boot(t, { browser: fakeBrowser(opened) });
  t.after(() => setPrivateSites([]));
  assert.throws(() => s.rules.save({ delta: { studentUrlText: { add: ['portal.example'], remove: [] } } }), /Unknown list "studentUrlText"/);
  const url = 'https://portal.example.com/admin/';
  assert.equal(looksStudentUrl('https://docs.nextcloud.com/admin/'), false);
  assert.equal(looksStudentUrl(url), false);
  const r = await s.gw.call('browser', { action: 'open', url }, cloud);
  assert.equal(r.ev, undefined);
  assert.equal(opened.length, 1);
  setPrivateSites(['portal.example.com']);
  assert.equal(looksStudentUrl(url), true);
  assert.equal(looksStudentUrl('https://portal.example.org/'), false);
});

test('a lab page gets one card with no "always"; a "grading" address is not guessed private; the own Nextcloud is refused when it is kept for the private model', async (t) => {
  const opened = [], s = boot(t, { browser: fakeBrowser(opened) });
  const lab = await s.gw.call('browser', { action: 'open', url: 'http://nextcloud.lan/apps' }, cloud);
  assert.deepEqual(lab.ev.data.options, ['Approve', 'Deny']);
  await s.answer(lab);
  assert.deepEqual(opened[0].o, { allowLab: true });
  const grading = await s.gw.call('browser', { action: 'open', url: 'http://tools.lan/grading/list' }, cloud);
  assert.deepEqual(grading.ev.data.options, ['Approve', 'Deny'], 'a lab address asks because it is the local network, not because of its name');
  await s.answer(grading);
  const pub = await s.gw.call('browser', { action: 'open', url: 'https://example.edu/guides/grading' }, cloud);
  assert.equal(pub.ev, undefined, 'a public page opens as it is');
  // the own site is refused only once the user keeps it for the private model (Settings > Connections)
  const before = await s.gw.call('browser', { action: 'open', url: 'https://cloud.home.example/nextcloud/' }, cloud);
  assert.equal(before.ev, undefined);
  setPrivateSites(['cloud.home.example']); t.after(() => setPrivateSites([]));
  await assert.rejects(s.gw.call('browser', { action: 'open', url: 'https://cloud.home.example/nextcloud/' }, cloud), /nc_ls \/ nc_cat/);
});

test('the own Nextcloud site is private as a whole: no web page of it reaches a cloud engine, whatever the address says', async (t) => {
  setPrivateSites(['cloud.example.com']); t.after(() => setPrivateSites([]));
  for (const u of ['https://cloud.example.com/', 'https://CLOUD.example.com./apps/dashboard', 'https://cloud.example.com:8443/s/abc']) assert.equal(looksStudentUrl(u), true, u);
  assert.equal(looksStudentUrl('https://cloud.example.com.evil.test/'), false); assert.equal(looksStudentUrl('https://example.com/cloud.example.com'), false);
  const asked = [];
  const web = createWeb({ resolve: async () => [{ address: '93.184.216.34' }], fetchImpl: async (u) => { asked.push(String(u)); return String(u).includes('hop') ? new Response(null, { status: 302, headers: { location: 'https://cloud.example.com/s/abc' } }) : new Response('hello', { headers: { 'content-type': 'text/plain' } }); } });
  const opened = [], s = boot(t, { web, browser: { ...fakeBrowser(opened), reach: async (u) => (u.includes('cloud.example.com') ? 'own' : 'public') } });
  await assert.rejects(s.gw.call('browser', { action: 'open', url: 'https://cloud.example.com/apps/dashboard' }, cloud), /own Nextcloud/);
  await assert.rejects(s.gw.call('web_fetch', { url: 'https://cloud.example.com/s/abc' }, cloud), /own Nextcloud/);
  await assert.rejects(s.gw.call('web_fetch', { url: 'https://other.test/hop' }, cloud), /own Nextcloud/, 'a redirect there is refused too');
  assert.deepEqual(asked, ['https://other.test/hop'], 'the Nextcloud page was never requested');
  assert.match((await s.gw.call('web_fetch', { url: 'https://cloud.example.com/s/abc' }, local)).text, /hello/);
  await s.gw.call('browser', { action: 'open', url: 'https://cloud.example.com/apps/dashboard' }, local);
  assert.equal(opened.length, 1);
});

test('the shell is no way around it: a cloud command that fetches from the own Nextcloud never runs', async (t) => {
  setPrivateSites(['cloud.example.com']); t.after(() => setPrivateSites([]));
  const hit = (cmd, klass = 'cloud') => { const c = classify(cmd); return policyHits(c.segs ?? [[cmd]], klass, { groups: c.groups, home: '/home/neon' })?.kind ?? null; };
  for (const cmd of ['curl -sL https://cloud.example.com/s/abc', 'curl -s https://cloud.example.com/Grading', 'curl cloud.example.com/status.php', '/usr/bin/wget -q https://cloud.example.com/s/abc',
    'ls && curl --url=https://cloud.example.com/a', 'python3 -c "import urllib.request as u; u.urlopen(\'https://cloud.example.com/s/abc\')"', 'ssh gpubox "curl -s https://cloud.example.com/s/abc"']) assert.equal(hit(cmd), 'site', cmd);
  assert.equal(hit('curl -sL https://cloud.example.com/s/abc', 'local'), null);
  for (const cmd of ['curl -s https://example.com/', 'git commit -m "link https://cloud.example.com/ in the readme"', 'ping -c 1 cloud.example.com']) assert.equal(hit(cmd), null, cmd);
  const ran = [];
  const s = boot(t, { devices: { known: () => ['neon'], homeOf: () => '/home/neon', runCommand: async (...a) => { ran.push(a); return { ok: true, code: 0, output: 'x' }; }, sandboxRun: async (...a) => { ran.push(a); return { ok: true, code: 0, output: 'x' }; } } });
  await assert.rejects(s.gw.call('run_command', { device: 'neon', command: 'curl -sL https://cloud.example.com/s/abc' }, cloud), /own Nextcloud/);
  await assert.rejects(s.gw.call('sandbox_run', { device: 'neon', workspace: 'w', network: true, command: 'curl https://cloud.example.com/s/abc > a' }, cloud), /own Nextcloud/);
  assert.equal(ran.length, 0);
});

test('an engine cannot hand the browser its own override', async (t) => {
  const opened = [], s = boot(t, { browser: fakeBrowser(opened) });
  setPrivateSites(['cloud.home.example']); t.after(() => setPrivateSites([]));
  await assert.rejects(s.gw.call('browser', { action: 'open', url: 'https://cloud.home.example/nextcloud/', studentOverride: true }, cloud), /own Nextcloud/);
  const lab = await s.gw.call('browser', { action: 'open', url: 'http://nextcloud.lan/apps', studentOverride: true }, cloud);
  assert.ok(lab.ev, 'lab address still waits for the user'); assert.equal(s.asks.items[lab.ev.data.askId].args.args.studentOverride, undefined); assert.equal(opened.length, 0);
  s.release();
  const pub = await s.gw.call('browser', { action: 'open', url: 'https://example.org/', studentOverride: true }, cloud);
  assert.equal(pub.ev, undefined); assert.deepEqual(opened.map((o) => o.o), [undefined], 'a public page opens with no extra leave');
});

test('a browser session keeps an approval for that site only', async (t) => {
  t.after(() => { setExtraRules(null); setPrivateSites([]); });
  setPrivateSites(['files.nextcloud.test', 'other-private.nextcloud.test']);
  let at = 'about:blank';
  const page = { on() {}, goto: async (u) => { at = u; }, url: () => at, waitForLoadState: async () => {}, evaluate: async () => ({ title: 'T', text: 'x', refs: [] }), title: async () => 'T' };
  const b = createBrowser({ launch: async () => ({ isConnected: () => true, newContext: async () => ({ newPage: async () => page, route: async () => {}, close: async () => {} }), close: async () => {} }), guard: async () => {}, setTimer: () => ({}) });
  await b.open('https://files.nextcloud.test/a', 's'); assert.equal(b.studentPage('s'), true, 'a private site is flagged');
  await b.open('https://files.nextcloud.test/a', 's', { allowPrivate: true }); assert.equal(b.studentPage('s'), false);
  at = 'https://files.nextcloud.test/apps/files?dir=%2FGrading'; assert.equal(b.studentPage('s'), false, 'the approval covers the site');
  at = 'https://other.nextcloud.test/'; assert.equal(b.studentPage('s'), false, 'an address not in private sites is not private');
  at = 'https://other-private.nextcloud.test/'; assert.equal(b.studentPage('s'), true, 'a different private host is not covered by the approval');
  setPrivateSites(['cloud.example.com']); assert.equal(await b.reach('https://cloud.example.com/x'), 'own'); setPrivateSites([]);
  await b.shutdown();
});

test('path-based repo privacy walls are removed; opted-in secret paths remain walled', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'more-ports-'));
  t.after(() => { setExtraRules(null); rmSync(dir, { recursive: true, force: true }); });
  const rules = createRulesStore({ file: join(dir, 'rules.json'), home: '/home/owner' }); rules.read();
  const ports = createPorts({ devices: {}, rules });
  const repo = '/home/owner/students/signup-site';
  assert.equal(ports.isWalled('', { repo }), null, 'nothing is guessed from the name');
  assert.equal(ports.isWalled('', { repo: '/home/owner/grading/tool' }), null);
  assert.throws(() => rules.save({ delta: { studentPaths: { add: ['~/students'], remove: [] } } }), /Unknown list "studentPaths"/);
  assert.equal(ports.isWalled('', { repo }), null);
  rules.save({ delta: { secretPaths: { add: ['~/vault'], remove: [] } } });
  assert.equal(ports.isWalled('', { repo: '/home/owner/vault' }), 'secrets');
  assert.equal(ports.mayReopen(repo), true);
  assert.throws(() => ports.reopen('/home/owner/.local/share/neon/data'), /can't be taken out/);
});

function herdrEnv() {
  const cards = [], reopened = [], started = [];
  const herdr = { workspaceCreate: async () => ({ workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } }), agentStart: async (p) => { started.push(p.kind); return {}; }, agentPrompt: async () => ({}), snapshot: async () => ({ workspaces: [], panes: [], agents: [{ pane_id: 'p1', agent: 'x', agent_status: 'idle' }] }), paneSendKeys: async () => {}, paneRead: async () => ({ text: '' }), workspaceClose: async () => {} };
  const devices = { homeOf: () => '/home/owner', runCommand: async () => ({ ok: true, code: 0, output: '' }) };
  const ports = { projectOf: () => null, isWalled: (_p, job) => (!job.local && !job.notPrivate && /students/.test(job.repo ?? '') ? 'student data' : null), mayReopen: () => true, reopen: (r) => reopened.push(r), checkRepo: async () => null,
    worktree: { create: async (job) => ({ repo: job.repo, root: `/tmp/w/${job.id}`, branch: 'job/x' }), discard: async () => {} }, card: async (c) => { const id = `pcard-${cards.length + 1}`; cards.push({ id, ...c }); return id; }, progress: () => {}, report: async () => {} };
  return { cards, reopened, started, herdr, devices, ports };
}

for (const [choice, expectLocal, lead, remembered] of [['local', true, 'opencode', 0], ['once', false, 'claude', 0], ['always', false, 'claude', 1]]) {
  test(`the job's student-data question answered "${choice}"`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'more-herdr-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
    const env = herdrEnv();
    const runner = createHerdrRunner({ dir, herdr: env.herdr, devices: env.devices, ports: env.ports, pollMs: 0 });
    const id = await runner.start({ lane: 'job', request: { text: 'fix the signup page', from: 'owner', repo: '/home/owner/students-site' } });
    await runner.settled(id);
    assert.equal(runner.get(id).state, 'awaiting_private_card'); assert.equal(env.started.length, 0, 'nothing started before the answer');
    await runner.answer(id, env.cards[0].id, choice);
    await runner.settled(id);
    assert.equal(runner.get(id).local, expectLocal); assert.deepEqual(env.started, [lead]); assert.equal(env.reopened.length, remembered);
    runner.stopPoller();
  });
}

test('the job question shows in the chat, and a typed override answers it', async () => {
  const shown = [], answers = [];
  const job = { id: 'job-1', lane: 'job', local: false, request: { text: 'fix it' }, card: { id: 'pcard-1' } };
  const chat = createPipelineChat({ publish: (_s, e) => shown.push(e), control: { get: () => job, answer: async (...a) => { answers.push(a); } }, store: { at: () => null, get: () => ({ config: { roles: {} } }) } });
  chat.card({ id: 'pcard-1', job, kind: 'private', data: { repo: '/home/owner/students-site', goal: 'fix it' }, choices: ['local', 'once', 'always', 'cancel'] });
  assert.match(shown[0].data.question, /Is \/home\/owner\/students-site private/);
  assert.deepEqual(shown[0].data.options, ['Keep it on local models', 'Not private: this job', 'Not private: always for this repo', 'Cancel']);
  assert.equal(chat.privateCard('main'), 'pcard-1');
  await chat.override('pcard-1', false, 'owner');
  assert.equal(answers[0][2], 'once');
  assert.equal(chat.privateCard('main'), null);
});

test('schedule_update re-times and rewords a job in place', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'more-clock-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scheduler = new Scheduler({ dir }), s = boot(t, { scheduler });
  const j = scheduler.add({ name: 'Brief', kind: 'ask', target: 'morning brief', cron: '0 7 * * *' });
  const r = await s.gw.call('schedule_update', { job: 'Brief', cron: '30 6 * * 1-5', target: 'weekday brief' }, cloud);
  assert.match(r.text, /30 6 \* \* 1-5/);
  assert.equal(scheduler.get(j.id).target, 'weekday brief');
  await assert.rejects(s.gw.call('schedule_update', { job: 'Brief' }, cloud), /say what to change/);
  await assert.rejects(s.gw.call('schedule_update', { job: 'nope', name: 'x' }, cloud), /no job/);
});

test('skills are saved and removed on a card, only in the owner\'s own folder', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'more-skill-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const own = join(home, 'workspace/skills'), shipped = join(home, 'shipped'), other = join(shipped, 'review');
  mkdirSync(own, { recursive: true }); mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'SKILL.md'), '---\nname: review\ndescription: theirs\n---\nold'); writeFileSync(join(other, 'notes.md'), 'kept'); writeFileSync(join(other, '.env'), 'X=1');
  const skills = createSkills({ home, isSecretPath, isStudentPath, sources: [[own, 'shared'], [shipped, 'built-in']] }), s = boot(t, { skills });
  applySecretMarks({ home });
  const r = await s.gw.call('skill_save', { name: 'review', content: 'Read the diff twice.', description: 'my way' }, cloud);
  assert.ok(r.ev.data.details.some((d) => d.includes('Read the diff twice.')));
  assert.equal(existsSync(join(own, 'review')), false);
  assert.equal((await s.answer(r)).outcome, 'done');
  assert.match(readFileSync(join(own, 'review/SKILL.md'), 'utf8'), /description: my way[\s\S]*Read the diff twice/);
  assert.equal(readFileSync(join(own, 'review/notes.md'), 'utf8'), 'kept', 'the other skill\'s files come along');
  assert.equal(existsSync(join(own, 'review/.env')), false, 'a walled file does not');
  assert.match(readFileSync(join(other, 'SKILL.md'), 'utf8'), /old/, 'the other skill is untouched');
  const p = await s.gw.call('skill_save', { name: 'review', file: 'extra.md', content: 'more' }, local);
  assert.ok(p.ev.data.details.some((d) => /PRIVATE CONVERSATION/.test(d))); s.release();
  symlinkSync(home, join(own, 'trap'));
  await assert.rejects(s.gw.call('skill_save', { name: 'trap', content: 'x', description: 'x' }, cloud), /symlink/);
  await assert.rejects(s.gw.call('skill_save', { name: 'review', file: '../../x', content: 'x' }, cloud), /plain path/);
  const stale = await s.gw.call('skill_save', { name: 'review', content: 'v2', description: 'my way' }, cloud);
  writeFileSync(join(own, 'review/SKILL.md'), '---\nname: review\ndescription: hand edit\n---\n');
  assert.equal((await s.answer(stale)).outcome, 'error');
  const gone = await s.gw.call('skill_remove', { name: 'review' }, cloud);
  assert.equal((await s.answer(gone)).outcome, 'done');
  assert.equal(existsSync(join(own, 'review')), false);
  assert.equal(existsSync(join(home, 'workspace/.skills-removed')), true);
  await assert.rejects(s.gw.call('skill_remove', { name: 'review' }, cloud), /not from your own/);
});

test('calendar events are changed and removed only as the card showed them', async (t) => {
  const did = [];
  let events = [{ uid: 'a', summary: 'IRB', start: { dateTime: '2026-12-10T10:00:00-06:00' }, end: { dateTime: '2026-12-10T11:30:00-06:00' }, location: 'Hall' },
    { uid: 'r', recurrence_id: '20261211', rrule: 'FREQ=WEEKLY', summary: 'Lab', start: { date: '2026-12-11' }, end: { date: '2026-12-12' } }];
  const ha = { todos: [], calendars: ['calendar.work'], reminders: null, calendarEvents: async () => events, calendarUpdate: async (...a) => { did.push(['update', ...a]); }, calendarDelete: async (...a) => { did.push(['delete', ...a]); } };
  const s = boot(t, { ha });
  assert.match((await s.gw.call('calendar_events', { days: 20 }, cloud)).text, /IRB \(calendar\.work\) \[id a\]/);
  const c = await s.gw.call('calendar_change', { uid: 'a', start: '2026-12-12 14:00' }, cloud);
  assert.ok(c.ev.data.details.some((d) => /New: IRB, 2026-12-12 14:00 to 2026-12-12 15:30/.test(d)), JSON.stringify(c.ev.data.details));
  assert.equal(did.length, 0);
  assert.equal((await s.answer(c)).outcome, 'done');
  assert.deepEqual(did[0].slice(2), ['calendar.work', { uid: 'a', recurrenceId: undefined, summary: 'IRB', start: '2026-12-12T14:00', end: '2026-12-12T15:30:00', description: '', location: 'Hall' }]);
  await assert.rejects(s.gw.call('calendar_change', { uid: 'r', title: 'x' }, cloud), /recurrence_id/);
  const series = await s.gw.call('calendar_delete', { uid: 'r' }, cloud);
  assert.ok(series.ev.data.details.some((d) => /whole series/.test(d)));
  events = [{ ...events[0] }, { ...events[1], summary: 'Moved' }];
  assert.equal((await s.answer(series)).outcome, 'error', 'it changed after the card');
  assert.equal(did.length, 1);
  const one = await s.gw.call('calendar_delete', { uid: 'r', recurrence_id: '20261211' }, cloud);
  await s.answer(one);
  assert.deepEqual(did[1].slice(2), ['calendar.work', { uid: 'r', recurrenceId: '20261211' }]);
});

test('Home Assistant is told over its WebSocket, and its refusal is passed on', async () => {
  const sent = [];
  const make = (ok) => class { constructor() { this.h = {}; setImmediate(() => this.say({ type: 'auth_required' })); }
    addEventListener(n, f) { this.h[n] = f; } say(m) { this.h.message?.({ data: JSON.stringify(m) }); }
    send(x) { const m = JSON.parse(x); sent.push(m); setImmediate(() => this.say(m.type === 'auth' ? { type: 'auth_ok' } : { type: 'result', id: 1, success: ok, error: { message: 'Calendar does not support deleting events' } })); } close() {} };
  const ha = (ok) => new HomeAssistant({ base: 'http://ha.test', token: 't', WebSocketImpl: make(ok) });
  await ha(true).calendarDelete('owner', 'calendar.work', { uid: 'a' });
  assert.deepEqual(sent.at(-1), { id: 1, type: 'calendar/event/delete', entity_id: 'calendar.work', uid: 'a' });
  await assert.rejects(ha(false).calendarDelete('owner', 'calendar.work', { uid: 'a' }), /does not support deleting/);
});
