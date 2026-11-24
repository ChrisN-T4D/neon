// "Done" for the Home page: what the user (and the assistants working for them) finished recently, built only from records that carry a time.
// Nothing here is estimated. Every item is one dated record in a log the shell already keeps:
//   audit.jsonl   todo.complete, memory.approve / memory.reject (Home actions), board_move_card to "done" (assistants moving a card through the gateway)
//   main.jsonl    ask.answer by the user (a question or approval answered), run.finished with reason "done" (an assistant run finished)
//   events.jsonl  grade_done (a paper graded), feedback_exported
// STUDENT RULE: papers and feedback are COUNTED only. No path, file name, student name or text leaves this file.
// What it cannot see: cards the user drags to Done by hand on the Board (the Board stores no completion time), and work done outside the shell.
import { open } from 'node:fs/promises';

const CHUNK = 4 * 1024 * 1024;

// Read a JSONL file from the end, one line at a time, until a line older than `sinceMs` shows up (or `maxBytes` is read).
// `pick(line)` gets the raw line and returns an item or null; cheap substring tests go there, before any JSON.parse.
async function scanBack(file, sinceMs, pick, { maxBytes = 96 * 1024 * 1024 } = {}) {
  let fh;
  try { fh = await open(file, 'r'); } catch (e) { if (e.code === 'ENOENT') return { items: [], missing: true }; throw e; }
  const items = [];
  try {
    const { size } = await fh.stat();
    let pos = size, scanned = 0, carry = Buffer.alloc(0);
    while (pos > 0 && scanned < maxBytes) {
      const len = Math.min(CHUNK, pos); pos -= len; scanned += len;
      const buf = Buffer.alloc(len); await fh.read(buf, 0, len, pos);
      let whole = Buffer.concat([buf, carry]), body = whole;
      if (pos > 0) { const nl = whole.indexOf(0x0a); if (nl < 0) { carry = whole; continue; } carry = whole.subarray(0, nl); body = whole.subarray(nl + 1); } else carry = Buffer.alloc(0);
      const lines = body.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) { if (!lines[i]) continue; const it = pick(lines[i]); if (it) items.push(it); }
      const first = lines.find(Boolean); // the oldest line in this chunk: once it is older than the window (with slack for late writes) nothing earlier is needed
      if (first) { try { const at = Date.parse(JSON.parse(first).at); if (at < sinceMs - 3600e3) break; } catch { /* a torn first line: keep reading */ } }
    }
  } finally { await fh.close(); }
  return { items };
}

const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const inWindow = (at, sinceMs, untilMs) => { const t = Date.parse(at); return t >= sinceMs && t <= untilMs ? t : null; };

export function doneSource({ auditFile, chatFile, days = 7, ttlMs = 30000 }) {
  let cache = null; // the chat log is large; one scan per half minute is plenty for a dashboard
  return async ({ now = new Date() } = {}) => {
    if (cache && Date.now() - cache.at < ttlMs && Math.abs(cache.now - now.getTime()) < ttlMs) return cache.value;
    const untilMs = now.getTime(), sinceMs = untilMs - days * 86400e3, items = [], problems = [];
    const lane = async (name, file, pick) => { try { const r = await scanBack(file, sinceMs, pick); /* a log that does not exist yet (a fresh install) is simply empty */ items.push(...r.items); } catch (e) { problems.push(`${name}: ${e.message}`); } };
    await Promise.all([
      lane('audit', auditFile, (line) => {
        if (!line.includes('"todo.complete"') && !line.includes('"memory.approve"') && !line.includes('"memory.reject"') && !line.includes('"board_move_card"')) return null;
        const e = parse(line); if (!e) return null; const at = inWindow(e.at, sinceMs, untilMs); if (at == null) return null;
        if (e.op === 'todo.complete') return { kind: 'todo', at };
        if (e.op === 'memory.approve' || e.op === 'memory.reject') return { kind: 'memory', at };
        if (e.tool === 'board_move_card' && e.outcome === 'ok') { const s = parse(e.summary ?? ''); if (s?.column === 'done' && typeof s.card === 'string') return { kind: 'card', at, ref: s.card }; }
        return null;
      }),
      lane('chat', chatFile, (line) => {
        const ans = line.includes('"type":"ask.answer"'), run = !ans && line.includes('"type":"run.finished"');
        if (!ans && !run) return null;
        const e = parse(line); if (!e) return null; const at = inWindow(e.at, sinceMs, untilMs); if (at == null) return null;
        if (ans) return e.actor?.kind === 'user' ? { kind: 'answer', at } : null;
        return e.data?.reason === 'done' ? { kind: 'run', at } : null;
      }),
    ]);
    const value = { items: items.sort((a, b) => b.at - a.at), problems };
    cache = { at: Date.now(), now: now.getTime(), value };
    return value;
  };
}

import { TZ } from '../config/index.mjs';
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }); // made once: building one per record froze the server for a fifth of a second on every rebuild
const dayKey = (ms) => DAY.format(new Date(ms));
const FINISHED = ['card', 'todo', 'paper', 'feedback', 'memory', 'answer']; // things the user got off their plate; agent runs are counted apart

// Turn the dated records into the Home summary. `boardDone` is the Board's current Done column ({ id, title, project }): a card counts only if
// it is still in Done, and its title comes from there (the audit log has an id only). A card moved to Done twice is one card.
export function summarizeDone({ items = [], boardDone = [], now = new Date(), windowHours = 24, days = 7 }) {
  const nowMs = now.getTime(), since = nowMs - windowHours * 3600e3;
  const byId = (ref) => boardDone.find((c) => c.id === ref || (ref.length >= 6 && c.id.startsWith(ref)));
  const seen = new Set(), cards = [];
  const kept = items.filter((i) => {
    if (i.kind !== 'card') return true;
    const c = byId(i.ref); if (!c || seen.has(c.id)) return false;
    seen.add(c.id); cards.push({ title: c.title, project: c.project, at: new Date(i.at).toISOString() }); return true;
  });
  const counts = Object.fromEntries([...FINISHED, 'run'].map((k) => [k, 0]));
  for (const i of kept) if (i.at >= since) counts[i.kind]++;
  const total = FINISHED.reduce((n, k) => n + counts[k], 0);
  const perDay = new Map();
  for (const i of kept) if (FINISHED.includes(i.kind)) perDay.set(dayKey(i.at), (perDay.get(dayKey(i.at)) ?? 0) + 1);
  const strip = [];
  for (let d = days - 1; d >= 0; d--) { const ms = nowMs - d * 86400e3, key = dayKey(ms); strip.push({ date: key, label: new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: TZ }).format(ms), total: perDay.get(key) ?? 0 }); }
  return {
    window: { hours: windowHours, since: new Date(since).toISOString(), label: `Last ${windowHours} hours` },
    counts, total, strip,
    cards: cards.filter((c) => Date.parse(c.at) >= since).slice(0, 5), // newest first, because `items` is
    weekTotal: strip.reduce((n, d) => n + d.total, 0),
  };
}
