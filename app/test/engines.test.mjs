import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createEngineAgent, PROGRAMS } from '../core/engines/agent.mjs';
import { makeRemoteSpawn, engineStatus } from '../core/engines/runners/remote-spawn.mjs';

const TOKEN = 'engine-test-token-0123456789';
async function boot(options = {}) {
  const srv = createEngineAgent({ token: TOKEN, log: () => {}, ...options });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const collect = (child) => new Promise((resolve) => { let out = '', err = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (err += d)); child.on('close', (code, signal) => resolve({ out, err, code, signal })); });

test('only the allow-listed programs start; a wrong token gets nothing', async () => {
  const t = await boot();
  assert.equal((await fetch(`${t.url}/status`)).status, 401);
  assert.equal((await fetch(`${t.url}/status`, { headers: { authorization: 'Bearer nope-nope-nope-nope' } })).status, 401);
  assert.ok(await engineStatus({ url: t.url, token: TOKEN }));
  const r = await fetch(`${t.url}/spawn`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ bin: 'bash', args: ['-c', 'id'] }) });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /not offered/);
  const f = await fetch(`${t.url}/spawn`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ bin: 'codex', args: [], files: [{ path: '/etc/evil', b64: '' }] }) });
  assert.equal(f.status, 400, 'files only under the home folder');
  t.close();
});

test('a remote child behaves like a local one: stdin in, stdout and stderr out, exit code, files placed for the run and removed after', async () => {
  const t = await boot(); const saved = { ...PROGRAMS.codex };
  const dir = mkdtempSync(join(homedir(), '.engines-test-')), keep = join(dir, 'config.toml'), temp = join(dir, 'upload.txt');
  PROGRAMS.codex = { bin: '/bin/sh', pre: ['-c', `cat; cat "${temp}"; echo oops >&2; exit 3`], check: '/bin/sh' };
  try {
    const spawn = makeRemoteSpawn({ url: t.url, token: TOKEN });
    const child = spawn('codex', [], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], files: [{ path: keep, b64: Buffer.from('cfg').toString('base64'), keep: true }, { path: temp, b64: Buffer.from('ATTACHED').toString('base64') }] });
    child.stdin.write('hello '); child.stdin.end('world\n');
    const r = await collect(child);
    assert.equal(r.code, 3); assert.equal(r.out, 'hello world\nATTACHED'); assert.match(r.err, /oops/);
    assert.equal(readFileSync(keep, 'utf8'), 'cfg', 'a kept file (the engine config) stays'); assert.equal(existsSync(temp), false, 'an attachment is removed after the run');
  } finally { PROGRAMS.codex = saved; t.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('kill stops the remote process; a missing engines container is an error the runner can report', async () => {
  const t = await boot(); const saved = { ...PROGRAMS.codex };
  PROGRAMS.codex = { bin: '/bin/sh', pre: ['-c', 'sleep 30'], check: '/bin/sh' };
  try {
    const spawn = makeRemoteSpawn({ url: t.url, token: TOKEN });
    const child = spawn('codex', [], { stdio: ['ignore', 'pipe', 'pipe'] }); const done = collect(child);
    setTimeout(() => child.kill('SIGTERM'), 300); const r = await done;
    assert.equal(r.signal, 'SIGTERM');
  } finally { PROGRAMS.codex = saved; t.close(); }
  const dead = makeRemoteSpawn({ url: 'http://127.0.0.1:9', token: TOKEN })('codex', [], {});
  const err = await new Promise((resolve) => dead.on('error', resolve)); assert.match(err.message, /engines container is not answering/);
});

// ---- Codex plan usage, read in the container that holds the Codex sign-in and shared as numbers only
test('a quiet engine sends heartbeats until it finishes', async () => {
  const saved = { ...PROGRAMS.codex };
  PROGRAMS.codex = { bin: '/bin/sh', pre: ['-c', 'sleep 0.12; echo finished'], check: '/bin/sh' };
  const t = await boot({ heartbeatMs: 20 });
  try {
    const r = await fetch(`${t.url}/spawn`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ bin: 'codex', args: [] }),
    });
    assert.equal(r.status, 200);
    const events = (await r.text()).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(events[0].t, 'start');
    assert.ok(events.filter((event) => event.t === 'h').length >= 2);
    assert.deepEqual(events.at(-1), { t: 'x', code: 0, signal: null });
  } finally { PROGRAMS.codex = saved; t.close(); }
});

test('GET /usage/codex: needs the token, answers with what the usage source says, and the answer holds no secret', async () => {
  const usage = { plan: 'Plus', session: { pct: 13, resetsAt: '2026-11-08T22:00:00.000Z' }, weekly: { pct: 40 }, windows: [], stale: false, ageSeconds: 4, problems: [] };
  const srv = createEngineAgent({ token: TOKEN, log: () => {}, codexUsage: async () => usage });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(`${url}/usage/codex`)).status, 401);
    assert.equal((await fetch(`${url}/usage/codex`, { headers: { authorization: 'Bearer nope-nope-nope-nope' } })).status, 401);
    const r = await fetch(`${url}/usage/codex`, { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal(r.status, 200); const j = await r.json(); assert.deepEqual(j, { usage });
    assert.doesNotMatch(JSON.stringify(j), /token|secret|bearer|account/i);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('GET /usage/codex: not signed in there is {usage: null}, and the engine control turns the agent being down into an error the source reports', async () => {
  const srv = createEngineAgent({ token: TOKEN, log: () => {}, codexUsage: async () => null });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const { createEngineControl } = await import('../core/engines/control.mjs');
    const up = createEngineControl({ engines: { url, token: TOKEN }, home: '/tmp' });
    assert.equal(await up.codexUsage(), null);
    const down = createEngineControl({ engines: { url: 'http://127.0.0.1:1', token: TOKEN }, home: '/tmp', agentTimeoutMs: 300 });
    await assert.rejects(() => down.codexUsage(), /did not answer/);
    const none = createEngineControl({ engines: null, home: '/tmp' });
    await assert.rejects(() => none.codexUsage(), /did not answer/);
  } finally { srv.closeAllConnections(); srv.close(); }
});
