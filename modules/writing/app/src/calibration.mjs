// Learning from the user's decisions. Every overrule / rejected deduction / accepted deduction is logged per rubric criterion.
// Nothing tunes itself silently: the local model PROPOSES one general rule from the reasons, the user edits and approves it,
// and only approved rules are added to the rubric text the scorer sees ("CALIBRATION ... (follow it)").
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
const DATA = () => process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`;
const FILE = () => `${DATA()}/calibration.json`;
const LLM = () => process.env.EXPERT_LLM_URL || 'http://127.0.0.1:11402/v1/chat/completions';
const load = () => { try { return existsSync(FILE()) ? JSON.parse(readFileSync(FILE(), 'utf8')) : { log: [], rules: {} }; } catch { return { log: [], rules: {} }; } };
const save = (d) => { mkdirSync(DATA(), { recursive: true }); writeFileSync(FILE(), JSON.stringify(d, null, 1)); };

/** Same rubric file = same key, so decisions carry over from one class/term to the next. */
export const rubricKey = (cfg) => (cfg?.rubric_source?.file ? `file:${cfg.rubric_source.file.split('/').pop()}` : `text:${createHash('sha1').update(String(cfg?.rubric || '')).digest('hex').slice(0, 10)}`);

export function record(cfg, idx, c, type, reason = '') {
  const d = load(); const key = rubricKey(cfg);
  // one standing decision per (criterion, kind) per paper would be ideal, but papers are not identified here on purpose: no student ids in the log
  d.log.push({ at: new Date().toISOString(), key, idx, criterion: c.criterion, type, model: c.points, final: type === 'rejected' ? c.max : type === 'overrule' ? Number(c.override?.points) : c.points, max: c.max, reason: String(reason || '').slice(0, 600) });
  if (d.log.length > 3000) d.log.splice(0, d.log.length - 3000);
  save(d);
}
export const entries = (cfg, idx) => load().log.filter((e) => e.key === rubricKey(cfg) && e.idx === idx);
export const rules = (cfg) => load().rules[rubricKey(cfg)] || {};
export function setRule(cfg, idx, text) {
  const d = load(); const key = rubricKey(cfg); d.rules[key] = d.rules[key] || {};
  const t = String(text || '').trim().slice(0, 700); if (t) d.rules[key][idx] = t; else delete d.rules[key][idx];
  save(d); return d.rules[key];
}
/** Adds each approved rule under its criterion block (blocks are in rubric order). */
export function applyCalibration(rubricText, ruleMap) {
  if (!ruleMap || !Object.keys(ruleMap).length) return rubricText;
  return String(rubricText || '').split(/\n\s*\n/).map((b, i) => (ruleMap[i] ? `${b}\n  CALIBRATION from the instructor's earlier decisions on this criterion (follow it): ${ruleMap[i]}` : b)).join('\n\n');
}

/** The local model proposes one general rule; it is only shown to the user, never applied by itself. */
export async function proposeRule(cfg, idx, fetchImpl = fetch) {
  const es = entries(cfg, idx).filter((e) => e.type !== 'accepted' || e.reason);
  const changed = es.filter((e) => e.type !== 'accepted'); if (!changed.length) return { rule: '', note: 'No overrules or rejected deductions on this criterion yet.' };
  const accepted = entries(cfg, idx).filter((e) => e.type === 'accepted').length;
  const lines = changed.slice(-25).map((e) => `- The grader gave ${e.model}/${e.max}; the instructor ${e.type === 'rejected' ? 'rejected the deduction (full points)' : `changed it to ${e.final}/${e.max}`}${e.reason ? `. Reason: ${e.reason}` : ' (no reason given)'}`).join('\n');
  const system = 'You help an instructor tune an automated essay grader. You are given the instructor\'s corrections for ONE rubric criterion. Write ONE general instruction (at most two sentences) that tells the grader how to score this criterion next time so it needs fewer corrections. Be concrete and specific to what the reasons say. Never mention an individual student or paper. If the reasons are too specific or too inconsistent to generalize, return an empty rule. Output STRICT JSON only: {"rule": "..."}';
  const user = `Criterion: ${cfg.rubric_source?.criteria?.[idx]?.name || es[0].criterion}\nThe instructor accepted the grader's deduction ${accepted} time(s) and corrected it ${changed.length} time(s):\n${lines}`;
  const body = { model: process.env.EXPERT_LLM_MODEL || 'deep', messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0, seed: 1234, max_tokens: 400, chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } };
  const call = (b) => fetchImpl(LLM(), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Deep-Job': 'workbench calibration' }, body: JSON.stringify(b) });
  let r = await call(body); if (r.status === 400) { const { response_format, ...rest } = body; r = await call(rest); }
  if (!r.ok) throw Object.assign(new Error(`local model said ${r.status}`), { status: 502 });
  const text = String((await r.json()).choices?.[0]?.message?.content || ''); const m = text.match(/\{[\s\S]*\}/);
  try { return { rule: String(JSON.parse(m[0]).rule || '').trim().slice(0, 700), based_on: changed.length }; } catch { return { rule: '', note: 'The model\'s answer could not be read. Try again.' }; }
}
