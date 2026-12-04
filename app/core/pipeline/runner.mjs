// The job runner. Neon's code owns the flow of every job, fix and brainstorm; models fill slots in it (a plan, a step's
// result, a review, a scope, a brief), each through one submit_* call checked against its contract. Whether something
// passed is decided here, from checks Neon runs, never from what a model says. Plan: docs/NEON-PIPELINE-PLAN.md.
//
// Lanes and states:
//   job:        planning -> awaiting_plan_card -> awaiting_permissions_card -> executing (each step: pending -> running -> checking -> [reviewing] -> passed
//               | skipped) -> accepting -> [awaiting_ship_card] -> shipping -> done.
//               ONE plan that adapts (the owner, 2026-11-30). The plan card approves the goal, the scope (where the job may work),
//               the programs its checks run and the final checks (the definition of done). A step that fails gets one plain
//               retry; after that, or when the final checks fail or sign-off says no, the orchestrator adjusts the plan
//               (adapting; adjust.mjs): retry with guidance or on another engine, edit, add or skip steps. Inside the scope that
//               applies at once as the plan's next version; a changed check waits for a reviewer on another engine; leaving
//               the scope or changing the final checks waits on the user's card (awaiting_adjust_card). A budget caps it.
//               The permissions card (permissions.mjs) comes after the plan card on every job: paths the device protects by name,
//               the credentials the plan named and whether their tokens are saved, whether the push can reach its remote. Nothing runs
//               until it is approved; a step that gains such a path later gets a card for just that path first.
//               A job whose working copy can't be made is re-planned whole (once on its own); an unfinished job that ended
//               can be restarted as a new job. (replanning, awaiting_delta_card: the old one-step re-plan, kept for old jobs.)
//   fix:        scoping -> fixing -> fix_checking -> [fix_reviewing] -> awaiting_diff_card -> [shipping] -> done.
//               Too big at the scope check, past its limits on the real diff, out of time, or failing past its fallback:
//               it becomes a job (planning), with what the fixer found.
//   brainstorm: thinking -> awaiting_build_card -> a fix (scoping) or a job (planning), or back to thinking.
//   Ends: done, failed, cancelled, stopped (the user stopped it, or chose Stop on its budget card).
//   Out of budget (cloud runs or hours): awaiting_budget_card. The run it was about to start is held; more budget starts it, Re-plan
//   adapts the rest of the plan to fit, Stop ends it. A job is never stopped by its budget without asking (the Railway job of 2026-11-30
//   stopped at step 7 of 9 and its leftover went to a Board card that could not pick it up).
//
// Everything outside this file comes in through `ports` (fakes in tests; real ones in phases 2-3):
//   run({ job, run, role, roleId, key, task }) -> { done: Promise<{ ok, error? }>, cancel?() }   start one model run with its key
//   checks({ job, step, checks }) -> { results: [{ run, exit, output }] }             Neon runs commands in the worktree
//   diff({ job, step }) -> [{ path, added, removed }]                                 what the step (or fix) changed
//   apply({ job, step, result }) -> void (throws when it refuses)                    a text worker's patch or files
//   patch({ job, step }) -> text                                                     the change as a diff, for the reviewer
//   stepPassed({ job, step }) -> void                                                commit the step's files in the worktree
//   card({ job, kind, data }) -> cardId                                                ask the owner; the answer comes back via answer()
//   worktree: { create(job) -> { device, root }, commit(job), discard(job) }
//   ship({ job }) -> { ok, text }                                                     backup, push, deploy, verify, roll back
//   repoChecks(job) -> [command]                                                      a quick fix's checks (the repo's tests)
//   isWalled(path, job) -> reason | null                                              secrets; student data unless the job is local
//   rootOf(job), homeDir(), checkCredentials(needs, klass) -> [error], credentialStatus(name) -> { ok, missing },
//   credentialsFor(klass) -> [{ name, description, commands }], pushAccess(job) -> { ok, text } | null      the permissions card
//   report(job) -> void                                                               a job ended (chat summary, Board card)
//   progress(job, { type: 'state', from, to } | { type: 'promoted', reason } | { type: 'step' })   a job changed (the chat's checklist)
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { ENGINES, validatePipeline } from './config.mjs';
import { checkDiff, checkPlan, checkScope, parse, scopeOf, toolDefs } from './contracts.mjs';
import { checkAdjust, describeOps } from './adjust.mjs';
import { programsOfAll } from './envelope.mjs';
import { liftOf, newLifts, scanPlan } from './permissions.mjs';

export const FINAL = Object.freeze(['done', 'failed', 'cancelled', 'stopped']);
// The gateway user each engine acts as (its tool token's user in bin/serve.mjs).
const ENGINE_USER = { local: 'directlocal', opencode: 'opencode', claude: 'claude', codex: 'codex', qwen: 'qwen', agy: 'agy' };
export const CARD_CHOICES = {
  plan: ['approve', 'approve_ask_ship', 'change', 'cancel'],
  delta: ['approve', 'cancel'],
  ship: ['ship', 'skip_ship', 'cancel'],
  blocked: ['retry', 'replan', 'cancel'], // replan: a job's plan is adjusted (or re-planned, before it has one) around the error; a quick fix becomes a job
  adjust: ['approve', 'decline', 'cancel'], // an adjustment that leaves the scope or changes the final checks; decline: find another way
  diff: ['apply_ship', 'apply', 'discard', 'make_job'],
  build: ['build', 'job', 'keep'],
  budget: ['more', 'replan', 'stop'],
  permissions: ['approve', 'recheck', 'change', 'cancel'], // recheck: something was missing (a token, push access) and the user fixed it
  unmerged: ['retry_merge', 'keep_branch'], // the work is done but the checkout couldn't take it (the user's own edits, another branch, a conflict) // a job out of cloud runs or time asks (Projects plan, phase 3) instead of stopping; replan only once it has a plan
};
const MAX_PLAN_TRIES = 3, MAX_BAD_SUBMITS = 3, MAX_AUTO_REPLANS = 1;
// An engine that is out of quota (Claude's 5-hour limit, a rate limit, a 429): not the model's fault, so it doesn't count as a failed attempt.
const QUOTA = /hit your .{0,30}limit|usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance/i;
const tail = (s, n = 1500) => { const t = String(s ?? ''); return t.length > n ? `…${t.slice(-n)}` : t; };
const head = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const cmdsOf = (checks) => (checks ?? []).filter((c) => c.type === 'command').map((c) => c.run);
const DONE = ['passed', 'skipped']; // a skipped step counts as done: the orchestrator decided it isn't needed (the final checks still have the last word)
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

export function createPipeline({ dir, store, keyring, ports, now = () => Date.now(), newId = (p) => `${p}-${randomBytes(5).toString('hex')}`, log = () => {} }) {
  mkdirSync(dir, { recursive: true });
  const jobs = new Map(), tails = new Map(), handles = new Map(); // handles: run id -> the live run (memory only)
  const iso = () => new Date(now()).toISOString();
  const cfgOf = (job) => store.at(job.pipelineVersion) ?? store.get().config;

  // ---- persistence: state.json (whole job, rewritten atomically) + events.jsonl (append-only, every transition and why)
  const jdir = (job) => `${dir}/${job.id}`;
  const save = (job) => { job.updatedAt = iso(); mkdirSync(jdir(job), { recursive: true }); writeFileSync(`${jdir(job)}/state.json.tmp`, JSON.stringify(job, null, 1), { mode: 0o600 }); renameSync(`${jdir(job)}/state.json.tmp`, `${jdir(job)}/state.json`); };
  const event = (job, type, data = {}) => { mkdirSync(jdir(job), { recursive: true }); appendFileSync(`${jdir(job)}/events.jsonl`, `${JSON.stringify({ at: iso(), lane: job.lane, state: job.state, type, ...data })}\n`, { mode: 0o600 }); };
  // Tells the chat (ports.progress). Never allowed to break the job.
  const tell = (job, change) => { try { ports.progress?.(snapshot(job), change); } catch (e) { log(`pipeline ${job.id}: progress failed: ${e.message}`); } };
  const to = (job, state, reason, data = {}) => { const from = job.state; job.state = state; event(job, 'state', { from, to: state, reason, ...data }); save(job); log(`pipeline ${job.id}: ${from} -> ${state} (${reason})`); tell(job, { type: 'state', from, to: state }); };

  // ---- one queue per job: submits, run ends, card answers and continuations never interleave
  const enqueue = (id, fn) => {
    const job = jobs.get(id);
    const t = (tails.get(id) ?? Promise.resolve()).then(async () => {
      try { return await fn(); } catch (e) {
        if (e?.toModel) throw e; // a submission the model has to fix: back to it as the tool's error
        log(`pipeline ${id}: ${e.stack ?? e}`);
        if (job && !FINAL.includes(job.state)) { try { await block(job, `Neon hit an error: ${e.message}`, { resume: 'continue' }); } catch (e2) { log(`pipeline ${id}: could not block: ${e2.message}`); } }
      }
    });
    tails.set(id, t.catch(() => {})); return t;
  };
  const later = (job, fn) => { enqueue(job.id, fn); };
  const toModel = (text) => Object.assign(new Error(text), { toModel: true });

  // ---- roles: who does what in this job (a local-only job never reaches a cloud role)
  const roleFor = (job, roleId) => {
    const cfg = cfgOf(job);
    if (!job.local || ENGINES[cfg.roles[roleId]?.engine]?.cls === 'local') return roleId;
    // A job that touches student data runs local-only: Strata plans, reviews and signs off (plan, "Privacy").
    for (const id of ['fixer', 'coder', 'front']) if (cfg.roles[id] && ENGINES[cfg.roles[id].engine].cls === 'local') return id;
    return null;
  };
  // A reviewer never reviews its own engine's work: those go to the orchestrator's engine; null when nobody else is left.
  const reviewerFor = (job, workerRole) => {
    const cfg = cfgOf(job), eng = cfg.roles[workerRole].engine;
    for (const id of ['reviewer', 'orchestrator']) { const r = roleFor(job, id); if (r && cfg.roles[r].engine !== eng) return r; }
    return null;
  };

  // ---- model runs
  const finishRun = (job) => { if (job.run) { keyring.revokeRun(job.run.id); handles.delete(job.run.id); job.run = null; } };
  // A run cut off by the job itself (stopped, blocked, cancelled, turned into a job): its key goes and the engine is told to stop.
  const stopRun = (job) => { const h = job.run && handles.get(job.run.id); finishRun(job); try { h?.cancel?.(); } catch (e) { log(`pipeline ${job.id}: cancel failed: ${e.message}`); } };
  async function dispatch(job, purpose, { role, step = null, task = {}, standin = false, quotaFallback = false, primaryRole = null }) {
    const cfg = cfgOf(job), roleId = roleFor(job, role);
    if (!roleId) return block(job, `No local role can do the ${role}'s part of a job that touches student data.`, { resume: 'continue' });
    const r = cfg.roles[roleId], eng = ENGINES[r.engine];
    const model = standin && r.standin ? r.standin : r.model;
    // Quota guard: skip straight to fallback when a cloud engine is exhausted, on cooldown, or past its reserve ceiling.
    if (eng.cls === 'cloud' && ports.quota?.check) {
      const q = await ports.quota.check(r.engine, { model, reserve: cfg.quota });
      if (q && !q.ok) {
        const fbId = !quotaFallback && r.fallback && cfg.roles[r.fallback] && roleFor(job, r.fallback) === r.fallback && cfg.roles[r.fallback].engine !== r.engine ? r.fallback : null;
        const authorRole = purpose === 'review' ? (task?.checkChange ? (job.adaptRole ?? roleFor(job, 'orchestrator')) : (job.lane === 'fix' ? job.fix?.role : step?.currentRole)) : null;
        const authorEng = authorRole ? cfg.roles[authorRole]?.engine : null;
        const canFb = !!fbId && (purpose !== 'review' || (authorEng && cfg.roles[fbId].engine !== authorEng));
        const fbQ = canFb ? await ports.quota.check(cfg.roles[fbId].engine, { model: cfg.roles[fbId].model, reserve: cfg.quota }) : null;
        if (canFb && (fbQ?.ok || (q.kind !== 'reserve' && fbQ?.kind === 'reserve'))) {
          event(job, 'quota-skip', { purpose, from: roleId, to: fbId, engine: r.engine, kind: q.kind, why: q.reason, resetsAt: q.resetsAt });
          if (purpose === 'work' && step) { Object.assign(step, { currentRole: fbId, usedFallback: true, roleAttempts: 0 }); save(job); }
          return dispatch(job, purpose, { role: fbId, step, task, quotaFallback: true, primaryRole: primaryRole ?? role });
        }
        if (q.kind !== 'reserve') {
          if (purpose === 'review' && task?.checkChange && job.pendingAdjust) {
            const p = job.pendingAdjust;
            p.card = { paths: [], commands: [], finalChecks: null, noReviewer: true, why: [`${q.reason}, so you decide`] };
            save(job); to(job, 'awaiting_adjust_card', 'reviewer on quota cooldown for the check change');
            return raise(job, 'adjust', { reason: p.entry.reason, ops: describeOps(p.ops), ...p.card, checkChanges: p.checkChanges });
          }
          const again = { purpose, role: primaryRole ?? role, step: step?.id ?? null, task };
          return block(job, `${q.reason}. Retry once it resets; nothing else was lost.`, { resume: 'continue', rerun: again, transient: true });
        }
      }
    }
    // A planner is told which service credentials it may name in needs.credentials (names and allowed commands; never a value).
    if (purpose === 'plan' && !task.replan) { try { task = { ...task, credentials: ports.credentialsFor?.(eng.cls) ?? [] }; } catch { /* the plan just can't name any */ } }
    const hold = { purpose, role, step: step?.id ?? null, task, ...(standin ? { standin: true } : {}), ...(quotaFallback ? { quotaFallback: true } : {}), ...(primaryRole ? { primaryRole } : {}) };
    if (eng.cls === 'cloud' && job.counters.cloudRuns + 1 > job.budget.cloud) return askBudget(job, 'cloud', hold);
    if (overTime(job)) return askBudget(job, 'hours', hold);
    if (eng.cls === 'cloud') job.counters.cloudRuns += 1;
    const edits = purpose === 'work' || purpose === 'fix';
    if (edits && !job.worktree) job.worktree = await ports.worktree.create(snapshot(job));
    const fence = edits ? { device: job.worktree.device, root: job.worktree.root, symlinks: job.worktree.symlinks ?? [], files: purpose === 'fix' ? job.scope.files : step.files, commands: purpose === 'fix' ? job.fixCommands : step.checks.filter((c) => c.type === 'command').map((c) => c.run) } : null;
    job.counters.runs = (job.counters.runs ?? 0) + 1; // a block that comes back with no run in between is the same error again (block)
    const run = { id: newId('run'), purpose, role: roleId, step: step?.id ?? null, task, startedAt: iso(), badSubmits: 0, submitted: false, ...(standin ? { standin: true } : {}), ...(quotaFallback ? { quotaFallback: true } : {}), ...(primaryRole ? { primaryRole } : {}) };
    const key = keyring.mint({ job: job.id, run: run.id, step: run.step, purpose, engine: ENGINE_USER[r.engine], cls: eng.cls, fence, worktree: job.worktree ? { root: job.worktree.root, repo: job.worktree.repo ?? job.repo } : null, lift: liftOf(job), credentials: edits ? job.grant?.credentials ?? null : null });
    job.run = run; event(job, 'run', { run: run.id, purpose, role: roleId, engine: r.engine, model, step: run.step, ...(standin ? { standin: true } : {}) }); save(job);
    let handle;
    try { handle = await ports.run({ job: snapshot(job), run: { ...run }, role: { ...r, model }, roleId, key, task }); }
    catch (e) { handle = { done: Promise.resolve({ ok: false, error: e.message }) }; }
    if (job.run?.id === run.id) handles.set(run.id, handle);
    Promise.resolve(handle?.done).then((res) => res, (e) => ({ ok: false, error: e?.message ?? String(e) })).then((res) => enqueue(job.id, () => runEnded(job, run.id, res ?? { ok: true })));
  }

  // A run ended. Fine if it handed in its result; otherwise that counts as a failure of what it was for.
  async function runEnded(job, runId, res) {
    handles.delete(runId);
    if (!job.run || job.run.id !== runId) return; // it handed in, and the job has moved on
    const run = job.run; finishRun(job);
    if (run.submitted || run.purpose === 'think') { save(job); return; }
    // A run that gave up after its submissions were rejected: say what they were rejected for, or nobody can tell why.
    const why = `the run ended without ${({ plan: 'submit_plan', work: 'submit_result', fix: 'submit_result', review: 'submit_review', accept: 'submit_acceptance', scope: 'submit_scope', adapt: 'submit_adjust' })[run.purpose]}${res?.error ? ` (${tail(res.error, 300)})` : ''}${run.lastErrors?.length ? `; its last try was rejected: ${tail(run.lastErrors.join(' '), 600)}` : ''}`;
    event(job, 'no-submit', { run: runId, purpose: run.purpose, why });
    if (res?.error && QUOTA.test(res.error)) {
      const cfg = cfgOf(job), r = cfg.roles[run.role], primary = run.primaryRole ?? run.role, again = { purpose: run.purpose, role: primary, step: run.step, task: run.task };
      // Out of quota isn't a model run the job got to use, so it doesn't eat the cloud-run budget.
      if (ENGINES[r?.engine]?.cls === 'cloud') {
        job.counters.cloudRuns = Math.max(0, (job.counters.cloudRuns ?? 0) - 1);
        // Record cooldown immediately so subsequent runs skip straight to fallback (unless this role still has a stand-in model to try on the same engine).
        if (!(r?.standin && r.standin !== r.model && !run.standin)) { try { await ports.quota?.recordError?.(r.engine, res.error); } catch { /* best effort */ } }
      }
      // Out of quota: the role's stand-in model first (once), then its fallback role (another engine), else wait for the owner.
      if (r?.standin && r.standin !== r.model && !run.standin) { event(job, 'standin', { role: run.role, model: r.standin }); return dispatch(job, run.purpose, { role: run.role, step: run.step ? stepOf(job, run.step) : null, task: run.task, standin: true, quotaFallback: !!run.quotaFallback, primaryRole: run.primaryRole ?? null }); }
      // A worker out of quota isn't wrong, it's out: its fallback engine takes the step straight away (no plan change needed).
      if (run.purpose === 'work') { const s = stepOf(job, run.step); if (!s.usedFallback && r?.fallback && cfg.roles[r.fallback] && roleFor(job, r.fallback) === r.fallback) { event(job, 'fallback', { step: s.id, from: s.currentRole, to: r.fallback, why: 'quota' }); Object.assign(s, { currentRole: r.fallback, usedFallback: true, roleAttempts: 0, state: 'pending' }); save(job); return next(job); } }
      // Orchestrator / other roles out of quota (e.g. Claude's 5-hour limit affects both Opus and Sonnet): hand off to its fallback role on another engine.
      if (run.purpose !== 'work' && !run.quotaFallback && r?.fallback && cfg.roles[r.fallback] && roleFor(job, r.fallback) === r.fallback && cfg.roles[r.fallback].engine !== r.engine) {
        const fbEng = cfg.roles[r.fallback].engine;
        const authorRole = run.purpose === 'review' ? (run.task?.checkChange ? (job.adaptRole ?? roleFor(job, 'orchestrator')) : (job.lane === 'fix' ? job.fix?.role : stepOf(job, run.step)?.currentRole)) : null;
        const authorEng = authorRole ? cfg.roles[authorRole]?.engine : null;
        if (run.purpose !== 'review' || (authorEng && fbEng !== authorEng)) {
          event(job, 'fallback', { purpose: run.purpose, from: run.role, to: r.fallback, why: 'quota' });
          return dispatch(job, run.purpose, { role: r.fallback, step: run.step ? stepOf(job, run.step) : null, task: run.task, quotaFallback: true, primaryRole: primary });
        }
      }
      // A check-change review whose reviewer is out of quota with no other engine: let the user decide on an adjust card instead of waiting for quota.
      if (run.purpose === 'review' && run.task?.checkChange && job.pendingAdjust) {
        const p = job.pendingAdjust;
        p.card = { paths: [], commands: [], finalChecks: null, noReviewer: true, why: [`${r?.name ?? run.role} is out of quota, so you decide`] };
        save(job); to(job, 'awaiting_adjust_card', 'reviewer out of quota for the check change');
        return raise(job, 'adjust', { reason: p.entry.reason, ops: describeOps(p.ops), ...p.card, checkChanges: p.checkChanges });
      }
      return block(job, `${r?.name ?? run.role} is out of quota (${tail(res.error, 200)}). Retry once it resets; nothing else was lost.`, { resume: 'continue', rerun: again, transient: true });
    }
    if (run.purpose === 'adapt') { // once more with what went wrong, then the user
      job.counters.adaptRetries = (job.counters.adaptRetries ?? 0) + 1;
      if (job.counters.adaptRetries <= 1) return dispatch(job, 'adapt', { role: 'orchestrator', task: { ...run.task, errors: [`Your last run ended without an adjustment: ${why}.`] } });
      return block(job, `The orchestrator couldn't adjust the plan: ${why}.`, { resume: 'adapt' });
    }
    if (run.purpose === 'review' && run.task?.checkChange) { job.pendingAdjust = null; return adapt(job, { kind: 'check_change_refused', text: `the reviewer didn't confirm the changed check (${why}), so it wasn't applied` }); }
    if (run.purpose === 'plan' && job.state === 'planning') {
      job.counters.planTries += 1;
      if (job.counters.planTries >= MAX_PLAN_TRIES) return finish(job, 'failed', `No valid plan after ${MAX_PLAN_TRIES} tries (${why}).`);
      return dispatch(job, 'plan', { role: 'orchestrator', task: { ...run.task, errors: [`Your last run ended without a valid plan: ${why}.`] } });
    }
    if (run.purpose === 'plan') return block(job, `The re-plan of step ${job.replanOf} failed: ${why}.`, { resume: 'step', step: job.replanOf });
    if (run.purpose === 'work') { const s = stepOf(job, run.step); return ladder(job, s, [{ severity: 'blocker', what: why }]); }
    if (run.purpose === 'scope' || run.purpose === 'fix') return fixLadder(job, [{ severity: 'blocker', what: why }], run.purpose);
    // A review run that died (not a failed review: that is a verdict) is retried as a review; the step's work stands.
    if (run.purpose === 'review') return job.lane === 'fix' ? fixLadder(job, [{ severity: 'blocker', what: `review: ${why}` }], 'fix') : block(job, `Review of step ${run.step} failed: ${why}.`, { resume: 'continue', rerun: { purpose: run.purpose, role: run.role, step: run.step, task: run.task } });
    if (run.purpose === 'accept') return block(job, `Sign-off failed: ${why}.`, { resume: 'accept' });
  }

  // ---- submissions (from /mcp/shell, or a text worker's adapter): checked here, then the flow moves on
  async function submit(scope, name, args) {
    return enqueue(scope.job, async () => {
      const job = jobs.get(scope.job);
      if (!job || FINAL.includes(job.state)) throw toModel('This job is over. End your turn.');
      if (!job.run || job.run.id !== scope.run || job.run.submitted) throw toModel('This run is no longer the current one for its job. End your turn.');
      if (!scope.submit.includes(name)) throw toModel(`This run can't use ${name}.`);
      const p = parse(name, args);
      if (!p.ok) return badSubmit(job, name, p.errors);
      return ({ submit_plan: onPlan, submit_result: onResult, submit_review: onReview, submit_acceptance: onAcceptance, submit_scope: onScope, submit_brief: onBrief, submit_adjust: onAdjust })[name](job, p.value);
    });
  }
  function badSubmit(job, name, errors) {
    job.run.badSubmits += 1; job.run.lastErrors = errors; event(job, 'rejected', { run: job.run.id, tool: name, errors }); save(job);
    if (name === 'submit_plan' && job.state === 'planning') {
      job.counters.planTries += 1; save(job);
      if (job.counters.planTries >= MAX_PLAN_TRIES) { finishRun(job); later(job, () => finish(job, 'failed', `The plan was rejected ${MAX_PLAN_TRIES} times. Last errors: ${errors.join(' ')}`)); throw toModel(`Not accepted, and that was the last try, so the job stops:\n- ${errors.join('\n- ')}`); }
    } else if (job.run.badSubmits >= MAX_BAD_SUBMITS) {
      // A run that keeps handing in invalid results is over (its key goes now), and counts as a run that handed in nothing.
      const run = job.run; finishRun(job);
      later(job, () => { job.run = { ...run, submitted: false }; return runEnded(job, run.id, { ok: false, error: `${MAX_BAD_SUBMITS} invalid submissions: ${errors.join('; ')}` }); });
      throw toModel(`Not accepted ${MAX_BAD_SUBMITS} times, so this run is over:\n- ${errors.join('\n- ')}`);
    }
    throw toModel(`Not accepted:\n- ${errors.join('\n- ')}\nFix these and call ${name} again.`);
  }
  const accepted = (job) => { job.run.submitted = true; const run = job.run; finishRun(job); return run; };

  // ---- job lane
  async function onPlan(job, plan) {
    const cfg = cfgOf(job), replanning = job.state === 'replanning';
    const replan = replanning ? { stepId: job.replanOf, existingIds: job.steps.map((s) => s.id) } : null;
    // The walls are checked against the repo this plan works in (a first plan's repo isn't the job's yet).
    const asJob = { ...job, repo: replanning ? job.repo : plan.repo };
    // Student data (the repo, or a file in it): the job runs on local models only (the owner, 2026-11-29). That is Neon's call, not
    // something a cloud orchestrator can plan around, so the plan goes to a local orchestrator instead of being rejected.
    if (!job.local && (ports.isWalled?.('', asJob) === 'student data' || (plan.steps ?? []).some((st) => (st.files ?? []).some((f) => ports.isWalled?.(f, asJob) === 'student data')))) {
      if (!runIsLocal(job)) return goLocal(job, plan, replanning);
      markLocal(job, asJob.repo); asJob.local = true; // a local orchestrator could read it: the job is local from now on, and this plan stands
    }
    const { errors, steps } = checkPlan(plan, { pipeline: cfg, local: job.local, isWalled: (p) => ports.isWalled?.(p, asJob) ?? null, replan });
    // Can a working copy be made from the repo, and can each check command run there? Checked before the user sees the plan,
    // so a plan that can't run goes back to the orchestrator with the reason (a re-plan of one step keeps the job's repo).
    // What the walls would refuse whatever the user approves (a key, a .env file, a command Neon's walls refuse), and credentials
    // that don't exist or don't allow the commands named: back to the orchestrator, before the user sees the plan.
    if (!errors.length && ports.rootOf) {
      try {
        const klass = job.local || asJob.local ? 'local' : 'cloud';
        errors.push(...scanPlan({ root: ports.rootOf(asJob), repo: asJob.repo, steps, finalChecks: (plan.final_checks ?? []).filter((c) => c.type === 'command'), klass, home: ports.homeDir?.() ?? '' }).hard);
        errors.push(...(ports.checkCredentials?.(plan.needs?.credentials ?? [], klass) ?? []));
      } catch (e) { log(`pipeline ${job.id}: could not check the plan's permissions (${e.message}); its permissions card will`); }
    }
    if (!errors.length) {
      try {
        if (!replanning) { const bad = await ports.checkRepo?.(plan.repo); if (bad) errors.push(bad); }
        const cmds = [...(plan.steps ?? []).flatMap((st) => (st.checks ?? []).filter((c) => c.type === 'command').map((c) => c.run)), ...(plan.final_checks ?? []).filter((c) => c.type === 'command').map((c) => c.run)];
        errors.push(...((await ports.checkCommands?.(cmds, replanning ? job.repo : plan.repo)) ?? []));
      } catch (e) { log(`pipeline ${job.id}: could not check the repo or commands (${e.message}); the working copy and checks will tell`); }
    }
    if (errors.length) return badSubmit(job, 'submit_plan', errors);
    accepted(job);
    const fresh = (s) => ({ ...s, state: 'pending', currentRole: s.role, roleAttempts: 0, usedFallback: false, defects: [], result: null });
    if (!replanning) {
      // A whole new plan for another repo: the old working copy (and anything committed there) goes.
      if (job.worktree && job.worktree.repo !== String(plan.repo).replace(/\/+$/, '')) { await ports.worktree.discard(snapshot(job)); job.worktree = null; }
      job.repo = plan.repo; job.projectId = ports.projectOf?.(plan.repo) ?? null; // the project this job belongs to (core/projects/registry.mjs)
      job.plan = { goal: plan.goal, repo: plan.repo, ship: plan.ship, final_checks: (plan.final_checks ?? []).filter((c) => c.type === 'command').map((c) => ({ ...c, expect_exit: c.expect_exit ?? 0 })), scope: scopeOf(plan), version: 1, ...(plan.needs?.credentials?.length ? { needs: { credentials: plan.needs.credentials } } : {}) };
      job.planLog = [];
      job.steps = steps.map(fresh); job.plan.hash = hash({ ...job.plan, steps: job.steps.map(({ id, kind, role, files, checks }) => ({ id, kind, role, files, checks })) });
      job.budget = sizedBudget(job, job.steps);
      to(job, 'awaiting_plan_card', 'plan accepted');
      later(job, async () => {
        let pacing = null;
        try { pacing = (await ports.quota?.planPacing?.({ steps: job.steps, cfg: cfgOf(job), local: job.local })) ?? null; } catch { /* best effort */ }
        return raise(job, 'plan', { goal: job.plan.goal, repo: job.repo, budget: { cloud: job.budget.cloud, hours: job.budget.hours }, ...(pacing ? { pacing } : {}), steps: job.steps.map(({ id, kind, role, title, files, checks, review }) => ({ id, kind, role, title, files, checks, review })), final_checks: job.plan.final_checks, scope: job.plan.scope, ship: job.plan.ship, shipText: ports.shipDescribe?.(snapshot(job)) ?? null, local: job.local, ...(job.plan.needs ? { needs: job.plan.needs } : {}), ...(job.redo ? { redo: job.redo } : {}), ...(job.from ? { from: job.from.job } : {}) });
      });
      return 'Plan accepted. Neon shows it to the user for approval. End your turn now.';
    }
    // A re-plan swaps the failing step for its replacement steps; anything that depended on it now depends on the last of them.
    const i = job.steps.findIndex((s) => s.id === job.replanOf), old = job.replanOf, last = steps[steps.length - 1].id;
    job.steps.splice(i, 1, ...steps.map(fresh));
    for (const s of job.steps) s.depends_on = s.depends_on.map((d) => (d === old ? last : d));
    job.counters.replans += 1; job.replanOf = null;
    const delta = { files: [...new Set(steps.flatMap((s) => s.files))].filter((f) => !job.grant.files.includes(f)), commands: [...new Set(steps.flatMap((s) => s.checks.filter((c) => c.type === 'command').map((c) => c.run)))].filter((c) => !job.grant.commands.includes(c)) };
    if (delta.files.length || delta.commands.length) {
      job.pendingDelta = delta; to(job, 'awaiting_delta_card', `re-plan of ${old} adds what the plan card didn't cover`);
      later(job, () => raise(job, 'delta', { replaced: old, steps: steps.map(({ id, title, files }) => ({ id, title, files })), ...delta }));
    } else { to(job, 'executing', `step ${old} re-planned`); later(job, () => next(job)); }
    return 'Re-plan accepted. End your turn now.';
  }

  async function next(job) {
    if (job.state !== 'executing') return;
    if (overTime(job)) return askBudget(job, 'hours');
    if (job.steps.every((s) => DONE.includes(s.state))) return accept(job);
    // (A step left 'running' with no run going is one an error interrupted before its run started: it is picked up again.)
    const s = job.steps.find((x) => (x.state === 'pending' || (x.state === 'running' && !job.run)) && x.depends_on.every((d) => DONE.includes(stepOf(job, d)?.state)));
    if (!s) return block(job, 'No step can run: the steps left are waiting on each other.', { resume: 'continue' });
    if (await permissionGate(job, { step: s.id })) return;
    if (!job.worktree) {
      // No working copy can be made from the plan's repo: that is the plan's problem, so it goes back to the orchestrator
      // with the error (once on its own; after that the blocked card offers a re-plan). Retrying would only fail the same way.
      try { job.worktree = await ports.worktree.create(snapshot(job)); }
      catch (e) {
        const why = `Neon couldn't make the job's working copy of ${job.repo}: ${e.message}`;
        if ((job.counters.autoReplans ?? 0) < MAX_AUTO_REPLANS) { job.counters.autoReplans = (job.counters.autoReplans ?? 0) + 1; return replanJob(job, why, { by: 'neon' }); }
        return block(job, why, { resume: 'continue', whole: true }); // only a new plan (another repo) gets past this
      }
    }
    s.state = 'running'; s.roleAttempts += 1; save(job); tell(job, { type: 'step' });
    return dispatch(job, 'work', { role: s.currentRole, step: s, task: { goal: job.plan.goal, repo: job.repo, root: job.worktree.root, device: job.worktree.device, step: { id: s.id, kind: s.kind, title: s.title, spec: s.spec, files: s.files, checks: s.checks }, ...(Object.keys(job.grant?.credentials ?? {}).length ? { credentials: Object.entries(job.grant.credentials).map(([name, commands]) => ({ name, device: ports.credentialDevice?.(name, klassOf(job)) ?? null, commands })) } : {}), defects: s.defects, guidance: s.guidance ?? null, done: job.steps.filter((x) => x.state === 'passed').map((x) => ({ id: x.id, title: x.title, summary: x.result?.summary })) } });
  }

  function onResult(job, result) {
    const run = job.run;
    if (job.lane === 'fix') { accepted(job); job.fix.result = { summary: result.summary }; to(job, 'fix_checking', 'fix handed in'); later(job, () => checkFix(job, result)); return 'Received. Neon is running the checks. End your turn now.'; }
    const s = stepOf(job, run.step);
    if (result.step && result.step !== s.id) throw toModel(`This run is for step ${s.id}, not ${result.step}.`);
    accepted(job);
    s.result = { summary: result.summary, at: iso() }; s.state = 'checking'; event(job, 'result', { step: s.id }); save(job);
    later(job, () => checkStep(job, s, result));
    return 'Received. Neon is running the step\'s checks. End your turn now.';
  }

  async function runChecks(job, step, checks) {
    if (!checks.length) return [];
    const { results } = await ports.checks({ job: snapshot(job), step: step ? { id: step.id, files: step.files } : null, checks });
    return checks.flatMap((c, i) => { const r = results[i]; if (r && r.exit === (c.expect_exit ?? 0)) return []; return [{ severity: 'blocker', what: r ? `\`${c.run}\` exited ${r.exit} (expected ${c.expect_exit ?? 0}): ${tail(r.output)}` : `\`${c.run}\` did not run` }]; });
  }
  async function checkStep(job, s, result) {
    job.op = { name: 'check_step', step: s.id }; save(job);
    const defects = [];
    if (result?.patch || result?.files) { try { await ports.apply({ job: snapshot(job), step: s, result: { patch: result.patch, files: result.files } }); } catch (e) { job.op = null; save(job); return ladder(job, s, [{ severity: 'blocker', what: `Neon could not apply the result: ${e.message}` }]); } }
    const diff = await ports.diff({ job: snapshot(job), step: { id: s.id, files: s.files } });
    if (s.checks.some((c) => c.type === 'diff_scope')) { const d = checkDiff(diff, { files: s.files }); defects.push(...d.reasons.map((what) => ({ severity: 'blocker', what: `Scope: ${what}` }))); }
    if (s.checks.some((c) => c.type === 'nonempty') && !diff.length && !s.result.summary.trim()) defects.push({ severity: 'blocker', what: 'The step produced nothing.' });
    defects.push(...await runChecks(job, s, s.checks.filter((c) => c.type === 'command')));
    job.op = null; event(job, 'checks', { step: s.id, ok: !defects.length, defects }); save(job);
    if (defects.length) return ladder(job, s, defects);
    if (s.review) {
      const reviewer = reviewerFor(job, s.currentRole);
      if (reviewer) { const patch = (await ports.patch?.({ job: snapshot(job), step: { id: s.id, files: s.files } })) ?? ''; s.state = 'reviewing'; save(job); tell(job, { type: 'step' }); return dispatch(job, 'review', { role: reviewer, step: s, task: { goal: job.plan.goal, step: { id: s.id, title: s.title, spec: s.spec, files: s.files }, summary: s.result.summary, diff, patch, root: job.worktree?.root, device: job.worktree?.device } }); }
      event(job, 'review-skipped', { step: s.id, why: 'no reviewer on a different engine' });
    }
    return passStep(job, s);
  }
  async function passStep(job, s) {
    s.state = 'committing'; save(job); tell(job, { type: 'step' });
    try { await ports.stepPassed?.({ job: snapshot(job), step: { id: s.id, title: s.title, files: s.files } }); }
    catch (e) { return block(job, `Step ${s.id} passed checks and review, but committing failed: ${e.message}`, { resume: 'commit', step: s.id }); }
    s.state = 'passed'; s.guidance = null; event(job, 'passed', { step: s.id }); save(job); tell(job, { type: 'step' });
    return next(job);
  }

  function onReview(job, review) {
    const run = job.run;
    if (review.verdict === 'fail' && !review.defects.length) throw toModel('A fail needs at least one defect.');
    if (run.task?.checkChange) { // a reviewer on another engine confirms (or not) that a changed check still proves its step
      accepted(job); event(job, 'check-review', { verdict: review.verdict, defects: review.defects });
      const p = job.pendingAdjust;
      if (review.verdict === 'pass' && p) { p.reviewed = true; save(job); later(job, () => applyAdjust(job)); }
      else { job.pendingAdjust = null; save(job); later(job, () => adapt(job, { kind: 'check_change_refused', text: `a reviewer on another engine didn't accept the changed check: ${review.defects.map((d) => d.what).join(' | ')}` })); }
      return 'Review received. End your turn now.';
    }
    if (job.lane !== 'fix' && review.step && review.step !== run.step) throw toModel(`This review is for step ${run.step}, not ${review.step}.`);
    accepted(job); event(job, 'review', { step: run.step, verdict: review.verdict, defects: review.defects });
    if (job.lane === 'fix') {
      if (review.verdict === 'pass') later(job, () => diffCard(job)); else later(job, () => fixLadder(job, review.defects.map((d) => ({ ...d, what: `Review: ${d.what}` })), 'fix'));
      save(job); return 'Review received. End your turn now.';
    }
    const s = stepOf(job, run.step);
    if (review.verdict === 'pass') { save(job); later(job, () => passStep(job, s)); }
    else { save(job); later(job, () => ladder(job, s, review.defects.map((d) => ({ ...d, what: `Review: ${d.what}` })))); }
    return 'Review received. End your turn now.';
  }

  // A step that failed: one plain retry with the exact defects (cheap, and often enough); after that the orchestrator adjusts
  // the plan, seeing everything that happened (it may retry with guidance, switch engine, fix the check, split or skip the step).
  async function ladder(job, s, defects) {
    const cfg = cfgOf(job), r = cfg.roles[s.currentRole];
    s.defects = defects; s.state = 'pending';
    if (s.roleAttempts <= (r.retries ?? 1)) { event(job, 'retry', { step: s.id, role: s.currentRole }); save(job); return next(job); }
    return adapt(job, { kind: 'step_failed', step: s.id, defects });
  }

  async function accept(job) {
    if (await permissionGate(job, { step: 'final' })) return;
    to(job, 'accepting', 'every step passed');
    job.op = { name: 'final_checks' }; save(job);
    const defects = await runChecks(job, null, job.plan.final_checks);
    job.op = null; save(job);
    if (defects.length) return adapt(job, { kind: 'final_checks_failed', defects });
    return dispatch(job, 'accept', { role: 'orchestrator', task: { goal: job.plan.goal, repo: job.repo, root: job.worktree?.root, device: job.worktree?.device, branch: job.worktree?.branch, steps: job.steps.map(({ id, title, files, result, state, skipped }) => ({ id, title, files, summary: state === 'skipped' ? `skipped: ${skipped?.why ?? ''}` : result?.summary })), final_checks: job.plan.final_checks.map((c) => c.run) } });
  }
  function onAcceptance(job, a) {
    accepted(job); event(job, 'acceptance', { accept: a.accept, reasons: a.reasons }); save(job);
    if (!a.accept) { later(job, () => adapt(job, { kind: 'not_signed_off', text: a.reasons })); return 'Received. Neon has the plan adjusted for what you found. End your turn now.'; }
    later(job, async () => { job.op = { name: 'commit' }; save(job); await ports.worktree.commit(snapshot(job)); job.op = null; save(job); return job.grant.askBeforeShip ? (to(job, 'awaiting_ship_card', 'signed off; the owner asked to be asked before shipping'), raise(job, 'ship', { ship: job.plan.ship, shipText: ports.shipDescribe?.(snapshot(job)) ?? null })) : ship(job); });
    return 'Signed off. Neon ships it now. End your turn.';
  }

  async function ship(job) {
    to(job, 'shipping', 'approved');
    job.op = { name: 'ship' }; save(job);
    let r;
    try { r = await ports.ship({ job: snapshot(job) }); } catch (e) { job.op = null; return block(job, `Shipping stopped before anything changed: ${e.message}`, { resume: 'ship' }); }
    job.landed = !!r.landed; // the work reached the checkout's branch (the project's checklist ticks its task only then)
    // Deploying Neon itself: the restart ends this process. The op is saved first, so the restarted Neon checks the new image (resume).
    if (r.swap) { job.op = { name: 'neon-swap', swap: r.swap, text: r.text }; event(job, 'neon-restart', { image: r.swap.image, rollback: r.swap.rollback }); save(job);
      try { await ports.restartNeon(r.swap); } catch (e) { job.op = null; return finish(job, 'failed', `Shipping stopped: ${r.text}; restarting Neon failed (${e.message}). The new image ${r.swap.image} is built; nothing was restarted.`); }
      return; }
    job.op = null; save(job);
    // Done means landed (Projects plan, phase 3): work the checkout couldn't take waits on a card, not a quiet "done".
    if (r.ok && r.unmerged) { job.unmerged = r.unmerged; to(job, 'awaiting_merge_card', 'not merged yet'); return raise(job, 'unmerged', r.unmerged); }
    return r.ok ? finish(job, 'done', r.text ?? 'Shipped.') : finish(job, 'failed', `Shipping failed: ${r.text ?? 'no details'}`);
  }

  // ---- fix lane
  async function onScope(job, scope) {
    const asJob = { ...job, repo: scope.repo };
    if (!job.local && [' ', ...(scope.files ?? [])].some((f) => ports.isWalled?.(f.trim(), asJob) === 'student data')) {
      job.scope = scope; job.repo = scope.repo; job.projectId = ports.projectOf?.(scope.repo) ?? null;
      if (!runIsLocal(job)) return goLocalFix(job);
      markLocal(job, scope.repo); asJob.local = true; // the local fixer that sized it carries on
    }
    let bad = null; try { bad = await ports.checkRepo?.(scope.repo); } catch (e) { log(`pipeline ${job.id}: could not check the repo (${e.message})`); }
    if (bad) return badSubmit(job, 'submit_scope', [bad]);
    accepted(job);
    let { fits, reasons } = checkScope(scope, job.fixLimits, { isWalled: (p) => ports.isWalled?.(p, asJob) ?? null });
    // A quick fix has no permissions card: a file the device protects by name needs the user's OK, so it becomes a job and gets one.
    if (ports.rootOf) {
      const scan = scanPlan({ root: ports.rootOf(asJob), repo: asJob.repo, steps: [{ id: 'fix', files: (scope.files ?? []).filter((f) => typeof f === 'string'), checks: [] }], klass: job.local || asJob.local ? 'local' : 'cloud', home: ports.homeDir?.() ?? '' });
      if (scan.lift.length || scan.hard.length) { fits = false; reasons = [...reasons, `it touches ${[...scan.lift.map((l) => l.path), ...scan.hard].join(', ')}, which needs the user's OK on a job's permissions card`]; }
    }
    job.scope = scope; job.repo = scope.repo; job.projectId = ports.projectOf?.(scope.repo) ?? null; event(job, 'scope', { fits, reasons, files: scope.files, est_lines: scope.est_lines }); save(job);
    if (!fits) { later(job, () => promote(job, `too big for a quick fix: ${reasons.join('; ')}`)); return 'Received. This is bigger than a quick fix, so Neon turns it into a job with a plan. Stop here and end your turn.'; }
    later(job, async () => {
      if (fixOverTime(job)) return promote(job, `the quick fix ran past its ${job.fixLimits.minutes} minutes`);
      job.worktree ??= await ports.worktree.create(snapshot(job));
      job.fixCommands = (await ports.repoChecks?.(snapshot(job))) ?? [];
      job.fix.roleAttempts = 0; // attempts count per phase: the scoping run's don't carry over to the edit
      to(job, 'fixing', 'scope fits');
      return dispatchFix(job);
    });
    return 'Scope accepted. Neon starts the fix in a scratch copy, limited to those files. End your turn now.';
  }
  const dispatchFix = (job) => { job.fix.roleAttempts += 1; save(job); return dispatch(job, 'fix', { role: job.fix.role, task: { request: job.request, scope: job.scope, commands: job.fixCommands, defects: job.fix.defects, root: job.worktree.root, device: job.worktree.device } }); };

  async function checkFix(job, result) {
    job.op = { name: 'check_fix' }; save(job);
    if (result?.patch || result?.files) { try { await ports.apply({ job: snapshot(job), step: null, result: { patch: result.patch, files: result.files } }); } catch (e) { job.op = null; save(job); return fixLadder(job, [{ severity: 'blocker', what: `Neon could not apply the result: ${e.message}` }], 'fix'); } }
    const diff = await ports.diff({ job: snapshot(job), step: null });
    job.fix.diff = diff; job.op = null; save(job);
    const d = checkDiff(diff, { files: job.scope.files, maxLines: job.fixLimits.lines, maxFiles: job.fixLimits.files });
    if (!d.ok) return promote(job, `the fix grew past its scope: ${d.reasons.join('; ')}`);
    if (fixOverTime(job)) return promote(job, `the quick fix ran past its ${job.fixLimits.minutes} minutes`);
    job.op = { name: 'check_fix' }; save(job);
    const defects = await runChecks(job, null, job.fixCommands.map((run) => ({ type: 'command', run, expect_exit: 0 })));
    job.op = null; event(job, 'checks', { ok: !defects.length, defects }); save(job);
    if (defects.length) return fixLadder(job, defects, 'fix');
    const mode = job.fixLimits.review, wantReview = mode === 'always' || (mode === 'auto' && !job.fixCommands.length);
    if (wantReview) {
      const reviewer = reviewerFor(job, job.fix.role);
      if (reviewer) { const patch = (await ports.patch?.({ job: snapshot(job), step: null })) ?? ''; to(job, 'fix_reviewing', mode === 'always' ? 'review is on for every fix' : 'the repo has no tests, so a review stands in'); return dispatch(job, 'review', { role: reviewer, task: { request: job.request, scope: job.scope, summary: job.fix.result?.summary, diff, patch, root: job.worktree?.root, device: job.worktree?.device } }); }
      event(job, 'review-skipped', { why: 'no reviewer on a different engine' });
    }
    return diffCard(job);
  }
  function diffCard(job) {
    to(job, 'awaiting_diff_card', 'the fix passed');
    return raise(job, 'diff', { change: job.scope.change, repo: job.repo, diff: job.fix.diff, checks: job.fixCommands, shipText: ports.shipDescribe?.(snapshot(job)) ?? null });
  }
  // The quick fix's ladder: retry, then the fixer's fallback, then it becomes a job (no re-plan: a fix has no plan).
  async function fixLadder(job, defects, phase) {
    const cfg = cfgOf(job), r = cfg.roles[job.fix.role];
    job.fix.defects = defects;
    if (fixOverTime(job)) return promote(job, `the quick fix ran past its ${job.fixLimits.minutes} minutes`);
    const again = () => (phase === 'scope' ? (to(job, 'scoping', 'retry'), dispatch(job, 'scope', { role: job.fix.role, task: { request: job.request, defects } })) : (to(job, 'fixing', 'retry'), dispatchFix(job)));
    if (job.fix.roleAttempts <= (r.retries ?? 1)) { event(job, 'retry', { role: job.fix.role }); if (phase === 'scope') job.fix.roleAttempts += 1; save(job); return again(); }
    if (!job.fix.usedFallback && r.fallback && cfg.roles[r.fallback] && roleFor(job, r.fallback) === r.fallback) { event(job, 'fallback', { from: job.fix.role, to: r.fallback }); job.fix.role = r.fallback; job.fix.usedFallback = true; job.fix.roleAttempts = phase === 'scope' ? 1 : 0; save(job); return again(); }
    return promote(job, `the fix kept failing: ${defects.map((d) => d.what).join(' | ')}`);
  }
  async function promote(job, reason) {
    stopRun(job); keyring.revokeJob(job.id);
    if (job.worktree) { await ports.worktree.discard(snapshot(job)); job.worktree = null; }
    const cfg = cfgOf(job);
    job.promotedFrom = { lane: job.lane, reason, scope: job.scope, defects: job.fix?.defects ?? [], diff: job.fix?.diff ?? null };
    job.lane = 'job'; job.budget = { ...cfg.budget }; job.card = null; event(job, 'promoted', { reason }); tell(job, { type: 'promoted', reason });
    to(job, 'planning', `became a job: ${reason}`);
    return dispatch(job, 'plan', { role: 'orchestrator', task: { goal: job.request.text, brief: job.request.brief ?? null, promotedFrom: job.promotedFrom } });
  }
  const fixOverTime = (job) => job.fix && now() - Date.parse(job.fix.startedAt) > job.fixLimits.minutes * 60000;

  // ---- adapting one plan (the owner, 2026-11-30): the orchestrator sees the plan, its history and the evidence, and hands in
  // typed actions (submit_adjust, adjust.mjs). Budget: cfg.adjust adjustments per job; the user asking always gets one more.
  const triggerText = (t) => ({
    step_failed: () => `step ${t.step} kept failing: ${(t.defects ?? []).map((d) => d.what).join(' | ')}`,
    final_checks_failed: () => `the final checks failed: ${(t.defects ?? []).map((d) => d.what).join(' | ')}`,
    not_signed_off: () => `the orchestrator didn't sign off: ${t.text}`,
    user: () => `the user asked to adjust the plan${t.note ? `: ${t.note}` : ''}${t.text ? ` (it was stuck: ${t.text})` : ''}`,
    declined: () => `${t.text}${t.note ? ` (their note: ${t.note})` : ''}`,
    budget: () => `${t.text}${t.note ? ` The user adds: ${t.note}` : ''}`,
    permissions: () => `the device or Neon's walls refuse something the plan needs, and no card can allow it: ${t.text} Change the plan so it doesn't need that`,
    permissions_declined: () => `${t.text}. Find a way that doesn't need it${t.note ? ` (their note: ${t.note})` : ''}`,
  })[t.kind]?.() ?? t.text ?? t.kind;
  async function adapt(job, trigger, { by = 'neon' } = {}) {
    if (job.lane !== 'job' || !job.plan || !job.grant) return block(job, triggerText(trigger), { resume: 'continue' });
    const cfg = cfgOf(job), max = (cfg.adjust ?? 6) + (job.counters.adjustGrants ?? 0), n = job.counters.adjustments ?? 0;
    if (n >= max) {
      if (by === 'neon') return block(job, `The plan was adjusted ${n} times and the job still isn't through: ${triggerText(trigger)}`, { resume: 'adapt' });
      job.counters.adjustGrants = (job.counters.adjustGrants ?? 0) + 1; // the user asked: one more
    }
    stopRun(job);
    for (const st of job.steps) if (['running', 'checking', 'reviewing', 'committing'].includes(st.state)) st.state = 'pending'; // nothing is running now; it runs again after the adjustment
    job.counters.adjustments = n + 1; job.counters.adaptRetries = 0; job.adaptTrigger = trigger; job.blocked = null;
    job.grant.scope ??= scopeOf({ steps: job.steps }); job.grant.programs ??= [...programsOfAll(job.grant.commands ?? [])]; // jobs approved before this existed
    to(job, 'adapting', head(triggerText(trigger), 200));
    return dispatch(job, 'adapt', { role: 'orchestrator', task: adaptTask(job, trigger, cfg) });
  }
  const adaptTask = (job, trigger, cfg) => ({
    goal: job.plan.goal, repo: job.repo, root: job.worktree?.root ?? null, device: job.worktree?.device ?? null, branch: job.worktree?.branch ?? null,
    version: job.plan.version ?? 1, scope: job.grant.scope, programs: job.grant.programs, finalChecks: job.plan.final_checks.map((c) => c.run),
    steps: job.steps.map((s) => ({ id: s.id, kind: s.kind, title: s.title, state: s.state, files: s.files, checks: s.checks.filter((c) => c.type !== 'diff_scope').map((c) => (c.type === 'command' ? c.run : c.type)),
      spec: head(s.spec, 1500), ...(s.result?.summary ? { summary: head(s.result.summary, 400) } : {}), ...(s.defects?.length && !DONE.includes(s.state) ? { lastProblem: tail(s.defects.map((d) => d.what).join(' | '), 900) } : {}), ...(s.skipped ? { skipped: s.skipped.why } : {}) })),
    history: (job.planLog ?? []).slice(-8),
    trigger: { ...trigger, ...(trigger.defects ? { defects: trigger.defects.map((d) => ({ ...d, what: tail(d.what, 1500) })) } : {}), text: head(triggerText(trigger), 3000) },
    budget: { adjustmentsLeft: Math.max(0, (cfg.adjust ?? 6) + (job.counters.adjustGrants ?? 0) - (job.counters.adjustments ?? 0)), stepsLeft: Math.max(0, cfg.budget.steps - job.steps.length) },
  });
  async function onAdjust(job, adj) {
    const cfg = cfgOf(job);
    const r = checkAdjust(adj, { job, pipeline: cfg, isWalled: (p) => ports.isWalled?.(p, job) ?? null, approved: new Set(job.grant?.programs ?? []) });
    if (!r.errors.length) { // a new check must be able to run there, like a plan's
      const fresh = r.ops.flatMap((o) => (o.type === 'add_step' ? cmdsOf(o.step.checks) : o.type === 'edit_step' ? cmdsOf(o.checks) : []));
      try { r.errors.push(...((await ports.checkCommands?.(fresh, job.worktree?.root ?? job.repo)) ?? [])); } catch (e) { log(`pipeline ${job.id}: could not check the commands (${e.message})`); }
    }
    if (r.errors.length) return badSubmit(job, 'submit_adjust', r.errors);
    job.adaptRole = job.run.role; accepted(job);
    const entry = { at: iso(), reason: head(adj.reason, 600), trigger: job.adaptTrigger?.kind ?? null };
    if (r.stop) {
      if (r.stop.kind === 'ask') job.counters.adjustments = Math.max(0, (job.counters.adjustments ?? 1) - 1); // asking the user a question didn't adjust the plan
      event(job, 'adjust-stop', { kind: r.stop.kind, text: head(r.stop.text, 600) }); save(job);
      // Retry on this card carries on with the plan as it stands (resume 'plan'); asking the orchestrator the same thing again can only
      // get the same answer (job-b37d458dc6, 2026-12-01: Retry re-asked it with the same stale text while the real block was already fixed).
      later(job, () => block(job, r.stop.kind === 'ask' ? `The orchestrator asks: ${r.stop.text}` : `The orchestrator couldn't find a way on: ${r.stop.text}`, { resume: 'plan' }));
      return 'Neon has asked the user. End your turn now.';
    }
    job.pendingAdjust = { ops: r.ops, card: r.card, checkChanges: r.checkChanges, entry, reviewed: false };
    event(job, 'adjust', { reason: entry.reason, ops: describeOps(r.ops), card: !!r.card, checkChanges: r.checkChanges.map((c) => c.step) }); save(job);
    if (r.card) { later(job, () => { to(job, 'awaiting_adjust_card', 'the change needs the user'); return raise(job, 'adjust', { reason: entry.reason, ops: describeOps(r.ops), ...r.card }); }); return 'This change goes to the user on a card first. End your turn now.'; }
    later(job, () => confirmOrApply(job));
    return r.checkChanges.length ? 'A reviewer on another engine checks the changed check first. End your turn now.' : 'Adjusted. Neon carries on with the plan. End your turn now.';
  }
  // A changed check waits for a reviewer on another engine (none available: the user's card), then the plan changes.
  async function confirmOrApply(job) {
    const p = job.pendingAdjust; if (!p) return next(job);
    if (p.checkChanges.length && !p.reviewed) {
      const reviewer = reviewerFor(job, job.adaptRole ?? roleFor(job, 'orchestrator'));
      if (!reviewer) { p.card = { paths: [], commands: [], finalChecks: null, noReviewer: true, why: ['No model on another engine can confirm the changed check, so you decide'] }; save(job); to(job, 'awaiting_adjust_card', 'no second engine for the check change'); return raise(job, 'adjust', { reason: p.entry.reason, ops: describeOps(p.ops), ...p.card, checkChanges: p.checkChanges }); }
      if (job.state !== 'adapting') to(job, 'adapting', 'a reviewer checks the changed check');
      return dispatch(job, 'review', { role: reviewer, task: { checkChange: p.checkChanges, reason: p.entry.reason, goal: job.plan.goal, root: job.worktree?.root ?? null, device: job.worktree?.device ?? null } });
    }
    return applyAdjust(job);
  }
  function applyAdjust(job) {
    const p = job.pendingAdjust; job.pendingAdjust = null; if (!p) return next(job);
    const cfg = cfgOf(job);
    for (const o of p.ops) {
      const s = typeof o.step === 'string' ? stepOf(job, o.step) : null;
      if (o.type === 'retry' && s) {
        const r = cfg.roles[s.currentRole];
        Object.assign(s, { state: 'pending', roleAttempts: 0, guidance: o.guidance || null });
        if (o.use_fallback && r?.fallback && cfg.roles[r.fallback] && roleFor(job, r.fallback) === r.fallback) { s.currentRole = r.fallback; s.usedFallback = true; }
      }
      if (o.type === 'skip_step' && s) { s.state = 'skipped'; s.skipped = { why: o.why, at: iso() }; }
      if (o.type === 'edit_step' && s) Object.assign(s, { title: o.title, spec: o.spec, files: o.files, checks: o.checks, state: 'pending', roleAttempts: 0, defects: [], guidance: null });
      if (o.type === 'add_step') { const i = o.after ? job.steps.findIndex((x) => x.id === o.after) + 1 : job.steps.length; job.steps.splice(i || job.steps.length, 0, { ...o.step, state: 'pending', currentRole: o.step.role, roleAttempts: 0, usedFallback: false, defects: [], result: null }); }
    }
    // What the plan now holds is inside the envelope (or the user approved it): the grant grows with it.
    job.grant.files = [...new Set([...(job.grant.files ?? []), ...job.steps.flatMap((s) => s.files)])];
    job.grant.commands = [...new Set([...(job.grant.commands ?? []), ...job.steps.flatMap((s) => cmdsOf(s.checks))])];
    job.plan.version = (job.plan.version ?? 1) + 1;
    const ops = describeOps(p.ops);
    (job.planLog ??= []).push({ version: job.plan.version, ...p.entry, ops });
    event(job, 'amended', { version: job.plan.version, ops });
    tell(job, { type: 'amended', version: job.plan.version, ops, reason: p.entry.reason, trigger: p.entry.trigger });
    to(job, 'executing', `plan v${job.plan.version}: ${head(ops, 150)}`);
    return next(job);
  }

  // A whole new plan for a job that can't go on as planned (blocked, or its working copy couldn't be made): back to the
  // orchestrator with what went wrong and any note, then a new plan card. Nothing runs until that card is approved, which
  // replaces the grant (the old one stays until then, so Plans & objectives and a leftover card still know the job was
  // approved). Steps that passed stay committed in the working copy (kept while the repo stays the same), and the
  // orchestrator is told which. A quick fix has no plan: it becomes a job, with what went wrong.
  async function replanJob(job, why, { note = '', by = 'owner' } = {}) {
    stopRun(job); job.blocked = null;
    if (job.lane === 'fix') return promote(job, note ? `${why} (note: ${note})` : why);
    const done = job.steps.filter((s) => s.state === 'passed').map((s) => ({ id: s.id, title: s.title, files: s.files, summary: s.result?.summary ?? '' }));
    job.redo = { why: tail(why, 600), ...(note ? { note: tail(note, 2000) } : {}), by };
    job.replanOf = null; job.counters.planTries = 0; job.counters.changes += 1;
    event(job, 'replan-job', { why: tail(why, 600), by, note: note ? tail(note, 500) : undefined });
    to(job, 'planning', `re-plan: ${tail(why, 200)}`);
    return dispatch(job, 'plan', { role: 'orchestrator', task: { goal: job.request.text, brief: job.request.brief ?? null, previous: job.plan, problem: why, note, done } });
  }

  // A cloud job reached student data: from here on it runs on local models only. The cloud run stops; the plan (written
  // without reading that data: the walls refused it) goes to the local orchestrator to plan properly.
  const runIsLocal = (job) => { const r = job.run && cfgOf(job).roles[job.run.role]; return !!r && ENGINES[r.engine]?.cls === 'local'; };
  const markLocal = (job, repo) => { job.local = true; event(job, 'local', { why: `${repo} is behind the student-data wall` }); save(job); tell(job, { type: 'went-local', repo }); };
  function goLocal(job, plan, replanning) {
    const run = accepted(job), repo = replanning ? job.repo : plan.repo;
    const why = `${repo} is behind the student-data wall, so this job runs on local models only`;
    markLocal(job, repo);
    if (job.worktree?.repo && job.worktree.repo !== repo) later(job, async () => { await ports.worktree.discard(snapshot(job)); job.worktree = null; save(job); });
    later(job, () => dispatch(job, 'plan', { role: 'orchestrator', task: replanning ? run.task : { goal: job.request.text, brief: job.request.brief ?? null, previous: plan, problem: `${why}. A cloud model wrote the plan below without being able to read the repo; check it against the code.`, note: '', done: [] } }));
    return 'This repo holds student data, so Neon moved the job to local models; they plan it from here. Stop now and end your turn.';
  }
  // A quick fix reached student data: same, its scope is sized again by a local fixer.
  function goLocalFix(job) {
    accepted(job); markLocal(job, job.scope?.repo ?? job.repo);
    later(job, () => dispatch(job, 'scope', { role: job.fix.role, task: { request: job.request } }));
    return 'This touches student data, so Neon moved the fix to a local model. Stop now and end your turn.';
  }

  // ---- brainstorm lane: the chat runs the thinker with this key; its brief puts up the build card
  function onBrief(job, brief) {
    accepted(job); job.brief = brief; to(job, 'awaiting_build_card', 'brief written');
    later(job, () => raise(job, 'build', { brief }));
    return 'Brief received. Neon asks the user whether to build it. End your turn.';
  }
  function startFix(job, request) {
    job.lane = 'fix'; job.request = request; job.fix = { role: 'fixer', roleAttempts: 1, usedFallback: false, defects: [], startedAt: iso() };
    to(job, 'scoping', 'quick fix');
    return dispatch(job, 'scope', { role: 'fixer', task: { request } });
  }
  function startJob(job, request) {
    job.lane = 'job'; job.request = request; to(job, 'planning', 'job');
    return dispatch(job, 'plan', { role: 'orchestrator', task: { goal: request.text, brief: request.brief ?? null } });
  }

  // ---- the permissions card (permissions.mjs). On every job, after its plan card; again before a step (or the final checks) that
  // needs a path the device protects by name and the job's grant doesn't cover yet. step: null (the whole plan) | step id | 'final'.
  const klassOf = (job) => (job.local ? 'local' : 'cloud');
  const scanFor = (job, step) => (ports.rootOf ? scanPlan({ root: ports.rootOf(snapshot(job)), repo: job.repo, steps: step === 'final' ? [] : step ? [stepOf(job, step)].filter(Boolean) : job.steps,
    finalChecks: !step || step === 'final' ? job.plan.final_checks : [], klass: klassOf(job), home: ports.homeDir?.() ?? '' }) : { lift: [], hard: [] });
  async function gatherPermissions(job, step) {
    const scan = scanFor(job, step), out = { step, lift: newLifts(scan, job.grant?.lift ?? []), hard: scan.hard, credentials: [], push: null };
    if (step) return out; // mid-job: only paths (credentials and the push were settled on the first card)
    for (const n of job.plan.needs?.credentials ?? []) {
      let st; try { st = (await ports.credentialStatus?.(n.name)) ?? { ok: true, missing: [] }; } catch (e) { st = { ok: false, missing: [e.message] }; }
      out.credentials.push({ name: n.name, commands: n.commands, why: n.why, ok: !!st.ok, missing: st.missing ?? [] });
    }
    try { out.push = (await ports.pushAccess?.(snapshot(job))) ?? null; } catch (e) { out.push = { ok: false, text: `Neon couldn't check it: ${e.message}` }; }
    return out;
  }
  const permissionsText = (p) => [...p.lift.map((l) => l.path), ...(p.credentials ?? []).map((c) => `credential ${c.name}${c.ok ? '' : ` (missing: ${c.missing.join('; ')})`}`), ...(p.push && !p.push.ok ? [`push: ${p.push.text}`] : [])].join(', ') || 'nothing beyond the plan';
  async function askPermissions(job, { step = null } = {}) {
    const p = await gatherPermissions(job, step);
    // Something no card can allow: the plan has to change around it (onPlan catches these first; this is for what changed since).
    if (p.hard.length) return step ? adapt(job, { kind: 'permissions', text: p.hard.join(' ') }) : replanJob(job, `Its permissions check found what no card can allow: ${p.hard.join(' ')}`, { by: 'neon' });
    const ready = p.credentials.every((c) => c.ok) && (!p.push || p.push.ok);
    job.pendingPermissions = p;
    to(job, 'awaiting_permissions_card', ready ? (step ? `${step === 'final' ? 'the final checks need' : `step ${step} needs`} a path approved` : 'permissions to approve') : 'something the job needs is missing');
    return raise(job, 'permissions', { goal: job.plan.goal, repo: job.repo, step, lift: p.lift, credentials: p.credentials, push: p.push, ready, local: job.local }, CARD_CHOICES.permissions.filter((c) => (ready ? c !== 'recheck' : c !== 'approve')));
  }
  // Before a step (or the final checks) runs: anything it needs that the grant doesn't cover raises the card first (or, when no
  // card can allow it, the plan is adjusted). true: the gate took the job somewhere else, so the caller stops; false: go on.
  async function permissionGate(job, { step }) {
    if (job.lane !== 'job' || !job.grant || !ports.rootOf) return false;
    const scan = scanFor(job, step);
    if (scan.hard.length) { await adapt(job, { kind: 'permissions', text: scan.hard.join(' ') }); return true; }
    if (newLifts(scan, job.grant.lift ?? []).length) { await askPermissions(job, { step }); return true; }
    return false;
  }

  // ---- cards and endings
  async function raise(job, kind, data, choices = CARD_CHOICES[kind]) {
    const id = await ports.card({ job: snapshot(job), kind, data, choices });
    clockOff(job); job.card = { id, kind, data, choices, at: iso() }; event(job, 'card', { kind, card: id }); save(job); return id;
  }
  // Stop and ask the owner. What was in progress (a run, an operation) is kept, so "retry" picks it up exactly there.
  // The same reason again with no model run in between means Retry can't help (it would fail the same way at once): that
  // card offers only a re-plan or cancel.
  // The same reason after a Retry that ran the models again (not a quota wait, which can pass) also drops Retry: it has been tried.
  const askedBlock = (b) => !!b && (b.resume === 'plan' || (b.resume === 'adapt' && /^The orchestrator (asks|couldn't find a way on):/.test(b.reason ?? '')));
  const quotaBlock = (b) => !!b && (!!b.transient || /is out of quota\b/i.test(b.reason ?? ''));
  async function block(job, reason, { resume = 'continue', step = null, rerun = null, transient = false, whole = false } = {}) {
    const run = rerun ?? (job.run ? { purpose: job.run.purpose, role: job.run.role, step: job.run.step, task: job.run.task } : null);
    stopRun(job);
    const runs = job.counters.runs ?? 0, prev = job.lastBlock, same = prev && prev.reason === reason;
    const instant = same && prev.runs === runs, retried = same && !instant && prev.retried && !transient;
    const repeat = instant || retried ? (prev.repeat ?? 0) + 1 : 0;
    job.lastBlock = { reason, runs, repeat, ...(retried ? { after: 'retry' } : {}) };
    job.blocked = { reason, resume, step, from: job.state, run, op: job.op, ...(whole ? { whole: true } : {}), ...(transient ? { transient: true } : {}) }; job.op = null; to(job, 'blocked', reason);
    // Out of quota is transient: adjusting the plan cannot fix a quota limit (and for an orchestrator quota block would clobber adaptTrigger and loop).
    const choices = CARD_CHOICES.blocked.filter((c) => !(repeat && c === 'retry') && !((job.lane === 'brainstorm' || transient) && c === 'replan'));
    return raise(job, 'blocked', { reason, ...(repeat ? { repeat, ...(retried ? { after: 'retry' } : {}) } : {}), lane: job.lane, ...(whole || !(job.plan && job.grant) ? { whole: true } : {}), ...(askedBlock(job.blocked) ? { asked: true } : {}), ...(transient ? { transient: true } : {}) }, choices); // whole: its re-plan is a new plan, not an adjustment
  }
  // Out of budget: hold what was about to run (or the run in progress) and ask. Suggests enough for the steps left (3 cloud runs each:
  // work, review, one retry) or one more hour.
  async function askBudget(job, kind, hold = null) {
    const run = hold ?? (job.run ? { purpose: job.run.purpose, role: job.run.role, step: job.run.step, task: job.run.task } : null);
    stopRun(job);
    const total = job.steps.length, left = job.steps.filter((x) => !DONE.includes(x.state)).length;
    const add = kind === 'cloud' ? Math.max(5, 3 * left + 2) : 1;
    job.budgetHold = { kind, from: job.state, run, add, op: job.op }; job.op = null;
    to(job, 'awaiting_budget_card', kind === 'cloud' ? `used its ${job.budget.cloud} cloud runs` : `ran past its ${job.budget.hours} hours`);
    const choices = CARD_CHOICES.budget.filter((c) => c !== 'replan' || (job.lane === 'job' && job.plan && job.grant));
    return raise(job, 'budget', { kind, budget: kind === 'cloud' ? job.budget.cloud : job.budget.hours, used: job.counters.cloudRuns, add, left, total, branch: job.worktree?.branch ?? null }, choices);
  }
  // The plan's own size sets its cloud-run budget: 3 per step (work, review, one retry) and 4 for planning, adjusting and sign-off,
  // never below the pipeline's setting and at most 100. (A fixed 20 stopped a 9-step plan at step 7.)
  const sizedBudget = (job, steps) => ({ ...job.budget, cloud: Math.min(100, Math.max(cfgOf(job).budget.cloud, 3 * steps.length + 4)) });
  async function finish(job, state, text) {
    stopRun(job); keyring.revokeJob(job.id); job.op = null; job.card = null;
    job.outcome = { status: state, text, at: iso() }; to(job, state, text);
    try { await ports.report?.(snapshot(job)); } catch (e) { log(`pipeline ${job.id}: report failed: ${e.message}`); }
  }
  // The job's clock (its hours budget) runs only while Neon is working on it, not while a card waits for the owner.
  const clockOn = (job) => { job.clock ??= { activeMs: 0, since: null }; if (job.clock.since == null) job.clock.since = now(); };
  const clockOff = (job) => { if (job.clock?.since != null) { job.clock.activeMs += now() - job.clock.since; job.clock.since = null; } };
  const activeMs = (job) => (job.clock ? job.clock.activeMs + (job.clock.since != null ? now() - job.clock.since : 0) : 0);
  const overTime = (job) => !!job.grant && activeMs(job) > job.budget.hours * 3600000;

  async function applyAnswer(job, cardId, choice, { note = '', by = null } = {}) {
    if (!job || !job.card || job.card.id !== cardId) throw toModel('That card is no longer current.');
    const kind = job.card.kind;
    if (!(job.card.choices ?? CARD_CHOICES[kind]).includes(choice)) throw toModel(`"${choice}" isn't a choice on this ${kind} card.`);
    job.card = null; event(job, 'answer', { kind, choice, ...(by ? { by } : {}), note: note ? tail(note, 500) : undefined }); save(job);
    if (job.grant || choice === 'approve' || choice === 'approve_ask_ship') clockOn(job);
      if (kind === 'plan') {
        if (choice === 'cancel') { if (job.worktree) await ports.worktree.discard(snapshot(job)); return finish(job, 'cancelled', 'Cancelled on the plan card.'); }
        if (choice === 'change') { job.counters.changes += 1; to(job, 'planning', 'the owner asked for changes'); return dispatch(job, 'plan', { role: 'orchestrator', task: { goal: job.plan.goal, brief: job.request.brief ?? null, previous: job.plan, note } }); }
        const files = [...new Set(job.steps.flatMap((s) => s.files))], commands = [...new Set([...job.steps.flatMap((s) => s.checks.filter((c) => c.type === 'command').map((c) => c.run)), ...job.plan.final_checks.map((c) => c.run)])];
        // A production repo (Methods Market, Horde store) always gets its own ship card (the owner, 2026-11-29).
        job.grant = { planHash: job.plan.hash, files, commands, ship: job.plan.ship, askBeforeShip: choice === 'approve_ask_ship' || cfgOf(job).shipDefault === 'ask' || !!ports.shipProfile?.(job)?.production, at: iso(),
          scope: job.plan.scope ?? scopeOf({ steps: job.steps }), programs: [...programsOfAll(commands)] }; // the envelope adjustments may use without asking
        job.grant.lift = []; job.grant.credentials = {}; // the permissions card (next) fills these
        job.redo = null; // the card that showed why this plan was redone is answered
        return askPermissions(job);
      }
      if (kind === 'permissions') {
        const p = job.pendingPermissions ?? { lift: [], credentials: [], step: null };
        job.pendingPermissions = null;
        if (choice === 'cancel') { if (job.worktree) await ports.worktree.discard(snapshot(job)); return finish(job, 'cancelled', 'Cancelled on the permissions card.'); }
        if (choice === 'recheck') return askPermissions(job, { step: p.step });
        const asked = permissionsText(p);
        if (choice === 'change') return p.step ? adapt(job, { kind: 'permissions_declined', text: `the user didn't approve what ${p.step === 'final' ? 'the final checks' : `step ${p.step}`} needs (${asked})`, note }, { by: 'owner' })
          : replanJob(job, `The user sent the plan back from its permissions card. It asked for: ${asked}.`, { note, by: 'owner' });
        job.grant.lift = [...new Set([...(job.grant.lift ?? []), ...p.lift.map((l) => l.path)])];
        if (!p.step) job.grant.credentials = Object.fromEntries((p.credentials ?? []).map((c) => [c.name, c.commands]));
        job.grant.permissionsAt = iso();
        to(job, 'executing', p.step ? `permissions for ${p.step === 'final' ? 'the final checks' : `step ${p.step}`} approved` : 'permissions approved'); return next(job);
      }
      if (kind === 'delta') {
        if (choice === 'cancel') return finish(job, 'cancelled', 'Cancelled on the change card.');
        job.grant.files.push(...job.pendingDelta.files); job.grant.commands.push(...job.pendingDelta.commands); job.pendingDelta = null;
        to(job, 'executing', 'change approved'); return next(job);
      }
      if (kind === 'ship' && choice === 'skip_ship') { job.landOnly = true; return ship(job); }
      if (kind === 'ship') return choice === 'ship' ? ship(job) : finish(job, choice === 'cancel' ? 'cancelled' : 'done', choice === 'cancel' ? 'Cancelled before shipping; the work is on the job branch.' : 'Done; the work is committed on the job branch and was not shipped.');
      if (kind === 'blocked') {
        if (choice === 'cancel') { if (job.worktree) await ports.worktree.discard(snapshot(job)); return finish(job, 'cancelled', `Cancelled while blocked: ${job.blocked.reason}`); }
        const b = job.blocked; job.blocked = null;
        if (choice === 'replan') return job.lane === 'job' && job.plan && job.grant && !b.whole ? adapt(job, { kind: 'user', text: b.reason, note }, { by: 'owner' }) : replanJob(job, b.reason, { note, by: 'owner' });
        if (job.lastBlock) job.lastBlock.retried = true; // if it ends the same way again, Retry is off on that card
        // The orchestrator stopped to ask (or gave up) and the user says go on: the plan runs again as it stands, from its first unfinished
        // step, with no adjustment spent. If it fails the same way, the usual ladder brings the orchestrator back. (A block like this
        // raised before 2026-12-01 has resume 'adapt'; its reason says what it was.)
        if (askedBlock(b)) { for (const st of job.steps) if (st.state === 'pending') st.roleAttempts = 0; to(job, 'executing', 'the owner asked to carry on with the plan as it stands'); return next(job); }
        if (b.resume === 'adapt') return adapt(job, job.adaptTrigger ?? { kind: 'user', text: b.reason }, { by: 'owner' });
        if (b.resume === 'commit') { const s = stepOf(job, b.step); to(job, 'executing', 'the owner asked to retry the commit'); return passStep(job, s); }
        if (b.resume === 'step') { const s = stepOf(job, b.step); Object.assign(s, { state: 'pending', currentRole: s.role, roleAttempts: 0, usedFallback: false }); to(job, 'executing', 'the owner asked to try again'); return next(job); }
        if (b.resume === 'accept') { job.state = 'executing'; return accept(job); }
        if (b.resume === 'ship') return ship(job);
        job.run = b.run ? { ...b.run, id: 'interrupted' } : null; job.op = b.op ?? null;
        to(job, b.from, 'the owner asked to try again'); return resume(job);
      }
      if (kind === 'unmerged') {
        const u = job.unmerged ?? {}; job.unmerged = null;
        if (choice === 'keep_branch') return finish(job, 'done', `Done, not merged: ${u.why ?? 'the checkout could not take it'}. The work stays on branch ${u.branch ?? job.worktree?.branch} in ${u.repo ?? job.repo}.`);
        return ship(job); // the user cleared the way: land (and push, deploy) again; still blocked, the card comes back
      }
      if (kind === 'budget') {
        const h = job.budgetHold ?? { kind: 'cloud', from: 'executing', run: null, add: 5 }; job.budgetHold = null;
        const left = job.steps.filter((x) => !DONE.includes(x.state)).length;
        if (choice === 'stop') return finish(job, 'stopped', `Stopped on its budget card with ${left} of ${job.steps.length} steps left. The finished steps stay committed${job.worktree?.branch ? ` on ${job.worktree.branch}` : ''}.`);
        if (choice === 'replan') { job.budget.cloud += 3; save(job); return adapt(job, { kind: 'budget', text: `The job used its cloud-run budget with ${left} of ${job.steps.length} steps left. Plan the rest to fit in fewer cloud runs: local (Strata) roles where the work allows, small steps merged.`, note }, { by: 'owner' }); }
        if (h.kind === 'cloud') job.budget.cloud += h.add; else job.budget.hours += h.add;
        job.op = h.op ?? null; to(job, h.from, h.kind === 'cloud' ? `budget raised to ${job.budget.cloud} cloud runs` : `budget raised to ${job.budget.hours} hours`);
        if (h.run) return dispatch(job, h.run.purpose, { role: h.run.role, step: h.run.step ? stepOf(job, h.run.step) : null, task: h.run.task, standin: !!h.run.standin, quotaFallback: !!h.run.quotaFallback, primaryRole: h.run.primaryRole ?? null });
        return h.from === 'executing' ? next(job) : resume(job);
      }
      if (kind === 'adjust') {
        if (choice === 'cancel') { job.pendingAdjust = null; if (job.worktree) await ports.worktree.discard(snapshot(job)); return finish(job, 'cancelled', 'Cancelled on the change card.'); }
        const p = job.pendingAdjust;
        if (choice === 'decline' || !p) { job.pendingAdjust = null; return adapt(job, { kind: 'declined', text: `the user said no to: ${p?.card?.why?.join(' | ') ?? 'that change'}`, note }, { by: 'owner' }); }
        if (p.card) { // the user widened the envelope, or changed the definition of done
          job.grant.scope = [...new Set([...(job.grant.scope ?? []), ...p.card.paths])]; job.grant.commands = [...new Set([...(job.grant.commands ?? []), ...p.card.commands])];
          job.grant.programs = [...new Set([...(job.grant.programs ?? []), ...programsOfAll(p.card.commands)])];
          if (p.card.finalChecks) { job.plan.final_checks = p.card.finalChecks; event(job, 'done-changed', { final_checks: p.card.finalChecks.map((c) => c.run) }); }
          if (p.card.noReviewer) p.reviewed = true; // no second engine could confirm the changed check; the user did
          p.card = null;
        }
        save(job); return confirmOrApply(job);
      }
      if (kind === 'diff') {
        if (choice === 'make_job') return promote(job, 'the owner asked for a job');
        if (choice === 'discard') { await ports.worktree.discard(snapshot(job)); return finish(job, 'cancelled', 'Discarded; nothing changed in the repo.'); }
        job.landOnly = choice !== 'apply_ship';
        job.op = { name: 'commit' }; save(job); await ports.worktree.commit(snapshot(job)); job.op = null; save(job);
        return ship(job);
      }
      if (kind === 'build') {
        const request = { text: job.brief.goal, brief: job.brief, from: job.request.from };
        if (choice === 'keep') { to(job, 'thinking', 'keep brainstorming'); return; }
        return choice === 'build' ? startFix(job, request) : startJob(job, request);
      }
  }
  async function answer(jobId, cardId, choice, opts = {}) {
    return enqueue(jobId, () => applyAnswer(jobs.get(jobId), cardId, choice, opts));
  }

  // ---- after a restart: pick each unfinished job up where it was. A model run that was going is started again (the
  // restart killed it; that doesn't count against it); a card is shown again; a step's checks run again. Shipping is
  // never repeated blindly: the owner is asked first.
  async function resume(job) {
    if (job.card) {
      const c = job.card; job.card = null; tell(job, { type: 'card-retired', card: c.id });
      const qt = c.kind === 'blocked' && quotaBlock(job.blocked);
      const data = { ...(c.data ?? {}), ...(c.kind === 'blocked' && askedBlock(job.blocked) ? { asked: true } : {}), ...(qt ? { transient: true } : {}) };
      const choices = (c.choices ?? CARD_CHOICES[c.kind]).filter((x) => !(qt && x === 'replan'));
      return raise(job, c.kind, data, choices); // a saved question card gets "Carry on as planned"; a saved quota card drops "Adjust the plan"
    }
    if (job.op?.name === 'neon-swap') { // Neon restarted onto the job's image: is it the one running?
      const { swap, text } = job.op, v = await ports.verifyNeon(swap); job.op = null;
      return v.ok ? finish(job, 'done', `Shipped: ${text}; Neon restarted on the new image and is running.`) : finish(job, 'failed', `Shipping failed: ${text}; ${v.text}.`);
    }
    if (job.op?.name === 'ship' || job.state === 'shipping') return block(job, 'Neon restarted while shipping. Check the target, then retry to ship again.', { resume: 'ship' });
    if (job.run) {
      const r = job.run; job.run = null; event(job, 'redispatch', { purpose: r.purpose, role: r.role, step: r.step });
      if (r.purpose === 'think') return;
      return dispatch(job, r.purpose, { role: r.role, step: r.step ? stepOf(job, r.step) : null, task: r.task });
    }
    const op = job.op; job.op = null;
    if (op?.name === 'commit') { await ports.worktree.commit(snapshot(job)); save(job); return job.lane === 'fix' || !job.grant?.askBeforeShip ? ship(job) : (to(job, 'awaiting_ship_card', 'resumed'), raise(job, 'ship', { ship: job.plan.ship, shipText: ports.shipDescribe?.(snapshot(job)) ?? null })); }
    switch (job.state) { // nothing was going: start again from the state the job is in
      case 'planning': return dispatch(job, 'plan', { role: 'orchestrator', task: { goal: job.request.text, brief: job.request.brief ?? null, promotedFrom: job.promotedFrom } });
      case 'replanning': { const s = stepOf(job, job.replanOf); return dispatch(job, 'plan', { role: 'orchestrator', task: { goal: job.plan.goal, repo: job.repo, replan: { step: { id: s.id, kind: s.kind, title: s.title, spec: s.spec, files: s.files }, defects: s.defects } } }); }
      case 'executing': { const c = job.steps.find((x) => x.state === 'committing'); if (c) return passStep(job, c); const s = job.steps.find((x) => x.state === 'checking' || x.state === 'reviewing'); if (s) { s.state = 'checking'; save(job); return checkStep(job, s, null); } return next(job); }
      case 'accepting': return accept(job);
      case 'adapting': return job.pendingAdjust ? confirmOrApply(job) : adapt(job, job.adaptTrigger ?? { kind: 'user', text: 'Neon restarted while the plan was being adjusted' });
      case 'scoping': return dispatch(job, 'scope', { role: job.fix.role, task: { request: job.request } });
      case 'fixing': return dispatchFix(job);
      case 'fix_checking': case 'fix_reviewing': job.state = 'fix_checking'; save(job); return checkFix(job, null);
      case 'awaiting_plan_card': return raise(job, 'plan', { goal: job.plan.goal, repo: job.repo, steps: job.steps, ship: job.plan.ship });
      case 'awaiting_delta_card': return raise(job, 'delta', job.pendingDelta);
      case 'awaiting_permissions_card': return askPermissions(job, { step: job.pendingPermissions?.step ?? null });
      case 'awaiting_budget_card': return askBudget(job, job.budgetHold?.kind ?? 'cloud', job.budgetHold?.run ?? null);
      case 'awaiting_ship_card': return raise(job, 'ship', { ship: job.plan.ship });
      case 'awaiting_diff_card': return diffCard(job);
      case 'awaiting_build_card': return raise(job, 'build', { brief: job.brief });
      case 'blocked': {
        const qt = quotaBlock(job.blocked);
        const choices = CARD_CHOICES.blocked.filter((c) => !((job.lane === 'brainstorm' || qt) && c === 'replan'));
        return raise(job, 'blocked', { reason: job.blocked?.reason, lane: job.lane, ...(askedBlock(job.blocked) ? { asked: true } : {}), ...(qt ? { transient: true } : {}) }, choices);
      }
      default: return undefined; // thinking: the chat drives it
    }
  }

  // ---- live progress (the job chip in the header, web/job-status.js). activity: every tool call a run's key makes, counted on
  // the run (in memory; saved with the job's next change). status: the jobs going now, and ones that ended in the last 15 minutes.
  function activity(scope, tool) {
    const job = jobs.get(scope?.job); if (!job?.run || job.run.id !== scope.run) return;
    job.run.calls = (job.run.calls ?? 0) + 1; job.run.lastTool = String(tool ?? '').slice(0, 60); job.run.lastAt = iso();
  }
  function statusOf(job) {
    const cfg = cfgOf(job), r = job.run && job.run.id !== 'interrupted' ? job.run : null, role = r ? cfg.roles[r.role] : null;
    const cur = job.steps.find((s) => ['running', 'checking', 'reviewing', 'committing'].includes(s.state));
    return { id: job.id, lane: job.lane, state: job.state, local: !!job.local, title: head(job.plan?.goal ?? job.request?.text, 160), createdAt: job.createdAt, updatedAt: job.updatedAt,
      run: r ? { purpose: r.purpose, role: role?.name ?? r.role, engine: ENGINES[role?.engine]?.label ?? role?.engine ?? null, local: ENGINES[role?.engine]?.cls === 'local', model: (r.standin ? role?.standin : role?.model) ?? null,
        startedAt: r.startedAt, calls: r.calls ?? 0, lastTool: r.lastTool ?? null, lastAt: r.lastAt ?? null, rejected: r.badSubmits ?? 0, lastRejection: r.lastErrors?.[0] ? head(r.lastErrors[0], 300) : null } : null,
      steps: { done: job.steps.filter((s) => DONE.includes(s.state)).length, total: job.steps.length, current: cur ? { id: cur.id, title: cur.title, state: cur.state } : null },
      planTries: job.counters.planTries ?? 0, op: job.op?.name ?? null, card: job.card ? { kind: job.card.kind } : null, blocked: job.blocked?.reason ?? null, outcome: job.outcome ?? null,
      plan: job.plan ? { version: job.plan.version ?? 1, adjustments: job.counters.adjustments ?? 0, last: job.planLog?.at(-1) ? { version: job.planLog.at(-1).version, ops: job.planLog.at(-1).ops, reason: head(job.planLog.at(-1).reason, 300) } : null } : null };
  }
  const stepOf = (job, id) => job.steps.find((s) => s.id === id);
  const snapshot = (job) => JSON.parse(JSON.stringify(job));
  // A brainstorm turn: the thinker's role (Strata when the thread touches student data) and a read-only key with submit_brief.
  function thinkTurn(jobId) {
    const job = jobs.get(jobId); if (!job || job.state !== 'thinking') throw new Error('not a brainstorm that is thinking');
    const cfg = cfgOf(job), roleId = roleFor(job, 'thinker'), r = cfg.roles[roleId];
    finishRun(job); job.run = { id: newId('run'), purpose: 'think', role: roleId, step: null, task: {}, startedAt: iso(), badSubmits: 0, submitted: false }; save(job);
    return { run: job.run.id, role: { id: roleId, ...r }, key: keyring.mint({ job: job.id, run: job.run.id, purpose: 'think', engine: ENGINE_USER[r.engine], cls: ENGINES[r.engine].cls }) };
  }

  // Load unfinished jobs from disk (call once at startup, then resumeAll()).
  for (const id of existsSync(dir) ? readdirSync(dir) : []) {
    const f = `${dir}/${id}/state.json`; if (!existsSync(f)) continue;
    try { const job = JSON.parse(readFileSync(f, 'utf8')); if (job.backend !== 'herdr') jobs.set(job.id, job); } catch (e) { log(`pipeline: could not read ${f}: ${e.message}`); }
  }

  const short = (id) => String(id).replace(/^job-/, '');
  const api = {
    // Start a job, a quick fix or a brainstorm. request: { text, from, brief? }; local: the work touches student data.
    // plan: a plan written by hand (a job only). It is checked like the orchestrator's, and the job starts at its plan card.
    // from: { id, plan, why, note, by } when this job picks up one that ended unfinished (restart): it is planned with that.
    async start({ lane = 'job', request, local = false, plan = null, from = null }) {
      const { version, config } = store.get();
      const errors = validatePipeline(config).filter((i) => i.level === 'error');
      if (errors.length) throw new Error(`The pipeline settings have errors: ${errors.map((e) => e.text).join(' ')}`);
      if (!['job', 'fix', 'brainstorm'].includes(lane)) throw new Error(`unknown lane ${lane}`);
      const job = { id: newId('job'), lane, state: 'new', createdAt: iso(), pipelineVersion: version, local: !!local, request: { text: String(request?.text ?? ''), from: request?.from ?? 'owner', ...(request?.brief ? { brief: request.brief } : {}), ...(request?.task ? { task: String(request.task).slice(0, 500) } : {}) },
        repo: null, plan: null, steps: [], grant: null, scope: null, fix: null, fixCommands: [], fixLimits: { ...config.fix }, budget: { ...config.budget },
        counters: { cloudRuns: 0, planTries: 0, replans: 0, changes: 0 }, run: null, op: null, card: null, worktree: null, blocked: null, outcome: null, promotedFrom: null };
      jobs.set(job.id, job); event(job, 'created', { pipelineVersion: version }); save(job);
      if (plan) {
        if (lane !== 'job') throw new Error('only a job starts from a plan');
        const p = parse('submit_plan', plan); const { errors, steps } = p.ok ? checkPlan(plan, { pipeline: config, local: job.local, isWalled: (x) => ports.isWalled?.(x, { ...job, repo: plan.repo }) ?? null }) : { errors: p.errors, steps: [] };
        if (errors.length) { jobs.delete(job.id); throw new Error(`The plan isn't valid: ${errors.join(' ')}`); }
        await enqueue(job.id, () => { job.request.text ||= plan.goal; job.run = { id: 'by-hand', purpose: 'plan', submitted: false, badSubmits: 0 }; to(job, 'planning', 'a plan written by hand'); return onPlan(job, plan); });
        return job.id;
      }
      if (from) {
        await enqueue(job.id, () => {
          job.from = { job: from.id }; job.redo = { why: tail(from.why, 600), ...(from.note ? { note: tail(from.note, 2000) } : {}), by: from.by ?? 'owner' }; save(job);
          to(job, 'planning', `picks up ${from.id}`);
          return dispatch(job, 'plan', { role: 'orchestrator', task: { goal: job.request.text, brief: job.request.brief ?? null, previous: from.plan ?? null, problem: from.why, note: from.note ?? '', from: from.id, done: [] } });
        });
        return job.id;
      }
      await enqueue(job.id, () => (lane === 'brainstorm' ? to(job, 'thinking', 'brainstorm') : lane === 'fix' ? startFix(job, job.request) : startJob(job, job.request)));
      return job.id;
    },
    // Adjust a job from the chat (pipeline_jobs) or the card: a blocked job is re-planned around what stopped it; a plan
    // still waiting on its card goes back with the note. Either way the user approves a new plan card before anything runs.
    replan: (jobId, { note = '', by = 'owner' } = {}) => enqueue(jobId, async () => {
      const job = jobs.get(jobId);
      if (!job) throw toModel(`There is no job ${short(jobId)}.`);
      const card = job.card, retire = (why) => { if (!card) return; job.card = null; event(job, 'answer', { kind: card.kind, choice: card.kind === 'plan' || card.kind === 'permissions' ? 'change' : 'replan', by, note: note ? tail(note, 500) : undefined }); tell(job, { type: 'card-retired', card: card.id, why }); };
      if (job.state === 'blocked' && job.lane !== 'brainstorm') {
        if (quotaBlock(job.blocked)) throw toModel(`Job ${short(jobId)} is waiting for quota to reset; retry once it resets instead of adjusting the plan.`);
        if (job.grant) clockOn(job);
        const reason = job.blocked?.reason ?? 'it was blocked', adjusts = job.lane === 'job' && job.plan && job.grant && !job.blocked?.whole;
        retire(`${adjusts ? 'Adjusting the plan' : 'Re-planning'}, asked in the chat${note ? `: ${tail(note, 200)}` : ''}.`);
        if (adjusts) await adapt(job, { kind: 'user', text: reason, note }, { by }); else await replanJob(job, reason, { note, by });
        return { state: job.state, lane: job.lane };
      }
      if (job.state === 'awaiting_permissions_card') { // the same as "Change the plan" on that card
        if (!String(note).trim()) throw toModel('Say what should change in the plan (note).');
        const p = job.pendingPermissions ?? { lift: [], credentials: [], step: null }; job.pendingPermissions = null;
        retire(`Sent back from the chat: ${tail(note, 200)}`); clockOn(job);
        if (p.step) await adapt(job, { kind: 'permissions_declined', text: `the user didn't approve what ${p.step === 'final' ? 'the final checks' : `step ${p.step}`} needs (${permissionsText(p)})`, note }, { by });
        else await replanJob(job, `The user sent the plan back from its permissions card. It asked for: ${permissionsText(p)}.`, { note, by });
        return { state: job.state, lane: job.lane };
      }
      if (job.state === 'awaiting_plan_card') {
        if (!String(note).trim()) throw toModel('Say what should change in the plan (note).');
        retire(`Sent back from the chat: ${tail(note, 200)}`);
        job.counters.changes += 1; to(job, 'planning', 'plan sent back from the chat');
        await dispatch(job, 'plan', { role: 'orchestrator', task: { goal: job.plan.goal, brief: job.request.brief ?? null, previous: job.plan, note } }); return { state: job.state, lane: job.lane };
      }
      if (FINAL.includes(job.state)) throw toModel(`Job ${short(jobId)} has ended (${job.state}). Use restart to pick it up as a new job.`);
      throw toModel(`Job ${short(jobId)} is ${job.state.replace(/_/g, ' ')}: it isn't stuck, so there is nothing to re-plan. Let it run, or the user can cancel it.`);
    }),
    // A job (or quick fix) that ended unfinished (failed, stopped, cancelled) starts again as a new job: the orchestrator
    // plans it with the old plan, what ended it and the note; the user approves that plan on its card.
    async restart(jobId, { note = '', by = 'owner' } = {}) {
      const old = jobs.get(jobId);
      if (!old) throw toModel(`There is no job ${short(jobId)}.`);
      if (!['failed', 'stopped', 'cancelled'].includes(old.state) || !['job', 'fix'].includes(old.lane)) throw toModel(`Job ${short(jobId)} is ${old.state.replace(/_/g, ' ')}; only a job or quick fix that ended unfinished (failed, stopped or cancelled) can be restarted.${old.state === 'blocked' || old.state === 'awaiting_plan_card' ? ' Re-plan it instead.' : ''}`);
      return api.start({ lane: 'job', request: { text: old.request.text, from: old.request.from, ...(old.request.brief ? { brief: old.request.brief } : {}) }, local: old.local,
        from: { id: old.id, plan: old.plan, why: old.outcome?.text ?? old.blocked?.reason ?? 'it ended before finishing', note, by } });
    },
    // Re-post an open waiting card (plan, permissions, blocked, adjust, budget, ship, diff, build, unmerged) to the chat without running any model.
    resendCard: (jobId, { by = 'chat' } = {}) => enqueue(jobId, async () => {
      const job = jobs.get(jobId);
      if (!job) throw toModel(`There is no job ${short(jobId)}.`);
      if (FINAL.includes(job.state)) throw toModel(`Job ${short(jobId)} has ended (${job.state}), so it has no open card.`);
      if (!job.card) throw toModel(`Job ${short(jobId)} has no open card right now (state: ${job.state.replace(/_/g, ' ')}).`);
      const c = job.card;
      job.card = null;
      tell(job, { type: 'card-retired', card: c.id, why: 'Re-sent below.' });
      const qt = c.kind === 'blocked' && quotaBlock(job.blocked);
      const data = { ...(c.data ?? {}), ...(c.kind === 'blocked' && askedBlock(job.blocked) ? { asked: true } : {}), ...(qt ? { transient: true } : {}) };
      const choices = (c.choices ?? CARD_CHOICES[c.kind]).filter((x) => !(qt && x === 'replan'));
      event(job, 'card-resent', { kind: c.kind, from: c.id, by });
      const card = await raise(job, c.kind, data, choices);
      return { kind: c.kind, card, choices };
    }),
    // Retry a blocked job whose open blocked card offers Retry (e.g. after quota resets or an external fix). Never triggers shipping.
    retry: (jobId, { by = 'chat' } = {}) => enqueue(jobId, async () => {
      const job = jobs.get(jobId);
      if (!job) throw toModel(`There is no job ${short(jobId)}.`);
      if (FINAL.includes(job.state)) throw toModel(`Job ${short(jobId)} has ended (${job.state}). Use restart to pick it up as a new job.`);
      if (job.state !== 'blocked' || !job.card || job.card.kind !== 'blocked') throw toModel(`Job ${short(jobId)} isn't waiting on a blocked card (state: ${job.state.replace(/_/g, ' ')}).`);
      if (job.blocked?.resume === 'ship') throw toModel(`Job ${short(jobId)} is waiting to retry shipping; the user has to tap the ship/retry card themselves (use resend_card to re-post it).`);
      const choices = job.card.choices ?? CARD_CHOICES.blocked;
      if (!choices.includes('retry')) throw toModel(`Retry isn't available on job ${short(jobId)}'s blocked card (it already failed the same way). Use replan instead.`);
      const card = job.card;
      tell(job, { type: 'card-retired', card: card.id, why: 'Retried from the chat.' });
      await applyAnswer(job, card.id, 'retry', { by });
      return { state: job.state, lane: job.lane };
    }),
    // The thinker's key for a brainstorm thread: read-only tools plus submit_brief.
    thinkerKey: (jobId) => thinkTurn(jobId).key,
    thinkTurn,
    // The thinker's turn is over (it answered, failed or was stopped): its key goes, and the thread keeps thinking.
    thinkEnded: (jobId, runId) => enqueue(jobId, () => { const job = jobs.get(jobId); return job ? runEnded(job, runId, {}) : undefined; }),
    // A panel member or a model named in a brainstorm: a read-only key of its own (no submit tool) for one answer; revokeRun after.
    consultKey(jobId, engine) {
      const job = jobs.get(jobId); if (!job || job.lane !== 'brainstorm' || FINAL.includes(job.state)) throw new Error('not a brainstorm');
      if (!ENGINES[engine]) throw new Error(`unknown engine ${engine}`);
      if (job.local && ENGINES[engine].cls !== 'local') throw new Error('this brainstorm touches student data, so only local models may see it');
      const run = newId('consult'); return { run, key: keyring.mint({ job: job.id, run, purpose: 'consult', engine: ENGINE_USER[engine], cls: ENGINES[engine].cls }) };
    },
    revokeRun: (run) => keyring.revokeRun(run),
    // A brainstorm that touched student data stays on local models from then on.
    markLocal: (jobId) => enqueue(jobId, () => { const job = jobs.get(jobId); if (!job || job.local || FINAL.includes(job.state)) return; job.local = true; event(job, 'local', {}); save(job); }),
    // End a brainstorm (the user moved on): a running turn is stopped, and the thread is done.
    endBrainstorm: (jobId, text = 'Brainstorm ended.') => enqueue(jobId, async () => { const job = jobs.get(jobId); if (!job || job.lane !== 'brainstorm' || FINAL.includes(job.state)) return; stopRun(job); return finish(job, 'done', text); }),
    submit, answer,
    cancel: (jobId, why = 'Cancelled.') => enqueue(jobId, async () => { const job = jobs.get(jobId); if (!job || FINAL.includes(job.state)) return; if (job.worktree) await ports.worktree.discard(snapshot(job)); return finish(job, 'cancelled', why); }),
    resumeAll: () => Promise.all([...jobs.values()].filter((j) => !FINAL.includes(j.state)).map((j) => enqueue(j.id, () => { event(j, 'resumed', {}); return resume(j); }))),
    // Budgets that run out while nothing else happens (a hung run, a long wait): call every minute or so.
    tick: () => Promise.all([...jobs.values()].filter((j) => !FINAL.includes(j.state)).map((j) => enqueue(j.id, () => {
      if (j.grant && overTime(j) && !j.card) return askBudget(j, 'hours'); // a run that went on too long is stopped and held for the answer
      if (j.lane === 'fix' && ['scoping', 'fixing', 'fix_checking'].includes(j.state) && fixOverTime(j)) return promote(j, `the quick fix ran past its ${j.fixLimits.minutes} minutes`);
    }))),
    get: (id) => (jobs.has(id) ? snapshot(jobs.get(id)) : null),
    quotas: () => (ports.quota?.summary ? ports.quota.summary(store.get().config) : Promise.resolve(null)),
    activity,
    status: ({ endedWithinMs = 15 * 60000 } = {}) => [...jobs.values()].filter((j) => j.lane !== 'brainstorm' && j.state !== 'new' && (!FINAL.includes(j.state) || now() - Date.parse(j.outcome?.at ?? j.updatedAt ?? 0) < endedWithinMs))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(statusOf),
    list: () => [...jobs.values()].map(snapshot),
    events: (id) => { const f = `${dir}/${id}/events.jsonl`; return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; },
    // Resolves when everything queued for the job (including what that queued) has run. For tests and shutdown.
    async settled(id) { let t; do { t = tails.get(id); await t; await new Promise((r) => setImmediate(r)); } while (t !== tails.get(id)); },
    // What /mcp/shell needs: resolve a pipeline key, list its submit tools, take a submission.
    mcp: { keys: keyring, toolDefs, submit },
  };
  return api;
}
