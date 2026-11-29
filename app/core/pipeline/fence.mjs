// The write fence. Every gateway call made with a pipeline key passes here before the tool's own rules (which still
// apply: the secret and student-data walls never move). A key reaches only its run's tools; write_file lands only on the
// step's files inside the job's worktree; run_command runs only the plan's own commands, from the worktree root.
// Returns the arguments to use (run_command's are rewritten to run in the worktree).
import { posix } from 'node:path';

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
  const f = scope.fence;
  if (name === 'write_file') {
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
    if (args.credential) refuse('a pipeline run may not use credentials.');
    if (args.device !== f.device) refuse(`this job's worktree is on ${f.device}, not ${args.device}.`);
    const cmd = String(args.command ?? '').trim();
    if (!f.commands.includes(cmd)) refuse(`only this step's own check commands may run (${f.commands.join(' | ') || 'none'}). Neon runs the checks itself after you submit.`);
    return { device: args.device, command: `cd ${quote(f.root)} && ${cmd}`, ...(args.reason ? { reason: args.reason } : {}) };
  }
  return args;
}
