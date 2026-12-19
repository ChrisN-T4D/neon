import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CONFIG_DIR } from '../src/config.mjs';
import { EngineRegistry } from '../src/engines/registry.mjs';
import { EngineRouter } from '../src/engines/router.mjs';
import { McpResolver } from '../src/mcp/resolver.mjs';
import { boundCatchUp, buildSystemPrompt } from '../src/sessions/budget.mjs';
import { EventStore } from '../src/sessions/store.mjs';
import { ProjectRegistry } from '../src/projects/registry.mjs';
import { getGitState } from '../src/projects/state.mjs';
import { JobManager } from '../src/projects/jobs.mjs';
import { createNeonApp } from '../src/server.mjs';

function mkTempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-test-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data };
}

test('EngineRouter routes local-only, voice, local grunt tasks, frontier complex work, and rate-limit failover', () => {
  const { dir, cfg } = mkTempConfig();
  try {
    const reg = new EngineRegistry({ configDir: cfg });
    const router = new EngineRouter({ registry: reg, defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' } });

    assert.equal(router.pick({ page: 'writing' }).engineId, 'opencode');
    assert.equal(router.pick({ page: 'chat', localOnly: true }).engineId, 'opencode');
    assert.equal(router.pick({ page: 'voice', prompt: 'turn off kitchen lights' }).engineId, 'opencode');

    // Grunt / quick tasks automatically route straight to local model (opencode)
    const gruntPick = router.pick({ page: 'projects', prompt: 'summarize the logs and fix typos in README' });
    assert.equal(gruntPick.engineId, 'opencode');
    assert.equal(gruntPick.reason, 'auto_local_grunt');

    const quickChat = router.pick({ page: 'chat', prompt: 'what port is memq on?' });
    assert.equal(quickChat.engineId, 'opencode');

    // Complex architecture / refactoring / debugging routes to Frontier
    assert.equal(router.pick({ page: 'projects', prompt: 'architect and refactor the session manager' }).engineId, 'claude');

    router.markRateLimited('claude');
    assert.equal(router.pick({ page: 'projects', prompt: 'architect and refactor the session manager' }).engineId, 'agy');

    router.markRateLimited('agy');
    assert.equal(router.pick({ page: 'projects', prompt: 'architect and refactor the session manager' }).engineId, 'opencode');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('McpResolver scopes MCP servers strictly by page and per-project config', () => {
  const { dir, cfg } = mkTempConfig();
  try {
    const resolver = new McpResolver({ configDir: cfg });

    const chatMcps = resolver.resolveFor({ page: 'chat', engineTier: 'frontier' });
    assert.ok(chatMcps.memory_read);
    assert.ok(chatMcps.memory_write);
    assert.ok(chatMcps.neon_core);
    assert.ok(chatMcps.phone);
    assert.equal(chatMcps.cadquery, undefined);

    const cadProjMcps = resolver.resolveFor({
      page: 'projects',
      project: { id: 'demo-cad', mcps: ['cadquery'] },
      engineTier: 'frontier',
    });
    assert.ok(cadProjMcps.cadquery);
    assert.ok(cadProjMcps.memory_read);
    assert.equal(cadProjMcps.phone, undefined);

    const demoProjMcps = resolver.resolveFor({
      page: 'projects',
      project: { id: 'demo-app', mcps: [] },
      engineTier: 'frontier',
    });
    assert.equal(demoProjMcps.cadquery, undefined);
    assert.ok(demoProjMcps.neon_core);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Session continuity: EventStore query + boundCatchUp + Plan-First vs Direct-Action prompts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-store-'));
  try {
    const store = new EventStore(tmp);
    for (let i = 1; i <= 15; i++) {
      store.append({ type: 'user', text: `User turn ${i} discussing ${i === 4 ? 'CadQuery bracket' : 'misc'}` });
      store.append({ type: 'assistant', engine: i % 2 ? 'claude' : 'agy', text: `Reply ${i}` });
    }

    const q = store.query({ query: 'CadQuery' });
    assert.equal(q.totalMatched, 1);
    assert.match(q.items[0].text, /CadQuery bracket/);

    const cu = boundCatchUp(store.readAll());
    assert.match(cu, /earlier messages omitted/);
    assert.match(cu, /User turn 15/);

    const planPrompt = buildSystemPrompt({ page: 'projects', mode: 'plan_first', engineTier: 'frontier' });
    assert.match(planPrompt, /PLAN FIRST/);
    assert.match(planPrompt, /local_worker/);

    const voicePrompt = buildSystemPrompt({ page: 'voice', mode: 'direct_action', engineTier: 'local' });
    assert.match(voicePrompt, /DIRECT ACTION/);
    assert.doesNotMatch(voicePrompt, /local_worker/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Branch-only Jobs run inside canonical repo, diff, and merge cleanly without side repos', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const repoDir = path.join(dir, 'sample-repo');
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'test@neon.local'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Neon Test'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'hello.txt'), 'v1\n');
  execFileSync('git', ['add', '.'], { cwd: repoDir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

  // Fake CLI runner script that edits hello.txt in place
  const fakeCli = path.join(dir, 'fake-cli.mjs');
  fs.writeFileSync(
    fakeCli,
    `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeFileSync('hello.txt', 'v2-from-job\\n');
console.log('Updated hello.txt cleanly.');
`,
    { mode: 0o755 }
  );

  try {
    const reg = new EngineRegistry({ configDir: cfg });
    reg.addEngine({ id: 'fake', label: 'Fake CLI', bin: fakeCli, driver: 'generic', tier: 'frontier' });
    const router = new EngineRouter({ registry: reg });
    const mcpResolver = new McpResolver({ configDir: cfg });
    const preg = new ProjectRegistry({ configDir: cfg });
    preg.add({ id: 'sample', name: 'Sample', path: repoDir });

    const jm = new JobManager({ dataDir: data, projectRegistry: preg, registry: reg, router, mcpResolver });
    const job = jm.start({ projectId: 'sample', title: 'Update hello', prompt: 'update hello', engine: 'fake' });

    // Wait for async fake job to finish
    await new Promise((resolve) => {
      const check = () => {
        const cur = jm.get('sample', job.id);
        if (cur.status !== 'running') return resolve();
        setTimeout(check, 50);
      };
      check();
    });

    const finished = jm.get('sample', job.id);
    assert.equal(finished.status, 'completed');
    assert.match(finished.branch, /^neon\/update-hello-/);
    assert.equal(getGitState(repoDir).branch, finished.branch);

    const diff = jm.diff('sample', job.id);
    assert.match(diff.diff, /v2-from-job/);

    const merged = jm.merge('sample', job.id);
    assert.equal(merged.status, 'merged');
    assert.equal(getGitState(repoDir).branch, 'main');
    assert.equal(fs.readFileSync(path.join(repoDir, 'hello.txt'), 'utf8'), 'v2-from-job\n');
    // Verify zero sibling directories created alongside repoDir
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('sample-repo')), ['sample-repo']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP Server serves UI, Projects API, and built-in /mcp/core tools/list', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const addr = app.server.address();
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // `/` is the Ambient UI; the classic shell (with the v1 controls script) stays at `/classic`.
    const uiRes = await fetch(`${base}/`);
    assert.equal(uiRes.status, 200);
    const ambientHtml = await uiRes.text();
    assert.match(ambientHtml, /<title>Neon<\/title>/);
    assert.match(ambientHtml, /NEON_AMBIENT_LIVE/);

    const classicRes = await fetch(`${base}/classic`);
    assert.equal(classicRes.status, 200);
    const html = await classicRes.text();
    assert.match(html, /<title>Neon<\/title>/);
    assert.match(html, /v1-controls\.js/);

    const settingsJs = await fetch(`${base}/settings.js`).then((r) => r.text());
    assert.match(settingsJs, /Neon 1\.0 Settings/);

    const me = await fetch(`${base}/auth/me`).then((r) => r.json());
    assert.equal(me.user, 'owner');

    const home = await fetch(`${base}/home`).then((r) => r.json());
    assert.ok(Array.isArray(home.devices));
    assert.ok(Array.isArray(home.watches));
    assert.ok(Array.isArray(home.slots));

    const chatState = await fetch(`${base}/chat/state`).then((r) => r.json());
    assert.equal(chatState.session, 'main');
    assert.ok(Array.isArray(chatState.runners));

    const logoRes = await fetch(`${base}/neon/logo.png`);
    assert.equal(logoRes.status, 200);

    const labRes = await fetch(`${base}/api/lab`);
    assert.equal(labRes.status, 200);
    const labData = await labRes.json();
    assert.ok(labData.host?.hostname);
    assert.ok(Array.isArray(labData.services));

    const addProj = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'demo-app', name: 'Demo App', path: dir }),
    });
    assert.equal(addProj.status, 201);

    const projRes = await fetch(`${base}/api/projects`);
    assert.equal(projRes.status, 200);
    const projData = await projRes.json();
    const pids = projData.projects.map((p) => p.id);
    assert.ok(pids.includes('demo-app'));

    const termHtml = await fetch(`${base}/term/neon/`).then((r) => r.text());
    assert.match(termHtml, /Swipe-type or dictate command/);

    // Verify fresh session load works cleanly without ENOENT
    const sessRes = await fetch(`${base}/api/sessions/main`);
    assert.equal(sessRes.status, 200);
    const sessData = await sessRes.json();
    assert.equal(sessData.state.scopeId, 'main');

    // Test built-in MCP tools/list for frontier vs local
    const mcpFrontier = await fetch(`${base}/mcp/core?scope=main&tier=frontier`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }).then((r) => r.json());
    assert.deepEqual(mcpFrontier.result.tools.map((t) => t.name), ['conversation_history', 'local_worker', 'build_step', 'build_status', 'build_cancel']);

    const mcpLocal = await fetch(`${base}/mcp/core?scope=main&tier=local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    }).then((r) => r.json());
    assert.deepEqual(mcpLocal.result.tools.map((t) => t.name), ['conversation_history']);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
