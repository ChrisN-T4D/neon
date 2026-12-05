#!/usr/bin/env node
// The way to put Neon live on a side-by-side install. It builds a commit, and refuses if that would lose anything the running Neon has:
// every file in the running image must be a version this commit's history contains. A stale checkout (newer files running than it knows
// about), or uncommitted work that was deployed, is refused. A deletion or revert that was committed is fine.
//
//   node tools/side-deploy.mjs --check        look only: would this commit be allowed?
//   node tools/side-deploy.mjs                check, build, tag a rollback, restart the neon service, roll back if it doesn't come up
//   --ref <commit>   what to deploy (default HEAD)      --allow-lost   deploy although the listed files would be lost
//
// Only the `neon` service is restarted, with the side-by-side compose files below (never compose.yaml), plus side-config/compose.local.yaml
// if the install has one. NEON_SIDE_DIR, NEON_SIDE_PROJECT and NEON_SIDE_FILES override the defaults.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, readdirSync, lstatSync, readlinkSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SIDE_FILES = ['compose.side-login.yaml', 'compose.side-modules.yaml', 'compose.side-memory.yaml', 'compose.side-lab.yaml', 'compose.side-bridge.yaml'];
const CHECKED = ['app', 'contract', 'modules', 'package.json', 'package-lock.json']; // what the image takes from the repo and runs

// This machine's own mounts and the like. Untracked, so it is not compared with the commit; applied last when it exists.
export const LOCAL_FILE = 'side-config/compose.local.yaml';

export class Refused extends Error {}

function exec(cmd, args, { input, cwd, inherit = false, binary = false } = {}) {
  const r = spawnSync(cmd, args, { input, cwd, encoding: binary ? 'buffer' : 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: inherit ? 'inherit' : 'pipe' });
  if (r.error) throw r.error;
  return { code: r.status, out: r.stdout ?? '', err: String(r.stderr ?? '') };
}
function must(r, what) { if (r.code !== 0) throw new Error(`${what} failed: ${r.err.trim().slice(-600) || `exit ${r.code}`}`); return r.out; }
const gitIn = (repo) => (args, opts) => must(exec('git', ['-C', repo, '-c', 'core.quotePath=false', ...args], opts), `git ${args[0]}`);

// Every version of every checked file that ever existed in this commit's history, as "path\tblob". Merges are diffed against each parent,
// so a version that first appeared in a conflict resolution counts.
export function knownVersions(repo, sha) {
  const known = new Set();
  const log = gitIn(repo)(['log', sha, '--format=', '--raw', '--no-abbrev', '--no-renames', '--root', '--diff-merges=separate', '--', ...CHECKED]);
  for (const line of log.split('\n')) {
    const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\t(.+)$/.exec(line);
    if (m && !/^0+$/.test(m[1])) known.add(`${m[2]}\t${m[1]}`);
  }
  return known;
}

function walk(root, rel, out) {
  const full = join(root, rel);
  let st; try { st = lstatSync(full); } catch { return; }
  if (st.isDirectory()) { for (const name of readdirSync(full)) if (name !== 'node_modules') walk(root, `${rel}/${name}`, out); } else out.push({ rel, full, link: st.isSymbolicLink() });
}

// Files under `dir` (a copy of the image's /opt/neon) whose content the commit has never seen.
export function lostFiles(repo, sha, dir) {
  const files = []; for (const top of CHECKED) walk(dir, top, files);
  if (!files.length) throw new Error('found no Neon files in the running image, so nothing can be compared');
  const git = gitIn(repo), plain = files.filter((f) => !f.link);
  const hashes = git(['hash-object', '--no-filters', '--stdin-paths'], { input: plain.map((f) => f.full).join('\n') + '\n' }).trim().split('\n');
  plain.forEach((f, i) => { f.blob = hashes[i]; });
  for (const f of files.filter((x) => x.link)) f.blob = git(['hash-object', '--stdin'], { input: readlinkSync(f.full) }).trim();
  const known = knownVersions(repo, sha);
  return files.filter((f) => !known.has(`${f.rel}\t${f.blob}`)).map((f) => f.rel).sort();
}

function takeLock(file) {
  try { writeFileSync(file, String(process.pid), { flag: 'wx' }); }
  catch {
    const pid = Number(readFileSync(file, 'utf8'));
    let alive = false; try { if (pid > 0) { process.kill(pid, 0); alive = true; } } catch { /* gone */ }
    if (alive) throw new Refused(`another deploy is running (process ${pid})`);
    writeFileSync(file, String(process.pid));
  }
  return () => { try { unlinkSync(file); } catch { /* already gone */ } };
}

export async function sideDeploy({ repo, ref = 'HEAD', check = false, allowLost = false, sideDir, project = 'neon-side-login', files = SIDE_FILES,
  docker = (args, opts) => exec('docker', args, opts), log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 45, lockFile = join(tmpdir(), 'neon-side-deploy.lock'), now = new Date() }) {
  const git = gitIn(repo);
  const sha = git(['rev-parse', '--verify', `${ref}^{commit}`]).trim();
  const side = sideDir ?? git(['worktree', 'list', '--porcelain']).split('\n')[0].replace(/^worktree /, '');

  const differing = files.filter((f) => {
    const committed = exec('git', ['-C', repo, 'show', `${sha}:${f}`]);
    return committed.code !== 0 || !existsSync(join(side, f)) || readFileSync(join(side, f), 'utf8') !== committed.out;
  });
  if (differing.length) throw new Refused(`these compose files in ${side} are not what ${sha.slice(0, 8)} contains: ${differing.join(', ')}. Commit or undo that difference first.`);

  const dk = (args, what, opts) => must(docker(args, opts), what);
  const containerId = () => dk(['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`, '--filter', 'label=com.docker.compose.service=neon'], 'docker ps').trim().split('\n')[0];
  const liveImage = () => {
    const id = containerId();
    if (id) return dk(['inspect', '--format', '{{.Image}}', id], 'docker inspect').trim();
    const r = docker(['image', 'inspect', '--format', '{{.Id}}', 'neon:local']);
    return r.code === 0 ? r.out.trim() : null;
  };

  const running = liveImage();
  if (running) {
    const copy = mkdtempSync(join(tmpdir(), 'neon-live-'));
    try {
      const cid = dk(['create', '--network', 'none', running], 'docker create').trim();
      try { for (const top of CHECKED) docker(['cp', `${cid}:/opt/neon/${top}`, join(copy, top)]); } finally { docker(['rm', '-f', cid]); }
      const lost = lostFiles(repo, sha, copy);
      if (lost.length) {
        const list = lost.slice(0, 40).map((f) => `  ${f}`).join('\n') + (lost.length > 40 ? `\n  ... and ${lost.length - 40} more` : '');
        const why = `${lost.length} file(s) in the running Neon would be lost: ${sha.slice(0, 8)} has never contained the version that is running.\n${list}`;
        if (!allowLost) throw new Refused(`${why}\nThis checkout is probably out of date (update it from main), or uncommitted work is live (commit it).`);
        log(`WARNING (--allow-lost): ${why}`);
      } else log(`Nothing the running Neon has would be lost by ${sha.slice(0, 8)}.`);
    } finally { rmSync(copy, { recursive: true, force: true }); }
  } else log('No Neon image to compare with yet.');
  if (check) return { ok: true, sha, deployed: false };

  const release = takeLock(lockFile);
  const ctx = mkdtempSync(join(tmpdir(), 'neon-build-'));
  try {
    if (git(['status', '--porcelain', '--untracked-files=no']).trim()) log('Note: uncommitted changes in this checkout are not part of the build.');
    const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const built = `neon:deploy-${stamp}`, rollback = `neon:before-deploy-${stamp}`;
    must(exec('tar', ['-x', '-C', ctx], { input: git(['archive', sha], { binary: true }) }), 'unpacking the commit');
    dk(['build', '-f', join(ctx, 'docker/Dockerfile'), '--label', `org.opencontainers.image.revision=${sha}`, '-t', built, ctx], 'docker build', { inherit: true });
    if (liveImage() !== running) throw new Refused('the running Neon changed while this was building; run the deploy again');
    if (running) dk(['tag', running, rollback], 'tagging the rollback');
    const applied = existsSync(join(side, LOCAL_FILE)) ? [...files, LOCAL_FILE] : files;
    const compose = ['compose', '--project-name', project, '--project-directory', side, ...applied.flatMap((f) => ['-f', join(side, f)])];
    const up = () => docker([...compose, 'up', '-d', '--no-deps', '--no-build', 'neon'], { inherit: true });
    const state = () => { const id = containerId(); return id ? dk(['inspect', '--format', '{{.State.Status}} {{.RestartCount}}', id], 'docker inspect').trim() : 'missing'; };
    const answers = () => { const id = containerId(); return Boolean(id) && docker(['exec', id, 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://127.0.0.1:8791/projects']).out.trim() === '401'; }; // signed out is refused: the server is up
    const healthy = async () => {
      for (let i = 0; i < tries; i += 1) {
        if (state() === 'running 0' && answers()) { await sleep(10000); return state() === 'running 0' && answers(); }
        await sleep(2000);
      }
      return false;
    };
    dk(['tag', built, 'neon:local'], 'tagging neon:local');
    if (up().code === 0 && await healthy()) {
      log(`Deployed ${sha.slice(0, 8)} as ${built}.${running ? ` To go back: docker tag ${rollback} neon:local, then run the same compose up.` : ''}`);
      return { ok: true, sha, deployed: true, built, rollback: running ? rollback : null };
    }
    if (!running) throw new Error(`${built} did not come up, and there is no earlier image to go back to`);
    dk(['tag', rollback, 'neon:local'], 'tagging neon:local back');
    const back = up().code === 0 && await healthy();
    throw new Error(`${built} did not come up. ${back ? 'The previous Neon is running again.' : `Going back to ${rollback} ALSO failed: check docker logs now.`}`);
  } finally { rmSync(ctx, { recursive: true, force: true }); release(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), opts = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--check') opts.check = true;
    else if (args[i] === '--allow-lost') opts.allowLost = true;
    else if (args[i] === '--ref' && args[i + 1]) opts.ref = args[++i];
    else { console.error('usage: node tools/side-deploy.mjs [--check] [--ref <commit>] [--allow-lost]'); process.exit(64); }
  }
  const env = process.env;
  try {
    await sideDeploy({ ...opts, repo: resolve(dirname(fileURLToPath(import.meta.url)), '..'), sideDir: env.NEON_SIDE_DIR || undefined, project: env.NEON_SIDE_PROJECT || undefined, files: env.NEON_SIDE_FILES ? env.NEON_SIDE_FILES.split(',') : undefined });
  } catch (e) {
    console.error(`${e instanceof Refused ? 'REFUSED' : 'FAILED'}: ${e.message}`);
    process.exit(e instanceof Refused ? 2 : 1);
  }
}
