import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export const CLAUDE_USER_AGENT = 'claude-cli/2.1.281 (external, cli)';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const QUOTA_ERROR_RE =
  /hit your .{0,30}limit|weekly limit|5[\s-]?hour limit|usage limit|individual quota|quota (?:reached|exceeded|exhausted)|resource_exhausted|rate.?limit(?:ed| exceeded| reached)?|too many requests|\b429\b|credit balance|\bcapacity\b|\bexhausted\b/i;

export function isQuotaError(text) {
  return QUOTA_ERROR_RE.test(String(text || ''));
}

function wallClockUtc(t, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
      .formatToParts(new Date(t))
      .map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

function zonedToEpoch(wallUtc, tz) {
  let t = wallUtc;
  for (let i = 0; i < 2; i += 1) t += wallUtc - wallClockUtc(t, tz);
  return t;
}

function parseClockReset(s, now, defaultTz) {
  const m = /(?:resets?|try again)\s+(?:on\s+|at\s+)?(?:([A-Z][a-z]{2,8})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?(?:,?\s+(?:at\s+)?|\s+(?:at\s+)?))?(?:(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b\.?)?(?:\s*\(([A-Za-z_]+\/[A-Za-z0-9_+\/-]+)\))?/i.exec(s);
  const dated = m?.[1] ? m : /(?:resets?|try again)\s+(?:on\s+|at\s+)?([A-Z][a-z]{2,8})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?/i.exec(s);
  const hit = m && (m[1] || m[4]) ? m : dated;
  if (!hit) return null;
  let tz = hit[7] || defaultTz;
  try { wallClockUtc(now, tz); } catch { tz = defaultTz; }
  const today = new Date(wallClockUtc(now, tz));
  const month = hit[1] ? MONTHS.indexOf(hit[1].slice(0, 3).toLowerCase()) : today.getUTCMonth();
  if (month < 0) return null;
  const day = hit[1] ? Number(hit[2]) : today.getUTCDate();
  const year = Number(hit[3]) || today.getUTCFullYear();
  const hour = hit[4] ? (Number(hit[4]) % 12) + (String(hit[6]).toLowerCase() === 'p' ? 12 : 0) : 12;
  const minute = Number(hit[5] || 0);
  let t = zonedToEpoch(Date.UTC(year, month, day, hour, minute), tz);
  if (t <= now && !hit[3]) {
    t = hit[1]
      ? zonedToEpoch(Date.UTC(year + 1, month, day, hour, minute), tz)
      : zonedToEpoch(Date.UTC(year, month, day + 1, hour, minute), tz);
  }
  return t > now && t - now <= 14 * DAY_MS ? t : null;
}

function parseDurationReset(s, now) {
  const m = /\b(?:in|after|wait)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])(?:\s*,?\s*(?:and\s+)?(?=\d))?)+)/i.exec(s);
  if (!m) return null;
  const unit = { d: DAY_MS, h: HOUR_MS, m: 60_000, s: 1000 };
  const ms = [...m[1].matchAll(/(\d+)\s*([a-z])/gi)].reduce((sum, [, n, u]) => sum + Number(n) * unit[u.toLowerCase()], 0);
  return ms >= 60_000 && ms <= 14 * DAY_MS ? now + ms : null;
}

/**
 * Parse a quota/rate-limit error message into `{ scope, until }` (epoch ms).
 * Handles messages like "You've hit your weekly limit · resets Dec 11, 3am (America/Chicago)".
 */
export function parseQuotaReset(text, now = Date.now(), { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } = {}) {
  const s = String(text || '');
  const weekly = /\bweekly\b|\b7[\s-]?day\b|\bthis week\b/i.test(s);
  const fiveHour = /\b5[\s-]?hour\b|\bsession limit\b|\b5h\b/i.test(s);
  const named = weekly ? 'weekly' : fiveHour ? '5h' : null;
  const isoMatch = /\b(20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\b/.exec(s);
  const isoTime = isoMatch ? Date.parse(isoMatch[1]) : NaN;
  const isoUntil = Number.isFinite(isoTime) && isoTime > now && isoTime - now <= 14 * DAY_MS ? isoTime : null;
  const until = parseDurationReset(s, now) ?? isoUntil ?? parseClockReset(s, now, tz);
  if (until) {
    const scope = named ?? (until - now > 5.5 * HOUR_MS ? 'weekly' : /usage limit|individual quota/i.test(s) ? '5h' : 'rate');
    return { scope, until };
  }
  const scope = named ?? 'rate';
  return {
    scope,
    until: now + (scope === 'weekly' ? 6 * HOUR_MS : scope === '5h' ? 30 * 60_000 : 15 * 60_000),
  };
}

/**
 * Filter quota windows to the active, non-expired windows that govern `engineId`.
 */
export function relevantQuotaWindows(engineId, windows = [], { model = '', now = Date.now() } = {}) {
  if (!Array.isArray(windows) || !windows.length) return [];
  const active = windows.filter((w) => {
    if (!w || typeof w.percent !== 'number' || !Number.isFinite(w.percent)) return false;
    if (w.resetsAt) {
      const t = Date.parse(w.resetsAt);
      if (Number.isFinite(t) && t <= now) return false;
    }
    return true;
  });
  const m = String(model || '').toLowerCase();
  if (engineId === 'agy') {
    const wants3p = /\b(claude|gpt|o1|o3|o4)\b/.test(m);
    if (wants3p) {
      const thirdParty = active.filter((w) => w.kind === '5h-3p' || w.kind === 'weekly-3p');
      if (thirdParty.length) return thirdParty;
    }
    return active.filter((w) => w.kind === '5h' || w.kind === 'weekly');
  }
  if (engineId === 'claude') {
    return active.filter((w) => {
      if (w.kind === '5h' || w.kind === 'weekly') return true;
      if (w.kind === 'weekly-sonnet') return m.includes('sonnet');
      if (w.kind === 'weekly-opus') return m.includes('opus');
      return false;
    });
  }
  return active.filter((w) => !String(w.kind || '').endsWith('-3p'));
}

function clampPct(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(100, Math.max(0, Math.round(v * 10) / 10));
}

function validResetIso(v) {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t <= 86400_000 * 365) return null;
  return new Date(t).toISOString();
}

const CLAUDE_WINDOW_LABELS = {
  five_hour: ['5h', '5h'],
  seven_day: ['weekly', 'week'],
  seven_day_sonnet: ['weekly-sonnet', 'Sonnet week'],
  seven_day_opus: ['weekly-opus', 'Opus week'],
};

export function parseClaudeUsage(body, checkedAt = new Date().toISOString()) {
  const b = body && typeof body === 'object' ? body : {};
  const windows = [];
  for (const [key, w] of Object.entries(b)) {
    if (!w || typeof w !== 'object') continue;
    const percent = clampPct(w.utilization);
    if (percent === null) continue;
    const [kind, label] = CLAUDE_WINDOW_LABELS[key] || [key.replace(/_/g, '-'), key.replace(/_/g, ' ')];
    windows.push({
      kind,
      label,
      percent: Math.round(percent),
      resetsAt: validResetIso(w.resets_at),
      checkedAt,
      status: 'ok',
    });
  }
  return windows;
}

export function claudePlanLabel(oauth) {
  const sub = String(oauth?.subscriptionType || '').trim();
  if (sub.toLowerCase() === 'max' && String(oauth?.rateLimitTier || '').includes('20x')) return 'Ultra';
  return sub ? sub[0].toUpperCase() + sub.slice(1) : null;
}

export function parseAgyUsage(output, checkedAt = new Date().toISOString()) {
  const text = String(output || '').split('\n[stderr]\n')[0];
  const line = text.split('\n').find((l) => l.trim().startsWith('{'));
  let body;
  try {
    body = JSON.parse(line || text);
  } catch {
    return [];
  }
  const groups = body?.command?.data?.groups;
  if (!Array.isArray(groups)) return [];

  const geminiWindows = [];
  const otherWindows = [];

  for (const g of groups) {
    const isGemini = /gemini/i.test(String(g?.name || ''));
    const buckets = Array.isArray(g?.buckets) ? g.buckets : [];
    for (const b of buckets) {
      const win = b?.window === '5h' ? '5h' : b?.window === 'weekly' ? 'weekly' : null;
      if (!win) continue;
      const resetsAt = validResetIso(b?.reset_time);
      const remaining = Number.isFinite(b?.remaining_fraction)
        ? b.remaining_fraction
        : resetsAt
          ? 0
          : null;
      if (remaining === null) continue;
      const percent = clampPct((1 - remaining) * 100);
      const entry = {
        kind: isGemini ? win : `${win}-3p`,
        label: isGemini
          ? (win === 'weekly' ? 'week' : '5h')
          : `${win === 'weekly' ? 'week' : '5h'} · 3P`,
        percent,
        resetsAt,
        checkedAt,
        status: 'ok',
      };
      if (isGemini) {
        if (!geminiWindows.some((x) => x.kind === entry.kind)) geminiWindows.push(entry);
      } else {
        if (!otherWindows.some((x) => x.kind === entry.kind)) otherWindows.push(entry);
      }
    }
  }

  // Order 5h before week within each group, primary Gemini windows first
  const rank = (w) => (w.kind.startsWith('5h') ? 0 : 1);
  geminiWindows.sort((a, b) => rank(a) - rank(b));
  otherWindows.sort((a, b) => rank(a) - rank(b));
  return [...geminiWindows, ...otherWindows];
}

/**
 * Cached, read-only subscription quota collector for Coding CLIs.
 * Never refreshes OAuth tokens or writes credential files; never exposes token text.
 */
export function createQuotaCollector({
  claudeCredsPath = path.join(os.homedir(), '.claude', '.credentials.json'),
  ttlMs = 5 * 60_000,
  backoffMs = 5 * 60_000,
  timeoutMs = 8_000,
  fetchImpl = fetch,
  execImpl = execFileAsync,
  nowFn = () => Date.now(),
} = {}) {
  const cache = new Map(); // engineId -> { at, backoffUntil, plan, windows, note }
  const inflight = new Map(); // engineId -> Promise

  function makeSignal(callerSignal) {
    const timer = AbortSignal.timeout(timeoutMs);
    if (!callerSignal) return timer;
    return typeof AbortSignal.any === 'function' ? AbortSignal.any([timer, callerSignal]) : timer;
  }

  function runSingleFlight(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = Promise.resolve().then(fn).finally(() => {
      if (inflight.get(key) === p) inflight.delete(key);
    });
    inflight.set(key, p);
    return p;
  }

  function isFresh(engineId, now = nowFn()) {
    const prev = cache.get(engineId);
    if (!prev) return false;
    if (prev.windows.length && now - prev.at < ttlMs) return true;
    if (prev.backoffUntil && now < prev.backoffUntil) return true;
    return false;
  }

  function getCached(engineId) {
    const entry = cache.get(engineId);
    if (!entry) return null;
    return {
      at: entry.at,
      backoffUntil: entry.backoffUntil,
      plan: entry.plan,
      windows: entry.windows,
      note: entry.note,
    };
  }

  function snapshot() {
    const out = {};
    for (const [id, entry] of cache.entries()) {
      out[id] = {
        at: entry.at,
        plan: entry.plan,
        windows: entry.windows,
        note: entry.note,
      };
    }
    return out;
  }

  async function collectClaude(spec, { force = false, signal = null } = {}) {
    const now = nowFn();
    const prev = cache.get('claude');
    if (!force && prev && prev.windows.length && now - prev.at < ttlMs) {
      return { plan: prev.plan, windows: prev.windows, note: prev.note };
    }
    if (!force && prev && prev.backoffUntil && now < prev.backoffUntil) {
      return { plan: prev.plan, windows: prev.windows, note: prev.note || 'Rate-limited; retrying soon' };
    }

    return runSingleFlight('claude', async () => {
      const t = nowFn();
      const curPrev = cache.get('claude');
      if (!fs.existsSync(claudeCredsPath)) {
        return { plan: null, windows: [], note: 'Not signed in' };
      }

      let oauth;
      try {
        oauth = JSON.parse(fs.readFileSync(claudeCredsPath, 'utf8'))?.claudeAiOauth;
      } catch {
        return { plan: curPrev?.plan || null, windows: curPrev?.windows || [], note: 'Credentials unreadable' };
      }

      const token = typeof oauth?.accessToken === 'string' ? oauth.accessToken.trim() : '';
      const plan = claudePlanLabel(oauth);
      if (!token) {
        return { plan, windows: curPrev?.windows || [], note: 'Sign in with claude CLI' };
      }
      const expires = Number(oauth?.expiresAt);
      if (Number.isFinite(expires) && expires <= t + 30_000) {
        return { plan, windows: curPrev?.windows || [], note: 'Session token expired (refreshes on next claude turn)' };
      }

      try {
        const res = await fetchImpl(CLAUDE_USAGE_URL, {
          headers: {
            Authorization: `Bearer ${token}`,
            'anthropic-beta': 'oauth-2025-04-20',
            'User-Agent': CLAUDE_USER_AGENT,
            'Content-Type': 'application/json',
          },
          signal: makeSignal(signal),
        });
        if (res.status === 429) {
          const entry = { at: curPrev?.at || 0, backoffUntil: t + backoffMs, plan: plan || curPrev?.plan || null, windows: curPrev?.windows || [], note: 'Rate-limited; backing off 5m' };
          cache.set('claude', entry);
          return { plan: entry.plan, windows: entry.windows, note: entry.note };
        }
        if (!res.ok) {
          const entry = { at: curPrev?.at || 0, backoffUntil: t + Math.min(backoffMs, 60_000), plan: plan || curPrev?.plan || null, windows: curPrev?.windows || [], note: `Usage endpoint HTTP ${res.status}` };
          cache.set('claude', entry);
          return { plan: entry.plan, windows: entry.windows, note: entry.note };
        }
        const body = await res.json();
        const checkedAt = new Date(t).toISOString();
        const windows = parseClaudeUsage(body, checkedAt);
        const entry = { at: t, backoffUntil: 0, plan, windows, note: null };
        cache.set('claude', entry);
        return { plan, windows, note: null };
      } catch {
        const entry = { at: curPrev?.at || 0, backoffUntil: t + Math.min(backoffMs, 60_000), plan: plan || curPrev?.plan || null, windows: curPrev?.windows || [], note: 'Usage check unavailable' };
        cache.set('claude', entry);
        return { plan: entry.plan, windows: entry.windows, note: entry.note };
      }
    });
  }

  async function collectAgy(spec, { force = false, signal = null } = {}) {
    const now = nowFn();
    const prev = cache.get('agy');
    if (!force && prev && prev.windows.length && now - prev.at < ttlMs) {
      return { plan: prev.plan, windows: prev.windows, note: prev.note };
    }
    if (!force && prev && prev.backoffUntil && now < prev.backoffUntil) {
      return { plan: prev.plan, windows: prev.windows, note: prev.note };
    }

    return runSingleFlight('agy', async () => {
      const t = nowFn();
      const curPrev = cache.get('agy');
      const bin = spec?.resolvedBin || spec?.bin || 'agy';
      try {
        const { stdout } = await execImpl(bin, ['usage', '--output-format', 'json'], {
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
          ...(signal ? { signal } : {}),
          env: { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH || ''}` },
        });
        const checkedAt = new Date(t).toISOString();
        const windows = parseAgyUsage(stdout, checkedAt);
        if (!windows.length) {
          const entry = { at: curPrev?.at || 0, backoffUntil: t + backoffMs, plan: null, windows: curPrev?.windows || [], note: 'No quota groups reported' };
          cache.set('agy', entry);
          return { plan: null, windows: entry.windows, note: entry.note };
        }
        const entry = { at: t, backoffUntil: 0, plan: 'Subscription', windows, note: null };
        cache.set('agy', entry);
        return { plan: entry.plan, windows, note: null };
      } catch {
        const entry = { at: curPrev?.at || 0, backoffUntil: t + backoffMs, plan: curPrev?.plan || null, windows: curPrev?.windows || [], note: 'Usage command unavailable' };
        cache.set('agy', entry);
        return { plan: entry.plan, windows: entry.windows, note: entry.note };
      }
    });
  }

  async function refresh(engines = [], { force = false, signal = null } = {}) {
    const cloud = engines.filter((e) => e.tier !== 'local' && e.enabled !== false);
    await Promise.all(
      cloud.map(async (e) => {
        if (e.id === 'claude') await collectClaude(e, { force, signal });
        else if (e.id === 'agy') await collectAgy(e, { force, signal });
      }),
    );
    return snapshot();
  }

  async function collectAll(engines = [], opts = {}) {
    const cloud = engines.filter((e) => e.tier !== 'local' && e.enabled !== false);
    const clis = await Promise.all(
      cloud.map(async (e) => {
        let q = { plan: 'Subscription', windows: [], note: null };
        if (e.id === 'claude') q = await collectClaude(e, opts);
        else if (e.id === 'agy') q = await collectAgy(e, opts);

        const noteParts = [];
        if (e.cooldownRemainingMs > 0) noteParts.push('Cooling down (rate-limited)');
        if (q.note) noteParts.push(q.note);
        if (e.turnsUsed > 0) noteParts.push(`${e.turnsUsed} turns this session`);

        return {
          id: e.id,
          label: e.label,
          plan: q.plan || 'Subscription',
          note: noteParts.join(' · ') || null,
          installs: [{ where: 'host', version: e.version || (e.ready ? 'installed' : 'missing'), reachable: Boolean(e.ready) }],
          windows: q.windows || [],
        };
      }),
    );
    return { clis };
  }

  return { collectAll, collectClaude, collectAgy, refresh, getCached, snapshot, isFresh };
}
