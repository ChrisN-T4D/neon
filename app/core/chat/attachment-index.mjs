import { docxText } from '../../memory/extract.mjs';
import { defaultRunPdf } from '../../memory/extract.mjs';

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const CHUNK_CHARS = 2600;
const MAX_INDEX_CHARS = 1_500_000;
const MAX_PDF_PAGES = 300;
const MAX_OCR_PAGES = 60;
const terms = (s) => String(s).toLowerCase().match(WORD) ?? [];

function splitLong(text, max = CHUNK_CHARS) {
  const out = []; let rest = String(text).trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.6) cut = max;
    out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

function wordChunks(text) {
  const out = []; let section = '', body = '';
  const flush = () => { for (const part of splitLong(body)) out.push({ text: part, location: section ? `Section: ${section}` : 'Document text' }); body = ''; };
  for (const para of String(text).split(/\n{2,}/)) {
    const s = para.trim(); if (!s) continue;
    const heading = /^(#{1,3})\s+(.+)$/.exec(s);
    if (heading) { flush(); section = heading[2].trim(); body = s; continue; }
    if (body && body.length + s.length + 2 > CHUNK_CHARS) flush();
    body += `${body ? '\n\n' : ''}${s}`;
  }
  flush(); return out;
}

function pdfChunks(parts) {
  const out = [];
  parts.forEach((text, i) => { for (const part of splitLong(text)) out.push({ text: part, location: `PDF page ${i + 1}` }); });
  return out;
}

export async function buildAttachmentIndex(meta, bytes, ocr) {
  let chunks = [], note = '';
  if (meta.kind === 'docx') chunks = wordChunks(docxText(bytes));
  else if (meta.kind === 'pdf') {
    const r = await defaultRunPdf(bytes, { maxPages: MAX_PDF_PAGES });
    if (r?.error) throw new Error(r.error === 'password' ? 'This PDF is password-protected.' : 'Neon could not read this PDF.');
    const parts = Array.isArray(r.parts) ? [...r.parts] : [String(r.text ?? '')];
    const blank = Array.isArray(r.blank) ? r.blank : [];
    if (blank.length) {
      if (ocr && await ocr.available().catch(() => false)) {
        try {
          const selected = blank.slice(0, MAX_OCR_PAGES);
          const recognized = await ocr.recognize(bytes, { kind: 'pdf', pages: selected, max: MAX_OCR_PAGES });
          for (const [page, text] of Object.entries(recognized.pages ?? {})) if (String(text).trim()) parts[Number(page) - 1] = text;
          const left = Math.max(0, blank.length - selected.length);
          if (left) note = `${left} scanned page${left === 1 ? '' : 's'} not OCR-indexed (60-page OCR limit).`;
        } catch (e) { note = `Scanned pages could not be OCR-indexed: ${String(e.message).slice(0, 120)}`; }
      } else note = `${blank.length} scanned page${blank.length === 1 ? '' : 's'} not OCR-indexed (OCR is unavailable).`;
    }
    chunks = pdfChunks(parts);
    if (r.truncated) note = [note, `Only the first ${r.read} of ${r.pages} PDF pages were indexed.`].filter(Boolean).join(' ');
  } else throw new Error('Search is available for PDF and Word (.docx) attachments.');

  let left = MAX_INDEX_CHARS; const bounded = [];
  for (const c of chunks) {
    if (left <= 0) break;
    const text = c.text.slice(0, left); if (text.trim()) bounded.push({ ...c, text }); left -= text.length;
  }
  if (left <= 0) note = [note, 'The index reached its 1.5-million-character safety limit.'].filter(Boolean).join(' ');
  if (!bounded.length) throw new Error(note || 'Neon found no searchable text in that document.');
  return { chunks: bounded, note, chars: MAX_INDEX_CHARS - left };
}

export function searchAttachmentIndex(index, query, limit = 4) {
  const q = [...new Set(terms(query))];
  if (!q.length) throw new Error('Enter a search phrase with at least one word.');
  const docs = index.chunks.map((chunk) => ({ chunk, words: terms(chunk.text) }));
  const df = new Map(q.map((term) => [term, docs.filter((d) => d.words.includes(term)).length]));
  const avg = docs.reduce((n, d) => n + d.words.length, 0) / Math.max(1, docs.length);
  const ranked = docs.map((d) => {
    const freq = new Map(); for (const w of d.words) freq.set(w, (freq.get(w) ?? 0) + 1);
    let score = 0;
    for (const term of q) {
      const f = freq.get(term) ?? 0; if (!f) continue;
      const idf = Math.log(1 + (docs.length - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
      score += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.words.length / Math.max(1, avg)));
    }
    return { score, ...d.chunk };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.min(4, Math.max(1, limit)));
  return ranked;
}
