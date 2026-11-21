// Routes: Settings > Memory (the memory module). The signed-in owner reviews what the assistants proposed to remember, and can
// archive the chats into the vault now. Every decision is the owner's; no agent token reaches these routes.
import { NEXT } from './next.mjs';

export async function memoryRoutes({ memory, json, body }, { req, res, parts, who }) {
  if (!(parts[0] === 'settings' && parts[1] === 'memory')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
  if (!memory) return json(res, 404, { error: 'the Memory module is off' });
  const { curator } = memory;
  try {
    if (!parts[2] && req.method === 'GET') {
      const [status, pending] = await Promise.all([curator.status(), curator.list()]);
      return json(res, 200, { mode: memory.mode, status, pending, lastArchive: memory.lastArchive() });
    }
    if (parts[2] === 'proposal' && parts[3]) {
      const id = decodeURIComponent(parts[3]);
      if (!parts[4] && req.method === 'GET') return json(res, 200, { text: await curator.show(id) });
      if (parts[4] === 'approve' && req.method === 'POST') { memory.audit?.(who, 'memory.approve', id); return json(res, 200, { text: await curator.approve(id), pending: await curator.list() }); }
      if (parts[4] === 'reject' && req.method === 'POST') { const b = await body(req, 2000); memory.audit?.(who, 'memory.reject', id); return json(res, 200, { text: await curator.reject(id, b?.reason ?? ''), pending: await curator.list() }); }
    }
    if (parts[2] === 'archive' && req.method === 'POST') return json(res, 200, { archive: await memory.archiveNow() });
  } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 500) }); }
  return json(res, 404, { error: 'not found' });
}
