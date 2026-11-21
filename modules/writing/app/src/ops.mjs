// High-level, model-friendly document operations over a DocSession. Paragraphs are addressed by a 1-based
// index in document order (table-cell paragraphs included) and always carry their text so a model can verify.
// Note: insertComment / replyToComment / setCommentResolved are "solitary" in the host: one per batch.
import { audit } from './session.mjs';

export const KINDS = ['point', 'question', 'concern', 'needs-source', 'checked', 'summary'];
const label = (k) => ({ 'needs-source': 'Needs source' })[k] ?? k[0].toUpperCase() + k.slice(1);

function ctx(s) {
  const doc = s.run([{ op: 'getDocument' }])[0].handle;
  const body = s.run([{ op: 'getBody', document: doc }])[0].handle;
  return { doc, body };
}

export function paragraphs(s) {
  const { body } = ctx(s);
  const handles = s.run([{ op: 'getParagraphs', body }])[0].handles;
  const texts = s.run(handles.map((h) => ({ op: 'getText', target: h })));
  const styles = s.run(handles.map((h) => ({ op: 'getStyle', span: { start: { paragraph: h, offset: 0 }, end: { paragraph: h, offset: 0 } } })));
  return handles.map((h, k) => ({ i: k + 1, ref: h.ref, h, style: styles[k]?.name ?? '', text: texts[k]?.text ?? '' }));
}

export function outline(s) {
  return paragraphs(s).filter((p) => /^heading/i.test(p.style)).map((p) => ({ i: p.i, level: Number((p.style.match(/\d+/) || [1])[0]), text: p.text }));
}

export function read(s, from = 1, to = Infinity) {
  return paragraphs(s).filter((p) => p.i >= from && p.i <= to).map(({ i, style, text }) => ({ i, style, text }));
}

export function search(s, text, { max = 20 } = {}) {
  const { body } = ctx(s);
  const spans = s.run([{ op: 'search', scope: { body }, text }])[0].spans;
  const idx = new Map(paragraphs(s).map((p) => [p.ref, p]));
  return spans.slice(0, max).map((sp, n) => {
    const p = idx.get(sp.start.paragraph.ref);
    return { match: n + 1, paragraph: p?.i, style: p?.style, text: p?.text.slice(0, 200) };
  });
}

/** notes: [{ anchor_text, paragraph?, occurrence?, kind, text }]. Each is verified to land on the quoted text. */
export function addNotes(s, notes, author) {
  const { body } = ctx(s);
  const idx = new Map(paragraphs(s).map((p) => [p.ref, p]));
  const out = [];
  for (const n of notes) {
    const kind = KINDS.includes(n.kind) ? n.kind : 'point';
    const hits = s.run([{ op: 'search', scope: { body }, text: n.anchor_text }])[0].spans
      .map((sp) => ({ sp, p: idx.get(sp.start.paragraph.ref) }))
      .filter((h) => !n.paragraph || h.p?.i === n.paragraph);
    if (!hits.length) { out.push({ ok: false, anchor_text: n.anchor_text, error: 'anchor text not found' + (n.paragraph ? ` in paragraph ${n.paragraph}` : '') }); continue; }
    if (hits.length > 1 && !n.occurrence && !n.paragraph) {
      out.push({ ok: false, anchor_text: n.anchor_text, error: `ambiguous: ${hits.length} matches (search is case-insensitive); pass paragraph or occurrence`, candidates: hits.slice(0, 6).map((h) => ({ paragraph: h.p?.i, text: h.p?.text.slice(0, 100) })) });
      continue;
    }
    const hit = hits[(n.occurrence || 1) - 1];
    if (!hit) { out.push({ ok: false, anchor_text: n.anchor_text, error: `occurrence ${n.occurrence} does not exist` }); continue; }
    s.run([{ op: 'insertComment', span: hit.sp, text: `${label(kind)}: ${n.text}`, author }]);
    out.push({ ok: true, kind, paragraph: hit.p?.i, anchor_text: n.anchor_text });
  }
  audit({ event: 'notes', path: s.path, author, requested: notes.length, created: out.filter((o) => o.ok).length });
  return out;
}

/** Search that never throws on the host's limits: text over ~256 characters is refused, so look for its first 240 instead; a refusal means "no match". */
export function searchSpans(s, body, text) {
  const t = String(text || '').slice(0, 240); if (!t.trim()) return [];
  try { return s.run([{ op: 'search', scope: { body }, text: t }])[0].spans; } catch { return []; }
}

export function listComments(s) {
  const { body } = ctx(s);
  const hs = s.run([{ op: 'getComments', scope: { body } }])[0].handles;
  const idx = new Map(paragraphs(s).map((p) => [p.ref, p]));
  return hs.map((c, k) => {
    const g = (op) => s.run([{ op, comment: c }])[0];
    const range = g('getCommentRange').span;
    const anchorText = s.run([{ op: 'getSpanText', span: range }])[0].text;
    const hitParas = searchSpans(s, body, anchorText).map((sp) => idx.get(sp.start.paragraph.ref)?.i);
    const occ = Math.max(0, hitParas.indexOf(idx.get(range.start.paragraph.ref)?.i));
    return {
      occ,
      id: k + 1, author: g('getCommentAuthor').text, date: g('getCommentDate').text, text: g('getCommentText').text,
      resolved: g('getCommentResolved').value, paragraph: idx.get(range.start.paragraph.ref)?.i,
      anchor: anchorText,
      replies: g('getCommentReplies').handles.length,
      replyDetails: g('getCommentReplies').handles.map((h) => ({
        author: s.run([{ op: 'getCommentAuthor', comment: h }])[0].text,
        text: s.run([{ op: 'getCommentText', comment: h }])[0].text,
      })), _h: c,
    };
  });
}

export function reply(s, id, text, author) {
  const c = listComments(s).find((x) => x.id === id);
  if (!c) throw new Error(`no comment ${id}`);
  s.run([{ op: 'replyToComment', comment: c._h, text, author }]);
  audit({ event: 'reply', path: s.path, author, comment: id });
}

export function resolve(s, id, resolved = true) {
  const c = listComments(s).find((x) => x.id === id);
  if (!c) throw new Error(`no comment ${id}`);
  s.run([{ op: 'setCommentResolved', comment: c._h, resolved }]);
}

export function listRevisions(s) {
  const { body } = ctx(s);
  const hs = s.run([{ op: 'getRevisions', scope: { body } }])[0].handles;
  const idx = new Map(paragraphs(s).map((p) => [p.ref, p]));
  return hs.map((r, k) => {
    const g = (op) => s.run([{ op, revision: r }])[0];
    const range = g('getRevisionRange').span;
    return {
      id: k + 1, type: g('getRevisionType').text, author: g('getRevisionAuthor').text, date: g('getRevisionDate').text,
      paragraph: idx.get(range.start.paragraph.ref)?.i, ptext: (idx.get(range.start.paragraph.ref)?.text || '').replace(/\s+/g, ' ').slice(0, 60), text: s.run([{ op: 'getSpanText', span: range }])[0].text, _h: r,
    };
  });
}

/** Human-only (exposed on the UI API, never as an MCP tool). */
export function decideRevision(s, id, accept) {
  const r = listRevisions(s).find((x) => x.id === id);
  if (!r) throw new Error(`no revision ${id}`);
  s.run([{ op: accept ? 'acceptRevision' : 'rejectRevision', revision: r._h }]);
}

// ---- Suggest and Draft modes -------------------------------------------------------------------------
function resolveAnchor(s, n) {
  const { body } = ctx(s);
  const idx = new Map(paragraphs(s).map((p) => [p.ref, p]));
  const hits = s.run([{ op: 'search', scope: { body }, text: n.anchor_text }])[0].spans
    .map((sp) => ({ sp, p: idx.get(sp.start.paragraph.ref) }))
    .filter((h) => !n.paragraph || h.p?.i === n.paragraph);
  if (!hits.length) return { error: 'anchor text not found' + (n.paragraph ? ` in paragraph ${n.paragraph}` : '') };
  if (hits.length > 1 && !n.occurrence && !n.paragraph) return { error: `ambiguous: ${hits.length} matches; pass paragraph or occurrence`, candidates: hits.slice(0, 6).map((h) => ({ paragraph: h.p?.i, text: h.p?.text.slice(0, 100) })) };
  const hit = hits[(n.occurrence || 1) - 1];
  return hit ? { hit } : { error: `occurrence ${n.occurrence} does not exist` };
}

/** items: [{ anchor_text, paragraph?, occurrence?, action: replace|delete|insert_before|insert_after, new_text?, reason }] */
export function suggest(s, items, author) {
  const out = [];
  for (const it of items) {
    if (it.action !== 'delete' && !it.new_text) { out.push({ ok: false, anchor_text: it.anchor_text, error: 'new_text is required for this action' }); continue; }
    if (/[\r\n]/.test(it.new_text || '')) { out.push({ ok: false, anchor_text: it.anchor_text, error: 'new_text must be one line (use doc_draft for new paragraphs)' }); continue; }
    let r = resolveAnchor(s, it);
    if (r.error) { out.push({ ok: false, anchor_text: it.anchor_text, ...r }); continue; }
    // the reason goes in first as a margin note on the original text, so the human sees why next to the change
    s.run([{ op: 'insertComment', span: r.hit.sp, text: `Suggestion: ${it.reason}`, author }]);
    r = resolveAnchor(s, it);
    const span = r.hit.sp;
    const op = it.action === 'delete' ? { op: 'proposeDeletion', span, author }
      : it.action === 'replace' ? { op: 'proposeReplacement', span, text: it.new_text, author }
      : { op: 'proposeInsertion', span, text: it.new_text, where: it.action === 'insert_before' ? 'Before' : 'After', author };
    s.run([op]);
    out.push({ ok: true, action: it.action, paragraph: r.hit.p?.i, anchor_text: it.anchor_text });
  }
  audit({ event: 'suggestions', path: s.path, author, requested: items.length, created: out.filter((x) => x.ok).length });
  return out;
}

/** Draft mode: new paragraphs after paragraph `after_paragraph`, recorded as tracked insertions by the author. */
export function draft(s, afterParagraph, texts, author) {
  const ps = paragraphs(s);
  const at = ps.find((p) => p.i === afterParagraph);
  if (!at) throw new Error(`no paragraph ${afterParagraph}`);
  s.run([{ op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author }]);
  try {
    let anchor = at.h;
    for (const t of texts) anchor = s.run([{ op: 'insertParagraph', anchor: { paragraph: anchor }, where: 'after', text: t }])[0].handle;
  } finally { s.run([{ op: 'setChangeTrackingMode', mode: 'Off' }]); }
  audit({ event: 'draft', path: s.path, author, after: afterParagraph, paragraphs: texts.length });
  return { inserted_after: afterParagraph, paragraphs: texts.length };
}

/** Human-only: accept/reject by id list resolved up front (ids are positions and shift after each decision). */
export function decideRevisions(s, ids, accept) {
  const all = listRevisions(s);
  const hs = ids.map((id) => { const r = all.find((x) => x.id === id); if (!r) throw new Error(`no revision ${id}`); return r._h; });
  for (const h of hs) s.run([{ op: accept ? 'acceptRevision' : 'rejectRevision', revision: h }]);
}

// ---- sections (for outline documents) --------------------------------------------------------------
export function sections(s) {
  const ps = paragraphs(s);
  const heads = ps.filter((p) => /^heading/i.test(p.style)).map((p) => ({ i: p.i, level: Number((p.style.match(/\d+/) || [1])[0]), text: p.text.trim() }));
  heads.forEach((h, k) => { const nxt = heads.slice(k + 1).find((x) => x.level <= h.level); h.end = nxt ? nxt.i - 1 : ps.length; });
  return { ps, heads };
}
export function findSection(heads, q) {
  const s = String(q).trim().toLowerCase();
  return heads.find((h) => h.text.toLowerCase() === s) || heads.find((h) => h.text.toLowerCase().startsWith(s + '.') || h.text.toLowerCase().startsWith(s + ' ')) || heads.find((h) => h.text.toLowerCase().includes(s));
}

/** Expert comments: delete any earlier ones by the same expert (so a re-run replaces, never piles up), then add the new ones anchored to their quotes. */
export function placeExpertComments(s, issues) {
  const authors = new Set(issues.map((x) => x.author));
  for (const c of listComments(s)) if (authors.has(c.author)) s.run([{ op: 'deleteComment', comment: c._h }]);
  const { body } = ctx(s); const idx = new Map(paragraphs(s).map((p) => [p.ref, p])); let placed = 0; const missed = [];
  for (const it of issues) {
    const hit = searchSpans(s, body, it.quote).find((sp) => idx.get(sp.start.paragraph.ref)?.i === it.paragraph);
    if (!hit) { missed.push(it); continue; }
    s.run([{ op: 'insertComment', span: hit, text: `${it.label}: ${it.comment}`, author: it.author }]); placed++;
  }
  return { placed, missed: missed.length };
}
