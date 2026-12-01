// Project conversations (docs/NEON-PROJECTS-PLAN.md, phase 1). Each project in the registry has its own chat session, `proj-<id>`, with its own
// event log, model threads, segment briefs, cards and Stop button, like a Writing document's session (chat/document-sessions.mjs). Nothing is
// copied between a project session and the main chat or another project. A session is made the first time it is used and let go after a long
// idle; it is rebuilt from its saved state (<dir>/project-chats/<id>/chat-state.json), so letting one go loses nothing.
import { join } from 'node:path';

export const PROJECT_SESSION = /^proj-[a-z0-9][a-z0-9-]{0,47}$/;
export const isProjectSession = (id) => typeof id === 'string' && PROJECT_SESSION.test(id);
export const projectSessionId = (projectId) => `proj-${projectId}`;
export const projectOfSession = (session) => (isProjectSession(session) ? session.slice(5) : null);

// make({ session, project, dir }) -> a ChatManager for that project (with `project` set). hasOpenCards(session) -> true while one of its cards waits
// (such a session stays in memory, because the answer must reach its manager). onRelease(session) is told when a manager is let go (to revoke
// its tool tokens).
export function createProjectSessions({ dir, registry, make, hasOpenCards = () => false, onRelease = () => {}, idleMs = 6 * 3600e3, now = Date.now }) {
  const live = new Map(); // session id -> { mgr, usedAt, sig }
  const release = (id, e) => { try { e.mgr.dispose(); } catch {} live.delete(id); try { onRelease(id); } catch {} };
  const get = (projectId) => {
    const p = registry.get(projectId);
    if (!p) throw Object.assign(new Error(`no project ${projectId}`), { status: 404 });
    if (p.status === 'archive') throw Object.assign(new Error(`${p.name} is archived; make it active or dormant to talk in it.`), { status: 409 });
    const id = projectSessionId(p.id), sig = JSON.stringify([p.name, p.home, p.local]);
    let e = live.get(id);
    // A project whose name, home or local flag changed gets a fresh manager on its next use (same saved state), unless a turn is running.
    if (e && e.sig !== sig && !e.mgr.status.running) { release(id, e); e = null; }
    if (!e) { e = { mgr: make({ session: id, project: p, dir: join(dir, 'project-chats', p.id) }), usedAt: now(), sig }; live.set(id, e); }
    e.usedAt = now();
    return e.mgr;
  };
  return {
    get,
    byId: (id) => live.get(id)?.mgr ?? null,
    sessions: () => [...live.keys()],
    // Called every minute: each live session closes its own idle segment; sessions idle for a long time (and with no waiting card) are let go.
    async tick() {
      for (const [id, e] of [...live]) {
        try { await e.mgr.tick(); } catch { /* one session failing must not stop the others */ }
        if (e.mgr.idle && now() - e.usedAt > idleMs && !hasOpenCards(id)) release(id, e);
      }
    },
    closeAll() { for (const [id, e] of [...live]) release(id, e); },
  };
}
