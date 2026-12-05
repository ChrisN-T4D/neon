// Routes: pipeline (core/pipeline). The signed-in owner, or the operator key (a 600 file in Neon's config folder that works
// only from inside the container, for scripts), can list jobs, start one (a job, a quick fix or a brainstorm; a job may
// come with a plan written by hand), answer a job's card, and cancel it. Phase 3 puts the cards in the chat; these stay
// for Settings and scripts. Returns NEXT when the request is not one of these.
import { NEXT } from './next.mjs';
import { CARD_CHOICES } from '../../pipeline/runner.mjs';
import { ENGINES, ENGINE_MODELS, KIND_LABELS, STEP_KINDS, defaultPipeline, validatePipeline } from '../../pipeline/config.mjs';

const summary = (j) => ({
  id: j.id, lane: j.lane, ...(j.backend ? { backend: j.backend } : {}), state: j.state, createdAt: j.createdAt, updatedAt: j.updatedAt, request: { text: j.request.text, ...(j.request.task ? { task: j.request.task } : {}) }, projectId: j.projectId ?? null, repo: j.repo ?? null,
  card: j.card ? { id: j.card.id, kind: j.card.kind, choices: j.card.choices ?? CARD_CHOICES[j.card.kind], data: j.card.data } : null,
  steps: (j.steps ?? []).map(({ id, kind, title, role, currentRole, state, roleAttempts }) => ({ id, kind, title, role, currentRole, state, roleAttempts })),
  worktree: j.worktree ? { device: j.worktree.device, root: j.worktree.root, branch: j.worktree.branch } : null,
  ...(j.herdr ? { herdr: { workspaceId: j.herdr.workspaceId, label: j.herdr.label, leadKind: j.herdr.leadKind, panes: j.herdr.panes ?? [] } } : {}),
  blocked: j.blocked ? { reason: j.blocked.reason } : null, outcome: j.outcome, counters: j.counters,
  // A Herdr build's own report (core/pipeline/herdr-report.mjs): unfinished is set when parts are open or disputed or there is
  // no report. checking: a second model is reading the report against the changes before the Ship card opens.
  ...(j.backend === 'herdr' ? { unfinished: ['awaiting_ship_card', 'shipping', 'done'].includes(j.state) ? j.unfinished ?? null : null, reportSummary: j.report?.summary ?? null, checking: !!j.checking && j.state === 'working' } : {}),
});

export async function pipelineRoutes({ pipeline, pipelineChat, intakeRouter, json, body }, { req, res, parts, who }) {
  if (parts[0] !== 'pipeline' || !['jobs', 'intake', 'config', 'quota'].includes(parts[1])) return NEXT;
  if (parts[1] === 'quota') { // Live 5h/weekly quota & cooldown status + manual cooldown control. Signed-in owner or operator key.
    if (!(who.kind === 'ui' || who.scope === 'pipeline')) return json(res, 403, { error: 'the pipeline is for the signed-in user only' });
    const q = pipeline?.quota; if (!q) return json(res, 404, { error: 'quota tracking is not running' });
    try {
      if (!parts[2] && req.method === 'GET') return json(res, 200, await q.summary(pipeline?.store?.get?.()?.config));
      if (parts[2] === 'cooldown' && !parts[3] && req.method === 'POST') {
        const b = await body(req, 4000);
        if (!b?.engine || !ENGINES[b.engine]) return json(res, 400, { error: 'unknown engine' });
        const cd = q.setCooldown(b.engine, { until: b.until, scope: b.scope || 'manual', reason: b.reason || `Marked on cooldown by ${who.user}` });
        return json(res, 200, { ok: true, engine: b.engine, cooldown: cd });
      }
      if (parts[2] === 'cooldown' && parts[3] && req.method === 'DELETE') {
        const eng = decodeURIComponent(parts[3]);
        return json(res, 200, { ok: true, cleared: q.clearCooldown(eng) });
      }
      return json(res, 405, { error: 'method not allowed' });
    } catch (e) { return json(res, 400, { error: String(e?.message ?? e).slice(0, 300) }); }
  }
  if (parts[1] === 'config') { // Settings > Pipeline: read, check (the runner's own validator) and save versions of the pipeline. The signed-in owner only.
    if (who.kind !== 'ui') return json(res, 403, { error: 'the pipeline settings are for the signed-in user only' });
    const store = pipeline?.store; if (!store) return json(res, 404, { error: 'the pipeline is not running' });
    const down = (await pipeline.engineDown?.()) ?? {};
    try {
      if (!parts[2] && req.method === 'GET') { const { version, config } = store.get(); return json(res, 200, { version, config, issues: validatePipeline(config, { down }), engines: Object.fromEntries(Object.entries(ENGINES).map(([k, e]) => [k, { ...e, models: ENGINE_MODELS[k], down: down[k] ?? null }])), kinds: STEP_KINDS.map((id) => ({ id, label: KIND_LABELS[id] })), defaults: defaultPipeline() }); }
      if (parts[2] === 'check' && req.method === 'POST') { const b = await body(req, 200000); return json(res, 200, { issues: validatePipeline(b.config, { down }) }); }
      if (!parts[2] && req.method === 'PUT') {
        const b = await body(req, 200000), cur = store.get();
        if (b.version !== cur.version) return json(res, 409, { error: `The pipeline changed since you opened it (now version ${cur.version}). Reload to see it.` });
        const badModel = Object.entries(b.config?.roles ?? {}).find(([, r]) => ENGINE_MODELS[r.engine] && !ENGINE_MODELS[r.engine].includes(r.model));
        if (badModel) return json(res, 400, { error: `${badModel[1].name ?? badModel[0]}: ${badModel[1].model} isn't a model of ${badModel[1].engine}.` });
        const version = store.save(b.config, { by: who.user });
        return json(res, 200, { version, issues: validatePipeline(b.config, { down }) });
      }
      return json(res, 405, { error: 'method not allowed' });
    } catch (e) { return json(res, e.issues ? 400 : 500, { error: String(e.message).slice(0, 2000), ...(e.issues ? { issues: e.issues } : {}) }); }
  }
  if (parts[1] === 'intake' && parts[2] === 'mode') { // Settings > Intake: shadow or live routing; live only past the bar (intake-router.mjs). The signed-in owner only.
    if (who.kind !== 'ui') return json(res, 403, { error: 'intake routing is for the signed-in user only' });
    if (!intakeRouter) return json(res, 404, { error: 'the intake decider is not running' });
    try {
      if (req.method === 'GET') return json(res, 200, intakeRouter.status());
      if (req.method === 'PUT') { const b = (await body(req, 1000)) ?? {}; if (b.threshold != null) intakeRouter.setThreshold(b.threshold, who.user); return json(res, 200, b.mode ? intakeRouter.setMode(b.mode, who.user) : intakeRouter.status()); }
      return json(res, 405, { error: 'method not allowed' });
    } catch (e) { return json(res, e.status ?? 500, { error: String(e.message).slice(0, 300) }); }
  }
  if (parts[1] === 'intake' && parts[2] === 'labels') { // Settings > Intake: label real messages, then check the decider against them. The signed-in owner only.
    if (who.kind !== 'ui') return json(res, 403, { error: 'labelling is for the signed-in user only' });
    const L = pipeline?.intakeLabels; if (!L) return json(res, 404, { error: 'the intake set is not set up' });
    try {
      if (!parts[3] && req.method === 'GET') return json(res, 200, L.get());
      if (parts[3] === 'sample' && req.method === 'POST') { const b = (await body(req, 1000)) ?? {}; return json(res, 200, await L.sample({ size: Number(b.size) || 60 })); }
      if (parts[3] === 'check' && req.method === 'POST') return json(res, 202, L.check());
      if (parts[3] && req.method === 'PUT') { const b = (await body(req, 1000)) ?? {}; return json(res, 200, L.label(decodeURIComponent(parts[3]), b.label ?? null)); }
      return json(res, 405, { error: 'method not allowed' });
    } catch (e) { return json(res, e.status ?? 500, { error: String(e.message).slice(0, 300) }); }
  }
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
    // The header's job chip (web/job-status.js): what is going on now, polled every few seconds. "now" lets it age times by the server's clock.
    if (id === 'status' && req.method === 'GET') return json(res, 200, { now: new Date().toISOString(), jobs: ctl.status() });
    if (!id && req.method === 'POST') {
      const b = await body(req, 200000);
      const jid = await ctl.start({ lane: b.lane ?? 'job', request: { text: String(b.text ?? ''), from: who.user, ...(b.repo ? { repo: String(b.repo) } : {}) }, local: b.local === true, ...(b.projectId ? { projectId: String(b.projectId) } : {}), plan: b.plan ?? null });
      await ctl.settled(jid); // so the reply already shows the plan card (or the first run)
      return json(res, 201, { job: summary(ctl.get(jid)) });
    }
    const job = ctl.get(id);
    if (!job) return json(res, 404, { error: 'no such job' });
    if (!action && req.method === 'GET') return json(res, 200, { job, events: ctl.events(id).slice(-300) });
    if (action === 'answer' && req.method === 'POST') { const b = await body(req, 20000); await ctl.answer(id, String(b.card ?? ''), String(b.choice ?? ''), { note: String(b.note ?? '') }); pipelineChat?.answered(String(b.card), String(b.choice), who.user); await ctl.settled(id); return json(res, 200, { job: summary(ctl.get(id)) }); }
    if (action === 'focus' && req.method === 'POST') { if (!ctl.focusWorkspace) return json(res, 400, { error: 'Herdr focus is not available.' }); return json(res, 200, await ctl.focusWorkspace(id)); }
    if (action === 'steer' && req.method === 'POST') { if (!ctl.steer) return json(res, 400, { error: 'Live steering is not available.' }); const b = await body(req, 20000); return json(res, 200, await ctl.steer(id, { text: b.text ?? b.note ?? '', pane: b.pane ?? null, keys: Array.isArray(b.keys) ? b.keys : null })); }
    if (action === 'ready' && req.method === 'POST') { if (!ctl.markReady) return json(res, 400, { error: 'Manual ship card is not available.' }); return json(res, 200, await ctl.markReady(id)); }
    if (action === 'cancel' && req.method === 'POST') { await ctl.cancel(id, `Cancelled by ${who.user}.`); return json(res, 200, { job: summary(ctl.get(id)) }); }
    return json(res, 405, { error: 'method not allowed' });
  } catch (e) { return json(res, 400, { error: String(e?.message ?? e).slice(0, 2000) }); }
}
