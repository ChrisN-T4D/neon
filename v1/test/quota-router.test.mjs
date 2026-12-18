import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR } from '../src/config.mjs';
import { EngineRegistry } from '../src/engines/registry.mjs';
import { EngineRouter } from '../src/engines/router.mjs';
import { McpResolver } from '../src/mcp/resolver.mjs';
import { SessionManager } from '../src/sessions/manager.mjs';
import { createClaudeRunner } from '../src/engines/claude.mjs';
import { createNeonApp } from '../src/server.mjs';
import { createQuotaCollector, isQuotaError, parseQuotaReset, relevantQuotaWindows } from '../src/lab/quotas.mjs';

function mkTempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-quota-router-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data };
}

function fakeQuotaCollector(windowsByEngine, { onRefresh = null } = {}) {
  let state = { ...windowsByEngine };
  return {
    getCached(id) {
      const windows = state[id];
      if (!windows) return null;
      return { at: Date.now(), backoffUntil: 0, plan: 'Subscription', windows, note: null };
    },
    isFresh(id) {
      return Array.isArray(state[id]) && state[id].length > 0;
    },
    snapshot() {
      return Object.fromEntries(
        Object.entries(state).map(([id, windows]) => [id, { at: Date.now(), plan: 'Subscription', windows, note: null }]),
      );
    },
    async refresh(engines) {
      if (onRefresh) state = { ...state, ...(await onRefresh(engines)) };
      return this.snapshot();
    },
    async collectAll(engines = []) {
      const cloud = engines.filter((e) => e.tier !== 'local' && e.enabled !== false);
      return {
        clis: cloud.map((e) => ({
          id: e.id,
          label: e.label,
          plan: 'Subscription',
          note: null,
          installs: [{ where: 'host', version: 'installed', reachable: true }],
          windows: state[e.id] || [],
        })),
      };
    },
  };
}

test('isQuotaError and parseQuotaReset handle Claude weekly limit messages accurately', () => {
  const msg = "You've hit your weekly limit · resets Dec 11, 3am (America/Chicago)";
  assert.equal(isQuotaError(msg), true);
  assert.equal(isQuotaError('You have hit your 5-hour limit'), true);
  assert.equal(isQuotaError('429 RESOURCE_EXHAUSTED'), true);
  assert.equal(isQuotaError('Compaction summary reached the output token limit'), false);
  assert.equal(isQuotaError('ENOENT: no such file'), false);

  const now = Date.parse('2026-12-10T04:19:55Z'); // Dec 9 22:19 CST
  const parsed = parseQuotaReset(msg, now, { tz: 'America/Chicago' });
  assert.equal(parsed.scope, 'weekly');
  // Dec 11, 3:00 AM America/Chicago (CST = UTC-6) => 2026-12-11T09:00:00Z
  assert.equal(new Date(parsed.until).toISOString(), '2026-12-11T09:00:00.000Z');
});

test('relevantQuotaWindows ignores expired windows and separates Antigravity 3P buckets', () => {
  const now = Date.parse('2026-12-10T04:24:00Z');
  const agyWindows = [
    { kind: '5h', label: '5h', percent: 19.2, resetsAt: '2026-12-10T05:00:00Z' },
    { kind: 'weekly', label: 'week', percent: 86.2, resetsAt: '2026-12-12T23:20:00Z' },
    { kind: '5h-3p', label: '5h · 3P', percent: 100, resetsAt: '2026-12-10T05:00:00Z' },
    { kind: 'weekly-3p', label: 'week · 3P', percent: 100, resetsAt: '2026-12-12T23:20:00Z' },
  ];
  const gemini = relevantQuotaWindows('agy', agyWindows, { now });
  assert.deepEqual(gemini.map((w) => w.kind), ['5h', 'weekly']);

  const claudeExpired = [
    { kind: 'weekly', label: 'week', percent: 100, resetsAt: '2026-12-10T04:00:00Z' },
    { kind: '5h', label: '5h', percent: 12, resetsAt: '2026-12-10T08:00:00Z' },
  ];
  const activeClaude = relevantQuotaWindows('claude', claudeExpired, { now });
  assert.deepEqual(activeClaude.map((w) => w.kind), ['5h']);
});

test('EngineRouter avoids exhausted Claude, routes by headroom, respects stickiness, and falls back to local when all plans are exhausted', () => {
  const { dir, cfg } = mkTempConfig();
  const now = Date.parse('2026-12-10T04:24:00Z');
  const future = '2026-12-11T09:00:00Z';

  try {
    const reg = new EngineRegistry({ configDir: cfg });

    // 1. Claude weekly 100%, Agy weekly 86.2% -> must pick agy instead of defaulting to claude
    const r1 = new EngineRouter({
      registry: reg,
      defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' },
      nowFn: () => now,
      quotaCollector: fakeQuotaCollector({
        claude: [
          { kind: '5h', label: '5h', percent: 0, resetsAt: null },
          { kind: 'weekly', label: 'week', percent: 100, resetsAt: future },
        ],
        agy: [
          { kind: '5h', label: '5h', percent: 19.2, resetsAt: future },
          { kind: 'weekly', label: 'week', percent: 86.2, resetsAt: future },
        ],
      }),
    });
    const pick1 = r1.pick({
      page: 'chat',
      prompt: "No build needing to settle. Right now I'm just brainstorming. So if you had to group these into 3 tiers of lengths, how should we determine what unit of height to make the drawer in the storage?",
    });
    assert.equal(pick1.engineId, 'agy');
    assert.equal(pick1.reason, 'auto_quota_avoided');
    assert.match(pick1.notice || '', /Claude Code.*100%.*Antigravity/);

    // 2. Both healthy, Agy has much more headroom (20% vs Claude 75%) -> picks agy even when lastEngine was claude
    const r2 = new EngineRouter({
      registry: reg,
      defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' },
      nowFn: () => now,
      quotaCollector: fakeQuotaCollector({
        claude: [{ kind: '5h', label: '5h', percent: 75, resetsAt: future }],
        agy: [{ kind: 'weekly', label: 'week', percent: 20, resetsAt: future }],
      }),
    });
    const pick2 = r2.pick({ page: 'projects', prompt: 'architect the new router', lastEngine: 'claude' });
    assert.equal(pick2.engineId, 'agy');
    assert.equal(pick2.reason, 'auto_quota_headroom');

    // 3. Headroom close (Claude 30% vs Agy 35%), lastEngine is agy -> stays sticky on agy
    const r3 = new EngineRouter({
      registry: reg,
      defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' },
      nowFn: () => now,
      quotaCollector: fakeQuotaCollector({
        claude: [{ kind: 'weekly', label: 'week', percent: 30, resetsAt: future }],
        agy: [{ kind: 'weekly', label: 'week', percent: 35, resetsAt: future }],
      }),
    });
    const pick3 = r3.pick({ page: 'projects', prompt: 'design the plan', lastEngine: 'agy' });
    assert.equal(pick3.engineId, 'agy');
    assert.equal(pick3.reason, 'auto_quota_sticky');

    // 4. Both frontier plans exhausted (>= 99%) -> falls back to local opencode
    const r4 = new EngineRouter({
      registry: reg,
      defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' },
      nowFn: () => now,
      quotaCollector: fakeQuotaCollector({
        claude: [{ kind: 'weekly', label: 'week', percent: 100, resetsAt: future }],
        agy: [{ kind: 'weekly', label: 'week', percent: 99, resetsAt: future }],
      }),
    });
    const pick4 = r4.pick({ page: 'projects', prompt: 'refactor the architecture' });
    assert.equal(pick4.engineId, 'opencode');
    assert.equal(pick4.reason, 'fallback_local_quota_exhausted');

    // 5. Signed-out Claude is skipped in auto mode
    reg.status.claude = { id: 'claude', installed: true, auth: { loggedIn: false }, ready: false };
    reg.status.agy = { id: 'agy', installed: true, auth: null, ready: true };
    const r5 = new EngineRouter({
      registry: reg,
      defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' },
      nowFn: () => now,
    });
    assert.equal(r5.pick({ page: 'projects', prompt: 'architect the system' }).engineId, 'agy');
    // Manual pick still honored
    assert.equal(r5.pick({ requested: 'claude', page: 'projects', prompt: 'architect' }).engineId, 'claude');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude runner flags weekly limit errors as rateLimited without emitting error text as normal text_delta', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-claude-rl-'));
  const fakeBin = path.join(dir, 'fake-claude.mjs');
  fs.writeFileSync(
    fakeBin,
    `#!/usr/bin/env node
process.stdin.resume();
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sid-1' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'result', is_error: true, session_id: 'sid-1', result: "You've hit your weekly limit · resets Dec 11, 3am (America/Chicago)" }) + '\\n');
process.exit(0);
`,
    { mode: 0o755 },
  );

  try {
    const runner = createClaudeRunner({ id: 'claude', label: 'Claude Code', bin: fakeBin, tier: 'frontier' });
    const handle = runner.start({ prompt: 'brainstorm architecture', cwd: dir });
    const events = [];
    for await (const ev of handle.events) events.push(ev);

    const errEv = events.find((e) => e.type === 'error');
    assert.ok(errEv, 'expected error event');
    assert.equal(errEv.rateLimited, true);
    assert.match(errEv.message, /weekly limit/i);
    assert.equal(events.some((e) => e.type === 'text_delta'), false, 'should not stream error text as assistant text_delta');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionManager refreshes quotas before auto-routing and fails over on mid-flight weekly limit errors', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const future = new Date(Date.now() + 24 * 3600_000).toISOString();

  try {
    const reg = new EngineRegistry({ configDir: cfg });
    const mcpResolver = new McpResolver({ configDir: cfg });
    const called = [];

    // Stub runners: claude hits weekly limit if called; agy succeeds cleanly
    reg.createRunner = (id) => ({
      id,
      label: id === 'claude' ? 'Claude Code' : id === 'agy' ? 'Antigravity' : 'OpenCode',
      tier: id === 'opencode' ? 'local' : 'frontier',
      supportsSteer: false,
      start() {
        called.push(id);
        async function* events() {
          if (id === 'claude') {
            yield { type: 'error', message: "You've hit your weekly limit · resets Dec 11, 3am (America/Chicago)", rateLimited: true };
            yield { type: 'done', threadId: 'c1', text: '', contextTokens: 0 };
          } else {
            yield { type: 'text_delta', text: `Answered by ${id}` };
            yield { type: 'done', threadId: `${id}-1`, text: `Answered by ${id}`, contextTokens: 100 };
          }
        }
        return { events: events(), steer: () => false, cancel: () => {} };
      },
    });

    // Part A: Cold quota cache refreshes on-demand before routing -> skips Claude completely!
    let refreshed = false;
    const collector = fakeQuotaCollector({}, {
      onRefresh: async () => {
        refreshed = true;
        return {
          claude: [{ kind: 'weekly', label: 'week', percent: 100, resetsAt: future }],
          agy: [{ kind: 'weekly', label: 'week', percent: 45, resetsAt: future }],
        };
      },
    });
    const routerA = new EngineRouter({ registry: reg, defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' }, quotaCollector: collector });
    const sessA = new SessionManager({ scopeId: 'main', dir: path.join(data, 'sess-a'), registry: reg, router: routerA, mcpResolver });
    const resA = await sessA.send('Please help me brainstorm and design the new storage architecture for the workshop.');
    assert.equal(refreshed, true);
    assert.deepEqual(called, ['agy'], 'should never invoke exhausted Claude after quota refresh');
    assert.equal(resA.assistantEvent.engine, 'agy');

    // Part B: If quota data was unavailable and Claude hits weekly limit mid-flight, failover switches to Agy and cools Claude down
    called.length = 0;
    const routerB = new EngineRouter({ registry: reg, defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' } });
    const sessB = new SessionManager({ scopeId: 'main', dir: path.join(data, 'sess-b'), registry: reg, router: routerB, mcpResolver });
    const resB = await sessB.send('Please help me brainstorm and design the new storage architecture for the workshop.');
    assert.deepEqual(called, ['claude', 'agy']);
    assert.equal(resB.assistantEvent.engine, 'agy');
    assert.match(resB.assistantEvent.text, /Answered by agy/);
    // Subsequent turn skips cooled-down Claude immediately
    assert.equal(routerB.isAvailable('claude'), false);
    assert.equal(routerB.pick({ page: 'projects', prompt: 'architect something' }).engineId, 'agy');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createNeonApp shares quotaCollector between EngineRouter and /chat/state instead of defaulting to claude', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const future = new Date(Date.now() + 24 * 3600_000).toISOString();
  const collector = fakeQuotaCollector({
    claude: [{ kind: 'weekly', label: 'week', percent: 100, resetsAt: future }],
    agy: [{ kind: 'weekly', label: 'week', percent: 35, resetsAt: future }],
  });

  const app = createNeonApp({
    configDir: cfg,
    dataDir: data,
    port: 0,
    host: '127.0.0.1',
    oidc: null,
    quotaCollector: collector,
    quotaPollMs: 0,
  });
  await app.start();
  // Ensure test engines appear ready regardless of host CLI auth state
  for (const id of ['claude', 'agy', 'opencode']) {
    if (app.registry.status[id]) app.registry.status[id].ready = true;
    if (app.registry.status[id]) app.registry.status[id].installed = true;
    if (app.registry.status[id]) app.registry.status[id].auth = null;
  }
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const state = await fetch(`${base}/chat/state`).then((r) => r.json());
    assert.equal(state.runner, 'agy', '/chat/state auto runner should reflect quota-aware pick (agy), not hardcoded claude');

    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    const claudeRouter = health.router.find((r) => r.id === 'claude');
    assert.equal(claudeRouter.quota.exhausted, true);
    assert.equal(claudeRouter.quota.spentPct, 100);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createQuotaCollector deduplicates concurrent refreshes and exposes cached snapshot', async () => {
  let agyCalls = 0;
  const collector = createQuotaCollector({
    claudeCredsPath: '/nonexistent-test-creds.json',
    execImpl: async () => {
      agyCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return {
        stdout: JSON.stringify({
          command: {
            data: {
              groups: [{
                name: 'Gemini Models',
                buckets: [{ window: 'weekly', remaining_fraction: 0.7, reset_time: '2026-12-15T00:00:00Z' }],
              }],
            },
          },
        }),
      };
    },
  });

  const engines = [{ id: 'agy', label: 'Antigravity', tier: 'frontier', enabled: true, ready: true }];
  await Promise.all([collector.refresh(engines), collector.refresh(engines)]);
  assert.equal(agyCalls, 1, 'concurrent refresh calls should share one in-flight execution');
  assert.equal(collector.getCached('agy').windows[0].percent, 30);
  assert.equal(collector.isFresh('agy'), true);
});

test('EngineRouter honors a manual pick but says when that engine is cooling down, nearly out or used up', () => {
  const { dir, cfg } = mkTempConfig();
  const now = Date.parse('2026-12-10T04:24:00Z');
  const future = '2026-12-11T09:00:00Z';
  const mk = (windowsByEngine) => new EngineRouter({
    registry: new EngineRegistry({ configDir: cfg }),
    defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' },
    nowFn: () => now,
    quotaCollector: fakeQuotaCollector(windowsByEngine),
  });

  try {
    // Healthy plan: no notice at all.
    const healthy = mk({ agy: [{ kind: 'weekly', label: 'week', percent: 40, resetsAt: future }] });
    const ok = healthy.pick({ requested: 'agy', page: 'projects', prompt: 'implement it' });
    assert.deepEqual([ok.engineId, ok.reason, ok.notice], ['agy', 'manual', undefined]);

    // Close to the limit: still agy, with a heads-up.
    const hot = mk({ agy: [{ kind: 'weekly', label: 'week', percent: 95, resetsAt: future }] })
      .pick({ requested: 'agy', page: 'projects', prompt: 'implement it' });
    assert.equal(hot.engineId, 'agy');
    assert.match(hot.notice, /Antigravity week at 95%: close to its limit/);

    // Used up: still honored, and the notice says the turn switches if the limit stops it.
    const spent = mk({ agy: [{ kind: 'weekly', label: 'week', percent: 100, resetsAt: future }] })
      .pick({ requested: 'agy', page: 'projects', prompt: 'implement it' });
    assert.equal(spent.engineId, 'agy');
    assert.match(spent.notice, /week at 100%.*used up.*switches to another engine/);

    // Cooling down after a limit.
    const cooling = mk({});
    cooling.markRateLimited('agy', 'Individual quota reached. Resets in 2h.');
    const paused = cooling.pick({ requested: 'agy', page: 'projects', prompt: 'implement it' });
    assert.equal(paused.engineId, 'agy');
    assert.match(paused.notice, /paused for about \d+ min/);

    // A local engine never gets one, and private turns still go local.
    assert.equal(mk({}).pick({ requested: 'opencode', page: 'projects', prompt: 'x' }).notice, undefined);
    assert.equal(mk({ agy: [{ kind: 'weekly', label: 'week', percent: 100, resetsAt: future }] })
      .pick({ requested: 'agy', page: 'projects', prompt: 'x', localOnly: true }).engineId, 'opencode');

    // Auto with only a hot engine left says so instead of choosing it silently.
    const onlyHot = mk({
      claude: [{ kind: 'weekly', label: 'week', percent: 100, resetsAt: future }],
      agy: [{ kind: 'weekly', label: 'week', percent: 97, resetsAt: future }],
    }).pick({ page: 'projects', prompt: 'architect the new router' });
    assert.equal(onlyHot.engineId, 'agy');
    assert.match(onlyHot.notice, /Claude Code week at 100%.*using Antigravity/);
    const hotAlone = mk({
      claude: [{ kind: 'weekly', label: 'week', percent: 95, resetsAt: future }],
      agy: [{ kind: 'weekly', label: 'week', percent: 100, resetsAt: future }],
    }).pick({ page: 'projects', prompt: 'architect the new router' });
    assert.match(hotAlone.notice || '', /close to its limit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionManager fails over from a hand-picked cloud engine, tells the next engine, records the route, and never leaves a private turn', async () => {
  const { dir, cfg, data } = mkTempConfig();

  try {
    const reg = new EngineRegistry({ configDir: cfg });
    const mcpResolver = new McpResolver({ configDir: cfg });
    const prompts = [];
    const called = [];
    reg.createRunner = (id) => ({
      id,
      label: id,
      tier: id === 'opencode' ? 'local' : 'frontier',
      supportsSteer: false,
      start({ prompt }) {
        called.push(id);
        prompts.push({ id, prompt });
        async function* events() {
          if (id === 'agy') {
            yield { type: 'error', message: 'Individual quota reached. Resets in 31h59m24s.', rateLimited: true };
            yield { type: 'done', threadId: 'a1', text: '', contextTokens: 0 };
          } else {
            yield { type: 'text_delta', text: `Answered by ${id}` };
            yield { type: 'done', threadId: `${id}-1`, text: `Answered by ${id}`, contextTokens: 100 };
          }
        }
        return { events: events(), steer: () => false, cancel: () => {} };
      },
    });
    const router = new EngineRouter({ registry: reg, defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' } });
    const sess = new SessionManager({ scopeId: 'main', dir: path.join(data, 'manual'), registry: reg, router, mcpResolver });
    const seen = [];
    sess.on('stream', (ev) => seen.push(ev));

    const res = await sess.send('Please implement the banner change in the ambient UI.', { engine: 'agy' });
    assert.deepEqual(called, ['agy', 'claude'], 'the hand-picked engine ran out, so Claude took over');
    assert.equal(res.assistantEvent.engine, 'claude');
    assert.deepEqual(
      { requested: res.assistantEvent.route.requested, engineId: res.assistantEvent.route.engineId, reason: res.assistantEvent.route.reason, from: res.assistantEvent.route.failedOverFrom },
      { requested: 'agy', engineId: 'claude', reason: 'auto_failover', from: 'agy' },
    );
    assert.match(res.assistantEvent.route.notice, /Antigravity hit its usage limit, so Claude Code is taking over/);
    assert.match(prompts.find((p) => p.id === 'claude').prompt, /\[Handoff\] Antigravity ran out of usage partway.*git status/s);
    assert.doesNotMatch(prompts.find((p) => p.id === 'agy').prompt, /\[Handoff\]/);
    assert.ok(seen.some((ev) => ev.type === 'run_start' && ev.engineId === 'claude' && ev.reason === 'auto_failover' && /taking over/.test(ev.notice)));

    // A private (local-only) turn is never handed to a cloud engine, even when a cloud engine was asked for.
    called.length = 0;
    const priv = new SessionManager({ scopeId: 'main', dir: path.join(data, 'private'), registry: reg, router: new EngineRouter({ registry: reg, defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' } }), mcpResolver });
    priv.state.localOnly = true;
    const res2 = await priv.send('Summarize the private notes.', { engine: 'agy' });
    assert.deepEqual(called, ['opencode']);
    assert.equal(res2.assistantEvent.engine, 'opencode');
    assert.equal(res2.assistantEvent.route.reason, 'local_only');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
