// Routes: home. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';
import { SAFE_DEVICE } from '../../home/layout-store.mjs';

// Home answers from its last build at once and rebuilds behind that answer when the build is older than homeTtlMs. Only the very first build, a build older than
// HOME_MAX_STALE_MS, or ?fresh=1 makes the person wait, so opening Home is instant; an answer from an older build says `refreshing`, and the page asks again a moment later.
export const HOME_MAX_STALE_MS = 30 * 60_000;
// One build at a time. A build that finishes after the cache was dropped on purpose (a card was answered while it ran) is handed to whoever asked, but not kept.
export function refreshHome({ cache, home }) {
  cache.building ??= (async () => {
    const before = cache.home, value = await home();
    if (cache.home === before) cache.home = { at: Date.now(), value };
    return value;
  })().finally(() => { cache.building = null; });
  return cache.building;
}

function resolveDevice(req, who) {
  // Prefer the client-supplied stable device id, fall back to UA hash
  const clientDevice = req.headers['x-neon-device'];
  if (clientDevice != null) {
    if (typeof clientDevice !== 'string' || !SAFE_DEVICE.test(clientDevice)) throw Object.assign(new Error('invalid device id'), { status: 400 });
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
        const age = cache.home ? Date.now() - cache.home.at : Infinity, forced = !!url.searchParams.get('fresh');
        if (forced && cache.building) await cache.building.catch(() => {}); // a build already running may predate what the person just did
        if (forced || age > HOME_MAX_STALE_MS) return json(res, 200, await refreshHome({ cache, home }));
        if (age > homeTtlMs) { refreshHome({ cache, home }).catch(() => {}); return json(res, 200, { ...cache.home.value, refreshing: true }); }
        return json(res, 200, cache.home.value);
      }
      if (parts[0] === 'home' && parts[1] === 'layout') { // per-device card layout: GET the current, PUT to save, POST /reset to clear
        if (!layoutStore) return json(res, 404, { error: 'layout store not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'layout is for the signed-in user only' });
        try {
          const currentDevice = resolveDevice(req, who);
          const requestedDevice = url.searchParams.get('device');
          if (requestedDevice !== null && !SAFE_DEVICE.test(requestedDevice)) return json(res, 400, { error: 'invalid device id' });
          const device = requestedDevice ?? currentDevice;
          const rawLabel = req.headers['x-neon-device-label'];
          const label = typeof rawLabel === 'string' ? rawLabel.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) : '';
          if (parts.length === 2 && req.method === 'GET') {
            return json(res, 200, layoutStore.get(who.user, device));
          }
          if (parts.length === 2 && req.method === 'PUT') {
            return json(res, 200, layoutStore.set(who.user, device, await body(req), device === currentDevice ? label : null));
          }
          if (parts[2] === 'devices' && parts.length === 3 && req.method === 'GET') {
            return json(res, 200, layoutStore.list(who.user));
          }
          if (parts[2] === 'apply-all' && parts.length === 3 && req.method === 'POST') {
            return json(res, 200, layoutStore.applyAll(who.user, currentDevice, await body(req), label));
          }
          if (parts[2] === 'reset' && parts.length === 3 && req.method === 'POST') {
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
