// The ship stage (core/pipeline/ship.mjs) on real git repos, with a stand-in `docker` that logs its calls: merge only when
// it's safe, push only when nothing else is waiting, rebuild a compose service and roll it back when unhealthy, and deploy
// Neon itself (the job's change patched onto the live files, a quiet chat, a host-side restart that rolls back on its
// own). Then the runner's side: production repos get a ship card, Merge only / Apply only stop after the merge, and a
// Neon restart is reported by the Neon that comes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createShipper, describeShip, profileFor, loadProfiles } from '../core/pipeline/ship.mjs';
import { createPorts } from '../core/pipeline/ports.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';

const G = 'git -c user.name=T -c user.email=t@x';
const bash = (cmd, cwd) => { const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }); if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`); return r.stdout; };
const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

// A device that runs commands with bash, with a fake `docker` first on PATH. "Live" Neon files come from <home>/live, and
// what an image is built from is copied to <home>/built.
function world(t, { health = 'running healthy', running = 'sha256:new', listening = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'pipeline-ship-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin'), log = join(home, 'docker.log'); mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), `#!/bin/bash
echo "docker $*" >> ${log}
case "$*" in
  "compose ps -q "*) echo ctr1 ;;
  "inspect -f {{.Image}} ctr1") echo sha256:old ;;
  "inspect -f {{.Config.Image}} ctr1") echo app:dev ;;
  "inspect -f {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} ctr1") echo "${health}" ;;
  "inspect -f {{.Image}} neon-side-login-neon-1") echo ${running} ;;
  "inspect -f {{.State.Running}} neon-side-login-neon-1") echo true ;;
  "logs neon-side-login-neon-1") ${listening ? 'echo "neon listening on 0.0.0.0:8791"' : 'true'} ;;
  "image inspect -f {{.Id}} neon:local") echo sha256:old ;;
  "image inspect -f {{.Id}} "*) echo sha256:new ;;
  "create neon:local") echo cid1 ;;
  "cp cid1:/opt/neon/"*) src="${home}/live/\${2#cid1:/opt/neon/}"; [ -f "$src" ] && cp "$src" "$3" ;;
  "build "*) rm -rf ${home}/built && cp -r "\${@: -1}" ${home}/built ;;
esac
exit 0
`); chmodSync(join(bin, 'docker'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }; delete env.NODE_TEST_CONTEXT;
  const devices = { homeOf: () => home,
    runCommand: async (d, cmd, { timeout = 30000 } = {}) => { const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', timeout, env }); return { ok: r.status === 0, code: r.status ?? 124, output: `${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}` }; },
    readFile: async (d, p) => readFileSync(p, 'utf8'), writeFile: async (d, p, c) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); return { bytes: c.length }; } };
  // the repo, with a bare remote it tracks
  const repo = join(home, 'demo'), remote = join(home, 'remote.git');
  mkdirSync(join(repo, 'app'), { recursive: true });
  writeFileSync(join(repo, 'app/a.js'), 'export const a = 1;\nexport const b = 1;\nexport const c = 1;\n'); writeFileSync(join(repo, 'README.md'), '# demo\n');
  bash(`git init -q -b main && ${G} add -A && ${G} commit -q -m init && git init -q --bare ${remote} && git remote add origin ${remote} && git push -q -u origin main`, repo);
  const ports = createPorts({ devices, jobsDir: join(home, 'neon-jobs') });
  const dockerLog = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  // A job whose one step changed app/a.js on its branch, the way the runner leaves it.
  const job = async (id, files = { 'app/a.js': 'export const a = 2;\nexport const b = 1;\nexport const c = 1;\n' }, extra = {}) => {
    const w = await ports.worktree.create({ id, repo });
    for (const [f, c] of Object.entries(files)) { mkdirSync(dirname(join(w.root, f)), { recursive: true }); writeFileSync(join(w.root, f), c); }
    bash(`${G} add -A && ${G} commit -q -m step`, w.root);
    return { id, lane: 'job', repo, plan: { goal: 'Change a', ship: { profile: 'demo' } }, worktree: w, ...extra };
  };
  const notes = [];
  const shipper = (profile, o = {}) => createShipper({ devices, profiles: { [repo]: profile }, sleep: async () => {}, composeDir: join(home, 'neonc'), note: (x) => notes.push(x), restartWait: { tries: 3, every: 0.1 }, ...o });
  return { home, repo, remote, devices, job, shipper, dockerLog, notes };
}

test('land: merged into the checkout\'s branch and pushed; the job\'s worktree and branch cleaned up', async (t) => {
  const w = world(t), j = await w.job('job-a1');
  assert.deepEqual(await w.shipper({ kind: 'land', push: true }).ship(j), { ok: true, landed: true, text: 'Shipped: merged into main; pushed to origin.' });
  assert.match(readFileSync(join(w.repo, 'app/a.js'), 'utf8'), /^export const a = 2;/);
  assert.match(bash('git log -1 --format=%s', w.repo), /^Neon job job-a1: Change a/);
  assert.equal(bash('git rev-parse main', w.remote), bash('git rev-parse HEAD', w.repo), 'the remote has the merge');
  assert.equal(existsSync(j.worktree.root), false); assert.equal(bash('git branch --list job/job-a1', w.repo).trim(), '');
  assert.equal(bash('git log -1 --format=%an', w.repo).trim(), 'Neon pipeline', 'no git identity on the machine: the pipeline\'s own');
});

test('push only when the job\'s merge is all there is to push, and only to a branch that tracks one', async (t) => {
  const w = world(t), s = w.shipper({ kind: 'land', push: true });
  const j = await w.job('job-p1');
  bash(`${G} commit -q --allow-empty -m "another session's work"`, w.repo);
  const before = bash('git rev-parse main', w.remote);
  assert.match((await s.ship(j)).text, /^Shipped: merged into main; not pushed: main also has 1 unpushed commit from other work \([0-9a-f]{7,}\), so push it by hand/);
  assert.equal(bash('git rev-parse main', w.remote), before, 'nothing was published');
  bash('git checkout -q -b topic', w.repo);
  const j2 = await w.job('job-p2', { 'app/topic.js': 'export const t = 1;\n' });
  assert.equal((await s.ship(j2)).text, 'Shipped: merged into topic; not pushed: topic doesn\'t track a remote branch, so nothing was published.');
});

test('land only when it\'s safe: another branch, an uncommitted edit to the same file, or a conflict leaves the work on its branch', async (t) => {
  const w = world(t), s = w.shipper({ kind: 'land' });
  const j1 = await w.job('job-b1');
  bash('git checkout -q -b other', w.repo);
  assert.match((await s.ship(j1)).text, /^Not merged: the checkout is on other now, not main, where the job started\. The work is on branch job\/job-b1/);
  bash('git checkout -q main', w.repo);
  writeFileSync(join(w.repo, 'app/a.js'), 'export const a = "someone else";\n');
  assert.match((await s.ship(j1)).text, /^Not merged: the checkout has uncommitted edits in app\/a\.js\./);
  bash('git checkout -q -- app/a.js', w.repo);
  writeFileSync(join(w.repo, 'README.md'), '# demo, being edited by another session\n'); // an unrelated uncommitted edit is fine
  assert.match((await s.ship(j1)).text, /^Shipped: merged into main/);
  assert.equal(readFileSync(join(w.repo, 'README.md'), 'utf8'), '# demo, being edited by another session\n', 'the other session\'s edit is untouched');
  bash('git checkout -q -- README.md', w.repo);
  const j2 = await w.job('job-b2', { 'app/a.js': 'export const a = 3;\n' });
  bash(`printf 'export const a = 99;\\n' > app/a.js && ${G} commit -qam newer`, w.repo);
  const head = bash('git rev-parse HEAD', w.repo);
  assert.match((await s.ship(j2)).text, /^Not merged: merging it conflicted with newer work on main/);
  assert.equal(bash('git rev-parse HEAD', w.repo), head); assert.equal(bash('git status --porcelain', w.repo).trim(), '', 'the conflict was undone');
});

test('Apply only / Merge only: merged, nothing pushed or deployed', async (t) => {
  const w = world(t), before = bash('git rev-parse main', w.remote);
  const r = await w.shipper({ kind: 'compose', service: 'app', push: true }).ship(await w.job('job-l1', undefined, { lane: 'fix', landOnly: true }));
  assert.deepEqual(r, { ok: true, landed: true, text: 'Applied: merged into main; not pushed or deployed (you chose Apply only).' });
  assert.equal(bash('git rev-parse main', w.remote), before); assert.equal(w.dockerLog().length, 0);
});

test('compose: rebuild just that service; healthy stays, unhealthy puts the previous image back, uncommitted edits stop the rebuild', async (t) => {
  const ok = world(t);
  assert.deepEqual(await ok.shipper({ kind: 'compose', service: 'app' }).ship(await ok.job('job-c1')), { ok: true, landed: true, text: 'Shipped: merged into main; rebuilt and restarted app; it\'s healthy.' });
  assert.ok(ok.dockerLog().includes('docker compose up -d --build app'));
  const bad = world(t, { health: 'running unhealthy' });
  const r2 = await bad.shipper({ kind: 'compose', service: 'app' }).ship(await bad.job('job-c2'));
  assert.equal(r2.ok, false); assert.match(r2.text, /app wasn't healthy after the rebuild \(its healthcheck says unhealthy\), so the previous image is back/);
  assert.ok(bad.dockerLog().includes('docker tag sha256:old app:dev') && bad.dockerLog().includes('docker compose up -d --no-build app'));
  const wip = world(t), j3 = await wip.job('job-c3');
  writeFileSync(join(wip.repo, 'README.md'), '# half-done by another session\n');
  const r3 = await wip.shipper({ kind: 'compose', service: 'app' }).ship(j3);
  assert.deepEqual(r3, { ok: true, landed: true, text: 'Shipped: merged into main; not rebuilt: the checkout has uncommitted edits (README.md) that a rebuild would ship too, so rebuild app by hand when they\'re done.' });
  assert.equal(wip.dockerLog().some((l) => l.includes('--build')), false);
});

test('neon: the job\'s change patched onto the live files and built on the live image; the host restarts it and rolls back on its own', async (t) => {
  const w = world(t);
  mkdirSync(join(w.home, 'live/app'), { recursive: true });
  writeFileSync(join(w.home, 'live/app/a.js'), 'export const a = 1;\nexport const b = 1;\nexport const c = "deployed, not committed";\n'); // live-only work in the same file
  let waited = 0;
  const s = w.shipper({ kind: 'neon', push: false }, { waitIdle: async () => { waited += 1; return true; } });
  const r = await s.ship(await w.job('job-n1', { 'app/a.js': 'export const a = 5;\nexport const b = 1;\nexport const c = 1;\n', 'app/new.js': 'export const n = 1;\n', 'docs/x.md': 'notes\n' }));
  assert.deepEqual(r, { ok: true, landed: true, text: 'merged into main', swap: { image: 'neon:job-job-n1', rollback: 'neon:before-job-job-n1', id: 'sha256:new', rollbackId: 'sha256:old' } });
  assert.equal(waited, 1); assert.match(w.notes[0], /merged and its Neon image is built\. I'll restart Neon/);
  assert.equal(readFileSync(join(w.home, 'built/app/a.js'), 'utf8'), 'export const a = 5;\nexport const b = 1;\nexport const c = "deployed, not committed";\n', 'the job\'s change on top of the live copy');
  assert.equal(readFileSync(join(w.home, 'built/app/new.js'), 'utf8'), 'export const n = 1;\n');
  assert.equal(readFileSync(join(w.home, 'built/Dockerfile'), 'utf8'), 'FROM neon:local\nCOPY --chmod=644 app/a.js /opt/neon/app/a.js\nCOPY --chmod=644 app/new.js /opt/neon/app/new.js\n');
  assert.ok(w.dockerLog().includes('docker tag neon:local neon:before-job-job-n1'));
  assert.equal(existsSync(join(w.home, 'neon-jobs/job-n1-image')), false, 'the build folder is cleaned up');
  await s.restartNeon(r.swap);
  assert.ok(await until(() => w.dockerLog().some((l) => l.startsWith('docker logs'))), 'the host checks the new Neon came up');
  await new Promise((res) => setTimeout(res, 300));
  assert.ok(w.dockerLog().includes('docker tag neon:job-job-n1 neon:local')); assert.equal(w.dockerLog().includes('docker tag neon:before-job-job-n1 neon:local'), false, 'it came up: no rollback');
  assert.deepEqual(await s.verifyNeon(r.swap), { ok: true });
  // the new Neon never says it's listening: the host puts the old image back by itself
  const dead = world(t, { listening: false, running: 'sha256:old' }), ds = dead.shipper({ kind: 'neon' });
  await ds.restartNeon(r.swap);
  assert.ok(await until(() => dead.dockerLog().includes('docker tag neon:before-job-job-n1 neon:local')), 'rolled back');
  assert.match((await ds.verifyNeon(r.swap)).text, /didn't come up properly, so Neon went back to the image it had before/);
  assert.match((await world(t, { running: 'sha256:other' }).shipper({ kind: 'neon' }).verifyNeon(r.swap)).text, /different image than the one this job built/);
});

test('neon: what it won\'t deploy by itself', async (t) => {
  const w = world(t); mkdirSync(join(w.home, 'live/app'), { recursive: true });
  writeFileSync(join(w.home, 'live/app/a.js'), 'export const a = "rewritten on the live image";\n');
  assert.match((await w.shipper({ kind: 'neon' }).ship(await w.job('job-m1'))).text, /^Shipping stopped: merged into main; the job's change doesn't apply to the live Neon's copy/);
  assert.match((await w.shipper({ kind: 'neon' }, { waitIdle: async () => false }).ship(await w.job('job-m2', { 'app/z.js': 'z\n' }))).text, /chat never stayed quiet long enough to restart Neon; the new image neon:job-job-m2 is built/);
  assert.match((await w.shipper({ kind: 'neon' }).ship(await w.job('job-m3', { 'app/y.js': 'y\n', 'compose.yaml': 'x: 1\n' }))).text, /only covers app\/ files; this job also changed compose\.yaml/);
  assert.match((await w.shipper({ kind: 'neon' }).ship(await w.job('job-m4', { 'docs/only.md': 'd\n' }))).text, /^Shipped: merged into main; nothing in app\/ changed, so Neon needs no deploy\.$/);
});

const OWN = loadProfiles('own.json', { read: () => JSON.stringify({ '/home/owner/statassignments': { kind: 'land', push: true, production: true, label: 'Methods Market', note: 'A push to its tracked branch deploys Methods Market to production.' } }) });

test('profiles and the card\'s ship line', () => {
  assert.equal(profileFor('/home/owner/neon').kind, 'neon'); assert.equal(profileFor('/home/owner/neon', OWN).kind, 'neon');
  assert.equal(profileFor('/home/owner/statassignments', OWN).production, true);
  assert.deepEqual(profileFor('/home/owner/somewhere-new', OWN), { kind: 'land', push: true, label: 'somewhere-new' });
  assert.match(describeShip({ repo: '/home/owner/statassignments', plan: { ship: {} } }, OWN), /then push if nothing else is waiting to be pushed\. Production: you get a ship card before it ships\. A push to its tracked branch deploys Methods Market/);
  assert.match(describeShip({ repo: '/home/owner/statassignments', lane: 'fix' }, OWN), /Production: Apply and ship on this card is your go-ahead\./);
  assert.match(describeShip({ repo: '/home/owner/neon', plan: { ship: { push: false } } }), /^Merge into the checkout's branch when it's safe\. Then deploy Neon/);
});

test('ship profiles come from a local file; one that cannot be used stops every push and deploy', () => {
  const quiet = { log: () => {} };
  assert.deepEqual(Object.keys(loadProfiles(undefined)), ['/home/owner/neon']);
  const bad = [() => { throw new Error('ENOENT'); }, () => 'not json', () => '[]', () => '{"relative/path":{"kind":"land"}}', () => '{"/a":{}}', () => '{"/a":{"kind":"compose"}}'];
  for (const read of bad) {
    const p = loadProfiles('own.json', { read, ...quiet });
    for (const repo of ['/home/owner/statassignments', '/home/owner/neon']) {
      const x = profileFor(repo, p); assert.deepEqual([x.push ?? false, x.production], [false, true], `${repo} with ${read}`);
    }
  }
  const strict = loadProfiles('own.json', { read: () => '{"*":{"push":false}}' });
  assert.equal(profileFor('/somewhere/else', strict).push, false);
});

test('the runner: production gets a ship card, Merge only stops after the merge, a throw blocks with a retry, Neon\'s restart is reported by the Neon that comes back', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-ship-runner-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const PLAN = { goal: 'g', repo: '/home/owner/statassignments', ship: { profile: 'mm' }, steps: [{ id: 's1', kind: 'docs', title: 'Doc', spec: 's', files: ['README.md'], checks: [{ type: 'nonempty' }] }] };
  const shipped = [], restarts = [], cardData = []; let verify = { ok: true }, throwOnce = false;
  const mk = () => { const keyring = createKeyring(); let n = 0; return createPipeline({ dir: join(dir, 'jobs'), store: createPipelineStore({ file: join(dir, 'p.json') }), keyring, newId: (k) => `${k}-${Date.now().toString(36)}${++n}`, ports: {
    run: async ({ key }) => { const scope = keyring.resolve(key).pipeline; setImmediate(async () => { if (scope.purpose === 'work') await p.submit(scope, 'submit_result', { summary: 'done' }); if (scope.purpose === 'accept') await p.submit(scope, 'submit_acceptance', { accept: true, reasons: 'ok' }); }); return { done: new Promise(() => {}) }; },
    card: async ({ kind, data }) => { cardData.push([kind, data]); return `c${cardData.length}`; }, checks: async () => ({ results: [] }), diff: async () => [{ path: 'README.md', added: 1, removed: 0 }],
    worktree: { create: async (j) => ({ device: 'mainhost', repo: j.repo, root: `/tmp/x/${j.id}`, branch: `job/${j.id}`, base: 'b', baseBranch: 'main' }), commit: async () => {}, discard: async () => {} },
    shipProfile: (j) => profileFor(j.repo, OWN), shipDescribe: (j) => describeShip(j, OWN),
    ship: async ({ job }) => { if (throwOnce) { throwOnce = false; throw new Error('reading the checkout\'s branch failed'); } shipped.push([job.id, !!job.landOnly]); return job.repo.endsWith('/neon') && !job.landOnly ? { ok: true, text: 'merged into main', swap: { image: 'neon:job-x', rollback: 'neon:before-job-x', id: 'sha256:new', rollbackId: 'sha256:old' } } : { ok: true, text: job.landOnly ? 'Applied: merged.' : 'Shipped: merged.' }; },
    restartNeon: async (swap) => { restarts.push(swap.image); }, verifyNeon: async () => verify,
  } }); };
  let p = mk();
  const settle = async (id) => { for (let i = 0; i < 20; i++) { await p.settled(id); await new Promise((r) => setTimeout(r, 5)); } };
  const run = async (plan) => { const id = await p.start({ lane: 'job', request: { text: 'x' }, plan }); await settle(id); await p.answer(id, p.get(id).card.id, 'approve'); await settle(id); if (p.get(id).state === 'awaiting_permissions_card') { await p.answer(id, p.get(id).card.id, 'approve'); await settle(id); } return id; };
  // Methods Market: a ship card even though the owner chose plain Approve; it says what shipping does; Merge only merges.
  const id = await run(PLAN);
  assert.equal(p.get(id).state, 'awaiting_ship_card');
  assert.match(cardData.find(([k]) => k === 'plan')[1].shipText, /Production: you get a ship card before it ships/);
  assert.match(cardData.at(-1)[1].shipText, /A push to its tracked branch deploys Methods Market/);
  await p.answer(id, p.get(id).card.id, 'skip_ship'); await settle(id);
  assert.deepEqual([p.get(id).state, p.get(id).outcome.text, shipped.at(-1)], ['done', 'Applied: merged.', [id, true]]);
  // a throw before anything changed: blocked, and Retry ships
  const id2 = await run(PLAN); throwOnce = true;
  await p.answer(id2, p.get(id2).card.id, 'ship'); await settle(id2);
  assert.equal(p.get(id2).state, 'blocked'); assert.match(p.get(id2).blocked.reason, /^Shipping stopped before anything changed: reading the checkout's branch failed/);
  await p.answer(id2, p.get(id2).card.id, 'retry'); await settle(id2);
  assert.deepEqual([p.get(id2).state, shipped.at(-1)], ['done', [id2, false]]);
  // Neon: the ship ends in a restart; the restarted runner reports it.
  const nid = await run({ ...PLAN, repo: '/home/owner/neon' });
  assert.deepEqual([p.get(nid).state, p.get(nid).op?.name, restarts], ['shipping', 'neon-swap', ['neon:job-x']]);
  p = mk(); await p.resumeAll(); await settle(nid);
  assert.equal(p.get(nid).state, 'done'); assert.match(p.get(nid).outcome.text, /Neon restarted on the new image and is running/);
  const nid2 = await run({ ...PLAN, repo: '/home/owner/neon' });
  verify = { ok: false, text: 'the new image didn\'t come up properly, so Neon went back to the image it had before' };
  p = mk(); await p.resumeAll(); await settle(nid2);
  assert.equal(p.get(nid2).state, 'failed'); assert.match(p.get(nid2).outcome.text, /^Shipping failed: merged into main; the new image didn't come up properly/);
});

test('compose: every health URL must answer (Class Tools: host page and phone page); one silent page rolls back', async (t) => {
  const w = world(t, { health: 'running' });
  writeFileSync(join(w.home, 'bin', 'curl'), `#!/bin/bash
for a in "$@"; do u="$a"; done
case "$u" in *:8131/*) cat "$HOME/phone-code" 2>/dev/null || echo 000 ;; *) echo 200 ;; esac
`);
  chmodSync(join(w.home, 'bin', 'curl'), 0o755);
  writeFileSync(join(w.home, 'phone-code'), '200');
  const r1 = await w.shipper({ kind: 'compose', service: 'app', health: ['http://h:8130/', 'http://h:8131/'] }).ship(await w.job('job-h1'));
  assert.deepEqual(r1, { ok: true, landed: true, text: "Shipped: merged into main; rebuilt and restarted app; it's healthy." });

  const w2 = world(t, { health: 'running' });
  writeFileSync(join(w2.home, 'bin', 'curl'), `#!/bin/bash
for a in "$@"; do u="$a"; done
case "$u" in *:8131/*) cat "$HOME/phone-code" 2>/dev/null || echo 000 ;; *) echo 200 ;; esac
`);
  chmodSync(join(w2.home, 'bin', 'curl'), 0o755);
  const r2 = await w2.shipper({ kind: 'compose', service: 'app', health: ['http://h:8130/', 'http://h:8131/'] }).ship(await w2.job('job-h2'));
  assert.equal(r2.ok, false);
  assert.match(r2.text, /app wasn't healthy after the rebuild/);
  assert.ok(w2.dockerLog().includes('docker tag sha256:old app:dev') && w2.dockerLog().includes('docker compose up -d --no-build app'));
});
