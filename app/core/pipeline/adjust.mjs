// An adjustment to a running job's plan (submit_adjust), checked here before anything changes. The orchestrator picks
// typed actions; Neon decides what each one may do (the owner, 2026-11-30: one plan that adapts, a changed check confirmed by
// a reviewer on another engine, the final checks only with the user's OK):
//   inside the envelope (envelope.mjs) -> applied at once, as the plan's next version
//   a step's checks changed or removed -> applied only after a reviewer on another engine agrees
//   files outside the scope, programs the plan never ran, new final checks -> the user's card first
//   ask_user / give_up -> the job stops on a card with the question or the reason
// checkAdjust returns { errors, ops, card, checkChanges, stop }; errors go back to the model like a rejected plan.
import { checkFinalChecks, checkStep, cleanPath, inScope, scopeEntryOk } from './contracts.mjs';
import { commandInEnvelope } from './envelope.mjs';

const OPEN = ['pending', 'skipped']; // steps an adjustment may change (one that passed is changed by adding a step after it)
const cmds = (checks) => (checks ?? []).filter((c) => c.type === 'command').map((c) => c.run);
const sig = (c) => (c.type === 'command' ? `command:${c.run}:${c.expect_exit ?? 0}` : c.type);

export function checkAdjust(adj, { job, pipeline, isWalled = () => null, approved = new Set() }) {
  const errors = [], err = (t) => errors.push(t), ops = [], checkChanges = [];
  const card = { paths: new Set(), commands: new Set(), finalChecks: null, why: [] };
  const scope = job.grant?.scope ?? ['.'], stepOf = (id) => job.steps.find((s) => s.id === id);
  const ids = new Set(job.steps.map((s) => s.id));
  let stop = null, count = job.steps.length;
  const needCommand = (run, where) => { const why = commandInEnvelope(run, approved); if (why) { card.commands.add(run); card.why.push(`${where}: ${why}`); } };
  const needFiles = (files, where) => { for (const f of files) if (cleanPath(f) && !inScope(f, scope)) { card.paths.add(f); card.why.push(`${where}: ${f} is outside where the job may work (${scope.join(', ')})`); } };

  const types = adj.actions.map((a) => a.type);
  if ((types.includes('ask_user') || types.includes('give_up')) && types.length > 1) err('ask_user and give_up go alone: they stop the job and ask the user.');
  for (const [i, a] of adj.actions.entries()) {
    const where = `Action ${i + 1} (${a.type})`;
    const s = a.step ? stepOf(a.step) : null;
    if (['retry', 'edit_step', 'skip_step'].includes(a.type) && (a.step || a.type !== 'retry')) { // a retry without a step runs again what failed (the final checks, sign-off)
      if (!a.step) { err(`${where}: say which step.`); continue; }
      if (!s) { err(`${where}: there is no step ${a.step}.`); continue; }
      if (!OPEN.includes(s.state)) { err(`${where}: step ${s.id} is ${s.state}${s.state === 'passed' ? '; to change its work, add a step after it' : ''}.`); continue; }
    }
    switch (a.type) {
      case 'retry':
        ops.push({ type: 'retry', step: s?.id ?? null, guidance: a.guidance ?? '', use_fallback: !!a.use_fallback }); break;
      case 'skip_step':
        if (!a.why) err(`${where}: say why the step isn't needed.`);
        ops.push({ type: 'skip_step', step: s.id, why: a.why ?? '' }); break;
      case 'edit_step': {
        if (a.title == null && a.spec == null && a.files == null && a.checks == null) { err(`${where}: change at least one of title, spec, files or checks.`); break; }
        const draft = { id: s.id, kind: s.kind, title: a.title ?? s.title, spec: a.spec ?? s.spec, files: a.files ?? s.files, depends_on: s.depends_on, review: s.review, checks: a.checks ?? s.checks.filter((c) => c.type !== 'diff_scope') };
        const r = checkStep(draft, { pipeline, local: job.local, isWalled, known: new Set(job.steps.map((x) => x.id).filter((x) => x !== s.id)), where });
        errors.push(...r.errors);
        if (a.files) needFiles(a.files, where);
        if (a.checks) {
          const before = s.checks.filter((c) => c.type !== 'diff_scope'), after = r.step.checks.filter((c) => c.type !== 'diff_scope');
          for (const run of cmds(after)) if (!cmds(before).includes(run)) needCommand(run, where);
          // Adding a check only makes the step stricter; changing or dropping one could make it weaker, so a reviewer confirms it.
          const kept = new Set(after.map(sig)), dropped = before.filter((c) => !kept.has(sig(c)));
          if (dropped.length) checkChanges.push({ step: s.id, title: s.title, spec: draft.spec, before: before.map((c) => (c.type === 'command' ? c.run : c.type)), after: after.map((c) => (c.type === 'command' ? c.run : c.type)) });
        }
        ops.push({ type: 'edit_step', step: s.id, title: r.step.title, spec: r.step.spec, files: r.step.files, checks: r.step.checks });
        break;
      }
      case 'add_step': {
        const n = a.new_step;
        if (!n) { err(`${where}: give the new step in new_step.`); break; }
        if (ids.has(n.id)) { err(`${where}: step id ${n.id} is already used.`); break; }
        if (a.after && !ids.has(a.after)) err(`${where}: there is no step ${a.after} to put it after.`);
        if ((count += 1) > pipeline.budget.steps) err(`${where}: the job would have ${count} steps; the limit is ${pipeline.budget.steps}.`);
        const r = checkStep(n, { pipeline, local: job.local, isWalled, known: new Set(ids), where });
        errors.push(...r.errors);
        needFiles(n.files ?? [], where);
        for (const run of cmds(r.step.checks)) needCommand(run, where);
        ids.add(n.id);
        ops.push({ type: 'add_step', step: r.step, after: a.after ?? null });
        break;
      }
      case 'change_done': {
        if (!a.final_checks) { err(`${where}: give the new final_checks.`); break; }
        if (!a.why) err(`${where}: say why the definition of done should change.`);
        errors.push(...checkFinalChecks(a.final_checks, where));
        card.finalChecks = a.final_checks.filter((c) => c.type === 'command').map((c) => ({ ...c, expect_exit: c.expect_exit ?? 0 }));
        card.why.push(`${where}: change the final checks (the definition of done): ${a.why ?? ''}`);
        break;
      }
      case 'expand_scope': {
        if (!a.paths?.length && !a.commands?.length) { err(`${where}: give paths or commands.`); break; }
        if (!a.why) err(`${where}: say why the job needs more room.`);
        for (const p of a.paths ?? []) { if (!scopeEntryOk(p)) err(`${where}: "${p}" must be a folder ending in "/", a file, or "." (relative, no "..").`); else { const w = isWalled(p.replace(/\/$/, '')); if (w) err(`${where}: ${p} is behind a wall (${w}).`); else card.paths.add(p); } }
        for (const c of a.commands ?? []) { errors.push(...checkFinalChecks([{ type: 'command', run: c }], where)); card.commands.add(c); }
        card.why.push(`${where}: ${a.why ?? ''}`);
        break;
      }
      case 'ask_user': if (!a.question) err(`${where}: give the question.`); stop = { kind: 'ask', text: a.question ?? '' }; break;
      case 'give_up': if (!a.why) err(`${where}: say why.`); stop = { kind: 'give_up', text: a.why ?? '' }; break;
      default: err(`${where}: unknown action.`);
    }
  }
  const touched = ops.filter((o) => o.step && typeof o.step === 'string').map((o) => o.step);
  if (new Set(touched).size !== touched.length) err('Each step may appear in one action only.');
  const needsCard = card.paths.size || card.commands.size || card.finalChecks;
  return { errors, ops, checkChanges, stop, card: needsCard ? { paths: [...card.paths], commands: [...card.commands], finalChecks: card.finalChecks, why: card.why } : null };
}

// One line saying what an adjustment did, for the chat, the chip and the plan's history.
export function describeOps(ops) {
  return ops.map((o) => ({
    retry: o.step ? `retry ${o.step}${o.use_fallback ? ' on its fallback engine' : ''}` : 'run the failed part again',
    skip_step: `skip ${o.step}`,
    edit_step: `change ${o.step}`,
    add_step: `add step ${o.step?.id}${o.after ? ` after ${o.after}` : ''}`,
  })[o.type] ?? o.type).join(', ');
}
