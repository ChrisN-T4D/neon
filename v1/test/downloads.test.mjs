import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { CONFIG_DIR } from '../src/config.mjs';
import { createOidc, seal } from '../src/auth/oidc.mjs';
import { createNeonApp } from '../src/server.mjs';
import { bundleHash } from '../src/devices/downloads.mjs';

function mkExampleConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-dl-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  const dl = path.join(dir, 'downloads');
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(dl, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data, dl };
}

test('App downloads serve neon-phone.apk and neon-pc-setup.exe only to signed-in browsers and reject unknown files', async () => {
  const { dir, cfg, data, dl } = mkExampleConfig();
  fs.writeFileSync(path.join(dl, 'neon-phone.apk'), 'PK-demo-apk-payload');
  fs.writeFileSync(path.join(dl, 'neon-pc-setup.exe'), 'MZ-demo-exe-payload');
  const key = randomBytes(32);
  const oidc = createOidc({
    issuer: 'https://auth.example.test',
    clientId: 'neon',
    clientSecret: 'sekret',
    redirectUri: 'https://neon.example.test/auth/callback',
    allowed: ['owner'],
    sessionKey: key,
    secureCookie: false,
  });
  const cookie = `shell_session=${seal(key, { u: 'owner', n: 'Owner', exp: Math.floor(Date.now() / 1000) + 3600 })}`;

  const app = createNeonApp({ configDir: cfg, dataDir: data, downloadsDirs: [dl], port: 0, host: '127.0.0.1', oidc });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    // Unsigned blocked
    assert.equal((await fetch(`${base}/downloads/neon-phone.apk`)).status, 401);
    assert.equal((await fetch(`${base}/downloads/neon-pc-setup.exe`)).status, 401);
    assert.equal((await fetch(`${base}/api/downloads`)).status, 401);

    // Signed-in succeeds
    const meta = await fetch(`${base}/api/downloads`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(meta.phone.available, true);
    assert.equal(meta.phone.url, '/downloads/neon-phone.apk');
    assert.equal(meta.pc.available, true);
    assert.equal(meta.pc.url, '/downloads/neon-pc-setup.exe');
    assert.ok(!JSON.stringify(meta).includes(dl), 'never leaks absolute host paths');

    const apk = await fetch(`${base}/downloads/neon-phone.apk`, { headers: { cookie } });
    assert.equal(apk.status, 200);
    assert.equal(apk.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(await apk.text(), 'PK-demo-apk-payload');

    const exe = await fetch(`${base}/downloads/neon-pc-setup.exe`, { headers: { cookie } });
    assert.equal(exe.status, 200);
    assert.equal(await exe.text(), 'MZ-demo-exe-payload');

    // Unknown or traversal names rejected
    assert.equal((await fetch(`${base}/downloads/other.bin`, { headers: { cookie } })).status, 404);
    assert.equal((await fetch(`${base}/downloads/..%2Fsecret`, { headers: { cookie } })).status, 404);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Paired PC nodes fetch /node/update/bundle and /node/update/installer with their node bearer token', async () => {
  const { dir, cfg, data, dl } = mkExampleConfig();
  fs.writeFileSync(path.join(dl, 'neon-pc-setup.exe'), 'MZ-installer-bytes');
  const key = randomBytes(32);
  const oidc = createOidc({
    issuer: 'https://auth.example.test',
    clientId: 'neon',
    clientSecret: 'sekret',
    redirectUri: 'https://neon.example.test/auth/callback',
    allowed: ['owner'],
    sessionKey: key,
    secureCookie: false,
  });

  const app = createNeonApp({ configDir: cfg, dataDir: data, downloadsDirs: [dl], port: 0, host: '127.0.0.1', oidc });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;

  try {
    // Missing node token rejected
    assert.equal((await fetch(`${base}/node/update/bundle`)).status, 401);
    assert.equal((await fetch(`${base}/node/update/installer`)).status, 401);

    // Pair node and use node token (no browser OIDC cookie needed)
    const { code } = app.nodeHub.createPairingCode({ name: 'win-box', platform: 'windows' });
    const paired = await fetch(`${base}/node/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, hostname: 'WIN-BOX' }),
    }).then((r) => r.json());

    const bundleRes = await fetch(`${base}/node/update/bundle`, {
      headers: { authorization: `Bearer ${paired.token}` },
    });
    assert.equal(bundleRes.status, 200);
    const bundle = await bundleRes.json();
    assert.ok(Array.isArray(bundle.files) && bundle.files.length > 0);
    assert.ok(bundle.files.some((f) => f.path === 'agent.mjs'));
    assert.equal(bundle.sha256, bundleHash(bundle.files));

    const instRes = await fetch(`${base}/node/update/installer`, {
      headers: { authorization: `Bearer ${paired.token}` },
    });
    assert.equal(instRes.status, 200);
    assert.equal(await instRes.text(), 'MZ-installer-bytes');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
