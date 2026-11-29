import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync, cpSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createSessionServer } from '../core/server/server.mjs';
import { NodeRegistry, NodeHub } from '../devices/hub.mjs';
import { devicesRoutes, updateInfo } from '../core/server/routes/devices.mjs';
import { nodeBundle, NODE_DIR } from '../devices/node-bundle.mjs';
import { neonVersion } from '../core/version.mjs';
import { update, bundleHash } from '../devices/agents/node/ops/update.mjs';
import { CFG, VERSION } from '../devices/agents/node/lib/base.mjs';

const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await tick(60); } return false; };
const V = neonVersion();

// A real Neon server and a REAL node that runs from a scratch COPY of the node folder (an update rewrites its own folder: never the repo's),
// told it is an older version and that a service restarts it (NEON_NODE_SUPERVISED, as systemd's INVOCATION_ID would).
async function boot({ supervised = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nu-')), home = mkdtempSync(join(homedir(), '.nu-home-')), copy = join(dir, 'node');
  cpSync(NODE_DIR, copy, { recursive: true });
  const base = join(copy, 'lib', 'base.mjs');
  writeFileSync(base, readFileSync(base, 'utf8').replace(/^export const VERSION = '[^']*';/m, "export const VERSION = '0.0.1';"));
  const registry = new NodeRegistry({ file: join(dir, 'nodes.json') }), hub = new NodeHub({ registry });
  const srv = createSessionServer({ dir, tokens: {}, nodes: hub }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`, { token } = registry.add('lab-node', { platform: 'linux' });
  mkdirSync(join(home, '.neon-node'), { recursive: true }); const cfg = join(home, '.neon-node', 'config.json');
  writeFileSync(cfg, JSON.stringify({ url, token, name: 'lab-node' }));
  let proc = null, out = '';
  const start = () => {
    proc = spawn('node', [join(copy, 'agent.mjs')], { env: { ...process.env, HOME: home, NEON_NODE_CONFIG: cfg, ...(supervised ? { NEON_NODE_SUPERVISED: '1' } : { NEON_NODE_SUPERVISED: '' }), INVOCATION_ID: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', (d) => { out += d; }); proc.stderr.on('data', (d) => { out += d; });
    return proc;
  };
  start();
  const ui = async (method, parts) => { let r; await devicesRoutes({ nodes: hub, json: (_res, status, obj) => { r = { status, obj }; return true; }, body: async () => ({}) }, { req: { method }, res: {}, parts, who: { kind: 'ui' } }); return r; };
  const node = () => registry.list().find((n) => n.id === 'lab-node');
  return { hub, registry, copy, ui, node, out: () => out, proc: () => proc, start,
    stop: () => { try { proc.kill('SIGKILL'); } catch {} srv.closeAllConnections(); srv.close(); rmSync(home, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); } };
}

test('Update in Settings > Devices: a Linux node takes Neon\'s node files, checks them, keeps the old ones, restarts and comes back on Neon\'s version', async () => {
  const t = await boot();
  try {
    assert.ok(await until(() => t.node()?.version === '0.0.1' && t.hub.online('lab-node')), `the old node said hello (${t.out().slice(-300)})`);
    assert.ok(t.node().caps.includes('update'), 'a node under a service offers update');
    let list = await t.ui('GET', ['settings', 'devices']);
    assert.deepEqual(list.obj.devices.find((d) => d.id === 'lab-node').update, { how: 'button' });
    const exited = new Promise((r) => t.proc().on('exit', (code) => r(code)));
    const r = await t.ui('POST', ['settings', 'devices', 'lab-node', 'update']);
    assert.equal(r.status, 200, JSON.stringify(r.obj).slice(0, 300));
    assert.deepEqual({ ...r.obj.result, id: undefined }, { id: undefined, updated: true, from: '0.0.1', to: V, restarting: true });
    assert.equal(r.obj.devices.find((d) => d.id === 'lab-node').update.how, 'updating', 'the page shows it updating until it is back');
    assert.equal(await exited, 0, 'the node exits so its service starts the new code');
    // the folder now holds exactly Neon's node files, and the old version is kept beside them
    for (const f of nodeBundle().files) assert.equal(createHash('sha256').update(readFileSync(join(t.copy, ...f.path.split('/')))).digest('hex'), f.sha256, f.path);
    assert.match(readFileSync(join(t.copy, '.previous', 'lib', 'base.mjs'), 'utf8'), /VERSION = '0\.0\.1'/);
    t.start(); // what systemd does (Restart=always)
    assert.ok(await until(() => t.node()?.version === V && t.hub.online('lab-node')), `back on ${V} (${t.out().slice(-300)})`);
    list = await t.ui('GET', ['settings', 'devices']);
    assert.deepEqual(list.obj.devices.find((d) => d.id === 'lab-node').update, { how: 'none' });
  } finally { t.stop(); }
});

test('a node refuses files that do not match what Neon announced, and one without a service refuses to update at all', async () => {
  const t = await boot();
  try {
    assert.ok(await until(() => t.hub.online('lab-node')), t.out().slice(-300));
    await assert.rejects(t.hub.call('lab-node', 'update', { version: V, sha256: 'f'.repeat(64) }), /do not match what Neon announced/);
    assert.match(readFileSync(join(t.copy, 'lib', 'base.mjs'), 'utf8'), /VERSION = '0\.0\.1'/, 'nothing was written');
    assert.ok(!existsSync(join(t.copy, '.previous')));
    assert.ok(t.hub.online('lab-node'), 'and it keeps running');
  } finally { t.stop(); }
  const u = await boot({ supervised: false });
  try {
    assert.ok(await until(() => u.hub.online('lab-node') && u.node()?.caps), u.out().slice(-300));
    assert.ok(!u.node().caps.includes('update'), 'it does not offer update');
    const r = await u.ui('POST', ['settings', 'devices', 'lab-node', 'update']);
    assert.equal(r.status, 409); assert.match(r.obj.error, /update it by hand once/);
    const b = nodeBundle();
    await assert.rejects(u.hub.call('lab-node', 'update', { version: V, sha256: b.sha256 }), /not running as a service/);
  } finally { u.stop(); }
});

test('Windows: the node fetches the installer over its own link, checks it, and runs it silently without the tray\'s run-as-node setting', async () => {
  Object.assign(CFG, { url: 'https://neon.example.com', token: 'node-token', mode: 'paired' });
  const exe = Buffer.from('MZ fake installer bytes'), sum = createHash('sha256').update(exe).digest('hex'), temp = mkdtempSync(join(tmpdir(), 'nw-'));
  const seen = [], spawned = [];
  const fetchImpl = async (url, opts) => { seen.push([url, opts.headers.authorization]); return { ok: true, status: 200, body: new Blob([exe]).stream() }; };
  const spawnImpl = (file, args, opts) => { spawned.push({ file, args, opts }); return { unref() {} }; };
  process.env.ELECTRON_RUN_AS_NODE = '1';
  try {
    const r = await update({ version: '9.9.9', installer: { sha256: sum, size: exe.length } }, { fetchImpl, spawnImpl, win: true, temp });
    assert.deepEqual(r, { updated: true, from: VERSION, to: '9.9.9', installer: true });
    assert.deepEqual(seen, [['https://neon.example.com/node/update/installer', 'Bearer node-token']]);
    assert.deepEqual(spawned[0].args, ['/S', '--force-run']);
    assert.equal(spawned[0].opts.detached, true);
    assert.equal(spawned[0].opts.env.ELECTRON_RUN_AS_NODE, undefined, 'the tray the installer starts again must run as the app');
    assert.deepEqual(readFileSync(spawned[0].file), exe);
    await assert.rejects(update({ version: '9.9.9', installer: { sha256: 'a'.repeat(64) } }, { fetchImpl, spawnImpl, win: true, temp }), /does not match its checksum/);
    assert.equal(spawned.length, 1, 'a bad installer never runs');
  } finally { delete process.env.ELECTRON_RUN_AS_NODE; rmSync(temp, { recursive: true, force: true }); }
});

test('the node files Neon hands out: only node files, each with its checksum, one hash for the set that the node computes the same way', () => {
  const b = nodeBundle();
  assert.equal(b.version, V);
  assert.ok(b.files.some((f) => f.path === 'agent.mjs') && b.files.some((f) => f.path === 'ops/update.mjs'));
  assert.ok(b.files.every((f) => /^(agent\.mjs|sandbox-iso\.sh|neon-guard\.ps1|(lib|ops)\/[A-Za-z0-9_-]+\.mjs)$/.test(f.path)));
  assert.equal(b.sha256, bundleHash(b.files));
});

test('what each device row offers: a button, updating, by hand once, offline, or nothing', () => {
  const log = new Map(), old = { id: 'pc', version: '0.0.1', caps: ['update'] };
  assert.deepEqual(updateInfo(old, true, log), { how: 'button' });
  assert.deepEqual(updateInfo(old, false, log), { how: 'offline' });
  assert.deepEqual(updateInfo({ ...old, caps: [] }, true, log), { how: 'by-hand' });
  assert.deepEqual(updateInfo({ ...old, version: '2' }, true, log), { how: 'button' }, 'unknown versions can update when the node offers it');
  assert.deepEqual(updateInfo({ ...old, version: V }, true, log), { how: 'none' });
  assert.deepEqual(updateInfo({ id: 'workspace', version: '0.0.1', caps: [] }, true, log), { how: 'with-neon' });
  log.set('pc', { to: V, at: 1000 });
  assert.equal(updateInfo(old, true, log, 2000).how, 'updating');
  assert.deepEqual(updateInfo(old, true, log, 1000 + 11 * 60000), { how: 'button' }, 'an update that never came back offers the button again');
  log.set('pc', { to: V, at: 1000, error: 'node did not answer' });
  assert.deepEqual(updateInfo(old, true, log, 2000), { how: 'button', error: 'node did not answer' });
});
