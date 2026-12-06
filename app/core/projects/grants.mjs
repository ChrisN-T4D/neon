// Project grants (docs/NEON-PROJECTS-PLAN.md, phase 5): fewer approval cards inside a project. The owner switches a grant on for one project
// (the Work pane's button; up to 8 hours). While it is on, a command from THAT project's own conversation that would otherwise raise an
// approval card runs without one, but only when:
//   - it runs on the project's own device, and every path it names is inside the project's repo (its home, worktrees or other repos on that
//     device), with at least one such path (a command with no path at all still asks: it could act anywhere);
//   - it is not one of the hard rules that always get a card (pushes, deploys, deletes, databases, services, permissions, secrets, uploads:
//     policy/auto-review.mjs hardRule);
//   - the user didn't mark run_command "always ask" (forceAsk).
// The walls (secrets, private data) are checked before this, by the tool, as always; a grant never lifts them. The main chat, documents and
// pipeline runs never use a grant (pipeline runs have the job's own plan-card grant).
import { HOST_HOME } from '../config/host.mjs';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { hardRule as defaultHardRule } from '../policy/auto-review.mjs';
import { projectOfSession } from './sessions.mjs';

export const MAX_HOURS = 8;
const inside = (p, root) => p === root || p.startsWith(`${root}/`);

export function createProjectGrants({ file, registry, now = Date.now, home = () => HOST_HOME, hardRule = defaultHardRule, log = () => {} }) {
  const load = () => { try { if (existsSync(file)) { const d = JSON.parse(readFileSync(file, 'utf8')); if (d && typeof d === 'object') return d; } } catch (e) { log(`project grants: ${file} unreadable (${e.message})`); } return {}; };
  const grants = load(); // project id -> { until, by, at }
  const persist = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(grants, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  const active = (id) => { const g = grants[id]; return g && g.until > now() ? g : null; };
  const norm = (p, device) => {
    let s = String(p ?? '').trim().replace(/^['"]|['"]$/g, '');
    const eq = /^-{1,2}[\w-]+=(.*)$/.exec(s); if (eq) s = eq[1].replace(/^['"]|['"]$/g, ''); // --prefix=/etc names a path too
    if (!/^(~\/|\/)/.test(s)) return null;
    return posix.normalize(s.startsWith('~/') ? `${home(device)}/${s.slice(2)}` : s).replace(/\/+$/, '') || '/';
  };
  const rootsOf = (p, device) => [...(p.home.device === device ? [p.home.path, ...p.worktrees] : []), ...p.otherRepos.filter((r) => r.device === device).map((r) => r.path)];

  return {
    MAX_HOURS,
    // The owner's switch. hours: 1..8.
    grant(projectId, { hours = 4, by = 'owner' } = {}) {
      const p = registry.get(projectId); if (!p) throw Object.assign(new Error(`no project ${projectId}`), { status: 404 });
      if (p.status === 'archive') throw Object.assign(new Error(`${p.name} is archived`), { status: 409 });
      const h = Number(hours); if (!Number.isFinite(h) || h < 1 || h > MAX_HOURS) throw Object.assign(new Error(`hours is 1 to ${MAX_HOURS}`), { status: 400 });
      grants[p.id] = { until: now() + h * 3600000, by: String(by), at: now() }; persist(); return { id: p.id, ...grants[p.id] };
    },
    revoke(projectId) { const had = !!grants[projectId]; delete grants[projectId]; persist(); return had; },
    status(projectId) { const g = active(projectId); return g ? { on: true, until: new Date(g.until).toISOString(), by: g.by } : { on: false }; },
    // Does a grant let this run_command through without a card? classified: the gateway's own classification ({ tier, segs }).
    // -> { ok: true, project } or { ok: false, why } (why is for the log only; the card is the normal path).
    covers(caller, device, command, cwd, classified) {
      const pid = projectOfSession(caller?.projectSession);
      if (!pid || caller?.pipeline || caller?.docSession || caller?.forceAsk) return { ok: false, why: 'not a project conversation' };
      const g = active(pid); if (!g) return { ok: false, why: 'no grant' };
      const p = registry.get(pid); if (!p) return { ok: false, why: 'no such project' };
      if (p.home.device !== device) return { ok: false, why: `${device} is not ${p.name}'s device` };
      if (hardRule(String(command ?? ''))) return { ok: false, why: 'a hard rule always asks' };
      if (!classified?.segs) return { ok: false, why: 'the command could not be read safely (substitution, variable or redirect)' };
      const words = classified.segs.flat().filter((w) => typeof w === 'string');
      if (words.some((w) => /(^|[/=])\.\.(\/|$)/.test(w))) return { ok: false, why: 'a .. path could leave the repo' };
      const paths = [cwd, ...words].map((w) => norm(w, device)).filter(Boolean);
      if (!paths.length) return { ok: false, why: 'the command names no path' };
      const roots = rootsOf(p, device);
      const outside = paths.find((x) => !roots.some((r) => inside(x, r)) && x !== '/dev/null');
      if (outside) return { ok: false, why: `${outside} is outside ${p.name}` };
      return { ok: true, project: p };
    },
  };
}
