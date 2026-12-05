// The ship stage (plan, "6. Ship"; the owner's choices 2026-11-29). Run by Neon's code, never by a model, after the plan card
// (or, for a production repo, a ship card; for a quick fix, the diff card) approved it:
//   1. Land: merge the job's branch into the checkout, only when it's safe: the checkout is on the branch the job
//      started from, and none of the job's files has uncommitted edits there (other sessions work in these
//      checkouts). Otherwise the work stays on its branch and the outcome says why. A merge that conflicts is undone.
//      "Apply only" on a quick fix stops here.
//   2. Push, only when the branch tracks a remote branch and the job's merge is the only thing not yet pushed: other
//      sessions' unpushed commits are theirs to publish.
//   3. Deploy, by the repo's ship profile:
//      - land:    nothing more.
//      - compose: rebuild and restart just that service; check it's healthy (its own healthcheck, a URL, or that it
//                 stays running); if not, put the previous image back. Skipped when the checkout has uncommitted edits,
//                 because the rebuild would ship them too.
//      - neon:    Neon itself: the live files patched with the job's change (the live image can hold deployed work
//                 that isn't committed yet), built on the live image, a rollback tag kept, then a wait until the chat
//                 has been quiet for 5 minutes. The restart runs on the host, so it outlives this Neon; it checks the new
//                 Neon comes up and puts the old image back if not. The Neon that comes up reports how it went.
//   Only checks made before anything changes may throw (the runner then blocks with a retry). After the merge, every
//   failure comes back as text that says what was and wasn't done.
import { readFileSync } from 'node:fs';
import { HOST_DEVICE, HOST_REPO } from '../config/host.mjs';

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const out = (r) => String(r.output ?? '').split('\n[stderr]\n')[0].trim();
const lines = (r) => String(r.output ?? '').split('\n[stderr]\n')[0].split('\n').filter((l) => l.trim()); // untrimmed: porcelain lines start with a space
const tail = (s, n = 400) => { const t = String(s ?? '').trim(); return t.length > n ? `…${t.slice(-n)}` : t; };
const ident = (cmd) => `if git config user.email >/dev/null; then ${cmd}; else git -c user.name='Neon pipeline' -c user.email=neon-pipeline@localhost ${cmd.replace(/^git /, '')}; fi`;
const few = (xs, n = 3) => `${xs.slice(0, n).join(', ')}${xs.length > n ? ` and ${xs.length - n} more` : ''}`;

// Ship profiles. Only Neon's own repo is built in. A machine's own repos are listed in a local file, never in this repo:
// NEON_SHIP_PROFILES names a JSON object, { "/abs/path/to/repo": { kind, label, push, production, note, service, health } }
// (see examples/ship-profiles.example.json). An entry "*" changes the default for every repo that has none.
// Anything else: land, and push when it's safe. If the named file can't be used, nothing is pushed or deployed automatically,
// because a repo whose push IS a production deploy may have been listed in it.
const BUILT_IN = { [HOST_REPO]: { kind: 'neon', push: true, label: 'Neon' } };
const UNREADABLE = 'The ship profiles file could not be read, so nothing is pushed or deployed for you.';

export function loadProfiles(file, { read = (f) => readFileSync(f, 'utf8'), log = (m) => console.warn(m) } = {}) {
  if (!file) return Object.freeze({ ...BUILT_IN });
  try {
    const own = JSON.parse(read(file));
    const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!plain(own)) throw new Error('it is not a JSON object');
    for (const [path, p] of Object.entries(own)) {
      if (path !== '*' && !path.startsWith('/')) throw new Error(`"${path}" is not an absolute repo path`);
      if (!plain(p) || (path !== '*' && !['land', 'compose', 'neon'].includes(p.kind))) throw new Error(`"${path}" needs a kind: land, compose or neon`);
      if (p.kind === 'compose' && !p.service) throw new Error(`"${path}" needs the compose service name`);
    }
    return Object.freeze({ ...BUILT_IN, ...own });
  } catch (e) {
    log(`ship profiles: ${file}: ${e.message}. ${UNREADABLE}`);
    const held = { push: false, production: true, note: UNREADABLE };
    return Object.freeze({ '*': held, [HOST_REPO]: { kind: 'neon', label: 'Neon', ...held } });
  }
}

export const DEFAULT_PROFILES = loadProfiles(process.env.NEON_SHIP_PROFILES?.trim());

const files0 = (l) => l.why === 'the job changed nothing'; // nothing to merge: done is done

export function profileFor(repo, profiles = DEFAULT_PROFILES) {
  const r = String(repo ?? '').replace(/\/+$/, '');
  return profiles[r] ?? { kind: 'land', push: true, label: r.split('/').pop() || 'repo', ...profiles['*'] };
}

// One line for the plan card (or the quick fix's diff card): what shipping this will do.
export function describeShip(job, profiles = DEFAULT_PROFILES) {
  const p = profileFor(job.repo, profiles), push = p.push && job.plan?.ship?.push !== false;
  const deploy = job.plan?.ship?.deploy === false ? '' : { compose: ` Then rebuild and restart its ${p.service} service and check it's healthy (the old image comes back if not).`, neon: ' Then deploy Neon: wait for 5 quiet minutes in the chat, restart, check it came up, roll back if not.' }[p.kind] ?? '';
  const prod = !p.production ? '' : job.lane === 'fix' ? ' Production: Apply and ship on this card is your go-ahead.' : ' Production: you get a ship card before it ships.';
  return `Merge into the checkout's branch when it's safe${push ? ', then push if nothing else is waiting to be pushed' : ''}.${deploy}${prod}${p.note ? ` ${p.note}` : ''}`;
}

export function createShipper({ devices, device = HOST_DEVICE, profiles = DEFAULT_PROFILES, waitIdle = async () => true, note = () => {}, composeDir = HOST_REPO, neonService = 'neon', neonContainer = 'neon-side-login-neon-1', restartWait = { tries: 45, every: 2 }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const sh = (cmd, timeout = 300000) => devices.runCommand(device, cmd, { approved: true, timeout });
  const must = async (cmd, what, timeout) => { const r = await sh(cmd, timeout); if (!r.ok) throw new Error(`${what} failed (exit ${r.code}): ${tail(r.output)}`); return out(r); };

  // 1. Land. { landed, why } or { landed, branch, files, merge }. Throws only before the merge.
  async function land(job) {
    const w = job.worktree, repo = q(w.repo), branch = w.branch;
    const cur = await must(`git -C ${repo} branch --show-current`, 'reading the checkout\'s branch');
    if (w.baseBranch && cur !== w.baseBranch) return { landed: false, why: `the checkout is on ${cur || 'a detached HEAD'} now, not ${w.baseBranch}, where the job started` };
    const files = (await must(`git -C ${repo} diff --name-only ${q(w.base)} ${q(branch)}`, 'listing the job\'s files')).split('\n').filter(Boolean);
    if (!files.length) return { landed: false, why: 'the job changed nothing' };
    const st = await sh(`git -C ${repo} status --porcelain -- ${files.map(q).join(' ')}`);
    if (!st.ok) throw new Error(`checking for uncommitted edits failed (exit ${st.code}): ${tail(st.output)}`);
    const dirty = lines(st).map((l) => l.slice(3));
    if (dirty.length) return { landed: false, why: `the checkout has uncommitted edits in ${few(dirty)}` };
    const subject = `Neon ${job.lane === 'fix' ? 'quick fix' : 'job'} ${job.id}: ${String(job.plan?.goal ?? job.scope?.change ?? job.request?.text ?? '').split('\n')[0].slice(0, 120)}`;
    const r = await sh(`cd ${repo} && ${ident(`git merge --no-ff --no-edit -m ${q(subject)} ${q(branch)}`)}`);
    if (!r.ok) { await sh(`git -C ${repo} merge --abort; true`); return { landed: false, why: `merging it conflicted with newer work on ${cur} (${tail(r.output, 200)}); nothing was changed` }; }
    const merge = out(await sh(`git -C ${repo} rev-parse HEAD`));
    await sh(`git -C ${repo} worktree remove --force ${q(w.root)}; git -C ${repo} branch -d ${q(branch)}; true`);
    return { landed: true, branch: cur, files, merge };
  }
  // 2. Push the merge to the branch's upstream, when nothing else on the branch is waiting to be pushed.
  async function push(job, l) {
    const repo = q(job.worktree.repo);
    const remote = out(await sh(`git -C ${repo} config ${q(`branch.${l.branch}.remote`)}`)), ref = out(await sh(`git -C ${repo} config ${q(`branch.${l.branch}.merge`)}`));
    if (!remote || !ref) return `not pushed: ${l.branch} doesn't track a remote branch, so nothing was published`;
    const others = lines(await sh(`git -C ${repo} log --format=%h ${q(`${l.merge}^1`)} --not ${q(`refs/remotes/${remote}/${ref.replace(/^refs\/heads\//, '')}`)}`));
    if (others.length) return `not pushed: ${l.branch} also has ${others.length} unpushed commit${others.length > 1 ? 's' : ''} from other work (${few(others)}), so push it by hand when that's ready`;
    const r = await sh(`git -C ${repo} push ${q(remote)} ${q(`${l.merge}:${ref}`)}`, 180000);
    return r.ok ? `pushed to ${remote}` : `the push failed (${tail(r.output, 200)})`;
  }
  // 3a. compose: rebuild one service, check it, roll back to the previous image if it's unhealthy.
  async function deployCompose(job, p) {
    const repo = q(job.worktree.repo), svc = q(p.service);
    const wip = lines(await sh(`git -C ${repo} status --porcelain --untracked-files=no`)).map((l) => l.slice(3));
    if (wip.length) return { ok: true, text: `not rebuilt: the checkout has uncommitted edits (${few(wip)}) that a rebuild would ship too, so rebuild ${p.service} by hand when they're done` };
    const ctr = out(await sh(`cd ${repo} && docker compose ps -q ${svc}`)).split('\n')[0];
    const oldImage = ctr ? out(await sh(`docker inspect -f '{{.Image}}' ${q(ctr)}`)) : '', ref = ctr ? out(await sh(`docker inspect -f '{{.Config.Image}}' ${q(ctr)}`)) : '';
    const b = await sh(`cd ${repo} && docker compose up -d --build ${svc}`, 900000);
    if (!b.ok) return { ok: false, text: `rebuilding ${p.service} failed (${tail(b.output, 200)}); the old container is still the one running` };
    const ok = await healthy(repo, p);
    if (ok === true) return { ok: true, text: `rebuilt and restarted ${p.service}; it's healthy` };
    if (oldImage && ref) { await sh(`docker tag ${q(oldImage)} ${q(ref)} && cd ${repo} && docker compose up -d --no-build ${svc}`); return { ok: false, text: `${p.service} wasn't healthy after the rebuild (${ok}), so the previous image is back` }; }
    return { ok: false, text: `${p.service} wasn't healthy after the rebuild (${ok}), and there was no previous image to put back` };
  }
  async function healthy(repo, p) {
    for (let i = 0; i < 18; i += 1) {
      await sleep(i ? 5000 : 3000);
      const ctr = out(await sh(`cd ${repo} && docker compose ps -q ${q(p.service)}`)).split('\n')[0];
      if (!ctr) continue;
      const [state, health] = out(await sh(`docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' ${q(ctr)}`)).split(' ');
      if (state !== 'running') { if (i > 4) return `the container is ${state}`; continue; }
      if (health) { if (health === 'healthy') return true; if (health === 'unhealthy') return 'its healthcheck says unhealthy'; continue; }
      if (p.health) { // one URL, or several that must all answer (Class Tools: the host page and the phone page)
        let all = true; for (const u of [].concat(p.health)) { const code = out(await sh(`curl -s -o /dev/null -m 5 -w '%{http_code}' ${q(u)}`)); if (!/^[1-4]\d\d$/.test(code)) { all = false; break; } }
        if (all) return true; continue;
      }
      if (i >= 3) return true; // no healthcheck and no URL: still running after ~18 s
    }
    return 'no answer within 90 seconds';
  }
  // 3b. neon: build the image, then wait for a quiet chat. The restart itself is restartNeon (the runner saves first).
  async function prepareNeon(job, l) {
    const app = l.files.filter((f) => f.startsWith('app/')), other = l.files.filter((f) => !f.startsWith('app/') && !f.startsWith('docs/'));
    if (other.length) return { ok: false, text: `deploying Neon this way only covers app/ files; this job also changed ${few(other)}, so it needs a full rebuild by hand` };
    if (!app.length) return { ok: true, noDeploy: true, text: 'nothing in app/ changed, so Neon needs no deploy' };
    const repo = q(job.worktree.repo), range = `${q(`${l.merge}^1`)} ${q(l.merge)} -- ${app.map(q).join(' ')}`;
    const stats = lines(await sh(`git -C ${repo} diff --numstat ${range}`));
    const binary = stats.filter((s) => s.startsWith('-\t')).map((s) => s.split('\t')[2]), gone = lines(await sh(`git -C ${repo} diff --name-only --diff-filter=D ${range}`));
    if (binary.length || gone.length) return { ok: false, text: `the job ${gone.length ? `deletes ${few(gone)}` : `changes binary files (${few(binary)})`}, which a build on top of the live image can't do; deploy by hand` };
    // The image's build folder sits beside the job's worktree in ~/neon-jobs.
    const ctx = `${job.worktree.root.replace(/\/[^/]+\/?$/, '')}/${job.id}-image`, image = `neon:job-${job.id}`, rollback = `neon:before-job-${job.id}`;
    const copy = await sh(`rm -rf ${q(ctx)} && mkdir -p ${q(ctx)} && cid=$(docker create neon:local) && for f in ${app.map(q).join(' ')}; do mkdir -p ${q(ctx)}/"$(dirname "$f")"; docker cp "$cid:/opt/neon/$f" ${q(ctx)}/"$f" 2>/dev/null || true; done; docker rm "$cid" >/dev/null`);
    if (!copy.ok) return { ok: false, text: `copying the live Neon's files failed (${tail(copy.output, 200)}); deploy by hand` };
    const patch = await sh(`git -C ${repo} diff ${range} | patch -s -p1 --no-backup-if-mismatch -r - -d ${q(ctx)}`);
    if (!patch.ok) return { ok: false, text: `the job's change doesn't apply to the live Neon's copy of its files (the live image has other changes there: ${tail(patch.output, 160)}); deploy by hand` };
    const dockerfile = ['FROM neon:local', ...app.map((f) => `COPY --chmod=644 ${f} /opt/neon/${f}`)].join('\n');
    const rollbackId = out(await sh(`docker image inspect -f '{{.Id}}' neon:local`));
    const b = await sh(`printf '%s\\n' ${q(dockerfile)} > ${q(`${ctx}/Dockerfile`)} && docker tag neon:local ${q(rollback)} && docker build -q -t ${q(image)} ${q(ctx)}`, 900000);
    if (!b.ok) return { ok: false, text: `building the new Neon image failed (${tail(b.output, 200)}); nothing was restarted` };
    const id = out(await sh(`docker image inspect -f '{{.Id}}' ${q(image)}`));
    await sh(`rm -rf ${q(ctx)}`);
    log(`pipeline ${job.id}: built ${image}; waiting for a quiet chat before restarting Neon`);
    note(`Job ${job.id.replace(/^job-/, '')} is merged and its Neon image is built. I'll restart Neon to deploy it once the chat has been quiet for 5 minutes.`);
    if (!(await waitIdle(job))) return { ok: false, text: `the chat never stayed quiet long enough to restart Neon; the new image ${image} is built and nothing was restarted` };
    return { ok: true, swap: { image, rollback, id, rollbackId } };
  }

  return {
    // For a job's permissions card, before it starts: can this machine reach the checkout branch's upstream with the login it has?
    // null when the job won't push. Reading the remote is checked; a push the remote refuses still shows when it ships.
    async pushAccess(job) {
      const p = profileFor(job.repo, profiles); if (!p.push || job.plan?.ship?.push === false) return null;
      const repo = q(job.repo), branch = out(await sh(`git -C ${repo} branch --show-current`, 20000));
      const remote = branch ? out(await sh(`git -C ${repo} config ${q(`branch.${branch}.remote`)}`, 20000)) : '';
      if (!remote) return { ok: true, text: `${branch || 'the checkout'} doesn't track a remote branch, so the job won't push` };
      const r = await sh(`GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=10' timeout 30 git -C ${repo} ls-remote --heads ${q(remote)} >/dev/null`, 45000);
      return r.ok ? { ok: true, text: `${remote} answers with this machine's login (${branch})` } : { ok: false, text: `${remote} can't be reached with this machine's login: ${tail(String(r.output ?? '').replace(/\[stderr\]/g, ' ').replace(/\s+/g, ' '), 200) || `exit ${r.code}`}` };
    },
    profileFor: (repo) => profileFor(repo, profiles),
    describe: (job) => describeShip(job, profiles),
    // Land, push and deploy (except Neon's restart). { ok, text, landed?, swap? }: landed means the work is now in the checkout's branch
    // (not true for a job that changed nothing, or one left on its own branch); swap means restart Neon onto this image next.
    async ship(job) {
      const p = profileFor(job.repo, profiles);
      const l = await land(job);
      // Not merged for a reason the user can clear (their own edits, another branch, a conflict): the runner asks on a card instead of calling it done.
      if (!l.landed) return { ok: true, text: `Not merged: ${l.why}. The work is on branch ${job.worktree.branch} in ${job.repo}.`, ...(files0(l) ? {} : { unmerged: { why: l.why, branch: job.worktree.branch, repo: job.repo } }) };
      const steps = [`merged into ${l.branch}`];
      try {
        if (job.landOnly) return { ok: true, landed: true, text: `Applied: ${steps[0]}; not pushed or deployed (you chose ${job.lane === 'fix' ? 'Apply only' : 'Merge only'}).` };
        if (p.push && job.plan?.ship?.push !== false) steps.push(await push(job, l));
        if (job.plan?.ship?.deploy === false || p.kind === 'land') return { ok: true, landed: true, text: `Shipped: ${steps.join('; ')}.${p.note ? ` ${p.note}` : ''}` };
        if (p.kind === 'compose') { const d = await deployCompose(job, p); return { ok: d.ok, landed: true, text: `${d.ok ? 'Shipped' : 'Shipping failed'}: ${[...steps, d.text].join('; ')}.` }; }
        if (p.kind === 'neon') {
          const n = await prepareNeon(job, l);
          if (!n.ok || n.noDeploy) return { ok: n.ok, landed: true, text: `${n.ok ? 'Shipped' : 'Shipping stopped'}: ${[...steps, n.text].join('; ')}.` };
          return { ok: true, landed: true, text: steps.join('; '), swap: n.swap };
        }
        return { ok: false, landed: true, text: `${steps.join('; ')}; then stopped: unknown ship profile ${p.kind}.` };
      } catch (e) { return { ok: false, landed: true, text: `${steps.join('; ')}; then stopped: ${e.message}.` }; }
    },
    // Restart Neon onto the new image, detached on the host so it outlives this Neon. If the new Neon doesn't come up
    // (running and "neon listening") within ~90 s, the host puts the old image back.
    async restartNeon(swap) {
      const up = `cd ${q(composeDir)} && docker compose up -d --no-deps --no-build ${q(neonService)}`;
      const script = `sleep 2; docker tag ${q(swap.image)} neon:local && ${up}; ok=; for i in $(seq 1 ${restartWait.tries}); do sleep ${restartWait.every}; if [ "$(docker inspect -f '{{.State.Running}}' ${q(neonContainer)} 2>/dev/null)" = true ] && docker logs ${q(neonContainer)} 2>&1 | grep -q 'neon listening'; then ok=1; break; fi; done; [ -n "$ok" ] || { docker tag ${q(swap.rollback)} neon:local && ${up}; }`;
      note('Restarting Neon now to deploy it. I\'ll be back in about a minute and report how it went.');
      return must(`setsid nohup sh -c ${q(script)} >/dev/null 2>&1 < /dev/null & echo started`, 'starting the restart');
    },
    // Run by the Neon that comes up: is it the job's image, the old one (the host rolled back), or something else?
    async verifyNeon(swap) {
      const running = out(await sh(`docker inspect -f '{{.Image}}' ${q(neonContainer)}`));
      if (running === swap.id) return { ok: true };
      if (running === swap.rollbackId) return { ok: false, text: 'the new image didn\'t come up properly, so Neon went back to the image it had before' };
      return { ok: false, text: 'Neon is running a different image than the one this job built (another deploy?), so it was left as it is' };
    },
  };
}
