import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOidc, seal, unseal } from '../core/auth/oidc.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const b64u = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

// A fake Authelia: discovery, authorize (auto-approves), token (checks PKCE + client secret), jwks.
async function fakeIdp({ user = { preferred_username: 'owner', name: 'The user', email: 'c@x.test' }, mutate = (c) => c, kid = 'k1', signWith } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const codes = new Map(); let base;
  const srv = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/.well-known/openid-configuration') return json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks` });
    if (u.pathname === '/jwks') return json({ keys: [jwk] });
    if (u.pathname === '/authorize') {
      const code = b64u(randomBytes(8)); codes.set(code, { challenge: u.searchParams.get('code_challenge'), nonce: u.searchParams.get('nonce'), aud: u.searchParams.get('client_id') });
      res.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=${code}&state=${u.searchParams.get('state')}` }); return res.end();
    }
    if (u.pathname === '/token') {
      let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
        const f = new URLSearchParams(b), c = codes.get(f.get('code'));
        if (!c || f.get('client_secret') !== 'sekret' || createHash('sha256').update(f.get('code_verifier')).digest('base64url') !== c.challenge) { res.writeHead(400); return res.end('{}'); }
        const now = Math.floor(Date.now() / 1000);
        const claims = mutate({ iss: base, aud: c.aud, sub: 'sub-1', iat: now, exp: now + 300, nonce: c.nonce, ...user });
        const head = b64u({ alg: 'RS256', kid, typ: 'JWT' }), body = b64u(claims);
        const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), signWith === 'other' ? other : privateKey).toString('base64url');
        json({ id_token: `${head}.${body}.${sig}`, access_token: 'x', token_type: 'Bearer' });
      }); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  return { base, close: () => { srv.closeAllConnections(); srv.close(); } };
}

async function boot(idpOpts, { allowed = ['owner'] } = {}) {
  const idp = await fakeIdp(idpOpts), key = randomBytes(32); let origin = '';
  const oidc = createOidc({ issuer: idp.base, clientId: 'neon', clientSecret: 'sekret', redirectUri: () => `${origin}/auth/callback`, allowed, sessionKey: key, secureCookie: false });
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'oidc-')), tokens: { 'ag-local': { user: 'opencode', kind: 'agent', class: 'local' } }, home: async () => ({ ok: 1 }), oidc });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); origin = `http://127.0.0.1:${srv.address().port}`;
  return { origin, key, close: () => { srv.closeAllConnections(); srv.close(); idp.close(); } };
}

// Drives the browser flow by hand: follows redirects, keeps a cookie jar.
async function signIn(origin, next) {
  const jar = {}; const take = (r) => { for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); const v = kv.slice(i + 1); if (v) jar[kv.slice(0, i)] = v; else delete jar[kv.slice(0, i)]; } };
  const cookieHdr = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  let url = `${origin}/auth/login${next ? `?next=${encodeURIComponent(next)}` : ''}`, last;
  for (let i = 0; i < 6; i++) { last = await fetch(url, { redirect: 'manual', headers: { cookie: cookieHdr() } }); take(last); const loc = last.headers.get('location'); if (!loc) break; url = loc.startsWith('http') ? loc : origin + loc; if (url.startsWith(origin) && !url.includes('/auth/')) break; }
  return { last, jar, cookie: cookieHdr, finalUrl: url };
}
const get = (origin, path, cookie, extra = {}) => fetch(origin + path, { headers: { cookie, ...extra } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

test('full sign-in: redirect to the IdP, PKCE code exchange, signed session cookie, /home works, logout ends it', async () => {
  const t = await boot();
  assert.equal((await get(t.origin, '/home', '')).status, 401);
  assert.equal((await get(t.origin, '/home', '')).body.login, '/auth/login');
  const s = await signIn(t.origin, '/home');
  assert.ok(s.jar.shell_session, 'session cookie set'); assert.equal(s.finalUrl, `${t.origin}/home`);
  assert.deepEqual((await get(t.origin, '/auth/me', s.cookie())).body, { user: 'owner', name: 'The user' });
  assert.equal((await get(t.origin, '/home', s.cookie())).status, 200);
  const out = await fetch(`${t.origin}/auth/logout`, { redirect: 'manual', headers: { cookie: s.cookie() } });
  assert.match(out.headers.getSetCookie().join(' '), /shell_session=;.*Max-Age=0/);
  t.close();
});

test('refuses: user not on the allow-list, bad signature, wrong audience, expired, wrong nonce, unknown key', async () => {
  const cases = [
    ['not allowed', { user: { preferred_username: 'mallory' } }, 403],
    ['bad signature', { signWith: 'other' }, 400],
    ['wrong audience', { mutate: (c) => ({ ...c, aud: 'someone-else' }) }, 400],
    ['expired', { mutate: (c) => ({ ...c, exp: c.iat - 3600 }) }, 400],
    ['wrong nonce', { mutate: (c) => ({ ...c, nonce: 'forged' }) }, 400],
    ['unknown key id', { kid: 'nope' }, 400],
    ['wrong issuer', { mutate: (c) => ({ ...c, iss: 'https://evil.example' }) }, 400],
  ];
  for (const [why, opts, status] of cases) {
    const t = await boot(opts); const s = await signIn(t.origin);
    assert.equal(s.last.status, status, why); assert.ok(!s.jar.shell_session, `${why}: no session`);
    t.close();
  }
});

test('callback needs the login-state cookie and a matching state; tampered or expired cookies are rejected', async () => {
  const t = await boot();
  assert.equal((await fetch(`${t.origin}/auth/callback?code=x&state=y`)).status, 400);
  const s = await signIn(t.origin);
  const bad = s.cookie().replace(/shell_session=[^.]+/, `shell_session=${Buffer.from('{"u":"owner","n":"x","exp":9999999999}').toString('base64url')}`);
  assert.equal((await get(t.origin, '/home', bad)).status, 401, 'forged payload with the old signature');
  assert.equal(unseal(t.key, seal(t.key, { u: 'a', exp: 1 })), null, 'expired');
  assert.equal(unseal(randomBytes(32), seal(t.key, { u: 'a', exp: 9999999999 })), null, 'wrong key');
  t.close();
});

test('open redirects are blocked and cookie-authenticated writes must be same-origin', async () => {
  const t = await boot();
  const evil = await signIn(t.origin, '//evil.example/x'); assert.equal(evil.finalUrl, `${t.origin}/`);
  const s = await signIn(t.origin);
  const post = (headers) => fetch(`${t.origin}/sessions/s1/read`, { method: 'POST', headers: { cookie: s.cookie(), 'content-type': 'application/json', ...headers }, body: '{"upTo":0}' }).then((r) => r.status);
  assert.equal(await post({}), 403, 'no Origin'); assert.equal(await post({ origin: 'https://evil.example' }), 403, 'foreign Origin');
  assert.equal(await post({ origin: t.origin }), 200, 'same origin');
  t.close();
});

test('agent bearer tokens still work next to Authelia sign-in, and cannot read /home', async () => {
  const t = await boot();
  assert.equal((await get(t.origin, '/sessions', '', { authorization: 'Bearer ag-local' })).status, 200);
  assert.equal((await get(t.origin, '/home', '', { authorization: 'Bearer ag-local' })).status, 403);
  t.close();
});

test('dashboard pages: unsigned browsers go to sign-in, signed-in people get the page with a strict CSP, agents are refused', async () => {
  const idp = await fakeIdp(), key = randomBytes(32); let origin = '';
  const oidc = createOidc({ issuer: idp.base, clientId: 'neon', clientSecret: 'sekret', redirectUri: () => `${origin}/auth/callback`, allowed: ['owner'], sessionKey: key, secureCookie: false });
  const web = mkdtempSync(join(tmpdir(), 'web-')); const { writeFileSync } = await import('node:fs');
  writeFileSync(join(web, 'index.html'), '<h1>hi</h1>'); writeFileSync(join(web, 'app.js'), '1'); writeFileSync(join(web, 'app.css'), 'a{}');
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'oidc-')), tokens: { 'ag-local': { user: 'o', kind: 'agent', class: 'local' } }, oidc, webDir: web });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); origin = `http://127.0.0.1:${srv.address().port}`;
  const nav = await fetch(`${origin}/`, { redirect: 'manual', headers: { accept: 'text/html' } });
  assert.equal(nav.status, 302); assert.match(nav.headers.get('location'), /^\/auth\/login/);
  assert.equal((await fetch(`${origin}/app.js`)).status, 401, 'scripts are behind sign-in too');
  const s = await signIn(origin, '/'); assert.equal(s.finalUrl, `${origin}/`);
  const page = await fetch(`${origin}/`, { headers: { cookie: s.cookie() } });
  assert.equal(page.status, 200); assert.equal(await page.text(), '<h1>hi</h1>');
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'.*frame-ancestors 'none'/); assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(`${origin}/app.css`, { headers: { cookie: s.cookie() } })).status, 200);
  assert.equal((await fetch(`${origin}/`, { headers: { authorization: 'Bearer ag-local' } })).status, 403);
  srv.closeAllConnections(); srv.close(); idp.close();
});
