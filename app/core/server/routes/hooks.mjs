// Routes: hooks. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';

import { cardIdFrom } from '../../chat/board-notices.mjs';

export async function hooksRoutes({ chat, chatMgr, boardNotices, projectRouting, json, body }, { req, res, parts, who }) {
      if (parts[0] === 'hooks' && parts[1] === 'board' && req.method === 'POST') { // the Board tells Neon a card reached Review or failed; it becomes a turn in the chat
        if (who.scope !== 'board-hook') return json(res, 403, { error: 'Board notifications need the board-hook token' });
        if (!chatMgr) return json(res, 404, { error: 'chat not configured' });
        const b = await body(req, 20000);
        if (!['review', 'failed'].includes(String(b.event ?? ''))) return json(res, 400, { error: 'event must be review or failed' });
        // Projects routing (core/projects/routing.mjs): in shadow this only logs which project's conversation the notice belongs to; it still goes to the main chat.
        try { projectRouting?.sessionForBoardProject(typeof b.project === 'string' ? b.project : b.project?.id, cardIdFrom(b)); } catch {}
        try { return json(res, 202, { ok: true, ...boardNotices.push(b) }); } catch (e) { return json(res, e.status ?? 500, { error: e.message }); } // queued: delivered when Neon is idle, and kept across a restart (chat/board-notices.mjs)
      }
  return NEXT;
}
