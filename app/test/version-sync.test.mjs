import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { ROOT, PLACES, SEMVER, androidCode, current, check, set } from '../../tools/version.mjs';
import { neonVersion, compareVersions, versionState } from '../core/version.mjs';

test('every part of Neon carries the one version in VERSION (fix: node tools/version.mjs set <version>)', () => {
  assert.match(current(), SEMVER);
  assert.deepEqual(check(), []);
  assert.equal(neonVersion(), current(), 'the server reports VERSION');
});

test('the Android version code grows with every release, past the codes the 0.9.x APKs used', () => {
  assert.equal(androidCode('0.9.13'), 9013);
  assert.equal(androidCode('1.2.3'), 1002003);
  assert.ok(androidCode('0.9.13') > 102, '0.9.12 was versionCode 102');
  assert.ok(androidCode('0.10.0') > androidCode('0.9.999'));
  assert.ok(androidCode('1.0.0') > androidCode('0.999.999'));
});

test('set writes every place and check then passes; a hand edit is named', () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-version-'));
  try {
    for (const p of PLACES) {
      mkdirSync(join(dir, dirname(p.file)), { recursive: true });
      if (p.file !== 'VERSION' && !p.file.endsWith('version.properties')) copyFileSync(join(ROOT, p.file), join(dir, p.file)); // set makes these two
    }
    const before = readFileSync(join(dir, 'app/devices/agents/tray/package.json'), 'utf8');
    const changed = set('7.8.9', dir);
    assert.equal(changed.length, PLACES.length);
    assert.equal(current(dir), '7.8.9');
    assert.deepEqual(check(dir), []);
    // only the version line changed in a package.json, so its own layout survives
    const after = readFileSync(join(dir, 'app/devices/agents/tray/package.json'), 'utf8');
    assert.equal(after.split('\n').length, before.split('\n').length);
    assert.match(readFileSync(join(dir, 'modules/phone/android/version.properties'), 'utf8'), /^versionName=7\.8\.9\nversionCode=7008009$/m);
    assert.match(readFileSync(join(dir, 'modules/phone/gateway/uv.lock'), 'utf8'), /name = "phone-gateway"\nversion = "7\.8\.9"/);
    assert.deepEqual(set('7.8.9', dir), [], 'a second run changes nothing');
    // someone edits one file by hand
    const base = join(dir, 'app/devices/agents/node/lib/base.mjs');
    writeFileSync(base, readFileSync(base, 'utf8').replace("VERSION = '7.8.9'", "VERSION = '7.8.8'"));
    assert.deepEqual(check(dir).map((b) => [b.file, b.found]), [['app/devices/agents/node/lib/base.mjs', '7.8.8']]);
    assert.throws(() => set('1.2', dir), /not a version/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a device is the same, older or newer than Neon; one from before shared versions is unknown', () => {
  assert.equal(compareVersions('0.9.13', '0.9.13'), 0);
  assert.equal(compareVersions('0.9.9', '0.9.13'), -1);
  assert.equal(compareVersions('0.10.0', '0.9.13'), 1);
  assert.equal(compareVersions('2', '0.9.13'), null);
  assert.equal(versionState('0.9.13', '0.9.13'), 'same');
  assert.equal(versionState('0.9.12', '0.9.13'), 'older');
  assert.equal(versionState('0.9.14', '0.9.13'), 'newer');
  assert.equal(versionState('2', '0.9.13'), 'unknown');
  assert.equal(versionState(null, '0.9.13'), 'unknown');
  assert.equal(versionState('0.9.13', null), 'unknown');
});
