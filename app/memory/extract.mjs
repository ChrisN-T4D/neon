// The text inside PDF and Word (.docx) files, for importing into memory. Two rules shape it:
//   - People hand Neon files from anywhere, so a PDF is never parsed inside Neon's own process (which holds the secrets). It goes to a child process started with
//     Node's permission model: it can read only the PDF reader's own files, cannot start programs or workers, gets an empty environment, a memory cap and a time limit.
//   - It says plainly when a file cannot be read (a scan with no text layer, a password, an old .doc) instead of returning nothing.
// A .docx is a zip of XML: read here with a small strict zip reader (sizes checked before anything is inflated), text, headings, lists and tables kept.
import { spawn } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

export const IMAGE = /\.(png|jpe?g|tiff?)$/i;      // pictures: read only by OCR
export const BINARY = /\.(pdf|docx|png|jpe?g|tiff?)$/i; // files whose text needs more than reading bytes as text
export const MAX_CHARS = 1_500_000;     // the same ceiling as a text file
export const MAX_PDF_PAGES = 300;       // read this many pages, and say so
export const MAX_OCR_PAGES = 60;        // OCR is slow (seconds a page): this many scanned pages per file, and say so
export const MAX_XML_BYTES = 30_000_000; // what one part of a .docx may inflate to

// ---------------- .docx
const u16 = (b, o) => b.readUInt16LE(o), u32 = (b, o) => b.readUInt32LE(o);

// The parts of a zip: name -> { method, csize, usize, offset, flags }. Reads only the central directory; nothing is inflated here.
export function zipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22 || u32(buf, 0) !== 0x04034b50) throw Object.assign(new Error('not a zip file'), { code: 'invalid' });
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (u32(buf, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Object.assign(new Error('the zip directory is missing'), { code: 'invalid' });
  const count = u16(buf, eocd + 10), dirSize = u32(buf, eocd + 12), dirAt = u32(buf, eocd + 16);
  if (count === 0xffff || dirSize === 0xffffffff || dirAt === 0xffffffff) throw Object.assign(new Error('zip64 files are not supported'), { code: 'invalid' });
  if (count > 5000 || dirAt + dirSize > buf.length) throw Object.assign(new Error('the zip directory is not valid'), { code: 'invalid' });
  const out = new Map(); let p = dirAt;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || u32(buf, p) !== 0x02014b50) throw Object.assign(new Error('the zip directory is damaged'), { code: 'invalid' });
    const nameLen = u16(buf, p + 28), extraLen = u16(buf, p + 30), commentLen = u16(buf, p + 32);
    out.set(buf.toString('utf8', p + 46, p + 46 + nameLen), { flags: u16(buf, p + 8), method: u16(buf, p + 10), csize: u32(buf, p + 20), usize: u32(buf, p + 24), offset: u32(buf, p + 42) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export function zipRead(buf, entry, { maxBytes = MAX_XML_BYTES } = {}) {
  if (entry.flags & 1) throw Object.assign(new Error('the file is encrypted'), { code: 'password' });
  if (entry.usize > maxBytes) throw Object.assign(new Error('a part of the file is too large to read safely'), { code: 'too-large' }); // checked BEFORE inflating: a zip bomb states its real size
  const o = entry.offset;
  if (o + 30 > buf.length || u32(buf, o) !== 0x04034b50) throw Object.assign(new Error('the zip is damaged'), { code: 'invalid' });
  const start = o + 30 + u16(buf, o + 26) + u16(buf, o + 28), data = buf.subarray(start, start + entry.csize);
  if (entry.method === 0) return data;
  if (entry.method !== 8) throw Object.assign(new Error('an unsupported zip compression method'), { code: 'invalid' });
  try { return inflateRawSync(data, { maxOutputLength: maxBytes }); } catch { throw Object.assign(new Error('a part of the file would not unpack (damaged, or larger than it says)'), { code: 'invalid' }); }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(Math.min(parseInt(e[1] === 'x' || e[1] === 'X' ? e.slice(2) : e.slice(1), e[1] === 'x' || e[1] === 'X' ? 16 : 10) || 32, 0x10ffff)) : ENT[e.toLowerCase()]));

// The text of word/document.xml, in order: paragraphs separated by a blank line, headings as "#", list items as "-", table rows as "a | b | c".
export function docxXmlToText(xml) {
  const tokens = /<w:tbl>|<\/w:tbl>|<w:tr[ >]|<\/w:tr>|<w:tc[ >]|<\/w:tc>|<w:p[ >]|<w:p\/>|<\/w:p>|<w:pStyle w:val="([^"]*)"|<w:numPr>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br[^>]*\/>|<w:cr\/>/g;
  const blocks = [], rows = new Set(); let para = null, row = null, cell = null;
  const endPara = () => {
    if (!para) return; const text = para.text.replace(/[ \t]+/g, ' ').trim(); para = null;
    if (!text) return;
    if (cell) { cell.push(text); return; }
    blocks.push(styled(text));
  };
  let style = '', listed = false;
  const styled = (text) => { const h = /^(?:Heading|heading)\s*(\d)$/.exec(style); const line = /^Title$/i.test(style) ? `# ${text}` : h ? `${'#'.repeat(Math.min(Number(h[1]), 3))} ${text}` : listed || /^List/i.test(style) ? `- ${text}` : text; style = ''; listed = false; return line; };
  let m;
  while ((m = tokens.exec(xml))) {
    const t = m[0];
    if (t === '<w:tbl>' || t === '</w:tbl>') { /* a table is read row by row below */ }
    else if (t.startsWith('<w:tr')) row = [];
    else if (t === '</w:tr>') { if (row?.length) { const line = row.join(' | '); blocks.push(line); rows.add(line); } row = null; }
    else if (t.startsWith('<w:tc')) cell = [];
    else if (t === '</w:tc>') { endPara(); if (row) row.push((cell ?? []).join(' ')); cell = null; }
    else if (t === '<w:p/>') { /* an empty paragraph */ }
    else if (t.startsWith('<w:p ') || t === '<w:p>') { endPara(); para = { text: '' }; style = ''; listed = false; }
    else if (t === '</w:p>') endPara();
    else if (t.startsWith('<w:pStyle')) style = decode(m[1]);
    else if (t === '<w:numPr>') listed = true;
    else if (t === '<w:tab/>') { if (para) para.text += ' '; }
    else if (m[2] !== undefined) { if (!para) para = { text: '' }; para.text += decode(m[2]); } // <w:t>text</w:t>
    else if (para) para.text += '\n'; // a line break inside a paragraph
  }
  endPara();
  // paragraphs are separated by a blank line, but the rows of one table and the items of one list stay together
  let out = '';
  blocks.forEach((b, i) => { const prev = blocks[i - 1]; out += i === 0 ? b : (rows.has(b) && rows.has(prev)) || (b.startsWith('- ') && prev.startsWith('- ')) ? `\n${b}` : `\n\n${b}`; });
  return out.trim();
}

export function docxText(buf) {
  const parts = zipEntries(buf), main = parts.get('word/document.xml');
  if (!main) throw Object.assign(new Error('there is no Word document inside'), { code: 'invalid' });
  return docxXmlToText(zipRead(buf, main).toString('utf8'));
}

// ---------------- .pdf
const CHILD = fileURLToPath(new URL('./pdf-child.mjs', import.meta.url));

// The command line of the sandboxed reader. Pure, so the exact permissions can be tested: the child may read its own script and the pdf.js package, nothing else.
export function pdfSandbox({ pdfjsDir, pdfjsUrl, script = CHILD, execPath = process.execPath, maxPages = MAX_PDF_PAGES } = {}) {
  return { cmd: execPath, args: ['--permission', `--allow-fs-read=${script}`, `--allow-fs-read=${pdfjsDir}`, '--max-old-space-size=768', script, pdfjsUrl, String(maxPages)], env: {} };
}

export function defaultRunPdf(buf, { timeoutMs = 90000, spawnImpl = spawn, maxPages = MAX_PDF_PAGES } = {}) {
  return new Promise((resolve, reject) => {
    let pdfjsUrl, pdfjsDir;
    try { pdfjsUrl = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs'); pdfjsDir = dirname(dirname(dirname(fileURLToPath(pdfjsUrl)))); } catch { return reject(Object.assign(new Error('the PDF reader is not installed'), { code: 'unavailable' })); }
    const { cmd, args, env } = pdfSandbox({ pdfjsDir, pdfjsUrl, maxPages });
    const child = spawnImpl(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'], env });
    let out = '', settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill('SIGKILL'); } catch { /* already gone */ } fn(v); };
    const timer = setTimeout(() => done(reject, Object.assign(new Error('reading the PDF took too long'), { code: 'timeout' })), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; if (out.length > 4_000_000) done(reject, Object.assign(new Error('the PDF gave back far too much text'), { code: 'too-large' })); });
    child.on('error', (e) => done(reject, Object.assign(new Error(`could not start the PDF reader (${e.message})`), { code: 'unavailable' })));
    child.on('close', () => { if (settled) return; try { done(resolve, JSON.parse(out)); } catch { done(reject, Object.assign(new Error('the PDF reader stopped without an answer (the file may be damaged)'), { code: 'invalid' })); } });
    child.stdin.on('error', () => {}); child.stdin.end(buf);
  });
}

// ---------------- both
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const OCR_MISTAKES = 'text recognition can make mistakes';
const withoutOcr = 'reading scans needs the OCR container, which is not running here';

// -> { text, note? } or { reason }, where `reason` completes "<file> ..." in a sentence. `ocr` (ocr.mjs) reads scanned pages and pictures when it is given.
export async function extractText(name, buf, { runPdf = defaultRunPdf, ocr = null, maxChars = MAX_CHARS, maxOcrPages = MAX_OCR_PAGES } = {}) {
  const lower = String(name).toLowerCase();
  const fail = (e) => ({ reason: ({ password: 'is password-protected, so Neon cannot read it', 'too-large': 'is too large to read safely', timeout: 'took too long to read', busy: 'could not be read now: the OCR container is busy, try again in a moment', unavailable: `cannot be read here (${e.message})`, invalid: `is not a readable ${lower.endsWith('.pdf') ? 'PDF' : IMAGE.test(lower) ? 'picture' : 'Word (.docx) file'} (${e.message})` })[e.code] ?? `could not be read (${String(e.message).slice(0, 100)})` });
  const canOcr = async () => !!ocr && (await ocr.available().catch(() => false));
  try {
    if (lower.endsWith('.docx')) {
      const text = docxText(buf);
      return text ? { text: text.slice(0, maxChars) } : { reason: 'has no text in it (it may only hold pictures)' };
    }
    if (lower.endsWith('.pdf')) {
      const r = await runPdf(buf);
      if (r?.error === 'password') return fail({ code: 'password' });
      if (r?.error) return fail({ code: 'invalid', message: String(r.message ?? r.error).slice(0, 100) });
      // per page when the reader gives it: the pages that have text keep it, and only the blank ones (scans) go to OCR
      const parts = Array.isArray(r.parts) ? [...r.parts] : [String(r.text ?? '')], blank = Array.isArray(r.parts) ? (r.blank ?? []) : [], notes = [];
      let ocrError = null, ocrRead = 0;
      const ocrOn = blank.length ? await canOcr() : false;
      if (blank.length && ocrOn) {
        try {
          const o = await ocr.recognize(buf, { kind: 'pdf', pages: blank.slice(0, maxOcrPages), max: maxOcrPages });
          for (const [p, t] of Object.entries(o.pages ?? {})) if (String(t).trim()) { parts[Number(p) - 1] = t; ocrRead++; }
          if (ocrRead) notes.push(`${plural(ocrRead, 'page')} read with OCR (${OCR_MISTAKES}; check anything that matters)`);
          if (blank.length > maxOcrPages) notes.push(`${plural(blank.length - maxOcrPages, 'scanned page')} past the first ${maxOcrPages} were not read`);
        } catch (e) { ocrError = e; }
      } else if (blank.length && parts.some((p) => p.trim())) notes.push(`${plural(blank.length, 'page')} have no text (scans) and were skipped: ${withoutOcr}`);
      const text = parts.filter((p) => String(p).trim()).join('\n\n').trim();
      if (text.replace(/\s/g, '').length < 20) {
        if (ocrError) return fail(ocrError);
        const pages = `${r.pages ?? '?'} page${r.pages === 1 ? '' : 's'}`;
        return { reason: ocrOn ? `has no readable text (${pages}): OCR found nothing on ${blank.length > 1 ? 'any of its scanned pages' : 'the scanned page'}` : `has no selectable text (${pages}): it looks like a scan, and ${withoutOcr}` };
      }
      if (r.truncated) notes.push(`only the first ${r.read} of ${r.pages} pages were read`);
      if (ocrError) notes.push(`the scanned pages could not be read by OCR (${String(ocrError.message).slice(0, 80)})`);
      return { text: text.slice(0, maxChars), ...(notes.length ? { note: notes.join('; ') } : {}) };
    }
    if (IMAGE.test(lower)) {
      if (!await canOcr()) return { reason: `is a picture, and ${withoutOcr}` };
      const o = await ocr.recognize(buf, { kind: 'image' }), text = String(o.pages?.[1] ?? Object.values(o.pages ?? {})[0] ?? '').trim();
      if (text.replace(/\s/g, '').length < 20) return { reason: 'has no readable text in it (OCR found nothing: is it a clear picture of text?)' };
      return { text: text.slice(0, maxChars), note: `read with OCR (${OCR_MISTAKES}; check anything that matters)` };
    }
    if (lower.endsWith('.doc')) return { reason: 'is an old Word (.doc) file: open it in Word and save it as .docx' };
    return { reason: 'is not a type Neon can read' };
  } catch (e) { return fail(e); }
}
