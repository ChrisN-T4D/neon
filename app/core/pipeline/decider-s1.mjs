// The intake decision model (docs/NEON-PIPELINE-PLAN.md, "0. Intake"): a System One decision model (the format of TypeSafe's Jev,
// served locally by llama.cpp's /v1/systemone), not a chat model. It returns calibrated probabilities instead of text, which is
// what passive suggestions need: Strata, a chat model, said 0.9 on every answer, right or wrong (the owner's labels, 2026-11-29).
// It runs on the GPU machine's 3060 and is local, so it may read any message, student data included.
// One request asks two questions about the same message, read once: which lane (choice) and "is this work?" (yes/no).
// work = 1 - P(chat) from the lane question, read WITH the exchange before it: on the owner's labels (2026-11-29, Kev-4B on the GPU machine's
// 3060) that flagged 34, 27 of them rightly, catching 27 of 39 work messages, and the context is what tells a request apart from
// carrying on with work already under way. The yes/no answer (workYes) is logged beside it, to compare as the labels grow.
export const LANES = Object.freeze(['chat', 'brainstorm', 'fix', 'job']);
export const ROUTE_QUESTION = Object.freeze({
  type: 'choice',
  instructions: 'Neon is a personal assistant that can chat, brainstorm, make small fixes and build bigger jobs. Which of these fits the user\'s newest message? Earlier turns are context only.',
  criteria: Object.freeze({
    chat: 'Answered in a reply, or a one-off action: a question, looking something up, home control, checking or restarting something, or carrying on with what Neon just did or offered (go ahead, deploy, continue, a correction).',
    brainstorm: 'Exploring ideas or options with no single right answer; thinking something through before deciding what to build.',
    fix: 'One small, specific change to code or a file in a repository: a bug, a typo, a label, a style tweak, one function.',
    job: 'Building or changing something across several steps or files, that has to be built, tested and shipped.',
  }),
});
export const WORK_QUESTION = Object.freeze({ type: 'noul', instructions: 'Is the user\'s newest message asking Neon to build, change or fix something, or to think through options for something to build, rather than just answering, doing a quick one-off, or carrying on with what is already under way?' });

// Where it is (modules/decision: the Decision model add-on). NEON_DECIDER_URL wins; else the module's settings in config/modules.json,
// when the add-on is on; else none, and Strata decides. -> { url, model, source } | null
export function deciderFrom({ env = {}, on = false, module = null } = {}) {
  if (env.NEON_DECIDER_URL) return { url: env.NEON_DECIDER_URL, model: env.NEON_DECIDER_MODEL || null, source: 'NEON_DECIDER_URL' };
  if (on && module?.url) return { url: String(module.url), model: module.model ? String(module.model) : null, source: 'the Decision model add-on' };
  return null;
}

// What the model reads: the newest message, and (when there is one) the exchange just before it as context.
export function stateOf(text, context = null) {
  const c = context && !context.hidden ? context : null;
  return `The user's newest message:\n${String(text).slice(0, 4000)}${c ? `\n\nJust before, for context only:\nThe user: ${c.you}\nNeon: ${c.neon || '(no reply)'}` : ''}`;
}

// decide(text, { context }) -> { ok, decision: { lane, work, probabilities, confidence, consult, build, why }, ms } | { ok: false, error, ms }.
// The shape matches intake.mjs's decide, so the router, the log and the Intake check use either one.
export function createSystemOneDecider({ url, model = null, fetchImpl = fetch, timeoutMs = 5000, now = () => Date.now() }) {
  const endpoint = `${String(url).replace(/\/+$/, '')}/v1/systemone`;
  return {
    url, model,
    async decide(text, { context = null } = {}) {
      const t0 = now();
      try {
        const r = await fetchImpl(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...(model ? { model } : {}), state: stateOf(text, context), questions: { route: ROUTE_QUESTION, work: WORK_QUESTION } }) });
        if (!r.ok) return { ok: false, error: `HTTP ${r.status}`, ms: now() - t0 };
        const j = await r.json(), route = j?.answers?.route, work = j?.answers?.work;
        if (!route || !LANES.includes(route.choice) || typeof work?.noul !== 'number') return { ok: false, error: 'the decision model gave no usable answer', ms: now() - t0 };
        const pChat = Number(route.probabilities?.chat ?? (route.choice === 'chat' ? 1 : 0));
        return { ok: true, ms: now() - t0, model: j.model ?? null, decision: { lane: route.choice, work: Math.max(0, Math.min(1, 1 - pChat)), workYes: work.noul, probabilities: route.probabilities ?? {}, confidence: route.confidence ?? null, consult: null, build: false, why: '' } };
      } catch (e) { return { ok: false, error: e?.name === 'TimeoutError' ? 'timed out' : String(e.message).slice(0, 200), ms: now() - t0 }; }
    },
  };
}
