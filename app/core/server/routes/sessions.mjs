// Routes: sessions. Returns NEXT when the request is not one of these, so the next group is tried.
import { isDocumentSession } from '../../chat/document-sessions.mjs';
import { isProjectSession } from '../../projects/sessions.mjs';
import { NEXT } from './next.mjs';

export async function sessionsRoutes({ tokens, ajv, validate, cache, store, subs, canSee, send, fan, json, body }, { req, res, url, parts, who }) {
      if (parts[0] !== 'sessions') return json(res, 404, { error: 'not found' });
      if (parts.length === 1 && req.method === 'GET') {
        return json(res, 200, store.sessions().filter((s) => who.kind === 'ui' || (!isDocumentSession(s) && !isProjectSession(s))).map((s) => ({ session: s, unread: store.unread(who.user, s, canSee(who)), cursor: store.cursor(who.user, s) })));
      }
      const session = decodeURIComponent(parts[1] ?? '');
      if (!session) return json(res, 404, { error: 'not found' });
      // A document session is the signed-in person's own: no agent token reads it, and nothing outside the shell appends to it (only its manager writes it).
      if (isDocumentSession(session) && (who.kind !== 'ui' || (parts[2] === 'events' && req.method === 'POST'))) return json(res, 403, { error: 'document chats are for the signed-in user only' });
      // A project's conversation is the same: read by the signed-in person, written only by its own manager (core/projects/sessions.mjs).
      if (isProjectSession(session) && (who.kind !== 'ui' || (parts[2] === 'events' && req.method === 'POST'))) return json(res, 403, { error: 'project conversations are for the signed-in user only' });
      if (parts[2] === 'tail' && req.method === 'GET') {
        const n = Math.min(500, Math.max(1, Number(url.searchParams.get('n')) || 200)), all = store.since(session, 0);
        return json(res, 200, { events: all.filter(canSee(who)).filter((e) => e.type !== 'message.delta' && e.type !== 'thought.delta' && e.type !== 'read.cursor').slice(-n), lastSeq: all.length }); // the screen draws nothing from streaming fragments or read cursors, and they were ~80% of the window, so the last 200 events reached back only about one reply
      }
      if (parts[2] === 'stream' && req.method === 'GET') {
        const last = Number(req.headers['last-event-id'] ?? url.searchParams.get('since') ?? 0) || 0;
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': open\n\n');
        for (const ev of store.since(session, last)) if (canSee(who)(ev)) send(res, ev); // replay what this client missed
        const sub = { res, who }; (subs.get(session) ?? subs.set(session, new Set()).get(session)).add(sub);
        req.on('close', () => subs.get(session)?.delete(sub));
        return;
      }
      if (parts[2] === 'events' && req.method === 'POST') {
        const ev = await body(req);
        if (!validate(ev)) return json(res, 400, { error: 'invalid event', detail: ajv.errorsText(validate.errors) });
        if (who.kind === 'agent' && (ev.actor.kind !== 'agent' || ev.actor.class !== who.class)) return json(res, 403, { error: 'actor does not match token' });
        if (who.kind === 'ui' && ev.actor.kind !== 'user') return json(res, 403, { error: 'ui tokens post user events only' });
        if (!canSee(who)(ev)) return json(res, 403, { error: 'cloud agents may not handle private data' });
        const stored = store.append(session, ev); fan(session, stored);
        return json(res, 201, { seq: stored.seq });
      }
      if (parts[2] === 'read' && req.method === 'POST') {
        const { upTo } = await body(req);
        const seq = store.markRead(who.user, session, Number(upTo));
        const ev = store.append(session, { v: 1, id: `read-${Date.now().toString(36)}`, at: new Date().toISOString(), type: 'read.cursor', actor: { kind: 'user', id: who.user }, dataClass: 'normal', data: { upTo: String(seq) } });
        fan(session, ev);
        return json(res, 200, { cursor: seq, unread: store.unread(who.user, session, canSee(who)) });
      }
      return json(res, 404, { error: 'not found' });
  return NEXT;
}
