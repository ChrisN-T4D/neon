// Where a project's events go (docs/NEON-PROJECTS-PLAN.md, phase 1 step 5). Every pipeline job carries the project its repo belongs to
// (job.projectId, set by the runner from the registry); its cards, checklist and lines belong in that project's own conversation.
//
//   mode 'off'     everything stays in the main chat, nothing is logged.
//   mode 'shadow'  everything stays in the main chat; each move that `on` would make is written once to the shadow log (default).
//   mode 'on'      a job's events go to proj-<id>; a job with no project stays in main. Turned on with the Projects tab (phase 2).
//
// The mode lives in <config>/projects.json ({ "mode": ... }) so Settings can switch it; it is read again at most every few seconds.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { projectSessionId } from './sessions.mjs';

export const MODES = ['off', 'shadow', 'on'];

export function createProjectRouting({ registry, modeFile, shadowFile, now = Date.now, log = () => {}, cacheMs = 5000 }) {
  let cached = null, cachedAt = -Infinity;
  const seen = new Set(); // "<kind>:<key>-><session>" already written to the shadow log
  const mode = () => {
    if (now() - cachedAt < cacheMs && cached) return cached;
    let m = 'shadow';
    try { if (existsSync(modeFile)) { const d = JSON.parse(readFileSync(modeFile, 'utf8')); if (MODES.includes(d?.mode)) m = d.mode; } } catch (e) { log(`projects: ${modeFile} unreadable (${e.message}); using shadow`); }
    cached = m; cachedAt = now(); return m;
  };
  const setMode = (m) => {
    if (!MODES.includes(m)) throw Object.assign(new Error(`mode is one of ${MODES.join(', ')}`), { status: 400 });
    mkdirSync(dirname(modeFile), { recursive: true });
    writeFileSync(`${modeFile}.tmp`, JSON.stringify({ mode: m }, null, 1), { mode: 0o600 }); renameSync(`${modeFile}.tmp`, modeFile);
    cached = m; cachedAt = now(); return m;
  };
  const shadow = (kind, key, target, extra = {}) => {
    const k = `${kind}:${key}->${target}`; if (seen.has(k)) return; seen.add(k);
    try { mkdirSync(dirname(shadowFile), { recursive: true }); appendFileSync(shadowFile, `${JSON.stringify({ at: new Date(now()).toISOString(), kind, key, would: target, ...extra })}\n`, { mode: 0o600 }); } catch (e) { log(`projects: shadow log: ${e.message}`); }
  };
  const route = (kind, key, projectId, extra) => {
    const target = projectId && registry.get(projectId) ? projectSessionId(projectId) : 'main';
    const m = mode();
    if (m === 'on') return target;
    if (m === 'shadow' && target !== 'main') shadow(kind, key, target, extra);
    return 'main';
  };
  // The project a job belongs to: the one the runner stamped on it, else the one its repo is in (jobs made before projects existed).
  const projectOfJob = (job) => job?.projectId ?? (job?.repo ? registry.byPath(job.repo)?.id ?? null : null);
  return {
    mode, setMode, projectOfJob,
    // The session a job's card, checklist row or line goes to. (Plain functions: callers pass them around unbound.)
    sessionForJob: (job) => route('job', job?.id ?? '?', projectOfJob(job), { lane: job?.lane }),
    // The session a Board notice about a card in this Board project goes to (the notice itself still goes through the notice queue).
    sessionForBoardProject: (boardProjectId, cardId) => { const p = boardProjectId ? registry.byBoardProject(boardProjectId) : null; return route('board', cardId ?? boardProjectId ?? '?', p?.id ?? null, { board: boardProjectId }); },
  };
}
