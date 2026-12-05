// The project registry (Projects workbench, docs/NEON-PROJECTS-PLAN.md, phase 1).
//
// A project is one repo, its home, on a device (the host for now). Attached to it: the home's worktrees, extra folders, other
// repos (upstream checkouts, clones whose original runs elsewhere), Board projects (the owner's sticky notes for it), plans in
// Plans & objectives, and mockups. Everything that belongs to a project is found through here: a pipeline job by its repo
// (a job's own worktree under ~/neon-jobs resolves to the repo it was made from), a Board notice by its Board project, and
// "open the rental project" by its name or aliases.
//
// Records live in one small file (DATA/projects.json). A seed (side-config/projects-seed.json, the owner's own layout) is
// imported once per seed version; after that the projects are edited in Neon, and a seed never overwrites them.
import { HOST_DEVICE, HOST_HOME } from '../config/host.mjs';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const STATUSES = ['active', 'dormant', 'archive'];
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const clean = (p) => String(p ?? '').trim().replace(/\/+$/, '') || '/';
const words = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const uniq = (xs) => [...new Set(xs.filter(Boolean))];
const place = (x, device) => (typeof x === 'string' ? { device, path: clean(x) } : { device: x?.device ?? device, path: clean(x?.path), ...(x?.note ? { note: String(x.note) } : {}) });

export function normalizeProject(raw, { device = HOST_DEVICE, now = Date.now } = {}) {
  const id = String(raw?.id ?? '').trim().toLowerCase();
  if (!ID.test(id)) throw new Error(`project id "${raw?.id}" must be lower-case letters, digits and dashes`);
  const name = String(raw.name ?? '').trim() || id;
  const status = raw.status ?? 'active';
  if (!STATUSES.includes(status)) throw new Error(`project ${id}: status must be one of ${STATUSES.join(', ')}`);
  const home = place(raw.home, device);
  if (!home.path.startsWith('/') || home.path.split('/').includes('..')) throw new Error(`project ${id}: home must be an absolute path (got "${raw.home?.path ?? raw.home}")`);
  const at = new Date(now()).toISOString();
  return {
    id, name, status, local: raw.local === true,
    aliases: uniq([id, words(name), ...(raw.aliases ?? []).map(words)]),
    home,
    worktrees: uniq((raw.worktrees ?? []).map(clean)),
    folders: uniq((raw.folders ?? []).map(clean)),
    otherRepos: (raw.otherRepos ?? []).map((r) => place(r, device)).filter((r) => r.path.startsWith('/')),
    board: uniq((raw.board ?? []).map(String)),
    goals: uniq((raw.goals ?? []).map(String)),
    mockups: uniq((raw.mockups ?? []).map(String)),
    ...(raw.note ? { note: String(raw.note) } : {}),
    createdAt: raw.createdAt ?? at, updatedAt: raw.updatedAt ?? at,
  };
}

// devices: the gateway's devices port (runCommand(device, cmd, { approved, timeout }) -> { ok, code, output }); only needed
// for the git lookups (resolveRepo, refreshWorktrees). jobsDir: where pipeline job worktrees live (never a project's own).
export function createRegistry({ file, devices = null, device = HOST_DEVICE, jobsDir = `${HOST_HOME}/neon-jobs`, now = Date.now, log = () => {} }) {
  const load = () => {
    try { if (existsSync(file)) { const d = JSON.parse(readFileSync(file, 'utf8')); if (d && typeof d.projects === 'object') return d; } } catch (e) { log(`projects: ${file} unreadable (${e.message}); starting empty`); }
    return { v: 1, projects: {}, seeds: [] };
  };
  const state = load();
  let refreshed = false; // a worktree read from git has finished since start
  const persist =() => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  const all = () => Object.values(state.projects);
  const order = { active: 0, dormant: 1, archive: 2 };

  // Every place a project owns on a device, longest first, so the most specific one wins (~/lab-build/src/x before ~/lab-build).
  const places = (dev) => all().flatMap((p) => [
    ...(p.home.device === dev ? [{ path: p.home.path, p, kind: 'home' }] : []),
    ...(p.home.device === dev ? p.worktrees.map((w) => ({ path: w, p, kind: 'worktree' })) : []),
    ...p.otherRepos.filter((r) => r.device === dev).map((r) => ({ path: r.path, p, kind: 'repo' })),
    ...(p.home.device === dev ? p.folders.map((f) => ({ path: f, p, kind: 'folder' })) : []),
  ]).sort((a, b) => b.path.length - a.path.length);
  const inside = (path, root) => path === root || path.startsWith(`${root}/`);
  const sh = (cmd) => devices.runCommand(device, cmd, { approved: true, timeout: 20000 });
  const out = (r) => String(r.output ?? '').split('\n[stderr]\n')[0].trim();

  const api = {
    list({ includeArchived = false } = {}) {
      return all().filter((p) => includeArchived || p.status !== 'archive').sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
    },
    get: (id) => state.projects[String(id ?? '').toLowerCase()] ?? null,

    add(raw) {
      const p = normalizeProject(raw, { device, now });
      if (state.projects[p.id]) throw new Error(`project ${p.id} already exists`);
      const clash = all().find((o) => o.home.device === p.home.device && o.home.path === p.home.path);
      if (clash) throw new Error(`${p.home.path} is already the home of project ${clash.id}`);
      state.projects[p.id] = p; persist(); return p;
    },
    update(id, patch) {
      const cur = api.get(id); if (!cur) throw new Error(`no project ${id}`);
      const next = normalizeProject({ ...cur, ...patch, id: cur.id, createdAt: cur.createdAt, updatedAt: new Date(now()).toISOString() }, { device, now });
      state.projects[cur.id] = next; persist(); return next;
    },

    // Takes a project off the list. Its folder, files and saved conversation are not touched.
    remove(id) {
      const cur = api.get(id); if (!cur) throw new Error(`no project ${id}`);
      delete state.projects[cur.id]; persist(); return cur;
    },

    // A seed adds the projects it has that the registry doesn't (by id); it never changes or removes one. Each seed version
    // is imported once, so deleting a project in Neon doesn't bring it back on the next start.
    importSeed(seed) {
      const v = `${seed?.v ?? 1}`;
      if ((state.seeds ?? []).includes(v)) return { added: [], skipped: [], already: true };
      const added = [], skipped = [];
      for (const raw of seed?.projects ?? []) {
        try {
          const p = normalizeProject(raw, { device, now });
          if (state.projects[p.id]) { skipped.push({ id: p.id, why: 'exists' }); continue; }
          state.projects[p.id] = p; added.push(p.id);
        } catch (e) { skipped.push({ id: raw?.id ?? '?', why: e.message }); }
      }
      (state.seeds ??= []).push(v); persist();
      return { added, skipped, already: false };
    },

    // The project a path belongs to (its home, a known worktree, another repo of it, or an attached folder), on a device.
    byPath(path, dev = device) {
      const p = clean(path);
      return places(dev).find((x) => inside(p, x.path))?.p ?? null;
    },
    // Like byPath, but also finds a worktree the registry doesn't know yet (a pipeline job's copy under ~/neon-jobs, a fresh
    // `git worktree add`): git says which repo it belongs to.
    // A project whose home is itself a linked worktree (~/mre-custom of ~/microrealestate-src) is found through its main
    // checkout, which the registry learns from git; until the first worktree read has finished, a miss triggers one.
    async resolveRepo(path, dev = device) {
      const known = clean(path);
      const direct = inside(known, clean(jobsDir)) ? null : api.byPath(known, dev);
      if (direct || !devices || dev !== device) return direct;
      const r = await sh(`git -C ${q(known)} rev-parse --path-format=absolute --git-common-dir`);
      if (!r.ok) return null;
      const common = clean(out(r)), main = common.endsWith('/.git') ? common.slice(0, -5) : dirname(common);
      const hit = api.byPath(main, dev);
      if (hit || refreshed) return hit;
      await api.refreshAllWorktrees();
      return api.byPath(main, dev);
    },
    // Re-read a project's worktrees from git (pipeline job copies are left out: they belong to their job, not the project).
    async refreshWorktrees(id) {
      const p = api.get(id); if (!p || !devices || p.home.device !== device) return p;
      const r = await sh(`git -C ${q(p.home.path)} worktree list --porcelain`);
      if (!r.ok) { log(`projects: worktrees of ${p.id} unreadable (exit ${r.code})`); return p; }
      const wts = out(r).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => clean(l.slice(9)))
        .filter((w) => w !== p.home.path && !inside(w, clean(jobsDir)));
      if (JSON.stringify(wts) === JSON.stringify(p.worktrees)) return p;
      return api.update(p.id, { worktrees: wts });
    },
    async refreshAllWorktrees() {
      let ok = 0;
      for (const p of api.list()) { try { await api.refreshWorktrees(p.id); ok += 1; } catch (e) { log(`projects: ${p.id}: ${e.message}`); } }
      if (ok) refreshed = true;
    },

    byBoardProject: (boardId) => all().find((p) => p.board.includes(String(boardId))) ?? null,
    byGoal: (goalId) => all().find((p) => p.goals.includes(String(goalId))) ?? null,

    // Projects named in free text ("open the rental project", "add this to class tools"): an id, name or alias that appears
    // as whole words. Longer matches rank first; archived projects only when nothing else matches.
    find(text) {
      const t = ` ${words(text)} `;
      const hits = [];
      for (const p of all()) {
        const best = p.aliases.filter((a) => a && t.includes(` ${a} `)).sort((a, b) => b.length - a.length)[0];
        if (best) hits.push({ p, score: best.length - (p.status === 'archive' ? 1000 : 0) });
      }
      return hits.sort((a, b) => b.score - a.score).map((h) => h.p);
    },
    // One project for this text, or null when none or more than one fit equally well (the caller asks which).
    byName(text) {
      const exact = all().filter((p) => p.aliases.includes(words(text)));
      if (exact.length) return exact.length === 1 ? exact[0] : null;
      const hits = api.find(text);
      if (hits.length > 1 && rank(hits[0], text) === rank(hits[1], text)) return null;
      return hits[0] ?? null;
    },
  };
  const rank = (p, text) => { const t = ` ${words(text)} `; return Math.max(...p.aliases.filter((a) => t.includes(` ${a} `)).map((a) => a.length)) - (p.status === 'archive' ? 1000 : 0); };
  return api;
}
