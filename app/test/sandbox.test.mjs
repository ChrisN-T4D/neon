import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SB = new URL('../core/engines/runners/sandbox.sh', import.meta.url).pathname;
const canNs = spawnSync('unshare', ['-Urm', 'true']).status === 0;
// scratch under $HOME so it is hidden by the sandbox unless listed
const root = mkdtempSync(join(homedir(), '.sandbox-test-'));
const secret = join(root, 'student-records'), keep = join(root, 'keep'), ro = join(root, 'readonly');
mkdirSync(secret); mkdirSync(keep); mkdirSync(ro); writeFileSync(join(secret, 'grades.json'), 'SECRET-STUDENT'); writeFileSync(join(ro, 'a.txt'), 'ro-content'); writeFileSync(join(keep, 'f.txt'), 'x');
const run = (args, cmd) => spawnSync('sh', [SB, ...args, '--', 'sh', '-c', cmd], { encoding: 'utf8' });

test('hides /home, /tmp and other processes; only listed paths come back', { skip: !canNs }, () => {
  const r = run(['--rw', keep, '--ro', ro], `ls ${secret} 2>&1; echo ---; cat ${keep}/f.txt; echo; cat ${ro}/a.txt; echo; ls /home/neon 2>&1 | head -3; echo ---; ls /proc | grep -c '^[0-9]'`);
  assert.doesNotMatch(r.stdout, /SECRET-STUDENT|grades\.json/, 'unlisted path under $HOME is invisible');
  assert.match(r.stdout, /No such file/); assert.match(r.stdout, /x\n/); assert.match(r.stdout, /ro-content/);
  const procs = Number(r.stdout.trim().split('\n').pop()); assert.ok(procs > 0 && procs < 8, `only the sandbox's own processes are visible (${procs})`);
});

test('read-only binds cannot be written; read-write binds can, and the write reaches the real file', { skip: !canNs }, () => {
  const r = run(['--rw', keep, '--ro', ro], `echo new > ${ro}/b.txt 2>&1; echo "ro-write-rc=$?"; echo hello > ${keep}/g.txt; echo "rw-write-rc=$?"`);
  assert.match(r.stdout, /ro-write-rc=[1-9]/); assert.match(r.stdout, /rw-write-rc=0/);
  assert.equal(readFileSync(join(keep, 'g.txt'), 'utf8').trim(), 'hello'); assert.ok(!existsSync(join(ro, 'b.txt')));
});

test('the Docker socket, ssh keys and the user runtime dir are not reachable', { skip: !canNs }, () => {
  const r = run(['--rw', keep], `test -S /run/docker.sock && echo SOCKET-STILL-A-SOCKET || echo docker-socket-neutralised; ls ~/.ssh 2>&1 | head -1; ls /run/user/*/ 2>&1 | head -2`);
  assert.match(r.stdout, /docker-socket-neutralised/); assert.doesNotMatch(r.stdout, /SOCKET-STILL/);
  assert.doesNotMatch(r.stdout, /gamingpc|hermes_neu|id_ed25519/);
});

test('cwd is honoured and the exit code passes through', { skip: !canNs }, () => {
  const r = spawnSync('sh', [SB, '--cwd', keep, '--rw', keep, '--', 'sh', '-c', 'pwd; exit 7'], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), keep); assert.equal(r.status, 7);
});

test('a single file mapped --ro (a chat upload) is readable but not writable, and its folder stays hidden', { skip: !canNs }, () => {
  const up = join(root, 'uploads'); mkdirSync(up); writeFileSync(join(up, 'one.png'), 'PNGDATA'); writeFileSync(join(up, 'other.png'), 'OTHER');
  const r = run(['--ro', join(up, 'one.png')], `cat ${up}/one.png; echo; echo x >> ${up}/one.png 2>&1; echo "write-rc=$?"; cat ${up}/other.png 2>&1`);
  assert.match(r.stdout, /PNGDATA/); assert.match(r.stdout, /write-rc=[1-9]/); assert.doesNotMatch(r.stdout, /OTHER/);
  assert.equal(readFileSync(join(up, 'one.png'), 'utf8'), 'PNGDATA');
});

test.after(() => { try { execFileSync('rm', ['-rf', root]); } catch {} });
