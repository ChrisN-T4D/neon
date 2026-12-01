// A job's envelope: what approving its plan card allows, beyond the steps as first written (the owner, 2026-11-30: "one plan,
// with flexibility to adapt"). Inside it the orchestrator may adjust the plan without a card: add, edit, retry or skip steps,
// add a file inside the scope, write a new check that uses programs the plan already used. Leaving it (a file outside the
// scope, a program the plan never ran, a change to the final checks) needs the user's OK on a card.
//   scope:    folders ("app/") and single files ("docker-compose.yml") relative to the repo. A plan may list its own;
//             otherwise it is the folders of the files its steps change (a file at the top of the repo stands for itself).
//   programs: every program the plan's command checks run, read through `sh -c '…'` scripts; plus anything Neon's own
//             command rules let an assistant run without asking (classify: read or safe).
import { posix } from 'node:path';
import { classify } from '../policy/classify.mjs';
export { scopeOf, inScope, scopeEntryOk } from './contracts.mjs';

const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh']);
const BUILTINS = new Set(['cd', 'true', 'false', 'test', '[', '[[']);
const SKIP = new Set(['!', 'command', 'exec', 'time', 'env', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', '{', '}', '(', ')']);

// Split a command into its simple commands (at && || ; | and newlines, outside quotes), each as words with the quotes taken
// off. Enough to see which programs it runs; it never runs anything. null when the quotes don't close.
function words(cmd) {
  const segs = [[]]; let w = null, q = null;
  const end = () => { if (w !== null) { segs.at(-1).push(w); w = null; } };
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (q === "'") { if (ch === "'") q = null; else w += ch; continue; }
    if (q === '"') { if (ch === '\\' && i + 1 < cmd.length) { w += cmd[i + 1]; i += 1; } else if (ch === '"') q = null; else w += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; w ??= ''; continue; }
    if (ch === '\\' && i + 1 < cmd.length) { w = (w ?? '') + cmd[i + 1]; i += 1; continue; }
    if (/\s/.test(ch) && ch !== '\n') { end(); continue; }
    if (ch === '&' && w && /[<>]$/.test(w)) { w += ch; continue; } // 2>&1 is a redirection, not "run in the background"
    if (ch === '\n' || ch === ';' || ch === '|' || ch === '&') { end(); if (segs.at(-1).length) segs.push([]); if ((ch === '|' || ch === '&') && cmd[i + 1] === ch) i += 1; continue; }
    w = (w ?? '') + ch;
  }
  if (q) return null;
  end();
  return segs.filter((x) => x.length);
}

// The programs a command runs, read through nested shell scripts. null when Neon can't tell (it doesn't parse).
export function programsOf(cmd, depth = 0) {
  const segs = words(String(cmd ?? ''));
  if (!segs) return null;
  const out = new Set();
  for (const seg of segs) {
    const argv = seg.filter((a) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(a) && !/^\d*[<>]/.test(a));
    if (BUILTINS.has(argv[0])) continue;
    let i = 0; while (i < argv.length && SKIP.has(argv[i])) i += 1;
    const prog = argv[i]; if (!prog || BUILTINS.has(prog)) continue;
    if (SHELLS.has(posix.basename(prog))) {
      const ci = argv.findIndex((a, k) => k > i && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
      if (ci < 0 || depth >= 2 || argv[ci + 1] == null) return null;
      const inner = programsOf(argv[ci + 1], depth + 1); if (!inner) return null;
      for (const p of inner) out.add(p);
      continue;
    }
    out.add(posix.basename(prog));
  }
  return out;
}
export function programsOfAll(commands) { const out = new Set(); for (const c of commands) { const p = programsOf(c); if (p) for (const x of p) out.add(x); } return out; }

// Can a new check command run inside the envelope? null when it can; otherwise why not (shown on the card).
export function commandInEnvelope(cmd, approved) {
  const c = classify(String(cmd ?? ''));
  if (c.tier === 'read' || c.tier === 'safe') return null; // Neon lets an assistant run it without asking anyway
  const progs = programsOf(cmd);
  if (!progs) return `Neon can't read what \`${cmd}\` runs`;
  const fresh = [...progs].filter((p) => !approved.has(p));
  return fresh.length ? `\`${cmd}\` runs ${fresh.join(', ')}, which this job's plan never ran` : null;
}
