// What each model run in the pipeline is told. The rules that matter are enforced in code (the key's tool list, the fence,
// the contracts, Neon's own checks); these texts tell the model what those rules are, so it doesn't waste its run on
// something that will be refused. Text workers (a local model with no tools) get their own format in workers.mjs.
import { KIND_LABELS, STEP_KINDS } from './config.mjs';

const list = (xs) => xs.map((x) => `- ${x}`).join('\n');
const defectsText = (d) => (d?.length ? `\n\nYour previous attempt failed. Fix exactly these:\n${list(d.map((x) => `${x.severity ? `[${x.severity}] ` : ''}${x.file ? `${x.file}${x.line ? `:${x.line}` : ''}: ` : ''}${x.what}`))}` : '');
const json = (v) => JSON.stringify(v, null, 1);
// Why this plan is being written again: the user sent it back with a note, or it couldn't go on (blocked, its working copy
// couldn't be made, or an earlier job ended unfinished), with what had already passed.
const redoText = (task) => {
  if (task.problem) return `\n\n${task.from ? `This picks up job ${task.from}, which ended unfinished` : 'An earlier plan for this job couldn\'t go on'}. What stopped it:\n${task.problem}\nWrite a new plan that gets around that; don't plan the same thing again.${task.note ? `\n\nThe user's note: "${task.note}"` : ''}${task.done?.length ? `\n\nThese steps already passed. Their work is committed in the job's working copy and is kept if repo stays ${task.previous?.repo}, so plan only what's left:\n${list(task.done.map((d) => `${d.id} ${d.title} (${(d.files ?? []).join(', ')}): ${d.summary}`))}` : ''}${task.previous ? `\n\nThe earlier plan:\n${json(task.previous)}` : ''}`;
  if (task.previous) return `\n\nThe user sent your previous plan back with this note: "${task.note}"\nPrevious plan:\n${json(task.previous)}`;
  return '';
};

const COMMON = 'You are one part of Neon\'s build pipeline. Neon\'s code runs the flow: it hands you one bounded task, checks what you hand back, and decides what happens next. You have only the tools listed for this run; anything else is refused. Nobody is watching this run live and nobody will answer questions: do the task, hand in the result with your submit tool, then end your turn.';

// The question for a reviewer when the orchestrator changed a step's checks (also used by the local text worker).
export function checkChangeText(task) {
  return `The orchestrator changed how ${task.checkChange.length === 1 ? 'a step is' : 'some steps are'} checked, while adjusting the plan of this job: ${task.goal}
Its reason: ${task.reason}

${task.checkChange.map((c) => `Step ${c.step}: ${c.title}\nSpec:\n${c.spec}\nChecks before:\n${list(c.before)}\nChecks now:\n${list(c.after)}`).join('\n\n')}
${task.root ? `\nThe job's working copy is ${task.root} on device ${task.device} (read_file, list_dir, find_files, search_files, git_info) if you need it.` : ''}
Do the new checks still prove that the step does what its spec says? A broken check (one that could never pass, or tests the wrong thing) may be replaced. A check made weaker so that wrong work would pass may not.
Call submit_review: "pass" if the new checks are sound, or "fail" with defects saying what they would let through.`;
}

export function promptFor(purpose, { job, task, role }) {
  const where = task.root ? `The job's working copy of the repo is ${task.root} on device ${task.device}. Always use full paths inside it.` : '';
  switch (purpose) {
    case 'plan': {
      const kinds = STEP_KINDS.map((k) => `${k}: ${KIND_LABELS[k]}`);
      const system = `${COMMON}\n\nYou are the orchestrator. You write the plan; other models do the steps. You can read (read_file with optional start_line/end_line, list_dir, find_files, search_files, git_info, lab_map, web) but you can't change anything, so every change must be a step in your plan.`;
      const parts = [task.replan
        ? `Step ${task.replan.step.id} of this job kept failing its checks. Re-plan just that step: replace it with 1-5 steps that will pass. Call submit_plan with "replaces": "${task.replan.step.id}" and only the replacement steps (new ids).\n\nThe step:\n${json(task.replan.step)}${defectsText(task.replan.defects)}\n\nThe job's goal: ${task.goal}`
        : `Plan this job.\n\nRequest: ${task.goal}${task.brief ? `\n\nWhat a brainstorm settled:\n${json(task.brief)}` : ''}${task.promotedFrom ? `\n\nThis started as a quick fix and became a job because ${task.promotedFrom.reason}. What the fixer found:\n${json({ scope: task.promotedFrom.scope, defects: task.promotedFrom.defects })}` : ''}${redoText(task)}${task.errors?.length ? `\n\n${list(task.errors)}` : ''}`,
      `How plans work here:
- Give every step a kind. Neon picks who does each kind; don't name a model or role.
  Kinds: ${kinds.join('; ')}.
- Every step lists the files it may change (paths relative to the repo root). A code1 step lists exactly one file; use codeN for several. A step can change only its listed files.
- Every step needs a check that proves it worked: a command Neon runs from the repo root (a test or build), or "nonempty". Code steps need at least one command check. Write the tests as steps too when they don't exist.
- Check commands already run in a shell. To look for text that contains $ (like \${VAR:-default}), use single quotes and grep -F, with no sh -c wrapper: inside double quotes the shell would replace it first.
- For \`node --test\`, pass test file paths or a quoted glob (for example \`node --test 'dir/*.test.mjs'\`), never a folder path: Node 22 fails with MODULE_NOT_FOUND on a folder.
- Steps run in order; depends_on names earlier steps only.
- final_checks run once every step has passed (for example the full test suite). They are the definition of done: once the user approves the plan, only they can change them.
- scope (optional) says where the job may work: folders ending in "/" and single files. Inside it the plan can be adjusted as the job goes without asking the user again (a step added or split, a file added), so give it the room the job will need, and no more. Without it, the scope is the folders of the files your steps change.
- ship names the repo's ship profile (use the repo's directory name if you don't know one). Shipping happens only after the user approves the plan.
- The user sees the whole plan (steps, files, commands, ship) on one card and approves it once. Keep it as small as the request allows.
- repo is the absolute path of the top folder of a git repository (where \`git rev-parse --show-toplevel\` points). Neon makes the job's working copy from its last commit, and checks this before the user sees the plan.
- After the plan card the user approves the job's permissions on a second card, before any step runs. Neon works them out from your plan:
  - Files whose names contain token, secret, credential or password (ChangePasswordForm.js, token-store.mjs) are protected by the device; the card asks the user to allow exactly those. Commands are checked the same way, after their last "/": a word like that outside a file path (a test name, a grep pattern) is refused whatever is approved, so write it another way.
  - Keys and certificates (.pem, .key), .env files, .ssh, ~/.config secrets and credential stores are never reachable. Don't plan to read or change them, or to check them in a command; Neon rejects such a plan.
  - If a step's worker must use a service credential (deploy, a database, an API), name it in needs.credentials with the exact commands it will run. Only those run, without a card, once the user approves them; the card also tells the user if the credential's token isn't saved yet. A worker can't use any other credential.${task.credentials?.length ? `\n  Credentials you can name:\n${task.credentials.map((c) => `  - ${c.name}${c.device ? ` (on ${c.device})` : ''}: ${c.description}. Commands: ${c.commands.join('; ')}`).join('\n')}` : '\n  No service credentials are set up for this job, so leave needs out.'}
Read the code you need first. Then call submit_plan. If it is rejected, fix the listed errors and call it again.`];
      return { system, prompt: parts.join('\n\n') };
    }
    case 'work': {
      const s = task.step, cmds = s.checks.filter((c) => c.type === 'command').map((c) => c.run);
      const system = `${COMMON}\n\nYou are the ${role.name}. You do one step of a plan.`;
      return { system, prompt: `Step ${s.id}: ${s.title}\n\n${s.spec}\n\n${where}
Files you may change (prefer edit_file for surgical edits to existing files; use write_file for new files or full rewrites; delete_file to remove a listed file, device ${task.device}):
${list(s.files.map((f) => `${task.root}/${f}`))}
Commands you may run with run_command (device ${task.device}; they run from the repo root): ${cmds.length ? cmds.join(' | ') : 'none'}${task.credentials?.length ? `\nService credentials the user approved for this job (run_command with \`credential\`, the exact command, ${'device'} as shown; nothing else runs with them):\n${list(task.credentials.map((c) => `${c.name}${c.device ? ` on ${c.device}` : ''}: ${c.commands.join(' | ')}`))}` : ''}
Read anything you need with read_file (supports start_line/end_line/line_numbers), list_dir, find_files, search_files, and git_info. Neon runs the step's checks itself after you hand in: ${s.checks.map((c) => (c.type === 'command' ? c.run : c.type)).join(', ')}.
The job's goal: ${task.goal}${task.done?.length ? `\nSteps already done:\n${list(task.done.map((d) => `${d.id} ${d.title}: ${d.summary ?? ''}`))}` : ''}${defectsText(task.defects)}${task.guidance ? `\n\nGuidance from the orchestrator for this attempt:\n${task.guidance}` : ''}

When the change is written, call submit_result with a short summary, then end your turn.` };
    }
    case 'fix': {
      const system = `${COMMON}\n\nYou are the fixer. You make one small change, limited to the files you declared.`;
      return { system, prompt: `Make this quick fix: ${task.request.text}\n\nYou declared: ${task.scope.change}\n${where}
Files you may change (prefer edit_file for surgical edits to existing files; use write_file for new files or full rewrites; delete_file to remove a listed file, device ${task.device}):
${list(task.scope.files.map((f) => `${task.root}/${f}`))}
Commands you may run: ${task.commands.length ? task.commands.join(' | ') : 'none'} (Neon runs them itself afterwards too).
Keep it small: going past the declared files or about ${task.scope.est_lines} lines turns the fix into a job.${defectsText(task.defects)}

Then call submit_result with a short summary and end your turn.` };
    }
    case 'scope': {
      const system = `${COMMON}\n\nYou are the fixer. Before anything is edited, you size the change.`;
      return { system, prompt: `A quick fix was asked for: ${task.request.text}${task.request.brief ? `\n\nWhat a brainstorm settled:\n${json(task.request.brief)}` : ''}

Find where the change belongs (read_file, list_dir, find_files, search_files, git_info, lab_map). Don't change anything: you can't yet. Then call submit_scope with the repo's absolute path, every file the fix will change (relative to the repo root), about how many lines will change, whether it needs a new package or a database migration, and one sentence saying what changes.
A quick fix is at most ${job.fixLimits.files} files and ${job.fixLimits.lines} lines, with no new packages and no migrations. If it's bigger, say so honestly: Neon turns it into a planned job, which is the right outcome for a big change.${defectsText(task.defects)}` };
    }
    case 'review': {
      if (task.checkChange) return { system: `${COMMON}\n\nYou are the reviewer. The orchestrator changed how a step is checked; you decide whether the new check still proves the work. You can read but not change anything.`, prompt: checkChangeText(task) };
      const system = `${COMMON}\n\nYou are the reviewer. You check someone else's change against its spec. You can read but not change anything.`;
      const what = task.step ? `Step ${task.step.id}: ${task.step.title}\nSpec:\n${task.step.spec}\nFiles: ${task.step.files.join(', ')}` : `Quick fix: ${task.request?.text}\nDeclared: ${task.scope?.change}`;
      return { system, prompt: `${what}\n\nThe author says: ${task.summary ?? ''}\n\nThe change (git diff):\n${task.patch || json(task.diff)}\n\n${task.root ? `The working copy is ${task.root} on device ${task.device} (read_file, list_dir, find_files, search_files, git_info) if you need more context.\n` : ''}Neon's own checks (tests, scope) already passed. Look for what they would miss: wrong behaviour against the spec, bugs, security problems, broken edge cases.
Call submit_review: "pass", or "fail" with defects (severity blocker | major | minor, what is wrong, and file and line when you can). Fail only for blocker or major defects; minor ones alone are a pass (list them anyway).` };
    }
    case 'accept': {
      const system = `${COMMON}\n\nYou are the orchestrator, signing off a finished job.`;
      const where = task.root ? `\n\nWhere the work is: the job's own working copy, ${task.root} on device ${task.device} (git branch ${task.branch}). The repo's usual checkout (${task.repo}) is deliberately left untouched: the work only lands there when the job ships, after you sign off. So read the files in ${task.root}, not in ${task.repo}.` : '';
      return { system, prompt: `The job: ${task.goal}\n\nEvery step passed its checks and review:\n${list(task.steps.map((s) => `${s.id} ${s.title}${s.files?.length ? ` (${s.files.join(', ')})` : ''}: ${s.summary ?? ''}`))}\nFinal checks passed: ${task.final_checks.join(' | ') || 'none'}.${where}\n\nRead the result if you need to. Does the job do what it was for? Call submit_acceptance with accept true or false and your reasons. A false sends it to the user, not back to work.` };
    }
    case 'adapt': {
      const system = `${COMMON}\n\nYou are the orchestrator, keeping one plan on track while the job runs. You can read (read_file, list_dir, find_files, search_files, git_info, lab_map, web) but not change anything: you adjust the plan, and other models do the work.`;
      const t = task.trigger ?? {}, b = task.budget ?? {};
      const steps = list(task.steps.map((s) => `${s.id} [${s.state}] ${s.title} (${s.kind}; files: ${s.files.join(', ') || 'none'}; checks: ${s.checks.join(' | ')})${s.summary ? `\n  done: ${s.summary}` : ''}${s.lastProblem ? `\n  last problem: ${s.lastProblem}` : ''}${s.skipped ? `\n  skipped: ${s.skipped}` : ''}\n  spec: ${s.spec}`));
      return { system, prompt: `The job: ${task.goal}

What just happened: ${t.text ?? t.kind}${t.defects?.length ? `\nThe evidence:\n${list(t.defects.map((d) => d.what))}` : ''}${t.note ? `\nThe user's note: "${t.note}"` : ''}

The plan, version ${task.version}:
${steps}

The definition of done (final checks; only the user can change them): ${task.finalChecks.join(' | ') || 'none'}
Where the job may work without asking (scope): ${task.scope.join(', ')}
Programs its checks may run without asking: ${task.programs.join(', ') || 'none'} (plus anything Neon always allows, like npm test or node --test)
${task.root ? `The job's working copy: ${task.root} on device ${task.device} (branch ${task.branch}); steps that passed are committed there. Read it to see what is really there.` : ''}
${task.history?.length ? `Earlier adjustments:\n${list(task.history.map((h) => `v${h.version}: ${h.ops} (because ${h.reason})`))}` : 'No earlier adjustments.'}
Budget left: ${b.adjustmentsLeft} adjustments, room for ${b.stepsLeft} more steps.${task.errors?.length ? `\n\n${list(task.errors)}` : ''}

Find out why it failed (read the files, the check output). A check can be wrong too: a check that could never pass is fixed with edit_step, and Neon has a reviewer on another engine confirm a changed check before it counts. Then call submit_adjust with the smallest set of actions that gets the job through:
- retry (step, guidance; use_fallback for another engine): the step is right but the attempt was wrong. Without a step: run the failed part again.
- edit_step (step; title, spec, files, checks): the step itself was wrong.
- add_step (new_step, after): work the plan missed, for example files the final checks still flag. Same rules as a plan step.
- skip_step (step, why): the step isn't needed after all.
- expand_scope (paths or commands, why) or change_done (final_checks, why): only when the job can't be done otherwise; the user decides.
- ask_user (question) or give_up (why): only when you can't go on.
Don't repeat an adjustment that already failed. If it is rejected you get the errors and can call submit_adjust again.` };
    }
    default: throw new Error(`no prompt for a ${purpose} run`);
  }
}
