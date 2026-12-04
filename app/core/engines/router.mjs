// Engine routing for the chat: which assistant answers a message when the user has not picked one ("auto"). Pure: no I/O, no clock, so every rule is testable.
// The role table (chat/engine-roles.mjs, edited in Settings) decides which engine and model take which kind of work; this file applies it.
// Order of the rules (first that applies wins):
//   1. The user picked an engine                      -> that engine (manual override always wins)
//   2. a run is already in progress                -> that engine (a run cannot change engines; the manager would refuse)
//   3. student data (files held as possibly-student, or the text says so) -> the local model, whatever the role table says; a visible refusal if it is unavailable
//   4. the work matches a role (its jobs list)     -> that role's engine and model. If that engine is unavailable the answer is a visible refusal,
//      never a quiet switch to another engine. The one exception is a busy local queue (below), which falls through with its reason. A role on the
//      local model never matches by job word (the local model is a helper that the orchestrator and designer call, not an owner; see engine-roles.mjs matchRole),
//      so grunt-looking chat goes to rule 5. "cloud" in the message (cloudFlag) still skips the local model when it is the chat default.
//   5. no role matches                             -> the chat's default engine from the table; "auto" (the usual) picks a cloud engine by plan headroom, sticky to the last one
//   6. both cloud plans nearly spent               -> the local model as the engine with no quota
// Every decision's reason reads "role → engine/model (why)". Task classification is deliberately conservative: anything that smells hard or risky
// is not given to a role on the local model.
import { cloudFlag } from '../chat/jobs.mjs';
import { ENGINE_LABEL, ENGINE_OF, RUNNER_OF, LOCAL_MODEL, defaultConfig, effectiveModel, resolveRole, routeLine } from './engine-roles.mjs';
export { HARD, GRUNT, cloudFlag, gruntLabel, classify } from '../chat/jobs.mjs';

export const LOCAL = 'opencode', CLAUDE = 'claude-code', CODEX = 'codex', AGY = 'agy';
export const DEFAULTS = { hot: 90, stickyMargin: 15, fitBonus: 8, maxLocalWaiting: 1, maxGruntChars: 2000 };
const FIT_CLAUDE = /\b(refactor\w*|across|repo|codebase|multi-?file|investigate|plan|design|architect\w*|agent\w*)\b/i; // my judgement, not a benchmark: broad agentic work suits Claude
const FIT_CODEX = /\b(review|diff|patch|fix (this|the) (function|bug|test)|small|focused|one file|single file)\b/i; // focused edits and review suit Codex

// usage entry: { session: {pct}|null, weekly: {pct}|null, stale } or null. worst = the more spent of the two windows; null = unknown.
export function spent(u) {
  if (!u) return null;
  const v = [u.session?.pct, u.weekly?.pct].filter((n) => Number.isFinite(n));
  return v.length ? Math.max(...v) : null;
}
const show = (u) => (u ? [u.session ? `session ${u.session.pct}%` : null, u.weekly ? `week ${u.weekly.pct}%` : null].filter(Boolean).join(', ') || 'no reading' : 'no reading');
const name = (id) => ({ [CLAUDE]: 'Claude', [CODEX]: 'Codex', [AGY]: 'Antigravity', [LOCAL]: 'the local model' })[id] ?? id;

// input: { text, want, current, last, heldStudent, available: {id: true|false}, usage: {[CLAUDE]:u, [CODEX]:u}, queue: {paused, lanes:[{id,running:[],waiting}]}|null,
//          roles: the role table (default: the tracked defaults), reasons: { [id]: why it is unavailable } }
// Returns { runner, role, model, reason, auto, kind? } or { error, refused?, auto }.
export function route(input, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const { text = '', want = null, current = null, last = null, heldStudent = false, cleared = false, available = {}, usage = {}, queue = null, brokerUp = null, roles = null, reasons = {}, privateRunner = LOCAL } = input; // brokerUp: false = the local model broker did not answer at the last check; null = unknown (not a refusal)
  const cfg = roles ?? defaultConfig();
  const ok = (id) => available[id] !== false;
  const said = (role, runner, model, why) => routeLine({ role, engine: ENGINE_OF[runner] ?? runner, model, reason: why });
  const pick = (runner, role, model, why, extra = {}) => { const m = effectiveModel(ENGINE_OF[runner], model); return { runner, role, model: m, reason: said(role, runner, m, why), auto: true, ...extra }; };

  if (want && want !== 'auto') return { runner: want, role: 'explicit pick', model: '', reason: said('explicit pick', want, '', `you picked ${name(want)}`), auto: false };
  if (current) return pick(current, 'current run', '', `${name(current)} is still answering`);

  const rr = resolveRole({ surface: 'chat', text, config: cfg, student: heldStudent, cleared });
  const localDown = ok(privateRunner) && brokerUp !== false ? null : ok(privateRunner) ? 'unreachable (the job broker is not answering)' : `not available${reasons[privateRunner] ? ` (${reasons[privateRunner]})` : ''}`;
  if (rr.source === 'student') {
    if (localDown) return { error: `${heldStudent ? 'possibly-student files need' : 'student-data work needs'} the private engine, which is ${localDown}. Nothing was started, and no cloud engine was used.`, auto: true, refused: true, kind: 'student' };
    return pick(privateRunner, rr.role, LOCAL_MODEL, rr.reason, { kind: 'student', klass: 'local' });
  }

  const forcedCloud = cloudFlag(text); // The user's "cloud" flag: skip any role that runs on the local model
  const lane = queue?.lanes?.find((l) => l.id === '27b');
  const localBusy = !!queue && (queue.paused || (lane?.waiting ?? 0) > o.maxLocalWaiting);
  let busyNote, why = rr.reason, role = rr.role;
  if (rr.source !== 'default' || rr.engine !== 'auto') {
    const local = rr.klass === 'local', rid = local ? privateRunner : RUNNER_OF[rr.engine], label = ENGINE_LABEL[rr.engine];
    if (local && forcedCloud) { role = 'default chat'; why = `the ${rr.role} role was skipped (it runs on the local model)`; }
    else {
      // The role's engine must be usable. If it is not, say so and stop: no quiet use of another engine, and above all no quiet cloud run.
      const down = !ok(rid) ? `not available${reasons[rid] ? ` (${reasons[rid]})` : ''}` : local && brokerUp === false ? 'unreachable (the job broker is not answering)' : null;
      if (down) return { error: `${rr.source === 'role' ? `This is ${rr.job} work for the ${rr.role} role` : `The default engine for chat`} (${label}, ${effectiveModel(rr.engine, rr.model) || 'default model'}), but ${local ? 'the local model' : label} is ${down}, so nothing was started and ${local ? 'no cloud agent' : 'no other engine'} was used. Try again when it is back, pick an engine yourself${local ? ', or add "cloud" to the message to spend cloud quota on it' : ''}, or change the ${rr.source === 'role' ? rr.role : 'default'} setting in Settings.`, auto: true, refused: true, kind: rr.source, role: rr.role };
      if (!(local && localBusy)) return pick(rid, rr.role, rr.model, rr.reason, { kind: rr.source, klass: rr.klass, ...(rr.job ? { job: rr.job } : {}) });
      // The local model is backed up: fall through to the cloud, and say why (this is logged with the decision, never silent).
      busyNote = queue.paused ? 'the local model queue is paused' : `the local model has ${lane.waiting} waiting`;
      role = 'default chat'; why = `the ${rr.role} role was skipped (it runs on the local model)`;
    }
  }

  const cloud = [CLAUDE, CODEX, ...(available[AGY] === true ? [AGY] : [])].filter(ok);
  const live = cloud.filter((id) => (spent(usage[id]) ?? 0) < o.hot);
  const readings = () => cloud.map((id) => `${name(id)} ${show(usage[id])}`).join('; ');
  if (!live.length) {
    if (ok(privateRunner) && brokerUp !== false) return pick(privateRunner, role, '', `${why}; ${cloud.length === 2 ? 'both' : 'all'} cloud plans are nearly spent (${readings()}), so the local model`, { kind: rr.source, klass: 'local' });
    return cloud.length ? pick(cloud.sort((a, b) => (spent(usage[a]) ?? 50) - (spent(usage[b]) ?? 50))[0], role, '', `${why}; every engine is nearly spent; least spent cloud plan`, { kind: rr.source }) : { error: 'no assistant is available', auto: true };
  }

  const score = (id) => {
    const s = spent(usage[id]);
    let v = 100 - (s ?? 50); // unknown usage counts as half spent, so a known-healthy plan beats an unknown one
    if (id === CLAUDE && FIT_CLAUDE.test(text)) v += o.fitBonus;
    if (id === CODEX && FIT_CODEX.test(text)) v += o.fitBonus;
    return v;
  };
  const ranked = [...live].sort((a, b) => score(b) - score(a) || (a === CLAUDE ? -1 : b === CLAUDE ? 1 : a === CODEX ? -1 : 1)); // a tie goes to Claude, then Codex, then Antigravity
  let best = ranked[0], sticky = false;
  if (last && live.includes(last) && last !== best && score(best) - score(last) <= o.stickyMargin) { best = last; sticky = true; } // switching engines costs a catch-up
  const because = live.length === 1 ? `${name(best)} (the other plan is nearly spent)`
    : sticky ? `${name(best)}, staying put (headroom close enough: ${readings()})`
      : `${name(best)} has more headroom (${readings()})`;
  return pick(best, role, '', `${why}; ${forcedCloud ? 'you asked for the cloud, so ' : ''}${typeof busyNote === 'string' ? `${busyNote}, so ` : ''}${because}`, { kind: forcedCloud ? 'cloud-flag' : rr.source });
}
