import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { CONFIG_DIR } from '../src/config.mjs';
import { createOidc, seal, unseal } from '../src/auth/oidc.mjs';
import { createNeonApp } from '../src/server.mjs';

const b64u = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

function mkExampleConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-oidc-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data };
}

async function fakeIdp({ user = { preferred_username: 'owner', name: 'Owner', email: 'owner@example.test' }, mutate = (c) => c, kid = 'k1', signWith } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const codes = new Map();
  let base;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (o) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (u.pathname === '/.well-known/openid-configuration') {
      return json({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
      });
    }
    if (u.pathname === '/jwks') return json({ keys: [jwk] });
    if (u.pathname === '/authorize') {
      const code = b64u(randomBytes(8));
      codes.set(code, {
        challenge: u.searchParams.get('code_challenge'),
        nonce: u.searchParams.get('nonce'),
        aud: u.searchParams.get('client_id'),
      });
      res.writeHead(302, {
        location: `${u.searchParams.get('redirect_uri')}?code=${code}&state=${u.searchParams.get('state')}`,
      });
      return res.end();
    }
    if (u.pathname === '/token') {
      let b = '';
      req.on('data', (d) => (b += d));
      req.on('end', () => {
        const f = new URLSearchParams(b);
        const c = codes.get(f.get('code'));
        if (
          !c ||
          f.get('client_secret') !== 'sekret' ||
          createHash('sha256').update(f.get('code_verifier')).digest('base64url') !== c.challenge
        ) {
          res.writeHead(400);
          return res.end('{}');
        }
        const now = Math.floor(Date.now() / 1000);
        const claims = mutate({ iss: base, aud: c.aud, sub: 'sub-1', iat: now, exp: now + 300, nonce: c.nonce, ...user });
        const head = b64u({ alg: 'RS256', kid, typ: 'JWT' });
        const body = b64u(claims);
        const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), signWith === 'other' ? other : privateKey).toString('base64url');
        json({ id_token: `${head}.${body}.${sig}`, access_token: 'x', token_type: 'Bearer' });
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  return {
    base,
    close: () => {
      srv.closeAllConnections();
      srv.close();
    },
  };
}

async function boot(idpOpts, { allowed = ['owner'] } = {}) {
  const idp = await fakeIdp(idpOpts);
  const key = randomBytes(32);
  const { dir, cfg, data } = mkExampleConfig();
  let origin = '';
  const oidc = createOidc({
    issuer: idp.base,
    clientId: 'neon',
    clientSecret: 'sekret',
    redirectUri: () => `${origin}/auth/callback`,
    allowed,
    sessionKey: key,
    secureCookie: false,
  });
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1', oidc });
  await app.start();
  origin = `http://127.0.0.1:${app.server.address().port}`;
  return {
    origin,
    key,
    app,
    async close() {
      await app.stop();
      idp.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function signIn(origin, next) {
  const jar = {};
  const take = (r) => {
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const v = kv.slice(i + 1);
      if (v) jar[kv.slice(0, i)] = v;
      else delete jar[kv.slice(0, i)];
    }
  };
  const cookieHdr = () =>
    Object.entries(jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  let url = `${origin}/auth/login${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  let last;
  for (let i = 0; i < 6; i++) {
    last = await fetch(url, { redirect: 'manual', headers: { cookie: cookieHdr() } });
    take(last);
    const loc = last.headers.get('location');
    if (!loc) break;
    url = loc.startsWith('http') ? loc : origin + loc;
    if (url.startsWith(origin) && !url.includes('/auth/')) break;
  }
  return { last, jar, cookie: cookieHdr, finalUrl: url };
}

function rawUpgrade(port, pathStr, headers = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const lines = [
        `GET ${pathStr} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ];
      sock.write(lines.join('\r\n'));
    });
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      if (buf.includes('\r\n\r\n')) {
        sock.destroy();
        resolve(buf.split('\r\n')[0]);
      }
    });
    sock.on('error', reject);
  });
}

test('OIDC gate: signed-out browsers redirect to /auth/login before seeing Neon, APIs return 401, sign-in unlocks everything, logout ends it', async () => {
  const t = await boot();
  try {
    const navHome = await fetch(`${t.origin}/`, { redirect: 'manual', headers: { accept: 'text/html' } });
    assert.equal(navHome.status, 302);
    assert.equal(navHome.headers.get('location'), '/auth/login?next=%2F');

    const navTerm = await fetch(`${t.origin}/term/main/`, { redirect: 'manual', headers: { accept: 'text/html' } });
    assert.equal(navTerm.status, 302);
    assert.equal(navTerm.headers.get('location'), '/auth/login?next=%2Fterm%2Fmain%2F');

    const apiRes = await fetch(`${t.origin}/api/projects`);
    assert.equal(apiRes.status, 401);
    assert.equal((await apiRes.json()).login, '/auth/login');

    const jsRes = await fetch(`${t.origin}/app.js`);
    assert.equal(jsRes.status, 401);

    const s = await signIn(t.origin, '/term/main/');
    assert.ok(s.jar.shell_session);
    assert.equal(s.finalUrl, `${t.origin}/term/main/`);

    const me = await fetch(`${t.origin}/auth/me`, { headers: { cookie: s.cookie() } });
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), { user: 'owner', name: 'Owner' });

    const projOk = await fetch(`${t.origin}/api/projects`, { headers: { cookie: s.cookie() } });
    assert.equal(projOk.status, 200);

    const termOk = await fetch(`${t.origin}/term/main/`, { headers: { cookie: s.cookie() } });
    assert.equal(termOk.status, 200);

    const out = await fetch(`${t.origin}/auth/logout`, { redirect: 'manual', headers: { cookie: s.cookie() } });
    assert.match(out.headers.getSetCookie().join(' '), /shell_session=;.*Max-Age=0/);
  } finally {
    await t.close();
  }
});

test('OIDC rejects unauthorized user, bad signature, wrong aud/iss/nonce, expired token, and tampered cookies', async () => {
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
    const t = await boot(opts);
    try {
      const s = await signIn(t.origin);
      assert.equal(s.last.status, status, why);
      assert.ok(!s.jar.shell_session, `${why}: no session`);
    } finally {
      await t.close();
    }
  }

  const t = await boot();
  try {
    assert.equal((await fetch(`${t.origin}/auth/callback?code=x&state=y`)).status, 400);
    const s = await signIn(t.origin);
    const bad = s.cookie().replace(
      /shell_session=[^.]+/,
      `shell_session=${Buffer.from('{"u":"owner","n":"x","exp":9999999999}').toString('base64url')}`
    );
    assert.equal((await fetch(`${t.origin}/api/projects`, { headers: { cookie: bad } })).status, 401);
    assert.equal(unseal(t.key, seal(t.key, { u: 'a', exp: 1 })), null);
    assert.equal(unseal(randomBytes(32), seal(t.key, { u: 'a', exp: 9999999999 })), null);
  } finally {
    await t.close();
  }
});

test('OIDC blocks open redirects, enforces same-origin on writes and WebSocket upgrades, while /node/* and /mcp/* keep working', async () => {
  const t = await boot();
  try {
    const evil = await signIn(t.origin, '//evil.example/x');
    assert.equal(evil.finalUrl, `${t.origin}/`);

    const s = await signIn(t.origin);
    const post = (headers) =>
      fetch(`${t.origin}/api/tokens`, {
        method: 'POST',
        headers: { cookie: s.cookie(), 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ name: 'test_tok', value: 'secret-value' }),
      }).then((r) => r.status);

    assert.equal(await post({}), 403, 'no Origin');
    assert.equal(await post({ origin: 'https://evil.example' }), 403, 'foreign Origin');
    assert.equal(await post({ origin: t.origin }), 201, 'same Origin');

    // WebSocket upgrade to /term must be rejected when unsigned or foreign origin
    const port = t.app.server.address().port;
    const wsNoAuth = await rawUpgrade(port, '/term/main/raw/ws');
    assert.match(wsNoAuth, /401 Unauthorized/);
    const wsBadOrigin = await rawUpgrade(port, '/term/main/raw/ws', {
      Cookie: s.cookie(),
      Origin: 'https://evil.example',
    });
    assert.match(wsBadOrigin, /403 Forbidden/);

    // Device node routes bypass browser OIDC and use pairing/bearer token auth
    const pairCode = t.app.nodeHub.createPairingCode({ name: 'test-pc', platform: 'windows' });
    const pairRes = await fetch(`${t.origin}/node/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: pairCode.code, hostname: 'test-host' }),
    });
    assert.equal(pairRes.status, 200);
    const paired = await pairRes.json();
    const helloRes = await fetch(`${t.origin}/node/hello`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${paired.token}` },
      body: JSON.stringify({ hostname: 'test-host', caps: [] }),
    });
    assert.equal(helloRes.status, 200);

    // Local /mcp/core works from loopback without browser cookie
    const mcpRes = await fetch(`${t.origin}/mcp/core`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(mcpRes.status, 200);
  } finally {
    await t.close();
  }
});
