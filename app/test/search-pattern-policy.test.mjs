import test from 'node:test';
import assert from 'node:assert/strict';
import { policyHits } from '../core/policy/classify.mjs';
import { secretMarksForFile } from './user-marks.mjs';

// Secret path/name rules are opt-in in Settings > Gateway rules: apply the classic secret patterns here.
secretMarksForFile();

const src = '/home/fixture/project/src/login.js';
const classes = ['cloud', 'local'];
test('source search patterns are text for credential policy', () => {
  for (const klass of classes) {
    for (const argv of [
      ['grep', '-n', 'authWithPassword', src],
      ['grep', '-nE', 'pocketbase|session|bcrypt|jsonwebtoken', src],
      ['rg', '-e', 'authWithPassword', src],
      ['rg', '--regexp=authWithPassword', src],
    ]) assert.equal(policyHits([argv], klass), null, JSON.stringify(argv));
  }
});
test('credential file operands remain blocked including pattern files and extra commands', () => {
  const protectedPath = '/home/fixture/.env';
  for (const klass of classes) {
    for (const segs of [
      [['cat', protectedPath]],
      [['grep', 'authWithPassword', protectedPath]],
      [['grep', '-f', protectedPath, src]],
      [['rg', '--file=' + protectedPath, src]],
      [['grep', 'authWithPassword', src], ['cat', protectedPath]],
    ]) assert.equal(policyHits(segs, klass)?.kind, 'secret', JSON.stringify(segs));
  }
});
test('unknown search flags remain conservative', () => {
  assert.equal(policyHits([['grep', '--unknown-option', '/home/fixture/.env', src]], 'cloud')?.kind, 'secret');
});
test('path-based student and broad-root privacy walls are removed; opted-in secret operands remain blocked', () => {
  assert.equal(policyHits([['grep', 'authWithPassword', '/home/fixture/students/paper.txt']], 'cloud'), null);
  assert.equal(policyHits([['rg', 'authWithPassword', '/home']], 'cloud'), null);
  assert.equal(policyHits([['rg', 'authWithPassword', '/home/fixture/.env']], 'cloud')?.kind, 'secret');
});
test('container-name and student-path privacy walls are removed; secret mounts remain blocked', () => {
  const mount = ['docker', 'run', '--rm', '-v', '/home/fixture/nextcloud-notes/android:/work', '-w', '/work', '-e', 'APP=nextcloud', 'gradle-image', './gradlew', 'testDebugUnitTest'];
  assert.equal(policyHits([mount], 'cloud'), null);
  for (const argv of [['docker', 'logs', 'nextcloud'], ['docker', 'exec', 'my-nextcloud', 'ls'], ['docker', 'logs', 'nextcloud-app']]) assert.equal(policyHits([argv], 'cloud'), null, argv.join(' '));
  assert.equal(policyHits([['docker', 'run', '-v', '/home/fixture/private/class:/work', 'img']], 'cloud'), null);
  assert.equal(policyHits([['docker', 'run', '-v', '/home/fixture/.ssh:/work', 'img']], 'cloud')?.kind, 'secret', 'a mount that reaches an opted-in secret path is still refused');
  assert.equal(policyHits([['docker', 'logs', 'nextcloud']], 'local'), null);
});
