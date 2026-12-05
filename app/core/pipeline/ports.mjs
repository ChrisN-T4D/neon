// The job runner's real ports (runner.mjs lists them): git worktrees on the device that holds the repos, Neon's own checks,
// diffs, applying a text worker's files, the workers, cards and reports. Every command here is Neon's code, run with
// `approved: true` because the user approved it on the plan card (or it is Neon's own git plumbing); check commands still
// go through the same secret and student-data walls as everything else.
//
// A job's working copy: `git worktree add` of the repo's HEAD at <home>/neon-jobs/<job id>, on branch job/<job id>. Each
// step that passes is committed there (only its own files) and anything else is reset, so the next step's diff is its own.
// The repo's node_modules, when it has one, is linked in so `npm test` works; like any symlink in the worktree, the fence
// refuses writes through it.
import { HOST_DEVICE, HOST_HOME } from '../config/host.mjs';
import { classify, policyHits } from '../policy/classify.mjs';
import { isSecretPath, isStudentPath, secretByWordOnly } from '../policy/policy.mjs';
import { exceptionLine, mayRemember } from '../policy/overrides.mjs';
import { ENGINES } from './config.mjs';
import { cleanPath, nodeTestArgs, nodeTestDirError } from './contracts.mjs';
import { checkLiftOf, liftOf } from './permissions.mjs';

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const stdout = (r) => String(r.output ?? '').split('\n[stderr]\n')[0];
const tail = (s, n = 600) => { const t = String(s ?? '').trim(); return t.length > n ? `…${t.slice(-n)}` : t; };
const NUMSTAT = /^(\d+|-)\t(\d+|-)\t(.+)$/;
// A job's commits use the repo's own git identity; a repo (or machine) with none gets this one, for that command only.
// The message goes in as octal escapes that printf turns back into the text: a step called "ntfy-token" written out in the command
// tripped the device's name rule (job-b37d458dc6, 2026-12-01), and only digits and backslashes can't spell any of its words.
const msgArg = (message) => `"$(printf '${[...Buffer.from(String(message), 'utf8')].map((b) => `\\${b.toString(8).padStart(3, '0')}`).join('')}')"`;
export const commitCmd = (message) => `if git config user.email >/dev/null; then git commit -q --allow-empty --no-verify -m ${msgArg(message)}; else git -c user.name='Neon pipeline' -c user.email=neon-pipeline@localhost commit -q --allow-empty --no-verify -m ${msgArg(message)}; fi`;

export function createPorts({ devices, device = HOST_DEVICE, jobsDir = null, text, agent, shipper = null, credentials = null, rules = null, quota = null, cards = () => {}, report = () => {}, progress = () => {}, newCardId = () => `pcard-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, log = () => {}, projectOf = () => null, reviewer = null }) {
  const home = () => devices.homeOf?.(device) ?? HOST_HOME;
  const jobsRoot = () => jobsDir ?? `${home()}/neon-jobs`;
  // lift: the job's permissions (permissions.mjs), for a command that names its files in its working copy.
  const sh = (cmd, timeout = 120000, lift = null) => devices.runCommand(device, cmd, { approved: true, timeout, ...(lift ? { lift } : {}) });
  const must = async (cmd, what, timeout, lift = null) => { const r = await sh(cmd, timeout, lift); if (!r.ok) throw new Error(`${what} failed (exit ${r.code}): ${tail(r.output)}`); return stdout(r); };

  const linkedOf = (job) => Array.isArray(job?.worktree?.linked)
    ? job.worktree.linked
    : (job?.worktree?.symlinks ?? []).includes('node_modules') ? ['node_modules'] : [];
  const diffSpecs = (linked) => ['.', ...linked.map((p) => `:!/${p}`)].map(q).join(' ');
  const stageUntracked = (specs) => `git ls-files --others --exclude-standard -z -- ${specs} | xargs -0 -r git add -N --`;
  const cleanExcludes = (linked) => linked.map((p) => ` -e ${q(`/${p}`)}`).join('');
  const diffOf = async (root, linked = []) => {
    const specs = diffSpecs(linked);
    return (await must(`cd ${q(root)} && ${stageUntracked(specs)} && git diff --numstat --no-renames HEAD -- ${specs}`, 'reading the diff'))
      .split('\n').map((l) => l.match(NUMSTAT)).filter(Boolean).map(([, a, r, path]) => ({ path, added: a === '-' ? 0 : Number(a), removed: r === '-' ? 0 : Number(r) }));
  };
  const allowedOf = (job, step) => (step ? step.files : job.scope?.files ?? []);
  const throughLink = (job, p) => (job.worktree?.symlinks ?? []).some((l) => p === l || p.startsWith(`${l}/`));
  // Commit just these files (the ones changed among them), then put the worktree back to that commit.
  const commitFiles = async (job, files, message) => {
    const root = job.worktree.root, linked = linkedOf(job);
    const changed = (await diffOf(root, linked)).map((d) => d.path).filter((p) => files.includes(p));
    await must(`cd ${q(root)} && ${changed.length ? `git add -A -- ${changed.map(q).join(' ')} && ` : ''}${commitCmd(message)} && git reset -q --hard && git clean -fdq${cleanExcludes(linked)}`, 'committing', undefined, liftOf(job));
  };

  let pipeline = null;
  const ports = {
    bind(p) { pipeline = p; return ports; },
    ...(quota ? { quota } : {}),
    // The project a repo belongs to (core/projects/registry.mjs byPath), stamped on a job as job.projectId; null outside every project.
    projectOf(repo) { try { return projectOf(repo) ?? null; } catch { return null; } },
    // A file that is a "secret" only by a word in its name (ChangePasswordForm.js) isn't walled for planning: the job's permissions card
    // asks the user for it (permissions.mjs), and until they allow it the walls refuse it as before.
    isWalled(path, job) { const abs = `${job.repo ?? ''}/${path}`; if (isSecretPath(abs) && !secretByWordOnly(abs)) return 'secrets'; if (!job.local && !job.notPrivate && isStudentPath(abs)) return 'student data'; return null; },
    // The second model's check of a Herdr build's report against what changed (herdr-review.mjs). Only there when a reviewer is set up.
    // A local job, or any changed file the walls call student data, is checked by the local model and nothing else.
    ...(reviewer ? { reviewReport: ({ job, report, changes, signal }) => reviewer.review({ job, report, changes, signal, student: !!job.local || (!job.notPrivate && changes.paths.some((p) => isStudentPath(`${job.repo ?? ''}/${p}`))) }) } : {}),
    // The owner's way out for a repo the private-data rules match by its path (core/policy/overrides.mjs): never for grading records.
    mayReopen(repo) { return !!rules?.addException && !!exceptionLine(repo) && mayRemember(repo); },
    reopen(repo) { if (!ports.mayReopen(repo)) throw new Error(`${repo} can't be taken out of the private-data rules from a card`); rules.addException(exceptionLine(repo), 'owner (job card)'); },

    run(args) {
      const kind = ENGINES[args.role.engine]?.kind;
      if (kind === 'text') return text.run({ ...args, scope: pipeline.mcp.keys.resolve(args.key)?.pipeline });
      return agent.run(args);
    },

    // Before a plan (or a quick fix's scope) is accepted: can a job's working copy be made from this repo? Null when it can;
    // otherwise why not, worded so the model that chose it can fix it (it gets this as the rejection, and the owner never sees a
    // plan that can't start). worktree.create checks the same things again.
    async checkRepo(repo) {
      const r = String(repo ?? '').replace(/\/+$/, '');
      if (!r.startsWith('/') || r.split('/').includes('..')) return `repo must be an absolute path (got "${repo}").`;
      if (isSecretPath(r)) return `${r} is behind the secrets wall; pick another repo.`;
      if (r === jobsRoot() || r.startsWith(`${jobsRoot()}/`)) return `${r} is one of Neon's job working copies, not a repo; use the repo it was made from.`;
      const top = await sh(`git -C ${q(r)} rev-parse --show-toplevel`);
      if (!top.ok) {
        const there = (await sh(`test -d ${q(r)}`)).ok;
        return there ? `${r} isn't inside a git repository. A job works in a git working copy of its repo, so repo has to be (the top folder of) a git repository.` : `${r} doesn't exist on ${device}.`;
      }
      const t = stdout(top).trim();
      if (!(await sh(`git -C ${q(t)} rev-parse -q --verify HEAD`)).ok) return `${t} has no commits yet, so there is nothing to make a working copy from.`;
      if (t !== r) {
        const sub = r.slice(t.length + 1), committed = stdout(await sh(`git -C ${q(t)} ls-tree -d --name-only HEAD -- ${q(sub)}`)).trim() !== '';
        return `${r} is a folder inside the git repository ${t}, not its top folder. A job's working copy is the whole repository, so set repo to ${t}, give every file from there (${sub}/...), and write check commands that work from ${t} (for example with ${sub}/ in their paths).`
          + (committed ? '' : ` Note: ${sub}/ isn't committed in ${t}, so the working copy won't have what is in it now. New files there are fine; read existing ones from ${r} itself.`);
      }
      return null;
    },

    // Before a plan is accepted: does each check command's program exist on the device? A check that can only exit 127
    // fails every attempt whatever the work. Also catches `node --test <folder>` (even without trailing "/") against the repo,
    // which fails with MODULE_NOT_FOUND on Node 22. Returns the problems, worded for the orchestrator (empty when fine).
    async checkCommands(commands, repo = null) {
      const SKIP = new Set(['cd', '!', '(', '{', 'if', 'test', '[', 'true', 'false', 'exit', 'export', 'set', 'env', 'time', 'command', 'exec', 'echo', 'printf']);
      const progOf = (cmd) => {
        for (const part of String(cmd).split(/&&|\|\||;/)) {
          const toks = part.trim().split(/\s+/).filter((t) => t && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
          const t = toks[0]; if (!t || SKIP.has(t)) continue;
          return /^[A-Za-z0-9_.+-]+$/.test(t) ? t : null;
        }
        return null;
      };
      const errors = [];
      const first = new Map(); for (const c of commands) { const p = progOf(c); if (p && !first.has(p)) first.set(p, c); }
      if (first.size) {
        const r = await sh(`for p in ${[...first.keys()].map(q).join(' ')}; do command -v "$p" >/dev/null 2>&1 || echo "missing $p"; done; command -v python3 >/dev/null 2>&1 && echo has-python3; true`);
        const lines = stdout(r).split('\n').map((l) => l.trim()), missing = lines.filter((l) => l.startsWith('missing ')).map((l) => l.slice(8));
        errors.push(...missing.map((p) => `\`${p}\` isn't installed on ${device}, so the check \`${first.get(p)}\` could only fail (exit 127).${p === 'python' && lines.includes('has-python3') ? ' Use python3.' : ' Use a program that is there.'}`));
      }
      if (repo) {
        const checkDirs = new Map();
        for (const c of commands) for (const a of nodeTestArgs(c)) if (cleanPath(a) && !/[*?[\]]/.test(a) && !checkDirs.has(a)) checkDirs.set(a, c);
        if (checkDirs.size) {
          const r = await sh(`cd ${q(repo)} && for p in ${[...checkDirs.keys()].map(q).join(' ')}; do [ -d "$p" ] && echo "dir $p"; done; true`);
          for (const l of stdout(r).split('\n').map((x) => x.trim())) if (l.startsWith('dir ')) { const d = l.slice(4); errors.push(nodeTestDirError('A check', checkDirs.get(d), [d])); }
        }
      }
      return errors;
    },

    worktree: {
      async create(job) {
        const repo = String(job.repo ?? '').replace(/\/+$/, '');
        if (!repo.startsWith('/') || repo.split('/').includes('..')) throw new Error(`the repo must be an absolute path (got "${job.repo}")`);
        if (isSecretPath(repo)) throw new Error(`${repo} is behind the secrets wall`);
        const top = (await must(`git -C ${q(repo)} rev-parse --show-toplevel`, `checking ${repo} is a git repository`)).trim();
        if (top !== repo) throw new Error(`${repo} is not the top folder of a git repository (that is ${top})`);
        const root = `${jobsRoot()}/${job.id}`, branch = `job/${job.id}`;
        await must(`mkdir -p ${q(jobsRoot())} && git -C ${q(repo)} worktree add -q -b ${q(branch)} ${q(root)} HEAD`, 'creating the job\'s worktree');
        const linked = (await must(`if [ -d ${q(`${repo}/node_modules`)} ] && [ ! -e ${q(`${root}/node_modules`)} ]; then ln -s ${q(`${repo}/node_modules`)} ${q(`${root}/node_modules`)} && echo node_modules; fi; true`, 'linking node_modules'))
          .split('\n').map((l) => l.trim()).filter(Boolean);
        const base = (await must(`git -C ${q(root)} rev-parse HEAD`, 'reading the base commit')).trim();
        const baseBranch = (await must(`git -C ${q(repo)} branch --show-current`, 'reading the checkout\'s branch')).trim(); // where the work lands when it ships
        const symlinks = (await must(`cd ${q(root)} && find . -path ./.git -prune -o -type l -print`, 'listing symlinks')).split('\n').map((l) => l.trim().replace(/^\.\//, '')).filter(Boolean);
        log(`pipeline ${job.id}: worktree ${root} on ${device} (branch ${branch}, base ${base.slice(0, 7)})`);
        return { device, repo, root, branch, base, baseBranch, symlinks, linked };
      },
      async commit(job) {
        if (job.lane === 'fix') await commitFiles(job, job.scope.files, `Neon quick fix ${job.id}: ${job.scope.change}`);
        const sha = (await must(`git -C ${q(job.worktree.root)} rev-parse HEAD`, 'reading the commit')).trim();
        return { branch: job.worktree.branch, sha };
      },
      async discard(job) {
        const w = job.worktree; if (!w) return;
        await sh(`git -C ${q(w.repo)} worktree remove --force ${q(w.root)}; git -C ${q(w.repo)} branch -D ${q(w.branch)}; true`);
      },
    },

    async stepPassed({ job, step }) { await commitFiles(job, step.files, `Neon job ${job.id}, step ${step.id}: ${step.title}`); },
    async diff({ job }) { return diffOf(job.worktree.root, linkedOf(job)); },
    async patch({ job }) {
      const specs = diffSpecs(linkedOf(job));
      return must(`cd ${q(job.worktree.root)} && ${stageUntracked(specs)} && git diff --no-renames HEAD -- ${specs}`, 'reading the diff');
    },

    async apply({ job, step, result }) {
      const root = job.worktree.root, allowed = allowedOf(job, step), who = step ? 'the step\'s' : 'the fix\'s';
      for (const f of result.files ?? []) {
        if (!cleanPath(f.path) || !allowed.includes(f.path)) throw new Error(`refused: ${f.path} is not one of ${who} files (${allowed.join(', ')})`);
        if (throughLink(job, f.path)) throw new Error(`refused: ${f.path} goes through a symlink in the worktree`);
      }
      for (const f of result.files ?? []) await devices.writeFile(device, `${root}/${f.path}`, f.content, { by: 'pipeline', lift: liftOf(job) });
      if (result.patch) {
        const pf = `${jobsRoot()}/${job.id}.patch`;
        await devices.writeFile(device, pf, result.patch.endsWith('\n') ? result.patch : `${result.patch}\n`, { by: 'pipeline' });
        try {
          const touched = (await must(`git -C ${q(root)} apply --numstat ${q(pf)}`, 'reading the patch')).split('\n').map((l) => l.match(NUMSTAT)?.[3]).filter(Boolean);
          const bad = touched.filter((p) => !cleanPath(p) || !allowed.includes(p));
          if (bad.length) throw new Error(`refused: the patch changes ${bad.join(', ')}, which ${who} list doesn't include`);
          const links = touched.filter((p) => throughLink(job, p));
          if (links.length) throw new Error(`refused: the patch touches ${links.join(', ')}, which goes through a symlink in the worktree`);
          // An agent that wrote the files itself sometimes hands in the same change as a patch too: it is already there, so
          // applying it again would fail ("patch does not apply") and count as a failed attempt.
          if ((await sh(`git -C ${q(root)} apply --reverse --check ${q(pf)}`)).ok) log(`pipeline ${job.id}: the patch is already in the working copy; not applied twice`);
          else await must(`git -C ${q(root)} apply --whitespace=nowarn ${q(pf)}`, 'applying the patch');
        } finally { await sh(`rm -f ${q(pf)}`); }
      }
    },

    // Neon runs each check itself, from the worktree root. A command that would touch a secret (or student data, for a
    // cloud job) is refused here exactly as it would be for a model.
    async checks({ job, checks }) {
      const results = [];
      for (const c of checks) {
        const cl = classify(c.run), hits = policyHits(cl.segs ?? [[c.run]], job.local ? 'local' : 'cloud', { groups: cl.groups, home: home(), cwd: job.worktree.repo ?? job.repo, lift: checkLiftOf(job) });
        if (hits) { results.push({ run: c.run, exit: 126, output: `refused by Neon's walls: ${typeof hits === 'string' ? hits : JSON.stringify(hits)}` }); continue; }
        const r = await sh(`cd ${q(job.worktree.root)} && ${c.run}`, (c.timeout_s ?? 600) * 1000, liftOf(job));
        results.push({ run: c.run, exit: r.ok ? 0 : (r.code || 1), output: r.output });
      }
      return { results };
    },

    // A quick fix's checks: the repo's own test command, when it has one Neon can see. (Ship profiles take this over in phase 3b.)
    async repoChecks(job) {
      try {
        const pkg = JSON.parse(await devices.readFile(device, `${job.worktree.root}/package.json`));
        const t = pkg?.scripts?.test;
        return typeof t === 'string' && t.trim() && !/no test specified/.test(t) ? ['npm test'] : [];
      } catch { return []; }
    },

    // ---- a job's permissions (permissions.mjs): where its copy will be, and what its credentials and push need
    rootOf: (job) => job.worktree?.root ?? `${jobsRoot()}/${job.id}`,
    homeDir: () => home(),
    // A plan's needs.credentials, checked before the user sees the plan: each one exists, is open to this kind of model, runs on a
    // device (an API credential has its own tool), and each listed command passes its rules. Errors for the orchestrator.
    checkCredentials(needs, klass) {
      const errors = [];
      for (const n of needs ?? []) {
        if (!credentials) { errors.push(`needs.credentials: no credentials are set up in this Neon, so ${n.name} can't be used.`); continue; }
        const item = credentials.list(klass).items.find((c) => c.name === n.name);
        if (!item) { errors.push(`needs.credentials: there is no credential "${n.name}" open to this job. These are: ${credentials.list(klass).items.map((c) => c.name).join(', ') || 'none'}.`); continue; }
        if (item.kind === 'api') { errors.push(`needs.credentials: ${n.name} is an API credential with its own tool; a job can't use it.`); continue; }
        for (const cmd of n.commands) {
          try { const p = credentials.prepare({ name: n.name, device: item.device, command: cmd, klass }); if (p.review) errors.push(`needs.credentials: \`${cmd}\` runs a script the user reads on a card each time, so a job can't run it.`); }
          catch (e) { errors.push(`needs.credentials: \`${cmd}\` with ${n.name}: ${e.message}`); }
        }
      }
      return errors;
    },
    async credentialStatus(name) { if (!credentials) return { ok: false, missing: ['no credentials are set up in this Neon'] }; try { return await credentials.readiness(name); } catch (e) { return { ok: false, missing: [String(e.message).slice(0, 200)] }; } },
    credentialsFor: (klass) => (credentials ? credentials.list(klass).items.filter((c) => c.kind !== 'api').map((c) => ({ name: c.name, description: c.description, device: c.device, commands: c.commands })) : []),
    credentialDevice: (name, klass) => credentials?.list(klass).items.find((c) => c.name === name)?.device ?? null,
    async pushAccess(job) { return shipper?.pushAccess ? shipper.pushAccess(job) : null; },

    // The ship stage (ship.mjs): land when safe, push, deploy by the repo's profile. Without a shipper a job ends committed on its own branch.
    async ship({ job }) { return shipper ? shipper.ship(job) : { ok: true, text: `Committed on branch ${job.worktree?.branch ?? `job/${job.id}`} in ${job.repo}.` }; },
    restartNeon: (swap) => shipper.restartNeon(swap),
    verifyNeon: (swap) => shipper.verifyNeon(swap),
    shipProfile: (job) => shipper?.profileFor(job.repo) ?? null,
    shipDescribe: (job) => shipper?.describe(job) ?? null,

    async card({ job, kind, data, choices }) { const id = newCardId(); await cards({ id, job, kind, data, choices }); return id; },
    async report(job) { await report(job); },
    progress(job, change) { progress(job, change); },
  };
  return ports;
}
