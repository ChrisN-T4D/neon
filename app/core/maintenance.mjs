// The maintenance channel as Neon sees it: an address and whether it answers. Its /health is the one path Authelia lets through without
// a sign-in; anything else there needs the owner's two-factor sign-in. A redirect or 401 still means something is answering.
export function createMaintenance({ mode = 'bundled', url, fetchImpl = fetch }) {
  if (!url) return null;
  const base = String(url).replace(/\/+$/, '');
  async function probe() {
    try {
      const r = await fetchImpl(`${base}/health`, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
      if (r.status === 200) return { ok: true, detail: 'answering' };
      if ([301, 302, 303, 307, 401].includes(r.status)) return { ok: true, detail: 'answering (behind its sign-in)' };
      return { ok: false, detail: `HTTP ${r.status}` };
    } catch (e) { return { ok: false, detail: `not answering (${String(e.cause?.code ?? e.message).slice(0, 80)})` }; }
  }
  return { mode, url: base, probe };
}
