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
  pctOf, describeLab, buildNeeds, buildToday, buildRunning, summaryLine,
} from '../web/ui/ambient/live-home.js';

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

test('opt-in /ambient route serves live Ambient UI while / keeps classic shell and /mockups stays sandbox', async () => {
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
    const liveProjectsJs = await fetch(`${base}/ambient/live-projects.js`);
    assert.equal(liveProjectsJs.status, 200);
    const liveSettingsJs = await fetch(`${base}/ambient/live-settings.js`);
    assert.equal(liveSettingsJs.status, 200);
    const liveHomeJs = await fetch(`${base}/ambient/live-home.js`);
    assert.equal(liveHomeJs.status, 200);
    const liveCss = await fetch(`${base}/ambient/live.css`);
    assert.equal(liveCss.status, 200);

    // Classic shell at / remains untouched
    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
    const rootHtml = await rootRes.text();
    assert.doesNotMatch(rootHtml, /NEON_AMBIENT_LIVE/);
    assert.match(rootHtml, /\/v1-controls\.js/);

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
