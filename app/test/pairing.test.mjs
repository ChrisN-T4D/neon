import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPairing } from '../devices/pairing.mjs';
import { NodeRegistry } from '../devices/hub.mjs';

let t = 1_000_000;
const now = () => t;

test('pairing: create and redeem', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  const c = p.create({ name: 'laptop', platform: 'macos' });
  assert.match(c.code, /^\d{8}$/);
  assert.strictEqual(c.name, 'laptop');
  assert.strictEqual(c.platform, 'macos');
  assert.ok(c.expiresAt);

  const r = p.redeem({ code: c.code });
  assert.strictEqual(r.id, 'laptop');
  assert.strictEqual(r.platform, 'macos');
  assert.ok(typeof r.token === 'string' && r.token.length >= 40);

  const auth = registry.authenticate(r.token);
  assert.ok(auth);
  assert.strictEqual(auth.id, 'laptop');

  const fileText = readFileSync(file, 'utf8');
  assert.ok(!fileText.includes(r.token), 'token must not be stored in plaintext');

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: code works once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  const c = p.create({ name: 'phone' });
  p.redeem({ code: c.code });
  assert.throws(() => p.redeem({ code: c.code }), (e) => e.status === 403);

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: spaces and hyphens in code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  const c = p.create({ name: 'tablet' });
  const spaced = c.code.slice(0, 4) + '-' + c.code.slice(4);
  const r = p.redeem({ code: spaced });
  assert.strictEqual(r.id, 'tablet');

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: code expires', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  const c = p.create({ name: 'old' });
  t += 10 * 60 * 1000 + 1;
  assert.throws(() => p.redeem({ code: c.code }), (e) => e.status === 403);

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: five wrong guesses kill the code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  const c = p.create({ name: 'guess' });
  const wrong = c.code === '12345678' ? '87654321' : '12345678';
  for (let i = 0; i < 5; i++) {
    assert.throws(() => p.redeem({ code: wrong }), (e) => e.status === 403);
  }
  assert.throws(() => p.redeem({ code: c.code }), (e) => e.status === 403);

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: server-wide fail limit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now, maxFailsPerWindow: 3, maxTriesPerCode: 100 });

  const c = p.create({ name: 'limited' });
  for (let i = 0; i < 3; i++) {
    assert.throws(() => p.redeem({ code: '00000000' }), (e) => e.status === 403);
  }
  assert.throws(() => p.redeem({ code: c.code }), (e) => e.status === 429);

  t += 10 * 60 * 1000 + 1;
  const c2 = p.create({ name: 'after' });
  const r = p.redeem({ code: c2.code });
  assert.strictEqual(r.id, 'after');

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: create validation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now, reserved: ['workspace'] });

  assert.throws(() => p.create({ name: 'Bad Name' }), (e) => e.status === 400);
  assert.throws(() => p.create({ name: 'workspace' }), (e) => e.status === 400);
  assert.throws(() => p.create({ name: 'ok', platform: 'beos' }), (e) => e.status === 400);

  registry.add('pc');
  assert.throws(() => p.create({ name: 'pc' }), (e) => e.status === 409);

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: new code replaces old for same name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  const c1 = p.create({ name: 'pc' });
  const c2 = p.create({ name: 'pc' });
  assert.notStrictEqual(c1.code, c2.code);

  assert.throws(() => p.redeem({ code: c1.code }), (e) => e.status === 403);
  const r = p.redeem({ code: c2.code });
  assert.strictEqual(r.id, 'pc');

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: pending and cancel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  p.create({ name: 'pc', platform: 'linux' });
  const pend = p.pending();
  assert.strictEqual(pend.length, 1);
  assert.strictEqual(pend[0].name, 'pc');
  assert.strictEqual(pend[0].platform, 'linux');
  assert.ok(pend[0].expiresAt);
  assert.ok(!('code' in pend[0]));

  assert.strictEqual(p.cancel('pc'), true);
  assert.strictEqual(p.pending().length, 0);

  rmSync(dir, { recursive: true, force: true });
});

test('pairing: stores hostname and version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-'));
  const file = join(dir, 'nodes.json');
  writeFileSync(file, '{}');
  const registry = new NodeRegistry({ file });
  const p = createPairing({ registry, now });

  const c = p.create({ name: 'dev' });
  p.redeem({ code: c.code, hostname: 'my-pc', version: '1.2' });

  const nodes = registry.list();
  const dev = nodes.find((n) => n.id === 'dev');
  assert.ok(dev);
  assert.strictEqual(dev.hostname, 'my-pc');
  assert.strictEqual(dev.version, '1.2');
  assert.strictEqual(dev.pairedVia, 'code');
  assert.ok(!('tokenHash' in dev));

  rmSync(dir, { recursive: true, force: true });
});

// ---- the routes: POST /node/pair needs no token; Settings > Devices is the signed-in owner's alone
import { createSessionServer } from '../core/server/server.mjs';
import { NodeHub } from '../devices/hub.mjs';
test('routes: pair with a code, then the device can authenticate; agents cannot see or change devices; owner removes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-srv-'));
  const registry = new NodeRegistry({ file: join(dir, 'nodes.json') });
  const hub = new NodeHub({ registry }); const pairing = createPairing({ registry });
  const pcInstallerStore = { info: () => ({ available: true, name: 'neon-pc-setup.exe', url: '/downloads/neon-pc-setup.exe', size: 123, sha256: 'abc' }) };
  const srv = createSessionServer({ dir, tokens: { ui: { user: 'owner', kind: 'ui' }, ag: { user: 'codex', kind: 'agent', class: 'cloud' } }, nodes: hub, pairing, pcInstallerStore });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (path, { method = 'GET', bearer, body } = {}) => fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  try {
    assert.equal((await call('/settings/devices', { bearer: 'ag' })).status, 403);
    assert.equal((await call('/settings/devices/pair', { method: 'POST', bearer: 'ag', body: { name: 'pc' } })).status, 403);
    assert.equal((await call('/settings/devices')).status, 401);
    const made = await (await call('/settings/devices/pair', { method: 'POST', bearer: 'ui', body: { name: 'pc', platform: 'windows' } })).json();
    assert.match(made.code, /^\d{8}$/); assert.deepEqual(made.pending.map((p) => p.name), ['pc']);
    assert.equal(made.pcInstaller.url, '/downloads/neon-pc-setup.exe');
    assert.equal((await call('/node/pair', { method: 'POST', body: { code: '00000000' === made.code ? '11111111' : '00000000' } })).status, 403);
    const paired = await (await call('/node/pair', { method: 'POST', body: { code: made.code, hostname: 'gaming-pc' } })).json();
    assert.equal(paired.id, 'pc'); assert.equal(paired.platform, 'windows');
    assert.equal(registry.authenticate(paired.token).id, 'pc');
    const list = await (await call('/settings/devices', { bearer: 'ui' })).json();
    assert.deepEqual(list.devices.map((d) => [d.id, d.platform, d.online, d.hostname]), [['pc', 'windows', false, 'gaming-pc']]);
    assert.ok(!JSON.stringify(list).includes(paired.token) && !JSON.stringify(list).includes('tokenHash'));
    assert.equal((await call('/settings/devices/workspace', { method: 'DELETE', bearer: 'ui' })).status, 400);
    assert.equal((await call('/settings/devices/pc', { method: 'DELETE', bearer: 'ag' })).status, 403);
    assert.equal((await call('/settings/devices/pc', { method: 'DELETE', bearer: 'ui' })).status, 200);
    assert.equal(registry.authenticate(paired.token), null);
  } finally { srv.close(); }
});

// ---- the agent's side: `node agent.mjs pair <address> <code>` against a real Neon
import { statSync } from 'node:fs';
import { pair } from '../devices/agents/node/agent.mjs';
test('agent pair: trades the code for a token, stores it in a file only the user can read, and refuses bad input', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-agent-'));
  const registry = new NodeRegistry({ file: join(dir, 'nodes.json') }); const pairing = createPairing({ registry });
  const srv = createSessionServer({ dir, tokens: {}, nodes: new NodeHub({ registry }), pairing });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await assert.rejects(() => pair('neon.example.com', '12345678', { file: join(dir, 'x.json') }), /address/);
    await assert.rejects(() => pair(base, '1234', { file: join(dir, 'x.json') }), /8-digit/);
    await assert.rejects(() => pair(base, '1234-5678', { file: join(dir, 'x.json') }), /refused the code/);
    const { code } = pairing.create({ name: 'laptop', platform: 'linux' });
    const file = join(dir, 'node', 'config.json');
    const r = await pair(`${base}/`, `${code.slice(0, 4)}-${code.slice(4)}`, { file });
    assert.equal(r.name, 'laptop');
    const cfg = JSON.parse(readFileSync(file, 'utf8')); assert.equal(cfg.url, base); assert.equal(cfg.name, 'laptop');
    assert.equal(registry.authenticate(cfg.token).id, 'laptop');
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally { srv.close(); }
});
