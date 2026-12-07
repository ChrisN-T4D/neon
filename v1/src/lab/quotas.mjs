import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export const CLAUDE_USER_AGENT = 'claude-cli/2.1.281 (external, cli)';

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
} = {}) {
  const cache = new Map(); // engineId -> { at, backoffUntil, plan, windows, note }

  async function collectClaude(spec) {
    const now = Date.now();
    const prev = cache.get('claude');
    if (prev && prev.windows.length && now - prev.at < ttlMs) {
      return { plan: prev.plan, windows: prev.windows, note: prev.note };
    }
    if (prev && prev.backoffUntil && now < prev.backoffUntil) {
      return { plan: prev.plan, windows: prev.windows, note: 'Rate-limited; retrying soon' };
    }

    if (!fs.existsSync(claudeCredsPath)) {
      return { plan: null, windows: [], note: 'Not signed in' };
    }

    let oauth;
    try {
      oauth = JSON.parse(fs.readFileSync(claudeCredsPath, 'utf8'))?.claudeAiOauth;
    } catch {
      return { plan: prev?.plan || null, windows: prev?.windows || [], note: 'Credentials unreadable' };
    }

    const token = typeof oauth?.accessToken === 'string' ? oauth.accessToken.trim() : '';
    const plan = claudePlanLabel(oauth);
    if (!token) {
      return { plan, windows: prev?.windows || [], note: 'Sign in with claude CLI' };
    }
    const expires = Number(oauth?.expiresAt);
    if (Number.isFinite(expires) && expires <= now + 30_000) {
      return { plan, windows: prev?.windows || [], note: 'Session token expired (refreshes on next claude turn)' };
    }

    try {
      const res = await fetchImpl(CLAUDE_USAGE_URL, {
        headers: {
          Authorization: `Bearer ${token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': CLAUDE_USER_AGENT,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429) {
        const entry = { at: prev?.at || 0, backoffUntil: now + backoffMs, plan: plan || prev?.plan || null, windows: prev?.windows || [], note: 'Rate-limited; backing off 5m' };
        cache.set('claude', entry);
        return { plan: entry.plan, windows: entry.windows, note: entry.note };
      }
      if (!res.ok) {
        return { plan: plan || prev?.plan || null, windows: prev?.windows || [], note: `Usage endpoint HTTP ${res.status}` };
      }
      const body = await res.json();
      const checkedAt = new Date(now).toISOString();
      const windows = parseClaudeUsage(body, checkedAt);
      const entry = { at: now, backoffUntil: 0, plan, windows, note: null };
      cache.set('claude', entry);
      return { plan, windows, note: null };
    } catch {
      return { plan: plan || prev?.plan || null, windows: prev?.windows || [], note: 'Usage check unavailable' };
    }
  }

  async function collectAgy(spec) {
    const now = Date.now();
    const prev = cache.get('agy');
    if (prev && prev.windows.length && now - prev.at < ttlMs) {
      return { plan: prev.plan, windows: prev.windows, note: prev.note };
    }
    if (prev && prev.backoffUntil && now < prev.backoffUntil) {
      return { plan: prev.plan, windows: prev.windows, note: prev.note };
    }

    const bin = spec?.resolvedBin || spec?.bin || 'agy';
    try {
      const { stdout } = await execImpl(bin, ['usage', '--output-format', 'json'], {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, PATH: `${path.join(os.homedir(), '.local', 'bin')}:${process.env.PATH || ''}` },
      });
      const checkedAt = new Date(now).toISOString();
      const windows = parseAgyUsage(stdout, checkedAt);
      if (!windows.length) {
        cache.set('agy', { at: prev?.at || 0, backoffUntil: now + backoffMs, plan: null, windows: prev?.windows || [], note: 'No quota groups reported' });
        return { plan: null, windows: prev?.windows || [], note: 'No quota groups reported' };
      }
      const entry = { at: now, backoffUntil: 0, plan: 'Subscription', windows, note: null };
      cache.set('agy', entry);
      return { plan: entry.plan, windows, note: null };
    } catch {
      const entry = { at: prev?.at || 0, backoffUntil: now + backoffMs, plan: prev?.plan || null, windows: prev?.windows || [], note: 'Usage command unavailable' };
      cache.set('agy', entry);
      return { plan: entry.plan, windows: entry.windows, note: entry.note };
    }
  }

  async function collectAll(engines = []) {
    const cloud = engines.filter((e) => e.tier !== 'local' && e.enabled !== false);
    const clis = await Promise.all(
      cloud.map(async (e) => {
        let q = { plan: 'Subscription', windows: [], note: null };
        if (e.id === 'claude') q = await collectClaude(e);
        else if (e.id === 'agy') q = await collectAgy(e);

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

  return { collectAll, collectClaude, collectAgy };
}
