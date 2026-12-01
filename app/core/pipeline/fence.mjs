// The write fence. Every gateway call made with a pipeline key passes here before the tool's own rules (which still
// apply: the secret and student-data walls never move). A key reaches only its run's tools; write_file lands only on the
// step's files inside the job's worktree; run_command runs only the plan's own commands, from the worktree root.
// Returns the arguments to use (run_command's are rewritten to run in the worktree).
import { posix } from 'node:path';
import { isSecretPath, isStudentPath, secretByWordOnly } from '../policy/policy.mjs';

const refuse = (text) => { throw Object.assign(new Error(`refused: ${text}`), { fence: true }); };
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// The path relative to root when it is inside root, else null. Paths are taken as written: "~" and relative paths are
// refused rather than guessed. (The worktree is created without symlinks, and phase 2's worktree check refuses any
// that appear, so a path inside root stays inside root.)
export function inside(root, p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return null;
  const n = posix.normalize(p);
  if (n === root || !n.startsWith(`${root}/`)) return null;
  return n.slice(root.length + 1);
}

export function checkFence(name, args, scope) {
  if (!scope.tools.includes(name)) refuse(`this step's key can't use ${name}. It can use: ${scope.tools.join(', ')}.`);
  // A job's working copy sits at ~/neon-jobs/<id>, not under the repo's own name, so a wall written for the repo (a grader repo
  // walled as student data by name) would not see it. Every path inside the copy is checked as the repo path it stands for.
  const wt = scope.worktree;
  if (wt) {
    const cloud = scope.cls !== 'local';
    const gitSub = name === 'git_info' && typeof args.repo === 'string' && args.repo.startsWith('/') && typeof args.path === 'string' && args.path && !args.path.startsWith('/') ? posix.normalize(`${args.repo}/${args.path}`) : null;
    for (const p of [args.path, args.cwd, args.repo, gitSub].filter((x) => typeof x === 'string' && x.startsWith('/'))) {
      const n = posix.normalize(p), rel = n === wt.root ? '' : inside(wt.root, n);
      if (rel === null) continue;
      const real = rel ? `${wt.repo}/${rel}` : wt.repo;
      // The job's permissions card may have allowed this exact path: a source file that is a "secret" only by a word in its name.
      if (isSecretPath(real) && !(scope.lift?.paths.includes(rel) && secretByWordOnly(real))) refuse(`${p} is ${real} in the repo, which is behind the secrets wall${secretByWordOnly(real) ? ' (only because of a word in its name: a job can have it allowed on its permissions card, which needs the plan to name it)' : ''}.`);
      if (cloud && isStudentPath(real)) refuse(`${p} is ${real} in the repo, which is behind the student-data wall: a cloud model can't read or change it.`);
    }
    if (name === 'run_command' && cloud && isStudentPath(wt.repo)) refuse(`this job's repo (${wt.repo}) is behind the student-data wall: a cloud model can't run commands in it.`);
  }
  const f = scope.fence;
  if (name === 'write_file' || name === 'edit_file' || name === 'delete_file') {
    if (!f) refuse('this run may not write files.');
    if (args.device !== f.device) refuse(`this job's worktree is on ${f.device}, not ${args.device}.`);
    const rel = inside(f.root, args.path);
    if (rel === null) refuse(`${args.path} is outside this job's worktree (${f.root}). Write with the full path inside it.`);
    const link = (f.symlinks ?? []).find((l) => rel === l || rel.startsWith(`${l}/`));
    if (link) refuse(`${rel} goes through a symlink in the worktree (${link}), so a write could land outside it.`);
    if (!f.files.includes(rel)) refuse(`${rel} isn't one of this step's files (${f.files.join(', ') || 'none'}). Only the plan's files may change; a different file needs a re-plan.`);
    return args;
  }
  if (name === 'run_command') {
    if (!f) refuse('this run may not run commands.');
    const cmd = String(args.command ?? '').trim();
    // A credential: only one the job's permissions card approved, and only the exact commands listed there. It runs where the
    // credential says (its own device and folder), through the credential broker's own rules, with no card: the user approved it.
    if (args.credential) {
      const ok = scope.credentials?.[args.credential];
      if (!ok) refuse(`this job's permissions card didn't approve credential ${args.credential}${scope.credentials ? ` (it approved: ${Object.keys(scope.credentials).join(', ')})` : ''}. A new credential needs the plan changed.`);
      if (!ok.includes(cmd)) refuse(`the permissions card approved only these commands with ${args.credential}: ${ok.join(' | ')}.`);
      return { ...args, command: cmd };
    }
    if (args.device !== f.device) refuse(`this job's worktree is on ${f.device}, not ${args.device}.`);
    if (!f.commands.includes(cmd)) refuse(`only this step's own check commands may run (${f.commands.join(' | ') || 'none'}). Neon runs the checks itself after you submit.`);
    return { device: args.device, command: `cd ${quote(f.root)} && ${cmd}`, ...(args.reason ? { reason: args.reason } : {}) };
  }
  return args;
}
