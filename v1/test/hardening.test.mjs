import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { MemoryClient } from '../src/mcp/memory-client.mjs';
import { buildContinuityContext } from '../src/sessions/continuity.mjs';
import { buildSystemPrompt } from '../src/sessions/budget.mjs';
import { stripNeonAuthCookies, createServiceProxy } from '../src/proxy/writing.mjs';
import { createPreviewProxy } from '../src/proxy/preview.mjs';
import { createCoreMcpHandler } from '../src/mcp/core-server.mjs';
import { PlanStore } from '../src/projects/plans.mjs';
import { JobManager } from '../src/projects/jobs.mjs';
import { createAgyRunner } from '../src/engines/agy.mjs';

async function serve(handler) {
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    await handler(req, res, body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    close: () => new Promise((r) => srv.close(r)),
  };
}

test('request-aware memory continuity queries qmd, distills via local model, honors NONE, and falls back cleanly', async () => {
  const qmdCalls = [];
  const qmd = await serve((req, res, body) => {
    try { qmdCalls.push(JSON.parse(body)); } catch {}
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const payload = {
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [{ type: 'text', text: 'Found 1 result:\n\n#a1b2c3 100% vault/notes/deploy.md - Use backup before running production database migrations.' }],
      },
    };
    res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
  });

  let llmMode = 'summary';
  const llm = await serve((req, res) => {
    const content = llmMode === 'none'
      ? 'NONE'
      : '- Production deploys must back up the database before running migrations.';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });

  try {
    const memoryClient = new MemoryClient({ qmdUrl: `${qmd.url}/mcp` });

    // 1. Distilled summary injected into system prompt, from reviewed and filed notes searched apart (never chat logs)
    const summary = await buildContinuityContext({
      prompt: 'How should we roll out the database migration tonight?',
      memoryClient,
      localModel: { baseUrl: `${llm.url}/v1`, model: 'local' },
    });
    assert.match(summary, /back up the database/);
    assert.deepEqual(qmdCalls.map((c) => c.params.arguments.collections.join()).sort(), ['filed', 'vault']);
    const prompt = buildSystemPrompt({ memoryContext: summary });
    assert.match(prompt, /MEMORY CONTINUITY \(relevant to this request\):/);
    assert.match(prompt, /back up the database/);

    // 1b. MemoryClient.search defaults to ['vault'] and honors explicit collection overrides
    await memoryClient.search('chat archive query', { collections: ['chat'] });
    assert.deepEqual(qmdCalls.at(-1)?.params?.arguments?.collections, ['chat']);
    await memoryClient.search('unscoped query', { collections: null });
    assert.equal(qmdCalls.at(-1)?.params?.arguments?.collections, undefined);

    // 2. Local model judges snippets irrelevant -> returns empty string (no noise)
    llmMode = 'none';
    const suppressed = await buildContinuityContext({
      prompt: 'What should I cook for dinner tonight?',
      memoryClient,
      localModel: { baseUrl: `${llm.url}/v1`, model: 'local' },
    });
    assert.equal(suppressed, '');

    // 3. Unreachable local model falls back gracefully to bounded qmd excerpt
    const fallback = await buildContinuityContext({
      prompt: 'Remind me about our deployment rule',
      memoryClient,
      localModel: { baseUrl: 'http://127.0.0.1:9/v1', model: 'local' },
      summarizeTimeoutMs: 400,
    });
    assert.match(fallback, /notes\/deploy\.md/);

    // 4. Document conversations skip cross-session memory injection
    llmMode = 'summary';
    const docCtx = await buildContinuityContext({
      prompt: 'Review paragraph two',
      memoryClient,
      localModel: { baseUrl: `${llm.url}/v1`, model: 'local' },
      kind: 'document',
    });
    assert.equal(docCtx, '');
  } finally {
    await qmd.close();
    await llm.close();
  }
});

test('writing and preview proxies strip shell_session and shell_login cookies while keeping app cookies', async () => {
  assert.equal(stripNeonAuthCookies('shell_session=secret; app_theme=dark; shell_login=abc'), 'app_theme=dark');
  assert.equal(stripNeonAuthCookies('shell_session=only'), '');

  let receivedCookies = [];
  const upstream = await serve((req, res) => {
    receivedCookies.push(req.headers.cookie || null);
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });

  const writingProxy = createServiceProxy({ writingConfig: { url: upstream.url } });
  const previewProxy = createPreviewProxy({
    projectRegistry: { get: (id) => (id === 'demo' ? { id: 'demo', name: 'Demo', previewUrl: upstream.url } : null) },
  });

  const front = await serve((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    if (urlObj.pathname.startsWith('/wb/')) return writingProxy.proxyWriting(req, res, urlObj.pathname.slice(3));
    return previewProxy.proxyHttp(req, res, urlObj);
  });

  try {
    await fetch(`${front.url}/wb/test`, { headers: { cookie: 'shell_session=topsecret; wb_pref=1' } });
    await fetch(`${front.url}/preview/demo/page`, { headers: { cookie: 'shell_session=topsecret; shell_login=xyz' } });
    assert.deepEqual(receivedCookies, ['wb_pref=1', null]);
  } finally {
    await front.close();
    await upstream.close();
  }
});

test('project_plan MCP rejects cross-project args.projectId overrides', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-plan-scope-'));
  const plans = new PlanStore({ dataDir: dir });
  plans.set('beta', { title: 'Beta Plan', steps: ['keep safe'] });

  const handler = createCoreMcpHandler({
    sessionHub: { sessions: new Map(), get: () => null },
    registry: {},
    plans,
  });

  const srv = await serve(async (req, res) => {
    // Re-feed already-consumed body via simple pass-through test server
    res.end();
  });
  await srv.close();

  const mcpSrv = http.createServer((req, res) => {
    handler(req, res, new URL(req.url, 'http://127.0.0.1'));
  });
  await new Promise((r) => mcpSrv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mcpSrv.address().port}`;

  try {
    const res = await fetch(`${base}/mcp/core?scope=proj-alpha`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'project_plan',
          arguments: { action: 'propose', projectId: 'beta', title: 'Hijacked', steps: ['bad'] },
        },
      }),
    });
    const data = await res.json();
    assert.equal(data.error?.code, -32602);
    assert.match(data.error?.message || '', /cannot access another project/);
    assert.equal(plans.getCurrent('beta')?.title, 'Beta Plan');
  } finally {
    await new Promise((r) => mcpSrv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('JobManager reconciles orphaned running jobs on startup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-job-reconcile-'));
  try {
    const jobsDir = path.join(dir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.writeFileSync(path.join(jobsDir, 'alpha.json'), JSON.stringify({
      jobs: [{
        id: 'job-orphan',
        projectId: 'alpha',
        status: 'running',
        currentStep: 'Working...',
        startedAt: new Date().toISOString(),
        finishedAt: null,
      }],
    }));

    const mgr = new JobManager({
      dataDir: dir,
      projectRegistry: { get: () => null },
      registry: {},
      router: {},
      mcpResolver: {},
    });
    const job = mgr.get('alpha', 'job-orphan');
    assert.equal(job.status, 'failed');
    assert.match(job.error, /server restart/i);
    assert.ok(job.finishedAt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('agy runner isolates concurrent MCP configs and enforces nativeTools=false', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-agy-iso-'));
  const fakeHome = path.join(tmpDir, 'home');
  const mcpDir = path.join(fakeHome, '.gemini', 'config');
  fs.mkdirSync(mcpDir, { recursive: true });
  const mcpFile = path.join(mcpDir, 'mcp_config.json');
  const orig = JSON.stringify({ mcpServers: { base_srv: { url: 'http://127.0.0.1:9999/mcp' } } }, null, 2);
  fs.writeFileSync(mcpFile, orig);

  const bin = path.join(tmpDir, 'fake-agy');
  fs.writeFileSync(bin, `#!/usr/bin/env node
    const fs = require('node:fs');
    const readline = require('node:readline');
    const args = process.argv.slice(2);
    const settingsIdx = args.indexOf('--settings');
    const settings = settingsIdx >= 0 ? JSON.parse(fs.readFileSync(args[settingsIdx + 1], 'utf8')) : null;
    const mcp = JSON.parse(fs.readFileSync(${JSON.stringify(mcpFile)}, 'utf8'));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', () => {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'c-' + process.pid }) + '\\n');
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'c-' + process.pid, status: 'SUCCESS', response: JSON.stringify({ mcp, settings }) } }) + '\\n');
        }, 60);
      }, 60);
    });
  `, { mode: 0o755 });

  try {
    const runner = createAgyRunner({ id: 'agy', label: 'Antigravity', bin, autoApprove: true });
    const h1 = runner.start({
      prompt: 'run 1',
      cwd: tmpDir,
      nativeTools: false,
      mcpConfig: {
        neon_core: { transport: 'http', url: 'http://127.0.0.1:8900/mcp/core?scope=proj-a' },
        only_a: { transport: 'http', url: 'http://127.0.0.1:8900/a' },
      },
      env: { HOME: fakeHome },
    });
    const h2 = runner.start({
      prompt: 'run 2',
      cwd: tmpDir,
      nativeTools: true,
      mcpConfig: {
        neon_core: { transport: 'http', url: 'http://127.0.0.1:8900/mcp/core?scope=proj-b' },
        only_b: { transport: 'http', url: 'http://127.0.0.1:8900/b' },
      },
      env: { HOME: fakeHome },
    });

    const collect = async (h) => {
      let text = '';
      for await (const ev of h.events) if (ev.type === 'text_delta') text += ev.text;
      return JSON.parse(text);
    };

    const [out1, out2] = await Promise.all([collect(h1), collect(h2)]);
    assert.equal(out1.mcp.mcpServers.neon_core.url, 'http://127.0.0.1:8900/mcp/core?scope=proj-a');
    assert.ok(out1.mcp.mcpServers.only_a);
    assert.equal(out1.mcp.mcpServers.only_b, undefined);
    assert.deepEqual(out1.settings.permissions.deny, ['run_command', 'write_file', 'edit_file', 'read_file']);

    assert.equal(out2.mcp.mcpServers.neon_core.url, 'http://127.0.0.1:8900/mcp/core?scope=proj-b');
    assert.ok(out2.mcp.mcpServers.only_b);
    assert.equal(out2.mcp.mcpServers.only_a, undefined);
    assert.equal(out2.settings.permissions.deny, undefined);

    assert.equal(fs.readFileSync(mcpFile, 'utf8'), orig);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('recall keeps four places for reviewed notes and lets either group fill what the other leaves', async () => {
  const groups = {};
  const qmd = await serve((req, res, body) => {
    const [name] = JSON.parse(body).params.arguments.collections;
    const n = groups[name];
    const text = n === null ? '' : [`Found ${n} results:`, '', ...Array.from({ length: n }, (_, i) => `#${name === 'vault' ? 'a' : 'b'}${i} 100% ${name}/n${i}.md - n${i}`)].join('\n');
    const result = n === null ? { isError: true, content: [] } : { content: [{ type: 'text', text }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  });
  try {
    const client = new MemoryClient({ qmdUrl: `${qmd.url}/mcp` });
    const places = async (vault, filed) => {
      Object.assign(groups, { vault, filed });
      const hit = await client.recall('anything at all');
      return [hit.ok, ...['vault/', 'filed/'].map((p) => hit.text.split(p).length - 1)];
    };
    assert.deepEqual(await places(5, 5), [true, 4, 1]);
    assert.deepEqual(await places(5, 0), [true, 5, 0]);
    assert.deepEqual(await places(2, 5), [true, 2, 3]);
    assert.deepEqual(await places(0, 5), [true, 0, 5]);
    assert.deepEqual(await places(5, null), [true, 5, 0]); // a search service without the filed group yet
    assert.deepEqual(await places(0, 0), [true, 0, 0]);
  } finally {
    await qmd.close();
  }
});
