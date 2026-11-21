import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { documentPath } from './document-bridge.mjs';

// Writing document chats are NOT the main Neon chat. Each (user, exact document path) pair has its own session: its own event log, model threads,
// segment briefs, saved state, running turn, Stop button and approval cards. This file only decides which session a request belongs to and keeps
// the live ChatManager of each (chat/manager.mjs, constructed with a `binding`). Nothing is copied between a document session and the main chat,
// and old main-chat history stays where it is (it is never imported into a document thread).
//
// The session id is a hash, so the document name is never written into a file name, an event-log name or an upload folder.
export const DOC_SESSION = /^doc-[0-9a-f]{24}$/;
export const isDocumentSession = (id) => typeof id === 'string' && DOC_SESSION.test(id);
export const documentSessionId = (user, path) => `doc-${createHash('sha256').update(`writing-document-session\0${String(user)}\0${documentPath(path)}`).digest('hex').slice(0, 24)}`;

// make({ session, user, path, dir }) -> a ChatManager bound to that document. hasOpenCards(session) -> true while a card of that session still waits for
// an answer (such a session is kept in memory, because the answer must reach its manager). Idle sessions are let go after idleMs; they are rebuilt from
// their saved state (<dir>/document-chats/<id>/chat-state.json) the next time the document is used, so letting one go loses nothing.
export function createDocumentSessions({ dir, make, hasOpenCards = () => false, onRelease = () => {}, idleMs = 6 * 3600e3, now = Date.now }) {
  const live = new Map(); // session id -> { mgr, user, usedAt }
  const get = (user, path) => {
    const id = documentSessionId(user, path);
    let e = live.get(id);
    if (!e) { e = { mgr: make({ session: id, user, path, dir: join(dir, 'document-chats', id) }), user, usedAt: now() }; live.set(id, e); }
    e.usedAt = now();
    return e.mgr;
  };
  return {
    get,
    // The manager of a session that is in memory (a session only gets tool calls and card answers while it is live).
    byId: (id) => live.get(id)?.mgr ?? null,
    // The one document a tool call from this caller may touch: set only while that session has a turn running; null for the main chat and anything else.
    scopeOf: (caller) => (isDocumentSession(caller?.docSession) ? live.get(caller.docSession)?.mgr.documentScope ?? null : null),
    sessions: () => [...live.keys()],
    // Called every minute: each live session closes its own idle segment; sessions idle for a long time are let go.
    async tick() {
      for (const [id, e] of [...live]) {
        try { await e.mgr.tick(); } catch { /* one session failing must not stop the others */ }
        if (e.mgr.idle && now() - e.usedAt > idleMs && !hasOpenCards(id)) { e.mgr.dispose(); live.delete(id); try { onRelease(id); } catch {} }
      }
    },
    closeAll() { for (const [id, e] of live) { e.mgr.dispose(); live.delete(id); try { onRelease(id); } catch {} } },
  };
}
