// Reference check: does each reference in the paper's list exist, and do the paper's in-text citations match its reference list?
// Only the reference strings are looked up (Crossref, then OpenAlex): public bibliographic data, never the student's own text.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { extractCitations } from './citations.mjs';

const DATA = () => process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`;
const UA = { 'User-Agent': 'assistant-workbench/0.1' };
const STOPW = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'for', 'to', 'with', 'by', 'from', 'at', 'as', 'is', 'are']);
const norm = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (s) => norm(s).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOPW.has(w));
const dice = (a, b) => { const A = new Set(words(a)), B = new Set(words(b)); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return (2 * n) / (A.size + B.size); };

/** The reference list = the paragraphs after a heading that says References / Bibliography / Works Cited. */
export function referenceEntries(paras) {
  const at = paras.findIndex((p) => /^(references?|bibliography|works cited|reference list)\s*:?$/i.test(p.text.trim()));
  if (at < 0) return { found: false, entries: [], bodyEnd: paras.length };
  const entries = [];
  for (const p of paras.slice(at + 1)) {
    if (/^heading/i.test(p.style || '') && entries.length) break;
    const t = p.text.trim(); if (t.length < 25) continue;
    entries.push({ paragraph: p.i, text: t });
  }
  return { found: true, entries, bodyEnd: paras[at].i };
}

/** APA-shaped entry -> { authors, year, title }. Best effort; the lookup does not depend on it being perfect. */
export function parseEntry(text) {
  const m = text.match(/^(.*?)\(\s*((?:19|20)\d{2}[a-z]?|n\.d\.)\s*[,)]/s);
  const authors = (m ? m[1] : text.split('.')[0]).trim().replace(/[,&\s]+$/, '');
  const year = m && /\d/.test(m[2]) ? Number(m[2].slice(0, 4)) : null;
  const after = m ? text.slice(m.index + m[0].length).replace(/^[\s).,]+/, '') : '';
  const title = (after.split(/\.\s+(?=[A-Z])/)[0] || '').replace(/\.$/, '').trim();
  const surnames = [...authors.matchAll(/(?:^|[,&]\s*)([\p{Lu}][\p{L}'’\-]+)(?:,|\s+[A-Z]\.)/gu)].map((x) => x[1]);
  return { authors, year, title, surnames: surnames.length ? surnames : [authors.split(/[ ,]/)[0]], isWeb: /https?:\/\/|retrieved from/i.test(text) && !/doi\.org|doi:/i.test(text) };
}

const cacheFile = () => `${DATA()}/refcache.json`;
const loadCache = () => (existsSync(cacheFile()) ? JSON.parse(readFileSync(cacheFile(), 'utf8')) : {});
const saveCache = (c) => { mkdirSync(DATA(), { recursive: true }); writeFileSync(cacheFile(), JSON.stringify(c)); };

async function crossref(q, f) {
  const r = await f(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(q.slice(0, 400))}&rows=3&select=DOI,title,author,issued,container-title,type`, { headers: UA });
  if (r.status !== 200) throw new Error(`Crossref ${r.status}`);
  return ((await r.json()).message.items || []).map((w) => ({ source: 'Crossref', doi: w.DOI, title: (w.title || [''])[0], year: w.issued?.['date-parts']?.[0]?.[0] || null, authors: (w.author || []).map((a) => a.family).filter(Boolean), venue: (w['container-title'] || [''])[0] }));
}
async function openalex(title, f) {
  const r = await f(`https://api.openalex.org/works?search=${encodeURIComponent(title.slice(0, 250))}&per-page=3&select=doi,title,publication_year,authorships,primary_location`, { headers: UA });
  if (r.status !== 200) throw new Error(`OpenAlex ${r.status}`);
  return ((await r.json()).results || []).map((w) => ({ source: 'OpenAlex', doi: (w.doi || '').replace('https://doi.org/', ''), title: w.title || '', year: w.publication_year, authors: (w.authorships || []).map((a) => String(a.author?.display_name || '').split(' ').pop()).filter(Boolean), venue: w.primary_location?.source?.display_name || '' }));
}

/** verified: title, year and an author all agree. likely: title agrees and one of year/author does. check: something close exists but the details differ. not_found: nothing close. */
export function judge(parsed, cand) {
  const t = dice(parsed.title, cand.title);
  const yearOk = parsed.year && cand.year && Math.abs(parsed.year - cand.year) <= 1;
  const authorOk = parsed.surnames.some((s) => cand.authors.some((a) => norm(a) === norm(s)));
  const status = t >= 0.8 && yearOk && authorOk ? 'verified' : t >= 0.7 && (yearOk || authorOk) ? 'likely' : t >= 0.55 ? 'check' : 'not_found';
  return { status, title_similarity: Math.round(t * 100) / 100, year_ok: !!yearOk, author_ok: authorOk };
}

export async function checkEntry(entry, { fetchImpl = fetch, cache = {} } = {}) {
  const parsed = parseEntry(entry.text);
  const key = norm(entry.text).replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 300);
  if (cache[key]) return { ...entry, parsed, ...cache[key], cached: true };
  let res;
  if (parsed.isWeb) res = { status: 'web', note: 'A web page or report. Not looked up; open the link yourself if it matters.' };
  else {
    let best = null; let err = null;
    for (const lookup of [() => crossref(entry.text, fetchImpl), () => (parsed.title ? openalex(parsed.title, fetchImpl) : [])]) {
      try {
        for (const c of await lookup()) { const j = judge(parsed, c); if (!best || j.title_similarity > best.title_similarity) best = { ...j, match: c }; }
      } catch (e) { err = e.message; }
      if (best && (best.status === 'verified' || best.status === 'likely')) break;
    }
    res = best ? { status: best.status, title_similarity: best.title_similarity, year_ok: best.year_ok, author_ok: best.author_ok, match: best.status === 'not_found' ? null : best.match, closest: best.status === 'not_found' ? best.match : null } : { status: err ? 'lookup_failed' : 'not_found', error: err || undefined };
  }
  if (res.status !== 'lookup_failed') cache[key] = res;
  return { ...entry, parsed, ...res };
}

/** Whole paper: every reference looked up, and in-text citations cross-checked against the list (that part never leaves the machine). */
export async function checkReferences(paras, { fetchImpl = fetch, delayMs = 250, onProgress = () => {} } = {}) {
  const { found, entries, bodyEnd } = referenceEntries(paras);
  if (!found) return { found: false, summary: { total: 0 }, references: [], intext: [] };
  const cache = loadCache(); const references = [];
  for (const [i, e] of entries.entries()) { references.push(await checkEntry(e, { fetchImpl, cache })); onProgress(i + 1, entries.length); if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); }
  saveCache(cache);
  const body = paras.filter((p) => p.i < bodyEnd);
  const intext = extractCitations(body).map((c) => {
    const hit = references.find((r) => r.parsed.surnames.some((s) => norm(s) === norm(c.first)) && (r.parsed.year === c.year || !r.parsed.year));
    return { cite: c.cite, paragraphs: c.paragraphs, needle: c.occurrences?.[0]?.needle, in_references: !!hit };
  });
  for (const r of references) r.cited = intext.some((c) => c.in_references && r.parsed.surnames.some((s) => norm(s) === norm(c.cite.split(' ')[0])));
  const n = (st) => references.filter((r) => r.status === st).length;
  return {
    found: true, checked_at: new Date().toISOString(), references, intext,
    summary: { total: references.length, verified: n('verified'), likely: n('likely'), check: n('check'), not_found: n('not_found'), web: n('web'), lookup_failed: n('lookup_failed'), uncited: references.filter((r) => !r.cited).length, cited_but_not_listed: intext.filter((c) => !c.in_references).length },
    caveat: 'A reference that is not found is not proof it is fake: books, chapters, older work and very new papers are often missing from these indexes. Check the ones flagged by hand.',
  };
}
