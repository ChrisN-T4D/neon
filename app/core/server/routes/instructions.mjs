// Routes: Settings > Instructions. The one set of instructions every CLI reads (app/memory/instructions.mjs). Signed-in owner only.
import { NEXT } from './next.mjs';

export async function instructionsRoutes({ instructions, json, body }, { req, res, parts, who }) {
  if (!(parts[0] === 'settings' && parts[1] === 'instructions')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
  if (!instructions) return json(res, 404, { error: 'instructions are not set up' });
  try {
    if (!parts[2] && req.method === 'GET') return json(res, 200, await instructions.view());
    if (!parts[2] && req.method === 'PUT') { await instructions.save(await body(req, 200000), who.user); return json(res, 200, await instructions.view()); }
    if (parts[2] === 'reset' && req.method === 'POST') { await instructions.reset(who.user); return json(res, 200, await instructions.view()); }
  } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 500) }); }
  return json(res, 404, { error: 'not found' });
}
