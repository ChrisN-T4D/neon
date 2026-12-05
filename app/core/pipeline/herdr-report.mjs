// A Herdr build's own account of what it did. The lead writes it as a file in its working copy; Neon reads it, checks its
// shape and decides from it what the Ship card, the closing message and the project checklist say. No valid report, or any
// part of the request not done, means the job is not finished: code enforces that (here and in herdr-runner.mjs). The
// report is only the lead's word, so a second model reads the changes against it (herdr-review.mjs); a part it disputes,
// or one the report leaves out, counts as not done too. That is a model's judgement of a diff, not proof.
import { redact } from '../policy/policy.mjs';

export const REPORT_FILE = '.neon-report.json';
export const REPORT_LIMIT = 40000; // characters; a device's command output is cut at 60000
const MAX_PARTS = 40;
const STATUSES = ['done', 'partly', 'not_done'];

export const reportRules = () => `Report (Neon reads this file; without it the job counts as unfinished):
Before you end your turn, write ${REPORT_FILE} at the top of the worktree. Do not commit it. Rewrite it every time you end a turn, covering the original request and every follow-up since. It is JSON with exactly this shape:
{
  "summary": "2 to 4 plain sentences for the person who asked: what is different for them now. No file names, commands or code.",
  "asked": [ { "item": "one part of the request", "status": "done", "note": "required unless done: what is missing and why" } ],
  "checks": [ "what you actually ran or looked at, and the result" ],
  "you_do": [ "anything the person still has to do" ]
}
- "asked" lists every part of the request. "status" is "done", "partly" or "not_done".
- "done" means carried out and verified. Planned, written up or handed back to the person is not done, unless a plan or write-up is what was asked for.
- If a tool, access, permission or quota is missing, mark that part "not_done" and say exactly which one.
- If something you started is still running, wait for it before you write the report.`;

const flat = (v, n) => { const t = redact(String(v ?? '')).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const strings = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 12).map((x) => flat(x, 240));

// -> { report, why: null } or { report: null, why: what is wrong with it, in words the lead can act on }.
export function parseReport(text) {
  const raw = String(text ?? '').trim();
  const no = (why) => ({ report: null, why });
  if (!raw) return no('no report was written');
  if (raw.length > REPORT_LIMIT) return no(`the report is longer than ${REPORT_LIMIT} characters`);
  let d;
  try { d = JSON.parse(raw); } catch { return no('the report is not valid JSON'); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return no('the report is not a JSON object');
  if (typeof d.summary !== 'string' || !d.summary.trim()) return no('the report has no "summary"');
  if (!Array.isArray(d.asked) || !d.asked.length || d.asked.length > MAX_PARTS) return no(`"asked" must list every part of the request (1 to ${MAX_PARTS} entries)`);
  const asked = [];
  for (const [i, a] of d.asked.entries()) {
    const at = `"asked" entry ${i + 1}`;
    if (!a || typeof a.item !== 'string' || !a.item.trim()) return no(`${at} has no "item"`);
    const status = String(a.status ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!STATUSES.includes(status)) return no(`${at} needs a "status" of ${STATUSES.join(', ')}`);
    const note = typeof a.note === 'string' ? flat(a.note, 300) : '';
    if (status !== 'done' && !note) return no(`${at} is not done but has no "note" saying why`);
    asked.push({ item: flat(a.item, 200), status, note });
  }
  return { report: { summary: flat(d.summary, 1200), asked, checks: strings(d.checks), you_do: strings(d.you_do) }, why: null };
}

export const openItems = (report) => (report?.asked ?? []).filter((a) => a.status !== 'done');

// Parts the second check says are not borne out, leaving out any the report itself already has as open.
export const disputedItems = (review, report) => { const open = new Set(openItems(report).map((a) => a.item)); return (review?.unsupported ?? []).filter((u) => !open.has(u.item)); };

// null when the report says everything asked for was done and the second check (if any) disputes none of it; otherwise
// why the job does not count as finished.
export function unfinishedOf(report, review = null) {
  if (!report) return { reported: false };
  const disputed = disputedItems(review, report).length, missing = review?.missing?.length ?? 0;
  const open = openItems(report).length + disputed + missing;
  return open ? { reported: true, open, total: Math.max(open, report.asked.length + missing), ...(disputed ? { disputed } : {}), ...(missing ? { missing } : {}) } : null;
}

// Goes in front of a finished job's outcome. Counts only: the outcome is quoted in places the item text should not reach.
export const unfinishedPrefix = (u) => (!u ? '' : u.reported ? `NOT FINISHED (${u.open} of ${u.total} parts of the request still open). ` : 'NOT CONFIRMED FINISHED (the builder left no report). ');

export const itemLine = (a) => `${a.item} (${a.status === 'partly' ? 'partly done' : 'not done'}${a.note ? `: ${a.note}` : ''})`;
