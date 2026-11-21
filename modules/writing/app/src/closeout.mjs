// Closing out a grading set (a folder of papers): check where it stands, write the student files for every reviewed paper,
// write a scores CSV for entering grades in Canvas, and remember that the set is finished. Reopening only clears the mark.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import * as grader from './grader.mjs';
import { exportFeedback } from './feedbackdoc.mjs';
import { audit } from './session.mjs';

const FILE = () => `${process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`}/closeouts.json`;
const readAll = () => (existsSync(FILE()) ? JSON.parse(readFileSync(FILE(), 'utf8')) : {});
const writeAll = (o) => { mkdirSync(FILE().replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(FILE(), JSON.stringify(o, null, 1)); };
export const getClosed = (folder) => readAll()[folder] || null;

const csvCell = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const scoresCsv = (rows, criteria) => [['Paper', 'Status', 'Total', 'Out of', ...criteria, 'Overruled', 'Open deductions'], ...rows.map((r) => [r.name, r.status, r.total, r.max, ...criteria.map((c) => r.points[c] ?? ''), r.overruled ? 'yes' : '', r.pending || ''])].map((l) => l.map(csvCell).join(',')).join('\n') + '\n';

/** Where the set stands: every .docx in the folder with its grading state. */
export async function review({ dav, folder }) {
  const kids = (await dav.list(folder)).filter((k) => !k.dir && /\.docx$/i.test(k.name) && !k.name.startsWith('~$')).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const papers = kids.map((k) => {
    const path = `${folder}/${k.name}`; const rec = grader.withTotals(grader.getRecord(path));
    return { name: k.name, path, rec, status: !rec ? 'ungraded' : rec.pending > 0 ? 'undecided' : 'reviewed' };
  });
  return {
    papers, ungraded: papers.filter((p) => p.status === 'ungraded').map((p) => p.name), undecided: papers.filter((p) => p.status === 'undecided').map((p) => ({ name: p.name, pending: p.rec.pending })),
    reviewed: papers.filter((p) => p.status === 'reviewed').length,
  };
}

export async function closeOut({ dav, folder, makeFiles = true, force = false, instructor, onProgress = () => {} }) {
  const r = await review({ dav, folder });
  if (!force && (r.ungraded.length || r.undecided.length)) throw Object.assign(new Error('Some papers are not finished.'), { status: 409, review: r });
  const done = []; const failed = []; const todo = r.papers.filter((p) => p.rec);
  let i = 0;
  for (const p of todo) {
    onProgress({ done: i++, of: todo.length, current: p.name });
    if (!makeFiles) continue;
    try { await exportFeedback({ dav, path: p.path, rec: p.rec, instructor }); done.push(p.name); } catch (e) { failed.push({ name: p.name, why: String(e.message).slice(0, 120) }); }
  }
  const criteria = [...new Set(todo.flatMap((p) => p.rec.criteria.map((c) => c.criterion)))];
  const eff = (c) => (c.override ? Number(c.override.points) : c.decision === 'rejected' ? c.max : c.points);
  const rows = r.papers.map((p) => ({ name: p.name.replace(/\.docx$/i, ''), status: p.status, total: p.rec?.total ?? '', max: p.rec?.max_points ?? '', points: p.rec ? Object.fromEntries(p.rec.criteria.map((c) => [c.criterion, eff(c)])) : {}, overruled: !!p.rec?.criteria.some((c) => c.override), pending: p.rec?.pending || 0 }));
  await dav.mkcolp(`${folder}/Feedback`);
  const csv = `${folder}/Feedback/_scores.csv`;
  try { await dav.delete(csv); } catch { /* first close-out */ }
  await dav.put(csv, new Uint8Array(Buffer.from(scoresCsv(rows, criteria), 'utf8')), { create: true });
  const all = readAll();
  all[folder] = { closed_at: new Date().toISOString(), papers: r.papers.length, graded: todo.length, ungraded: r.ungraded, undecided: r.undecided, student_files: makeFiles ? done.length : 0, failed, csv, forced: !!force };
  writeAll(all); audit({ event: 'grading-set-closed', path: folder, graded: todo.length, files: done.length, failed: failed.length });
  return all[folder];
}

export function reopen(folder) { const all = readAll(); const was = all[folder]; delete all[folder]; writeAll(all); audit({ event: 'grading-set-reopened', path: folder }); return !!was; }
