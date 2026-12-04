// The text of Excel (.xlsx) and PowerPoint (.pptx) files, with the same small strict zip reader as Word files (extract.mjs): sizes are checked before
// anything is inflated, and only the XML parts that hold words are opened. Macros, links and embedded objects are never read.
import { docxText, zipEntries, zipRead } from './extract.mjs';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()];
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return String.fromCodePoint(Math.min(n || 32, 0x10ffff));
});
const xmlOf = (buf, parts, name) => { const p = parts.get(name); return p ? zipRead(buf, p).toString('utf8') : ''; };
const textRuns = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`, 'g'))].map((m) => decode(m[1])).join('');
const numbered = (parts, re) => [...parts.keys()].map((k) => re.exec(k)).filter(Boolean).sort((a, b) => Number(a[1]) - Number(b[1]));
const column = (ref) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? 'A')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const MAX_COLUMNS = 200;

// One "## sheet" per worksheet, one line per row, cells separated by " | " and kept in their columns. Formulas show their saved result.
export function xlsxText(buf, { max = 200000 } = {}) {
  const parts = zipEntries(buf), book = xmlOf(buf, parts, 'xl/workbook.xml');
  if (!book) throw Object.assign(new Error('there is no Excel workbook inside'), { code: 'invalid' });
  const shared = [...xmlOf(buf, parts, 'xl/sharedStrings.xml').matchAll(/<si>(.*?)<\/si>/gs)].map((m) => textRuns(m[1].replace(/<rPh[ >].*?<\/rPh>/gs, ''), 't'));
  const rels = new Map([...xmlOf(buf, parts, 'xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/\bId="([^"]*)"/.exec(m[0])?.[1], /\bTarget="([^"]*)"/.exec(m[0])?.[1] ?? '']));
  let out = '';
  for (const m of book.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decode(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? 'Sheet'), target = rels.get(/\br:id="([^"]*)"/.exec(m[0])?.[1]) ?? '';
    const xml = xmlOf(buf, parts, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    out += `${out ? '\n\n' : ''}## ${name}`;
    for (const row of xml.matchAll(/<row\b[^>]*?>(.*?)<\/row>/gs)) {
      const cells = [];
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) {
        const [, attrs, inner = ''] = c, type = /\bt="([^"]*)"/.exec(attrs)?.[1], at = column(/\br="([^"]*)"/.exec(attrs)?.[1] ?? '');
        const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1];
        const text = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? textRuns(inner, 't') : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : decode(v ?? '');
        if (text && at < MAX_COLUMNS) cells[at] = text.replace(/\s*\n\s*/g, ' ');
      }
      if (cells.length) out += `\n${Array.from(cells, (x) => x ?? '').join(' | ')}`;
      if (out.length > max) return `${out.slice(0, max)}\n[truncated]`;
    }
  }
  return out.trim();
}

// One "## Slide N" per slide with its text, then its speaker notes.
export function pptxText(buf, { max = 200000 } = {}) {
  const parts = zipEntries(buf), slides = numbered(parts, /^ppt\/slides\/slide(\d+)\.xml$/);
  if (!parts.has('ppt/presentation.xml')) throw Object.assign(new Error('there is no PowerPoint presentation inside'), { code: 'invalid' });
  const lines = (xml) => xml.split('</a:p>').map((p) => textRuns(p, 'a:t').trim()).filter(Boolean);
  let out = '';
  for (const [file, n] of slides) {
    const rel = /Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/.exec(xmlOf(buf, parts, `ppt/slides/_rels/slide${n}.xml.rels`))?.[1];
    const notes = rel ? lines(xmlOf(buf, parts, `ppt/notesSlides/${rel}`)).filter((t) => t !== n) : [];
    out += `${out ? '\n\n' : ''}## Slide ${n}\n${lines(xmlOf(buf, parts, file)).join('\n')}${notes.length ? `\nNotes: ${notes.join('\n')}` : ''}`;
    if (out.length > max) return `${out.slice(0, max)}\n[truncated]`;
  }
  return out.trim() || '(no slides)';
}

// Any of the three Office formats, by what is inside the zip rather than by the file's name.
export function officeText(buf, { max = 200000 } = {}) {
  const parts = zipEntries(buf);
  if (parts.has('word/document.xml')) { const t = docxText(buf); return t.length > max ? `${t.slice(0, max)}\n[truncated at ${max} of ${t.length} characters]` : t; }
  if (parts.has('xl/workbook.xml')) return xlsxText(buf, { max });
  if (parts.has('ppt/presentation.xml')) return pptxText(buf, { max });
  throw Object.assign(new Error('that is a zip file, not a Word, Excel or PowerPoint document'), { code: 'invalid' });
}
