// Neon's side of the `ocr` container (ocr-service.mjs): is it running, and read the text out of a scanned PDF's pages or a picture.
// The files go to the container and only text comes back, so the native tools that parse them never run where Neon's secrets are.
export function createOcr({ url, token, fetchImpl = fetch, languages = 'eng', now = () => Date.now(), timeoutMs = 20 * 60_000 } = {}) {
  const base = String(url ?? '').replace(/\/$/, '');
  let seen = null; // { at, ok }: asking on every page of an import would be silly
  const err = (code, message) => Object.assign(new Error(message), { code });
  return {
    languages,
    // Is the container there? Quick, cached for 15 s, and never throws.
    async available() {
      if (!base || !token) return false;
      if (seen && now() - seen.at < 15000) return seen.ok;
      let ok = false; try { ok = (await fetchImpl(`${base}/health`, { signal: AbortSignal.timeout(2500) })).ok; } catch { ok = false; }
      seen = { at: now(), ok }; return ok;
    },
    // buf: the file. pages: which pages of a PDF (default all, up to the container's cap). -> { pages: { "3": "text" }, total, read, truncated }
    async recognize(buf, { kind = 'pdf', pages = null, max = 60 } = {}) {
      if (!base || !token) throw err('unavailable', 'the OCR container is not set up');
      const q = new URLSearchParams({ kind, lang: languages, max: String(max) }); if (pages?.length) q.set('pages', pages.join(','));
      let r;
      try { r = await fetchImpl(`${base}/ocr?${q}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body: buf, signal: AbortSignal.timeout(timeoutMs) }); }
      catch (e) { seen = null; throw err(e?.name === 'TimeoutError' ? 'timeout' : 'unavailable', e?.name === 'TimeoutError' ? 'reading took too long' : 'the OCR container did not answer'); }
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      const m = String(j.error ?? `HTTP ${r.status}`).slice(0, 200);
      throw err(r.status === 401 ? 'unavailable' : r.status === 413 ? 'too-large' : r.status === 429 ? 'busy' : r.status === 504 ? 'timeout' : 'invalid', r.status === 401 ? 'the OCR container refused Neon\'s token (the two are out of step: restart both)' : m);
    },
  };
}
