// Neon's side of the memory vault's curator routes (modules/memory/memq): review proposals, archive chats, make snapshots, status.
// The curator token is held by Neon's server only; engines get the propose-only MCP token, never this one.
export function createCurator({ url, token, fetchImpl = fetch, timeoutMs = 20000 }) {
  const base = String(url).replace(/\/$/, '');
  const call = async (op, body = {}) => {
    const r = await fetchImpl(`${base}/curator/${op}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `the memory vault answered ${r.status}`), { status: r.status === 401 || r.status === 404 ? 502 : r.status });
    return j;
  };
  const ID = /^\d{8}-\d{6}-[a-z0-9-]{1,60}$/;
  const id = (v) => { if (!ID.test(v ?? '')) throw Object.assign(new Error('not a proposal id'), { status: 400 }); return v; };
  return {
    status: () => call('status'),
    index: async () => (await call('index')).notes ?? [], // one row per note, never its text
    list: async () => (await call('list')).pending ?? [],
    show: async (v) => (await call('show', { id: id(v) })).text,
    approve: async (v) => (await call('approve', { id: id(v) })).text,
    reject: async (v, reason = '') => (await call('reject', { id: id(v), reason: String(reason).slice(0, 200) })).text,
    archive: (name, text) => call('archive', { name, text }),
    snapshot: async (profile = 'code', project) => (await call('snapshot', { profile, ...(project ? { project } : {}) })).text,
  };
}
