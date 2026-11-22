import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { readTrayConfig, parseLinkLine, nextDelay, grow, allowed, FIRST, MAX } = require('../devices/agents/tray/link.js');

const fakeFs = (files) => ({ readFileSync: (p) => { const k = Object.keys(files).find((f) => p.endsWith(f)); if (!k) throw new Error('ENOENT'); return files[k]; } });
const HOME = '/home/u';

test('the address comes from the pairing, tray.json overrides it, and the token is not carried', () => {
  const paired = JSON.stringify({ url: 'https://neon.example.com/', token: 'tok-secret', name: 'my-pc' });
  const c = readTrayConfig(HOME, fakeFs({ 'config.json': paired }));
  assert.equal(c.url, 'https://neon.example.com');
  assert.equal(c.paired, true); assert.equal(c.name, 'my-pc');
  assert.deepEqual(c.allowedOrigins, ['https://neon.example.com']);
  assert.equal(c.nodeDir, join(HOME, 'neon-node'));
  assert.ok(!JSON.stringify(c).includes('tok-secret'));
  const o = readTrayConfig(HOME, fakeFs({ 'config.json': paired, 'tray.json': JSON.stringify({ hotkey: 'Ctrl+Q', node: false, extraOrigins: ['https://auth.example.com/login', 'not a url'] }) }));
  assert.equal(o.hotkey, 'Ctrl+Q'); assert.equal(o.node, false);
  assert.deepEqual(o.allowedOrigins, ['https://neon.example.com', 'https://auth.example.com']);
});

test('an unpaired PC has no address and no windows', () => {
  const c = readTrayConfig(HOME, fakeFs({}));
  assert.equal(c.url, null); assert.equal(c.paired, false); assert.deepEqual(c.allowedOrigins, []);
});

test('the node log lines move the link state', () => {
  assert.deepEqual(parseLinkLine('2026-11-21T20:00:00.000Z connected to https://neon.example.com as my-pc paired node'), { state: 'connected', detail: '' });
  assert.deepEqual(parseLinkLine('2026-11-21T20:00:00.000Z disconnected: hello refused (401)'), { state: 'reconnecting', detail: 'hello refused (401)' });
  assert.equal(parseLinkLine('2026-11-21T20:00:00.000Z stream ended').state, 'reconnecting');
  assert.equal(parseLinkLine('2026-11-21T20:00:00.000Z something else'), null);
});

test('restart backoff doubles to a minute and resets after a long run', () => {
  assert.equal(grow(FIRST), 4000); assert.equal(grow(40000), MAX);
  assert.equal(nextDelay(32000, 10000), 32000);
  assert.equal(nextDelay(32000, 6 * 60 * 1000), FIRST);
});

test('windows load only the exact allowed origins', () => {
  const o = ['https://neon.example.com'];
  assert.ok(allowed(o, 'https://neon.example.com/#/chat'));
  assert.ok(!allowed(o, 'https://neon.example.com.evil.net/'));
  assert.ok(!allowed(o, 'http://neon.example.com/'));
  assert.ok(!allowed(o, 'garbage'));
});
