import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR } from '../src/config.mjs';
import { createNeonApp } from '../src/server.mjs';
import { parsePlanStepsText, formatPlanStepsText } from '../web/ui/ambient/live-projects.js';
import {
  relativeTime, isValidTokenName, clampEveryMin, tokenUsage, buildRotatePrompt, createSettingsAdapter,
} from '../web/ui/ambient/live-settings.js';
import {
  pctOf, describeLab, buildNeeds, buildToday, buildRunning, summaryLine, buildGoals,
} from '../web/ui/ambient/live-home.js';
import { classicHashTarget } from '../web/ui/ambient/live-links.js';
import {
  parseUiConfig, safeHttpUrl, terminalHosts, previewTargets, genOfficeTabs, clipInset, frameSpec, MOCKUP_FILES,
} from '../web/ui/ambient/live-workbench.js';

function mkTempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-ambient-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data };
}

test('/ serves the live Ambient UI, /classic and /?bare=1 keep the classic shell, /ambient stays an alias and /mockups stays sandbox', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    for (const p of ['/ambient', '/ambient/', '/ambient/index.html']) {
      const res = await fetch(`${base}${p}`);
      assert.equal(res.status, 200, `${p} should return 200`);
      const html = await res.text();
      assert.match(html, /window\.NEON_AMBIENT_LIVE\s*=\s*true/, `${p} should enable live mode`);
      assert.match(html, /\/speaker\.js/, `${p} should load speaker.js`);
      assert.match(html, /\/voice-stt\.js/, `${p} should load voice-stt.js`);
    }

    const liveJs = await fetch(`${base}/ambient/live.js`);
    assert.equal(liveJs.status, 200);
    const sidebarJs = await fetch(`${base}/mockups/project-sidebar.js`);
    assert.equal(sidebarJs.status, 200);
    assert.match(await sidebarJs.text(), /export function buildProjectSidebar/);
    const liveProjectsJs = await fetch(`${base}/ambient/live-projects.js`);
    assert.equal(liveProjectsJs.status, 200);
    const liveSettingsJs = await fetch(`${base}/ambient/live-settings.js`);
    assert.equal(liveSettingsJs.status, 200);
    const liveHomeJs = await fetch(`${base}/ambient/live-home.js`);
    assert.equal(liveHomeJs.status, 200);
    const liveWorkbenchJs = await fetch(`${base}/ambient/live-workbench.js`);
    assert.equal(liveWorkbenchJs.status, 200);
    const liveLinksJs = await fetch(`${base}/ambient/live-links.js`);
    assert.equal(liveLinksJs.status, 200);
    const liveCss = await fetch(`${base}/ambient/live.css`);
    assert.equal(liveCss.status, 200);

    // Ambient is the default at / (and /index.html)
    for (const p of ['/', '/index.html', '/?x=1#/chat']) {
      const rootRes = await fetch(`${base}${p}`);
      assert.equal(rootRes.status, 200, `${p} should return 200`);
      const rootHtml = await rootRes.text();
      assert.match(rootHtml, /window\.NEON_AMBIENT_LIVE\s*=\s*true/, `${p} should be the Ambient UI`);
    }

    // The classic shell is the way back at /classic, and the tray's bare chat window (/?bare=1) keeps it
    for (const p of ['/classic', '/classic/', '/?bare=1']) {
      const classicRes = await fetch(`${base}${p}`);
      assert.equal(classicRes.status, 200, `${p} should return 200`);
      const classicHtml = await classicRes.text();
      assert.doesNotMatch(classicHtml, /NEON_AMBIENT_LIVE/, `${p} should be the classic shell`);
      assert.match(classicHtml, /\/v1-controls\.js/, `${p} should keep the injected controls`);
    }

    // Sandbox mockup remains untouched
    const mockRes = await fetch(`${base}/mockups/ui-schemes.html`);
    assert.equal(mockRes.status, 200);
    const mockHtml = await mockRes.text();
    assert.doesNotMatch(mockHtml, /NEON_AMBIENT_LIVE/);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Ambient live-projects plan step parser round-trips statuses cleanly', () => {
  const parsed = parsePlanStepsText('1. First step\n[x] Done step\n[~] In progress\n[-] Skipped step\n- Plain bullet');
  assert.deepEqual(parsed, [
    { text: 'First step', status: 'pending' },
    { text: 'Done step', status: 'done' },
    { text: 'In progress', status: 'in_progress' },
    { text: 'Skipped step', status: 'skipped' },
    { text: 'Plain bullet', status: 'pending' },
  ]);
  const formatted = formatPlanStepsText(parsed);
  assert.equal(formatted, 'First step\n[x] Done step\n[~] In progress\n[-] Skipped step\nPlain bullet');
});

test('Ambient live-settings helpers: relative age, token names, schedule interval and token usage', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  assert.equal(relativeTime('', now), '');
  assert.equal(relativeTime('not a date', now), '');
  assert.equal(relativeTime('2026-12-18T11:59:50Z', now), 'just now');
  assert.equal(relativeTime('2026-12-18T11:30:00Z', now), '30m ago');
  assert.equal(relativeTime('2026-12-18T07:00:00Z', now), '5h ago');
  assert.equal(relativeTime('2026-12-08T12:00:00Z', now), '10d ago');
  assert.equal(relativeTime('2027-01-01T00:00:00Z', now), 'just now', 'a future stamp never shows a negative age');

  assert.equal(isValidTokenName('github_pat-1'), true);
  assert.equal(isValidTokenName('  spaced '), true, 'surrounding spaces are trimmed');
  assert.equal(isValidTokenName(''), false);
  assert.equal(isValidTokenName('has space'), false);
  assert.equal(isValidTokenName('a'.repeat(50)), false);

  assert.equal(clampEveryMin('abc'), 360);
  assert.equal(clampEveryMin(0), 360);
  assert.equal(clampEveryMin(1), 5);
  assert.equal(clampEveryMin(90.4), 90);
  assert.equal(clampEveryMin(99999), 10080);

  const projects = [
    { id: 'a', name: 'Alpha', env: { GH_TOKEN: 'github', OTHER: 'x' } },
    { id: 'b', env: { API: 'GitHub' } },
    { id: 'c' },
  ];
  assert.deepEqual(tokenUsage(projects, 'github'), [{ project: 'Alpha', env: 'GH_TOKEN' }, { project: 'b', env: 'API' }]);
  assert.deepEqual(tokenUsage(projects, 'nothing'), []);
  assert.deepEqual(tokenUsage(null, 'github'), []);
});

test('Ambient rotate prompt names the token and its projects but has no value to leak', () => {
  const prompt = buildRotatePrompt({
    name: 'github',
    updatedAt: '2026-01-01T00:00:00Z',
    usedBy: [{ project: 'Alpha', env: 'GH_TOKEN' }],
  });
  assert.match(prompt, /"github"/);
  assert.match(prompt, /Alpha \(GH_TOKEN\)/);
  assert.match(prompt, /never ask me to paste the token value/i);
  assert.match(prompt, /read -rs/);
  const bare = buildRotatePrompt({ name: 'x' });
  assert.doesNotMatch(bare, /Projects that map it/);
  assert.doesNotMatch(bare, /last written/);
});

// A tiny stand-in for the mockup's h() helper: enough to render the load/error shells and read their text back.
function fakeH(tag, attrs = {}, ...kids) {
  const node = {
    tag, attrs: attrs || {}, kids: [],
    append(...more) { this.kids.push(...more.flat(Infinity).filter((k) => k != null && k !== false)); },
    addEventListener() {},
  };
  if (attrs?.text != null) node.kids.push(String(attrs.text));
  node.append(...kids);
  return node;
}
function textOf(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  return node.kids.map(textOf).join(' ');
}

test('Ambient settings adapter: a tab that cannot load says so and never shows sample data', async () => {
  const sample = [{ sample: true }];
  const appState = { settingsData: { engineRoles: sample, devices: sample, memoryInbox: sample, mcps: sample, tokens: sample, schedules: sample } };
  const calls = [];
  let renders = 0;
  const adapter = createSettingsAdapter({
    appState,
    api: async (url) => { calls.push(url); throw new Error('server down'); },
    handleError: () => {},
    pushToast: () => {},
    scheduleRender: () => { renders += 1; },
    startLocalChat: async () => {},
  });
  adapter.boot();
  for (const k of ['engineRoles', 'devices', 'memoryInbox', 'mcps', 'tokens', 'schedules']) {
    assert.deepEqual(appState.settingsData[k], [], `${k} sample rows are cleared in live mode`);
  }
  const ctx = { h: fakeH, appState };

  // First paint: nothing is loaded yet, so it says it is reading, and asks onRender to fetch.
  assert.match(textOf(adapter.buildTab(ctx, 'tokens')), /Loading/);
  adapter.onRender();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.includes('/api/tokens'), 'the tokens tab was fetched');
  assert.ok(renders > 0, 'a render was requested after the load settled');

  const failed = textOf(adapter.buildTab(ctx, 'tokens'));
  assert.match(failed, /Could not load tokens/);
  assert.match(failed, /server down/);
  assert.match(failed, /Try again/);
  assert.doesNotMatch(failed, /sample/);

  // A tab nobody has opened is not fetched.
  assert.ok(!calls.includes('/api/schedules'));
  adapter.stop();
});

test('Ambient settings adapter: loaded tokens list shows name, set and updated but never a value', async () => {
  const appState = { settingsData: { engineRoles: [], devices: [], memoryInbox: [], mcps: [], tokens: [], schedules: [] } };
  const adapter = createSettingsAdapter({
    appState,
    api: async (url) => {
      if (url === '/api/tokens') return { tokens: [{ name: 'github', set: true, updatedAt: new Date(Date.now() - 3 * 86400_000).toISOString() }, { name: 'unused', set: false, updatedAt: '' }] };
      if (url === '/api/projects') return { projects: [{ id: 'p', name: 'Alpha', env: { GH_TOKEN: 'github' } }] };
      throw new Error(`unexpected ${url}`);
    },
    handleError: () => {},
    pushToast: () => {},
    scheduleRender: () => {},
    startLocalChat: async () => {},
  });
  await adapter.load('tokens');
  const text = textOf(adapter.buildTab({ h: fakeH, appState }, 'tokens'));
  assert.match(text, /github/);
  assert.match(text, /3d ago/);
  assert.match(text, /unused/);
  assert.match(text, /Rotate/);
});

test('Ambient live-home helpers: lab meters, needs, today, running and the summary line', () => {
  assert.equal(pctOf(5, 20), 25);
  assert.equal(pctOf(30, 20), 100);
  assert.equal(pctOf(1, 0), null);
  assert.equal(pctOf('x', 10), null);

  // Nothing loaded: no meters, never "calm".
  assert.deepEqual(describeLab(null), { meters: [], attention: [], calm: false });
  assert.equal(describeLab({}).calm, false);

  // A healthy lab is calm, and a powered-off paired device does not count against it.
  const calm = describeLab({
    host: { hostname: 'box', memUsedGb: 8, memTotalGb: 32, disk: { used: '40G', size: '100G', avail: '60G', pct: '40%' } },
    localLlm: { ok: true, label: 'Local model', baseUrl: 'http://127.0.0.1:1/v1', models: ['m'] },
    engines: [{ id: 'a', enabled: true, ready: true }, { id: 'b', enabled: false, ready: false }],
    devices: [{ id: 'pc', online: false }],
    services: [{ id: 's', label: 'Svc', ok: true }],
  });
  assert.equal(calm.calm, true);
  assert.deepEqual(calm.attention, []);
  assert.deepEqual(calm.meters.map((m) => m.id), ['ram', 'disk', 'llm', 'engines', 'devices', 'services']);
  assert.equal(calm.meters.find((m) => m.id === 'engines').val, '1/1');

  // Trouble is named in the right number.
  const bad = describeLab({
    host: { memUsedGb: 31, memTotalGb: 32, disk: { used: '95G', size: '100G', avail: '5G', pct: '95%' } },
    localLlm: { ok: false },
    engines: [{ id: 'a', enabled: true, ready: false }, { id: 'b', enabled: true, ready: false }, { id: 'c', enabled: true, ready: true }],
    services: [{ id: 's', label: 'One', ok: false }, { id: 't', label: 'Two', ok: false }, { id: 'u', label: 'Three', ok: true }],
  });
  assert.equal(bad.calm, false);
  assert.deepEqual(bad.attention, [
    'host memory at 97%', 'disk at 95%', 'local model is down', '2 engines not ready', '2 services not answering',
  ]);
  const one = describeLab({ engines: [{ id: 'a', enabled: true, ready: false }], services: [{ id: 's', label: 'S', ok: false }] });
  assert.deepEqual(one.attention, ['1 engine not ready', '1 service not answering']);

  // Needs: approvals first, then memory notes; settled approvals are dropped.
  const needs = buildNeeds({
    ops: [
      { id: 'abc', summary: 'Push the branch', credential: 'github', project: 'p1', status: 'pending', createdAt: 1_000 },
      { id: 'old', summary: 'Already decided', status: 'approved' },
    ],
    memory: [{ id: 'm1', title: 'A fact', wing: 'lab', room: 'net' }, { title: 'no id' }],
    projectNames: { p1: 'Project One' },
    now: 61_000,
  });
  assert.deepEqual(needs.map((n) => n.id), ['ops:abc', 'mem:m1']);
  assert.equal(needs[0].live, true);
  assert.equal(needs[0].liveKind, 'ops');
  assert.equal(needs[0].rawId, 'abc');
  assert.match(needs[0].meta, /Project One/);
  assert.match(needs[0].meta, /credential github/);
  assert.equal(needs[1].liveKind, 'memory');
  assert.equal(needs[1].meta, 'lab · net');

  // Today: schedules inside the next 24 h only, paused and watch kinds left out, sorted by time.
  const now = Date.parse('2026-12-18T12:00:00Z');
  const iso = (ms) => new Date(now + ms).toISOString();
  const today = buildToday({
    upcoming: { items: [{ title: 'Dentist', kind: 'event', dueMs: now + 3 * 3600_000, uid: 'u1' }, { title: '' }] },
    schedules: [
      { id: 's1', name: 'Soon', nextRunAt: iso(3600_000), when: 'hourly', prompt: 'x' },
      { id: 's2', name: 'Too far', nextRunAt: iso(30 * 3600_000) },
      { id: 's3', name: 'Paused', nextRunAt: iso(3600_000), paused: true },
      { id: 's4', name: 'Watch', nextRunAt: iso(3600_000), kind: 'http' },
      { id: 's5', name: 'Long gone', nextRunAt: iso(-3 * 3600_000) },
    ],
    now,
  });
  assert.deepEqual(today.map((r) => r.title), ['Soon', 'Dentist']);
  assert.equal(buildToday({}).length, 0);

  assert.deepEqual(buildRunning(null), []);
  assert.equal(buildRunning([{ title: 'Job', agent: 'claude', project: 'p', of: 4, done: 1 }, { agent: 'x' }])[0].sub, 'claude · p · 1 of 4');

  // The summary line states only what loaded.
  assert.equal(summaryLine({}), 'Loading…');
  assert.equal(summaryLine({ needsReady: true, needs: 0, runningReady: true, running: 0, lab: calm }), 'All clear · nothing building · Lab calm');
  assert.equal(summaryLine({ needsReady: true, needsPartial: true, needs: 0 }), 'Nothing waiting (one source not checked)');
  assert.equal(summaryLine({ needsReady: true, needs: 1, runningReady: true, running: 2, lab: bad }), '1 needs you · 2 running · Lab needs a look');
  assert.equal(summaryLine({ needsReady: true, needs: 3 }), '3 need you');
});

test('Ambient quota helpers: Home meters, Settings engine lines and the routing sentence', async () => {
  const { untilText, quotaMeters, describeLab } = await import('../web/ui/ambient/live-home.js');
  const { engineQuotaLine } = await import('../web/ui/ambient/live-settings.js');
  const { routeLineText } = await import('../web/ui/ambient/live-route.js');
  const now = Date.parse('2026-12-18T12:00:00Z');
  const at = (ms) => new Date(now + ms).toISOString();

  assert.equal(untilText(at(-1000), now), '');
  assert.equal(untilText('nonsense', now), '');
  assert.equal(untilText(at(20 * 60_000), now), '20 min');
  assert.equal(untilText(at(3 * 3600_000 + 5 * 60_000), now), '3 h 5 min');
  assert.equal(untilText(at(31 * 3600_000), now), '31 h');
  assert.equal(untilText(at(5 * 24 * 3600_000), now), '5 days');

  // One meter per live window; a window already reset, a quiet third-party bucket and a missing reading are handled.
  const q = quotaMeters({
    clis: [
      { id: 'claude', label: 'Claude Code', plan: 'Pro', windows: [
        { kind: '5h', label: '5-hour', percent: 1, resetsAt: at(4 * 3600_000) },
        { kind: 'weekly', label: 'weekly', percent: 92, resetsAt: at(50 * 3600_000) },
        { kind: 'old', label: 'old', percent: 99, resetsAt: at(-60_000) },
      ] },
      { id: 'agy', label: 'Antigravity', plan: 'Pro', windows: [
        { kind: 'weekly', label: 'weekly', percent: 99.9, resetsAt: at(31 * 3600_000) },
        { kind: 'weekly-3p', label: '3P weekly', percent: 0, resetsAt: at(31 * 3600_000) },
      ] },
      { id: 'mystery', label: 'Mystery CLI', windows: [] },
    ],
  }, now);
  assert.deepEqual(q.meters.map((m) => [m.id, m.val]), [
    ['quota-claude-5h', '1%'], ['quota-claude-weekly', '92%'], ['quota-agy-weekly', '100%'], ['quota-mystery', 'n/a'],
  ]);
  assert.match(q.meters[1].detail, /prefers another engine/);
  assert.match(q.meters[2].detail, /resets in 31 h.*skips it until then/);
  assert.match(q.meters[3].detail, /assumes about half/);
  assert.deepEqual(q.attention, ['Claude Code weekly at 92%', 'Antigravity weekly at 100%']);
  assert.deepEqual(quotaMeters(null, now), { meters: [], attention: [] });

  // The Lab card carries them, plus a paused engine; without readings it is exactly what it was.
  const lab = { engines: [{ id: 'agy', label: 'Antigravity', enabled: true, ready: true, cooldownRemainingMs: 30 * 60_000 }] };
  const withQuota = describeLab(lab, { clis: [{ id: 'agy', label: 'Antigravity', windows: [{ kind: 'weekly', label: 'weekly', percent: 50, resetsAt: at(3600_000) }] }] }, now);
  assert.ok(withQuota.meters.some((m) => m.id === 'quota-agy-weekly'));
  assert.ok(withQuota.attention.includes('Antigravity paused after a limit (back in 30 min)'));
  assert.equal(withQuota.calm, false);
  assert.deepEqual(describeLab(lab, null, now).meters.map((m) => m.id), ['engines']);

  // Settings > Engines: what Auto routing thinks of each cloud engine, in words.
  const cloud = { id: 'agy', tier: 'frontier' };
  const win = (percent, extra = {}) => ({ known: true, spentPct: percent, exhausted: percent >= 99, hot: percent >= 90, worstWindow: { label: 'weekly', percent, resetsAt: at(31 * 3600_000) }, ...extra });
  assert.equal(engineQuotaLine({ id: 'opencode', tier: 'local' }, { quota: win(100) }, now), null);
  assert.deepEqual(engineQuotaLine(cloud, { cooldownRemainingMs: 20 * 60_000, quota: win(10) }, now), {
    text: 'Paused after hitting a limit, back in 20 min. Auto routing skips it until then.', short: 'paused, back in 20 min', tone: 'need',
  });
  assert.match(engineQuotaLine(cloud, { cooldownRemainingMs: 0, quota: win(100) }, now).text, /weekly window 100% used, resets in 31 h\. Auto routing skips it until it resets/);
  assert.equal(engineQuotaLine(cloud, { cooldownRemainingMs: 0, quota: win(100) }, now).short, 'weekly 100% used, Auto skips it');
  assert.equal(engineQuotaLine(cloud, { quota: win(94) }, now).short, 'weekly 94% used, Auto avoids it');
  assert.deepEqual(engineQuotaLine(cloud, { quota: win(40) }, now).tone, '');
  assert.match(engineQuotaLine(cloud, { quota: { known: false } }, now).text, /assumes about half/);
  assert.equal(engineQuotaLine(cloud, undefined, now).short, '');

  // The line in the transcript: words only, never a reason code.
  assert.equal(routeLineText({ routeNotice: 'Antigravity hit its usage limit, so Claude Code is taking over.', notice: 'x' }), 'Antigravity hit its usage limit, so Claude Code is taking over.');
  assert.equal(routeLineText({ notice: 'claude (auto_quota_headroom)' }), '');
  assert.equal(routeLineText({ notice: 'Frontier plans exhausted (Claude Code weekly 100%) — using OpenCode.' }), 'Frontier plans exhausted (Claude Code weekly 100%) — using OpenCode.');
  assert.equal(routeLineText({}), '');
  assert.equal(routeLineText(), '');
});

test('Ambient live-workbench helpers: settings parse, hosts, previews, GenOffice tabs, frame specs and clipping', () => {
  // /ui-config.js is a script, not JSON. Only the three fields the Workbench needs are kept, and the money URL must be http(s).
  const text = 'window.NEON_UI = {"writing":true,"office":false,"boardUrl":"","moneyMattersUrl":"https://money.example/app","rentalUrl":"","cad":false};\n';
  assert.deepEqual(parseUiConfig(text), { writing: true, office: false, moneyMattersUrl: 'https://money.example/app' });
  assert.equal(parseUiConfig('window.NEON_UI = {"moneyMattersUrl":"javascript:alert(1)"};').moneyMattersUrl, '');
  assert.equal(parseUiConfig('<html>not it</html>'), null);
  assert.equal(parseUiConfig('window.NEON_UI = {broken'), null);
  assert.equal(parseUiConfig(undefined), null);
  assert.equal(safeHttpUrl('data:text/html,hi'), '');
  assert.equal(safeHttpUrl('  '), '');
  assert.equal(safeHttpUrl('http://host.example'), 'http://host.example/');

  // Terminals: Main first, then every project once (a project called main is not listed twice).
  assert.deepEqual(terminalHosts([{ id: 'a', name: 'Alpha' }, { id: 'main' }, { name: 'no id' }]).map((x) => `${x.key}:${x.label}`), ['main:Main', 'a:Alpha']);
  assert.deepEqual(terminalHosts(null).map((x) => x.key), ['main']);

  // Previews: only projects with a preview address.
  assert.deepEqual(previewTargets([{ id: 'a', name: 'A', previewUrl: ' http://x ' }, { id: 'b', previewUrl: '' }, { id: 'c' }]).map((x) => x.key), ['a']);
  assert.deepEqual(previewTargets([{ id: 'a', previewUrl: 'http://x', previewDirect: true }, { id: 'b', previewUrl: 'http://y' }, { id: 'c', previewUrl: 'http://z', previewDirect: 'yes' }]).map((x) => x.direct), [true, false, false]);

  // GenOffice: tabs appear only for what is set up.
  assert.deepEqual(genOfficeTabs({}), []);
  assert.deepEqual(genOfficeTabs({ writing: true }).map((t) => t.id), ['write', 'grade']);
  assert.deepEqual(genOfficeTabs({ writing: true, office: true }).map((t) => t.id), ['write', 'grade', 'docs']);
  assert.deepEqual(genOfficeTabs({ office: true }).map((t) => t.id), ['docs']);

  // Frame specs: stable keys (the frame is reused across renders), project ids are escaped, previews are sandboxed.
  const term = frameSpec('terminal', { key: 'my proj', label: 'My proj' });
  assert.equal(term.key, 'term:my proj');
  assert.equal(term.src, '/term/my%20proj/');
  const pv = frameSpec('preview', { key: 'a' });
  assert.equal(pv.src, '/preview/a/');
  assert.match(pv.sandbox, /allow-scripts/);
  assert.doesNotMatch(pv.sandbox, /allow-top-navigation/);
  assert.match(pv.reloadSrc(), /^\/preview\/a\/\?_pv=\d+$/);
  // Frame directly: the frame loads the address itself and the Open link goes there too; a bad address falls back to the proxy.
  const direct = frameSpec('preview', { key: 'a', url: 'https://dev.example/app', direct: true });
  assert.equal(direct.key, 'preview:a');
  assert.equal(direct.src, 'https://dev.example/app');
  assert.equal(direct.open, 'https://dev.example/app');
  assert.equal(direct.reloadSrc(), 'https://dev.example/app');
  assert.match(direct.sandbox, /allow-scripts/);
  assert.doesNotMatch(direct.sandbox, /allow-top-navigation/);
  assert.equal(frameSpec('preview', { key: 'a', url: 'https://dev.example/app' }).src, '/preview/a/');
  assert.equal(frameSpec('preview', { key: 'a', url: 'javascript:alert(1)', direct: true }).src, '/preview/a/');
  assert.equal(frameSpec('preview', { key: 'a', url: '', direct: true }).src, '/preview/a/');
  assert.equal(frameSpec('wb', { id: 'grade' }).src, '/wb/#ws=grade');
  assert.equal(frameSpec('wb', { id: 'write' }).src, '/wb/');
  assert.equal(frameSpec('money', { url: 'https://m.example/' }).src, 'https://m.example/');
  assert.equal(frameSpec('nope'), null);
  assert.ok(MOCKUP_FILES.length >= 1 && MOCKUP_FILES.every((m) => /^[\w.-]+\.html$/.test(m.file)));

  // Clipping: a frame is cut to the visible part of its scrolling parents, and vanishes when none of it shows.
  const slot = { left: 100, top: 100, right: 500, bottom: 400 };
  assert.deepEqual(clipInset(slot, []), { empty: false, top: 0, right: 0, bottom: 0, left: 0 });
  assert.deepEqual(clipInset(slot, [{ left: 0, top: 0, right: 1000, bottom: 300 }]), { empty: false, top: 0, right: 0, bottom: 100, left: 0 });
  assert.deepEqual(clipInset(slot, [{ left: 150, top: 120, right: 450, bottom: 1000 }]), { empty: false, top: 20, right: 50, bottom: 0, left: 50 });
  assert.equal(clipInset(slot, [{ left: 0, top: 0, right: 1000, bottom: 100 }]).empty, true);
  assert.equal(clipInset(slot, [{ left: 600, top: 0, right: 900, bottom: 900 }]).empty, true);
});

test('Ambient live-home goals come from project plans: building first, done left out, steps counted', () => {
  assert.deepEqual(buildGoals(null), []);
  const goals = buildGoals([
    { id: 'a', name: 'Alpha', planSummary: { title: 'Old plan', status: 'done', stepsDone: 3, stepsTotal: 3 } },
    { id: 'b', name: 'Beta', planSummary: { title: 'Draft one', status: 'draft', stepsDone: 0, stepsTotal: 4, updatedAt: '2026-12-17T10:00:00Z' } },
    { id: 'c', name: 'Gamma', planSummary: { title: 'Ship it', status: 'building', stepsDone: 1, stepsTotal: 3, openQuestions: 2, updatedAt: '2026-12-16T10:00:00Z' } },
    { id: 'd', name: 'Delta', planSummary: null },
    { id: 'e', name: 'Eps', planSummary: { title: 'Empty', status: 'building', stepsDone: 0, stepsTotal: 0, updatedAt: '2026-12-18T10:00:00Z' } },
  ]);
  assert.deepEqual(goals.map((g) => g.title), ['Empty', 'Ship it', 'Draft one']);
  const ship = goals.find((g) => g.title === 'Ship it');
  assert.equal(ship.pct, 33);
  assert.equal(ship.sub, 'Gamma · 1 of 3 steps · 2 open questions');
  assert.equal(goals.find((g) => g.title === 'Empty').sub, 'Eps · no steps yet');
  assert.equal(goals.find((g) => g.title === 'Empty').pct, 0);
  // A step count that is out of range cannot push the bar past 100.
  assert.equal(buildGoals([{ id: 'x', name: 'X', planSummary: { title: 'Odd', status: 'building', stepsDone: 9, stepsTotal: 3 } }])[0].pct, 100);
  // The list is capped.
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, planSummary: { title: `T${i}`, status: 'building', stepsDone: 0, stepsTotal: 1 } }));
  assert.equal(buildGoals(many).length, 8);
});

test('Ambient live-links maps classic hash routes onto Ambient pages and ignores everything else', () => {
  assert.deepEqual(classicHashTarget('#/home'), { page: 'home' });
  assert.deepEqual(classicHashTarget('#/chat'), { page: 'chat' });
  assert.deepEqual(classicHashTarget('#/projects'), { page: 'projects' });
  assert.deepEqual(classicHashTarget('#/projects?p=neon'), { page: 'projects', project: 'neon' });
  assert.deepEqual(classicHashTarget('#/Projects?p=my.proj_2-b'), { page: 'projects', project: 'my.proj_2-b' });
  assert.deepEqual(classicHashTarget('#/plans'), { page: 'projects' });
  assert.deepEqual(classicHashTarget('#/code'), { page: 'projects' }, 'the retired Job Board lands on Projects');
  assert.deepEqual(classicHashTarget('#/write?doc=a&ws=grade'), { page: 'workbench', tool: 'genoffice' });
  assert.deepEqual(classicHashTarget('#/office'), { page: 'workbench', tool: 'genoffice' });
  assert.deepEqual(classicHashTarget('#/money'), { page: 'workbench', tool: 'money' });
  assert.deepEqual(classicHashTarget('#/coding'), { page: 'workbench', tool: 'terminal' });
  assert.deepEqual(classicHashTarget('#/mockup'), { page: 'workbench', tool: 'mockups' });
  // a project id that could break out of a selector or path is dropped, the page still opens
  assert.deepEqual(classicHashTarget('#/projects?p=../etc'), { page: 'projects' });
  assert.deepEqual(classicHashTarget('#/projects?p=' + 'a'.repeat(81)), { page: 'projects' });
  for (const bad of ['', '#', '#/', '#/nope', '#chat', '#/chat/extra', null, undefined, '#/__proto__', '#/constructor']) {
    assert.equal(classicHashTarget(bad), null, `${String(bad)} should not match`);
  }
});
