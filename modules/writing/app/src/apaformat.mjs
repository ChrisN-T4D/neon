// APA 7 document formatting, read straight from the .docx (no model): font and size, line spacing, margins, paragraph indents,
// reference-list hanging indents and italics. The text-only APA expert cannot see any of this. Comments only, never points.
// Rules of restraint: a check fires only when most of the body deviates, anything that cannot be resolved with certainty
// (theme fonts, odd styles) is skipped rather than guessed, and title page / running head are NOT checked (short papers).
import { unzipSync, strFromU8 } from 'fflate';

const FONTS = { 'times new roman': 12, calibri: 11, arial: 11, georgia: 11, 'lucida sans unicode': 10, 'computer modern': 10 };   // APA 7 accepted font/size pairs
const attr = (xml, tag, a) => { const m = new RegExp(`<${tag}\\b[^>]*?\\b${a}="([^"]*)"`).exec(xml || ''); return m ? m[1] : null; };
const unesc = (t) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

function readParts(bytes) {
  const z = unzipSync(bytes); const get = (n) => (z[n] ? strFromU8(z[n]) : '');
  return { doc: get('word/document.xml'), styles: get('word/styles.xml'), theme: get('word/theme/theme1.xml') };
}

function themeFonts(theme) {
  const minor = /<a:minorFont>\s*<a:latin typeface="([^"]*)"/.exec(theme)?.[1]; const major = /<a:majorFont>\s*<a:latin typeface="([^"]*)"/.exec(theme)?.[1];
  return { minor, major };
}

function styleMap(styles) {
  const map = {}; for (const m of styles.matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) map[m[1]] = { xml: m[2], basedOn: attr(m[2], 'w:basedOn', 'w:val') };
  const dd = /<w:docDefaults>([\s\S]*?)<\/w:docDefaults>/.exec(styles)?.[1] || '';
  const normal = Object.entries(map).find(([, v]) => /<w:name w:val="Normal"/.test(v.xml));
  return { map, dd, normalId: normal ? normal[0] : 'Normal' };
}

/** First value found walking: the element itself, its style chain, Normal, then document defaults. */
function resolveProp(own, styleId, S, pick) {
  let v = pick(own); if (v != null) return v;
  const seen = new Set(); let id = styleId || S.normalId;
  while (id && !seen.has(id) && S.map[id]) { seen.add(id); v = pick(S.map[id].xml); if (v != null) return v; id = S.map[id].basedOn || (id !== S.normalId ? S.normalId : null); }
  return pick(S.dd);
}

function paragraphsOf(doc, S, theme) {
  const out = []; const tf = themeFonts(theme);
  for (const m of doc.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const x = m[1]; const text = unesc([...x.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((t) => t[1]).join('')).replace(/\s+/g, ' ').trim(); if (!text) continue;
    const pPr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(x)?.[1] || ''; const styleId = attr(pPr, 'w:pStyle', 'w:val');
    const runs = [...x.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)].map((r) => ({ rPr: /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(r[1])?.[1] || '', text: [...r[1].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((t) => t[1]).join('') })).filter((r) => r.text.trim());
    const r0 = runs[0]?.rPr || '';
    const fontPick = (xml) => { const f = /<w:rFonts\b([^>]*)\/?>/.exec(xml || ''); if (!f) return null; const a = /w:ascii="([^"]*)"/.exec(f[1])?.[1]; if (a) return a; const th = /w:asciiTheme="([^"]*)"/.exec(f[1])?.[1]; if (th) return /minor/i.test(th) ? (tf.minor || '?') : (tf.major || '?'); return null; };
    const sizePick = (xml) => { const v = attr((/<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(xml || '') || [, xml || ''])[1], 'w:sz', 'w:val'); return v ? Number(v) / 2 : null; };
    const font = resolveProp(r0, styleId, S, fontPick); const size = resolveProp(r0, styleId, S, sizePick);
    const lineVal = resolveProp(pPr, styleId, S, (xml) => { const v = attr(xml, 'w:spacing', 'w:line'); return v ? Number(v) : null; });
    const rule = resolveProp(pPr, styleId, S, (xml) => attr(xml, 'w:spacing', 'w:lineRule'));
    const firstLine = resolveProp(pPr, styleId, S, (xml) => { const v = attr(xml, 'w:ind', 'w:firstLine'); return v ? Number(v) : null; });
    const hanging = resolveProp(pPr, styleId, S, (xml) => { const v = attr(xml, 'w:ind', 'w:hanging'); return v ? Number(v) : null; });
    const italic = runs.some((r) => /<w:i\b(?![a-zA-Z])(?![^>]*w:val="(?:0|false)")/.test(r.rPr));
    out.push({ text, words: text.split(/\s+/).length, font, size, line: lineVal, rule: rule || 'auto', firstLine, hanging, italic, style: styleId });
  }
  return out;
}

const first = (a, k) => { const c = {}; for (const p of a) { const v = p[k]; if (v == null) continue; c[v] = (c[v] || 0) + p.words; } const e = Object.entries(c).sort((x, y) => y[1] - x[1])[0]; const tot = Object.values(c).reduce((s, n) => s + n, 0); return e ? { value: e[0], share: e[1] / tot } : null; };
const head = (t, n = 8) => t.split(/\s+/).slice(0, n).join(' ');

/** Returns issues in the same shape the other experts use. `paras` = [{ i, text }] from the open document (used to anchor each comment). */
export function apaFormatIssues(bytes, paras) {
  let parts; try { parts = readParts(bytes); } catch { return { issues: [], skipped: 'unreadable' }; }
  if (!parts.doc) return { issues: [], skipped: 'no document.xml' };
  const S = styleMap(parts.styles); const all = paragraphsOf(parts.doc, S, parts.theme);
  const refAt = all.findIndex((p) => /^(references?|bibliography|works cited|reference list)$/i.test(p.text.replace(/[:.]$/, '')));
  const body = (refAt >= 0 ? all.slice(0, refAt) : all).filter((p) => p.words >= 15); const refs = refAt >= 0 ? all.slice(refAt + 1).filter((p) => p.words >= 6) : [];
  const issues = []; if (!body.length) return { issues, skipped: 'no body paragraphs' };
  const anchorFor = (p) => { const q = head(p.text); const hit = paras.find((x) => x.text.replace(/\s+/g, ' ').trim().startsWith(q)); return hit ? { paragraph: hit.i, quote: q } : null; };
  const add = (p, comment) => { const a = anchorFor(p); if (a) issues.push({ expert: 'apa', label: 'APA', author: 'APA expert (format check)', ...a, comment, severity: 'minor' }); };
  const firstBody = body[0];

  // font + size
  const f = first(body, 'font'), z = first(body, 'size');
  if (f && z && f.share >= 0.6 && z.share >= 0.6 && f.value !== '?') {
    const want = FONTS[f.value.toLowerCase()]; const size = Number(z.value);
    if (want == null) add(firstBody, `This paper is set in ${f.value} ${size} pt. APA 7 accepts Times New Roman 12, Calibri 11, Arial 11, Georgia 11, Lucida Sans Unicode 10 or Computer Modern 10. If you are not told otherwise, switch to one of these and use it throughout.`);
    else if (want !== size) add(firstBody, `APA 7 sets ${f.value} at ${want} pt, and this paper uses ${size} pt. Change the body text to ${want} pt.`);
  }
  // line spacing: double = 480 with the "auto" rule
  const ls = first(body.filter((p) => p.line != null || true), 'line');
  const dbl = body.reduce((s, p) => s + ((p.line != null && p.line >= 460 && p.line <= 500 && p.rule === 'auto') ? p.words : 0), 0) / body.reduce((s, p) => s + p.words, 0);
  if (dbl < 0.4) add(firstBody, `APA 7 asks for double spacing throughout. Most of this paper is ${ls && ls.value ? `spaced at ${(Number(ls.value) / 240).toFixed(2).replace(/\.00$/, '')}` : 'single-spaced'}. Select all text and set line spacing to 2.0 with no extra space before or after paragraphs.`);
  // first-line indent of 0.5 in (720 twips) on body paragraphs
  const ind = body.reduce((s, p) => s + ((p.firstLine != null && p.firstLine >= 600 && p.firstLine <= 800) ? p.words : 0), 0) / body.reduce((s, p) => s + p.words, 0);
  if (ind < 0.4 && body.length >= 3) add(firstBody, 'APA 7 indents the first line of each paragraph 0.5 inch. Most paragraphs here start at the left margin; use the paragraph setting "First line: 0.5 in" instead of tabs or spaces.');
  // margins
  const mar = /<w:pgMar\b([^>]*)\/?>/.exec(parts.doc); if (mar) {
    const g = (k) => Number(new RegExp(`w:${k}="(-?\\d+)"`).exec(mar[1])?.[1]); const bad = ['top', 'bottom', 'left', 'right'].filter((k) => { const v = g(k); return Number.isFinite(v) && Math.abs(v - 1440) > 144; });
    if (bad.length) add(firstBody, `APA 7 uses 1-inch margins on all sides. The ${bad.join(', ')} margin${bad.length > 1 ? 's differ' : ' differs'} from that (Layout > Margins > Normal).`);
  }
  // reference list: hanging indent 0.5 in, and italics for titles/journals
  if (refs.length >= 2) {
    const hang = refs.filter((p) => p.hanging != null && p.hanging >= 600 && p.hanging <= 800).length / refs.length;
    if (hang < 0.5) add(refs[0], 'APA 7 reference entries use a hanging indent of 0.5 inch (first line at the margin, later lines indented). Select the reference list and set Paragraph > Special > Hanging 0.5 in.');
    if (!refs.some((p) => p.italic)) add(refs[0], 'None of the reference entries has italics. In APA 7 the title of a book or report, or the journal name and volume number for an article, is italicized.');
  }
  return { issues, skipped: null, measured: { font: f, size: z, double_share: Math.round(dbl * 100), indent_share: Math.round(ind * 100) } };
}
