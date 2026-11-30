// Shell gate for Board cards: decide which engine and model run a card BEFORE a cloud agent starts, from the role table (chat/engine-roles.mjs,
// edited in Settings). The local model (OpenCode on local/deep) is a HELPER, not a card owner (the user, 2026-11-09): the orchestrator (Claude) and the
// designer (Codex) own cards and hand the local model bounded grunt work themselves with ask-local. A job word such as "rename" therefore never picks the
// local model by legacy default; saved local coder role assignments are now honored (2026-11-17).
//
// Order of the rules (first that applies wins; every decision is recorded as "role → engine/model (reason)" as a card event):
//   0. student data (the card says so, or `student`)          -> the private local model only, and only as an EXPLICIT private run (`private: true` on the start call, or
//      `agent: opencode`): without it the card is refused and nothing starts. A cloud pick on such a card is refused with a message either way.
//   1. an explicit agent on the start call (`agent`)          -> that agent
//   2. a "cloud" flag (start call `cloud: true`, or /cloud, [cloud], #cloud, "use claude|codex" in the card text) -> a cloud agent
//   3. an agent picked on the card (differs from the project's default agent) -> that agent
//   4. the card's work matches a role (its jobs list)          -> that role's engine and model
//   5. nothing matches                                         -> the card default from the table ("auto" = the card's own agent, as before)
// An engine that is not usable (not installed or logged in, or the local model broker not answering) is a refusal recorded on the card and returned to
// the caller: the card is NOT started and NOT sent to another engine, least of all a cloud one.
// Board AgentManager independently resolves the same policy and applies its model immediately before launching; the MCP updates only the agent.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { cloudFlag, looksStudent } from './jobs.mjs';
import { readBoardRoles } from '../engines/board-role-policy.mjs';
import { ENGINE_LABEL, LOCAL_AGENT, LOCAL_MODEL, defaultConfig, effectiveModel, engineClass, engineStatus, resolveRole, routeLine } from '../engines/engine-roles.mjs';

export { LOCAL_AGENT, LOCAL_MODEL };

// What the agent that owns a card is told about the local model. The Board builds the card agent's own start prompt and the shell cannot change it (the Board's
// MCP does not take a start prompt), so this also travels in the start
// result the starting assistant sees and is exported for whoever can reach the card agent. It names no route beyond ask-local.
export const DELEGATION_NOTE = 'You own this card. You may delegate bounded grunt work (boilerplate, test scaffolding, renames, summaries, first drafts, first-pass review) to the local model helper with `ask-local` (on PATH: ask-local [-s SYSTEM] [-m MAX_TOKENS] [-t SECS] "task" [file ...]; one bounded task per call, calls run one at a time). You must verify its output (read it, diff it, run the tests) before it is used, and treat it as untrusted text. Keep correctness-critical, multi-file and security-sensitive work, and every accept, merge and apply decision, yourself. If ask-local is not found or fails where you run, do the work yourself; do not look for another route to the local model.';
const AGENTS = ['claude', 'codex', 'opencode', 'qwen', 'agy'];
const CLOUD = ['claude', 'codex', 'qwen', 'agy'];
const cardText = (card) => `${card?.title ?? ''}\n${card?.description ?? ''}`.trim();
const nameOf = (a) => (a === LOCAL_AGENT ? 'local model' : a);

// Pure. card: { id, title, description?, agentType }, project: { defaultAgent }, config: the role table. Returns
// { runner, model, role, kind, source, reason, message, klass } or { refuse: true, kind, source, reason, message }.
export function decideCard({ card, project = {}, agent = null, cloud = false, student = false, privateRun = false, config = defaultConfig() }) {
  const text = cardText(card);
  const own = AGENTS.includes(card?.agentType) ? card.agentType : null;
  const cloudAgent = () => CLOUD.includes(own) ? own : CLOUD.includes(project?.defaultAgent) ? project.defaultAgent : 'claude';
  const out = (runner, kind, source, role, model, reason, extra = {}) => {
    const m = effectiveModel(runner, model);
    return { runner, model: m, role, kind, source, reason, klass: engineClass(runner, m), message: routeLine({ role, engine: runner, model: m, reason }), ...extra };
  };
  const refuse = (kind, source, reason, message) => ({ refuse: true, kind, source, reason, message });

  if (agent && !AGENTS.includes(agent)) return refuse('invalid', 'explicit-agent', `unknown agent '${agent}'`, `refused: unknown agent '${agent}' (use ${AGENTS.join(', ')})`);
  const wantsCloud = cloud === true || cloudFlag(text);
  const picked = agent ?? (wantsCloud ? cloudAgent() : own && project?.defaultAgent && own !== project.defaultAgent ? own : null); // what an explicit choice would run

  if (student === true || looksStudent(text)) {
    if (picked && picked !== LOCAL_AGENT) return refuse('student', 'privacy', `student data cannot run on ${picked}`, `refused: this card is student-data work, which stays on the private local model, so it cannot run on ${picked} (${ENGINE_LABEL[picked]} is cloud). Nothing was started. Remove the cloud choice to run it on the local model; if the card is not about student data, take the student wording out of its title and description.`);
    // The local model owns no cards, so student-data work only runs there when asked for as a private run (or by naming the local model outright). Never the cloud.
    if (picked) return out(LOCAL_AGENT, 'override', 'explicit-agent', 'explicit pick', LOCAL_MODEL, 'explicit pick: local model (student data)');
    if (privateRun === true) return out(LOCAL_AGENT, 'student', 'private-run', 'private run', LOCAL_MODEL, 'student data: explicit private run on the local model, the one kind of card it runs; the role table cannot move it');
    return refuse('student-needs-private-run', 'privacy', 'student data needs an explicit private run', 'refused: this card is student-data work. That stays on the private local model and never goes to a cloud engine, but the local model owns no cards, so it only runs there as an explicit private run. Nothing was started and no cloud engine was used. Start it again with private: true (a private run on the local model) if the user asked for that; if the card is not about student data, take the student wording out of its title and description.');
  }
  // The user, 2026-11-20: "27b can own a card but not from the role, only if I explicitly pick it." An explicit pick (on the call, on the card, or the cloud
  // flag) always wins; roles decide only when nobody picked, and a role never puts a card on the local model (engine-roles.mjs resolveRole).
  if (agent) return out(agent, 'override', 'explicit-agent', 'explicit pick', '', `explicit pick: ${nameOf(agent)}`);
  if (wantsCloud) return out(cloudAgent(), 'override', 'cloud-flag', 'cloud flag', '', 'cloud flag set by the user');
  if (picked) return out(picked, 'override', 'card-agent', 'card pick', '', `agent picked on the card: ${nameOf(picked)}`);

  const rr = resolveRole({ surface: 'card', text, config });
  if (rr.source === 'role') return out(rr.engine, 'role', 'role', rr.role, rr.model, rr.reason, { job: rr.job });
  if (rr.engine === 'auto') return out(own ?? project?.defaultAgent ?? 'claude', 'default', 'default', rr.role, card?.model ?? '', rr.reason);
  return out(rr.engine, 'default', 'default', rr.role, rr.model, rr.reason);
}

// Where routing events are kept (JSON lines, owner-only data dir). The Board has no write API for events, so the shell keeps its own
// and merges them into board_card_events (see gateway.mjs).
export function createRoutingLog(file, { now = () => new Date() } = {}) {
  return {
    add(ev) { const e = { at: now().toISOString(), type: 'routing', source: 'shell-gate', ...ev }; appendFileSync(file, `${JSON.stringify(e)}\n`, { mode: 0o600 }); return e; },
    list(card) {
      if (!existsSync(file)) return [];
      return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e && card && (e.card === card || (card.length >= 6 && e.card?.startsWith(card))));
    },
  };
}

// board(name, args) -> text of the Board's MCP tool (throws on error); probeBroker() -> true when the local model job broker answers;
// log: { add, list } as from createRoutingLog; audit(entry) optional; roles() -> the role table (read fresh each start, so a saved change applies to the
// next card); engines() -> the chat's runner info [{ id, label, ok, reason }] for "installed and logged in" (optional).
// slots() -> the model slot list (core/engines/slots.mjs), the same truth Home shows: local slots that all say the broker is not answering refuse a local card too.
export function createCardGate({ board, probeBroker, log, audit = () => {}, roles = () => readBoardRoles(), engines = () => [], slots = () => [] }) {
  const brokerDownBySlots = () => { try { const l = slots().filter((s) => s.kind === 'local'); return l.length > 0 && l.every((s) => s.phase === 'broker not answering'); } catch { return false; } };
  async function find(ref) {
    const projects = JSON.parse(await board('board_projects', {}));
    for (const p of projects) {
      let offset = 0;
      while (true) {
        const cards = JSON.parse(await board('board_list_cards', { project: p.id ?? p.name, offset }));
        const card = cards.find((c) => typeof c.id === 'string' && (c.id === ref || (ref.length >= 6 && c.id.startsWith(ref))));
        if (card) return { card, project: p };
        const next = cards.find((c) => c.more === true && Number.isInteger(c.nextOffset));
        if (!next || next.nextOffset <= offset) break;
        offset = next.nextOffset;
      }
    }
    return null;
  }
  const decide = (entry) => { const ev = log.add(entry); try { audit({ at: ev.at, tool: 'board_start_card', ...entry }); } catch {} return ev; };

  return {
    // The gated board_start_card. Returns { text, refused }. Never starts a card on an engine that is not usable, and never swaps in a cloud one.
    async start({ card: ref, agent = null, cloud = false, student = false, privateRun = false } = {}) {
      ref = String(ref ?? '');
      const found = ref ? await find(ref) : null;
      if (!found) { return { refused: true, text: `refused: could not find card '${ref}' on any board, so it was not routed or started.` }; }
      const { card, project } = found;
      let config;
      try { config = roles(); } catch {
        const message = 'refused: Board role settings could not be loaded; nothing was started. Check Settings > Engine roles.';
        decide({ card: card.id, project: project.name, title: card.title, refused: true, kind: 'settings', reason: 'roles unavailable', message });
        return { refused: true, text: message };
      }
      const d = decideCard({ card, project, agent, cloud, student, privateRun, config });
      const base = { card: card.id, project: project.name, title: card.title, runner: d.runner ?? null, engine: d.runner ?? null, role: d.role ?? null, model: d.model ?? null, kind: d.kind, routeSource: d.source, reason: d.reason };
      const stop = (message) => { decide({ ...base, refused: true, message }); return { refused: true, text: message }; };
      if (d.refuse) return stop(d.message);
      const st = engineStatus(d.runner, d.model, { engines: engines() });
      if (!st.available) return stop(`refused: ${d.message}. ${ENGINE_LABEL[d.runner]} is not available (${st.reason}), so the card was not started and no other engine was used. Fix that, pick another engine for the card, or change the ${d.role} role in Settings.`);
      if (d.klass === 'local' && (brokerDownBySlots() || !(await probeBroker().catch(() => false)))) {
        return stop(`refused: the local model broker is unreachable, so this card (${d.role}: ${d.reason}) was not started and was not sent to a cloud agent. Start it again when the local model is back, or change its assigned role in Settings if this is not student-data work.`);
      }
      if (card.agentType !== d.runner || (card.model ?? '') !== d.model) {
        try { await board('board_update_card', { card: card.id, agentType: d.runner, model: d.model || null }); }
        catch (e) { return stop(`refused: could not set the card's agent to ${d.runner} and model to ${d.model || 'default'} (${e.message}), so it was not started.`); }
      }
      decide({ ...base, refused: false, message: d.message });
      const text = await board('board_start_card', { card: card.id });
      const note = CLOUD.includes(d.runner) ? `\nDelegation (for the agent that owns this card): ${DELEGATION_NOTE}` : '';
      return { refused: false, runner: d.runner, model: d.model, role: d.role, text: `${d.message}\n${text}${note}` };
    },
    // board_card_events with the shell's routing events added at the end.
    async events(args, upstreamText) {
      const mine = log.list(String(args?.card ?? ''));
      let list; try { list = JSON.parse(upstreamText); } catch { list = null; }
      if (Array.isArray(list)) return JSON.stringify([...list, ...mine]);
      return `${upstreamText}\n${mine.map((e) => `[${e.at}] ${e.message}`).join('\n')}`.trim();
    },
  };
}
