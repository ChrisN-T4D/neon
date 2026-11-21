// Canvas "Download Submissions" zip -> a folder of papers the workbench can grade. Local only.
//   .docx   copied byte for byte (so the file's own author/dates/formatting stay evidence)
//   .pdf    converted to a text-only .docx; the original PDF is kept in _originals
//   .html   Canvas text-entry wrappers: converted to .docx; original kept in _originals
//   .txt    converted to .docx
//   anything else (video, audio, images, .doc, .url) is listed in the report, not imported
import { readFileSync } from 'node:fs';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { createServerAutomationHost } from '@docx-editor.dev/core/automation';
import { pdfText } from './pdftext.mjs';
import { audit } from './session.mjs';
import { studentKey } from './style.mjs';

const BASE = () => new Uint8Array(readFileSync(new URL('../base/style-base.docx', import.meta.url)));
const ext = (n) => (n.includes('.') ? n.slice(n.lastIndexOf('.')).toLowerCase() : '');
const base = (n) => n.replace(/\\/g, '/').split('/').pop();

/** lastnamefirstname_LATE_123_456_original name.ext -> { key, late, rest } */
export function parseCanvasName(file) {
  const b = base(file); const parts = b.replace(/\.[^.]+$/, '').split('_');
  return { key: studentKey(b), late: parts[1]?.toUpperCase() === 'LATE', original: b };
}

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
/** Canvas text-entry HTML -> paragraphs (block elements and <br> become breaks). */
export function htmlToParagraphs(html) {
  const body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/i) || [null, html])[1];
  return decode(body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|h\d|li|tr|blockquote)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')).split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
/** PDF text lines -> paragraphs: a line ending in sentence punctuation that is clearly shorter than its neighbours ends a paragraph. */
export function linesToParagraphs(text) {
  const lines = text.split(/\f|\n/).map((l) => l.replace(/\s+/g, ' ').trim()); const lens = lines.filter(Boolean).map((l) => l.length).sort((a, b) => a - b);
  const typical = lens[Math.floor(lens.length * 0.8)] || 80; const out = []; let cur = '';
  for (const l of lines) {
    if (!l) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur = cur ? `${cur} ${l}` : l;
    if (/[.!?:]$/.test(l) && l.length < typical * 0.7) { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out;
}

/** A text-only .docx. Its properties say plainly that it was converted here, so the document facts never pretend otherwise. */
export function paragraphsToDocx(paragraphs, convertedFrom) {
  const h = createServerAutomationHost(BASE()).host; const x = (op) => h.execute({ operations: [op] }).results[0].value;
  x({ op: 'replaceStoryBlocks', body: x({ op: 'getBody', document: x({ op: 'getDocument' }).handle }).handle, paragraphs });
  const files = unzipSync(h.save().bytes); const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  let core = strFromU8(files['docProps/core.xml']);
  const set = (tag, val) => { core = core.replace(new RegExp(`(<${tag}[^>]*>)[^<]*(</${tag}>)`), `$1${val}$2`); };
  set('dc:creator', `converted from ${convertedFrom} by the workbench`); set('cp:lastModifiedBy', 'workbench conversion'); set('dcterms:created', now); set('dcterms:modified', now);
  files['docProps/core.xml'] = strToU8(core);
  if (files['docProps/app.xml']) files['docProps/app.xml'] = strToU8(strFromU8(files['docProps/app.xml']).replace(/<TotalTime>\d+<\/TotalTime>/, '<TotalTime>0</TotalTime>'));
  return zipSync(files);
}

export async function importZip({ dav, zipPath, dest, emit = () => {} }) {
  const { bytes } = await dav.get(zipPath);
  const names = [];
  const all = unzipSync(bytes, { filter: (f) => { names.push(f.name); return !f.name.endsWith('/') && /\.(docx|doc|pdf|html?|txt)$/i.test(f.name); } });   // only documents are unpacked; the rest is just counted
  const entries = Object.entries(all).filter(([n, d]) => d.length && !base(n).startsWith('.')).sort(([a], [b]) => a.localeCompare(b));
  const report = { zip: zipPath.split('/').pop(), dest, imported: [], converted: [], skipped: [], students: new Set() };
  await dav.mkcolp(dest); await dav.mkcolp(`${dest}/_originals`);
  const used = new Set();
  for (const [name, data] of entries) {
    const b = base(name); const e = ext(b); const info = parseCanvasName(b); report.students.add(info.key);
    emit('import_progress', { name: b });
    try {
      if (e === '.docx') { await dav.put(`${dest}/${b}`, data); report.imported.push({ file: b, key: info.key, late: info.late, kind: 'docx' }); used.add(b); continue; }
      if (e === '.doc') { report.skipped.push({ file: b, key: info.key, why: 'an old .doc file; save it as .docx first' }); continue; }
      let paras, from;
      if (e === '.pdf') { const r = await pdfText(data, { maxPages: 200 }); paras = linesToParagraphs(r.text); from = 'PDF'; }
      else if (e === '.html' || e === '.htm') { paras = htmlToParagraphs(strFromU8(data)); from = 'HTML'; }
      else { paras = strFromU8(data).split(/\r?\n+/).map((l) => l.trim()).filter(Boolean); from = 'text file'; }
      if (paras.join(' ').split(/\s+/).length < 20) { report.skipped.push({ file: b, key: info.key, why: `almost no readable text in the ${from}` }); continue; }
      const out = `${b.replace(/\.[^.]+$/, '')}.docx`;
      await dav.put(`${dest}/${out}`, paragraphsToDocx(paras, from)); await dav.put(`${dest}/_originals/${b}`, data);
      report.converted.push({ file: out, key: info.key, late: info.late, from, words: paras.join(' ').split(/\s+/).length });
    } catch (err) { report.skipped.push({ file: b, key: info.key, why: String(err.message).slice(0, 100) }); }
  }
  // what was in the zip but is not a document (videos, audio, images): counted by type
  const others = {}; for (const n of names) { const e = ext(n); if (!/^\.(docx|doc|pdf|html?|txt)$/.test(e) && !n.endsWith('/')) others[e || '(none)'] = (others[e || '(none)'] || 0) + 1; }
  report.other_files = others;
  const docKeys = new Set([...report.imported, ...report.converted, ...report.skipped].map((r) => r.key));
  report.no_document = [...new Set(names.filter((n) => !n.endsWith('/') && !/\.(docx|doc|pdf|html?|txt|url)$/i.test(n)).map((n) => studentKey(base(n))).filter((k) => !docKeys.has(k)))];
  const multi = {}; for (const r of [...report.imported, ...report.converted]) multi[r.key] = (multi[r.key] || 0) + 1;
  report.multiple_files = Object.entries(multi).filter(([, n]) => n > 1).map(([k, n]) => `${k} (${n})`);
  report.students = report.students.size;
  const md = [`# Import of ${report.zip}`, '', `Imported ${report.imported.length} Word file(s) unchanged and converted ${report.converted.length} (PDF, HTML or text) into text-only Word files; ${report.skipped.length} skipped.`, '',
    report.converted.length ? '## Converted (text only; formatting and the original file\'s dates are not kept; originals are in _originals)\n' + report.converted.map((r) => `- ${r.file} (from ${r.from}, ${r.words} words)`).join('\n') : '', '',
    report.skipped.length ? '## Skipped\n' + report.skipped.map((r) => `- ${r.file}: ${r.why}`).join('\n') : '', '',
    Object.keys(others).length ? '## Other files in the zip, not imported\n' + Object.entries(others).map(([k, n]) => `- ${n} × ${k}`).join('\n') : '', '',
    report.no_document.length ? '## Students who sent no document (only video, audio or images)\n' + report.no_document.map((x) => `- ${x}`).join('\n') : '', '',
    report.multiple_files.length ? '## Students with more than one file\n' + report.multiple_files.map((x) => `- ${x}`).join('\n') : ''].filter((x) => x !== '').join('\n');
  await dav.put(`${dest}/_import-report.md`, new Uint8Array(Buffer.from(md, 'utf8')));
  audit({ event: 'canvas-import', path: dest, imported: report.imported.length, converted: report.converted.length, skipped: report.skipped.length });
  return report;
}

/** One file added by hand to a folder of papers: .docx is stored unchanged; PDF / HTML / text become a text-only .docx (original kept in _originals).
 *  Never overwrites: an existing name gets " (2)", " (3)" ... Returns { file, converted, from?, words? }. */
export async function addPaper({ dav, folder, name, data }) {
  const b = base(name).replace(/[\0\/\\]/g, '_'); const e = ext(b); if (!b || b.startsWith('.')) throw Object.assign(new Error('bad file name'), { status: 400 });
  if (e === '.doc') throw Object.assign(new Error('an old .doc file; save it as .docx first'), { status: 400 });
  if (!['.docx', '.pdf', '.html', '.htm', '.txt'].includes(e)) throw Object.assign(new Error('add a .docx, .pdf, .html or .txt file'), { status: 400 });
  const have = new Set((await dav.list(folder)).map((k) => k.name.toLowerCase()));
  const free = (stem, x) => { let n = `${stem}${x}`, i = 2; while (have.has(n.toLowerCase())) n = `${stem} (${i++})${x}`; return n; };
  const stem = b.replace(/\.[^.]+$/, '');
  if (e === '.docx') { const file = free(stem, '.docx'); await dav.put(`${folder}/${file}`, data); audit({ event: 'paper-added', path: `${folder}/${file}`, converted: false }); return { file, converted: false }; }
  let paras, from;
  if (e === '.pdf') { const r = await pdfText(data, { maxPages: 200 }); paras = linesToParagraphs(r.text); from = 'PDF'; }
  else if (e === '.txt') { paras = strFromU8(data).split(/\r?\n+/).map((l) => l.trim()).filter(Boolean); from = 'text file'; }
  else { paras = htmlToParagraphs(strFromU8(data)); from = 'HTML'; }
  const words = paras.join(' ').split(/\s+/).filter(Boolean).length;
  if (words < 20) throw Object.assign(new Error(`almost no readable text in the ${from}`), { status: 422 });
  const file = free(stem, '.docx'); await dav.mkcolp(`${folder}/_originals`);
  await dav.put(`${folder}/${file}`, paragraphsToDocx(paras, from)); await dav.put(`${folder}/_originals/${b}`, data);
  audit({ event: 'paper-added', path: `${folder}/${file}`, converted: true, from });
  return { file, converted: true, from, words };
}
