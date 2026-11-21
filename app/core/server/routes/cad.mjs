// Routes: the Stage's CAD tab (the CAD module). The signed-in owner only.
import { NEXT } from './next.mjs';

export async function cadRoutes({ cadFiles, json, body }, { req, res, url, who }) {
  if (!url.pathname.startsWith('/cad/')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'CAD is for the signed-in user only' });
  if (!cadFiles) return json(res, 404, { error: 'the CAD module is off or not set up' });
  try {
    const pm = /^\/cad\/parts\/([A-Za-z0-9_-]{1,60})\/params$/.exec(url.pathname), bm = /^\/cad\/parts\/([A-Za-z0-9_-]{1,60})\/build$/.exec(url.pathname);
    const fm = /^\/cad\/parts\/([A-Za-z0-9_-]{1,60})\/file\/(stl|step|preview)$/.exec(url.pathname);
    if (url.pathname === '/cad/parts' && req.method === 'GET') return json(res, 200, await cadFiles.list());
    if (pm && req.method === 'GET') return json(res, 200, await cadFiles.params(pm[1]));
    if (bm && req.method === 'POST') { const b = (await body(req, 50000)) ?? {}; return json(res, 200, await cadFiles.build(bm[1], b.set ?? {})); }
    if (fm && req.method === 'GET') {
      const f = await cadFiles.file(fm[1], fm[2]);
      res.writeHead(200, { 'content-type': f.mime, 'content-length': f.data.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': `attachment; filename="${f.filename}"` });
      return res.end(f.data);
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) { return json(res, e.status ?? 502, { error: String(e.message || e).slice(0, 300), ...(e.detail ? { detail: e.detail } : {}) }); }
}
