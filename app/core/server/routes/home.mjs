// Routes: home. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';

export async function homeRoutes({ home, dismissals, homeTtlMs, cache, json, body }, { req, res, url, parts, who }) {
      if (parts[0] === 'home' && parts.length === 1 && req.method === 'GET') {
        if (!home) return json(res, 404, { error: 'home not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'home is for the signed-in user only' }); // it names assignments and student-related work
        if (!cache.home || Date.now() - cache.home.at > homeTtlMs || url.searchParams.get('fresh')) cache.home = { at: Date.now(), value: await home() };
        return json(res, 200, cache.home.value);
      }
      if (parts[0] === 'home' && (parts[1] === 'dismiss' || parts[1] === 'undismiss')) { // hide (or bring back) one Home row for every device; the session, card or note behind it is untouched
        if (!dismissals) return json(res, 404, { error: 'dismissals not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'dismissing is for the signed-in user only' });
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        try { const r = parts[1] === 'dismiss' ? dismissals.add(await body(req)) : dismissals.remove(await body(req)); cache.home = null; return json(res, 200, r); } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 200) }); }
      }
  return NEXT;
}
