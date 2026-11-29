// Routes: pipeline (core/pipeline). The signed-in owner, or the operator key (a 600 file in Neon's config folder that works
// only from inside the container, for scripts), can list jobs, start one (a job, a quick fix or a brainstorm; a job may
// come with a plan written by hand), answer a job's card, and cancel it. Phase 3 puts the cards in the chat; these stay
// for Settings and scripts. Returns NEXT when the request is not one of these.
import { NEXT } from './next.mjs';
import { CARD_CHOICES } from '../../pipeline/runner.mjs';

const summary = (j) => ({
  id: j.id, lane: j.lane, state: j.state, createdAt: j.createdAt, updatedAt: j.updatedAt, request: { text: j.request.text },
  card: j.card ? { id: j.card.id, kind: j.card.kind, choices: CARD_CHOICES[j.card.kind], data: j.card.data } : null,
  steps: j.steps.map(({ id, kind, title, role, currentRole, state, roleAttempts }) => ({ id, kind, title, role, currentRole, state, roleAttempts })),
  worktree: j.worktree ? { device: j.worktree.device, root: j.worktree.root, branch: j.worktree.branch } : null,
  blocked: j.blocked ? { reason: j.blocked.reason } : null, outcome: j.outcome, counters: j.counters,
});

export async function pipelineRoutes({ pipeline, pipelineChat, json, body }, { req, res, parts, who }) {
  if (parts[0] !== 'pipeline' || !['jobs', 'intake'].includes(parts[1])) return NEXT;
  if (parts[1] === 'intake') { // the intake decider's shadow log: what it would have done with each message (no message text is kept)
    if (!(who.kind === 'ui' || who.scope === 'pipeline')) return json(res, 403, { error: 'the pipeline is for the signed-in user only' });
    if (!pipeline?.intake) return json(res, 404, { error: 'the intake decider is not running' });
    return req.method === 'GET' ? json(res, 200, pipeline.intake.recent(50)) : json(res, 405, { error: 'method not allowed' });
  }
  const ctl = pipeline?.control;
  if (!ctl) return json(res, 404, { error: 'the pipeline is not running' });
  if (!(who.kind === 'ui' || who.scope === 'pipeline')) return json(res, 403, { error: 'the pipeline is for the signed-in user only' });
  const [, , id, action] = parts;
  try {
    if (!id && req.method === 'GET') return json(res, 200, { jobs: ctl.list().map(summary) });
    if (!id && req.method === 'POST') {
      const b = await body(req, 200000);
      const jid = await ctl.start({ lane: b.lane ?? 'job', request: { text: String(b.text ?? ''), from: who.user }, local: b.local === true, plan: b.plan ?? null });
      await ctl.settled(jid); // so the reply already shows the plan card (or the first run)
      return json(res, 201, { job: summary(ctl.get(jid)) });
    }
    const job = ctl.get(id);
    if (!job) return json(res, 404, { error: 'no such job' });
    if (!action && req.method === 'GET') return json(res, 200, { job, events: ctl.events(id).slice(-300) });
    if (action === 'answer' && req.method === 'POST') { const b = await body(req, 20000); await ctl.answer(id, String(b.card ?? ''), String(b.choice ?? ''), { note: String(b.note ?? '') }); pipelineChat?.answered(String(b.card), String(b.choice), who.user); await ctl.settled(id); return json(res, 200, { job: summary(ctl.get(id)) }); }
    if (action === 'cancel' && req.method === 'POST') { await ctl.cancel(id, `Cancelled by ${who.user}.`); return json(res, 200, { job: summary(ctl.get(id)) }); }
    return json(res, 405, { error: 'method not allowed' });
  } catch (e) { return json(res, 400, { error: String(e?.message ?? e).slice(0, 2000) }); }
}
