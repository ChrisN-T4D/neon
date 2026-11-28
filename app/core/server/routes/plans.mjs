import { NEXT } from './next.mjs';

// A read-only joined view of goals and Board status, plus explicit link edits. UI only.
export async function plansRoutes({ plans, json, body, cache }, { req, res, parts, who }) {
  if (parts[0] !== 'plans') return NEXT;
  if (!plans) return json(res, 404, { error: 'plans are not configured' });
  if (who.kind !== 'ui') return json(res, 403, { error: 'plans are for the signed-in user only' });
  try {
    if (parts.length === 1 && req.method === 'GET') return json(res, 200, await plans.snapshot());
    if (parts.length === 2 && req.method === 'POST' && parts[1] === 'link') {
      const result = await plans.link(await body(req), who.user); cache.home = null; return json(res, 200, result);
    }
    if (parts.length === 2 && req.method === 'POST' && parts[1] === 'unlink') {
      const result = plans.unlink(await body(req), who.user); cache.home = null; return json(res, 200, result);
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) { return json(res, e.status ?? 502, { error: String(e.message || e).slice(0, 200) }); }
}
