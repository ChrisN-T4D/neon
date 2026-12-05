// Pipeline quota guard & pacing (core/pipeline/quota.mjs).
// Combines Neon's live provider usage meters (claude-usage.mjs, codex-usage.mjs: real 5h + weekly % and resetsAt)
// with persisted error cooldowns (for engines without a usage API like Antigravity, or limits hit between 5-min polls).
//
// Three jobs:
//   1. Cooldown & reserve check before dispatch(): skip straight to fallback if an engine is exhausted, on cooldown,
//      or past the configurable reserve ceiling (default 85% 5h / 90% weekly) so background jobs protect interactive chat.
//   2. Pre-flight pacing forecast on the plan card: shows live 5h/weekly meters, weekly pace vs elapsed time, safe daily
//      remaining allowance, active cooldown fallbacks, and tight-quota warnings before the user clicks Approve.
//   3. Live quota & pacing summary for chat (pipeline_jobs quotas) and Settings > Pipeline (engineDown).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ENGINES } from './config.mjs';

export const DEFAULT_RESERVE = Object.freeze({ fiveHour: 85, weekly: 90 });
const WEEK_MS = 7 * 86400_000;
const FIVE_H_MS = 5 * 3600_000;
const DAY_MS = 86400_000;
const HOUR_MS = 3600_000;

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'now';
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h < 48) return m ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24), remH = h % 24;
  return remH ? `${d}d ${remH}h` : `${d}d`;
}

export function fmtReset(iso, { now = Date.now(), tz = 'America/Chicago' } = {}) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return null;
  const diff = t - now;
  if (diff <= 0) return 'now';
  if (diff < 12 * HOUR_MS) return `in ${fmtDuration(diff)}`;
  try {
    const label = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(t));
    return `${label} (in ${fmtDuration(diff)})`;
  } catch {
    return `in ${fmtDuration(diff)}`;
  }
}

// Does this run error say the engine is out of quota (a plan limit or a rate limit), rather than that something else broke?
export const isQuotaError = (text) => /hit your .{0,30}limit|usage limit|individual quota|quota (?:reached|exceeded|exhausted)|resource_exhausted|rate.?limit(?:ed| exceeded| reached)|too many requests|\b429\b|credit balance/i.test(String(text ?? ''));

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// The wall clock of `t` in `tz`, as if it were UTC.
function wallClock(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
}
// The moment a clock in `tz` shows this date and time (two passes settle a daylight-saving edge).
function zoned(wall, tz) { let t = wall; for (let i = 0; i < 2; i += 1) t += wall - wallClock(t, tz); return t; }

// "resets Dec 4, 3am (America/Chicago)", "resets 12pm (America/Chicago)", "try again at 10:27 PM", "try again at Nov 29th, 2026 1:35 AM".
function clockReset(s, now, defaultTz) {
  const m = /(?:resets?|try again)\s+(?:on\s+|at\s+)?(?:([A-Z][a-z]{2,8})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?(?:,?\s+(?:at\s+)?|\s+(?:at\s+)?))?(?:(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b\.?)?(?:\s*\(([A-Za-z_]+\/[A-Za-z0-9_+\/-]+)\))?/i.exec(s);
  const dated = m?.[1] ? m : /(?:resets?|try again)\s+(?:on\s+|at\s+)?([A-Z][a-z]{2,8})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?/i.exec(s);
  const hit = m && (m[1] || m[4]) ? m : dated;
  if (!hit) return null;
  let tz = hit[7] ?? defaultTz;
  try { wallClock(now, tz); } catch { tz = defaultTz; }
  const today = new Date(wallClock(now, tz));
  const month = hit[1] ? MONTHS.indexOf(hit[1].slice(0, 3).toLowerCase()) : today.getUTCMonth();
  if (month < 0) return null;
  const day = hit[1] ? Number(hit[2]) : today.getUTCDate(), year = Number(hit[3]) || today.getUTCFullYear();
  const hour = hit[4] ? (Number(hit[4]) % 12) + (String(hit[6]).toLowerCase() === 'p' ? 12 : 0) : 12, minute = Number(hit[5] || 0);
  let t = zoned(Date.UTC(year, month, day, hour, minute), tz);
  if (t <= now && !hit[3]) t = hit[1] ? zoned(Date.UTC(year + 1, month, day, hour, minute), tz) : zoned(Date.UTC(year, month, day + 1, hour, minute), tz);
  return t > now && t - now <= 14 * DAY_MS ? t : null;
}

// "try again in 42 minutes", "wait 2 hours", "resets in 3h 15m", "Resets in 110h38m12s".
function durationReset(s, now) {
  const m = /\b(?:in|after|wait)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])(?:\s*,?\s*(?:and\s+)?(?=\d))?)+)/i.exec(s);
  if (!m) return null;
  const unit = { d: DAY_MS, h: HOUR_MS, m: 60_000, s: 1000 };
  const ms = [...m[1].matchAll(/(\d+)\s*([a-z])/gi)].reduce((sum, [, n, u]) => sum + Number(n) * unit[u.toLowerCase()], 0);
  return ms >= 60_000 && ms <= 14 * DAY_MS ? now + ms : null;
}

// Parse a CLI quota/rate-limit error message into { scope, until } (epoch ms). `tz` reads a clock time the message gives without a zone.
export function parseQuotaError(text, now = Date.now(), { tz = 'America/Chicago' } = {}) {
  const s = String(text ?? '');
  const weekly = /\bweekly\b|\b7[\s-]?day\b|\bthis week\b/i.test(s);
  const fiveHour = /\b5[\s-]?hour\b|\bsession limit\b|\b5h\b/i.test(s);
  const named = weekly ? 'weekly' : fiveHour ? '5h' : null;
  const iso = () => {
    const m = /\b(20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\b/.exec(s);
    const t = m ? Date.parse(m[1]) : NaN;
    return Number.isFinite(t) && t > now && t - now <= 14 * DAY_MS ? t : null;
  };
  const until = durationReset(s, now) ?? iso() ?? clockReset(s, now, tz);
  // A message that names no window: a wait longer than five hours can only be the weekly one; a plan limit is otherwise the 5-hour one.
  const plan = /usage limit|individual quota/i.test(s);
  if (until) return { scope: named ?? (until - now > 5.5 * HOUR_MS ? 'weekly' : plan ? '5h' : 'rate'), until };
  // No reset time in the message: weekly -> 6h probe cooldown (the live usage reading supplies the exact reset where there is one);
  // 5h -> 30m probe cooldown; generic 429/rate -> 10m.
  const scope = named ?? 'rate';
  return { scope, until: now + (scope === 'weekly' ? 6 * HOUR_MS : scope === '5h' ? 30 * 60_000 : 10 * 60_000) };
}

function normalizeWindows(raw, now) {
  if (!raw || typeof raw !== 'object') return [];
  const src = Array.isArray(raw.windows) && raw.windows.length
    ? raw.windows
    : [
      ...(raw.session ? [{ kind: '5h', percent: raw.session.pct, resetsAt: raw.session.resetsAt }] : []),
      ...(raw.weekly ? [{ kind: 'weekly', percent: raw.weekly.pct, resetsAt: raw.weekly.resetsAt }] : []),
      ...(raw.sonnet ? [{ kind: 'weekly-sonnet', percent: raw.sonnet.pct, resetsAt: raw.sonnet.resetsAt }] : []),
    ];
  const out = [];
  for (const w of src) {
    if (!w || typeof w.percent !== 'number' || !Number.isFinite(w.percent)) continue;
    const resetsMs = w.resetsAt ? Date.parse(w.resetsAt) : null;
    if (resetsMs !== null && Number.isFinite(resetsMs) && resetsMs <= now) continue; // window already rolled over
    out.push({ kind: w.kind, label: w.label ?? w.kind, percent: Math.round(w.percent), resetsAt: resetsMs ? new Date(resetsMs).toISOString() : null });
  }
  return out;
}

// Which windows constrain this model? Always '5h' and 'weekly', plus model-specific weekly windows (e.g. weekly-sonnet for Sonnet).
function relevantWindows(windows, model = '') {
  const m = String(model ?? '').toLowerCase();
  return windows.filter((w) => {
    if (w.kind === '5h' || w.kind === 'weekly') return true;
    if (w.kind === 'weekly-sonnet') return m.includes('sonnet');
    if (w.kind === 'weekly-opus') return m.includes('opus');
    return false;
  });
}

// Compute weekly pace metrics from a weekly window with resetsAt.
export function weeklyPace(w, now = Date.now()) {
  if (!w || typeof w.percent !== 'number') return null;
  const resetsMs = w.resetsAt ? Date.parse(w.resetsAt) : null;
  if (!resetsMs || !Number.isFinite(resetsMs) || resetsMs <= now) return { percent: w.percent, remainingPct: Math.max(0, 100 - w.percent), daysLeft: null, elapsedPct: null, paceRatio: null, safePerDay: null };
  const remainingMs = Math.min(WEEK_MS, Math.max(0, resetsMs - now));
  const elapsedMs = Math.max(0, WEEK_MS - remainingMs);
  const elapsedPct = Math.round((elapsedMs / WEEK_MS) * 100);
  const daysLeft = Math.round((remainingMs / DAY_MS) * 10) / 10;
  const remainingPct = Math.max(0, 100 - w.percent);
  const paceRatio = elapsedPct >= 5 ? Math.round((w.percent / elapsedPct) * 10) / 10 : null;
  const safePerDay = daysLeft >= 0.25 ? Math.round((remainingPct / daysLeft) * 10) / 10 : remainingPct;
  return { percent: w.percent, remainingPct, daysLeft, elapsedPct, paceRatio, safePerDay, resetsAt: w.resetsAt };
}

export function createQuotaGuard({ file = null, readUsage = {}, now = () => Date.now(), tz = 'America/Chicago', log = () => {} } = {}) {
  let cooldowns = {};
  if (file && existsSync(file)) {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      if (j && typeof j === 'object' && j.cooldowns && typeof j.cooldowns === 'object') cooldowns = j.cooldowns;
    } catch { /* damaged file starts fresh */ }
  }
  const save = () => {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, cooldowns }, null, 1), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) { log(`pipeline quota: save failed: ${e.message}`); }
  };
  const prune = (t) => {
    let changed = false;
    for (const [eng, c] of Object.entries(cooldowns)) {
      if (!c || !Number.isFinite(c.until) || c.until <= t) { delete cooldowns[eng]; changed = true; }
    }
    if (changed) save();
  };

  async function liveWindows(engine, t) {
    const fn = readUsage?.[engine];
    if (typeof fn !== 'function') return { windows: [], stale: false, plan: null };
    try {
      const r = await fn({ now: new Date(t) });
      if (!r) return { windows: [], stale: false, plan: null };
      return { windows: normalizeWindows(r, t), stale: !!r.stale, plan: r.plan ?? null };
    } catch {
      return { windows: [], stale: true, plan: null };
    }
  }

  function resolveReserve(reserve) {
    const fiveHour = Number.isFinite(reserve?.fiveHour) ? reserve.fiveHour : DEFAULT_RESERVE.fiveHour;
    const weekly = Number.isFinite(reserve?.weekly) ? reserve.weekly : DEFAULT_RESERVE.weekly;
    return { fiveHour, weekly };
  }

  // Record a quota error returned by an engine run. The cooldown holds from the first moment, on what the message says (reading live usage can be
  // slow); when live usage then gives the matching window's own reset time, that is used instead. An earlier, longer cooldown is never shortened.
  async function recordError(engine, errorText) {
    const t = now();
    const parsed = parseQuotaError(errorText, t, { tz });
    const before = cooldowns[engine];
    const put = (until, scope) => {
      const finalUntil = before && before.until > until ? before.until : until;
      cooldowns[engine] = { scope, until: finalUntil, resetsAt: new Date(finalUntil).toISOString(), reason: String(errorText ?? '').slice(0, 240), at: new Date(t).toISOString() };
      save();
      return cooldowns[engine];
    };
    const first = put(parsed.until, parsed.scope);
    const live = await liveWindows(engine, t);
    const matching = live.windows.find((w) => (parsed.scope === 'weekly' ? w.kind === 'weekly' : w.kind === '5h') && w.percent >= 95 && w.resetsAt)
      ?? live.windows.find((w) => w.percent >= 99 && w.resetsAt);
    const rt = Date.parse(matching?.resetsAt ?? '');
    if (cooldowns[engine] !== first) return cooldowns[engine] ?? first; // changed or cleared while we were reading
    return Number.isFinite(rt) && rt > t ? put(rt, matching.kind) : first;
  }

  function setCooldown(engine, { until, scope = 'manual', reason = 'Marked on cooldown by user' } = {}) {
    const t = now();
    const u = typeof until === 'number' ? until : Date.parse(until ?? '');
    if (!Number.isFinite(u) || u <= t) throw new Error('cooldown end time must be in the future');
    cooldowns[engine] = { scope, until: u, resetsAt: new Date(u).toISOString(), reason: String(reason).slice(0, 240), at: new Date(t).toISOString(), manual: true };
    save();
    return cooldowns[engine];
  }

  function clearCooldown(engine) {
    if (!cooldowns[engine]) return false;
    delete cooldowns[engine];
    save();
    return true;
  }

  // Check whether `engine` can take a pipeline run right now.
  // Returns { ok: true, windows } or { ok: false, kind: 'cooldown'|'exhausted'|'reserve', window, percent, threshold, resetsAt, reason, windows }.
  async function check(engine, { model = '', reserve = null } = {}) {
    if (!ENGINES[engine] || ENGINES[engine].cls === 'local') return { ok: true, windows: [] };
    const t = now();
    prune(t);
    const { fiveHour, weekly } = resolveReserve(reserve);
    const live = await liveWindows(engine, t);
    const rel = relevantWindows(live.windows, model);
    const label = ENGINES[engine].label;

    // 1. Live provider meter says 99-100% exhausted (hard block / cooldown)
    const full = rel.find((w) => w.percent >= 99);
    if (full) {
      const when = fmtReset(full.resetsAt, { now: t, tz });
      return { ok: false, kind: 'exhausted', window: full.kind, percent: full.percent, threshold: 100, resetsAt: full.resetsAt,
        reason: `${label} ${full.kind} quota is at ${full.percent}%${when ? ` (resets ${when})` : ''}`, windows: live.windows };
    }

    // 2. Explicit error cooldown (e.g. Antigravity, or hit limit between usage polls)
    const cd = cooldowns[engine];
    if (cd && cd.until > t) {
      const when = fmtReset(cd.until, { now: t, tz });
      return { ok: false, kind: 'cooldown', window: cd.scope, percent: null, threshold: 100, resetsAt: cd.resetsAt,
        reason: `${label} is on ${cd.scope} quota cooldown${when ? ` until ${when}` : ''}`, windows: live.windows };
    }

    // 3. Soft reserve ceiling (default 85% 5h / 90% weekly): spill over to fallback if one is healthy
    for (const w of rel) {
      const lim = w.kind === '5h' ? fiveHour : weekly;
      if (w.percent >= lim) {
        const when = fmtReset(w.resetsAt, { now: t, tz });
        return { ok: false, kind: 'reserve', window: w.kind, percent: w.percent, threshold: lim, resetsAt: w.resetsAt,
          reason: `${label} ${w.kind} quota is at ${w.percent}% (pipeline reserve ceiling is ${lim}%${when ? `; resets ${when}` : ''})`, windows: live.windows };
      }
    }
    return { ok: true, windows: live.windows };
  }

  // Only "used up": a full window or a limit error still running. null when the engine can take a run, whatever the pipeline's reserve ceilings say.
  async function blocked(engine, { model = '' } = {}) {
    const st = await check(engine, { model, reserve: { fiveHour: 101, weekly: 101 } });
    return st.ok ? null : st;
  }

  // The limit-error cooldowns still running, for readers that cannot wait (the chat router): { engine: { scope, until, resetsAt } }.
  function active() {
    const t = now();
    return Object.fromEntries(Object.entries(cooldowns).filter(([, c]) => c?.until > t).map(([e, c]) => [e, { scope: c.scope, until: c.until, resetsAt: c.resetsAt }]));
  }

  // Human-readable engineDown map for Settings > Pipeline (only engines that are truly exhausted or on cooldown).
  async function downMap(reserve = null) {
    const out = {};
    for (const [id, e] of Object.entries(ENGINES)) {
      if (e.cls !== 'cloud') continue;
      const st = await check(id, { reserve });
      if (!st.ok && (st.kind === 'exhausted' || st.kind === 'cooldown')) {
        const when = fmtReset(st.resetsAt, { now: now(), tz });
        out[id] = `out of ${st.window} quota${when ? ` (resets ${when})` : ''}`;
      }
    }
    return out;
  }

  // Snapshot of all cloud engines with live 5h/weekly meters, pace ratios, daily remaining %, and cooldowns.
  async function summary(cfg = null) {
    const t = now();
    prune(t);
    const reserve = resolveReserve(cfg?.quota);
    const engines = {};
    for (const [id, e] of Object.entries(ENGINES)) {
      if (e.cls !== 'cloud') continue;
      const live = await liveWindows(id, t);
      const w5 = live.windows.find((w) => w.kind === '5h') ?? null;
      const wW = live.windows.find((w) => w.kind === 'weekly') ?? null;
      const wS = live.windows.find((w) => w.kind === 'weekly-sonnet') ?? null;
      const cd = cooldowns[id] && cooldowns[id].until > t ? cooldowns[id] : null;
      const st = await check(id, { reserve });
      engines[id] = {
        id, label: e.label, plan: live.plan, stale: live.stale,
        status: st.ok ? 'ok' : st.kind,
        statusReason: st.ok ? null : st.reason,
        fiveHour: w5 ? { percent: w5.percent, remainingPct: Math.max(0, 100 - w5.percent), resetsAt: w5.resetsAt, resetsIn: fmtReset(w5.resetsAt, { now: t, tz }) } : null,
        weekly: wW ? { ...weeklyPace(wW, t), resetsIn: fmtReset(wW.resetsAt, { now: t, tz }) } : null,
        weeklySonnet: wS ? { ...weeklyPace(wS, t), resetsIn: fmtReset(wS.resetsAt, { now: t, tz }) } : null,
        cooldown: cd ? { scope: cd.scope, resetsAt: cd.resetsAt, resetsIn: fmtReset(cd.until, { now: t, tz }), reason: cd.reason, manual: !!cd.manual } : null,
      };
    }
    return { at: new Date(t).toISOString(), reserve, engines };
  }

  // Pre-flight pacing forecast for a job's Plan Card before the user clicks Approve.
  async function planPacing({ steps = [], cfg, local = false } = {}) {
    if (local || !cfg?.roles) return null;
    const t = now();
    const reserve = resolveReserve(cfg.quota);
    const R = cfg.roles;
    const counts = {}; // engine -> { runs, roles: Set }
    const add = (roleId, n = 1) => {
      const r = R[roleId]; if (!r) return;
      const eng = ENGINES[r.engine]; if (!eng || eng.cls !== 'cloud') return;
      const c = counts[r.engine] ??= { runs: 0, roles: new Set(), primaryRole: roleId, model: r.model, fallback: r.fallback ?? null };
      c.runs += n; c.roles.add(r.name ?? roleId);
    };
    // Orchestrator sign-off (plan already ran); plus worker steps & reviews
    add('orchestrator', 1);
    let localSteps = 0;
    for (const s of steps) {
      const wr = R[s.role];
      if (wr && ENGINES[wr.engine]?.cls === 'local') localSteps += 1;
      else add(s.role, 1);
      if (s.review) {
        const rev = R.reviewer?.engine !== wr?.engine ? 'reviewer' : (R.orchestrator?.engine !== wr?.engine ? 'orchestrator' : null);
        if (rev) add(rev, 1);
      }
    }

    const lines = [];
    const warnings = [];
    const engines = {};
    const touched = Object.keys(counts);
    if (localSteps) lines.push(`Local (Strata): ${localSteps} of ${steps.length} step${steps.length === 1 ? '' : 's'} run on your GPU first (0 cloud quota unless a step escalates).`);

    for (const engId of touched) {
      const info = counts[engId];
      const st = await check(engId, { model: info.model, reserve });
      const live = await liveWindows(engId, t);
      const w5 = live.windows.find((w) => w.kind === '5h') ?? null;
      const wW = live.windows.find((w) => w.kind === 'weekly') ?? null;
      const pace = wW ? weeklyPace(wW, t) : null;
      const label = ENGINES[engId].label;
      engines[engId] = { runs: info.runs, status: st.ok ? 'ok' : st.kind, fiveHour: w5, weekly: pace };

      const parts = [];
      if (w5) parts.push(`5h ${w5.percent}%${w5.resetsAt ? ` (resets ${fmtReset(w5.resetsAt, { now: t, tz })})` : ''}`);
      if (pace) parts.push(`week ${pace.percent}%${pace.daysLeft != null ? ` (${pace.daysLeft}d left, ~${pace.safePerDay}%/day)` : ''}`);
      const meter = parts.length ? parts.join(' · ') : 'quota not reported';

      if (!st.ok) {
        const fb = info.fallback && R[info.fallback] ? R[info.fallback] : null;
        const fbNote = fb ? ` → will use fallback ${fb.name} (${ENGINES[fb.engine]?.label ?? fb.engine})` : ' (no fallback: will wait for reset)';
        lines.push(`${label} (~${info.runs} run${info.runs === 1 ? '' : 's'}): ${st.reason}${fbNote}.`);
        if (!fb) warnings.push(`${label} is unavailable and has no fallback.`);
      } else {
        lines.push(`${label} (~${info.runs} run${info.runs === 1 ? '' : 's'}): ${meter}.`);
        if (w5 && w5.percent >= Math.max(70, reserve.fiveHour - 15)) {
          warnings.push(`${label} 5h window is already at ${w5.percent}%${w5.resetsAt ? ` (resets ${fmtReset(w5.resetsAt, { now: t, tz })})` : ''} — may spill over at ${reserve.fiveHour}%.`);
        }
        if (pace && pace.paceRatio != null && pace.paceRatio >= 1.4 && pace.remainingPct <= 40) {
          warnings.push(`${label} weekly pace is ${pace.paceRatio}× (${pace.percent}% used with ${pace.daysLeft}d left; ~${pace.safePerDay}%/day remaining).`);
        }
      }
    }
    return { lines, warnings, engines };
  }

  return { check, blocked, active, recordError, setCooldown, clearCooldown, downMap, summary, planPacing, _cooldowns: () => ({ ...cooldowns }) };
}
