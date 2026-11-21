// Local reference library for the integrity report: textbooks and course readings, indexed on this machine.
// A paper is checked for runs of words it shares with these sources (with the page when the source is a PDF).
// Nothing leaves the machine; the index is kept under data/sources.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { unzipSync, strFromU8 } from 'fflate';
import { pdfText } from './pdftext.mjs';
import { ownText } from './style.mjs';

const DIR = () => `${process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`}/sources`;
const K = 8;
const WORD = /[a-z0-9]+(?:'[a-z]+)?/g;
const fnv = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const shingleHashes = (hs) => { const out = new Uint32Array(Math.max(0, hs.length - K + 1)); for (let i = 0; i < out.length; i++) { let h = 0; for (let j = 0; j < K; j++) h = (Math.imul(h, 0x01000193) ^ hs[i + j]) >>> 0; out[i] = h; } return out; };
const tokens = (t) => (String(t).toLowerCase().match(WORD) || []);

/** Text of a source file, with a page number per chunk where the format has pages. -> { pages: [text per page] } */
export async function extractSource(name, bytes) {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'pdf') {
    const r = await pdfText(bytes, { maxPages: 100000 });
    return { pages: r.text.split('\f').filter((_, i, a) => i < a.length - (a[a.length - 1] === '' ? 1 : 0)), paged: true };
  }
  if (ext === 'html' || ext === 'htm') {
    const x = Buffer.from(bytes).toString('utf8');
    return { pages: [x.replace(/<(script|style|nav|header|footer)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#?\w+;/g, ' ')], paged: false };
  }
  if (ext === 'epub') {
    const z = unzipSync(new Uint8Array(bytes), { filter: (f) => /\.(x?html?)$/i.test(f.name) });
    const names = Object.keys(z).sort();
    return { pages: names.map((n) => strFromU8(z[n]).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#?\w+;/g, ' ')), paged: false };
  }
  if (ext === 'docx') {
    const z = unzipSync(new Uint8Array(bytes), { filter: (f) => f.name === 'word/document.xml' });
    const x = strFromU8(z['word/document.xml'] || new Uint8Array());
    return { pages: [(x.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).map((p) => (p.match(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')).join('\n')], paged: false };
  }
  if (['js', 'jsx', 'vue', 'json', 'mjs'].includes(ext)) {   // lesson and question text lives inside JS data files: keep prose-like strings (8+ words), not code
    const src = Buffer.from(bytes).toString('utf8'); const out = [];
    const take = (t) => { const x = t.replace(/\\n/g, ' ').replace(/\\(['"`])/g, '$1').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); if (x.split(' ').length >= 8 && /[a-z]{3}/i.test(x) && !/[{};=]{2}/.test(x)) out.push(x); };
    for (const m of src.matchAll(/`([^`]{40,})`/g)) take(m[1]);
    for (const m of src.matchAll(/(["'])((?:\\.|(?!\1)[^\\\n]){40,}?)\1/g)) take(m[2]);
    return { pages: [out.join('\n')], paged: false };
  }
  if (['txt', 'md'].includes(ext)) return { pages: [Buffer.from(bytes).toString('utf8')], paged: false };
  throw new Error(`unsupported source type: ${ext}`);
}

/** Build and save the index for one source. */
export async function indexSource({ id, title, path, etag, bytes, name }) {
  const { pages, paged } = await extractSource(name || path, bytes);
  const hs = []; const pageStart = [];
  pages.forEach((t) => { pageStart.push(hs.length); for (const w of tokens(t)) hs.push(fnv(w)); });
  const sh = shingleHashes(Uint32Array.from(hs));
  const order = Array.from({ length: sh.length }, (_, i) => i).sort((a, b) => sh[a] - sh[b] || a - b);   // sorted by hash so lookups are binary searches
  const sorted = new Uint32Array(order.length), pos = new Uint32Array(order.length);
  order.forEach((p, i) => { sorted[i] = sh[p]; pos[i] = p; });
  mkdirSync(DIR(), { recursive: true });
  const meta = { id, title, path, etag, words: hs.length, pages: pages.length, paged, pageStart, built: new Date().toISOString() };
  writeFileSync(`${DIR()}/${id}.json`, JSON.stringify(meta));
  writeFileSync(`${DIR()}/${id}.bin`, Buffer.concat([Buffer.from(sorted.buffer), Buffer.from(pos.buffer)]));
  return meta;
}

const loaded = new Map();
export function loadSources() {
  if (!existsSync(DIR())) return [];
  const out = [];
  for (const f of readdirSync(DIR()).filter((x) => x.endsWith('.json'))) {
    const meta = JSON.parse(readFileSync(`${DIR()}/${f}`, 'utf8')); const bf = `${DIR()}/${meta.id}.bin`; if (!existsSync(bf)) continue;
    const key = `${meta.id}:${meta.built}`;
    if (!loaded.has(key)) { const buf = readFileSync(bf); const n = buf.length / 8; const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length); loaded.set(key, { meta, sorted: new Uint32Array(ab, 0, n), pos: new Uint32Array(ab, n * 4, n) }); }
    out.push(loaded.get(key));
  }
  return out;
}
export const removeSource = (id) => { for (const e of ['json', 'bin']) rmSync(`${DIR()}/${id}.${e}`, { force: true }); };

const lowerBound = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };
const pageOf = (meta, p) => { let lo = 0, hi = meta.pageStart.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (meta.pageStart[m] <= p) lo = m; else hi = m - 1; } return lo + 1; };
const chunkText = (t, size = 140) => { const out = []; let cur = ''; for (const w of String(t).split(/\s+/)) { if (cur && (cur + ' ' + w).length > size) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; } if (cur) out.push(cur); return out; };

/** Runs of >= minWords words the paper shares with a source. Quoted material is already removed by ownText, so properly quoted text is not flagged. */
export function sourceMatches(paperRaw, sources, { minWords = 14, assignment = '' } = {}) {
  const own = ownText(paperRaw); const spans = [...own.matchAll(/[A-Za-z0-9]+(?:'[A-Za-z]+)?/g)].map((m) => [m.index, m.index + m[0].length]);
  const words = tokens(own); if (words.length < K) return [];
  const mine = shingleHashes(Uint32Array.from(words.map(fnv)));
  const skip = new Set(shingleHashes(Uint32Array.from(tokens(assignment).map(fnv))));
  const out = [];
  for (const s of sources) {
    const hit = (i) => { if (skip.has(mine[i])) return -1; const at = lowerBound(s.sorted, mine[i]); return at < s.sorted.length && s.sorted[at] === mine[i] ? s.pos[at] : -1; };
    let i = 0;
    while (i < mine.length) {
      const p = hit(i); if (p < 0) { i++; continue; }
      let j = i; while (j + 1 < mine.length && hit(j + 1) >= 0) j++;
      const len = j - i + K;
      if (len >= minWords) { const original = own.slice(spans[i][0], spans[i + len - 1][1]); out.push({ source: s.meta.title, source_id: s.meta.id, page: s.meta.paged ? pageOf(s.meta, p) : null, approx_page: s.meta.paged ? null : Math.floor(p / 450) + 1, words: len, text: original, chunks: chunkText(original) }); }
      i = j + 1;
    }
  }
  // the same chapter often exists as PDF and HTML: report the passage once, naming every file that has it
  const merged = [];
  for (const m of out.sort((a, b) => b.words - a.words)) {
    const twin = merged.find((x) => x.words === m.words && x.text === m.text);
    if (twin) { (twin.also_in ||= []).push(m.source); } else merged.push(m);
  }
  return merged;
}
