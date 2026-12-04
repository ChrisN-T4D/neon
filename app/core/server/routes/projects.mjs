// Routes: the project registry (core/projects/registry.mjs; docs/NEON-PROJECTS-PLAN.md). The signed-in owner can list, read,
// add and edit projects; the pipeline operator key (a script inside the container) may only read them. Returns NEXT when the
// request is not one of these.
//   GET   /projects[?all=1]             the projects (archived ones too with all=1)
//   GET   /projects/find?q=TEXT         the projects TEXT names, best first, and the one it names for sure (or null)
//   GET   /projects/resolve?path=P      the project a path on mainhost belongs to (asks git for worktrees it doesn't know)
//   GET   /projects/_mode               projects routing: off | shadow | on (core/projects/routing.mjs)
//   PUT   /projects/_mode               set it: { mode } (owner only)
//   GET   /projects/ID                  one project
//   POST  /projects                     add one
//   PATCH /projects/ID                  edit one (only the fields below)
//   POST  /projects/ID/worktrees        re-read its worktrees from git
//   GET   /projects/ID/state            the project-state text a model gets each turn (git, jobs, plans), for the Projects tab
//   GET   /projects/ID/grant            its repo grant (core/projects/grants.mjs): { on, until }
//   POST  /projects/ID/grant            switch it on: { hours } (1-8; owner only)
//   DELETE /projects/ID/grant           switch it off (owner only)
//   GET   /projects/ID/preview          its Preview pane (owner only): the outline its conversation drew last, what to show first, and its mockups
//   GET   /projects/ID/chat             its own conversation: the session id (stream it at /sessions/<id>/stream) and status
//   POST  /projects/ID/chat             send a message to it: { text, runner? } (owner only)
//   POST  /projects/ID/chat/cancel      stop its running turn (owner only)
//   GET   /projects/ID/wherewasi        its "Where was I" notes and checklist, read from the repo or the notes folder (core/projects/wherewasi.mjs; owner only)
import { NEXT } from './next.mjs';
import { findMockup } from '../mockups.mjs';

const EDITABLE = ['name', 'aliases', 'status', 'local', 'home', 'folders', 'otherRepos', 'board', 'goals', 'mockups', 'note'];
const pick = (b) => Object.fromEntries(EDITABLE.filter((k) => b && Object.hasOwn(b, k)).map((k) => [k, b[k]]));
const brief = (p) => ({ id: p.id, name: p.name, status: p.status, local: p.local, home: p.home, aliases: p.aliases });

export async function projectsRoutes({ projects, projectSessions, projectRouting, projectState, projectGrants, projectPreviews, projectNotes, webDir, mockupsDir, json, body }, { req, res, parts, who }) {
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
      if (req.method === 'PATCH') return json(res, 200, projects.update(p.id, pick(await body(req, 50000))));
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
      const pv = projectPreviews?.get(p.id) ?? { diagram: null, show: null }, mockups = p.mockups.filter((m) => findMockup({ webDir, mockupsDir }, m));
      return json(res, 200, { id: p.id, diagram: pv.diagram, show: pv.show?.kind === 'mockup' && !mockups.includes(pv.show.name) ? null : pv.show, mockups });
    }
    if (parts[2] === 'wherewasi' && read) {
      if (!owner) return json(res, 403, { error: 'a project\'s notes are for the signed-in user only' });
      if (!projectNotes) return json(res, 404, { error: 'project notes are not running' });
      return json(res, 200, await projectNotes(p.id));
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
