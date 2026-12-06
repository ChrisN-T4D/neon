// Engine routing for the chat: which assistant answers a message when the user has not picked one ("auto"). Pure: no I/O, no clock, so every rule is testable.
// The role table (chat/engine-roles.mjs, edited in Settings) decides which engine and model take which kind of work; this file applies it.
// Order of the rules (first that applies wins):
//   1. The user picked an engine                      -> that engine (manual override always wins)
//   2. a run is already in progress                -> that engine (a run cannot change engines; the manager would refuse)
//   3. marked private by the user (a private file, segment or project, or /student in the text) -> the local model, whatever the role table says; a visible refusal if it is unavailable
//   4. the work matches a role (its jobs list)     -> that role's engine and model. If that engine is unavailable the answer is a visible refusal,
//      never a quiet switch to another engine. Two exceptions fall through to rule 5 and say why: a cloud engine that is out of quota (a window at
//      FULL, or a limit error still running) and a busy local queue. A role on the
//      local model never matches by job word (the local model is a helper that the orchestrator and designer call, not an owner; see engine-roles.mjs matchRole),
//      so grunt-looking chat goes to rule 5. "cloud" in the message (cloudFlag) still skips the local model when it is the chat default.
//   5. no role matches                             -> the chat's default engine from the table (rule 4's exceptions apply); "auto" (the usual) picks a cloud engine by plan headroom, sticky to the last one
//   6. every cloud plan nearly spent or out        -> the local model as the engine with no quota; without it, a plan that is only nearly spent, never one that is out
// A decision that moved work off an engine because it is out of quota carries `notice`, one plain sentence the chat shows.
// Every decision's reason reads "role → engine/model (why)". Task classification is deliberately conservative: anything that smells hard or risky
// is not given to a role on the local model.
import { cloudFlag } from '../chat/jobs.mjs';
import { ENGINE_LABEL, ENGINE_OF, RUNNER_OF, LOCAL_MODEL, defaultConfig, effectiveModel, resolveRole, routeLine } from './engine-roles.mjs';
export { HARD, GRUNT, cloudFlag, gruntLabel, classify } from '../chat/jobs.mjs';

export const LOCAL = 'opencode', CLAUDE = 'claude-code', CODEX = 'codex', AGY = 'agy';
export const DEFAULTS = { hot: 90, stickyMargin: 15, fitBonus: 8, maxLocalWaiting: 1, maxGruntChars: 2000 };
export const FULL = 99; // a window this full is used up (the same line the pipeline calls exhausted)
const FIT_CLAUDE = /\b(refactor\w*|across|repo|codebase|multi-?file|investigate|plan|design|architect\w*|agent\w*)\b/i; // my judgement, not a benchmark: broad agentic work suits Claude
const FIT_CODEX = /\b(review|diff|patch|fix (this|the) (function|bug|test)|small|focused|one file|single file)\b/i; // focused edits and review suit Codex

// A window whose reset time has passed since it was read says nothing any more. now: epoch ms, or null when the caller has no clock.
const holds = (w, now) => !!w && Number.isFinite(w.pct) && !(now != null && w.resetsAt && Date.parse(w.resetsAt) <= now);
// usage entry: { session: {pct, resetsAt?}|null, weekly: ...|null, sonnet?, stale, lastKnown? } or null. worst = the more spent of the two windows; null = unknown.
export function spent(u, now = null) {
  if (!u) return null;
  const v = [u.session, u.weekly].filter((w) => holds(w, now)).map((w) => w.pct);
  return v.length ? Math.max(...v) : null;
}
// Why an engine has no quota left, in words, or null. Read from its usage windows (a model's own weekly window counts for that model) and from
// cooldowns: { [id]: { scope, until (epoch ms), resetsAt } }, recorded when a run came back saying it had hit a limit.
export function outOf(id, { usage = {}, cooldowns = {}, now = null, model = '', when = (iso) => iso } = {}) {
  const u = usage[id], family = /sonnet|opus/i.exec(model ?? '')?.[0]?.toLowerCase();
  const own = family === 'sonnet' ? u?.sonnet : null;
  const full = [[u?.session, '5-hour window'], [u?.weekly, 'weekly limit'], [own, 'Sonnet weekly limit']].filter(([w]) => holds(w, now) && w.pct >= FULL)
    .sort((a, b) => (Date.parse(b[0].resetsAt ?? '') || 0) - (Date.parse(a[0].resetsAt ?? '') || 0))[0]; // the one that holds longest
  if (full) return `${full[1]} at ${full[0].pct}%${u.lastKnown ? ' at the last reading' : ''}${full[0].resetsAt ? `, resets ${when(full[0].resetsAt)}` : ''}`;
  const c = cooldowns?.[id];
  if (c && (now == null || c.until > now)) return `it hit its ${c.scope === 'rate' ? 'rate' : c.scope === '5h' ? '5-hour' : c.scope} limit${c.resetsAt ? `, resets ${when(c.resetsAt)}` : ''}`;
  return null;
}
const show = (u) => (u ? `${[u.session ? `session ${u.session.pct}%` : null, u.weekly ? `week ${u.weekly.pct}%` : null].filter(Boolean).join(', ') || 'no reading'}${u.lastKnown && (u.session || u.weekly) ? ' at last reading' : ''}` : 'no reading');
const name = (id) => ({ [CLAUDE]: 'Claude', [CODEX]: 'Codex', [AGY]: 'Antigravity', [LOCAL]: 'the local model' })[id] ?? id;

// input: { text, want, current, last, heldStudent, available: {id: true|false}, usage: {[CLAUDE]:u, [CODEX]:u}, queue: {paused, lanes:[{id,running:[],waiting}]}|null,
//          roles: the role table (default: the tracked defaults), reasons: { [id]: why it is unavailable }, cooldowns: see outOf,
//          now: epoch ms (null: reset times are not compared), when: (iso) => how a reset time is written }
// Returns { runner, role, model, reason, auto, kind?, notice? } or { error, refused?, auto }.
export function route(input, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const { text = '', want = null, current = null, last = null, heldStudent = false, available = {}, usage = {}, queue = null, brokerUp = null, roles = null, reasons = {}, privateRunner = LOCAL, cooldowns = {}, now = null, when } = input; // brokerUp: false = the local model broker did not answer at the last check; null = unknown (not a refusal)
  const cfg = roles ?? defaultConfig();
  const ok = (id) => available[id] !== false;
  const said = (role, runner, model, why) => routeLine({ role, engine: ENGINE_OF[runner] ?? runner, model, reason: why });
  const pick = (runner, role, model, why, extra = {}) => { const m = effectiveModel(ENGINE_OF[runner], model); return { runner, role, model: m, reason: said(role, runner, m, why), auto: true, ...extra }; };

  if (want && want !== 'auto') return { runner: want, role: 'explicit pick', model: '', reason: said('explicit pick', want, '', `you picked ${name(want)}`), auto: false };
  if (current) return pick(current, 'current run', '', `${name(current)} is still answering`);

  const rr = resolveRole({ surface: 'chat', text, config: cfg, student: heldStudent });
  const localDown = ok(privateRunner) && brokerUp !== false ? null : ok(privateRunner) ? 'unreachable (the job broker is not answering)' : `not available${reasons[privateRunner] ? ` (${reasons[privateRunner]})` : ''}`;
  if (rr.source === 'student') {
    if (localDown) return { error: `${heldStudent ? 'private files or a private conversation need' : 'work you marked private needs'} the private engine, which is ${localDown}. Nothing was started, and no cloud engine was used.`, auto: true, refused: true, kind: 'student' };
    return pick(privateRunner, rr.role, LOCAL_MODEL, rr.reason, { kind: 'student', klass: 'local' });
  }

  const quota = (id, model = '') => outOf(id, { usage, cooldowns, now, model, ...(when ? { when } : {}) });
  const forcedCloud = cloudFlag(text); // The user's "cloud" flag: skip any role that runs on the local model
  const lane = queue?.lanes?.find((l) => l.id === '27b');
  const localBusy = !!queue && (queue.paused || (lane?.waiting ?? 0) > o.maxLocalWaiting);
  let busyNote, skipped = null, why = rr.reason, role = rr.role; // skipped: the role's (or default's) engine is out of quota
  if (rr.source !== 'default' || rr.engine !== 'auto') {
    const local = rr.klass === 'local', rid = local ? privateRunner : RUNNER_OF[rr.engine], label = ENGINE_LABEL[rr.engine];
    if (local && forcedCloud) { role = 'default chat'; why = `the ${rr.role} role was skipped (it runs on the local model)`; }
    else {
      // The role's engine must be usable. If it is not, say so and stop: no quiet use of another engine, and above all no quiet cloud run.
      const down = !ok(rid) ? `not available${reasons[rid] ? ` (${reasons[rid]})` : ''}` : local && brokerUp === false ? 'unreachable (the job broker is not answering)' : null;
      if (down) return { error: `${rr.source === 'role' ? `This is ${rr.job} work for the ${rr.role} role` : `The default engine for chat`} (${label}, ${effectiveModel(rr.engine, rr.model) || 'default model'}), but ${local ? 'the local model' : label} is ${down}, so nothing was started and ${local ? 'no cloud agent' : 'no other engine'} was used. Try again when it is back, pick an engine yourself${local ? ', or add "cloud" to the message to spend cloud quota on it' : ''}, or change the ${rr.source === 'role' ? rr.role : 'default'} setting in Settings.`, auto: true, refused: true, kind: rr.source, role: rr.role };
      // Out of quota is not "unavailable": another engine takes the work, and the user is told why.
      const out = local ? null : quota(rid, rr.model);
      if (out) { skipped = { rid, out, what: rr.source === 'role' ? `the ${rr.role} role's engine` : 'your default engine' }; why = `${rr.reason}; ${name(rid)} is out (${out})`; }
      else {
        if (!(local && localBusy)) return pick(rid, rr.role, rr.model, rr.reason, { kind: rr.source, klass: rr.klass, ...(rr.job ? { job: rr.job } : {}) });
        // The local model is backed up: fall through to the cloud, and say why (this is logged with the decision, never silent).
        busyNote = queue.paused ? 'the local model queue is paused' : `the local model has ${lane.waiting} waiting`;
        role = 'default chat'; why = `the ${rr.role} role was skipped (it runs on the local model)`;
      }
    }
  }

  const cloud = [CLAUDE, CODEX, ...(available[AGY] === true ? [AGY] : [])].filter(ok);
  const outs = Object.fromEntries(cloud.map((id) => [id, quota(id)]).filter(([, v]) => v));
  const usable = cloud.filter((id) => !outs[id]);
  const used = (id) => spent(usage[id], now);
  const live = usable.filter((id) => (used(id) ?? 0) < o.hot);
  const readings = () => cloud.map((id) => `${name(id)} ${outs[id] ? `out: ${outs[id]}` : show(usage[id])}`).join('; ');
  // What to tell the user when quota moved this turn: the engine the role (or default) asked for, else the one that answered last.
  const told = (best) => {
    const from = skipped ?? (last && last !== best && outs[last] ? { rid: last, out: outs[last], what: null } : null);
    return from ? { notice: `${name(from.rid)}${from.what ? `, ${from.what},` : ''} is out (${from.out}), so ${name(best)} is answering.` } : {};
  };
  const kind = { kind: rr.source, ...(rr.job ? { job: rr.job } : {}) };
  if (!live.length) {
    if (ok(privateRunner) && brokerUp !== false) {
      const best = privateRunner;
      return pick(best, role, '', `${why}; ${cloud.length === 2 ? 'both' : 'all'} cloud plans are ${usable.length ? 'nearly spent' : 'out'} (${readings()}), so the local model`, { ...kind, klass: 'local', ...told(best) });
    }
    if (usable.length) { const best = [...usable].sort((a, b) => (used(a) ?? 50) - (used(b) ?? 50))[0]; return pick(best, role, '', `${why}; every engine is nearly spent; least spent cloud plan`, { ...kind, ...told(best) }); }
    if (cloud.length) return { error: `Every cloud plan is out of quota (${cloud.map((id) => `${name(id)}: ${outs[id]}`).join('; ')}) and the local model is ${localDown}, so nothing was started.`, auto: true, refused: true, kind: 'quota', role };
    return { error: 'no assistant is available', auto: true };
  }

  const score = (id) => {
    const s = used(id);
    let v = 100 - (s ?? 50); // unknown usage counts as half spent, so a known-healthy plan beats an unknown one
    if (id === CLAUDE && FIT_CLAUDE.test(text)) v += o.fitBonus;
    if (id === CODEX && FIT_CODEX.test(text)) v += o.fitBonus;
    return v;
  };
  const ranked = [...live].sort((a, b) => score(b) - score(a) || (a === CLAUDE ? -1 : b === CLAUDE ? 1 : a === CODEX ? -1 : 1)); // a tie goes to Claude, then Codex, then Antigravity
  let best = ranked[0], sticky = false;
  if (last && live.includes(last) && last !== best && score(best) - score(last) <= o.stickyMargin) { best = last; sticky = true; } // switching engines costs a catch-up
  const because = live.length === 1 ? `${name(best)} (${cloud.length === 1 ? 'the only cloud plan' : `the other plan${cloud.length > 2 ? 's are' : ' is'} ${Object.keys(outs).length ? 'out or ' : ''}nearly spent: ${readings()}`})`
    : sticky ? `${name(best)}, staying put (headroom close enough: ${readings()})`
      : `${name(best)} has more headroom (${readings()})`;
  return pick(best, role, '', `${why}; ${forcedCloud ? 'you asked for the cloud, so ' : ''}${typeof busyNote === 'string' ? `${busyNote}, so ` : ''}${because}`, { ...(forcedCloud ? { kind: 'cloud-flag' } : kind), ...told(best) });
}
