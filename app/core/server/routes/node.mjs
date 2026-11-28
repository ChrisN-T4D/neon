// Routes: node. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';
import { neonVersion } from '../../version.mjs';

export async function nodeRoutes({ home, nodes, json, body }, { req, res, parts, who }) {
      if (parts[0] === 'node') { // paired devices: hello, an event stream of calls, and results
        if (!nodes || who.kind !== 'node') return json(res, who.kind === 'node' ? 404 : 403, { error: 'for paired devices only' });
        if (parts[1] === 'hello' && req.method === 'POST') { const b = await body(req); nodes.registry.update(who.nodeId, { hostname: String(b.hostname ?? '').slice(0, 80), caps: Array.isArray(b.caps) ? b.caps.map(String).slice(0, 30) : [], version: String(b.version ?? '').slice(0, 20), os: String(b.os ?? '').slice(0, 80), home: String(b.home ?? '').slice(0, 200), ...(['posix', 'powershell'].includes(b.shell) ? { shell: b.shell } : {}), lastSeen: new Date().toISOString() }); return json(res, 200, { ok: true, id: who.nodeId, neonVersion: neonVersion() }); } // the node logs it, so the tray can say when an update is due
        if (parts[1] === 'stream' && req.method === 'GET') { nodes.attach(who.nodeId, res); return; }
        if (parts[1] === 'event' && req.method === 'POST') { const b = await body(req); if (b.type === 'presence') nodes.setPresence(who.nodeId, b); if (b.type === 'models') nodes.setModels(who.nodeId, b.models); return json(res, 200, { ok: true }); }
        if (parts[1] === 'result' && req.method === 'POST') { const b = await body(req, 8e6); return json(res, nodes.result(who.nodeId, b) ? 200 : 404, { ok: true }); }
        return json(res, 404, { error: 'not found' });
      }
  return NEXT;
}
