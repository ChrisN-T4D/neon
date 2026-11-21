// Grading view adapter. Sends one document to the existing local grader-engine (which uses the local 27B only),
// turns its rubric scores into margin notes + a scores record, and keeps the user's overrules. Student data: local disk, local model, nothing else.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { DocSession, audit } from './session.mjs';
import * as ops from './ops.mjs';
import { checkReferences } from './refcheck.mjs';
import { runExperts } from './experts.mjs';
import * as calib from './calibration.mjs';
import { findEvidence } from './evidence.mjs';
import { secondLook } from './secondlook.mjs';
import { writeStudentFeedback, restoreNoteConflicts, writeFullCredit } from './studentvoice.mjs';

const DATA = () => process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`;
const ENGINE = () => process.env.GRADER_ENGINE_URL || 'http://127.0.0.1:8096';
// Default: run the engine's own code inside its container with progress hooks (graderrun/run.py), reading one JSON line per step.
// GRADER_MODE=http uses the engine's plain /v1/grade endpoint instead (no live stages). GRADER_RUNNER_CMD overrides the command (tests).
// The same progress lines over HTTP: the engine's /v1/grade/stream runs graderrun/run.py and streams its output.
async function callStreamHttp(body, onStage, fetchImpl = fetch) {
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 26 * 60 * 1000);
  try {
    const r = await fetchImpl(`${ENGINE()}/v1/grade/stream`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
    if (!r.ok) throw Object.assign(new Error(`grader-engine said ${r.status}`), { status: 502 });
    let buf = '', result = null, error = null; const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(line); if (m.event === 'result') result = m.result; else if (m.event === 'error') error = m.message; else onStage(m); } catch { /* not a progress line */ } }
    }
    if (error) throw Object.assign(new Error(`grader-engine: ${String(error).slice(0, 200)}`), { status: 502 });
    if (!result) throw Object.assign(new Error('grader-engine ended without a result'), { status: 502 });
    return result;
  } finally { clearTimeout(timer); }
}
const runnerCmd = () => (process.env.GRADER_RUNNER_CMD ? JSON.parse(process.env.GRADER_RUNNER_CMD) : ['docker', 'exec', '-i', 'grader-engine', 'timeout', '1500', 'python', '-u', '-c', readFileSync(new URL('../graderrun/run.py', import.meta.url), 'utf8')]);
async function callStream(body, onStage) {
  if (process.env.GRADER_TRANSPORT === 'http') return callStreamHttp(body, onStage); // Docker (Neon's Grading module): no docker exec, no socket
  const [cmd, ...args] = runnerCmd(); const p = spawn(cmd, args);
  p.stdin.on('error', () => {}); p.stdin.end(JSON.stringify(body));
  let buf = '', result = null, error = null, errTail = '';
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(line); if (m.event === 'result') result = m.result; else if (m.event === 'error') error = m.message; else onStage(m); } catch { /* not a progress line */ } } });
  p.stderr.on('data', (d) => { errTail = (errTail + d).slice(-300); });
  const code = await new Promise((r) => p.on('close', r));
  if (result) return result;
  throw Object.assign(new Error(error || `grading runner exited with code ${code}`), { status: 502 });
}
const slug = (p) => p.replace(/[^A-Za-z0-9._-]+/g, '_');
export const __file = (p, kind) => file(p, kind);   // test hook
const file = (p, kind) => `${DATA()}/grades/${slug(p)}.${kind}.json`;
const read = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d);
const write = (f, o) => { mkdirSync(`${DATA()}/grades`, { recursive: true }); writeFileSync(f, JSON.stringify(o, null, 1)); };

const EXP_FILE = () => `${DATA()}/experts.json`;
// each accepted expert finding is announced the moment it is found (live viewers see the words; the on-disk log for student papers masks 'anchor' and 'text')
const liveIssue = (emit) => (x) => emit('expert_issue', { author: x.author, expert: x.expert, kind: x.label, paragraph: x.paragraph, anchor: x.quote, text: x.comment, severity: x.severity });
export const EXPERT_IDS = ['grammar', 'apa', 'apa_format', 'clarity', 'analysis'];
export const expertConfig = () => { const saved = read(EXP_FILE(), {}); return { enabled: { grammar: true, apa: true, apa_format: true, clarity: true, analysis: true, ...(saved.enabled || {}) }, guidance: { grammar: '', apa: '', clarity: '', analysis: '', ...(saved.guidance || {}) } }; };
export const setExpertConfig = (c) => { const cur = expertConfig(); const n = { enabled: { ...cur.enabled, ...(c.enabled || {}) }, guidance: Object.fromEntries(EXPERT_IDS.map((k) => [k, String((c.guidance || {})[k] ?? cur.guidance[k] ?? '').slice(0, 1500)])) }; write(EXP_FILE(), n); return n; };
export const getExperts = (p) => read(file(p, 'experts'), null);
const chosenExperts = (cfg) => (Array.isArray(cfg.experts) ? cfg.experts : Object.entries(expertConfig().enabled).filter(([, v]) => v).map(([k]) => k));
/** The scorer sometimes gives 0 where the rubric's lowest level is, say, 0.25. A score below the lowest written level is not a rubric outcome, so raise it to that level and say so. Matched by order (the engine shortens names), only when counts agree. */
export function floorToLowestLevel(criteria, rubricText) {
  const blocks = String(rubricText || '').split(/\n\s*\n/).map((b) => [...b.matchAll(/^\s*-\s.*?\(([\d.]+)\s*points?\)/gim)].map((m) => Number(m[1]))).filter((l) => l.length);
  if (blocks.length !== criteria.length) return;
  criteria.forEach((c, i) => { const low = Math.min(...blocks[i]); if (c.points < low) { c.floored_from = c.points; c.points = low; } });
}
const POLICY_FILE = () => `${DATA()}/grader-policy.json`;
export const DEFAULT_FORMAT_NOTE = 'Give the TOP level unless there is a clear, serious problem. Headings or numbered sections are optional: clear organization by paragraph and by concept fully satisfies the structure requirement, so do not deduct for missing headings or labels. A word count within 10% of the stated range COUNTS AS WITHIN the range (for example 360 to 770 words for a 400-700 range): no deduction. Isolated formatting, APA or style slips (a missing comma in a citation, spacing, a missing title page) get a comment only and no deduction. Choose a lower level only if formatting seriously gets in the way of reading, the word limit is missed by more than 10%, or outside sources are plainly uncited.';
export const graderPolicy = () => ({ format_note_enabled: true, format_note: DEFAULT_FORMAT_NOTE, instructor_name: 'Instructor', ...read(POLICY_FILE(), {}) });
export const setGraderPolicy = (c) => { const cur = graderPolicy(); const n = { format_note_enabled: c.format_note_enabled ?? cur.format_note_enabled, format_note: String(c.format_note ?? cur.format_note).slice(0, 2000), instructor_name: String(c.instructor_name ?? cur.instructor_name ?? 'Instructor').trim().slice(0, 60) || 'Instructor' }; write(POLICY_FILE(), n); return n; };
// Only in the text sent to the scorer: a rubric that demands headings makes the scorer dock every paper without them.
const softenHeadings = (b) => b.replace(/\b(clear|organized)\s+headings?\s*(?:\/|,|or|and)\s*(?:numbered\s+)?sections?\b/gi, (_, w) => `${w} organization (headings optional)`).replace(/\bheadings?\s*\/\s*numbered sections\b/gi, 'organization (headings optional)');
/** Add the house note under every criterion whose name mentions formatting, unless an instructor note is already there. */
export function applyHouseNotes(rubricText, policy = graderPolicy()) {
  if (!policy.format_note_enabled || !String(policy.format_note || '').trim()) return rubricText;
  return String(rubricText || '').split(/\n\s*\n/).map((b) => (/^\s*(?!-)[^\n]*format/i.test(b.split('\n')[0]) && !/INSTRUCTOR'S SCORING NOTE/.test(b) ? `${softenHeadings(b)}\n  INSTRUCTOR'S SCORING NOTE for this criterion (follow it): ${policy.format_note.trim()}` : b)).join('\n\n');
}
const FOLDER_CFG = () => `${DATA()}/folder-config.json`;
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const hasRubric = (c) => !!(c && String(c.rubric || '').trim());
/** A paper with no setup of its own uses the newest setup in its folder, so the rubric and instructions follow you from paper to paper. */
function inheritedConfig(p) {
  const dir = dirOf(p); const f = read(FOLDER_CFG(), {})[dir]; if (hasRubric(f)) return { ...f, inherited: true };
  // older work (before folder defaults existed): the newest graded paper in the same folder
  const gd = `${DATA()}/grades`; if (!existsSync(gd)) return null; let best = null;
  for (const n of readdirSync(gd).filter((x) => x.endsWith('.record.json'))) {
    const r = read(`${gd}/${n}`, null); if (!r?.path || dirOf(r.path) !== dir || r.path === p) continue;
    const c = read(file(r.path, 'config'), null); if (hasRubric(c) && (!best || String(r.graded_at) > String(best.at))) best = { at: r.graded_at, c };
  }
  return best ? { ...best.c, inherited: true } : null;
}
export const getConfig = (p) => { const own = read(file(p, 'config'), null); if (hasRubric(own)) return own; return inheritedConfig(p) || own || { assignment: '', rubric: '', max_points: 100, rubric_source: null, experts: undefined }; };
export const setConfig = (p, c) => { const { inherited, ...cur } = getConfig(p); const n = { assignment: String(c.assignment ?? cur.assignment).slice(0, 20000), rubric: String(c.rubric ?? cur.rubric).slice(0, 20000), max_points: Number(c.max_points ?? cur.max_points) || 100, experts: Array.isArray(c.experts) ? c.experts.filter((x) => ['grammar', 'apa', 'clarity'].includes(x)) : cur.experts, rubric_source: c.rubric_source !== undefined ? c.rubric_source : cur.rubric_source }; write(file(p, 'config'), n); if (hasRubric(n)) { const all = read(FOLDER_CFG(), {}); all[dirOf(p)] = n; write(FOLDER_CFG(), all); } return n; };
export const importRecord = (p, rec) => { write(file(p, 'record'), rec); audit({ event: 'grade-imported', path: p }); return rec; };
export const getRecord = (p) => read(file(p, 'record'), null);

// A deduction is the model's suggestion until the user decides: rejected restores the points, accepted keeps them, undecided still counts (and is flagged).
const eff = (c) => (c.override ? c.override.points : c.decision === 'rejected' ? c.max : c.points);
const total = (rec) => Math.round(rec.criteria.reduce((s, c) => s + eff(c), 0) * 10) / 10;
export function decide(p, criterion, decision, by = process.env.WB_OWNER || 'owner', reason = '') {
  if (!['accepted', 'rejected', 'suggested'].includes(decision)) throw new Error('decision must be accepted, rejected or suggested');
  const rec = getRecord(p); if (!rec) throw new Error('no grade record');
  const c = rec.criteria.find((x) => x.criterion === criterion); if (!c) throw new Error('no such criterion');
  if (decision === 'suggested') { delete c.decision; delete c.decided; } else { c.decision = decision; c.decided = { by, at: new Date().toISOString() }; }
  write(file(p, 'record'), rec); if (decision !== 'suggested') calib.record(getConfig(p), rec.criteria.indexOf(c), c, decision, reason); audit({ event: 'grade-decision', path: p, criterion, decision, by });
  return withTotals(rec);
}
export function withTotals(rec) { return rec && { ...rec, pending: rec.criteria.filter((c) => c.max - c.points > 0.001 && !c.decision && !c.override).length, total: total(rec), total_llm: Math.round(rec.criteria.reduce((s, c) => s + c.points, 0) * 10) / 10 }; }

/** the user's decision wins. Recorded with a reason; never changes the model's own score, which stays visible. */
export function overrule(p, criterion, points, reason, by = process.env.WB_OWNER || 'owner') {
  const rec = getRecord(p); if (!rec) throw new Error('no grade record');
  const c = rec.criteria.find((x) => x.criterion === criterion); if (!c) throw new Error('no such criterion');
  const pts = Number(points); if (!Number.isFinite(pts) || pts < 0 || pts > c.max) throw new Error(`points must be 0-${c.max}`);
  if (pts === c.points) delete c.override; else c.override = { points: pts, reason: String(reason || '').slice(0, 1000), by, at: new Date().toISOString() };
  write(file(p, 'record'), rec);
  if (c.override) calib.record(getConfig(p), rec.criteria.indexOf(c), c, 'overrule', reason);
  audit({ event: 'grade-overrule', path: p, criterion, from: c.points, to: pts, by });
  return withTotals(rec);
}

// the model quotes imperfectly: try the whole quote, then shorter openings, and only anchor on a single unambiguous match
function findAnchor(s, quote) {
  const q = String(quote || '').replace(/\s+/g, ' ').trim();
  if (q.length < 12) return null;
  for (const n of [...new Set([Math.min(q.length, 240), 120, 70, 40])]) {   // the document host refuses search text over ~256 characters
    const t = q.slice(0, n); if (t.length < 12) continue;
    let hits; try { hits = ops.search(s, t, { max: 3 }); } catch { continue; }   // a refused query is "no match", never a failed grading run
    if (hits.length === 1) return t;
  }
  return null;
}

/** Everything the paper overlays need, from one engine result. Quotes are the model's; the UI only marks the ones it can find exactly. */
export function buildMarks(out) {
  const marks = { apa: [], grammar: [], coherence: [], integrity: [], desklib: null };
  for (const sec of out.sections || []) {
    const p = (sec && sec.passes) || {};
    for (const e of (p.apa && p.apa.examples) || []) if (e?.quote) marks.apa.push({ quote: String(e.quote), note: String(e.note || '') });
    for (const e of (p.grammar && p.grammar.issues) || []) if (e?.example) marks.grammar.push({ quote: String(e.example), note: `${e.category || 'Grammar'}${e.fix ? ': ' + e.fix : ''}` });
    for (const e of (p.coherence && p.coherence.off_topic_or_misfit) || []) if (e?.quote) marks.coherence.push({ quote: String(e.quote), note: String(e.reason || '') });
  }
  marks.integrity = ((out.workbench_marks && out.workbench_marks.integrity_phrases) || []).map((x) => ({ category: x.category, phrase: x.phrase, count: x.count }));
  const dl = out.integrity_review && out.integrity_review.desklib;
  marks.desklib = dl && dl._desklib_available ? { mean: dl.mean_chunk_ai_probability, max: dl.max_chunk_ai_probability, band: dl.pattern_likelihood_band, chunks: dl.chunks || null } : { unavailable: true, error: String((dl && dl.error) || 'no detector result').slice(0, 160) };
  const st = out.integrity_review && out.integrity_review.stylometric;
  marks.stylometric = st && st._stylometric_available ? { score: st.score, band: st.likelihood_band, categories: st.pattern_categories || [] } : null;
  return marks;
}

const STAGE_TEXT = { second: 'Second look at each deduction', voice: 'Writing comments to the student', evidence: 'Finding evidence across the whole paper', extract: 'Reading the paper', sections: 'Section checks (APA, grammar, coherence)', integrity: 'Integrity checks', final: 'Final evaluation', rubric: 'Rubric scoring', expert: 'Expert comments', notes: 'Writing the notes into the paper', grading: 'Grading', done: 'Finished' };
const stageSummary = (d) => `${STAGE_TEXT[d.stage] || d.stage}${d.pass ? ` · ${d.pass}` : ''}${d.of > 1 ? ` (part ${d.index} of ${d.of})` : ''}`;
const snip = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 70);
export async function runGrade({ dav, path, emit: emit0 = () => {}, fetchImpl = fetch, author = 'Grader (local model)' }) {
  const emit = (t, d = {}) => emit0(t, t === 'grade_stage' && !d.summary ? { ...d, summary: stageSummary(d) } : d);
  const cfg = getConfig(path);
  if (!cfg.rubric.trim()) throw Object.assign(new Error('Add the rubric first.'), { status: 400 });
  const t0 = Date.now(); const stage = (name) => emit('grade_stage', { stage: name, seconds: Math.round((Date.now() - t0) / 1000) });
  stage('extract');
  const s = await DocSession.open(dav, path, { author });
  const paper = ops.paragraphs(s).map((p) => p.text).filter((t) => t.trim()).join('\n\n');
  const first = ops.paragraphs(s).find((p) => p.text.trim().length > 20); if (first) emit('reading', { author, from: first.i, to: first.i, snippet: snip(first.text), snippet_paragraph: first.i, what: 'Reading the whole paper' });
  if (paper.split(/\s+/).length < 20) throw Object.assign(new Error('The document has almost no text.'), { status: 400 });
  const body = { assignment: cfg.assignment || 'Assignment', rubric: calib.applyCalibration(applyHouseNotes(cfg.rubric), calib.rules(cfg)), max_points: cfg.max_points, filename: path.split('/').pop(), paper_text: paper };
  const stageLog = [];
  let out;
  if ((process.env.GRADER_MODE || 'stream') === 'http') {
    stage('grading');
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 25 * 60 * 1000);
    let res;
    try { res = await fetchImpl(`${ENGINE()}/v1/grade`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal, body: JSON.stringify(body) }); } finally { clearTimeout(timer); }
    if (!res.ok) throw Object.assign(new Error(`grader-engine said ${res.status}: ${(await res.text()).slice(0, 200)}`), { status: 502 });
    out = await res.json();
  } else {
    out = await callStream(body, (m) => { stageLog.push({ ...m, seconds: Math.round((Date.now() - t0) / 1000) }); if (m.stage && m.stage !== 'start') emit('grade_stage', { stage: m.stage, index: m.index, of: m.of, pass: m.pass, seconds: Math.round((Date.now() - t0) / 1000) }); });
  }
  const rs = out.rubric_scoring || {};
  if (!Array.isArray(rs.rubric_scores)) throw Object.assign(new Error('grader-engine returned no rubric scores'), { status: 502 });
  const which = chosenExperts(cfg); let expertRes = null;
  if (which.length) {
    expertRes = await runExperts({ onIssue: liveIssue(emit), bytes: s.openedBytes, paras: ops.paragraphs(s).map(({ i, text, style }) => ({ i, text, style })), which, guidance: expertConfig().guidance, onStage: (e) => { emit('grade_stage', { stage: 'expert', pass: e.expert, index: e.index, of: e.of, seconds: Math.round((Date.now() - t0) / 1000) }); if (e.first) emit('reading', { author: e.author, from: e.first.i, to: e.last.i, snippet: snip(e.first.text), snippet_paragraph: e.first.i, what: `${e.expert}: ¶${e.first.i}–${e.last.i}` }); } });
  }
  stage('notes');

  const criteria = rs.rubric_scores.map((r) => ({ criterion: String(r.criterion || 'Criterion'), points: Number(r.points_awarded) || 0, max: Number(r.max_for_criterion) || 0, comment: String(r.comment || ''), quote: String(r.evidence_quote || ''), anchored: false }));
  floorToLowestLevel(criteria, cfg.rubric);
  const paras0 = ops.paragraphs(s).map(({ i, text }) => ({ i, text }));
  const evStats = await findEvidence({ criteria, blocks: String(cfg.rubric || '').split(/\n\s*\n/), paras: paras0, fetchImpl, onStage: (e) => emit('grade_stage', { stage: 'evidence', pass: e.criterion.slice(0, 40), index: e.index, of: e.of, seconds: Math.round((Date.now() - t0) / 1000) }) });
  const seen = body.rubric.split(/\n\s*\n/);   // exactly the rubric text the scorer saw, instructor notes and calibration included
  const slStats = await secondLook({ criteria, blocks: seen, paras: paras0, fetchImpl, onStage: (e) => emit('grade_stage', { stage: 'second', pass: e.criterion.slice(0, 40), index: e.index, of: e.of, seconds: Math.round((Date.now() - t0) / 1000) }) });
  const restored = restoreNoteConflicts(criteria);   // a deduction that contradicts the instructor's own scoring note is withdrawn
  const svRes = await writeStudentFeedback({ criteria, blocks: seen, paras: paras0, fetchImpl, onStage: (e) => emit('grade_stage', { stage: 'voice', pass: e.criterion.slice(0, 40), index: e.index, of: e.of, seconds: Math.round((Date.now() - t0) / 1000) }) });
  let anchored = 0;
  for (const c of criteria) {
    const a = findAnchor(s, c.quote);
    if (!a) continue;
    const { body } = { body: s.run([{ op: 'getBody', document: s.run([{ op: 'getDocument' }])[0].handle }])[0].handle };
    const span = s.run([{ op: 'search', scope: { body }, text: a }])[0].spans[0];
    s.run([{ op: 'insertComment', span, text: `Rubric · ${c.criterion} (${c.points}/${c.max}): ${c.max - c.points > 0.001 ? `Suggested deduction −${Math.round((c.max - c.points) * 100) / 100}. ` : ''}${c.comment}${c.next_step ? ` Next step: ${c.next_step}` : ''}`, author }]);
    c.anchored = true; c.anchor = a; anchored++;
  }
  // evidence passages are NOT written into the document as comments: the workbench highlights them on the paper (notes in the Score sheet)
  let placedExperts = null;
  if (expertRes) { placedExperts = ops.placeExpertComments(s, expertRes.issues); write(file(path, 'experts'), { ran_at: new Date().toISOString(), ran: which, counts: expertRes.counts, dropped: expertRes.dropped, stats: expertRes.stats, placed: placedExperts.placed, issues: expertRes.issues }); }
  let commit = { committed: false };
  if (anchored || placedExperts?.placed) commit = await s.commit({ reason: `grade run (${anchored} rubric notes, ${placedExperts?.placed || 0} expert comments)` });

  const paraOf = (txt) => { const q = String(txt || '').slice(0, 40); const p = ops.paragraphs(s).find((x) => x.text.includes(q)); return p ? p.i : null; };
  for (const c of criteria.filter((x) => x.anchored)) emit('note_created', { kind: 'Rubric', paragraph: paraOf(c.anchor), anchor: c.anchor, summary: `Rubric · ${c.criterion}: ${c.max - c.points > 0.001 ? `suggested deduction −${Math.round((c.max - c.points) * 100) / 100}` : 'full points'}` });
  for (const x of expertRes?.issues || []) emit('note_created', { author: x.author, kind: x.label, paragraph: x.paragraph, anchor: x.quote, summary: `${x.label}: ${x.comment.slice(0, 90)}` });
  const pend = criteria.filter((c) => c.max - c.points > 0.001).length;
  emit('pass_done', { summary: `Graded: ${anchored} rubric comments, ${placedExperts?.placed || 0} expert comments, ${pend} suggested deduction${pend === 1 ? '' : 's'} waiting for your decision.` });

  const ig = out.integrity_review || {};
  const rec = {
    path, rubric_source: cfg.rubric_source || null, graded_at: new Date().toISOString(), engine: out.pipeline, source: rs._grade_source || 'llm', seconds: Math.round((Date.now() - t0) / 1000),
    second_look: slStats, restored_by_note: restored, student_voice: svRes.stats, max_points: rs.max_points ?? cfg.max_points, words: paper.split(/\s+/).length,
    criteria, comments_to_student: svRes.summary?.comments_to_student || rs.comments_to_student || '', necessary_revisions: svRes.summary?.necessary_revisions || [], other_revisions: svRes.summary?.other_revisions || [],
    engine_summary: svRes.summary ? { comments_to_student: rs.comments_to_student || '', necessary_revisions: rs.necessary_revisions_for_final || [], other_revisions: rs.other_revisions_to_strengthen || [] } : null,
    integrity: { ai_assistance_likelihood: ig.ai_assistance_likelihood ?? null, recommend_human_review: !!ig.recommend_human_review, reason: ig.recommended_review_reason || '' },
    sections: (out.sections || []).length, final_evaluation: out.final_evaluation || {}, stages: stageLog, marks: buildMarks(out),
  };
  write(file(path, 'record'), rec);
  audit({ event: 'grade-run', path, criteria: criteria.length, anchored, source: rec.source, seconds: rec.seconds });
  stage('done');
  return { record: withTotals(rec), commit, anchored };
}

// ---- reference check (separate from grading: works on any paper, and is only run when asked) ----
export const getRefs = (p) => read(file(p, 'refs'), null);
export async function runRefcheck({ dav, path, fetchImpl = fetch, emit = () => {} }) {
  const s = await DocSession.open(dav, path, { author: 'Reference check' });
  const res = await checkReferences(ops.paragraphs(s), { fetchImpl, onProgress: (i, n) => emit('refcheck_progress', { done: i, of: n }) });
  write(file(path, 'refs'), res);
  audit({ event: 'refcheck', path, ...res.summary }); // counts only; no reference text in the log
  return res;
}

/** Run only the experts on a paper (no grading): replaces that paper's earlier expert comments. */
export async function runExpertsOnly({ dav, path, which, emit = () => {} }) {
  const chosen = (which && which.length ? which : chosenExperts(getConfig(path))); const t0 = Date.now();
  const s = await DocSession.open(dav, path, { author: 'Expert review' });
  const res = await runExperts({ onIssue: liveIssue(emit), bytes: s.openedBytes, paras: ops.paragraphs(s).map(({ i, text, style }) => ({ i, text, style })), which: chosen, guidance: expertConfig().guidance, onStage: (e) => emit('grade_stage', { stage: 'expert', pass: e.expert, index: e.index, of: e.of, seconds: Math.round((Date.now() - t0) / 1000) }) });
  const placed = ops.placeExpertComments(s, res.issues);
  write(file(path, 'experts'), { ran_at: new Date().toISOString(), ran: chosen, counts: res.counts, dropped: res.dropped, stats: res.stats, placed: placed.placed, issues: res.issues });
  if (placed.placed) await s.commit({ reason: `expert comments (${placed.placed})` });
  audit({ event: 'experts-run', path, ran: chosen, counts: res.counts, placed: placed.placed });
  return getExperts(path);
}

export { calib };

/** After a deduction is rejected: write the student comment for full credit and store it on the criterion. Never throws into the caller. */
export async function refreshCredit({ dav, path, criterion, reason = '', fetchImpl = fetch }) {
  const rec = getRecord(path); const c = rec?.criteria.find((x) => x.criterion === criterion); if (!c || c.decision !== 'rejected') return null;
  const s = await DocSession.open(dav, path, { author: 'Grader (local model)' });
  const blocks = String(getConfig(path).rubric || '').split(/\n\s*\n/);
  const credit = await writeFullCredit({ c, block: blocks[rec.criteria.indexOf(c)], paras: ops.paragraphs(s).map(({ i, text }) => ({ i, text })), reason, fetchImpl });
  const now = getRecord(path); const c2 = now?.criteria.find((x) => x.criterion === criterion); if (!c2 || c2.decision !== 'rejected') return null;   // decided again meanwhile
  c2.credit = { ...credit, at: new Date().toISOString() }; write(file(path, 'record'), now); return c2.credit;
}
