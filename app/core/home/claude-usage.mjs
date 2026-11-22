import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Claude plan usage for Home, READ-ONLY. It reads the access token Claude Code keeps in ~/.claude/.credentials.json and makes one GET to the
// undocumented usage endpoint (the one ai-usagebar and claudebar use). It NEVER refreshes the token and NEVER writes the credentials file:
// a refresh can rotate the refresh token and log the running Claude Code sessions out. If the access token has expired it makes no call and
// says so; the next time Claude Code runs it refreshes the file itself.
// Only percentages, reset times and the plan name leave this module. The token, the file's contents and response bodies never appear in
// results or error text.
export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
// The endpoint rate-limits hard without a Claude Code style user agent (per ai-usagebar's source). Override with opts.userAgent if it changes.
export const USER_AGENT = 'claude-cli/2.1.281 (external, cli)';
export const defaultCredsPath = () => join(homedir(), '.claude', '.credentials.json');

const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : null);
const win = (w) => (w && typeof w === 'object' && pct(w.utilization) !== null
  ? { pct: pct(w.utilization), resetsAt: typeof w.resets_at === 'string' && !Number.isNaN(Date.parse(w.resets_at)) ? new Date(w.resets_at).toISOString() : null }
  : null);

export function parseUsage(body) { // usage endpoint JSON -> the windows we show; a missing window is null, never an invented 0
  const b = body && typeof body === 'object' ? body : {};
  return { session: win(b.five_hour), weekly: win(b.seven_day), sonnet: win(b.seven_day_sonnet) };
}

// Every window the endpoint reports, as quotas/readers.mjs wants them: five_hour -> '5h', seven_day -> 'weekly', and any other { utilization, resets_at }
// entry (seven_day_sonnet, seven_day_opus, whatever the endpoint adds) as a custom kind named after its key. No utilization number, no window.
const WINDOW_KEYS = { five_hour: ['5h', null], seven_day: ['weekly', null], seven_day_sonnet: ['weekly-sonnet', 'Sonnet week'], seven_day_opus: ['weekly-opus', 'Opus week'] };
export function parseWindows(body) {
  const out = [];
  for (const [key, w] of Object.entries(body && typeof body === 'object' ? body : {})) {
    const p = win(w);
    if (!p) continue;
    const [kind, label] = WINDOW_KEYS[key] ?? [key.replace(/_/g, '-'), key.replace(/_/g, ' ')];
    out.push({ kind, ...(label ? { label } : {}), percent: p.pct, resetsAt: p.resetsAt });
  }
  return out;
}

export function planLabel(oauth) { // credentials still carry the old tier ids: max + 20x is Ultra
  const sub = String(oauth?.subscriptionType ?? '').trim();
  if (sub.toLowerCase() === 'max' && String(oauth?.rateLimitTier ?? '').includes('20x')) return 'Ultra';
  return sub ? sub[0].toUpperCase() + sub.slice(1) : 'Unknown';
}

export function claudeUsageSource({
  credsPath = defaultCredsPath(), fetchImpl = fetch, readCreds = null,
  ttlMs = 5 * 60_000, backoffMs = 5 * 60_000, timeoutMs = 10_000, userAgent = USER_AGENT,
} = {}) {
  let good = null, backoffUntil = 0; // good = { at, plan, session, weekly, sonnet }
  return async ({ now = new Date() } = {}) => {
    const t = now.getTime();
    const out = (problem, fresh = false) => (good
      ? { plan: good.plan, session: good.session, weekly: good.weekly, sonnet: good.sonnet, windows: good.windows, stale: !fresh, ageSeconds: Math.max(0, Math.round((t - good.at) / 1000)), problems: problem ? [problem] : [] }
      : { plan: null, session: null, weekly: null, sonnet: null, windows: [], stale: true, ageSeconds: null, problems: problem ? [problem] : [] });
    if (good && t - good.at < ttlMs) return out(null, true);
    if (t < backoffUntil) return out(`Claude usage: rate limited, next try in ${Math.ceil((backoffUntil - t) / 60_000)}m`);

    let oauth;
    if (!readCreds && !existsSync(credsPath)) return null; // not signed in yet: no meter, and no warning
    try { oauth = JSON.parse(await (readCreds ?? ((f) => readFile(f, 'utf8')))(credsPath))?.claudeAiOauth; } catch { return out('Claude usage: credentials file unreadable'); } // no e.message: a JSON error can quote file text
    const token = typeof oauth?.accessToken === 'string' ? oauth.accessToken.trim() : '';
    if (!token) return out('Claude usage: no access token (run claude once to log in)');
    const expires = Number(oauth.expiresAt);
    if (Number.isFinite(expires) && expires <= t + 30_000) return out('Claude usage: access token expired; it renews the next time Claude Code runs');

    const scrub = (s) => String(s).split(token).join('[token]');
    try {
      const r = await fetchImpl(USAGE_URL, {
        headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': userAgent, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (r.status === 429) { backoffUntil = t + backoffMs; return out('Claude usage: rate limited, backing off 5m'); }
      if (r.status === 401 || r.status === 403) return out('Claude usage: token rejected; it renews the next time Claude Code runs');
      if (!r.ok) return out(`Claude usage: endpoint answered ${r.status}`);
      const body = await r.json(), parsed = parseUsage(body), windows = parseWindows(body);
      if (!windows.length) return out('Claude usage: response had no usage windows');
      good = { at: t, plan: planLabel(oauth), ...parsed, windows };
      return out(null, true);
    } catch (e) { return out(`Claude usage: ${scrub(e?.message || e)}`); }
  };
}
