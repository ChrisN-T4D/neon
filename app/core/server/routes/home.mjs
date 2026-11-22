// Routes: home. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';

function resolveDevice(req, who) {
  // Prefer the client-supplied stable device id, fall back to UA hash
  const clientDevice = req.headers['x-neon-device'];
  if (typeof clientDevice === 'string' && clientDevice.length > 0 && clientDevice.length <= 64) {
    return clientDevice;
  }
  const ua = req.headers['user-agent'] || 'unknown';
  const s = `${who.user}:${ua}`;
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; }
  return `ua-${Math.abs(h).toString(36)}`;
}

export async function homeRoutes({ home, dismissals, homeTtlMs, cache, json, body, layoutStore }, { req, res, url, parts, who }) {
      if (parts[0] === 'home' && parts.length === 1 && req.method === 'GET') {
        if (!home) return json(res, 404, { error: 'home not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'home is for the signed-in user only' }); // it names assignments and student-related work
        if (!cache.home || Date.now() - cache.home.at > homeTtlMs || url.searchParams.get('fresh')) cache.home = { at: Date.now(), value: await home() };
        return json(res, 200, cache.home.value);
      }
      if (parts[0] === 'home' && parts[1] === 'layout') { // per-device card layout: GET the current, PUT to save, POST /reset to clear
        if (!layoutStore) return json(res, 404, { error: 'layout store not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'layout is for the signed-in user only' });
        const device = resolveDevice(req, who);
        try {
          if (parts.length === 2 && req.method === 'GET') {
            return json(res, 200, layoutStore.get(who.user, device));
          }
          if (parts.length === 2 && req.method === 'PUT') {
            return json(res, 200, layoutStore.set(who.user, device, await body(req)));
          }
          if (parts[2] === 'reset' && req.method === 'POST') {
            return json(res, 200, layoutStore.reset(who.user, device));
          }
          return json(res, 404, { error: 'not found' });
        } catch (e) {
          return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 200) });
        }
      }
      if (parts[0] === 'home' && (parts[1] === 'dismiss' || parts[1] === 'undismiss')) { // hide (or bring back) one Home row for every device; the session, card or note behind it is untouched
        if (!dismissals) return json(res, 404, { error: 'dismissals not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'dismissing is for the signed-in user only' });
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        try { const r = parts[1] === 'dismiss' ? dismissals.add(await body(req)) : dismissals.remove(await body(req)); cache.home = null; return json(res, 200, r); } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 200) }); }
      }
  return NEXT;
}
