// Tests the side-by-side deploy guard (tools/side-deploy.mjs) with a real git repo and a stand-in for docker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sideDeploy, lostFiles, Refused } from '../../tools/side-deploy.mjs';

const FILES = ['compose.side-a.yaml'];
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'side-deploy-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'); mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@x', ...a], { encoding: 'utf8' }).trim();
  const put = (path, text, base = repo) => { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), text); };
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  put('compose.side-a.yaml', 'services: {}\n'); put('docker/Dockerfile', 'FROM scratch\n'); put('app/server.mjs', 'one\n'); put('package.json', '{}\n');
  const old = commit('old');
  put('app/server.mjs', 'two\n'); put('app/projects.mjs', 'projects\n');
  const newer = commit('newer');
  const image = (name, rev) => { const dir = join(root, name); mkdirSync(dir); execFileSync('sh', ['-c', `git -C '${repo}' archive ${rev} app package.json | tar -x -C '${dir}'`]); return dir; };
  return { root, repo, git, put, commit, image, old, newer };
}

// A docker that knows images (folders standing for /opt/neon), one neon container and tags.
function fakeDocker(w, { running, boots = () => true }) {
  const images = new Map([['sha:running', running]]), tags = new Map([['neon:local', 'sha:running']]), calls = [];
  let live = 'sha:running', created = null;
  const ok = (out = '') => ({ code: 0, out, err: '' });
  const docker = (args) => {
    calls.push(args.join(' '));
    const [a, b] = args;
    if (a === 'ps') return ok('c1\n');
    if (a === 'inspect') return ok(args[2].includes('Image') ? live : (boots(live) ? 'running 0' : 'restarting 3'));
    if (a === 'create') { created = args.at(-1); return ok('tmp1\n'); }
    if (a === 'cp') { const from = join(images.get(created), b.split(':/opt/neon/')[1]); if (!existsSync(from)) return { code: 1, out: '', err: 'no such file' }; cpSync(from, args[2], { recursive: true }); return ok(); }
    if (a === 'rm') return ok();
    if (a === 'build') { const tag = args[args.indexOf('-t') + 1]; images.set(tag, args.at(-1)); tags.set(tag, tag); return ok(); }
    if (a === 'tag') { tags.set(args[2], tags.get(b) ?? b); return ok(); }
    if (a === 'compose') { live = tags.get('neon:local'); return ok(); }
    if (a === 'exec') return ok(boots(live) ? '401' : '000');
    return { code: 1, out: '', err: `unexpected: ${args.join(' ')}` };
  };
  return { docker, calls, tags, live: () => live };
}
const run = (w, fake, more) => sideDeploy({ repo: w.repo, sideDir: w.repo, files: FILES, docker: fake.docker, log: () => {}, sleep: async () => {}, tries: 2, lockFile: join(w.root, 'lock'), ...more });

test('an out-of-date commit is refused: it lacks a running file and would revert another; nothing is built', async (t) => {
  const w = world(t), fake = fakeDocker(w, { running: w.image('live', w.newer) });
  await assert.rejects(run(w, fake, { ref: w.old }), (e) => e instanceof Refused && /2 file\(s\)/.test(e.message) && /app\/projects\.mjs/.test(e.message) && /app\/server\.mjs/.test(e.message));
  assert.ok(!fake.calls.some((c) => /^(build|tag|compose)/.test(c)));
});

test('newer code is allowed, and so are a committed deletion and a committed revert', async (t) => {
  const w = world(t), live = w.image('live', w.newer);
  rmSync(join(w.repo, 'app/projects.mjs')); w.put('app/server.mjs', 'one\n');
  w.commit('delete and revert on purpose');
  assert.deepEqual(lostFiles(w.repo, 'HEAD', live), []);
  assert.equal((await run(w, fakeDocker(w, { running: live }), { check: true })).ok, true);
});

test('a version that first appeared while resolving a merge counts as known', async (t) => {
  const w = world(t);
  w.git('checkout', '-q', '-b', 'side', w.old); w.put('app/server.mjs', 'side\n'); w.commit('side');
  assert.throws(() => w.git('merge', 'main'));
  w.put('app/server.mjs', 'resolved by hand\n'); w.commit('merge');
  const live = w.image('live', 'HEAD');
  assert.deepEqual(lostFiles(w.repo, 'HEAD', live), []);
});

test('uncommitted work that is live is protected, unless the owner says to lose it', async (t) => {
  const w = world(t), live = w.image('live', w.newer);
  w.put('app/server.mjs', 'hand patched in the image\n', live);
  await assert.rejects(run(w, fakeDocker(w, { running: live }), {}), Refused);
  assert.equal((await run(w, fakeDocker(w, { running: live }), { allowLost: true, check: true })).ok, true);
});

test('edited compose files in the install folder are refused', async (t) => {
  const w = world(t), fake = fakeDocker(w, { running: w.image('live', w.newer) });
  w.put('compose.side-a.yaml', 'services: { extra: {} }\n');
  await assert.rejects(run(w, fake, {}), /compose\.side-a\.yaml/);
  assert.equal(fake.calls.length, 0);
});

test('a good deploy tags a rollback and restarts only neon', async (t) => {
  const w = world(t), fake = fakeDocker(w, { running: w.image('live', w.newer) });
  const r = await run(w, fake, {});
  assert.equal(r.deployed, true); assert.equal(fake.live(), r.built); assert.equal(fake.tags.get(r.rollback), 'sha:running');
  assert.ok(fake.calls.find((c) => c.startsWith('compose')).endsWith('up -d --no-deps --no-build neon'));
});

test('this install\'s own compose file is applied last when it exists', async (t) => {
  const w = world(t), fake = fakeDocker(w, { running: w.image('live', w.newer) });
  w.put('side-config/compose.local.yaml', 'services: {}\n'); // untracked, so never compared with the commit
  await run(w, fake, {});
  assert.match(fake.calls.find((c) => c.startsWith('compose')), /compose\.side-a\.yaml -f \S*side-config\/compose\.local\.yaml up -d --no-deps --no-build neon$/);
});

test('a build that does not come up is rolled back', async (t) => {
  const w = world(t), fake = fakeDocker(w, { running: w.image('live', w.newer), boots: (image) => image === 'sha:running' });
  await assert.rejects(run(w, fake, {}), /previous Neon is running again/);
  assert.equal(fake.live(), 'sha:running'); assert.equal(fake.tags.get('neon:local'), 'sha:running');
});
