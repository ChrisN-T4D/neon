// Routes: the project registry (core/projects/registry.mjs; docs/NEON-PROJECTS-PLAN.md). The signed-in owner can list, read,
// add and edit projects; the pipeline operator key (a script inside the container) may only read them. Returns NEXT when the
// request is not one of these.
//   GET   /projects[?all=1]             the projects (archived ones too with all=1)
//   GET   /projects/find?q=TEXT         the projects TEXT names, best first, and the one it names for sure (or null)
//   GET   /projects/resolve?path=P      the project a path on the host belongs to (asks git for worktrees it doesn't know)
//   GET   /projects/_mode               projects routing: off | shadow | on (core/projects/routing.mjs)
//   PUT   /projects/_mode               set it: { mode } (owner only)
//   GET   /projects/ID                  one project
//   POST  /projects                     add one
//   PATCH /projects/ID                  edit one (only the fields below). local: false is the owner's "not private" switch: refused for
//                                       grading records; a home the private-data rules match is remembered as an exception
//   POST  /projects/ID/worktrees        re-read its worktrees from git
//   GET   /projects/ID/state            the project-state text a model gets each turn (git, jobs, plans), for the Projects tab
//   GET   /projects/ID/grant            its repo grant (core/projects/grants.mjs): { on, until }
//   POST  /projects/ID/grant            switch it on: { hours } (1-8; owner only)
//   DELETE /projects/ID/grant           switch it off (owner only)
//   GET   /projects/ID/preview          its Preview pane (owner only): the outline its conversation drew last, what to show first, and its mockups
//   GET   /projects/ID/chat             its own conversation: the session id (stream it at /sessions/<id>/stream) and status
//   POST  /projects/ID/chat             send a message to it: { text, runner? } (owner only)
//   POST  /projects/ID/chat/cancel      stop its running turn (owner only)
//   GET   /projects/ID/next             its checklist, the Next pane (core/projects/checklist.mjs; owner only): Now, tasks, Later, Done,
//                                       the plan and log, and the builds under way
//   POST  /projects/ID/next             change it (owner only): { action: add|tick|edit|move|remove|now|build, ref, text, list, to, done }
import { NEXT } from './next.mjs';
import { findMockup, reviewMockup } from '../mockups.mjs';
import { isStudentPath } from '../../policy/policy.mjs';
import { exceptionLine, mayRemember } from '../../policy/overrides.mjs';
import { addItem, editItem, moveItem, removeItem, sameText, setDone, setNow, cleanText } from '../../projects/checklist.mjs';

const EDITABLE = ['name', 'aliases', 'status', 'local', 'home', 'folders', 'otherRepos', 'board', 'goals', 'mockups', 'note'];
const pick = (b) => Object.fromEntries(EDITABLE.filter((k) => b && Object.hasOwn(b, k)).map((k) => [k, b[k]]));
const brief = (p) => ({ id: p.id, name: p.name, status: p.status, local: p.local, home: p.home, aliases: p.aliases });

const OVER = new Set(['done', 'failed', 'cancelled', 'stopped']);
const LIST_NAMES = { tasks: 'Tasks', later: 'Later' };

// The Next pane: the checklist, plus which of its lines have a build under way and whether a build can be started from here.
function nextPane({ checklists, checklistKeeper, pipeline, pipelineChat, projectSessions, buildDevice }) {
  const jobs = () => pipeline?.control?.list?.() ?? [];
  const whyNotBuild = (p) => (!pipelineChat ? 'The build pipeline is not running on this Neon.' : p.status === 'archived' ? 'This project is archived.' : p.home.device !== buildDevice ? `Builds run on ${buildDevice}; this project lives on ${p.home.device}.` : null);
  const builds = (p) => {
    const byId = new Map(jobs().map((j) => [j.id, j]));
    const out = (checklistKeeper?.running(p.id) ?? []).map((b) => ({ ...b, state: byId.get(b.jobId)?.state ?? null })).filter((b) => !OVER.has(b.state));
    for (const j of byId.values()) if (!OVER.has(j.state) && j.projectId === p.id && j.request?.task && !out.some((b) => b.jobId === j.id)) out.push({ jobId: j.id, task: j.request.task, label: j.request.task, state: j.state });
    return out;
  };
  const view = async (p, v = null) => {
    let list = v;
    if (!list) { try { list = await checklists.view(p.id, { maxAgeMs: 4000 }); } catch (e) { list = { id: p.id, name: p.name, error: String(e.message).slice(0, 300), exists: false, now: '', goal: '', tasks: [], later: [], done: [], plan: [], recent: [] }; } }
    const why = whyNotBuild(p);
    return { ...list, builds: builds(p), canBuild: !why, ...(why ? { buildNote: why } : {}) };
  };
  async function build(p, ref, who) {
    const why = whyNotBuild(p); if (why) throw Object.assign(new Error(why), { status: 409 });
    const v = await checklists.view(p.id);
    const item = v.tasks.find((t) => t.section === ref?.section && t.text === ref?.text && t.n === (Number(ref?.n) || 0));
    if (!item) throw Object.assign(new Error('that task is no longer open: it was changed somewhere else'), { status: 409 });
    if (builds(p).some((b) => b.task && sameText(b.task, item.text))) throw Object.assign(new Error('That task already has a build under way.'), { status: 409 });
    const mgr = projectSessions?.get(p.id) ?? null;
    const what = `${item.text}${item.note ? `\n\n${item.note}` : ''}\n\n(Project ${p.name}: work in the repo ${p.home.path} on ${p.home.device}.)`;
    return pipelineChat.command('job', what, who.user, { session: mgr?.session ?? 'main', repo: p.home.path, projectId: p.id, local: !!p.local || !!mgr?.isStudent, task: item.text });
  }
  const starting = new Set(); // one start per line at a time: a second tap while Herdr is still opening is refused
  async function act(p, b, who) {
    const by = who.user, ref = b?.ref;
    const change = (fn) => checklists.change(p.id, fn, { by });
    const list = (v, fallback) => { if (v == null || v === '') return fallback; const n = LIST_NAMES[String(v).toLowerCase()]; if (!n) throw new Error('list is tasks or later'); return n; };
    if (b?.action === 'add') { const text = cleanText(b.text), to = list(b.list, 'Tasks'); if (!text) throw new Error('Say what the task is.'); return view(p, await change((t) => addItem(t, to, text))); }
    if (b?.action === 'tick') return view(p, await change((t) => setDone(t, ref, b.done !== false)));
    if (b?.action === 'edit') { const v = await change((t) => editItem(t, ref, b.text)); checklistKeeper?.renamed(p.id, ref.text, cleanText(b.text)); return view(p, v); }
    if (b?.action === 'move') { const to = list(b.to, null); if (!to) throw new Error('say where to move it: tasks or later'); return view(p, await change((t) => moveItem(t, ref, to))); }
    if (b?.action === 'remove') return view(p, await change((t) => removeItem(t, ref)));
    if (b?.action === 'now') return view(p, await change((t) => setNow(t, b.text)));
    if (b?.action === 'build') {
      const key = `${p.id}\n${ref?.text}`;
      if (starting.has(key)) throw Object.assign(new Error('That build is already starting.'), { status: 409 });
      starting.add(key);
      try { const job = await build(p, ref, who); await checklistKeeper?.settled(job); return { ...(await view(p)), job }; } finally { starting.delete(key); }
    }
    throw new Error('action is add, tick, edit, move, remove, now or build');
  }
  return { view, act };
}

export async function projectsRoutes(ctx, { req, res, parts, who }) {
  const { projects, projectSessions, projectRouting, projectState, projectGrants, projectPreviews, checklists, webDir, mockupsDir, mediaDir, json, body } = ctx;
  if (parts[0] !== 'projects') return NEXT;
  if (!projects) return json(res, 404, { error: 'the project registry is not running' });
  const read = req.method === 'GET', owner = who.kind === 'ui';
  if (!owner && !(read && who.scope === 'pipeline')) return json(res, 403, { error: 'projects are for the signed-in user (the operator key may only read them)' });
  const qs = new URL(req.url, 'http://neon').searchParams;
  try {
    if (!parts[1]) {
      if (read) return json(res, 200, { projects: projects.list({ includeArchived: qs.get('all') === '1' }) });
      if (req.method === 'POST') return json(res, 201, projects.add(await body(req, 50000)));
      return json(res, 405, { error: 'method not allowed' });
    }
    if (parts[1] === '_mode') {
      if (!projectRouting) return json(res, 404, { error: 'projects routing is not running' });
      if (read) return json(res, 200, { mode: projectRouting.mode() });
      if (req.method === 'PUT') return json(res, 200, { mode: projectRouting.setMode(String((await body(req, 2000))?.mode ?? '')) });
      return json(res, 405, { error: 'method not allowed' });
    }
    if (parts[1] === 'find' && read) { const q = String(qs.get('q') ?? '').slice(0, 500); return json(res, 200, { projects: projects.find(q).map(brief), best: projects.byName(q)?.id ?? null }); }
    if (parts[1] === 'resolve' && read) { const p = await projects.resolveRepo(String(qs.get('path') ?? '').slice(0, 1000)); return json(res, 200, { project: p ? brief(p) : null }); }
    const p = projects.get(parts[1]);
    if (!p) return json(res, 404, { error: `no project ${parts[1]}` });
    if (!parts[2]) {
      if (read) return json(res, 200, p);
      if (req.method === 'PATCH') {
        const patch = pick(await body(req, 50000));
        if (patch.local === false && p.local) {
          const home = String(patch.home?.path ?? patch.home ?? p.home.path);
          if (!mayRemember(home)) return json(res, 409, { error: `${home} holds grading records or Neon's own data, so this switch won't open it.` });
          if (isStudentPath(home)) {
            const line = exceptionLine(home), store = ctx.gatewayRules?.store;
            if (!line || !store?.addException) return json(res, 409, { error: `${home} matches your private-data rules. Change it in Settings > Gateway rules.` });
            store.addException(line, who.user);
          }
        }
        return json(res, 200, projects.update(p.id, patch));
      }
      return json(res, 405, { error: 'method not allowed' });
    }
    if (parts[2] === 'worktrees' && req.method === 'POST') return json(res, 200, await projects.refreshWorktrees(p.id));
    if (parts[2] === 'grant') {
      if (!projectGrants) return json(res, 404, { error: 'project grants are not running' });
      if (read) return json(res, 200, projectGrants.status(p.id));
      if (req.method === 'POST') { const b = await body(req, 2000); projectGrants.grant(p.id, { hours: b?.hours ?? 4, by: who.user }); return json(res, 200, projectGrants.status(p.id)); }
      if (req.method === 'DELETE') { projectGrants.revoke(p.id); return json(res, 200, projectGrants.status(p.id)); }
      return json(res, 405, { error: 'method not allowed' });
    }
    if (parts[2] === 'preview' && read) { // core/projects/previews.mjs; a mockup whose file is gone is left out (the list itself is the project's to edit)
      if (!owner) return json(res, 403, { error: 'a project\'s Preview is for the signed-in user only' });
      const pv = projectPreviews?.get(p.id) ?? { diagram: null, show: null }, dirs = { webDir, mockupsDir, mediaDir }, mockups = p.mockups.filter((m) => findMockup(dirs, m));
      const blocked = Object.fromEntries(mockups.map((m) => [m, reviewMockup(dirs, m).breaks]).filter(([, b]) => b)); // a page listed before it was changed, or before Neon checked: say why it is blank
      return json(res, 200, { id: p.id, diagram: pv.diagram, show: pv.show?.kind === 'mockup' && !mockups.includes(pv.show.name) ? null : pv.show, mockups, ...(Object.keys(blocked).length ? { blocked } : {}) });
    }
    if (parts[2] === 'next' && !parts[3]) {
      if (!owner) return json(res, 403, { error: 'a project\'s checklist is for the signed-in user only' });
      if (!checklists) return json(res, 404, { error: 'checklists are not running' });
      const pane = (ctx.nextPane ??= nextPane(ctx));
      if (read) return json(res, 200, await pane.view(p));
      if (req.method === 'POST') return json(res, 200, await pane.act(p, await body(req, 20000), who));
      return json(res, 405, { error: 'method not allowed' });
    }
    if (parts[2] === 'state' && read) { if (!projectState) return json(res, 404, { error: 'project state is not running' }); return json(res, 200, { id: p.id, text: await projectState(p.id) }); }
    if (parts[2] === 'chat') {
      if (!projectSessions) return json(res, 404, { error: 'project conversations are not running' });
      if (!owner) return json(res, 403, { error: 'a project conversation is for the signed-in user only' });
      const mgr = projectSessions.get(p.id); // throws 409 for an archived project
      if (!parts[3] && read) return json(res, 200, { session: mgr.session, status: mgr.status });
      if (!parts[3] && req.method === 'POST') {
        const b = await body(req, 200000), text = String(b?.text ?? '').trim();
        if (!text) return json(res, 400, { error: 'text is required' });
        return json(res, 200, { session: mgr.session, ...(await mgr.send(text, { user: who.user, ...(b.runner ? { runner: String(b.runner) } : {}) })) });
      }
      if (parts[3] === 'cancel' && req.method === 'POST') { mgr.cancel(); return json(res, 200, { session: mgr.session, cancelled: true }); }
      return json(res, 405, { error: 'method not allowed' });
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) { return json(res, e.status ?? 400, { error: String(e.message).slice(0, 500), ...(e.code ? { code: e.code } : {}) }); }
}
