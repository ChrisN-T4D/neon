// The checklist's bookkeeping, done by code from the pipeline's state changes, so it happens whether or not a model remembers:
//   a build starts            -> Now says so
//   a build ships (it landed) -> its task is ticked and the Log gets a line
//   a build ends unfinished (parts of the request open, or no report from the builder; merged or not)
//                              -> the Log gets a line and the task stays open
//   a build fails, is cancelled or ends without landing -> the Log gets a line and the task stays open
// A build belongs to a task when it was started from one (job.request.task) or its request is that task's own text. What it was still
// owed (the device was away) is kept in <DATA>/checklist-builds.json and tried again.
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { addLog, cleanText, findOpen, readList, sameText, setDone, setNow } from './checklist.mjs';

const FINAL = new Set(['done', 'failed', 'cancelled', 'stopped']);
const LANES = new Set(['job', 'fix']);
const KEEP = 200;
// The request as the person wrote it: its first line, without what the chat added for the pipeline (routes/chat.mjs).
export const requestLine = (text) => String(text ?? '').replace(/\n\n\(Project [^\n]*\)\s*$/, '').trim().split('\n')[0].trim();
const firstSentence = (text) => cleanText(String(text ?? '').split(/(?<=[.!?])\s|\n/)[0], 140);

export function createChecklistKeeper({ lists, registry, file, log = () => {}, now = Date.now, retryMs = 5 * 60_000 }) {
  let jobs = {};
  try { if (existsSync(file)) jobs = JSON.parse(readFileSync(file, 'utf8')).jobs ?? {}; } catch (e) { log(`checklist: ${file} unreadable (${e.message}); starting afresh`); }
  const save = () => {
    const keep = Object.entries(jobs).slice(-KEEP); jobs = Object.fromEntries(keep);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ jobs }, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file);
  };
  const tails = new Map();
  const queue = (id, fn) => { const t = (tails.get(id) ?? Promise.resolve()).then(fn).catch((e) => log(`checklist ${id}: ${e.message}`)); tails.set(id, t); return t; };

  const projectOf = (job) => registry.get(job?.projectId ?? '')?.id ?? (job?.repo ? registry.byPath(job.repo)?.id ?? null : null);
  const owes = (e) => !e.started || (!!e.end && !e.ended);
  const running = (project, not) => Object.entries(jobs).filter(([id, e]) => id !== not && e.project === project && e.started && !e.end);

  // What this build is called in the list. A private build of an ordinary project may only be named by a line that is already there.
  function label(e) {
    if (e.task) return e.task;
    const p = registry.get(e.project);
    if (e.private && !p?.local) return 'a private build';
    return cleanText(e.asked, 140) || 'a build';
  }
  function bind(e, text) {
    const hit = findOpen(text, e.wanted ?? e.asked);
    if (hit) e.task = hit.text;
    return hit;
  }
  async function writeStart(id, e) {
    let nowLine;
    await lists.change(e.project, (text) => {
      bind(e, text);
      nowLine = cleanText(`Building: ${label(e)}`);
      return setNow(text, nowLine);
    }, { by: 'checklist' });
    e.now = nowLine; e.started = true; save();
  }
  async function writeEnd(id, e) {
    const { state, landed, unfinished, why } = e.end, p = registry.get(e.project);
    const others = running(e.project, id);
    await lists.change(e.project, (text) => {
      const at = lists.stamp(), hit = bind(e, text);
      let out = text, line;
      if (state === 'done' && unfinished) line = `${landed ? 'merged, but not finished' : 'ended unfinished, nothing merged'}: ${label(e)}`;
      else if (state === 'done' && landed) {
        if (hit) out = setDone(out, hit, true);
        const lost = e.task && !hit && !readList(out).done.some((t) => sameText(t.text, e.task));
        line = `shipped: ${label(e)}${lost ? ' (its task is no longer in the list)' : ''}`;
      } else if (state === 'done') line = `finished without shipping: ${label(e)}`;
      else if (state === 'failed') line = `build failed: ${label(e)}${why && !(e.private && !p?.local) ? ` (${why})` : ''}`;
      else line = `build ${state}: ${label(e)}`;
      out = addLog(out, line, at);
      // Now is only taken back if it still says what this build wrote there.
      if (e.now && sameText(readList(out).now, e.now)) out = setNow(out, others.length ? others.at(-1)[1].now : '');
      return out;
    }, { by: 'checklist' });
    e.ended = true; save();
  }
  async function flush(id) {
    const e = jobs[id]; if (!e || !registry.get(e.project)) return;
    // A build that ended before its start could be written (the device was away) only gets its ending.
    if (!e.started && e.end) { e.started = true; save(); }
    if (!e.started) await writeStart(id, e);
    if (e.end && !e.ended) await writeEnd(id, e);
  }

  // From the pipeline (ports.progress), with a copy of the job.
  function progress(job, change) {
    if (change?.type !== 'state' || !job?.id || !LANES.has(job.lane)) return Promise.resolve();
    const project = jobs[job.id]?.project ?? projectOf(job);
    if (!project) return Promise.resolve();
    const final = FINAL.has(job.state);
    let e = jobs[job.id];
    if (!e) {
      e = jobs[job.id] = { project, private: !!job.local, wanted: job.request?.task ? String(job.request.task) : null, asked: requestLine(job.request?.text), task: null, now: null, started: false, end: null, ended: false, at: now() };
    }
    if (final && !e.end) e.end = { state: job.state, landed: !!job.landed, unfinished: !!job.unfinished, why: job.state === 'failed' ? firstSentence(job.outcome?.text) : '' };
    if (!final && e.end) Object.assign(e, { end: null, ended: false, started: false }); // the same job set going again
    save();
    return queue(job.id, () => flush(job.id));
  }
  const retry = () => Promise.all(Object.entries(jobs).filter(([, e]) => owes(e)).map(([id]) => queue(id, () => flush(id))));
  const timer = retryMs ? setInterval(() => { retry().catch(() => {}); }, retryMs) : null;
  timer?.unref?.();

  return {
    progress, retry,
    // Builds under way for a project: [{ jobId, task }]. task is null when the build is not one of the list's lines.
    running: (project) => running(project).map(([jobId, e]) => ({ jobId, task: e.task ?? e.wanted ?? null, label: label(e) })),
    // A line was reworded: the builds for it follow.
    renamed(project, from, to) {
      let hit = false;
      for (const e of Object.values(jobs)) {
        if (e.project !== project || e.ended) continue;
        for (const k of ['task', 'wanted']) if (e[k] && sameText(e[k], from)) { e[k] = to; hit = true; }
      }
      if (hit) save();
    },
    settled: (id) => tails.get(id) ?? Promise.resolve(),
    stop: () => { if (timer) clearInterval(timer); },
  };
}
