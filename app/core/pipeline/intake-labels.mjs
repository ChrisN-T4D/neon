// The intake set (docs/NEON-PIPELINE-PLAN.md, "Intake set"): about 50 of the owner's real chat messages, each labelled chat,
// brainstorm, fix or job by the owner, so the decider can be checked before it routes anything. Neon picks the messages from
// the main chat log, spread over its whole span; only messages the owner typed, marked normal, without files, and not a
// command or a scheduled reminder are picked (never student or private ones, never the Board's notices). They are kept in
// DATA on this machine. Only the local decider reads them: never a cloud engine, memory or the vault.
// Only messages that START something are picked (intake.mjs starterOf: the first after 10 minutes of quiet or in a new chat
// segment), because only those are ever routed; each comes with the exchange just before it, which the decider sees too.
import { OWNER_ID } from '../config/index.mjs';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { starterOf } from './intake.mjs';

export const LANES = Object.freeze(['chat', 'brainstorm', 'fix', 'job']);
const LABELS = new Set([...LANES, 'skip']);
// The same fingerprint as the shadow log (intake.mjs), so the two can be matched up.
export const fingerprint = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 12);

// A chat-log event that may go in the set: { at, text } or null.
export function eligible(e, { users = [OWNER_ID, 'owner'] } = {}) {
  if (e?.type !== 'message' || e.data?.role !== 'user' || e.dataClass !== 'normal' || e.actor?.kind !== 'user' || !users.includes(e.actor?.id)) return null;
  if (e.data.attachments?.length) return null;
  const text = String(e.data.text ?? '').trim();
  if (text.length < 3 || text.length > 2000 || text.startsWith('/') || /^\[(Scheduled|Board|Neon)\b/i.test(text)) return null;
  return { at: e.at, text };
}

export function createIntakeLabels({ chatLog, file, decide = null, users, now = () => Date.now(), log = () => {} }) {
  let state = existsSync(file) ? (() => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } })() : null;
  state ??= { v: 2, sampledAt: null, items: [], check: null };
  const save = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  const iso = () => new Date(now()).toISOString();

  // Every eligible message in the log that starts something, oldest first, each text once (its latest time), with the exchange
  // just before it. The exchange is kept only when both its halves are ordinary (never student or private). The log is large: read
  // line by line.
  async function candidates() {
    if (!existsSync(chatLog)) return [];
    const seen = new Map(); let prev = null, reply = null;
    const rl = createInterface({ input: createReadStream(chatLog, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.includes('"type":"message"')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== 'message') continue;
      if (e.data?.role === 'assistant') { if (e.data.text) reply = e; continue; }
      if (e.data?.role !== 'user' || e.actor?.kind !== 'user' || !(users ?? [OWNER_ID, 'owner']).includes(e.actor?.id)) continue;
      const m = eligible(e, { users });
      if (m) {
        const { starter, gapMin, context } = starterOf(prev, reply, e);
        if (starter) {
          const clean = context && prev.dataClass === 'normal' && (!reply || reply.dataClass === 'normal') ? context : context ? { gapMin, newSegment: context.newSegment, hidden: true } : null;
          const id = fingerprint(m.text); seen.delete(id); seen.set(id, { id, ...m, context: clean });
        }
      }
      prev = e; reply = null;
    }
    return [...seen.values()];
  }
  // The results of the last check: how often the decider agrees with the labels, and where it doesn't.
  function results() {
    const rows = state.items.filter((i) => LANES.includes(i.label) && i.decision);
    if (!rows.length) return null;
    const ok = rows.filter((i) => i.decision.lane), per = {};
    for (const l of LANES) { const r = ok.filter((i) => i.label === l); per[l] = { n: r.length, right: r.filter((i) => i.decision.lane === l).length }; }
    const right = ok.filter((i) => i.decision.lane === i.label).length;
    const misses = ok.filter((i) => i.decision.lane !== i.label).map((i) => ({ id: i.id, label: i.label, lane: i.decision.lane, why: i.decision.why ?? '' }));
    const ms = ok.map((i) => i.decision.ms).filter(Number.isFinite).sort((a, b) => a - b);
    // Suggest mode: a note when P(work) >= t. For each t: how many notes, how many rightly on work (not chat), how much work caught.
    const scored = ok.filter((i) => typeof i.decision.work === 'number'), workN = scored.filter((i) => i.label !== 'chat').length, notes = {};
    const at = (t) => { const f = scored.filter((i) => i.decision.work >= t), hit = f.filter((i) => i.label !== 'chat').length; return { notes: f.length, right: hit, caught: hit, work: workN, chat: f.length - hit }; };
    for (const t of [0.3, 0.4, 0.5, 0.6, 0.7]) notes[t] = at(t);
    // The suggested threshold: notes have to be worth reading, so at least 3 in 4 must be right, and no more than a third of the chat
    // messages may get one (otherwise the chat engine is nudged to ask about nearly everything). Within that, catch the most work.
    // If no threshold manages both, the one whose notes are most often right. (F1 was tried first: on the owner's labels it picked 0.35,
    // which put a note on 21 of his 23 chat messages.)
    let suggested = null;
    if (scored.length >= 20 && workN) {
      const chatN = scored.length - workN, grid = []; for (let t = 0.2; t <= 0.81; t += 0.05) grid.push({ t: Math.round(t * 100) / 100, ...at(t) });
      const fine = grid.filter((x) => x.notes && x.right / x.notes >= 0.75 && (!chatN || x.chat / chatN <= 1 / 3));
      const pick = fine.length ? fine.reduce((a, b) => (b.right > a.right || (b.right === a.right && b.t > a.t) ? b : a))
        : grid.filter((x) => x.notes).reduce((a, b) => (b.right / b.notes > a.right / a.notes ? b : a), grid.find((x) => x.notes) ?? grid[0]);
      suggested = pick?.t ?? null;
    }
    return {
      notes: scored.length ? notes : null, suggestedThreshold: suggested,
      checked: rows.length, right, valid: ok.length, invalid: rows.length - ok.length, per, misses,
      unsure: ok.filter((i) => i.decision.lane === 'ask').length,
      // The costly mistake: a plain chat message turned into work (a card for something that only needed an answer).
      chatToWork: ok.filter((i) => i.label === 'chat' && ['fix', 'job'].includes(i.decision.lane)).length,
      workToChat: ok.filter((i) => ['fix', 'job'].includes(i.label) && i.decision.lane === 'chat').length,
      medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null,
    };
  }
  const view = () => {
    const counts = Object.fromEntries([...LABELS].map((l) => [l, state.items.filter((i) => i.label === l).length]));
    return { items: state.items.map(({ id, at, text, context, label, decision, source }) => ({ id, at, text, context: context ?? null, label: label ?? null, decision: decision ?? null, source: source ?? (label ? 'you' : null) })), counts,
      fromOutcomes: state.items.filter((i) => i.source === 'outcome').length, unlabelled: state.items.filter((i) => !i.label).length,
      sampledAt: state.sampledAt, check: state.check, results: results(), decider: !!decide };
  };

  // A set picked before messages were limited to starters (v1): pick again in the background. Labels on starter messages stay;
  // skips are cleared, because those were skipped for want of the context the cards now show.
  const upgrading = state.v !== 2 && state.items.length ? Promise.resolve().then(() => api.sample({ size: 60, clearSkips: true })).then(() => log('intake labels: re-picked as starter messages with context')).catch((e) => log(`intake labels: re-pick failed: ${e.message}`)) : null;
  const api = {
    get: view,
    ready: () => upgrading ?? Promise.resolve(),
    // Learning (intake-router.mjs outcome): a message the owner went on to start as a job, fix or brainstorm becomes a labelled example.
    // A label the owner gave by hand always wins. Never from a student or private chat (local): those never enter the set.
    addOutcome({ text, at = iso(), context = null, label, local = false }) {
      if (local || !LANES.includes(label)) return null;
      const t = String(text ?? '').trim(); if (t.length < 3) return null;
      const id = fingerprint(t), item = state.items.find((i) => i.id === id);
      if (item) { if (item.source === 'you' && item.label) return { id, added: false, kept: item.label }; Object.assign(item, { label, source: 'outcome' }); }
      else state.items.push({ id, at, text: t.slice(0, 2000), context: context ?? null, label, source: 'outcome' });
      save(); log(`intake labels: learned a ${label} example`);
      return { id, added: !item };
    },
    // Pick messages: keep every labelled one that still starts something (with its context refreshed), and fill up to `size` with
    // fresh ones spread over the log's whole span. clearSkips: skipped ones come back (they were skipped for want of context).
    async sample({ size = 60, clearSkips = false } = {}) {
      const all = await candidates(), byId = new Map(all.map((m) => [m.id, m]));
      const keep = state.items.filter((i) => i.label && !(clearSkips && i.label === 'skip') && (byId.has(i.id) || i.source === 'outcome')).map((i) => (byId.has(i.id) ? { ...i, context: byId.get(i.id).context } : i)), have = new Set(keep.map((i) => i.id)); // learned examples stay even mid-conversation
      const pool = all.filter((m) => !have.has(m.id)), want = Math.max(0, Math.min(200, size) - keep.length), picked = [];
      if (pool.length <= want) picked.push(...pool); // fewer than wanted: all of them
      else for (let k = 0; k < want; k += 1) picked.push(pool[Math.floor((k * pool.length) / want)]); // else spread evenly over the whole span
      const fresh = [...new Map(picked.map((m) => [m.id, m])).values()].map(({ id, at, text, context }) => ({ id, at, text, context, label: null }));
      state.items = [...keep, ...fresh].sort((a, b) => String(a.at).localeCompare(String(b.at)));
      state.v = 2; state.sampledAt = iso(); save();
      log(`intake labels: ${keep.length} kept, ${fresh.length} picked from ${all.length} eligible messages`);
      return view();
    },
    label(id, label) {
      const item = state.items.find((i) => i.id === id); if (!item) throw Object.assign(new Error('That message is no longer in the set.'), { status: 404 });
      if (label !== null && !LABELS.has(label)) throw Object.assign(new Error(`A label is one of ${[...LABELS].join(', ')}.`), { status: 400 });
      item.label = label; item.source = label ? 'you' : null; save();
      return view();
    },
    // Run the decider over every labelled message, one at a time, in the background. GET shows how far it got.
    check() {
      if (!decide) throw Object.assign(new Error('The decider needs the local model (Settings > Engines).'), { status: 409 });
      if (state.check?.running) return view();
      const todo = state.items.filter((i) => LANES.includes(i.label));
      if (!todo.length) throw Object.assign(new Error('Label some messages first.'), { status: 400 });
      state.check = { running: true, startedAt: iso(), done: 0, total: todo.length }; save();
      (async () => {
        for (const item of todo) {
          const d = await Promise.resolve(decide(item.text, { context: item.context?.hidden ? null : item.context })).catch((e) => ({ ok: false, error: e.message, ms: 0 }));
          item.decision = d.ok ? { lane: d.decision.lane, work: typeof d.decision.work === 'number' ? d.decision.work : null, workYes: d.decision.workYes ?? null, consult: d.decision.consult ?? null, build: !!d.decision.build, confidence: d.decision.confidence, why: d.decision.why, ms: d.ms, at: iso() } : { lane: null, error: String(d.error ?? 'no answer').slice(0, 200), ms: d.ms, at: iso() };
          state.check.done += 1; save();
        }
      })().catch((e) => log(`intake labels: check failed: ${e.message}`)).finally(() => { state.check = { ...state.check, running: false, finishedAt: iso() }; save(); });
      return view();
    },
  };
  return api;
}
