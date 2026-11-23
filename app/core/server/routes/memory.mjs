// Routes: Settings > Memory (the memory module). The signed-in owner reviews what the assistants proposed to remember, and can
// archive the chats into the vault now. Every decision is the owner's; no agent token reaches these routes.
import { NEXT } from './next.mjs';

export async function memoryRoutes({ memory, moduleSetup = null, json, body }, { req, res, parts, who }) {
  if (!(parts[0] === 'settings' && parts[1] === 'memory')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
  if (!memory) { // switched on but not connected (no token file) is not "off": say what is missing
    const setup = moduleSetup?.memory;
    return setup?.enabled && req.method === 'GET' && !parts[2] ? json(res, 200, { configured: false, mode: setup.mode, missing: setup.missing }) : json(res, 404, { error: 'the Memory module is off' });
  }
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
    // "Add to memory": tell Neon about yourself, import folders or files, paste a note. Everything goes through memq's proposals; the structure (scopes, kinds, the always-loaded
    // facts, the conventions note) is Neon's to make. Signed-in owner only, like every route here.
    const imp = memory.importer;
    if (parts[2] === 'options' && req.method === 'GET') return json(res, 200, imp ? { available: true, localModel: !!memory.localModel, ocr: { available: !!(await memory.ocr?.available?.()), languages: memory.ocr?.languages ?? null }, folders: memory.workspaceFolders?.() ?? [], structure: await imp.structure() } : { available: false });
    if (['import', 'about', 'paste', 'file-all', 'structure'].includes(parts[2])) {
      if (!imp) return json(res, 404, { error: 'adding to memory is not available here (it needs the vault and Neon\'s memory tools connected)' });
      const log = (op, summary) => memory.audit?.(who, `memory.${op}`, summary);
      if (parts[2] === 'structure' && req.method === 'GET') return json(res, 200, await imp.structure());
      if (parts[2] === 'import' && !parts[3] && req.method === 'GET') return json(res, 200, imp.status());
      if (parts[2] === 'import' && parts[3] === 'cancel' && req.method === 'POST') return json(res, 200, { cancelled: imp.cancel(), ...imp.status() });
      if (parts[2] === 'import' && !parts[3] && req.method === 'POST') {
        const b = (await body(req, 16_000_000)) ?? {}; // up to ~12 MB of files, which are larger sent as base64
        if (b.folders !== undefined && (!Array.isArray(b.folders) || b.folders.length > 20 || b.folders.some((f) => typeof f !== 'string' || f.length > 200))) return json(res, 400, { error: 'folders must be a short list of folder names' });
        if (b.files !== undefined && (!Array.isArray(b.files) || b.files.length > 300)) return json(res, 400, { error: 'send at most 300 files at a time' });
        const r = await imp.start({ folders: b.folders ?? null, files: b.files ?? null, mode: b.mode, scope: typeof b.scope === 'string' && b.scope ? b.scope : 'global', autoFile: b.autoFile === true, keepOriginals: b.keepOriginals === true, limit: b.limit });
        log('import', `${b.folders ? `folders ${b.folders.join(', ')}` : `${b.files.length} files`}`); return json(res, 202, r);
      }
      if (parts[2] === 'about' && req.method === 'POST') { const b = (await body(req, 100000)) ?? {}; const r = await imp.about(b.answers ?? {}, { autoFile: b.autoFile !== false }); log('about', `${r.made.length} notes`); return json(res, 200, { ...r, pending: await curator.list(), structure: await imp.structure() }); }
      if (parts[2] === 'paste' && req.method === 'POST') { const b = (await body(req, 100000)) ?? {}; const r = await imp.paste({ text: b.text, title: b.title, scope: typeof b.scope === 'string' && b.scope ? b.scope : 'global', mode: b.mode, autoFile: b.autoFile === true }); log('paste', `${r.proposed} notes`); return json(res, 200, { ...r, pending: await curator.list(), structure: await imp.structure() }); }
      if (parts[2] === 'file-all' && req.method === 'POST') { const r = await imp.fileAll(); log('file-all', `${r.filed} kept`); return json(res, 200, { ...r, structure: await imp.structure() }); }
    }
  } catch (e) { return json(res, e.status ?? 500, { error: String(e.message || e).slice(0, 500) }); }
  return json(res, 404, { error: 'not found' });
}
