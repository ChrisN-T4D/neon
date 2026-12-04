import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

// Web search (the lab's SearXNG) and fetching a public page as text. Page text is untrusted: it is returned inside a labelled block so an
// assistant treats it as data, and the fetcher refuses anything that is not a public https/http host (no LAN, loopback, tailnet or metadata
// addresses, checked again after every redirect) so a page or a search result cannot make the shell reach into the lab.
const PRIVATE = [/^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^0\./, /^22[4-9]\.|^2[3-5]\d\./];
export const isPrivateIp = (ip) => (ip.includes(':') ? /^(::1?|fc|fd|fe[89ab]|::ffff:(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(ip) || ip === '::' : PRIVATE.some((re) => re.test(ip)));

export async function assertPublic(urlStr, resolve = lookup) {
  let u; try { u = new URL(urlStr); } catch { throw new Error('not a valid URL'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('only http and https pages can be fetched');
  if (u.username || u.password) throw new Error('URLs with a login in them are refused');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.(local|lan|internal|home))$/i.test(host) || !host.includes('.') && !isIP(host)) throw new Error('that is a private or local name, not a public site');
  const addrs = isIP(host) ? [{ address: host }] : await resolve(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('that address is private or local, not a public site');
  return u;
}

const text = (html) => html.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();

export function createWeb({ searxUrl = 'http://searxng:8080', fetchImpl = fetch, resolve = lookup, maxBytes = 1_500_000 } = {}) {
  async function search(q, { limit = 8 } = {}) {
    if (typeof q !== 'string' || !q.trim() || q.length > 300) throw new Error('query must be 1-300 characters');
    const r = await fetchImpl(`${searxUrl}/search?${new URLSearchParams({ q, format: 'json', language: 'en' })}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`search failed: HTTP ${r.status}`);
    const j = await r.json();
    const rows = (j.results ?? []).slice(0, Math.min(Math.max(limit, 1), 15)).map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${(x.content ?? '').replace(/\s+/g, ' ').slice(0, 280)}`);
    return rows.length ? rows.join('\n') : 'No results.';
  }
  // refuse(url) -> why not, or null: asked for the address and again for every redirect.
  async function fetchPage(urlStr, { refuse = null } = {}) {
    const allowed = (u) => { const why = refuse?.(u.href); if (why) throw new Error(why); return u; };
    let u = allowed(await assertPublic(urlStr, resolve)), r;
    for (let hop = 0; hop < 4; hop++) {
      r = await fetchImpl(u, { redirect: 'manual', signal: AbortSignal.timeout(25000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; NeonShell/1)', accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.1' } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { u = allowed(await assertPublic(new URL(r.headers.get('location'), u).href, resolve)); continue; }
      break;
    }
    if (r.status >= 300 && r.status < 400) throw new Error('too many redirects');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const type = r.headers.get('content-type') ?? '';
    if (!/^(text\/|application\/(json|xml|xhtml)|$)/i.test(type)) throw new Error(`not a text page (${type.split(';')[0]})`);
    const chunks = []; let n = 0;
    for await (const c of r.body) { n += c.length; if (n > maxBytes) break; chunks.push(c); }
    const raw = Buffer.concat(chunks).toString('utf8');
    return { url: u.href, body: /html|xml/i.test(type) || /^\s*</.test(raw) ? text(raw) : raw };
  }
  return { search, fetchPage };
}
