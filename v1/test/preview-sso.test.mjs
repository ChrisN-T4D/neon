import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ProjectRegistry } from '../src/projects/registry.mjs';
import { TokenStore } from '../src/tokens/store.mjs';
import { createPreviewProxy } from '../src/proxy/preview.mjs';
import { createNeonApp } from '../src/server.mjs';

const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)),
  );

const closeServer = (server) => new Promise((resolve) => server.close(() => resolve()));

function mkTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-preview-sso-'));
  const configDir = path.join(root, 'config');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  return { root, configDir, dataDir };
}

function sendRawUpgrade(port, reqPath, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const lines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
      ];
      sock.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\r\n\r\n')) {
        sock.end();
        resolve(buf);
      }
    });
    sock.on('error', reject);
  });
}

test('ProjectRegistry persists, updates, and clears previewSsoToken', () => {
  const { root, configDir } = mkTempWorkspace();
  try {
    const reg = new ProjectRegistry({ configDir });
    const added = reg.add({
      id: 'alpha-app',
      name: 'Alpha App',
      path: root,
      previewUrl: 'http://127.0.0.1:8110',
      previewSsoToken: ' Dev-SSO-Alpha ',
    });
    assert.equal(added.previewSsoToken, 'dev-sso-alpha');

    const reloaded = new ProjectRegistry({ configDir });
    assert.equal(reloaded.get('alpha-app')?.previewSsoToken, 'dev-sso-alpha');

    reloaded.update('alpha-app', { previewSsoToken: 'dev-sso-updated' });
    assert.equal(new ProjectRegistry({ configDir }).get('alpha-app')?.previewSsoToken, 'dev-sso-updated');

    reloaded.update('alpha-app', { previewSsoToken: '' });
    assert.equal(new ProjectRegistry({ configDir }).get('alpha-app')?.previewSsoToken, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ProjectRegistry persists, updates, and clears previewDirect (frame the address itself)', () => {
  const { root, configDir } = mkTempWorkspace();
  try {
    const reg = new ProjectRegistry({ configDir });
    assert.equal(reg.add({ id: 'plain', name: 'Plain', path: root }).previewDirect, undefined);
    const added = reg.add({ id: 'beta-app', name: 'Beta App', path: root, previewUrl: 'https://dev.example/', previewDirect: true });
    assert.equal(added.previewDirect, true);
    // Only a real true is kept: a string from a sloppy client does not switch the frame mode.
    assert.equal(reg.add({ id: 'sloppy', name: 'Sloppy', path: root, previewDirect: 'yes' }).previewDirect, undefined);

    const reloaded = new ProjectRegistry({ configDir });
    assert.equal(reloaded.get('beta-app')?.previewDirect, true);
    assert.equal(reloaded.list().find((p) => p.id === 'beta-app')?.previewDirect, true);

    // A patch without the field leaves it alone; a non-boolean is ignored; false clears it.
    reloaded.update('beta-app', { previewUrl: 'https://dev.example/app' });
    assert.equal(new ProjectRegistry({ configDir }).get('beta-app')?.previewDirect, true);
    reloaded.update('beta-app', { previewDirect: 'no' });
    assert.equal(new ProjectRegistry({ configDir }).get('beta-app')?.previewDirect, true);
    reloaded.update('beta-app', { previewDirect: false });
    assert.equal(new ProjectRegistry({ configDir }).get('beta-app')?.previewDirect, undefined);
    reloaded.update('beta-app', { previewDirect: true });
    assert.equal(new ProjectRegistry({ configDir }).get('beta-app')?.previewDirect, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preview proxy injects dev SSO headers for allowed users, strips spoofed headers, and preserves Authorization', async () => {
  const { root, configDir, dataDir } = mkTempWorkspace();
  const seenHttp = [];
  const seenUpgrade = [];

  const upstream = http.createServer((req, res) => {
    seenHttp.push({ url: req.url, method: req.method, headers: { ...req.headers } });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  upstream.on('upgrade', (req, socket) => {
    seenUpgrade.push({ url: req.url, headers: { ...req.headers } });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.end();
  });

  const upstreamUrl = await listen(upstream);
  const projectRegistry = new ProjectRegistry({ configDir });
  projectRegistry.add({ id: 'alpha-app', name: 'Alpha', path: root, previewUrl: upstreamUrl, previewSsoToken: 'dev-sso-alpha' });
  projectRegistry.add({ id: 'beta-app', name: 'Beta', path: root, previewUrl: upstreamUrl, previewSsoToken: 'dev-sso-beta' });
  projectRegistry.add({ id: 'gamma-app', name: 'Gamma', path: root, previewUrl: upstreamUrl, previewSsoToken: 'dev-sso-gamma' });
  projectRegistry.add({ id: 'plain-app', name: 'Plain', path: root, previewUrl: upstreamUrl });
  projectRegistry.add({ id: 'short-key-app', name: 'Short', path: root, previewUrl: upstreamUrl, previewSsoToken: 'short-tok' });
  projectRegistry.add({ id: 'missing-key-app', name: 'Missing', path: root, previewUrl: upstreamUrl, previewSsoToken: 'no-such-token' });

  const tokenStore = new TokenStore({ dataDir });
  const alphaKey = 'a'.repeat(40);
  const betaKey = 'b'.repeat(40);
  const gammaKey = 'g'.repeat(40);
  tokenStore.set('dev-sso-alpha', alphaKey);
  tokenStore.set('dev-sso-beta', betaKey);
  tokenStore.set('dev-sso-gamma', gammaKey);
  tokenStore.set('short-tok', 'too-short-key');

  const proxy = createPreviewProxy({
    projectRegistry,
    tokenStore,
    allowedSsoUsers: ['alex'],
  });

  let currentAuthUser = { user: 'alex', name: 'Alex' };
  const front = http.createServer((req, res) => {
    proxy.proxyHttp(req, res, new URL(req.url, 'http://localhost'), currentAuthUser);
  });
  front.on('upgrade', (req, socket, head) => {
    proxy.proxyUpgrade(req, socket, head, currentAuthUser);
  });
  const frontBase = await listen(front);
  const frontPort = new URL(frontBase).port;

  const spoofHeaders = {
    'x-lab-sso-key': 'spoofed-key-should-be-dropped',
    'remote-email': 'attacker@evil.example',
    'remote-groups': 'admins,root',
    'remote-user': 'attacker',
    'x-auth-request-user': 'attacker',
    'x-authenticated-user': 'attacker',
    'x-authenticated-email': 'attacker@evil.example',
    'x-neon-user': 'attacker',
    authorization: 'Bearer spa-jwt-123',
  };

  try {
    // 1. All three configured projects receive their own stored key + verified owner identity
    for (const [id, expectedKey] of [
      ['alpha-app', alphaKey],
      ['beta-app', betaKey],
      ['gamma-app', gammaKey],
    ]) {
      const r = await fetch(`${frontBase}/preview/${id}/api/check`, {
        method: 'POST',
        headers: spoofHeaders,
      });
      assert.equal(r.status, 200);
      const last = seenHttp.at(-1);
      assert.equal(last.headers['x-lab-sso-key'], expectedKey);
      assert.equal(last.headers['remote-email'], 'alex');
      assert.equal(last.headers['remote-groups'], 'admins');
      assert.equal(last.headers['remote-user'], undefined);
      assert.equal(last.headers['x-auth-request-user'], undefined);
      assert.equal(last.headers['x-authenticated-user'], undefined);
      assert.equal(last.headers['x-authenticated-email'], undefined);
      assert.equal(last.headers['x-neon-user'], undefined);
      assert.equal(last.headers.authorization, 'Bearer spa-jwt-123');
    }

    // 2. Rotating a token in TokenStore takes effect immediately without rebuilding the proxy
    const rotatedKey = 'r'.repeat(48);
    tokenStore.set('dev-sso-alpha', rotatedKey);
    await fetch(`${frontBase}/preview/alpha-app/account`);
    assert.equal(seenHttp.at(-1).headers['x-lab-sso-key'], rotatedKey);

    // 3. Non-SSO, short-key, and missing-key projects never get SSO headers and still strip spoofed headers
    for (const id of ['plain-app', 'short-key-app', 'missing-key-app']) {
      await fetch(`${frontBase}/preview/${id}/`, { headers: spoofHeaders });
      const last = seenHttp.at(-1);
      assert.equal(last.headers['x-lab-sso-key'], undefined);
      assert.equal(last.headers['remote-email'], undefined);
      assert.equal(last.headers['remote-groups'], undefined);
      assert.equal(last.headers['remote-user'], undefined);
      assert.equal(last.headers['x-auth-request-user'], undefined);
      assert.equal(last.headers['x-authenticated-user'], undefined);
      assert.equal(last.headers['x-authenticated-email'], undefined);
      assert.equal(last.headers['x-neon-user'], undefined);
    }

    // 4. Unauthenticated (null) and disallowed users fail closed
    for (const badUser of [null, { user: 'someone-else' }]) {
      currentAuthUser = badUser;
      await fetch(`${frontBase}/preview/alpha-app/`, { headers: spoofHeaders });
      const last = seenHttp.at(-1);
      assert.equal(last.headers['x-lab-sso-key'], undefined);
      assert.equal(last.headers['remote-email'], undefined);
      assert.equal(last.headers['remote-groups'], undefined);
    }

    // 5. WebSocket upgrade injects SSO headers for allowed user and strips spoofed headers
    currentAuthUser = { user: 'alex', name: 'Alex' };
    const wsOk = await sendRawUpgrade(frontPort, '/preview/beta-app/ws', spoofHeaders);
    assert.match(wsOk, /^HTTP\/1\.1 101 /);
    const up1 = seenUpgrade.at(-1);
    assert.equal(up1.headers['x-lab-sso-key'], betaKey);
    assert.equal(up1.headers['remote-email'], 'alex');
    assert.equal(up1.headers['remote-groups'], 'admins');
    assert.equal(up1.headers['remote-user'], undefined);
    assert.equal(up1.headers['x-auth-request-user'], undefined);
    assert.equal(up1.headers['x-neon-user'], undefined);

    // 6. WebSocket upgrade fails closed when unauthenticated or on non-SSO project
    currentAuthUser = null;
    await sendRawUpgrade(frontPort, '/preview/beta-app/ws', spoofHeaders);
    const up2 = seenUpgrade.at(-1);
    assert.equal(up2.headers['x-lab-sso-key'], undefined);
    assert.equal(up2.headers['remote-email'], undefined);
    assert.equal(up2.headers['remote-groups'], undefined);
  } finally {
    await closeServer(front);
    await closeServer(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createNeonApp wires OIDC authUser into /preview/ and stays fail-closed when OIDC is disabled', async () => {
  const { root, configDir, dataDir } = mkTempWorkspace();
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ headers: { ...req.headers } });
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const upstreamUrl = await listen(upstream);

  fs.writeFileSync(
    path.join(configDir, 'neon.json'),
    JSON.stringify({
      port: 0,
      host: '127.0.0.1',
      owner: { user: 'alex', name: 'Alex' },
      auth: { enabled: false, allowed: ['alex'] },
    }),
  );
  fs.writeFileSync(path.join(configDir, 'engines.json'), JSON.stringify({ engines: {} }));
  fs.writeFileSync(path.join(configDir, 'mcps.json'), JSON.stringify({ servers: {} }));
  fs.writeFileSync(path.join(configDir, 'pages.json'), JSON.stringify({ pages: {} }));
  fs.writeFileSync(path.join(configDir, 'credentials.json'), JSON.stringify({ credentials: {} }));
  fs.writeFileSync(
    path.join(configDir, 'projects.json'),
    JSON.stringify({
      projects: [
        {
          id: 'alpha-app',
          name: 'Alpha App',
          path: root,
          previewUrl: upstreamUrl,
          previewSsoToken: 'dev-sso-alpha',
        },
      ],
    }),
  );

  const tokenStore = new TokenStore({ dataDir });
  const key = 'k'.repeat(40);
  tokenStore.set('dev-sso-alpha', key);

  const appWithOidc = createNeonApp({
    configDir,
    dataDir,
    port: 0,
    host: '127.0.0.1',
    oidc: {
      async handle() {
        return false;
      },
      userFrom(req) {
        return req.headers['x-test-session'] === 'alex' ? { user: 'alex', name: 'Alex' } : null;
      },
    },
  });

  const appWithoutOidc = createNeonApp({
    configDir,
    dataDir,
    port: 0,
    host: '127.0.0.1',
    oidc: null,
  });

  await appWithOidc.start();
  await appWithoutOidc.start();
  const oidcPort = appWithOidc.server.address().port;
  const noOidcPort = appWithoutOidc.server.address().port;
  try {
    const r1 = await fetch(`http://127.0.0.1:${oidcPort}/preview/alpha-app/`, {
      headers: {
        'x-test-session': 'alex',
        'x-lab-sso-key': 'spoof',
        'remote-email': 'spoof',
      },
    });
    assert.equal(r1.status, 200);
    assert.equal(seen.at(-1).headers['x-lab-sso-key'], key);
    assert.equal(seen.at(-1).headers['remote-email'], 'alex');
    assert.equal(seen.at(-1).headers['remote-groups'], 'admins');

    const r2 = await fetch(`http://127.0.0.1:${noOidcPort}/preview/alpha-app/`, {
      headers: {
        'x-lab-sso-key': 'spoof',
        'remote-email': 'alex',
        'remote-groups': 'admins',
      },
    });
    assert.equal(r2.status, 200);
    assert.equal(seen.at(-1).headers['x-lab-sso-key'], undefined);
    assert.equal(seen.at(-1).headers['remote-email'], undefined);
    assert.equal(seen.at(-1).headers['remote-groups'], undefined);
  } finally {
    await appWithOidc.stop();
    await appWithoutOidc.stop();
    await closeServer(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
