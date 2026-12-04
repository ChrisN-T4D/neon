import { localModel } from '../config/index.mjs';
// Engine roles: which engine and model does which job. The user edits them in Neon (Settings > Engine roles), never in a CLI's own config.
//
//   role = { name, engine: 'claude' | 'codex' | 'opencode' | '' (unassigned), model: '' (the CLI's own default) | a model name, jobs: [kinds of work], description }
//   config = { version: 1, roles: [role], defaults: { chat: { engine, model }, card: { engine, model } }, knownModels }
//
// "defaults" is the engine for work that matches no role, per surface (chat, Board card). Engine 'auto' keeps the old behaviour: in chat the
// shell picks a cloud engine by plan headroom; for a card its own agent runs (the project's default unless one was picked on the card).
//
// Two files under shell/data: engine-roles.defaults.json is tracked in git (the seeded roles); engine-roles.json is the user's saved table (not
// tracked, nothing secret in it) and, when present, replaces the defaults. "Reset to defaults" deletes it. Both are re-read when they change, so
// saving applies to the next chat turn or card without a restart.
//
// The local model is a helper, not an owner (the user, 2026-11-09, restated 2026-11-20: "27b can own a card but not from the role, only if I explicitly pick it"):
// a role on the local model is never picked by a job word, on any surface, and a card default on it is ignored. The seeded "local helper" role has no jobs; it is listed so Settings shows what the other roles call (ask27b). A saved table that still
// gives it jobs is not rewritten: the rule is applied when work is matched (matchRole, resolveRole), so such a file keeps working.
//
// What a role can never do (privacy rules the table does not relax):
//   - student-data work stays on the private (local) model whatever the table says (resolveRole);
//   - a role that takes student-data jobs and points at a cloud engine is refused when saved (validateConfig);
//   - an engine that is unavailable is reported, never replaced by a cloud one (callers: router.mjs, card-gate.mjs).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isValidModelName } from './runners/types.mjs';
import { classify, detectJobs, hardWhy, looksStudent, mentionsJob, normJob, studentFlag, studentMarker } from '../chat/jobs.mjs';

export const ENGINES = ['claude', 'codex', 'opencode', 'qwen', 'agy'];
export const ENGINE_LABEL = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', qwen: 'Qwen', agy: 'Antigravity' };
export const RUNNER_OF = { claude: 'claude-code', codex: 'codex', opencode: 'opencode', qwen: 'qwen', agy: 'agy' }; // role/Board engine name -> chat runner id
export const ENGINE_OF = Object.fromEntries(Object.entries(RUNNER_OF).map(([e, r]) => [r, e]));
export const LOCAL_AGENT = 'opencode', LOCAL_MODEL = localModel()?.model ? `local/${localModel().model}` : 'local/deep'; // the local model add-on (config.mjs)
export const SURFACES = ['chat', 'card'];
export const DEFAULTS_FILE = new URL('../../data/engine-roles.defaults.json', import.meta.url).pathname;

export const isLocalModel = (m) => String(m ?? '').startsWith('local/');
// Blank means "the CLI's own default"; OpenCode's is the local model.
export const effectiveModel = (engine, model) => model || (engine === 'opencode' ? LOCAL_MODEL : '');
export const modelLabel = (engine, model) => effectiveModel(engine, model) || 'default';
// Only OpenCode and Qwen on a local model are private; every other engine and model is cloud (agy has no local-model path at all).
export const engineClass = (engine, model) => ((engine === 'opencode' || engine === 'qwen') && isLocalModel(effectiveModel(engine, model)) ? 'local' : 'cloud');
// The one line every routing decision is logged as.
export const routeLine = ({ role, engine, model, reason }) => `${role} → ${engine}/${modelLabel(engine, model)} (${reason})`;

// ---- validation ----
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/;
const STUDENT_JOB = /\b(students?|grading|grades?|gradebook|ferpa|roster)\b/i;
const hasControl = (s) => [...s].some((c) => c.charCodeAt(0) < 32);
export const jobsTouchStudent = (jobs) => (jobs ?? []).find((j) => STUDENT_JOB.test(j)) ?? null;

function checkModel(label, engine, model, errors) {
  if (!model) return;
  if (!isValidModelName(model)) { errors.push(`${label}: '${model.slice(0, 40)}' is not a valid model name (letters, digits and . _ : / @ + - only, no spaces, must not start with a dash).`); return; }
  if (engine === 'opencode' && !model.includes('/')) errors.push(`${label}: OpenCode models are written provider/model, for example local/deep.`);
  if ((engine === 'claude' || engine === 'codex' || engine === 'agy') && isLocalModel(model)) errors.push(`${label}: ${ENGINE_LABEL[engine]} cannot run a local model; use the OpenCode or Qwen engine for ${model}.`);
}

// Returns { ok, errors: [plain sentences], config: the cleaned table }. Never throws on bad input.
export function validateConfig(input) {
  const errors = [], src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const roles = [], seen = new Set();
  if (!Array.isArray(src.roles)) errors.push('roles must be a list.');
  else if (src.roles.length > 20) errors.push('At most 20 roles.');
  for (const r of Array.isArray(src.roles) ? src.roles.slice(0, 20) : []) {
    const name = typeof r?.name === 'string' ? r.name.trim().replace(/\s+/g, ' ') : '';
    if (!NAME_RE.test(name)) { errors.push(`Role name '${String(r?.name ?? '').slice(0, 40)}' is not allowed: use 1-40 letters, digits, spaces, . _ -`); continue; }
    if (seen.has(name.toLowerCase())) { errors.push(`Two roles are called '${name}'.`); continue; }
    seen.add(name.toLowerCase());
    const engine = r.engine == null ? '' : r.engine;
    if (engine !== '' && !ENGINES.includes(engine)) errors.push(`Role '${name}': engine must be ${ENGINES.join(', ')} or unassigned.`);
    const model = typeof r.model === 'string' ? r.model.trim() : r.model == null ? '' : (errors.push(`Role '${name}': model must be text.`), '');
    checkModel(`Role '${name}'`, engine, model, errors);
    const jobs = [];
    if (r.jobs != null && !Array.isArray(r.jobs)) errors.push(`Role '${name}': jobs must be a list.`);
    for (const j of Array.isArray(r.jobs) ? r.jobs : []) {
      const t = typeof j === 'string' ? j.trim().replace(/\s+/g, ' ') : '';
      if (!t) continue;
      if (t.length > 60 || hasControl(t)) { errors.push(`Role '${name}': job '${t.slice(0, 30)}…' is too long or has control characters.`); continue; }
      if (!jobs.some((x) => normJob(x) === normJob(t))) jobs.push(t);
    }
    if (jobs.length > 30) errors.push(`Role '${name}': at most 30 jobs.`);
    const description = typeof r.description === 'string' ? r.description.trim() : '';
    if (description.length > 400) errors.push(`Role '${name}': the description is over 400 characters.`);
    const stud = jobsTouchStudent(jobs);
    if (stud && ENGINES.includes(engine) && engineClass(engine, model) !== 'local') errors.push(`Role '${name}' takes student-data work (job '${stud}') but its engine is ${ENGINE_LABEL[engine]} (${modelLabel(engine, model)}), which is cloud. Student data stays on the private local model: point this role at OpenCode on a local model, or remove that job.`);
    roles.push({ name, engine: ENGINES.includes(engine) ? engine : '', model, jobs: jobs.slice(0, 30), description: description.slice(0, 400) });
  }
  const defaults = {};
  for (const s of SURFACES) {
    const d = src.defaults?.[s] ?? {}, engine = d.engine == null || d.engine === '' ? 'auto' : d.engine;
    if (engine !== 'auto' && !ENGINES.includes(engine)) errors.push(`Default engine for ${s}: must be auto or one of ${ENGINES.join(', ')}.`);
    const model = engine === 'auto' ? '' : typeof d.model === 'string' ? d.model.trim() : '';
    checkModel(`Default engine for ${s}`, engine, model, errors);
    defaults[s] = { engine: engine === 'auto' || ENGINES.includes(engine) ? engine : 'auto', model };
  }
  return { ok: errors.length === 0, errors, config: { version: 1, roles, defaults } };
}

const cleanKnown = (k) => Object.fromEntries(ENGINES.map((e) => [e, (Array.isArray(k?.[e]) ? k[e] : []).filter(isValidModelName).slice(0, 20)]));

// The tracked defaults. A broken file leaves an empty table (so nothing is routed anywhere new) and says why.
export function readDefaults(file = DEFAULTS_FILE) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')), v = validateConfig(raw);
    if (!v.ok) throw new Error(v.errors.join(' '));
    return { config: { ...v.config, knownModels: cleanKnown(raw.knownModels) }, problem: null };
  } catch (e) {
    return { config: { ...validateConfig({ roles: [] }).config, knownModels: cleanKnown(null) }, problem: `The default roles file could not be used (${e.message}), so no roles are active.` };
  }
}
let defaultsCache = null;
export const defaultConfig = () => (defaultsCache ??= readDefaults().config);

// ---- the saved table ----
export function createRolesStore({ defaultsFile = DEFAULTS_FILE, file = null } = {}) {
  let cache = null;
  const sig = () => [defaultsFile, file].map((f) => { try { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
  function read() {
    const s = sig();
    if (cache?.sig === s) return cache.value;
    const d = readDefaults(defaultsFile);
    let config = d.config, source = 'defaults', problem = d.problem;
    if (file && existsSync(file)) {
      try {
        const v = validateConfig(JSON.parse(readFileSync(file, 'utf8')));
        if (v.ok) { config = { ...v.config, knownModels: d.config.knownModels }; source = 'local'; }
        else problem = `Your saved roles were not used (${v.errors.join(' ')}). The defaults apply until you save again.`;
      } catch (e) { problem = `Your saved roles file could not be read (${e.message}). The defaults apply until you save again.`; }
    }
    const value = { config, defaults: d.config, source, problem };
    cache = { sig: s, value };
    return value;
  }
  return {
    read,
    config: () => read().config,
    // Validates, then writes atomically. A refusal throws an Error with status 400 and `errors` (plain sentences).
    save(input) {
      if (!file) throw Object.assign(new Error('this store is read-only'), { status: 500 });
      const v = validateConfig(input);
      if (!v.ok) throw Object.assign(new Error(v.errors.join(' ')), { status: 400, errors: v.errors });
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify({ version: 1, roles: v.config.roles, defaults: v.config.defaults }, null, 2)}\n`);
      renameSync(tmp, file); cache = null;
      return read();
    },
    reset() { if (file) rmSync(file, { force: true }); cache = null; return read(); },
  };
}

// ---- what is actually usable right now, for the Settings table ----
// engines: the chat's runner info [{ id: 'claude-code'|'codex'|'opencode', label, ok, reason }]; brokerUp: the local model (true | false | null unknown).
export function engineStatus(engine, model, { engines = [], brokerUp = null } = {}) {
  if (!engine) return { available: false, reason: 'no engine assigned' };
  const info = engines.find((e) => e.id === RUNNER_OF[engine]);
  if (info && info.ok === false) return { available: false, reason: info.reason ?? 'not available' };
  if (engineClass(engine, model) === 'local' && brokerUp === false) return { available: false, reason: 'the local model is not answering' };
  return { available: true, reason: null };
}
export function effectiveView(config, status = {}) {
  const row = (name, engine, model, extra = {}) => ({ name, engine, engineLabel: engine ? ENGINE_LABEL[engine] : 'Unassigned', model: effectiveModel(engine, model), modelLabel: engine ? modelLabel(engine, model) : '', klass: engine ? engineClass(engine, model) : null, ...engineStatus(engine, model, status), ...extra });
  return {
    roles: config.roles.map((r) => row(r.name, r.engine, r.model, { jobs: r.jobs, description: r.description })),
    defaults: Object.fromEntries(SURFACES.map((s) => { const d = config.defaults[s]; return [s, d.engine === 'auto' ? { engine: 'auto', engineLabel: s === 'chat' ? 'Automatic (by plan headroom)' : "The card's own agent", model: '', modelLabel: 'default', klass: null, available: true, reason: null } : row(`default ${s}`, d.engine, d.model)]; })),
  };
}

// ---- matching work to a role ----
// The role that names the most of this work wins (a tie goes to the earlier row): a job in its list names a kind of work found in the text, or
// the job's own words simply appear in it. Unassigned roles are skipped.
// The local model is a HELPER, not an owner: a role on the local model is never picked by a job word, on any surface, whatever the saved table says
// (allowLocal exists for callers that only DESCRIBE a table; routing never passes it). The orchestrator and the designer own the work and hand the local model bounded grunt work themselves (ask27b). A skipped role is
// reported in `helper` (the first whose job matched) so the caller can say why. What still reaches the local model: student data (resolveRole), an
// explicit pick (the chat picker, `agent` on a card start, an agent chosen on the card) and the chat's own default engine if the user sets it.
export function matchRole(text, config, { allowLocal = false } = {}) {
  const kinds = detectJobs(text);
  let best = null, helper = null;
  for (const role of config.roles) {
    if (!role.engine) continue;
    const hits = role.jobs.filter((j) => kinds.includes(normJob(j)) || mentionsJob(text, j));
    if (!hits.length) continue;
    if (!allowLocal && engineClass(role.engine, role.model) === 'local') { helper ??= { role: role.name, job: hits[0] }; continue; }
    if (!best || hits.length > best.hits.length) best = { role, hits };
  }
  return best ? { role: best.role, job: best.hits[0], hits: best.hits, helper } : { role: null, helper };
}

// The role that owns grunt work the local model would have been handed: the orchestrator (plans, reviews, approves). Null when it is missing,
// unassigned or on the local model; then the surface default applies.
export const ownerRole = (config) => config.roles.find((r) => r.name.toLowerCase() === 'orchestrator' && r.engine && engineClass(r.engine, r.model) !== 'local') ?? null;

// Pure. Decides the ROLE for a piece of work; explicit picks, the cloud flag and availability are the caller's (they differ for chat and cards).
// Returns { role, engine, model, klass, source: 'student' | 'role' | 'default', reason, job? }. engine 'auto' = the surface default says "decide as before".
// cleared: the user was asked about this message and said it holds no student data, so only their own [student] mark still counts.
export function resolveRole({ surface = 'chat', text = '', config = defaultConfig(), student = false, cleared = false }) {
  if (student || (surface === 'chat' ? (cleared ? studentFlag(text) : studentMarker(text)) : looksStudent(text))) {
    return { role: 'private', engine: LOCAL_AGENT, model: LOCAL_MODEL, klass: 'local', source: 'student', reason: 'student data stays on the private model; the role table cannot move it' };
  }
  const m = matchRole(text, config), hard = classify(text) === 'hard';
  const helperNote = m.helper ? `${m.helper.role} (${m.helper.job}) runs on the local model, which helps and owns no ${surface === 'card' ? 'cards' : 'work'}` : '';
  if (m.role) return { role: m.role.name, engine: m.role.engine, model: m.role.model, klass: engineClass(m.role.engine, m.role.model), source: 'role', job: m.job, reason: `job: ${m.job}` };
  // Grunt work on a card (found by words, or by a local-model role's job list) goes to the orchestrator, who may hand the bounded part to the local model itself.
  // Hard-looking work is not "grunt": the card default decides.
  const gruntJob = classify(text) === 'grunt' ? detectJobs(text)[0] : null, owner = surface === 'card' && (m.helper || gruntJob) && !hard ? ownerRole(config) : null;
  if (owner) { const job = m.helper?.job ?? gruntJob; return { role: owner.name, engine: owner.engine, model: owner.model, klass: engineClass(owner.engine, owner.model), source: 'role', job, ...(m.helper ? { helper: m.helper.role } : {}), reason: `job: ${job}; the local model helps and owns no cards${m.helper ? ` (the ${m.helper.role} role runs on it)` : ''}, so ${owner.name} owns this card and may delegate` }; }
  let d = config.defaults?.[surface] ?? { engine: 'auto', model: '' }, defNote = '';
  // A card default pointing at the local model would make it a card owner: ignored (the card's own agent runs), and said so.
  if (surface === 'card' && d.engine !== 'auto' && engineClass(d.engine, d.model) === 'local') { d = { engine: 'auto', model: '' }; defNote = 'the card default on the local model is ignored (the local model owns no cards; pick it on the card to use it); '; }
  const why = m.helper ? `no role takes this: ${helperNote}${hard ? `; it also looks hard (${hardWhy(text)})` : ''}` : hard ? `no role takes this work (it looks hard: ${hardWhy(text)})` : 'no role takes this work';
  return { role: `default ${surface}`, engine: d.engine, model: d.model ?? '', klass: d.engine === 'auto' ? null : engineClass(d.engine, d.model), source: 'default', ...(m.helper ? { helper: m.helper.role } : {}), reason: `${defNote}${why}` };
}
