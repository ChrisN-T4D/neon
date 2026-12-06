import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { pausedText } from '../policy/policy.mjs';

const bad = (m, status = 400) => { throw Object.assign(new Error(m), { status, tool: true }); };
const str = (v, name, min, max) => { if (typeof v !== 'string' || v.trim().length < min || v.length > max) bad(`${name} must be text of ${min}-${max} characters`); return v.trim(); };
const RUNNER_OF = { claude: 'claude-code', codex: 'codex', opencode: 'opencode', qwen: 'qwen', agy: 'agy', directlocal: 'direct-local' };

// ---- Answering an approval card from the phone. A card nobody answers in EXPIRY_MS is denied. `quick` cards are small, plainly worded
// changes that one tap on the notification (Approve / Deny) may decide; everything else, including any type this list does not know,
// is `details`: the notification only opens the card, and Approve is tapped on the card itself, after reading it.
export const EXPIRY_MS = 600000;
const QUICK_TYPES = new Set(['todo_add', 'todo_complete', 'todo_park', 'board_create_card', 'board_move_card']);
export const modeOf = (type) => (QUICK_TYPES.has(type) ? 'quick' : 'details');

// ---- Actions an assistant may PROPOSE. The assistant never holds write access: the shell validates the arguments, writes the words the user
// approves from those arguments (not from anything the model says), waits for their Approve, and only then carries the action out.
export function createExecutor({ actions, ha, board = null, boardProjects = async () => null, extra = {} }) {
  const list = (e) => { if (!ha.todos.includes(e)) bad(`entity must be one of ${ha.todos.join(', ')}`); return e; };
  const uid = (u) => { if (typeof u !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(u)) bad('bad item id'); return u; };
  const def = {
    todo_add: { help: '{ entity, text, due?: "YYYY-MM-DD" }: add a to-do', check: (a) => { const o = { entity: list(a.entity), text: str(a.text, 'text', 1, 200) }; if (a.due != null) { if (!/^\d{4}-\d{2}-\d{2}$/.test(a.due)) bad('due must be YYYY-MM-DD'); o.due = a.due; } return o; },
      say: (o) => [`Add the to-do "${o.text}" to ${o.entity}${o.due ? `, due ${o.due}` : ''}`], run: (o, who) => ha.todoAdd(who, o.entity, o.text, o.due ? { dueDate: o.due } : {}) },
    todo_complete: { help: '{ entity, uid, title? }: mark a to-do done', check: (a) => ({ entity: list(a.entity), uid: uid(a.uid), title: a.title == null ? null : str(a.title, 'title', 1, 200) }),
      say: (o) => [`Mark done: ${o.title ?? o.uid} (${o.entity})`], run: (o, who) => actions.todoComplete({ entity: o.entity, uid: o.uid }, who) },
    todo_park: { help: '{ entity, uid, days: 1|7, title? }: postpone a to-do', check: (a) => { if (![1, 7].includes(a.days)) bad('days must be 1 or 7'); return { entity: list(a.entity), uid: uid(a.uid), days: a.days, title: a.title == null ? null : str(a.title, 'title', 1, 200) }; },
      say: (o) => [`Park "${o.title ?? o.uid}" for ${o.days === 1 ? 'a day' : 'a week'}`], run: (o, who) => actions.todoPark({ entity: o.entity, uid: o.uid, days: o.days }, who) },
    board_create_card: { help: '{ project, title, description?, priority?: low|medium|high|critical }: create a Board card in the backlog', check: (a) => { const o = { project: str(a.project, 'project', 1, 80), title: str(a.title, 'title', 1, 200) }; if (a.description != null) o.description = str(a.description, 'description', 0, 2000); if (a.priority != null) { if (!['low', 'medium', 'high', 'critical'].includes(a.priority)) bad('priority must be low, medium, high or critical'); o.priority = a.priority; } return o; },
      say: (o) => [`Create a Board card "${o.title}" in ${o.project}${o.priority ? ` (${o.priority} priority)` : ''}`, ...(o.description ? [`Description: ${o.description.slice(0, 200)}${o.description.length > 200 ? '…' : ''}`] : [])], run: (o) => board('board_create_card', o) },
    board_move_card: { help: '{ card, column: backlog|in-progress|review|done, title? }: move a Board card', check: (a) => { if (!['backlog', 'in-progress', 'review', 'done'].includes(a.column)) bad('column must be backlog, in-progress, review or done'); return { card: str(a.card, 'card', 1, 80), column: a.column, title: a.title == null ? null : str(a.title, 'title', 1, 200) }; },
      say: (o) => [`Move the Board card "${o.title ?? o.card}" to ${o.column}`], run: (o) => board('board_move_card', { card: o.card, column: o.column }) },
  };
  if (!ha?.todos?.length) for (const k of ['todo_add', 'todo_complete', 'todo_park']) delete def[k];
  if (!board) for (const k of ['board_create_card', 'board_move_card']) delete def[k]; // no Job Board wired in // no Home Assistant lists: nothing to propose
  Object.assign(def, extra); // e.g. gateway_call: approvals created by the gateway, whose result goes back to the assistant
  return {
    followUp: (type) => !!def[type]?.followUp,
    types: Object.keys(def), help: () => Object.entries(def).map(([k, v]) => `${k} ${v.help}`).join('\n'),
    async prepare(type, args) {
      const d = def[type]; if (!d) bad(`unknown action '${type}'. Known: ${Object.keys(def).join(', ')}`);
      const o = d.check(args ?? {});
      if (type === 'board_create_card') { const known = await boardProjects(); if (known && !known.some((p) => p === o.project || p.toLowerCase() === o.project.toLowerCase())) bad(`unknown Board project '${o.project}'. Known: ${known.join(', ')}`); }
      const alt = d.alt?.(o) ?? null; // a second way to say yes, worded by the shell ("Always: not private")
      return { args: o, say: d.say(o), ...(alt ? { alt: String(alt).slice(0, 60) } : {}) };
    },
    async run(type, args, who, opts) { const d = def[type]; const r = await d.run(args, who, opts); return typeof r === 'string' ? r.slice(0, 6000) : 'done'; },
  };
}

// ---- Open questions and approvals. State lives here (persisted), so every screen agrees and an answer can only be used once.
export class Asks {
  constructor({ dir, executor, now = Date.now }) { this.file = join(dir, 'asks.json'); this.executor = executor; this.now = now; this.items = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}; }
  // ---- The pause. While a card is waiting for the user, the engine that raised it may not do anything else: every tool call it makes is refused
  // (checkPaused) until the card is answered or the user starts a new turn (release). Held in memory only: a restart kills every run anyway.
  // The chat manager listens (watch) so it can end the run itself instead of trusting the model to stop.
  // A call comes from the main chat or from one document session (who.docSession, set from that session's own token). The pause, the card and its
  // answer belong to that session only: a card raised while working on a document never pauses or lands in the main chat, and the other way round.
  #held = new Map(); #watchers = [];
  watch(w) { this.#watchers.push(w); return () => { const i = this.#watchers.indexOf(w); if (i >= 0) this.#watchers.splice(i, 1); }; } // returns the way to stop watching
  static session(who) { return (typeof who === 'object' && (who?.docSession || who?.projectSession || who?.herdrJob?.session)) || 'main'; } // a project's own conversation (who.projectSession) or Herdr job session
  static #asker(who) {
    if (typeof who === 'string') return who;
    if (who?.herdrJob?.job) return `${who.user}@herdr:${who.herdrJob.job}`;
    const own = who.docSession ?? who.projectSession;
    return own ? `${who.user}@${own}` : who.user;
  }
  #hold(id, who, kind) { const h = { askId: id, asker: Asks.#asker(who), runner: RUNNER_OF[who.user] ?? null, session: Asks.session(who), kind, ...(who?.herdrJob?.job ? { herdrJob: who.herdrJob.job } : {}) }; this.#held.set(id, h); for (const w of [...this.#watchers]) w.raised?.(h); }
  // -> null (go ahead) | { askId, kind, asker, runner }. A refused attempt is reported to the watchers (a run that keeps calling tools is ended).
  checkPaused(who) { // who: the caller ({ user, docSession? }) or just the engine's user name
    const asker = Asks.#asker(who);
    for (const [id, h] of this.#held) {
      const a = this.items[id]; if (!a || (a.status !== 'open' && a.status !== 'answering')) { this.#held.delete(id); continue; }
      if (h.asker === asker) { for (const w of [...this.#watchers]) w.refused?.(h); return h; }
    }
    return null;
  }
  // One card at a time per engine (and per session): a second one raised by a parallel call that slipped in before the pause is refused too.
  #assertFree(who) { const asker = Asks.#asker(who); for (const [id, h] of this.#held) { const a = this.items[id]; if (h.asker === asker && a && (a.status === 'open' || a.status === 'answering')) bad(pausedText(h.kind)); } }
  // A new turn for this engine in this session (or Stop): its old cards stay open and can still be answered, but they no longer block it.
  release(runner, session = 'main') { for (const [id, h] of this.#held) if (h.runner === runner && h.session === session) this.#held.delete(id); }
  #save() { const keep = Object.entries(this.items).sort((a, b) => a[1].at - b[1].at).slice(-200); this.items = Object.fromEntries(keep); const temp=this.file+'.tmp'; writeFileSync(temp,JSON.stringify(this.items),{flush:true}); renameSync(temp,this.file); }
  open() { return Object.entries(this.items).filter(([, a]) => a.status === 'open').map(([id, a]) => ({ id, kind: a.kind, question: a.question, at: a.at, session: a.session ?? 'main', ...(a.kind === 'approval' ? { mode: modeOf(a.type), ...(a.alt ? { alt: a.alt } : {}), expires: a.expires } : {}) })); }
  // What a caller may know about one card without the held arguments: used to decide whether a phone notification may approve it. null = no such card.
  peek(id) { const a = this.items[id]; return a ? { kind: a.kind, status: a.status, ...(a.kind === 'approval' ? { type: a.type, mode: modeOf(a.type), expires: a.expires } : {}) } : null; }
  // The card's own words (the first line the user saw), for a notice that has to say which card it is about. null = no such card.
  questionOf(id) { const a = this.items[id]; return a ? String(a.question ?? '') : null; }
  // The newest card of one conversation that waits on a private-data override, for an "override" the user TYPES (server/routes/chat.mjs).
  privateCard(session = 'main') {
    const hit = Object.entries(this.items).filter(([, a]) => a.status === 'open' && a.kind === 'approval' && !this.#expired(a) && (a.session ?? 'main') === session && a.args?.args?.studentOverride).sort((x, y) => y[1].at - x[1].at)[0];
    return hit ? { id: hit[0], alt: hit[1].alt ?? null, tool: hit[1].args.tool, question: hit[1].question } : null;
  }
  // How a card was settled ("Approved", "Denied", "Expired, denied", ...), for the Auto Review shadow log. null = no such card or still open.
  answerOf(id) { const a = this.items[id]; return a && a.status === 'answered' ? String(a.answer ?? '') : null; }
  // Past its expiry (cards saved before expiries existed never expire).
  #expired(a) { return a.kind === 'approval' && a.status === 'open' && typeof a.expires === 'number' && this.now() >= a.expires; }
  #event(type, data, actor, id) { return { v: 1, id, at: new Date(this.now()).toISOString(), workspace: 'chat', type, actor, dataClass: 'normal', data }; }

  buildQuestion(args, who) {
    const question = str(args.question, 'question', 1, 400); let options = args.options ?? [];
    if (!Array.isArray(options) || options.length > 6 || options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 60)) bad('options must be up to 6 short strings');
    options = options.map((o) => o.trim()); this.#assertFree(who);
    const id = `ask-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    this.items[id] = { kind: 'question', question, options, status: 'open', at: this.now(), runner: RUNNER_OF[who.user] ?? null, asker: Asks.#asker(who), session: Asks.session(who), ...(who?.herdrJob?.job ? { herdrJob: who.herdrJob.job } : {}) }; this.#save(); this.#hold(id, who, 'question');
    return this.#event('ask.question', { askId: id, kind: 'question', question, ...(options.length ? { options } : {}) }, { kind: 'agent', id: who.user, class: who.class }, id);
  }

  async buildApproval(args, who) {
    const { args: clean, say, alt = null } = await this.executor.prepare(args.type, args.args);
    const reason = args.reason == null ? '' : str(args.reason, 'reason', 0, 300);
    this.#assertFree(who); // after the await above: the check and the hold below happen in one synchronous step
    const id = `ask-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const question = say[0];
    const at = this.now();
    this.items[id] = { kind: 'approval', question, details: say.slice(1), type: args.type, args: clean, ...(alt ? { alt } : {}), status: 'open', at, expires: at + EXPIRY_MS, runner: RUNNER_OF[who.user] ?? null, asker: Asks.#asker(who), session: Asks.session(who), ...(who?.herdrJob?.job ? { herdrJob: who.herdrJob.job } : {}), followUp: this.executor.followUp(args.type) }; this.#save(); this.#hold(id, who, 'approval');
    return this.#event('ask.question', { askId: id, kind: 'approval', question, options: ['Approve', ...(alt ? [alt] : []), 'Deny'], ...(alt ? { alt } : {}), mode: modeOf(args.type), expires: at + EXPIRY_MS, ...(say.length > 1 ? { details: say.slice(1) } : {}), ...(reason ? { reason } : {}) }, { kind: 'agent', id: who.user, class: who.class }, id);
  }

  // The user's decision. Returns the ask.answer event, plus a follow-up message for the assistant when it needs the answer (questions).
  async answer(id, { choice, text }, person, onRegistered = null) {
    const a = this.items[id]; if (!a) throw bad('unknown question', 404);
    if (a.status !== 'open') throw bad('already answered', 409);
    if (this.#expired(a)) return this.#expire(id, a); // too late: whatever was pressed, the card was already denied
    a.status = 'answering'; // closes the door on a double click while an action runs
    const actor = { kind: 'user', id: person }; let data, full = '';
    try {
      if (a.kind === 'approval') {
        const alt = choice === 'Alt' && !!a.alt; // the card's second yes
        if (alt) choice = 'Approve';
        if (choice !== 'Approve' && choice !== 'Deny') throw bad('choose Approve or Deny');
        if (choice === 'Deny') data = { askId: id, text: 'Denied', choice, outcome: 'denied' };
        else {
          // Persist approval before performing any side effect.
          const said = alt ? `Approved (${a.alt})` : 'Approved';
          a.decision={choice:'Approve',person,at:this.now(),...(alt?{alt:true}:{})}; a.execution='registered'; a.answer=said; this.#save();
          if(onRegistered) await onRegistered({event:this.#event('ask.answer',{askId:id,text:'Approval saved; execution pending',choice:'Approve',outcome:'approved'},actor,'approved-'+id),session:a.session??'main',type:a.type,args:a.args});
          await new Promise(resolve=>setImmediate(resolve));
          a.execution='started'; this.#save();
          try { const result = await this.executor.run(a.type, a.args, person, alt ? { alt: true } : undefined); full = result; data = { askId: id, text: said, choice, outcome: 'done', result: String(result).slice(0, 300) }; } catch (e) { full = String(e.message || e); data = { askId: id, text: 'Approved, but it failed', choice, outcome: 'error', result: full.slice(0, 200) }; } }
      } else {
        const answer = choice != null ? str(choice, 'choice', 1, 200) : str(text, 'text', 1, 2000);
        if (choice != null && !(a.options ?? []).includes(answer)) throw bad('that is not one of the options');
        data = { askId: id, text: answer, ...(choice != null ? { choice: answer } : {}), outcome: 'answered' };
      }
    } catch (e) { if(!a.decision) a.status='open'; throw e; }
    if(a.decision) a.execution=data.outcome;
    a.status = 'answered'; a.answer = data.text; const h = this.#held.get(id); if (h) for (const w of [...this.#watchers]) w.answered?.(h); /* the manager ends a run still winding down before the pause lifts */ this.#held.delete(id); this.#save();
    return { event: this.#event('ask.answer', data, actor, `ans-${id}`), runner: a.runner, session: a.session ?? 'main', ...(a.herdrJob ? { herdrJob: a.herdrJob } : {}), followUp: a.kind === 'question' ? `[Answer to your question "${a.question.slice(0, 160)}"] ${data.text}` : a.followUp ? (data.outcome === 'denied' ? `[The user denied your proposal: "${a.question.slice(0, 160)}". Do not do it; ask what they would prefer.]` : `[Result of the action the user approved ("${a.question.slice(0, 160)}")]\n${String(full).slice(0, 4000)}`) : null };
  }

  // An approval nobody answered in time is denied; the assistant that raised it is told (when it waits for the outcome) so it can ask again.
  #expire(id, a) {
    const data = { askId: id, text: 'Expired, denied', choice: 'Deny', outcome: 'expired' };
    a.status = 'answered'; a.answer = data.text; const h = this.#held.get(id); if (h) for (const w of [...this.#watchers]) w.answered?.(h); this.#held.delete(id); this.#save();
    return { event: this.#event('ask.answer', data, { kind: 'system', id: 'timeout' }, `ans-${id}`), runner: a.runner, session: a.session ?? 'main', ...(a.herdrJob ? { herdrJob: a.herdrJob } : {}), followUp: a.followUp ? `[Your proposal "${a.question.slice(0, 160)}" expired: the user did not answer in time, so it was denied and nothing was done. Do not do it unless they ask again.]` : null };
  }
  recoverInterrupted() {
    const out=[];
    for(const [id,a] of Object.entries(this.items)) {
      if(a.status!=='answering'||!a.decision)continue;
      a.status='answered';a.execution='unknown';a.answer='Approved; execution outcome unknown after restart';
      // followUp: the engine that asked was waiting for this result and never got it; the server tells it after start-up (chat/board-notices.mjs restartNotices)
      out.push({session:a.session??'main',runner:a.runner??null,...(a.herdrJob?{herdrJob:a.herdrJob}:{}),event:this.#event('ask.answer',{askId:id,text:a.answer,choice:'Approve',outcome:'interrupted',result:'Approval saved; completion not recorded. Check before retrying.'},{kind:'system',id:'recovery'},'interrupted-'+id),
        followUp:a.followUp?`Neon went down while it was carrying out the action the user had approved ("${String(a.question??'').slice(0,160)}"), so whether it finished is not recorded. Check its effect before retrying it (if the action was the restart itself, it worked).`:null});
    }
    if(out.length)this.#save();return out;
  }
  // Denies every card past its expiry and returns one { event, runner, followUp } per card for the server to publish. Called on a timer.
  expireDue() { return Object.entries(this.items).filter(([, a]) => this.#expired(a)).map(([id, a]) => this.#expire(id, a)); }
}
