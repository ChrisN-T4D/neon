import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OUTSIDE_KEYS, originOf, parseArgs, prepareHome } from '../../tools/dev-copy.mjs';

function realConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-devcopy-real-'));
  const w = (name, data) => fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
  w('neon.json', {
    port: 8900, host: '0.0.0.0', owner: { user: 'owner', name: 'Owner' }, localModel: { model: 'm' }, defaults: { chatMode: 'plan' },
    memory: { memqUrl: 'http://memory.example.test' }, phone: { gatewayUrl: 'http://phone.example.test' }, devices: { cad: {} }, brief: {}, health: {},
    office: {}, writing: {}, money: {}, maintenanceUrl: 'http://maint.example.test',
    auth: { enabled: true, redirectUri: 'https://neon.example.test/auth/callback', allowed: ['owner'], clientSecretFile: '/secret/live' },
  });
  w('engines.json', { engines: { a: {} } });
  w('projects.json', { projects: [{ id: 'p' }] });
  w('pages.json', { pages: {} });
  w('mcps.json', { servers: { live: {} } });
  w('mcps.example.json', { servers: { example: {} } });
  w('credentials.json', { credentials: { live: {} } });
  w('soul.default.md', 'soul');
  return dir;
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'neon-devcopy-home-'));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('dev copy: own config and data folders, seeded from the real config without anything that reaches outside Neon', () => {
  const real = realConfig();
  const home = tmp();
  const r = prepareHome({ home, port: 8931, self: 'http://dev.example.test:8931/', from: '', realConfigDir: real });
  assert.equal(r.configDir, path.join(home, 'config'));
  assert.equal(r.dataDir, path.join(home, 'data'));
  assert.ok(fs.statSync(r.dataDir).isDirectory());
  const neon = readJson(path.join(r.configDir, 'neon.json'));
  assert.equal(neon.port, 8931);
  assert.equal(neon.host, '0.0.0.0');
  assert.equal(neon.owner.user, 'owner');
  assert.equal(neon.defaults.chatMode, 'plan');
  for (const k of OUTSIDE_KEYS) assert.equal(k in neon, false, `${k} must not be carried over`);
  assert.deepEqual(readJson(path.join(r.configDir, 'engines.json')), { engines: { a: {} } });
  assert.deepEqual(readJson(path.join(r.configDir, 'projects.json')), { projects: [{ id: 'p' }] });
  assert.deepEqual(readJson(path.join(r.configDir, 'mcps.json')), { servers: { example: {} } }, 'MCPs start from the example, not the real list');
  assert.equal(fs.existsSync(path.join(r.configDir, 'credentials.json')), false, 'credentials are never copied');
  assert.equal(fs.readFileSync(path.join(r.configDir, 'soul.default.md'), 'utf8'), 'soul');
  assert.equal(JSON.stringify(neon).includes('/secret/live'), false, 'the real client secret path is not carried over');
});

test('dev copy: sign-in comes from the real Neon through a hand-off key that is created once and kept private', () => {
  const real = realConfig();
  const home = tmp();
  const r = prepareHome({ home, port: 8931, self: 'http://dev.example.test:8931', realConfigDir: real });
  const neon = readJson(path.join(r.configDir, 'neon.json'));
  assert.deepEqual(neon.auth.allowed, ['owner']);
  assert.equal(neon.auth.enabled, true);
  assert.equal(neon.auth.handoff.from, 'https://neon.example.test', 'default: the origin of the real redirect address');
  assert.equal(neon.auth.handoff.self, 'http://dev.example.test:8931');
  assert.equal(neon.auth.handoff.secretFile, path.join(home, 'handoff.key'));
  assert.equal('clientSecretFile' in neon.auth, false);
  const key = fs.readFileSync(r.keyFile, 'utf8').trim();
  assert.ok(key.length >= 32);
  assert.equal(fs.statSync(r.keyFile).mode & 0o777, 0o600);
  // A second run keeps the key, so the real Neon's copy of it stays valid, and keeps any file the copy has changed since.
  fs.writeFileSync(path.join(r.configDir, 'projects.json'), '{"projects":[]}');
  prepareHome({ home, port: 8932, self: 'http://dev.example.test:8932', realConfigDir: real });
  assert.equal(fs.readFileSync(r.keyFile, 'utf8').trim(), key);
  assert.equal(fs.readFileSync(path.join(r.configDir, 'projects.json'), 'utf8'), '{"projects":[]}');
  assert.equal(readJson(path.join(r.configDir, 'neon.json')).port, 8932);
});

test('dev copy: without an address of its own it listens on this machine only and has no sign-in to hand over', () => {
  const real = realConfig();
  const home = tmp();
  const r = prepareHome({ home, port: 8931, realConfigDir: real });
  const neon = readJson(path.join(r.configDir, 'neon.json'));
  assert.equal(neon.host, '127.0.0.1');
  assert.deepEqual(neon.auth, { enabled: false });
  assert.equal(r.keyFile, '');
  assert.equal(fs.existsSync(path.join(home, 'handoff.key')), false);
});

test('dev copy: refuses an address that is not http(s), or the same address as the real Neon', () => {
  const real = realConfig();
  assert.throws(() => prepareHome({ home: tmp(), port: 8931, self: 'ftp://dev.example.test', realConfigDir: real }), /http or https/);
  assert.throws(() => prepareHome({ home: tmp(), port: 8931, self: 'https://neon.example.test', realConfigDir: real }), /same address/);
  assert.throws(() => prepareHome({ home: tmp(), port: 8931, self: 'http://dev.example.test:8931', from: 'not a url', realConfigDir: fs.mkdtempSync(path.join(os.tmpdir(), 'neon-devcopy-empty-')) }), /--from is needed/);
});

test('dev copy: command line options', () => {
  assert.equal(originOf('http://dev.example.test:8931/x?y'), 'http://dev.example.test:8931');
  assert.equal(originOf('javascript:alert(1)'), '');
  const a = parseArgs(['--init', '--port', '8940', '--self', 'http://dev.example.test:8940', '--from', 'https://neon.example.test', '--home', '/x', '--host', '127.0.0.1']);
  assert.deepEqual(a, { init: true, port: 8940, self: 'http://dev.example.test:8940', from: 'https://neon.example.test', home: '/x', host: '127.0.0.1' });
  assert.equal(parseArgs([], {}).port, 8901);
  assert.equal(parseArgs([], { NEON_DEV_PORT: '8950', NEON_DEV_SELF: 'http://dev.example.test:8950' }).self, 'http://dev.example.test:8950');
  assert.throws(() => parseArgs(['--port', 'abc']), /port number/);
  assert.throws(() => parseArgs(['--port']), /needs a value/);
  assert.throws(() => parseArgs(['--nope']), /unknown option/);
});
