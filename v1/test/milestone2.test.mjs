import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR, readJson, writeJsonAtomic } from '../src/config.mjs';
import { createNeonApp } from '../src/server.mjs';
import { parseClaudeUsage, parseAgyUsage } from '../src/lab/quotas.mjs';

function mkTempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-m2-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data };
}

test('Windows PC Node SSE hub: pair -> hello -> SSE stream -> CadQuery MCP call -> result', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sseAbort = new AbortController();

  try {
    // 1. Generate 8-digit pairing code
    const pairCodeRes = await fetch(`${base}/api/devices/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'my-pc', platform: 'windows' }),
    });
    assert.equal(pairCodeRes.status, 201);
    const { code } = await pairCodeRes.json();
    assert.match(code, /^\d{8}$/);

    // Invalid code rejected
    const badPair = await fetch(`${base}/node/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '00000000', hostname: 'WRONG' }),
    });
    assert.equal(badPair.status, 403);

    // 2. Pair PC node
    const pairRes = await fetch(`${base}/node/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, hostname: 'MY-PC', version: '0.9.15' }),
    });
    assert.equal(pairRes.status, 200);
    const { id, token, platform } = await pairRes.json();
    assert.equal(id, 'my-pc');
    assert.equal(platform, 'windows');
    assert.ok(token.length > 20);

    // 3. Hello
    const helloRes = await fetch(`${base}/node/hello`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ hostname: 'MY-PC', os: 'win32', version: '0.9.15', shell: 'powershell', mode: 'paired' }),
    });
    assert.equal(helloRes.status, 200);
    const hello = await helloRes.json();
    assert.equal(hello.ok, true);
    assert.equal(hello.id, 'my-pc');

    // 4. Open SSE stream and answer incoming `call` event via POST /node/result
    const streamRes = await fetch(`${base}/node/stream`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: sseAbort.signal,
    });
    assert.equal(streamRes.status, 200);

    const reader = streamRes.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let readyResolve;
    const readyPromise = new Promise((r) => { readyResolve = r; });

    const pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split('\n\n');
          buf = frames.pop() || '';
          for (const frame of frames) {
            if (frame.includes('event: ready')) {
              readyResolve();
            } else if (frame.includes('event: call')) {
              const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
              if (!dataLine) continue;
              const callObj = JSON.parse(dataLine.slice(6));
              await fetch(`${base}/node/result`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ id: callObj.id, ok: true, data: { stdout: 'CadQuery OK: bracket, mount' } }),
              });
            }
          }
        }
      } catch {
        // aborted on cleanup
      }
    })();

    await readyPromise;

    // 5. Call cad_list via Streamable HTTP Device MCP
    const mcpRes = await fetch(`${base}/mcp/devices?profile=cadquery`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'cad_list', arguments: {} },
      }),
    }).then((r) => r.json());

    assert.equal(mcpRes.result.isError, undefined);
    assert.match(mcpRes.result.content[0].text, /CadQuery OK: bracket, mount/);

    sseAbort.abort();
    await pump;
  } finally {
    sseAbort.abort();
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Device MCP profiles cleanly scope pc_node vs cadquery tools', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const pcList = await fetch(`${base}/mcp/devices?profile=pc_node`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }).then((r) => r.json());
    const pcNames = pcList.result.tools.map((t) => t.name);
    assert.ok(pcNames.includes('pc_run'));
    assert.ok(pcNames.includes('pc_open_blender'));
    assert.ok(!pcNames.includes('cad_build'));

    const cadList = await fetch(`${base}/mcp/devices?profile=cadquery`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    }).then((r) => r.json());
    const cadNames = cadList.result.tools.map((t) => t.name);
    assert.deepEqual(cadNames, ['cad_list', 'cad_write_part', 'cad_build']);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phone routes enforce ask_token bearer auth and expose status', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const tokPath = path.join(dir, 'ask_token');
  fs.writeFileSync(tokPath, 'secret-phone-tok\n', 'utf8');

  const neonCfgPath = path.join(cfg, 'neon.json');
  const neonCfg = readJson(neonCfgPath);
  neonCfg.phone = { ...(neonCfg.phone || {}), askTokenFile: tokPath };
  writeJsonAtomic(neonCfgPath, neonCfg);

  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const noAuth = await fetch(`${base}/phone/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'turn off lights' }),
    });
    assert.equal(noAuth.status, 401);

    const badAuth = await fetch(`${base}/phone/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer wrong-tok' },
      body: JSON.stringify({ text: 'turn off lights' }),
    });
    assert.equal(badAuth.status, 401);

    const status = await fetch(`${base}/api/phone/status`).then((r) => r.json());
    assert.equal(status.hasAskToken, true);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Tokens vault is write-only, Schedules CRUD works, Plans removed from radial, and per-project /term/<id>/ wired', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    // Write-only token vault: never returns raw secret
    const setRes = await fetch(`${base}/api/tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'railway', value: 'rw_super_secret_123' }),
    });
    assert.equal(setRes.status, 201);
    const listText = await fetch(`${base}/api/tokens`).then((r) => r.text());
    assert.match(listText, /railway/);
    assert.doesNotMatch(listText, /rw_super_secret_123/);

    // Schedules CRUD
    const addSch = await fetch(`${base}/api/schedules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Morning lab check', prompt: 'Check GPU temp', everyMin: 360 }),
    }).then((r) => r.json());
    assert.ok(addSch.schedule?.id);

    const schList = await fetch(`${base}/api/schedules`).then((r) => r.json());
    assert.equal(schList.schedules.length, 1);

    // Plans removed from radial nav in /shell.js
    const shellJs = await fetch(`${base}/shell.js`).then((r) => r.text());
    assert.doesNotMatch(shellJs, /\['plans', '⚑', 'Plans and goals'\]/);
    // Office has a radial slot, shown only when the Office tab is on
    assert.match(shellJs, /window\.NEON_UI\?\.office \? \[\['office', '▤', 'Office'\]\] : \[\]/);

    // Per-project terminal URL in /projects.js
    const projJs = await fetch(`${base}/projects.js`).then((r) => r.text());
    assert.match(projJs, /\/term\/\$\{encodeURIComponent\(p\.id\)\}\//);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Lab card quota parsers and /settings/jobs native watches work without LLM spam', async () => {
  const cWins = parseClaudeUsage({
    five_hour: { utilization: 18.4, resets_at: '2026-12-06T23:00:00Z' },
    seven_day: { utilization: 42.1, resets_at: '2026-12-12T12:00:00Z' },
  });
  assert.equal(cWins.length, 2);
  assert.equal(cWins[0].label, '5h');
  assert.equal(cWins[0].percent, 18);

  const aWins = parseAgyUsage(JSON.stringify({
    command: {
      data: {
        groups: [{
          name: 'Gemini Models',
          buckets: [
            { window: 'weekly', remaining_fraction: 0.55, reset_time: '2026-12-12T23:20:46Z' },
            { window: '5h', remaining_fraction: 0.96, reset_time: '2026-12-06T23:35:31Z' },
          ],
        }],
      },
    },
  }));
  assert.equal(aWins.length, 2);
  assert.equal(aWins[0].label, '5h');
  assert.equal(aWins[0].percent, 4);
  assert.equal(aWins[1].label, 'week');
  assert.equal(aWins[1].percent, 45);

  const { dir, cfg, data } = mkTempConfig();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const added = await fetch(`${base}/settings/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Self HTTP', kind: 'http', target: `${base}/auth/me`, everyMin: 5 }),
    }).then((r) => r.json());
    assert.equal(added.job.lastStatus, 'ok');

    const paused = await fetch(`${base}/settings/jobs/${encodeURIComponent(added.job.id)}/pause`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paused: true }),
    }).then((r) => r.json());
    assert.equal(paused.job.paused, true);

    const del = await fetch(`${base}/settings/jobs/${encodeURIComponent(added.job.id)}`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(del.removed, added.job.id);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
