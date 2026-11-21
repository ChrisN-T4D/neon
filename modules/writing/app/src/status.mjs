// What the unified assistant may ask without touching a paper: counts only, never a name, a path or a word of student work.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
const DATA = () => process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`;
const jsonDir = (d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')) : []);
const rd = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

export function workbenchStatus({ runningGrades = 0 } = {}) {
  let graded = 0, waiting = 0, deductions = 0, imported = 0;
  for (const f of jsonDir(`${DATA()}/grades`).filter((x) => x.endsWith('.record.json'))) {
    const r = rd(`${DATA()}/grades/${f}`); if (!r?.criteria) continue;
    if (r.source === 'import') { imported++; continue; }
    graded++;
    const pend = r.criteria.filter((c) => c.max - c.points > 0.001 && !c.decision && !c.override).length;
    if (pend) { waiting++; deductions += pend; }
  }
  const batches = jsonDir(`${DATA()}/batches`).map((f) => rd(`${DATA()}/batches/${f}`)).filter(Boolean);
  const running = batches.filter((b) => b.state === 'running' || b.state === 'paused');
  const items = running.flatMap((b) => b.items || []);
  return {
    grading_now: runningGrades > 0 || running.length > 0,
    batches_running: running.length,
    papers_in_running_batches: items.length, papers_done_in_running_batches: items.filter((i) => i.status === 'done').length,
    papers_graded: graded, papers_waiting_for_your_decision: waiting, deductions_waiting: deductions,
    old_batch_grader_papers_imported: imported,
  };
}
