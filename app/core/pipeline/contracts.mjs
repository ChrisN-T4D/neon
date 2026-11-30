// What a model hands back to the pipeline. Every hand-off is a submit_* tool call checked against a schema here, then
// against the pipeline's rules (checkPlan, checkScope, checkDiff). Code acts only on a valid submission; anything else
// goes back to the model as a list of errors. Plan: docs/NEON-PIPELINE-PLAN.md ("Contracts", "Lanes").
import Ajv2020 from 'ajv/dist/2020.js';
import { CODE_KINDS, STEP_KINDS, isLocalRole } from './config.mjs';

const ID = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,31}$', description: 'Short id: lowercase letters, digits, - and _' };
const TEXT = (max, description) => ({ type: 'string', minLength: 1, maxLength: max, ...(description ? { description } : {}) });
const PATH = { type: 'string', minLength: 1, maxLength: 300, description: 'Path relative to the repo root, for example app/core/x.mjs' };
const CHECK = {
  type: 'object', additionalProperties: false, required: ['type'],
  properties: {
    type: { enum: ['command', 'diff_scope', 'nonempty'], description: 'command: Neon runs it in the worktree; diff_scope: nothing outside the step\'s files changed; nonempty: the step produced something' },
    run: TEXT(500, 'For type command: the exact command, run from the repo root'),
    expect_exit: { type: 'integer', minimum: 0, maximum: 255 },
    timeout_s: { type: 'integer', minimum: 1, maximum: 1800 },
  },
};

export const SCHEMAS = {
  submit_plan: {
    type: 'object', additionalProperties: false, required: ['goal', 'repo', 'steps', 'ship'],
    properties: {
      goal: TEXT(2000, 'What the job is for, in a sentence or two'),
      repo: TEXT(500, 'Absolute path of the repo the job works in'),
      replaces: { ...ID, description: 'Only when re-planning one failing step: the id of the step these steps replace' },
      steps: { type: 'array', minItems: 1, maxItems: 40, items: {
        type: 'object', additionalProperties: false, required: ['id', 'kind', 'title', 'spec', 'checks'],
        properties: {
          id: ID, kind: { enum: [...STEP_KINDS] }, title: TEXT(200), spec: TEXT(20000, 'Exact behaviour: names, signatures, inputs and outputs'),
          files: { type: 'array', maxItems: 50, items: PATH, description: 'Every file the step may change. Code steps must list them; one-file code lists exactly one.' },
          depends_on: { type: 'array', maxItems: 40, items: ID, description: 'Steps that must pass first; they must come earlier in the list' },
          review: { type: 'boolean', description: 'Ask for review even when the step kind is not reviewed by default' },
          checks: { type: 'array', minItems: 1, maxItems: 10, items: CHECK },
        } } },
      final_checks: { type: 'array', maxItems: 10, items: CHECK, description: 'Checks for the whole job once every step passes, for example the full test suite' },
      ship: { type: 'object', additionalProperties: false, required: ['profile'], properties: { profile: TEXT(100, 'The repo\'s ship profile'), push: { type: 'boolean' }, deploy: { type: 'boolean' } } },
    },
  },
  submit_result: {
    type: 'object', additionalProperties: false, required: ['summary'],
    properties: {
      step: { ...ID, description: 'The step id (optional: your key already says which step)' }, summary: TEXT(4000, 'What you changed and why, briefly'),
      patch: { type: 'string', maxLength: 400000, description: 'A unified diff, for a worker that cannot write files itself' },
      files: { type: 'array', maxItems: 50, items: { type: 'object', additionalProperties: false, required: ['path', 'content'], properties: { path: PATH, content: { type: 'string', maxLength: 400000 } } } },
    },
  },
  submit_review: {
    type: 'object', additionalProperties: false, required: ['verdict', 'defects'],
    properties: {
      step: { ...ID, description: 'The step id (optional: your key already says which step)' }, verdict: { enum: ['pass', 'fail'] },
      defects: { type: 'array', maxItems: 50, items: { type: 'object', additionalProperties: false, required: ['severity', 'what'], properties: {
        file: PATH, line: { type: 'integer', minimum: 1 }, severity: { enum: ['blocker', 'major', 'minor'] }, what: TEXT(1000) } } },
    },
  },
  submit_acceptance: { type: 'object', additionalProperties: false, required: ['accept', 'reasons'], properties: { accept: { type: 'boolean' }, reasons: TEXT(4000) } },
  submit_scope: {
    type: 'object', additionalProperties: false, required: ['repo', 'files', 'est_lines', 'new_deps', 'migration', 'change'],
    properties: {
      repo: TEXT(500, 'Absolute path of the repo'), files: { type: 'array', minItems: 1, maxItems: 50, items: PATH, description: 'Every file the fix will change' },
      est_lines: { type: 'integer', minimum: 0, maximum: 100000, description: 'About how many lines will change (added plus removed)' },
      new_deps: { type: 'boolean', description: 'Does it need a new package or dependency?' }, migration: { type: 'boolean', description: 'Does it change a database schema?' },
      change: TEXT(500, 'One sentence: what the fix changes'),
    },
  },
  submit_brief: {
    type: 'object', additionalProperties: false, required: ['goal', 'decided', 'open', 'suggest'],
    properties: { goal: TEXT(2000), decided: { type: 'array', maxItems: 30, items: TEXT(1000) }, open: { type: 'array', maxItems: 30, items: TEXT(1000) }, suggest: { enum: ['fix', 'job'] } },
  },
  // The decision model's answer at intake (not a tool: one forced-choice JSON reply).
  decider: {
    type: 'object', additionalProperties: false, required: ['lane', 'consult', 'build', 'confidence', 'why'],
    properties: {
      lane: { enum: ['chat', 'brainstorm', 'fix', 'job', 'ask'] }, consult: { enum: [null, 'claude', 'codex', 'gemini', 'strata'] },
      build: { type: 'boolean' }, confidence: { type: 'number', minimum: 0, maximum: 1 }, why: { type: 'string', maxLength: 500 },
    },
  },
};

const DESCRIPTIONS = {
  submit_plan: 'Hand your plan for this job to Neon. Give each step a kind; Neon picks the role for each kind, so don\'t name one. Neon checks the plan: if it is rejected you get the errors and can call this again. When it is accepted, end your turn.',
  submit_result: 'Hand your finished step to Neon. Neon runs the step\'s checks itself; you can\'t mark your own work as passed. When it is accepted, end your turn.',
  submit_review: 'Hand your review verdict to Neon: pass, or fail with a list of defects (each with a severity and what is wrong). A fail needs at least one defect.',
  submit_acceptance: 'Tell Neon whether the finished job does what it was for, after reading the result and the check output. Sign-off can\'t overrule a failed check.',
  submit_scope: 'Before editing anything, declare the quick fix\'s scope: the files you will change, about how many lines, and whether it needs a new package or a migration. Neon checks it against the quick-fix limits; if it is too big, the fix becomes a job and you stop.',
  submit_brief: 'Write down what the brainstorm settled: the goal, the decisions, the open questions, and whether it looks like a quick fix or a job. Neon shows it to the user before anything is built.',
};
export const SUBMIT_TOOLS = Object.freeze(Object.keys(DESCRIPTIONS));
export const toolDefs = (names) => names.filter((n) => DESCRIPTIONS[n]).map((name) => ({ name, description: DESCRIPTIONS[name], inputSchema: SCHEMAS[name] }));

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validators = Object.fromEntries(Object.entries(SCHEMAS).map(([k, s]) => [k, ajv.compile(s)]));
const say = (e) => `${e.instancePath || '(top)'} ${e.message}${e.params?.allowedValues ? `: ${e.params.allowedValues.join(', ')}` : ''}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`;
// { ok, value, errors: [string] } for one submission.
export function parse(name, value) {
  const v = validators[name]; if (!v) return { ok: false, errors: [`unknown contract ${name}`] };
  return v(value) ? { ok: true, value, errors: [] } : { ok: false, errors: [...new Set(v.errors.map(say))].slice(0, 20) };
}

// A repo-relative path that stays inside the repo: no absolute paths, no "..", no backslashes, no empty segments.
export const cleanPath = (p) => typeof p === 'string' && p.length > 0 && !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '..' || s === '' || s === '.');

// A check command runs in a shell (and a script given to `sh -c '…'` runs in another one), so "$NAME" or "${NAME:-x}" inside
// double quotes is replaced before the program sees it. In a check that is almost always a mistake: grep "KEY: ${KEY:-flash}"
// looks for "KEY: flash", never the literal text, so the step fails however right the work is (job 5e88d8ad00, 2026-11-30).
// Returns the expansions found. $(…) is left alone: running a command for its output is usually meant.
const NESTED_SHELL = /\b(?:sh|bash|dash|zsh)(?:\s+-[a-zA-Z]+)*\s+-[a-zA-Z]*c[a-zA-Z]*\s*$/;
export function shellExpansions(cmd, depth = 0) {
  const s = String(cmd ?? ''), found = [];
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === "'") {
      const j = s.indexOf("'", i + 1); if (j < 0) break;
      if (depth < 2 && NESTED_SHELL.test(s.slice(0, i))) found.push(...shellExpansions(s.slice(i + 1, j), depth + 1)); // parsed again by that shell
      i = j; continue;
    }
    if (ch === '"') {
      let j = i + 1, seg = '';
      while (j < s.length && s[j] !== '"') { if (s[j] === '\\') { j += 2; continue; } seg += s[j]; j += 1; }
      for (const m of seg.matchAll(/\$(\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*)/g)) found.push(m[0]);
      i = j;
    }
  }
  return found;
}
const expansionError = (where, run, ex) => `${where}: in \`${run}\` the shell replaces ${[...new Set(ex)].join(', ')} inside double quotes before the command runs, so the check looks for something else and can never pass. To match text literally, put it in single quotes (and use grep -F), without an sh -c wrapper: the check already runs in a shell. For example: grep -nF 'KEY: \${KEY:-default}' file`;

// The pipeline's rules for a plan, beyond its schema. `isWalled(path)` returns a reason when a file is behind a wall
// (secrets; student data unless the job is local-only). `replan` is { stepId, existingIds } when re-planning one step.
// Returns { errors, steps } where each step has the role Neon assigned and the checks Neon adds.
export function checkPlan(plan, { pipeline, local = false, isWalled = () => null, replan = null }) {
  const errors = [], err = (t) => errors.push(t), seen = new Set(), ids = new Set(replan ? replan.existingIds : []);
  if (replan) {
    if (plan.replaces !== replan.stepId) err(`A re-plan must say which step it replaces: "replaces": "${replan.stepId}".`);
    if (plan.steps.length > 5) err('A re-plan replaces one step with at most 5 steps.');
    ids.delete(replan.stepId);
  } else if (plan.replaces) err('"replaces" is only for re-planning one failing step.');
  if (!replan && plan.steps.length > pipeline.budget.steps) err(`The plan has ${plan.steps.length} steps; the limit for one job is ${pipeline.budget.steps}.`);
  const steps = [];
  for (const s of plan.steps) {
    const where = `Step ${s.id}`;
    if (seen.has(s.id) || ids.has(s.id)) err(`${where}: the id is used twice.`);
    for (const d of s.depends_on ?? []) if (!seen.has(d) && !ids.has(d)) err(`${where} depends on ${d}, which isn't an earlier step. List steps in the order they run.`);
    seen.add(s.id);
    const role = pipeline.routes[s.kind];
    if (!role || !pipeline.roles[role]) err(`${where}: no role does ${s.kind} steps.`);
    else if (local && !isLocalRole(pipeline, role)) err(`${where}: this job touches student data, so it must stay local, but ${s.kind} steps go to ${pipeline.roles[role].name}, a cloud role.`);
    const files = s.files ?? [];
    for (const f of files) {
      if (!cleanPath(f)) err(`${where}: "${f}" must be a path inside the repo (relative, no "..").`);
      else { const w = isWalled(f); if (w) err(`${where}: ${f} is behind a wall (${w}).`); }
    }
    if (new Set(files).size !== files.length) err(`${where}: a file is listed twice.`);
    if (CODE_KINDS.includes(s.kind) && !files.length) err(`${where}: a ${s.kind} step must list the files it changes.`);
    if (s.kind === 'code1' && files.length > 1) err(`${where}: a one-file code step lists exactly one file (use codeN for several).`);
    for (const c of s.checks) if (c.type === 'command' && !c.run) err(`${where}: a command check needs "run".`);
    for (const c of s.checks) if (c.type === 'command' && c.run) { const ex = shellExpansions(c.run); if (ex.length) err(expansionError(where, c.run, ex)); }
    if (!s.checks.some((c) => c.type !== 'diff_scope')) err(`${where}: add a check that proves the step worked (a command, or nonempty).`);
    if (CODE_KINDS.includes(s.kind) && !s.checks.some((c) => c.type === 'command')) err(`${where}: a code step needs at least one command check (a test or build).`);
    const checks = s.checks.filter((c) => c.type !== 'diff_scope').map((c) => ({ ...c, ...(c.type === 'command' ? { expect_exit: c.expect_exit ?? 0 } : {}) }));
    if (files.length) checks.push({ type: 'diff_scope' }); // Neon adds it: a step that lists files may change only those
    steps.push({ id: s.id, kind: s.kind, role, title: s.title, spec: s.spec, files, depends_on: s.depends_on ?? [], review: pipeline.review.includes(s.kind) || s.review === true, checks });
  }
  for (const c of plan.final_checks ?? []) if (c.type === 'command' && !c.run) err('A final command check needs "run".');
  for (const c of plan.final_checks ?? []) if (c.type === 'command' && c.run) { const ex = shellExpansions(c.run); if (ex.length) err(expansionError('A final check', c.run, ex)); }
  return { errors, steps };
}

// A quick fix's declared scope against the limits: { fits, reasons }.
export function checkScope(scope, limits, { isWalled = () => null } = {}) {
  const reasons = [];
  if (scope.files.length > limits.files) reasons.push(`it changes ${scope.files.length} files (a quick fix changes at most ${limits.files})`);
  if (scope.est_lines > limits.lines) reasons.push(`about ${scope.est_lines} lines change (a quick fix changes at most ${limits.lines})`);
  if (scope.new_deps) reasons.push('it needs a new package');
  if (scope.migration) reasons.push('it changes a database schema');
  for (const f of scope.files) {
    if (!cleanPath(f)) reasons.push(`"${f}" isn't a path inside the repo`);
    else { const w = isWalled(f); if (w) reasons.push(`${f} is behind a wall (${w})`); }
  }
  return { fits: reasons.length === 0, reasons };
}

// The real diff against what was declared (a quick fix) or listed (a job step). diff: [{ path, added, removed }].
export function checkDiff(diff, { files, maxLines = Infinity, maxFiles = Infinity }) {
  const reasons = [], allowed = new Set(files);
  const outside = diff.map((d) => d.path).filter((p) => !allowed.has(p));
  if (outside.length) reasons.push(`it changed files outside its scope: ${outside.join(', ')}`);
  const lines = diff.reduce((n, d) => n + (d.added ?? 0) + (d.removed ?? 0), 0);
  if (lines > maxLines) reasons.push(`${lines} lines changed (the limit is ${maxLines})`);
  if (diff.length > maxFiles) reasons.push(`${diff.length} files changed (the limit is ${maxFiles})`);
  return { ok: reasons.length === 0, reasons, lines };
}
