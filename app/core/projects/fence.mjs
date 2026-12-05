// The main-chat fence (docs/NEON-PROJECTS-PLAN.md, phase 1 step 6). Repo work belongs to the project's own conversation, so once projects
// routing is on, the main chat may not change anything inside a project's repo: write_file into it, or a command that isn't read-only (by the
// gateway's own classifier) touching a path in it, is refused with the project's name. Reading stays open everywhere. A project's own
// conversation, a Writing document session and a pipeline run (which has its own fence) are not affected.
//
// In shadow (the default until the Projects tab exists) nothing is refused: each call the fence would refuse is written to the shadow log, so the
// rule can be checked against real use before it bites. Off: nothing at all.
import { HOST_DEVICE, HOST_HOME } from '../config/host.mjs';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { classify as defaultClassify } from '../policy/classify.mjs';

const PATHISH = /^(~\/|\/)/;
const inside = (p, root) => p === root || p.startsWith(`${root}/`);

// classify(device, command) -> { tier: 'read' | 'safe' | 'risky', segs: [[argv...]] | null }; home(device) -> that device's home folder.
export function createProjectFence({ registry, mode, shadowFile, classify = (d, c) => defaultClassify(c), home = () => HOST_HOME, now = Date.now, log = () => {} }) {
  const norm = (p, device) => {
    const s = String(p ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (!PATHISH.test(s)) return null;
    return posix.normalize(s.startsWith('~/') ? `${home(device)}/${s.slice(2)}` : s).replace(/\/+$/, '') || '/';
  };
  // The repo places of a project on a device: its home, worktrees and other repos (attached folders like ~/lab or ~/bin are not repo work).
  const ownerOf = (path, device) => {
    for (const p of registry.list()) {
      const roots = [...(p.home.device === device ? [p.home.path, ...p.worktrees] : []), ...p.otherRepos.filter((r) => r.device === device).map((r) => r.path)];
      if (roots.some((r) => inside(path, r))) return p;
    }
    return null;
  };
  const pathsOfCommand = (device, command, cwd) => {
    const c = classify(device, command);
    if (c?.tier === 'read') return { readOnly: true, paths: [] };
    const words = (c?.segs ?? [String(command ?? '').split(/\s+/)]).flat().filter((w) => typeof w === 'string');
    return { readOnly: false, paths: [cwd, ...words].map((w) => norm(w, device)).filter(Boolean) };
  };
  const shadow = (rec) => { try { mkdirSync(dirname(shadowFile), { recursive: true }); appendFileSync(shadowFile, `${JSON.stringify({ at: new Date(now()).toISOString(), kind: 'fence', ...rec })}\n`, { mode: 0o600 }); } catch (e) { log(`projects fence: shadow log: ${e.message}`); } };

  // -> null (let it through) or the refusal text. caller: the gateway caller ({ user, class, docSession?, projectSession?, pipeline? }).
  return function check(name, args, caller) {
    if (caller?.pipeline || caller?.docSession || caller?.projectSession || caller?.user === 'scheduler') return null;
    if (!['write_file', 'edit_file', 'delete_file', 'run_command'].includes(name)) return null;
    const m = mode(); if (m === 'off') return null;
    const device = String(args?.device ?? HOST_DEVICE);
    let hit = null, path = null;
    if (name !== 'run_command') { path = norm(args?.path, device); hit = path ? ownerOf(path, device) : null; }
    else {
      const { readOnly, paths } = pathsOfCommand(device, args?.command, args?.cwd);
      if (!readOnly) for (const p of paths) { const o = ownerOf(p, device); if (o) { hit = o; path = p; break; } }
    }
    if (!hit) return null;
    const why = `${path} is in the ${hit.name} project. Changes to a project's repo are made in that project's own conversation (Projects tab), not the main chat: open ${hit.name} there, or tell the user to hand this off to it. Reading files and running read-only commands here is fine.`;
    if (m === 'shadow') { shadow({ tool: name, device, path, project: hit.id, user: caller?.user ?? null }); return null; }
    return why;
  };
}
