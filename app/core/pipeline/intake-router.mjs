// Intake (docs/NEON-PIPELINE-PLAN.md, "0. Intake", phase 4). Three modes, picked in Settings > Intake:
//   - shadow:  the decider only logs what it would have done.
//   - suggest: (2026-11-29) passive. Before the chat answers a message, the decision model (decider-s1.mjs: a System One
//              model on the GPU machine's 3060) gives the probability that it is work. Past the threshold, the chat engine gets a private note
//              saying so, and may ask the user whether to start a job, quick fix or brainstorm; only the user's tap on the
//              hand_off card starts one. What the user then starts (or not) becomes a labelled example: it learns over time.
//   - live:    acts by itself (below). Kept, but locked behind the bar.
// Live mode, as first built: shadow until the owner switches it to live in Settings >
// Intake, and live can only be switched on while the last check against the owner's labelled messages meets the bar: that
// is enforced here, not in the page.
// Live: each main-chat message also goes to the decider (Strata, local: it may read anything), alongside the chat's own reply.
// Code acts on the answer:
//   - job, fix or brainstorm, with confidence >= MIN_CONFIDENCE: the chat's reply is stopped and that lane starts with the message;
//   - ask, or job/fix/brainstorm with less confidence: the reply stands, and a card offers the lanes (or "just chat");
//   - chat: nothing.
// A message from a private or local engine, or from a chat marked /student, starts its lane local-only. `/chat <message>` and the
// other lane commands never reach the decider (routes/chat.mjs).
// Only a message that STARTS something is considered (intake.mjs starterOf: the first after 10 minutes of quiet, or in a new chat
// segment). Anything else carries on the conversation in progress and stays with it, in shadow too. The decider also gets the
// exchange just before the message, as context.
import { OWNER_ID } from '../config/index.mjs';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { starterOf } from './intake.mjs';

export const BAR = Object.freeze({ agree: 0.9, chatToWork: 0, minChecked: 30 });
export const MIN_CONFIDENCE = 0.7;
const WORK = ['job', 'fix', 'brainstorm'];

// Does a check (intake-labels results) clear the bar for going live? { ok, why }
export function meetsBar(r, bar = BAR) {
  if (!r) return { ok: false, why: 'Run a check against your labelled messages first.' };
  if (r.valid < bar.minChecked) return { ok: false, why: `Check at least ${bar.minChecked} labelled messages (the last check had ${r.valid}).` };
  const pct = r.right / r.valid;
  if (pct < bar.agree) return { ok: false, why: `It agrees with you on ${Math.round(pct * 100)}%; the bar is ${Math.round(bar.agree * 100)}%.` };
  if (r.chatToWork > bar.chatToWork) return { ok: false, why: `It turned ${r.chatToWork} chat message${r.chatToWork > 1 ? 's' : ''} into work; the bar is none.` };
  return { ok: true, why: `It agrees with you on ${Math.round(pct * 100)}% of ${r.valid} and turned no chat into work.` };
}

// What came before a message the chat just took: the latest main-chat events (oldest first), ending with it.
export function situation(events, text, { users = [OWNER_ID, 'owner'] } = {}) {
  const own = (e) => e.type === 'message' && e.data?.role === 'user' && e.actor?.kind === 'user' && users.includes(e.actor?.id);
  let i = events.length - 1; while (i >= 0 && !(own(events[i]) && String(events[i].data?.text ?? '').trim() === String(text).trim())) i -= 1;
  const msg = i >= 0 ? events[i] : { at: new Date().toISOString(), segment: events.at(-1)?.segment ?? null };
  let prev = null, reply = null;
  for (let k = (i >= 0 ? i : events.length) - 1; k >= 0; k -= 1) { const e = events[k]; if (own(e)) { prev = e; break; } if (!reply && e.type === 'message' && e.data?.role === 'assistant' && e.data?.text) reply = e; }
  return starterOf(prev, reply, msg);
}

export const DEFAULT_THRESHOLD = 0.5; // P(work) for a note; Kev-4B with context on the owner's 62 labels: 34 notes, 27 right, 27 of 39 work caught, 7 on chat
const VERB = { job: 'a job', fix: 'a quick fix', brainstorm: 'a brainstorm' };
// The private note for the chat engine. lane: the decision model's best lane (or null when it only says "work").
export function noteText(lane, { earlier = false } = {}) {
  const what = lane === 'brainstorm' ? 'something to think through before building (a brainstorm)' : lane === 'fix' ? 'a small change to code or a file (a quick fix)' : lane === 'job' ? 'something to build over several steps (a job)' : 'work to build or change (a job or a quick fix), or something to brainstorm';
  return `[Neon intake, private: a local decision model thinks the user's ${earlier ? 'previous' : 'newest'} message may be ${what}. It is often wrong. Only if you agree, and it isn't already under way in this conversation, ask the user in a sentence whether they'd like to start it that way; they may not know yet, and that's fine. If they want to, call hand_off (it shows them a card to confirm). Otherwise ignore this note and never mention it.]`;
}

export function createIntakeRouter({ file, intake, decider = null, labels = null, control, brainstorm = null, cards, recent = () => [], bar = BAR, minConfidence = MIN_CONFIDENCE, now = () => Date.now(), log = () => {} }) {
  let state = existsSync(file) ? (() => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } })() : null;
  state ??= { mode: 'shadow', setBy: null, setAt: null };
  state.threshold ??= DEFAULT_THRESHOLD; state.outcomes ??= { notes: 0, started: 0, startedAfterNote: 0, declined: 0 };
  const judge = decider ?? intake; // the decision model when there is one; Strata (intake.mjs) otherwise
  const workOf = (d) => (typeof d.decision.work === 'number' ? d.decision.work : WORK.includes(d.decision.lane) ? 1 : 0);
  let pending = null, last = null; // pending: a note that came too late for its own turn; last: the latest suggestion, for its outcome
  const save = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  const check = () => meetsBar(labels?.get().results ?? null, bar);
  const NAME = { job: 'a job', fix: 'a quick fix', brainstorm: 'a brainstorm' };

  // Start a lane with a chat message that was already shown in the chat.
  async function start(lane, text, user, local, { repo = null, projectId = null, task = null } = {}) {
    if (lane === 'brainstorm') { if (!brainstorm) throw new Error('brainstorms are not set up here'); return brainstorm.start(text, user, { local, echo: false }); }
    if (lane === 'job' || lane === 'fix') return control.start({ lane, request: { text, from: user, ...(repo ? { repo } : {}), ...(task ? { task } : {}) }, local, ...(projectId ? { projectId } : {}) });
    throw new Error(`unknown lane ${lane}`);
  }

  return {
    status: () => ({ mode: state.mode, setBy: state.setBy, setAt: state.setAt, bar, minConfidence, meets: check(), threshold: state.threshold, outcomes: state.outcomes, decider: decider ? { url: decider.url, model: decider.model ?? null } : null }),
    setMode(mode, by = 'owner') {
      if (!['shadow', 'suggest', 'live'].includes(mode)) throw Object.assign(new Error('The mode is shadow, suggest or live.'), { status: 400 });
      if (mode === 'live') { const m = check(); if (!m.ok) throw Object.assign(new Error(`Not yet: ${m.why}`), { status: 409 }); }
      Object.assign(state, { mode, setBy: by, setAt: new Date(now()).toISOString() }); save();
      log(`intake: ${mode} (set by ${by})`);
      return this.status();
    },
    setThreshold(t, by = 'owner') {
      const n = Number(t); if (!(n >= 0.05 && n <= 0.95)) throw Object.assign(new Error('The threshold is between 0.05 and 0.95.'), { status: 400 });
      Object.assign(state, { threshold: Math.round(n * 100) / 100, thresholdBy: by }); save(); return this.status();
    },
    // Suggest mode, before the chat answers: the private note for the chat engine, or null. Waits for the decision model at
    // most waitMs; a later answer rides on the next message instead. Every decision is logged (no text) for the numbers.
    async noteFor(text, { user = 'owner', waitMs = 3000 } = {}) {
      if (state.mode !== 'suggest') return null;
      const carried = pending && now() - pending.at < 15 * 60000 ? pending.text : null; pending = null;
      const { context } = situation(recent(), text);
      const asked = Promise.resolve(judge.decide(text, { context })).catch((e) => ({ ok: false, error: e.message, ms: 0 })).then((d) => {
        const p = d.ok ? workOf(d) : null, noted = p != null && p >= state.threshold;
        intake.record?.(text, d, { user, acted: noted ? 'note' : d.ok ? 'chat' : 'none' });
        if (noted) { state.outcomes.notes += 1; save(); }
        last = { at: now(), text, context, p, lane: d.ok ? d.decision.lane : null, noted, outcome: null };
        return noted ? noteText(WORK.includes(d.decision.lane) ? d.decision.lane : null) : null;
      });
      let timer; const late = new Promise((r) => { timer = setTimeout(() => r(undefined), waitMs); });
      const note = await Promise.race([asked, late]); clearTimeout(timer);
      if (note === undefined) { asked.then((n) => { if (n) pending = { text: noteText(last?.lane && WORK.includes(last.lane) ? last.lane : null, { earlier: true }), at: now() }; }); return carried; }
      return [carried, note].filter(Boolean).join('\n') || null;
    },
    // What the user did, which is how the decision model learns. started: a lane began from a hand_off card or a command (/job,
    // /fix, /brainstorm); its message becomes a labelled example. declined: "Not now" on a card (counted, never a label: it may
    // only mean later). text: the user's own words when they typed the command; otherwise the message the suggestion was about.
    outcome(kind, { lane = null, text = null, local = false } = {}) {
      if (kind === 'declined') { state.outcomes.declined += 1; if (last) last.outcome = 'declined'; save(); return null; }
      if (kind !== 'started' || !WORK.includes(lane)) return null;
      state.outcomes.started += 1;
      const recentSuggestion = last && now() - last.at < 30 * 60000 ? last : null;
      if (recentSuggestion?.noted && !recentSuggestion.outcome) state.outcomes.startedAfterNote += 1;
      if (recentSuggestion) recentSuggestion.outcome = 'started';
      save();
      const said = text ?? recentSuggestion?.text; if (!said || !labels?.addOutcome) return null;
      const context = text ? situation(recent(), text).context : recentSuggestion.context;
      return labels.addOutcome({ text: said, at: new Date(now()).toISOString(), context, label: lane, local });
    },
    start,
    // A main-chat message that went to the chat. cancel(): stops the chat's reply. localRunner: the chat itself is on a local model.
    async handle(text, { user = 'owner', local = false, localRunner = false, cancel = async () => {} } = {}) {
      if (state.mode === 'suggest') return { acted: 'suggest' }; // noteFor did its part before the chat answered
      const { starter, context } = situation(recent(), text);
      if (!starter) return { acted: 'continuation' }; // carries on the conversation in progress: never routed, never even asked
      if (state.mode !== 'live') {
        if (decider) Promise.resolve(decider.decide(text, { context })).then((d) => intake.record?.(text, d, { user, acted: 'shadow' })).catch(() => {});
        else if (!localRunner) intake.shadow(text, { user, context }); // Strata's shadow never competes with a local chat for the one slot
        return { acted: 'shadow' };
      }
      const d = await judge.decide(text, { context });
      if (!d.ok) { intake.record?.(text, d, { user, acted: 'none' }); return { acted: 'none' }; }
      const { lane, confidence } = d.decision;
      if (lane === 'chat') { intake.record?.(text, d, { user, acted: 'chat' }); return { acted: 'chat' }; }
      if (WORK.includes(lane) && confidence >= minConfidence && !(lane === 'brainstorm' && brainstorm?.active())) {
        intake.record?.(text, d, { user, acted: lane });
        try { await cancel(); } catch (e) { log(`intake: stopping the reply failed: ${e.message}`); }
        cards.note(`That reads like ${NAME[lane]}, so I stopped the chat reply and started it. If it wasn't, cancel it on its card${lane === 'brainstorm' ? ' (or send /chat)' : ''}.`, { local });
        await start(lane, text, user, local);
        return { acted: lane };
      }
      intake.record?.(text, d, { user, acted: 'card' });
      cards.laneCard({ text, user, local, suggest: lane });
      return { acted: 'card' };
    },
  };
}
