import test from 'node:test';
import assert from 'node:assert/strict';
import { policyHits } from '../core/policy/classify.mjs';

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
test('protected student resources and broad search roots remain blocked for cloud', () => {
  assert.equal(policyHits([['grep', 'authWithPassword', '/home/fixture/students/paper.txt']], 'cloud')?.kind, 'student');
  assert.equal(policyHits([['rg', 'authWithPassword', '/home']], 'cloud')?.kind, 'broad');
});
// Audit F15: a mount whose path contains a private-container word (here nextcloud) is a path, not a container name.
test('a docker command that only mounts a folder is not a private-data container; real container names and student mounts still are', () => {
  const mount = ['docker', 'run', '--rm', '-v', '/home/fixture/nextcloud-notes/android:/work', '-w', '/work', '-e', 'APP=nextcloud', 'gradle-image', './gradlew', 'testDebugUnitTest'];
  assert.equal(policyHits([mount], 'cloud'), null);
  for (const argv of [['docker', 'logs', 'nextcloud'], ['docker', 'exec', 'my-nextcloud', 'ls'], ['docker', 'logs', 'nextcloud-app']]) assert.equal(policyHits([argv], 'cloud')?.kind, 'student', argv.join(' '));
  assert.equal(policyHits([['docker', 'run', '-v', '/home/fixture/private/class:/work', 'img']], 'cloud')?.kind, 'student', 'a mount that reaches student data is still refused, by the path rule');
  assert.equal(policyHits([['docker', 'logs', 'nextcloud']], 'local'), null, 'the private engine may');
});
