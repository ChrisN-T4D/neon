// The pipeline's settings: which engine and model fills each role, which role does each kind of step, and the limits.
// Settings > Pipeline edits them (phase 3c); the job runner reads them. validatePipeline() is the one validator both use,
// so the page can't save anything the runner would refuse. Plan: docs/NEON-PIPELINE-PLAN.md.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

// Engines Neon can run. "local" ones run on this machine and may see student data; a "text" engine returns text (Neon
// applies its patch), an "agent" engine works with fenced tools.
export const ENGINES = Object.freeze({
  local: { label: 'Local model (direct)', cls: 'local', kind: 'text' },
  opencode: { label: 'OpenCode', cls: 'local', kind: 'agent' },
  claude: { label: 'Claude Code', cls: 'cloud', kind: 'agent' },
  codex: { label: 'Codex', cls: 'cloud', kind: 'agent' },
  qwen: { label: 'Qwen Code', cls: 'cloud', kind: 'agent' },
  agy: { label: 'Antigravity (Gemini)', cls: 'cloud', kind: 'agent' },
});

// The kinds of step a plan can contain. The orchestrator gives each step a kind; Neon, not the orchestrator, picks the role.
// The models offered for each engine in Settings > Pipeline (a role's model must be one of these; 'default' = the engine's own default).
export const ENGINE_MODELS = Object.freeze({
  local: ['strata', 'strata:low', 'strata:medium', 'strata:high'], opencode: ['local/strata'], claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'],
  codex: ['gpt-6-sol'], qwen: ['default'], agy: ['default'],
});
export const STEP_KINDS = Object.freeze(['code1', 'codeN', 'boiler', 'tests', 'tables', 'docs', 'ui', 'writing', 'research']);
export const KIND_LABELS = Object.freeze({ code1: 'Code, one file', codeN: 'Code, several files', boiler: 'Boilerplate and renames', tests: 'Test scaffolding', tables: 'Tables and data', docs: 'Docs and summaries', ui: 'UI, layout and CSS', writing: 'Creative writing', research: 'Research and long reading' });
// Kinds that change code: they must list their files and run at least one command check.
export const CODE_KINDS = Object.freeze(['code1', 'codeN', 'boiler', 'tests', 'ui']);
// Roles the pipeline itself needs. Worker roles (worker: true) can be added and removed in the editor.
export const CORE_ROLES = Object.freeze(['decider', 'front', 'orchestrator', 'reviewer', 'thinker', 'fixer']);

export const DEFAULT_PIPELINE = Object.freeze({
  roles: {
    decider: { name: 'Decider', engine: 'local', model: 'strata' },
    front: { name: 'Front', engine: 'local', model: 'strata' },
    orchestrator: { name: 'Orchestrator', engine: 'claude', model: 'claude-sonnet-5-5', fallback: 'codexcoder' },
    reviewer: { name: 'Reviewer', engine: 'agy', model: 'default', fallback: 'codexcoder' },
    thinker: { name: 'Thinker', engine: 'codex', model: 'gpt-6-sol' },
    fixer: { name: 'Fixer', engine: 'opencode', model: 'local/strata', fallback: 'codexcoder', retries: 1 },
    coder: { name: 'Coder', engine: 'local', model: 'strata:low', fallback: 'codexcoder', retries: 1, worker: true },
    designer: { name: 'Designer and writer', engine: 'local', model: 'strata:medium', fallback: 'codexcoder', retries: 1, worker: true },
    stratahigh: { name: 'Deep coder', engine: 'local', model: 'strata:high', fallback: 'codexcoder', retries: 1, worker: true },
    codexcoder: { name: 'Codex coder', engine: 'codex', model: 'gpt-6-sol', fallback: '', retries: 1, worker: true },
    researcher: { name: 'Researcher', engine: 'agy', model: 'default', fallback: 'codexcoder', retries: 0, worker: true },
  },
  routes: { code1: 'coder', codeN: 'stratahigh', boiler: 'coder', tests: 'coder', tables: 'coder', docs: 'coder', ui: 'designer', writing: 'designer', research: 'researcher' },
  review: ['code1', 'codeN', 'tests', 'ui'],
  replans: 1,
  adjust: 6, // how many times the orchestrator may adjust one job's plan (the user asking always gets one more)
  budget: { steps: 12, cloud: 20, hours: 2 },
  quota: { fiveHour: 85, weekly: 90 }, // reserve last 15% of 5h and 10% of weekly for interactive chat; pipeline spills over to fallback above these
  shipDefault: 'auto',
  fix: { files: 3, lines: 60, minutes: 15, review: 'auto' },
  panel: ['claude:claude-opus-5-5', 'local:strata'],
});

export const defaultPipeline = () => JSON.parse(JSON.stringify(DEFAULT_PIPELINE));
export const engineOf = (cfg, rid) => ENGINES[cfg.roles[rid]?.engine];
export const isLocalRole = (cfg, rid) => engineOf(cfg, rid)?.cls === 'local';
export const workerRoles = (cfg) => Object.keys(cfg.roles).filter((id) => cfg.roles[id].worker);
export const kindsOf = (cfg, rid) => STEP_KINDS.filter((k) => cfg.routes[k] === rid);

// Checks a pipeline. Returns [{ level: 'error' | 'warn' | 'info', role?, text }], errors first. `down` names engines that
// can't run right now ({ agy: 'not signed in yet' }). Only errors block a save; the runner refuses a pipeline with errors.
export function validatePipeline(cfg, { down = {} } = {}) {
  const out = [], add = (level, role, text) => out.push({ level, role, text });
  const R = cfg?.roles;
  if (!R || typeof R !== 'object') return [{ level: 'error', text: 'The pipeline has no roles.' }];
  for (const id of CORE_ROLES) if (!R[id]) add('error', id, `The ${id} role is missing; the pipeline needs it.`);
  for (const [id, r] of Object.entries(R)) {
    if (!ENGINES[r.engine]) add('error', id, `${r.name ?? id} uses an unknown engine (${r.engine}).`);
    if (!r.model || typeof r.model !== 'string') add('error', id, `${r.name ?? id} has no model.`);
    if (r.retries !== undefined && !(Number.isInteger(r.retries) && r.retries >= 0 && r.retries <= 2)) add('error', id, `${r.name ?? id}: retries must be 0, 1 or 2.`);
  }
  if (out.some((i) => i.level === 'error')) return out;
  for (const k of STEP_KINDS) {
    const rid = cfg.routes?.[k];
    if (!rid || !R[rid]) add('error', 'routes', `No role does “${KIND_LABELS[k]}” steps.`);
    else if (!R[rid].worker) add('error', 'routes', `“${KIND_LABELS[k]}” steps go to ${R[rid].name}, which isn't a worker role.`);
  }
  if (ENGINES[R.decider.engine].cls !== 'local') add('error', 'decider', 'The decider reads every message, including ones with student data, so it has to run on a local model.');
  if (ENGINES[R.front.engine].cls !== 'local') add('warn', 'front', 'With a cloud front, everyday chat leaves this machine. Messages with student data still go to a local role.');
  if (ENGINES[R.orchestrator.engine].cls === 'local') add('warn', 'orchestrator', 'A local orchestrator writes weaker plans. Jobs that touch student data already switch to one on their own.');
  if (ENGINES[R.reviewer.engine].cls === 'local') add('warn', 'reviewer', 'A local reviewer is weaker than most of the work it would check.');
  if (ENGINES[R.fixer.engine].kind === 'text') add('warn', 'fixer', 'The fixer has to search the repo and size the change before it edits, which a text worker can’t do. Use OpenCode (Strata) or another agent engine.');
  const loops = new Set();
  const usedAsFallback = new Set(Object.values(R).map((x) => x.fallback).filter(Boolean));
  for (const [id, r] of Object.entries(R)) {
    const e = ENGINES[r.engine];
    if (down[r.engine]) add(r.fallback && R[r.fallback] ? 'info' : 'warn', id, r.fallback && R[r.fallback] ? `${e.label} is ${down[r.engine]}, so ${r.name} steps go to its fallback (${R[r.fallback].name}) until it is.` : `${e.label} is ${down[r.engine]}. ${r.name} steps would wait for it unless the role has a fallback.`);
    if (r.fallback && !R[r.fallback]) add('error', id, `${r.name} falls back to a role that doesn't exist (${r.fallback}).`);
    else if (r.fallback === id) add('error', id, `${r.name} falls back to itself.`);
    else if (r.fallback && R[r.fallback].engine === r.engine && R[r.fallback].model === r.model) add('warn', id, `${r.name} falls back to the same model, so the fallback changes nothing. Pick a role on another model.`);
    if (r.fallback && r.fallback !== id && R[r.fallback]) {
      const seen = [id]; let cur = r.fallback;
      while (cur && R[cur]) {
        if (cur === id) { const key = [...seen].sort().join('|'); if (!loops.has(key)) { loops.add(key); add('error', id, `Fallback loop: ${[...seen, id].map((x) => R[x].name).join(' → ')}.`); } break; }
        if (seen.includes(cur)) break;
        seen.push(cur); cur = R[cur].fallback;
      }
    }
    if (r.worker) {
      const ks = kindsOf(cfg, id);
      if (!ks.length && !usedAsFallback.has(id)) add('warn', id, `${r.name} has no step kinds, so nothing is ever handed to it.`);
      if (e.kind === 'text' && ks.includes('codeN') && !/:high$/.test(r.model)) add('warn', id, `${r.name} is a text worker that returns one patch. Code across several files works better on Strata high effort or an agent engine such as Codex or Claude.`);
    }
  }
  const revEng = R.reviewer.engine, review = Array.isArray(cfg.review) ? cfg.review : [];
  const own = workerRoles(cfg).filter((id) => R[id].engine === revEng && kindsOf(cfg, id).some((k) => review.includes(k)));
  if (own.length && R.orchestrator.engine === revEng) add('warn', 'reviewer', `The reviewer and the orchestrator are both on ${ENGINES[revEng].label}, so some work would go unreviewed.`);
  if (!review.length) add('info', 'reviewer', 'Review is off for every step kind. Checks still run on every step.');
  for (const k of review) if (!STEP_KINDS.includes(k)) add('error', 'reviewer', `Review lists an unknown step kind (${k}).`);
  const n = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
  if (!n(cfg.replans, 0, 2)) add('error', 'checks', 'Re-plans must be 0, 1 or 2.');
  if (cfg.adjust != null && !n(cfg.adjust, 1, 20)) add('error', 'checks', 'Plan adjustments per job must be 1 to 20.');
  if (!n(cfg.budget?.steps, 1, 40) || !n(cfg.budget?.cloud, 1, 100) || !n(cfg.budget?.hours, 1, 12)) add('error', 'exec', 'Job limits: 1-40 steps, 1-100 cloud runs, 1-12 hours.');
  if (cfg.quota != null && (!n(cfg.quota.fiveHour, 50, 100) || !n(cfg.quota.weekly, 50, 100))) add('error', 'exec', 'Quota reserve ceilings must be 50-100%.');
  if (!['auto', 'ask'].includes(cfg.shipDefault)) add('error', 'card', 'The plan card default must be auto or ask.');
  const F = cfg.fix ?? {};
  if (!n(F.files, 1, 20) || !n(F.lines, 5, 500) || !n(F.minutes, 5, 120)) add('error', 'scope', 'Quick-fix limits: 1-20 files, 5-500 lines, 5-120 minutes.');
  else if (F.files > 5 || F.lines > 150 || F.minutes > 30) add('warn', 'scope', 'These limits are loose for a quick fix. Quick fixes skip the plan and the orchestrator, so bigger changes are safer as jobs.');
  if (!['auto', 'always', 'never'].includes(F.review)) add('error', 'fchecks', 'Quick-fix review must be auto, always or never.');
  else if (F.review === 'never') add('info', 'fchecks', 'Quick fixes are never reviewed. Checks still run on every fix.');
  const P = Array.isArray(cfg.panel) ? cfg.panel : [];
  for (const m of P) if (!ENGINES[String(m).split(':')[0]]) add('error', 'panel', `The panel names an unknown engine (${m}).`);
  if (!P.length) add('info', 'panel', 'The panel is empty, so there’s no Ask the panel button. Naming a model in a message still works.');
  if (P.includes(`${R.thinker.engine}:${R.thinker.model}`)) add('warn', 'panel', 'The panel includes the thinker’s own model, so that answer would repeat the thinker.');
  const rank = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// Versioned pipeline settings in one file: { version, config, history: [{ version, at, by, config }] }. Version 0 is Neon's
// built-in default (no file yet). A job records the version it started under and keeps it to the end.
export function createPipelineStore({ file, now = () => new Date(), keep = 20 } = {}) {
  let doc = null;
  const load = () => {
    if (doc) return doc;
    doc = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 0, config: defaultPipeline(), history: [] };
    return doc;
  };
  return {
    get: () => { const d = load(); return { version: d.version, config: JSON.parse(JSON.stringify(d.config)) }; },
    // A version that is still in the history (a running job's), else the current one.
    at: (version) => { const d = load(); const h = version === d.version ? d : d.history.find((x) => x.version === version); return h ? JSON.parse(JSON.stringify(h.config)) : null; },
    save(config, { by = 'owner' } = {}) {
      const errors = validatePipeline(config).filter((i) => i.level === 'error');
      if (errors.length) throw Object.assign(new Error(`The pipeline has ${errors.length} error${errors.length > 1 ? 's' : ''}: ${errors.map((e) => e.text).join(' ')}`), { issues: errors });
      const d = load(), version = d.version + 1, at = now().toISOString();
      const next = { version, config: JSON.parse(JSON.stringify(config)), history: [{ version: d.version, at: d.at ?? null, by: d.by ?? 'neon', config: d.config }, ...d.history].slice(0, keep), at, by };
      writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file);
      doc = next; return version;
    },
  };
}
