// What the student gets: (1) a score-and-reasons document, (2) a copy of their paper whose margin comments carry the
// instructor's name instead of "Grader (local model)". Built only from the user's DECISIONS: rejected deductions disappear,
// overruled scores show his reason, resolved expert comments (ones he dismissed) are left out. The original is never touched.
import { createServerAutomationHost } from '@docx-editor.dev/core/automation';
import { readFileSync } from 'node:fs';
import { DocSession } from './session.mjs';
import * as ops from './ops.mjs';
const BASE = new URL('../base/style-base.docx', import.meta.url);
const num = (n) => String(Math.round(n * 100) / 100);
const AGENT = /^(Grader|Grammar expert|APA expert|Clear-writing expert|Analysis expert|Expert review)/;

export const finalPoints = (c) => (c.override ? Number(c.override.points) : c.decision === 'rejected' ? c.max : c.points);
const lost = (c) => c.max - finalPoints(c) > 0.001;

export function reportParagraphs(rec, { instructor = 'Instructor', commentCount = 0 } = {}) {
  const total = rec.criteria.reduce((s, c) => s + finalPoints(c), 0);
  const P = [{ t: 'Assignment Feedback and Score', h: 1 }, { t: `Score: ${num(total)} / ${num(rec.max_points)}`, b: true }, { t: `Feedback from ${instructor}`, i: true }, { t: 'How your score was determined', h: 2 }];
  rec.criteria.forEach((c, i) => {
    const fp = finalPoints(c);
    P.push({ t: `${i + 1}. ${c.criterion}: ${num(fp)} / ${num(c.max)}`, b: true });
    if (c.override) P.push({ t: c.override.reason ? c.override.reason : (c.comment || '') });
    else if (c.decision === 'rejected') P.push({ t: c.credit ? `${c.credit.comment}${c.credit.next_step ? ` Next step: ${c.credit.next_step}` : ''}` : 'Full credit for this criterion.' });
    else P.push({ t: `${lost(c) ? `Points deducted: ${num(c.max - fp)}. ` : ''}${c.comment || ''}${c.next_step ? ` Next step: ${c.next_step}` : ''}`.trim() });
    if (!c.override) {
      if (c.quote && c.anchored) P.push({ t: `From your paper: “${c.quote.slice(0, 200)}”`, i: true });
      for (const ev of c.evidence || []) P.push({ t: `Also: “${ev.quote.slice(0, 200)}” ${ev.note}`, i: true });
    }
  });
  if (rec.comments_to_student || rec.necessary_revisions?.length || rec.other_revisions?.length) {
    P.push({ t: 'Summary and next steps', h: 2 });
    if (rec.comments_to_student) P.push({ t: rec.comments_to_student });
    if (rec.necessary_revisions?.length) { P.push({ t: 'Needs attention:', b: true }); rec.necessary_revisions.forEach((x) => P.push({ t: `• ${x}` })); }
    if (rec.other_revisions?.length) { P.push({ t: 'To strengthen your work:', b: true }); rec.other_revisions.forEach((x) => P.push({ t: `• ${x}` })); }
  }
  if (commentCount) P.push({ t: `Your returned paper has ${commentCount} margin comment${commentCount === 1 ? '' : 's'} on specific passages (content, grammar, APA style and clear writing). Open it in Word or Google Docs and show the comments pane.`, i: true });
  return P;
}

export function buildReportDocx(rec, opts) {
  const host = createServerAutomationHost(new Uint8Array(readFileSync(BASE))).host;
  const x = (op) => host.execute({ operations: [op] }).results[0].value;
  const P = reportParagraphs(rec, opts);
  x({ op: 'replaceStoryBlocks', body: x({ op: 'getBody', document: x({ op: 'getDocument' }).handle }).handle, paragraphs: P.map((p) => p.t) });
  // light formatting; best-effort so a missing style never blocks the export
  try {
    const body = x({ op: 'getBody', document: x({ op: 'getDocument' }).handle }).handle; const hs = x({ op: 'getParagraphs', body }).handles;
    hs.forEach((h, k) => { const p = P[k]; if (!p) return; const span = { start: { paragraph: h, offset: 0 }, end: { paragraph: h, offset: p.t.length } };
      try { if (p.h) host.execute({ operations: [{ op: 'setFont', span, font: { bold: true, size: p.h === 1 ? 18 : 14 } }] }); else if (p.b) host.execute({ operations: [{ op: 'setFont', span, font: { bold: true } }] }); } catch { /* ignore */ } });
  } catch { /* ignore */ }
  return host.save().bytes;
}

/** Copy of the paper with every grader/expert comment re-authored as the instructor. */
export async function makeCommentedCopy({ dav, path, outPath, rec, instructor }) {
  const { bytes } = await dav.get(path);
  try { await dav.delete(outPath); } catch { /* first export: nothing to replace */ }      // re-export replaces the earlier copy
  await dav.put(outPath, bytes, { create: true });
  const s = await DocSession.open(dav, outPath, { author: instructor });
  const all = ops.listComments(s).filter((c) => AGENT.test(c.author));
  const keep = []; let dropped = 0;
  for (const c of all) {
    if (c.resolved) { dropped++; continue; }                                  // the user dismissed it
    const m = c.text.match(/^Rubric · (.+?) \(([\d.]+)\/([\d.]+)\):\s*(?:Suggested deduction −[\d.]+\.\s*)?([\s\S]*)$/);
    if (m && /^Evidence\.\s/.test(m[4])) { dropped++; continue; }           // evidence is highlighted for the instructor, not a student comment (older runs wrote it as comments)
    if (m) {
      const cr = rec.criteria.find((x) => x.criterion === m[1]);
      if (cr && cr.decision === 'rejected' && !cr.override) { if (cr.credit) keep.push({ c, text: `${m[1]} (${num(cr.max)}/${num(cr.max)}): ${cr.credit.comment}${cr.credit.next_step ? ` Next step: ${cr.credit.next_step}` : ''}` }); else dropped++; continue; }
      const fp = cr ? finalPoints(cr) : Number(m[2]); const body = cr?.override?.reason || m[4];
      keep.push({ c, text: `${m[1]} (${num(fp)}/${num(Number(m[3]))}): ${lost(cr || { max: 1, points: 1 }) ? `Deduction −${num((cr?.max ?? Number(m[3])) - fp)}. ` : ''}${body}` });
    } else keep.push({ c, text: c.text });
  }
  for (const c of all) s.run([{ op: 'deleteComment', comment: c._h }]);        // old authors out ...
  const { body } = { body: s.run([{ op: 'getBody', document: s.run([{ op: 'getDocument' }])[0].handle }])[0].handle };
  let placed = 0;
  for (const { c, text } of keep) {                                           // ... instructor name in, same words on the same spot
    const hits = ops.searchSpans(s, body, c.anchor); const hit = hits[c.occ] || hits[0]; if (!hit) continue;
    s.run([{ op: 'insertComment', span: hit, text, author: instructor }]); placed++;
  }
  await s.commit({ reason: `student copy (${placed} comments as ${instructor})` });
  return { placed, dropped };
}

export async function exportFeedback({ dav, path, rec, instructor = 'Instructor' }) {
  const dir = path.replace(/\/[^/]+$/, '') + '/Feedback'; const base = path.split('/').pop().replace(/\.docx$/i, '');
  await dav.mkcolp(dir);
  const copyPath = `${dir}/${base} - returned.docx`; const reportPath = `${dir}/${base} - score and feedback.docx`;
  const copy = await makeCommentedCopy({ dav, path, outPath: copyPath, rec, instructor });
  try { await dav.delete(reportPath); } catch { /* first export */ }
  await dav.put(reportPath, buildReportDocx(rec, { instructor, commentCount: copy.placed }), { create: true });
  return { dir, report: reportPath, paper: copyPath, comments: copy.placed, left_out: copy.dropped };
}
