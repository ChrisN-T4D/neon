// A job's permissions (the owner, 2026-12-01: "I keep running into protected paths issues, and I also don't want to run into doesn't
// have token or authorization, I need to approve that before the plan goes through"). Before any step runs, Neon works out from
// the plan what a wall would refuse and what the job needs that only the user can give, with the same rules the walls use:
//   - hard: something no card can allow (a key, .env, .ssh, a credential store; a command Neon's own walls refuse). The plan goes
//     back to the orchestrator with the reason, before the user ever sees it.
//   - lift: a path refused only because a word in its name (token, secret, credential or password: ChangePasswordForm.js,
//     token-store.mjs) trips the name rules: Neon's secret file-name rule (policy.mjs secretByWordOnly) and the device's own name
//     rule (devices/agents/node/lib/base.mjs; in a command, any such word after its last "/"). The permissions card asks; approving
//     lets exactly those paths past those rules, for this job's keys and commands, in its working copy only. Both are checked again
//     where they are enforced: the fence, the gateway, and the device.
//   - credentials the plan names (needs.credentials), with the exact commands; the card says whether each one's token is saved.
//   - push: whether this machine can reach the remote the job will push to.
// The permissions card comes after the plan card on every job (the owner: "Every job"); a step that gains a path mid-job gets a card for
// just that path before it runs.
import { posix } from 'node:path';
import { protectedWhy } from '../../devices/agents/node/lib/base.mjs';
import { classify, policyHits } from '../policy/classify.mjs';
import { isSecretPath, secretByWordOnly } from '../policy/policy.mjs';

const WORD = /token|secret|credential|password/i;
const cmdsOf = (checks) => (checks ?? []).filter((c) => c.type === 'command').map((c) => c.run);
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// A word of a command, quotes off, if it can stand for a path in the repo: relative, no "..", not a flag or VAR=value.
const repoPath = (w, root) => {
  let p = w.replace(/^['"]|['"]$/g, '');
  if (p.startsWith(`${root}/`)) p = p.slice(root.length + 1);
  if (!p || p.startsWith('/') || p.startsWith('~') || p.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(p) || /[\s;&|<>`$]/.test(p)) return null;
  const n = posix.normalize(p);
  return n.split('/').includes('..') || n === '.' ? null : n.replace(/\/+$/, '');
};

// What the plan's files and commands run into. root: the job's working copy (it may not exist yet: <home>/neon-jobs/<id>).
// klass: 'cloud' | 'local' (which of Neon's walls apply). repo: the repo the copy stands for (Neon's walls see the commands' relative
// paths there, as they do at run time). Returns { lift: [{ path, why }], hard: [text] }.
export function scanPlan({ root, repo = null, steps = [], finalChecks = [], klass = 'cloud', home = '' }) {
  const cwd = repo ?? root;
  const lift = new Map(), hard = [], addLift = (path, why) => { if (!lift.has(path)) lift.set(path, why); };
  for (const s of steps) for (const f of s.files ?? []) {
    const abs = `${root}/${f}`, why = protectedWhy(abs), secret = isSecretPath(abs), byWord = secret && secretByWordOnly(abs);
    if (why === 'hard' || (secret && !byWord)) hard.push(`Step ${s.id}: ${f} is a kind of file Neon and the device never let anyone read or change (keys, .env files, .ssh, credential stores). Leave it out of the plan; no card can allow it.`);
    else if (why === 'name' || byWord) addLift(f, `a file step ${s.id} changes`);
  }
  const cmds = [...steps.flatMap((s) => cmdsOf(s.checks).map((run) => ({ run, where: `Step ${s.id}` }))), ...finalChecks.map((c) => ({ run: c.run ?? c, where: 'A final check' }))];
  for (const { run, where } of cmds) {
    const cl = classify(run), segs = cl.segs ?? [[run]], text = `cd ${quote(root)} && ${run}`;
    const hits = policyHits(segs, klass, { groups: cl.groups, home, cwd }), why = protectedWhy(text, null, { command: true });
    if (!hits && !why) continue;
    if ((hits && hits.kind !== 'secret') || why === 'hard') { hard.push(`${where}: \`${run}\` is refused by ${hits && hits.kind !== 'secret' ? `Neon's ${hits.kind === 'student' ? 'student-data' : hits.kind === 'site' ? 'own-Nextcloud' : hits.kind} wall (${String(hits.arg ?? '').slice(0, 80)})` : 'the device (it names keys, .env files, .ssh or a credential store)'}. Check it another way; no card can allow it.`); continue; }
    // A name rule: the words that trip it. Those that are paths in the repo can be approved; anything else (a flag, some text) can't.
    const words = cl.segs ? cl.segs.flat().filter((w) => typeof w === 'string') : run.split(/\s+/);
    const paths = [...new Set(words.filter((w) => WORD.test(w)).map((w) => repoPath(w, root)).filter(Boolean))], lift = { root, paths, ...(repo ? { repo } : {}) };
    if (paths.length && !policyHits(segs, klass, { groups: cl.groups, home, cwd, lift }) && !protectedWhy(text, lift, { command: true })) { for (const p of paths) addLift(p, `named by ${where.toLowerCase()}: ${run}`); continue; }
    hard.push(`${where}: \`${run}\` has "token", "secret", "credential" or "password" in it outside a path in the repo${hits?.kind === 'secret' ? `, or names a real secret (${String(hits.arg ?? '').slice(0, 80)})` : ''}. The walls refuse that whatever is approved: reword the command (for example, run the test file by its folder, or drop the test-name filter).`);
  }
  return { lift: [...lift].map(([path, why]) => ({ path, why })), hard };
}

// The paths in a scan the job's grant doesn't cover yet.
export const newLifts = (scan, granted = []) => scan.lift.filter((l) => !granted.includes(l.path));

// What a job's keys and Neon's own commands carry to the device: null until the card approved something.
export const liftOf = (job) => (job.grant?.lift?.length && job.worktree?.root ? { root: job.worktree.root, paths: job.grant.lift } : null);
// The same, for Neon's walls on a check command, which see its relative paths in the repo the copy stands for.
export const checkLiftOf = (job) => { const l = liftOf(job); return l ? { ...l, repo: job.worktree.repo ?? job.repo } : null; };
