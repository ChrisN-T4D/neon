// Thin client for the workbench service. The token lives in localStorage on this device only.
export const tok = () => localStorage.getItem('wb.token') || '';
const H = () => ({ Authorization: `Bearer ${tok()}` });
// URLs are relative to the page (no leading slash) so the app works at / and when the assistant shell serves it under /wb/.
const rel = (u) => u.replace(/^\//, '');
const q = (p) => `path=${encodeURIComponent(p)}`;

async function j(url, opt = {}) {
  const r = await fetch(rel(url), { ...opt, headers: { ...H(), ...(opt.headers || {}) } });
  if (!r.ok) { const e = new Error(`${r.status}`); e.status = r.status; e.body = await r.json().catch(() => ({})); throw e; }
  return r;
}
export const loadDoc = async (p) => { const r = await j(`/api/doc?${q(p)}`); return { bytes: new Uint8Array(await r.arrayBuffer()), etag: r.headers.get('etag') }; };
export const saveDoc = async (p, bytes, etag) => (await j(`/api/doc?${q(p)}`, { method: 'PUT', headers: { 'If-Match': etag }, body: bytes })).json();
export const comments = async (p) => (await j(`/api/comments?${q(p)}`)).json();
export const revisions = async (p) => (await j(`/api/revisions?${q(p)}`)).json();
export const act = async (p, body) => (await j(`/api/act?${q(p)}`, { method: 'POST', body: JSON.stringify(body) })).json();
export const settings = async (p, patch) => (await j(`/api/settings?${q(p)}`, patch ? { method: 'POST', body: JSON.stringify(patch) } : {})).json();

/** Server-sent events over fetch (EventSource cannot send the Authorization header). Returns a stop function. */
export function stream(p, onEvent, onState) {
  const ac = new AbortController();
  (async () => {
    for (;;) {
      try {
        onState?.('connecting');
        const r = await fetch(`events?${q(p)}`, { headers: H(), signal: ac.signal });
        if (!r.ok) throw new Error(String(r.status));
        onState?.('live');
        const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
        for (;;) {
          const { value, done } = await rd.read(); if (done) break;
          buf += dec.decode(value, { stream: true });
          let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const m = chunk.match(/^data: (.*)$/m); if (m) onEvent(JSON.parse(m[1])); }
        }
      } catch (e) { if (ac.signal.aborted) return; }
      onState?.('reconnecting');
      await new Promise((r) => setTimeout(r, 3000));
    }
  })();
  return () => ac.abort();
}

export const ls = async (dir, exts) => (await j(`/api/ls?dir=${encodeURIComponent(dir)}${exts ? `&exts=${exts}` : ''}`)).json();
export const sendWritingMessage = async (document, text) => {
  if (!location.pathname.startsWith('/wb/')) throw Object.assign(new Error('Open Writing through Neon to start the assistant.'),{body:{error:'Open Writing through Neon to start the assistant.'}});
  let clientContext; try { clientContext=window.parent.neonClientContext?.(); } catch {}
  const r=await fetch('/chat/send',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({text,document,clientContext})});
  const body=await r.json().catch(()=>({})); if(!r.ok)throw Object.assign(new Error(body.error || 'Could not send'),{status:r.status,body}); return body;
};
export const steerState = async (p, body) => (await j(`/api/steer?${q(p)}`, body ? { method: 'POST', body: JSON.stringify(body) } : {})).json();
export const passes = async (p) => (await j(`/api/passes?${q(p)}`)).json();
export const undoPass = async (p, id) => (await j(`/api/undo-pass?${q(p)}`, { method: 'POST', body: JSON.stringify({ id }) })).json();
export const outline = async (p) => (await j(`/api/outline?${q(p)}`)).json();
export const check = async (p) => (await j(`/api/check?${q(p)}`)).json();
export const recentDocs = async () => (await j('/api/recent')).json();
export const uploads = async (p) => (await j(`/api/uploads?${q(p)}`)).json();
export const uploadPdf = async (p, file) => (await j(`/api/upload?${q(p)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })).json();
export const endChat = async (p) => (await j(`/api/end-chat?${q(p)}`, { method: 'POST', body: '{}' })).json();
export const zoteroStatus = async () => (await j('/api/zotero-status')).json();
export const features = async () => (await j('/api/features')).json();
export const gradeInfo = async (p) => (await j(`/api/grade?${q(p)}`)).json();
export const saveGradeConfig = async (p, cfg) => (await j(`/api/grade/config?${q(p)}`, { method: 'POST', body: JSON.stringify(cfg) })).json();
export const runGrade = async (p) => (await j(`/api/grade/run?${q(p)}`, { method: 'POST', body: '{}' })).json();
export const overrule = async (p, body) => (await j(`/api/grade/override?${q(p)}`, { method: 'POST', body: JSON.stringify(body) })).json();
export const batches = async (f) => (await j(`/api/batches${f ? `?folder=${encodeURIComponent(f)}` : ''}`)).json();
export const batchGet = async (id) => (await j(`/api/batch?id=${encodeURIComponent(id)}`)).json();
export const batchCreate = async (body) => (await j('/api/batch', { method: 'POST', body: JSON.stringify(body) })).json();
export const batchControl = async (id, action) => (await j('/api/batch/control', { method: 'POST', body: JSON.stringify({ id, action }) })).json();
export const rubrics = async () => (await j('/api/rubrics')).json();
export const saveRubric = async (r) => (await j('/api/rubrics', { method: 'POST', body: JSON.stringify(r) })).json();
export const gradeFolder = async (p) => (await j(`/api/grade/folder?${q(p)}`)).json();
export const refcheck = async (p) => (await j(`/api/grade/refcheck?${q(p)}`, { method: 'POST', body: '{}' })).json();
export const styleCompare = async (p) => (await j(`/api/style?${q(p)}`)).json();
export const integrity = async (p) => (await j(`/api/integrity?${q(p)}`)).json();
export const sourcesInfo = async () => (await j('/api/sources')).json();
export const sourcesFolders = async (folders) => (await j('/api/sources/folders', { method: 'POST', body: JSON.stringify({ folders }) })).json();
export const sourcesBuild = async () => (await j('/api/sources/build', { method: 'POST', body: '{}' })).json();
export const integrityConfig = async (p, extra) => (await j(`/api/integrity/config?${q(p)}`, extra ? { method: 'POST', body: JSON.stringify({ extra_folders: extra }) } : {})).json();
export const importCanvas = async (zip, dest) => (await j('/api/import/canvas', { method: 'POST', body: JSON.stringify({ zip, dest }) })).json();
export const importStatus = async () => (await j('/api/import/status')).json();
export const rubricCsv = async (file) => (await j(`/api/rubric/csv?file=${encodeURIComponent(file)}`)).json();
export const expertsConfig = async (c) => (await j('/api/experts/config', c ? { method: 'POST', body: JSON.stringify(c) } : {})).json();
export const runExperts = async (p, which) => (await j(`/api/grade/experts?${q(p)}`, { method: 'POST', body: JSON.stringify({ which }) })).json();
export const decide = async (p, body) => (await j(`/api/grade/decide?${q(p)}`, { method: 'POST', body: JSON.stringify(body) })).json();
export const exportFeedback = async (p, force) => (await j(`/api/grade/export?${q(p)}`, { method: 'POST', body: JSON.stringify({ force: !!force }) })).json();
export const calibration = async (p) => (await j(`/api/calibration?${q(p)}`)).json();
export const proposeRule = async (p, idx) => (await j(`/api/calibration/propose?${q(p)}`, { method: 'POST', body: JSON.stringify({ idx }) })).json();
export const saveRule = async (p, idx, text) => (await j(`/api/calibration/rule?${q(p)}`, { method: 'POST', body: JSON.stringify({ idx, text }) })).json();
export const graderPolicy = async (c) => (await j('/api/grader/policy', c ? { method: 'POST', body: JSON.stringify(c) } : {})).json();

export const addPaper = async (folder, file) => (await j(`/api/papers/add?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })).json();
export const closeoutStatus = async (folder) => (await j(`/api/closeout?folder=${encodeURIComponent(folder)}`)).json();
export const closeoutDo = async (folder, body) => (await j(`/api/closeout?folder=${encodeURIComponent(folder)}`, { method: 'POST', body: JSON.stringify(body) })).json();

export const extractGoalTemplate = async (p, file) => {
  if (file.size > 1000000) throw Object.assign(new Error('Template too large'), { body: { error: 'Choose a template under 1 MB.' } });
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
  return (await j('/api/grade/template?' + q(p), { method: 'POST', body: JSON.stringify({ name: file.name, base64: btoa(binary) }) })).json();
};
export const goalReview = async (p) => (await j(`/api/grade/goals?${q(p)}`)).json();
export const saveGoalReview = async (p, body) => (await j(`/api/grade/goals?${q(p)}`, { method: 'POST', body: JSON.stringify(body) })).json();
export const runGoalReview = async (p) => (await j(`/api/grade/critique?${q(p)}`, { method: 'POST', body: '{}' })).json();
