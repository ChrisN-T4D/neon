// Routes: elevation. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';

export async function elevationRoutes({ elevation, adminCode, json, body, grantFor }, { req, res, parts, who }) {
      if (parts[0] === 'elevation' && !parts[1]) { // Admin elevation (gateway/elevation.mjs): lifts some walls for a fixed time. The signed-in person only: an assistant may ASK (request_elevation puts a card in front of the user) but no token of its own reaches this.
        if (!elevation) return json(res, 404, { error: 'admin elevation is not configured' });
        if (who.kind !== 'ui') return json(res, 403, { error: 'admin elevation is for the signed-in user only' });
        try {
          if (req.method === 'GET') return json(res, 200, { ...elevation.status(), codeRequired: !!adminCode?.isSet(), ...(adminCode?.isSet() ? { code: adminCode.view() } : {}) });
          if (req.method === 'POST') { const b = await body(req, 5000); return json(res, 200, grantFor(b, b.code, who)); }
          if (req.method === 'DELETE') return json(res, 200, elevation.revoke({ actor: who.user, via: 'ui' }));
        } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 500) }); }
        return json(res, 405, { error: 'method not allowed' });
      }
  return NEXT;
}
