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

// ---- the sign-in server: looked up from Neon, never built in ----
const { signInOriginFrom, signInOrigin, findSignIn, withExtraOrigin } = require('../devices/agents/tray/link.js');

test('a redirect from Neon to another HTTPS host names the sign-in server; one that stays on Neon or is plain HTTP does not', () => {
  const neon = 'https://neon.example.com';
  assert.equal(signInOriginFrom(neon, 'https://auth.example.com/api/oidc/authorization?client_id=neon'), 'https://auth.example.com');
  assert.equal(signInOriginFrom(neon, '/auth/login?next=%2F'), null);
  assert.equal(signInOriginFrom(neon, 'https://neon.example.com/x'), null);
  assert.equal(signInOriginFrom(neon, 'http://auth.example.com/'), null);
  assert.equal(signInOriginFrom(neon, 'https://u:p@auth.example.com/'), null);
  assert.equal(signInOriginFrom(neon, null), null);
});

test('a typed sign-in server becomes an HTTPS origin, or nothing', () => {
  assert.equal(signInOrigin('auth.example.com'), 'https://auth.example.com');
  assert.equal(signInOrigin(' https://auth.example.com/login?rd=x '), 'https://auth.example.com');
  assert.equal(signInOrigin('https://auth.example.com:8443/'), 'https://auth.example.com:8443');
  assert.equal(signInOrigin('http://auth.example.com'), null);
  assert.equal(signInOrigin('ftp://auth.example.com'), null);
  assert.equal(signInOrigin(''), null);
  assert.equal(signInOrigin(undefined), null);
});

test('findSignIn reads (does not follow) Neon\'s sign-in redirect, falls back to the front page, and gives up quietly', async () => {
  const calls = [];
  const fake = (routes) => async (url, opts) => {
    calls.push({ url, redirect: opts.redirect });
    const r = routes[new URL(url).pathname];
    if (r instanceof Error) throw r;
    return { status: r?.status ?? 404, headers: { get: (h) => (h === 'location' ? r?.location ?? null : null) }, body: null };
  };
  assert.equal(await findSignIn('https://neon.example.com', fake({ '/auth/login': { status: 302, location: 'https://auth.example.com/api/oidc/authorization?x=1' } })), 'https://auth.example.com');
  assert.deepEqual(calls[0], { url: 'https://neon.example.com/auth/login?next=%2F', redirect: 'manual' });
  // a proxy in front (forward auth) redirects the front page instead
  assert.equal(await findSignIn('https://neon.example.com', fake({ '/': { status: 302, location: 'https://login.example.org/?rd=x' } })), 'https://login.example.org');
  // no other server, or Neon cannot be reached
  assert.equal(await findSignIn('https://neon.example.com', fake({ '/auth/login': { status: 302, location: '/' }, '/': { status: 200 } })), null);
  assert.equal(await findSignIn('https://neon.example.com', fake({ '/auth/login': new Error('self-signed certificate'), '/': new Error('ECONNREFUSED') })), null);
});

test('the confirmed sign-in server is added to tray.json\'s extraOrigins once, keeping every other setting', () => {
  const t = { hotkey: 'Ctrl+Q', extraOrigins: ['https://other.example.com'] };
  const n = withExtraOrigin(t, 'https://auth.example.com');
  assert.deepEqual(n, { hotkey: 'Ctrl+Q', extraOrigins: ['https://other.example.com', 'https://auth.example.com'] });
  assert.equal(withExtraOrigin(n, 'https://auth.example.com'), n);
  assert.deepEqual(withExtraOrigin(null, 'https://auth.example.com'), { extraOrigins: ['https://auth.example.com'] });
  assert.deepEqual(withExtraOrigin([], 'https://auth.example.com'), { extraOrigins: ['https://auth.example.com'] });
  // what readTrayConfig then allows in the windows
  const c = readTrayConfig(HOME, fakeFs({ 'config.json': JSON.stringify({ url: 'https://neon.example.com', name: 'pc' }), 'tray.json': JSON.stringify(n) }));
  assert.ok(allowed(c.allowedOrigins, 'https://auth.example.com/api/oidc/authorization'));
  assert.ok(!allowed(c.allowedOrigins, 'https://auth.someone-else.com/'));
});

// ---- one version for Neon, the phone app and this PC ----
const { isNewer } = require('../devices/agents/tray/link.js');

test('the node\'s "neon version" line tells the tray Neon\'s version, and the tray offers an update only when Neon is newer', () => {
  assert.deepEqual(parseLinkLine('2026-11-28T22:00:00.000Z neon version 0.9.14 (this device 0.9.13)'), { neonVersion: '0.9.14' });
  assert.equal(parseLinkLine('2026-11-28T22:00:00.000Z neon version two'), null);
  assert.equal(isNewer('0.9.14', '0.9.13'), true);
  assert.equal(isNewer('0.10.0', '0.9.13'), true);
  assert.equal(isNewer('0.9.13', '0.9.13'), false);
  assert.equal(isNewer('0.9.12', '0.9.13'), false);
  assert.equal(isNewer(undefined, '0.9.13'), false);
  assert.equal(isNewer('0.9.14', '1.0.0-dev'), false);
});
