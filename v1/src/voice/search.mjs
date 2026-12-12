// Web search for the quick lane: the house's own SearXNG, asked for JSON. Returns a few short results.

function clip(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function createSearch({ url, fetchFn = fetch, timeoutMs = 5000, limit = 5 } = {}) {
  const base = String(url || '').replace(/\/+$/, '');
  const enabled = Boolean(base);

  async function search(query, { recent = false } = {}) {
    if (!enabled) throw Object.assign(new Error('Web search is not set up.'), { code: 'no_search' });
    const q = String(query || '').trim().slice(0, 300);
    if (!q) return [];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const params = new URLSearchParams({ q, format: 'json', language: 'en', safesearch: '1' });
      if (recent) params.set('time_range', 'month');
      const res = await fetchFn(`${base}/search?${params}`, { signal: ctrl.signal, headers: { accept: 'application/json' } });
      if (!res.ok) throw Object.assign(new Error(`Search answered ${res.status}`), { code: 'http', status: res.status });
      const json = await res.json();
      const rows = Array.isArray(json?.results) ? json.results : [];
      const answers = Array.isArray(json?.answers) ? json.answers.map((a) => (typeof a === 'string' ? a : a?.answer)).filter(Boolean) : [];
      const out = rows.slice(0, limit).map((r) => {
        let host = '';
        try { host = new URL(r.url).hostname.replace(/^www\./, ''); } catch { /* keep blank */ }
        return { title: clip(r.title, 120), snippet: clip(r.content, 320), host, date: r.publishedDate || '' };
      });
      return answers.length ? [{ title: 'Direct answer', snippet: clip(answers[0], 320), host: '', date: '' }, ...out].slice(0, limit) : out;
    } finally {
      clearTimeout(timer);
    }
  }

  return { enabled, search };
}

/** The results as plain lines for the model to read. */
export function formatResults(results) {
  if (!results?.length) return 'No results.';
  return results
    .map((r, i) => `${i + 1}. ${r.title}${r.host ? ` (${r.host})` : ''}${r.date ? ` [${String(r.date).slice(0, 10)}]` : ''}: ${r.snippet}`)
    .join('\n');
}
