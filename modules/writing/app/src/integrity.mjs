// Integrity notes: specific passages and facts that deserve a human look, each with a plain comment. No score, no verdict. All local.
//   - copied wording shared with other papers in the class (a local stand-in for Turnitin's repository of other papers)
//   - pasted-in text: passages whose font or size differs from the rest of the paper
//   - document facts: author, last saved by, created/saved times, editing time, revision count, application
//   - claims "attributed to research" with no source named
import { unzipSync, strFromU8 } from 'fflate';
import { ownText } from './style.mjs';

const NORMW = (s) => (String(s || '').toLowerCase().match(/[a-z0-9]+(?:'[a-z]+)?/g) || []);
const xmlText = (x) => (x.match(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const attr = (x, tag, a) => { const m = x.match(new RegExp(`<${tag}\\b[^>]*\\b${a}="([^"]*)"`)); return m ? m[1] : null; };

/** Facts from the .docx package itself. */
export function docFacts(bytes) {
  const z = unzipSync(new Uint8Array(bytes), { filter: (f) => /^(docProps\/(core|app)\.xml|word\/(document|comments)\.xml)$/.test(f.name) });
  const get = (n) => (z[n] ? strFromU8(z[n]) : '');
  const core = get('docProps/core.xml'), app = get('docProps/app.xml'), doc = get('word/document.xml');
  const tag = (x, t) => { const m = x.match(new RegExp(`<${t}[^>]*>([^<]*)</${t}>`)); return m ? m[1].trim() : null; };
  const f = {
    author: tag(core, 'dc:creator'), last_saved_by: tag(core, 'cp:lastModifiedBy'), created: tag(core, 'dcterms:created'), modified: tag(core, 'dcterms:modified'), revision: Number(tag(core, 'cp:revision')) || null,
    editing_minutes: tag(app, 'TotalTime') != null ? Number(tag(app, 'TotalTime')) : null, application: tag(app, 'Application'), words_reported: Number(tag(app, 'Words')) || null,
    tracked_changes: (doc.match(/<w:(?:ins|del) /g) || []).length, comments: z['word/comments.xml'] ? (get('word/comments.xml').match(/<w:comment /g) || []).length : 0, hidden_text: /<w:vanish\b/.test(doc),
  };
  // per-paragraph formatting, to spot passages whose font or size differs from the rest (pasted text usually carries its own)
  const paras = [];
  for (const p of doc.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []) {
    const text = xmlText(p); const wc = NORMW(text).length; if (!wc) continue;
    const style = attr(p, 'w:pStyle', 'w:val') || '';
    const runs = (p.match(/<w:r[ >][\s\S]*?<\/w:r>/g) || []).map((r) => ({ n: NORMW(xmlText(r)).length, font: attr(r, 'w:rFonts', 'w:ascii') || attr(r, 'w:rFonts', 'w:hAnsi'), size: attr(r, 'w:sz', 'w:val') })).filter((r) => r.n);
    const by = (k) => { const m = new Map(); for (const r of runs) m.set(r[k] ?? 'default', (m.get(r[k] ?? 'default') || 0) + r.n); return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'default'; };
    paras.push({ text, words: wc, heading: /heading|title/i.test(style), font: by('font'), size: by('size') });
  }
  const body = paras.filter((p) => !p.heading && p.words >= 12);
  const major = (k) => { const m = new Map(); for (const p of body) m.set(p[k], (m.get(p[k]) || 0) + p.words); return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'default'; };
  f.major_font = major('font'); f.major_size = major('size'); f.words_counted = body.reduce((s, p) => s + p.words, 0);
  f.format_outliers = body.filter((p) => p.words >= 30 && (p.font !== f.major_font || p.size !== f.major_size)).map((p) => ({ text: p.text, words: p.words, font: p.font, size: p.size ? Number(p.size) / 2 : null }));
  return f;
}

/** Runs of words this paper shares with another paper. k-word shingles; a run needs >= minWords. Phrases that are common to many papers or taken from the assignment are ignored. */
const chunkText = (t, size = 140) => { const out = []; let cur = ''; for (const w of String(t).split(/\s+/)) { if (cur && (cur + ' ' + w).length > size) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; } if (cur) out.push(cur); return out; };
export function peerMatches(paperRaw, others, { k = 8, minWords = 14, commonShare = 0.25, assignment = '' } = {}) {
  const own = ownText(paperRaw); const mine = NORMW(own); if (mine.length < k) return [];
  const spans = [...own.matchAll(/[A-Za-z0-9]+(?:'[A-Za-z]+)?/g)].map((m) => [m.index, m.index + m[0].length]);   // where each word sits in the original text
  const sh = (w) => { const out = []; for (let i = 0; i + k <= w.length; i++) out.push(w.slice(i, i + k).join(' ')); return out; };
  const skip = new Set(sh(NORMW(assignment)));
  const index = new Map(); const sets = others.map((o) => { const w = NORMW(ownText(o.text)); const s = new Set(sh(w)); for (const x of s) { if (!index.has(x)) index.set(x, []); index.get(x).push(o.key); } return { o, w }; });
  const total = others.length + 1; const myShingles = sh(mine);
  const common = (x) => { const n = index.get(x)?.length || 0; return n >= 4 && n / total > commonShare; };   // many papers share it: a stock phrase, not copying
  const out = [];
  for (const { o } of sets) {
    let i = 0;
    while (i < myShingles.length) {
      const hit = (j) => !skip.has(myShingles[j]) && !common(myShingles[j]) && index.get(myShingles[j])?.includes(o.key);
      if (!hit(i)) { i++; continue; }
      let j = i; while (j + 1 < myShingles.length && hit(j + 1)) j++;
      const len = j - i + k; if (len >= minWords) { const original = own.slice(spans[i][0], spans[i + len - 1][1]); out.push({ other: o.key, file: o.name, folder: o.folder, start: i, words: len, text: original, chunks: chunkText(original) }); }
      i = j + 1;
    }
  }
  return out.sort((a, b) => b.words - a.words);
}

const VAGUE = /\b(research (?:has )?(?:shown|shows|proven|proves|suggests|indicates)|studies (?:have )?(?:shown|show|found|prove|demonstrate)|experts (?:say|agree|believe)|scientists (?:say|agree|believe)|it is (?:well|widely|commonly) (?:known|accepted|believed)|many (?:people|researchers|experts|scholars) (?:believe|agree|think|argue))\b/i;
export function vagueClaims(raw) {
  const out = [];
  for (const s of String(raw || '').split(/(?<=[.!?])\s+/)) { const m = s.match(VAGUE); if (m && !/\b(?:19|20)\d{2}[a-z]?\b/.test(s)) out.push({ text: s.trim().slice(0, 220), phrase: m[0] }); }
  return out;
}

/** Everything above as one list of numbered notes, in the order a reader meets the categories. */
export function buildNotes({ paperText, docBytes, others = [], assignment = '', refs = null, phrases = [], sourceHits = [] }) {
  const notes = []; const add = (n) => notes.push({ id: notes.length + 1, ...n });
  const facts = docBytes ? docFacts(docBytes) : null;
  for (const m of peerMatches(paperText, others, { assignment }).slice(0, 12)) add({ category: 'peer_match', title: `Same wording as the paper by "${m.other}"`, comment: `${m.words} words in a row also appear in ${m.file}${m.folder ? ` (${m.folder})` : ''}. Shared wording between two students' papers is worth a conversation; it can also come from a common source both quoted or from the assignment.`, anchor: m.chunks[0], chunks: m.chunks, words: m.words, other: m.other });
  for (const m of sourceHits.slice(0, 12)) add({ category: 'source_match', title: `Same wording as ${m.source}${m.page ? `, page ${m.page}` : m.approx_page ? `, around page ${m.approx_page}` : ''}`, comment: `${m.words} words in a row also appear in this source${[...new Set(m.also_in || [])].filter((x) => x !== m.source).length ? ` (also in ${[...new Set(m.also_in)].filter((x) => x !== m.source).join(', ')})` : ''}. If the student was quoting it, it would normally be in quotation marks with a citation.`, anchor: m.chunks[0], chunks: m.chunks, words: m.words, source: m.source });
  if (facts) {
    for (const o of facts.format_outliers.slice(0, 8)) add({ category: 'paste_format', title: 'Formatting differs from the rest of the paper', comment: `This ${o.words}-word passage is in ${o.font === 'default' ? 'the default font' : o.font}${o.size ? ` at ${o.size} pt` : ''}; the rest of the paper is in ${facts.major_font === 'default' ? 'the default font' : facts.major_font}${facts.major_size && facts.major_size !== 'default' ? ` at ${Number(facts.major_size) / 2} pt` : ''}. Text pasted in from elsewhere often keeps its own formatting. Quoted blocks and edited sections can also look like this.`, anchor: chunkText(o.text)[0], chunks: chunkText(o.text), words: o.words });
    const created = facts.created && Date.parse(facts.created), mod = facts.modified && Date.parse(facts.modified), words = facts.words_counted;
    if (created && mod && words >= 600 && (mod - created) / 60000 < 20) add({ category: 'document', title: 'Created and last saved within minutes', comment: `The file was created ${new Date(created).toLocaleString()} and last saved ${new Date(mod).toLocaleString()}, ${Math.round((mod - created) / 60000)} minute(s) apart, for about ${words} words. That is possible when text is written elsewhere and pasted in, or when a file is converted or re-saved.`, anchor: null });
    if (facts.editing_minutes && words >= 600 && facts.editing_minutes < words / 100) add({ category: 'document', title: 'Very little recorded editing time', comment: `Word recorded ${facts.editing_minutes} minute(s) of editing for about ${words} words, faster than anyone can type. Editing time only counts while the file is open in Word; some tools do not record it at all.`, anchor: null });
    if (facts.hidden_text) add({ category: 'document', title: 'Hidden text in the document', comment: 'The file contains text marked as hidden. It is not visible on the page.', anchor: null });
  }
  for (const v of vagueClaims(ownText(paperText)).slice(0, 8)) add({ category: 'vague_claim', title: 'A claim attributed to research, with no source named', comment: `"${v.phrase}" is stated without a citation. A grader would normally ask which research.`, anchor: v.text.slice(0, 90) });
  if (refs?.found) {
    for (const r of refs.references.filter((x) => x.status === 'not_found').slice(0, 10)) add({ category: 'reference', title: 'Reference not found', comment: `Could not be found on Crossref or OpenAlex${r.closest ? `; the closest real work is "${r.closest.title}"` : ''}. Books, chapters and very new work are often missing from these indexes, so check by hand.`, anchor: r.text.slice(0, 90) });
    for (const c of refs.intext.filter((x) => !x.in_references).slice(0, 10)) add({ category: 'reference', title: 'Cited in the text, missing from the reference list', comment: `${c.cite} is cited but has no entry in the reference list.`, anchor: c.needle || c.cite });
  }
  const ph = phrases.slice(0, 40);
  if (ph.length) add({ category: 'wording', title: 'Wording patterns that often appear in machine-written text', comment: `This paper uses ${ph.length} phrase(s) from a list of such patterns (${[...new Set(ph.map((p) => p.phrase))].slice(0, 8).join(', ')}). Polished human writing uses these too; this is a prompt to read those sentences closely, not a finding.`, anchors: ph.map((p) => p.phrase), anchor: null });
  return { facts, notes, count: notes.length };
}
