import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR } from '../src/config.mjs';
import { createHandoffAuth, createOidc, resolveOidc, seal, unseal } from '../src/auth/oidc.mjs';
import { createNeonApp } from '../src/server.mjs';

const LIVE = 'https://neon.example.test';
const COPY = 'http://dev.example.test:8901';
const SECRET = 's'.repeat(48);
const LIVE_KEY = 'l'.repeat(32);
const COPY_KEY = 'c'.repeat(32);

const issuer = (over = {}) =>
  createOidc({
    issuer: 'https://idp.example.test',
    clientId: 'neon',
    clientSecret: 'x',
    redirectUri: `${LIVE}/auth/callback`,
    allowed: ['owner'],
    sessionKey: LIVE_KEY,
    handoff: { copies: [COPY], secret: SECRET },
    ...over,
  });
const copyAuth = (over = {}) =>
  createHandoffAuth({ from: LIVE, self: COPY, secret: SECRET, allowed: ['owner'], sessionKey: COPY_KEY, ...over });

const signedIn = (user = 'owner') => `shell_session=${seal(LIVE_KEY, { u: user, n: 'Owner', exp: Date.now() / 1000 + 600 })}`;

async function call(auth, target, cookie) {
  const res = { status: 0, headers: {}, body: '' };
  res.writeHead = (code, h = {}) => {
    res.status = code;
    res.headers = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  };
  res.end = (b = '') => {
    res.body = String(b);
  };
  const handled = await auth.handle({ headers: cookie ? { cookie } : {} }, res, new URL(target, LIVE));
  return { handled, res };
}

const ticketFrom = (location) => new URL(location).searchParams.get('t');
const accept = (ticket, next = '/') => `/auth/handoff/accept?${new URLSearchParams({ t: ticket, next })}`;

test('main Neon: a signed-out browser is sent to sign in first, then back to the hand-off', async () => {
  const { res } = await call(issuer(), `/auth/handoff?to=${encodeURIComponent(COPY)}&next=%2Fx`);
  assert.equal(res.status, 302);
  assert.ok(res.headers.location.startsWith('/auth/login?next='));
  assert.equal(decodeURIComponent(res.headers.location.split('next=')[1]), `/auth/handoff?to=${encodeURIComponent(COPY)}&next=%2Fx`);
});

test('main Neon: a signed-in browser gets a one-minute ticket for the dev copy, and only for it', async () => {
  const before = Date.now() / 1000;
  const { res } = await call(issuer(), `/auth/handoff?to=${encodeURIComponent(COPY)}&next=%2Fprojects`, signedIn());
  assert.equal(res.status, 302);
  assert.ok(res.headers.location.startsWith(`${COPY}/auth/handoff/accept?`));
  assert.equal(new URL(res.headers.location).searchParams.get('next'), '/projects');
  const t = unseal(SECRET, ticketFrom(res.headers.location));
  assert.equal(t.u, 'owner');
  assert.equal(t.aud, COPY);
  assert.ok(t.jti);
  assert.ok(t.exp - before <= 61 && t.exp > before);
});

test('main Neon: it refuses any address that is not a listed dev copy, so it is never an open redirect', async () => {
  for (const to of ['https://evil.example.test', 'http://dev.example.test:9999', 'javascript:alert(1)', '', 'not a url']) {
    const { res } = await call(issuer(), `/auth/handoff?to=${encodeURIComponent(to)}`, signedIn());
    assert.equal(res.status, 400, to);
    assert.equal(res.headers.location, undefined, to);
  }
});

test('main Neon: next can only be a path on the dev copy', async () => {
  for (const next of ['//evil.example.test/x', 'https://evil.example.test', '\\\\evil']) {
    const { res } = await call(issuer(), `/auth/handoff?to=${encodeURIComponent(COPY)}&next=${encodeURIComponent(next)}`, signedIn());
    assert.equal(new URL(res.headers.location).searchParams.get('next'), '/', next);
  }
});

test('main Neon: with no dev copies configured the route does not exist', async () => {
  const { res } = await call(issuer({ handoff: null }), `/auth/handoff?to=${encodeURIComponent(COPY)}`, signedIn());
  assert.equal(res.status, 404);
});

test('dev copy: sign-in goes to the main Neon with its own address and the page it wanted', async () => {
  const { res } = await call(copyAuth(), '/auth/login?next=%2Fambient');
  assert.equal(res.status, 302);
  const to = new URL(res.headers.location);
  assert.equal(`${to.origin}${to.pathname}`, `${LIVE}/auth/handoff`);
  assert.equal(to.searchParams.get('to'), COPY);
  assert.equal(to.searchParams.get('next'), '/ambient');
});

async function mintTicket(over = {}) {
  const { res } = await call(issuer(over), `/auth/handoff?to=${encodeURIComponent(COPY)}`, signedIn());
  return ticketFrom(res.headers.location);
}

test('dev copy: a valid ticket signs the person in once, with a cookie of its own', async () => {
  const auth = copyAuth();
  const ticket = await mintTicket();
  const { res } = await call(auth, accept(ticket, '/ambient'));
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/ambient');
  const cookie = res.headers['set-cookie'][0];
  assert.match(cookie, /^shell_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.doesNotMatch(cookie, /Secure/, 'an http dev copy cannot keep a Secure cookie');
  const user = auth.userFrom({ headers: { cookie: cookie.split(';')[0] } });
  assert.deepEqual(user, { user: 'owner', name: 'Owner' });
  // The main Neon's own session cookie means nothing to the copy.
  assert.equal(auth.userFrom({ headers: { cookie: signedIn() } }), null);
  // Replaying the same link is refused.
  const again = await call(auth, accept(ticket));
  assert.equal(again.res.status, 403);
  assert.equal(again.res.headers['set-cookie'], undefined);
});

test('dev copy: an https dev copy keeps the Secure cookie flag', async () => {
  const auth = createHandoffAuth({ from: LIVE, self: 'https://dev.example.test', secret: SECRET, allowed: ['owner'], sessionKey: COPY_KEY, secureCookie: true });
  const ticket = unseal(SECRET, ticketFrom((await call(issuer({ handoff: { copies: ['https://dev.example.test'], secret: SECRET } }), `/auth/handoff?to=${encodeURIComponent('https://dev.example.test')}`, signedIn())).res.headers.location));
  assert.equal(ticket.aud, 'https://dev.example.test');
  const { res } = await call(auth, accept(seal(SECRET, ticket)));
  assert.match(res.headers['set-cookie'][0], /Secure/);
});

test('dev copy: it turns away a bad ticket without setting a cookie', async () => {
  const good = await mintTicket();
  const now = Date.now() / 1000;
  const make = (over) => seal(SECRET, { u: 'owner', n: 'Owner', aud: COPY, jti: 'j' + Math.random(), exp: now + 30, ...over });
  const cases = {
    'garbage': 'abc.def',
    'missing': '',
    'wrong secret': seal('x'.repeat(48), { u: 'owner', aud: COPY, jti: 'a', exp: now + 30 }),
    'tampered': `${good.split('.')[0]}x.${good.split('.')[1]}`,
    'expired': make({ exp: now - 5 }),
    'meant for another address': make({ aud: 'http://other.example.test:8901' }),
    'meant for no address': make({ aud: undefined }),
    'a person who is not allowed': make({ u: 'stranger' }),
    'no ticket id': make({ jti: undefined }),
    'valid for hours': make({ exp: now + 7200 }),
  };
  for (const [name, ticket] of Object.entries(cases)) {
    const { res } = await call(copyAuth(), accept(ticket));
    assert.equal(res.status, 403, name);
    assert.equal(res.headers['set-cookie'], undefined, name);
  }
});

test('dev copy: sign-out clears the cookie, and /auth/me reports who is signed in', async () => {
  const auth = copyAuth();
  const out = await call(auth, '/auth/logout');
  assert.match(out.res.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await call(auth, '/auth/me')).res.status, 401);
  const { res } = await call(auth, accept(await mintTicket()));
  const me = await call(auth, '/auth/me', res.headers['set-cookie'][0].split(';')[0]);
  assert.equal(me.res.status, 200);
  assert.equal(JSON.parse(me.res.body).user, 'owner');
});

test('dev copy: paths outside /auth are left to the server', async () => {
  assert.equal((await call(copyAuth(), '/api/chat')).handled, false);
});

function mkDirs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-handoff-'));
  const cfg = path.join(dir, 'config');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data: path.join(dir, 'data') };
}

test('resolveOidc builds the dev copy from config, and the main Neon only when its secret is real', () => {
  const { dir, data } = mkDirs();
  try {
    const keyFile = path.join(dir, 'handoff.key');
    fs.writeFileSync(keyFile, SECRET);
    const shortFile = path.join(dir, 'short.key');
    fs.writeFileSync(shortFile, 'short');

    const dev = resolveOidc({ authConfig: { enabled: true, allowed: ['owner'], handoff: { from: LIVE, self: COPY, secretFile: keyFile } }, dataDir: data, env: {} });
    assert.equal(typeof dev.handle, 'function');
    assert.equal(typeof dev.userFrom, 'function');

    assert.throws(() => resolveOidc({ authConfig: { enabled: true, handoff: { from: LIVE, self: COPY, secretFile: shortFile } }, dataDir: data, env: {} }), /secret/);
    assert.throws(() => resolveOidc({ authConfig: { enabled: true, handoff: { from: LIVE, self: 'nope', secretFile: keyFile } }, dataDir: data, env: {} }), /self/);

    const main = { enabled: true, issuer: 'https://idp.example.test', clientSecret: 'x', redirectUri: `${LIVE}/auth/callback`, allowed: ['owner'] };
    const live = resolveOidc({ authConfig: { ...main, handoff: { copies: [COPY], secretFile: keyFile } }, dataDir: data, env: {} });
    // Live Neon must still start when the secret is missing; it just does not offer the hand-off.
    const quiet = resolveOidc({ authConfig: { ...main, handoff: { copies: [COPY], secretFile: shortFile } }, dataDir: data, env: {} });
    assert.ok(live && quiet);
    const asked = (o) => call(o, `/auth/handoff?to=${encodeURIComponent(COPY)}`, `shell_session=${seal(fs.readFileSync(path.join(data, 'auth', 'session.key'), 'utf8').trim(), { u: 'owner', n: 'Owner', exp: Date.now() / 1000 + 600 })}`);
    return Promise.all([asked(live), asked(quiet)]).then(([a, b]) => {
      assert.equal(a.res.status, 302);
      assert.equal(b.res.status, 404);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test('a running dev copy: signed-out browsers are bounced to the main Neon, a ticket opens the door once', async () => {
  const { dir, cfg, data } = mkDirs();
  const port = await freePort();
  const self = `http://127.0.0.1:${port}`;
  const app = createNeonApp({
    configDir: cfg,
    dataDir: data,
    port,
    host: '127.0.0.1',
    quotaPollMs: 0,
    oidc: createHandoffAuth({ from: LIVE, self, secret: SECRET, allowed: ['owner'], sessionKey: COPY_KEY }),
  });
  app.schedules.runNow = async () => ({ skipped: true });
  await app.start();
  try {
    const get = (p, init = {}) => fetch(`${self}${p}`, { redirect: 'manual', ...init });
    // The page and the API are both closed to a browser that has not signed in.
    const page = await get('/ambient', { headers: { accept: 'text/html' } });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/auth/login?next=%2Fambient');
    assert.equal((await get('/api/projects')).status, 401);
    const login = await get('/auth/login?next=%2Fambient');
    const bounce = new URL(login.headers.get('location'));
    assert.equal(bounce.origin, LIVE);
    assert.equal(bounce.searchParams.get('to'), self);

    // The main Neon mints the ticket for this exact address; the copy turns it into its own session.
    const { res } = await call(issuer({ handoff: { copies: [self], secret: SECRET } }), `/auth/handoff?to=${encodeURIComponent(self)}&next=%2Fambient`, signedIn());
    const ticketUrl = new URL(res.headers.location);
    assert.equal(ticketUrl.origin, self);
    const accepted = await get(`${ticketUrl.pathname}${ticketUrl.search}`);
    assert.equal(accepted.status, 302);
    assert.equal(accepted.headers.get('location'), '/ambient');
    const cookie = accepted.headers.get('set-cookie').split(';')[0];
    assert.equal((await get('/api/projects', { headers: { cookie } })).status, 200);
    // The same link a second time is dead.
    assert.equal((await get(`${ticketUrl.pathname}${ticketUrl.search}`)).status, 403);
    // A ticket minted for another address never works here.
    const other = await call(issuer(), `/auth/handoff?to=${encodeURIComponent(COPY)}`, signedIn());
    const otherUrl = new URL(other.res.headers.location);
    assert.equal((await get(`${otherUrl.pathname}${otherUrl.search}`)).status, 403);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
