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

export function promptFor(purpose, { job, task, role }) {
  const where = task.root ? `The job's working copy of the repo is ${task.root} on device ${task.device}. Always use full paths inside it.` : '';
  switch (purpose) {
    case 'plan': {
      const kinds = STEP_KINDS.map((k) => `${k}: ${KIND_LABELS[k]}`);
      const system = `${COMMON}\n\nYou are the orchestrator. You write the plan; other models do the steps. You can read (read_file, list_dir, web) but you can't change anything, so every change must be a step in your plan.`;
      const parts = [task.replan
        ? `Step ${task.replan.step.id} of this job kept failing its checks. Re-plan just that step: replace it with 1-5 steps that will pass. Call submit_plan with "replaces": "${task.replan.step.id}" and only the replacement steps (new ids).\n\nThe step:\n${json(task.replan.step)}${defectsText(task.replan.defects)}\n\nThe job's goal: ${task.goal}`
        : `Plan this job.\n\nRequest: ${task.goal}${task.brief ? `\n\nWhat a brainstorm settled:\n${json(task.brief)}` : ''}${task.promotedFrom ? `\n\nThis started as a quick fix and became a job because ${task.promotedFrom.reason}. What the fixer found:\n${json({ scope: task.promotedFrom.scope, defects: task.promotedFrom.defects })}` : ''}${redoText(task)}${task.errors?.length ? `\n\n${list(task.errors)}` : ''}`,
      `How plans work here:
- Give every step a kind. Neon picks who does each kind; don't name a model or role.
  Kinds: ${kinds.join('; ')}.
- Every step lists the files it may change (paths relative to the repo root). A code1 step lists exactly one file; use codeN for several. A step can change only its listed files.
- Every step needs a check that proves it worked: a command Neon runs from the repo root (a test or build), or "nonempty". Code steps need at least one command check. Write the tests as steps too when they don't exist.
- Check commands already run in a shell. To look for text that contains $ (like \${VAR:-default}), use single quotes and grep -F, with no sh -c wrapper: inside double quotes the shell would replace it first.
- Steps run in order; depends_on names earlier steps only.
- final_checks run once every step has passed (for example the full test suite).
- ship names the repo's ship profile (use the repo's directory name if you don't know one). Shipping happens only after the user approves the plan.
- The user sees the whole plan (steps, files, commands, ship) on one card and approves it once. Keep it as small as the request allows.
- repo is the absolute path of the top folder of a git repository (where \`git rev-parse --show-toplevel\` points). Neon makes the job's working copy from its last commit, and checks this before the user sees the plan.
Read the code you need first. Then call submit_plan. If it is rejected, fix the listed errors and call it again.`];
      return { system, prompt: parts.join('\n\n') };
    }
    case 'work': {
      const s = task.step, cmds = s.checks.filter((c) => c.type === 'command').map((c) => c.run);
      const system = `${COMMON}\n\nYou are the ${role.name}. You do one step of a plan.`;
      return { system, prompt: `Step ${s.id}: ${s.title}\n\n${s.spec}\n\n${where}
Files you may change (write the FULL new contents with write_file, device ${task.device}):
${list(s.files.map((f) => `${task.root}/${f}`))}
Commands you may run with run_command (device ${task.device}; they run from the repo root): ${cmds.length ? cmds.join(' | ') : 'none'}
Read anything you need with read_file and list_dir. Neon runs the step's checks itself after you hand in: ${s.checks.map((c) => (c.type === 'command' ? c.run : c.type)).join(', ')}.
The job's goal: ${task.goal}${task.done?.length ? `\nSteps already done:\n${list(task.done.map((d) => `${d.id} ${d.title}: ${d.summary ?? ''}`))}` : ''}${defectsText(task.defects)}

When the change is written, call submit_result with a short summary, then end your turn.` };
    }
    case 'fix': {
      const system = `${COMMON}\n\nYou are the fixer. You make one small change, limited to the files you declared.`;
      return { system, prompt: `Make this quick fix: ${task.request.text}\n\nYou declared: ${task.scope.change}\n${where}
Files you may change (write the FULL new contents with write_file, device ${task.device}):
${list(task.scope.files.map((f) => `${task.root}/${f}`))}
Commands you may run: ${task.commands.length ? task.commands.join(' | ') : 'none'} (Neon runs them itself afterwards too).
Keep it small: going past the declared files or about ${task.scope.est_lines} lines turns the fix into a job.${defectsText(task.defects)}

Then call submit_result with a short summary and end your turn.` };
    }
    case 'scope': {
      const system = `${COMMON}\n\nYou are the fixer. Before anything is edited, you size the change.`;
      return { system, prompt: `A quick fix was asked for: ${task.request.text}${task.request.brief ? `\n\nWhat a brainstorm settled:\n${json(task.request.brief)}` : ''}

Find where the change belongs (read_file, list_dir). Don't change anything: you can't yet. Then call submit_scope with the repo's absolute path, every file the fix will change (relative to the repo root), about how many lines will change, whether it needs a new package or a database migration, and one sentence saying what changes.
A quick fix is at most ${job.fixLimits.files} files and ${job.fixLimits.lines} lines, with no new packages and no migrations. If it's bigger, say so honestly: Neon turns it into a planned job, which is the right outcome for a big change.${defectsText(task.defects)}` };
    }
    case 'review': {
      const system = `${COMMON}\n\nYou are the reviewer. You check someone else's change against its spec. You can read but not change anything.`;
      const what = task.step ? `Step ${task.step.id}: ${task.step.title}\nSpec:\n${task.step.spec}\nFiles: ${task.step.files.join(', ')}` : `Quick fix: ${task.request?.text}\nDeclared: ${task.scope?.change}`;
      return { system, prompt: `${what}\n\nThe author says: ${task.summary ?? ''}\n\nThe change (git diff):\n${task.patch || json(task.diff)}\n\n${task.root ? `The working copy is ${task.root} on device ${task.device} (read_file, list_dir) if you need more context.\n` : ''}Neon's own checks (tests, scope) already passed. Look for what they would miss: wrong behaviour against the spec, bugs, security problems, broken edge cases.
Call submit_review: "pass", or "fail" with defects (severity blocker | major | minor, what is wrong, and file and line when you can). Fail only for blocker or major defects; minor ones alone are a pass (list them anyway).` };
    }
    case 'accept': {
      const system = `${COMMON}\n\nYou are the orchestrator, signing off a finished job.`;
      const where = task.root ? `\n\nWhere the work is: the job's own working copy, ${task.root} on device ${task.device} (git branch ${task.branch}). The repo's usual checkout (${task.repo}) is deliberately left untouched: the work only lands there when the job ships, after you sign off. So read the files in ${task.root}, not in ${task.repo}.` : '';
      return { system, prompt: `The job: ${task.goal}\n\nEvery step passed its checks and review:\n${list(task.steps.map((s) => `${s.id} ${s.title}${s.files?.length ? ` (${s.files.join(', ')})` : ''}: ${s.summary ?? ''}`))}\nFinal checks passed: ${task.final_checks.join(' | ') || 'none'}.${where}\n\nRead the result if you need to. Does the job do what it was for? Call submit_acceptance with accept true or false and your reasons. A false sends it to the user, not back to work.` };
    }
    default: throw new Error(`no prompt for a ${purpose} run`);
  }
}
