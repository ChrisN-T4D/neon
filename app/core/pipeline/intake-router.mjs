// Intake, live (docs/NEON-PIPELINE-PLAN.md, "0. Intake", phase 4). Shadow until the owner switches it to live in Settings >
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
export function situation(events, text, { users = ['owner', 'owner'] } = {}) {
  const own = (e) => e.type === 'message' && e.data?.role === 'user' && e.actor?.kind === 'user' && users.includes(e.actor?.id);
  let i = events.length - 1; while (i >= 0 && !(own(events[i]) && String(events[i].data?.text ?? '').trim() === String(text).trim())) i -= 1;
  const msg = i >= 0 ? events[i] : { at: new Date().toISOString(), segment: events.at(-1)?.segment ?? null };
  let prev = null, reply = null;
  for (let k = (i >= 0 ? i : events.length) - 1; k >= 0; k -= 1) { const e = events[k]; if (own(e)) { prev = e; break; } if (!reply && e.type === 'message' && e.data?.role === 'assistant' && e.data?.text) reply = e; }
  return starterOf(prev, reply, msg);
}

export function createIntakeRouter({ file, intake, labels = null, control, brainstorm = null, cards, recent = () => [], bar = BAR, minConfidence = MIN_CONFIDENCE, now = () => Date.now(), log = () => {} }) {
  let state = existsSync(file) ? (() => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } })() : null;
  state ??= { mode: 'shadow', setBy: null, setAt: null };
  const save = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  const check = () => meetsBar(labels?.get().results ?? null, bar);
  const NAME = { job: 'a job', fix: 'a quick fix', brainstorm: 'a brainstorm' };

  // Start a lane with a chat message that was already shown in the chat.
  async function start(lane, text, user, local) {
    if (lane === 'brainstorm') { if (!brainstorm) throw new Error('brainstorms are not set up here'); return brainstorm.start(text, user, { local, echo: false }); }
    if (lane === 'job' || lane === 'fix') return control.start({ lane, request: { text, from: user }, local });
    throw new Error(`unknown lane ${lane}`);
  }

  return {
    status: () => ({ mode: state.mode, setBy: state.setBy, setAt: state.setAt, bar, minConfidence, meets: check() }),
    setMode(mode, by = 'owner') {
      if (!['shadow', 'live'].includes(mode)) throw Object.assign(new Error('The mode is shadow or live.'), { status: 400 });
      if (mode === 'live') { const m = check(); if (!m.ok) throw Object.assign(new Error(`Not yet: ${m.why}`), { status: 409 }); }
      Object.assign(state, { mode, setBy: by, setAt: new Date(now()).toISOString() }); save();
      log(`intake: ${mode} (set by ${by})`);
      return this.status();
    },
    start,
    // A main-chat message that went to the chat. cancel(): stops the chat's reply. localRunner: the chat itself is on a local model.
    async handle(text, { user = 'owner', local = false, localRunner = false, cancel = async () => {} } = {}) {
      const { starter, context } = situation(recent(), text);
      if (!starter) return { acted: 'continuation' }; // carries on the conversation in progress: never routed, never even asked
      if (state.mode !== 'live') { if (!localRunner) intake.shadow(text, { user, context }); return { acted: 'shadow' }; } // shadow never competes with a local chat for the one slot
      const d = await intake.decide(text, { context });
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
