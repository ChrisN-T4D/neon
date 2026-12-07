import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createNeonApp } from '../src/server.mjs';
import { PlanStore } from '../src/projects/plans.mjs';

function mkTempApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-plans-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  const repo = path.join(dir, 'sample-repo');
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });

  const srcCfg = path.resolve(import.meta.dirname, '..', 'config');
  for (const name of ['neon', 'engines', 'mcps', 'pages']) {
    fs.copyFileSync(path.join(srcCfg, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.writeFileSync(
    path.join(cfg, 'projects.json'),
    JSON.stringify({
      projects: [
        {
          id: 'demo-app',
          name: 'Demo App',
          path: repo,
          status: 'active',
          previewUrl: 'http://127.0.0.1:5173',
          mcps: [],
          localOnly: false,
        },
      ],
    }, null, 2),
  );
  return { dir, cfg, data, repo };
}

test('PlanStore persists per-project plans, tracks step progress, and archives/restores', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-planstore-'));
  try {
    const store = new PlanStore({ dataDir: dir });
    const events = [];
    store.on('plan', (ev) => events.push(ev));

    const created = store.set('demo-app', {
      title: 'Redesign Projects UI',
      summary: 'Move to 5 clean tabs and add mobile left drawer.',
      steps: ['Create PlanStore', 'Add project_plan tool', 'Build mobile sidebar'],
      openQuestions: ['Keep Dormant collapsed by default?'],
      updatedBy: 'claude',
    });

    assert.equal(created.status, 'draft');
    assert.equal(created.steps.length, 3);
    assert.equal(events.length, 1);
    assert.ok(fs.existsSync(path.join(dir, 'plans', 'demo-app.json')));

    // Mark step 1 in_progress -> auto-transitions status to building
    const s1 = store.updateStep('demo-app', { stepNumber: 1, status: 'in_progress' });
    assert.equal(s1.status, 'building');
    assert.equal(s1.steps[0].status, 'in_progress');
    assert.equal(s1.steps[0].done, false);

    // Complete all steps -> auto-transitions status to done
    store.updateStep('demo-app', { stepNumber: 1, done: true });
    store.updateStep('demo-app', { stepNumber: 2, done: true });
    const allDone = store.updateStep('demo-app', { stepNumber: 3, done: true });
    assert.equal(allDone.status, 'done');

    const promptText = store.formatForPrompt('demo-app');
    assert.match(promptText, /Redesign Projects UI \[done\]/);
    assert.match(promptText, /1\. \[x\] Create PlanStore/);

    // Archive and restore
    store.archive('demo-app');
    assert.equal(store.getCurrent('demo-app'), null);
    assert.equal(store.get('demo-app').archive.length, 1);

    const restored = store.restore('demo-app', created.id);
    assert.equal(restored.title, 'Redesign Projects UI');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('project_plan MCP tool is scoped to project sessions and updates Plan API & UI live', async () => {
  const { dir, cfg, data } = mkTempApp();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    // 1. Main scope should NOT expose project_plan
    const mainTools = await fetch(`${base}/mcp/core?scope=main&tier=frontier`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }).then((r) => r.json());
    const mainNames = mainTools.result.tools.map((t) => t.name);
    assert.ok(!mainNames.includes('project_plan'));

    // 2. Project scope exposes project_plan for BOTH frontier and local tiers
    for (const tier of ['frontier', 'local']) {
      const projTools = await fetch(`${base}/mcp/core?scope=proj-demo-app&tier=${tier}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      }).then((r) => r.json());
      const names = projTools.result.tools.map((t) => t.name);
      assert.ok(names.includes('project_plan'), `expected project_plan for tier=${tier}`);
    }

    // 3. Agent proposes a plan via MCP tool
    const proposeRes = await fetch(`${base}/mcp/core?scope=proj-demo-app&tier=frontier`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'project_plan',
          arguments: {
            action: 'propose',
            title: 'Ship dark mode toggle',
            summary: 'Add theme switcher in header and persist preference.',
            steps: ['Add CSS variables', 'Wire header button'],
            openQuestions: ['Default to system preference?'],
          },
        },
      }),
    }).then((r) => r.json());
    assert.equal(proposeRes.result.isError, undefined);

    // 4. REST API + /projects summary reflect draft plan immediately
    const getPlan = await fetch(`${base}/api/projects/demo-app/plan`).then((r) => r.json());
    assert.equal(getPlan.plan.title, 'Ship dark mode toggle');
    assert.equal(getPlan.plan.status, 'draft');
    assert.equal(getPlan.plan.steps.length, 2);

    const legacyProjects = await fetch(`${base}/projects`).then((r) => r.json());
    assert.equal(legacyProjects.projects[0].plan.status, 'draft');

    // 5. Approve plan in chat mode
    const approved = await fetch(`${base}/api/projects/demo-app/plan/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'chat' }),
    }).then((r) => r.json());
    assert.equal(approved.plan.status, 'approved');
    assert.match(approved.chatPrompt, /Ship dark mode toggle/);

    // 6. Agent checks off step 1 via MCP
    await fetch(`${base}/mcp/core?scope=proj-demo-app&tier=local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'project_plan',
          arguments: { action: 'update_step', stepNumber: 1, done: true },
        },
      }),
    });

    const afterStep = await fetch(`${base}/api/projects/demo-app/plan`).then((r) => r.json());
    assert.equal(afterStep.plan.steps[0].done, true);

    // 7. /projects.js serves the 5-tab UI + mobile left sidebar drawer
    const projJs = await fetch(`${base}/projects.js`).then((r) => r.text());
    assert.match(projJs, /n1p-burger/);
    assert.match(projJs, /n1p-drawer/);
    assert.match(projJs, /\['plan', 'Plan'\]/);
    assert.match(projJs, /\['tasks', 'Tasks'\]/);
    assert.match(projJs, /\/term\/\$\{encodeURIComponent\(p\.id\)\}\//);

    // 8. /overlay.js serves inline composer + chronological split bubbles / collapsible action groups
    const overlayJs = await fetch(`${base}/overlay.js`).then((r) => r.text());
    assert.match(overlayJs, /neon-input-row/);
    assert.match(overlayJs, /neon-act-group/);
    assert.match(overlayJs, /renderAssistantBlocks/);

    // 9. /v1-controls.js serves unified Mode+Engine pill & popover without legacy top .n1-bar
    const ctrlJs = await fetch(`${base}/v1-controls.js`).then((r) => r.text());
    assert.match(ctrlJs, /n1-combo-btn/);
    assert.match(ctrlJs, /n1-pop/);
    assert.doesNotMatch(ctrlJs, /class="n1-bar"/);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Same-origin /preview/<projectId>/ proxy strips framing blocks and rewrites root-relative paths', async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/login' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; style-src 'self'; frame-ancestors 'none'",
    });
    res.end('<html><head><link rel="stylesheet" href="/style.css"></head><body><a href="/shop">Shop</a><form action="/login"></form></body></html>');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;

  const { dir, cfg, data } = mkTempApp();
  const projFile = path.join(cfg, 'projects.json');
  const pj = JSON.parse(fs.readFileSync(projFile, 'utf8'));
  pj.projects[0].previewUrl = `http://127.0.0.1:${upPort}`;
  fs.writeFileSync(projFile, JSON.stringify(pj, null, 2));

  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const res = await fetch(`${base}/preview/demo-app/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), null);
    assert.doesNotMatch(res.headers.get('content-security-policy') || '', /frame-ancestors/i);
    const html = await res.text();
    assert.match(html, /href="\/preview\/demo-app\/style\.css"/);
    assert.match(html, /href="\/preview\/demo-app\/shop"/);
    assert.match(html, /action="\/preview\/demo-app\/login"/);

    const redir = await fetch(`${base}/preview/demo-app/redirect`, { redirect: 'manual' });
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get('location'), '/preview/demo-app/login');
  } finally {
    await app.stop();
    await new Promise((r) => upstream.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
