import { redact } from '../../policy/policy.mjs';
import { bad, trunc } from '../util.mjs';

export function register({ cardGate, tools, log }) {
  // The shell gate for Board cards (chat/card-gate.mjs): starting a card first decides which engine and model run it, and the decision shows in the card's events.
  if (cardGate && tools.has('board_start_card')) {
    const start = tools.get('board_start_card');
    start.inputSchema = { type: 'object', properties: { card: { type: 'string' }, agent: { type: 'string', enum: ['claude', 'codex', 'opencode'], description: 'Explicit agent for this start; overrides the shell gate. Only when the user named one.' }, cloud: { type: 'boolean', description: 'The user asked for a cloud agent.' }, private: { type: 'boolean', description: 'The user asked for a private run: a private-data card runs on the private local model. Only when the user asked.' } }, required: ['card'] };
    start.description = `${start.description ?? ''} The shell picks the engine and model from the user's role table (Settings > Engine roles: orchestrator, designer, ...) by the card's kind of work. The local model owns no cards: grunt work (boilerplate, test scaffolding, renames) goes to the orchestrator, who may delegate it with ask-local. Private-data cards never run in the cloud and start only with private: true (a private run on the local model). If the chosen engine is unavailable the card is not started and no other engine is used.`.trim().slice(0, 700);
    start.handler = async (a, caller) => {
      const r = await cardGate.start({ card: a?.card, agent: a?.agent ?? null, cloud: a?.cloud === true, privateRun: a?.private === true });
      log(caller, 'board_start_card', 'safe', trunc(JSON.stringify(a ?? {}), 160), r.refused ? 'refused' : `routed:${r.runner}${r.role ? `:${r.role}` : ''}`);
      if (r.refused) bad(r.text);
      return { text: redact(r.text).slice(0, 60000) };
    };
    const evs = tools.get('board_card_events');
    if (evs) { const inner = evs.handler; evs.handler = async (a, caller) => { const r = await inner(a, caller); return { ...r, text: redact(await cardGate.events(a, r.text)).slice(0, 60000) }; }; }
  }
}
