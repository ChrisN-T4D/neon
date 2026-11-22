// Routes: actions. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';

export async function actionsRoutes({ home, actions, cache, json, body }, { req, res, parts, who }) {
      if (parts[0] === 'actions') { // what the Home cards can do: signed-in person only; changes cache.home is dropped
        if (!actions) return json(res, 404, { error: 'actions not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'actions are for the signed-in user only' });
        const done = (v) => { cache.home = null; return json(res, 200, v); };
        try {
          if (parts[0] === 'actions' && parts[1] === 'note' && req.method === 'POST') return done(await actions.note((await body(req)).text, who.user));
          if (parts[0] === 'actions' && parts[1] === 'todo' && parts[2] === 'complete' && req.method === 'POST') return done(await actions.todoComplete(await body(req), who.user));
          if (parts[0] === 'actions' && parts[1] === 'todo' && parts[2] === 'park' && req.method === 'POST') return done(await actions.todoPark(await body(req), who.user));
          if (parts[0] === 'actions' && parts[1] === 'goals' && parts[2] === 'send' && req.method === 'POST') return done(await actions.goalSend(await body(req), who.user));
        } catch (e) { return json(res, e.status ?? 502, { error: String(e.message || e).slice(0, 200) }); }
        return json(res, 404, { error: 'not found' });
      }
  return NEXT;
}
