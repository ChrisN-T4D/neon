import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { kindFromSeconds } from '../quotas/windows.mjs';

// Codex (ChatGPT plan) usage for Home, READ-ONLY, same rules as claude-usage.mjs: it reads the access token the Codex CLI keeps in
// ~/.codex/auth.json and makes one GET to the usage endpoint. It NEVER refreshes the token and NEVER writes auth.json (a refresh can
// rotate the refresh token and log the CLI out). Unlike the Claude file, auth.json has no reliable access-token expiry: the id_token's exp
// is only a hint (it is usually much shorter than the access token's life), so an "expired" hint never stops the call; the server decides.
// A 401 then says "expired" if the hint agreed, else "rejected", and the next Codex run renews the file.
// Only percentages, reset times and the plan name leave this module: not the token, not the account id, not file text or response bodies.
// remote: where the login lives in another container (Docker), a function that returns this source's own answer from there (see engines/agent.mjs /usage/codex).
export const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
export const USER_AGENT = 'codex-cli';
export const defaultAuthPath = () => join(homedir(), '.codex', 'auth.json');

const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : null);
const iso = (epochSecs) => (typeof epochSecs === 'number' && Number.isFinite(epochSecs) && epochSecs > 0 ? new Date(epochSecs * 1000).toISOString() : null);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

// Which window is which comes from its length, not its position: some plans send only a weekly window as the primary.
export function parseUsage(body) {
  const rl = body && typeof body === 'object' && body.rate_limit && typeof body.rate_limit === 'object' ? body.rate_limit : {};
  const out = { session: null, weekly: null };
  for (const w of [rl.primary_window, rl.secondary_window]) {
    if (!w || typeof w !== 'object' || pct(w.used_percent) === null) continue;
    const secs = Number(w.limit_window_seconds);
    const slot = Number.isFinite(secs) && secs >= 6 * 86400 ? 'weekly' : 'session';
    if (!out[slot]) out[slot] = { pct: pct(w.used_percent), resetsAt: iso(w.reset_at) };
  }
  return out;
}

// Every window with a usable percent, kind taken from its length (kindFromSeconds); with no length the position decides (first = '5h', second = 'weekly').
export function parseWindows(body) {
  const rl = body && typeof body === 'object' && body.rate_limit && typeof body.rate_limit === 'object' ? body.rate_limit : {};
  const out = [];
  [rl.primary_window, rl.secondary_window].forEach((w, i) => {
    if (!w || typeof w !== 'object' || pct(w.used_percent) === null) return;
    const kind = kindFromSeconds(w.limit_window_seconds) ?? (i === 0 ? '5h' : 'weekly');
    if (!out.some((x) => x.kind === kind)) out.push({ kind, percent: pct(w.used_percent), resetsAt: iso(w.reset_at) });
  });
  return out;
}

export function jwtClaims(jwt) { // payload only, never verified: used for the expiry hint and plan hint, nothing is trusted for security
  try { return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
}

export function codexUsageSource({
  authPath = defaultAuthPath(), fetchImpl = fetch, readAuth = null, remote = null,
  ttlMs = 5 * 60_000, backoffMs = 5 * 60_000, timeoutMs = 10_000, userAgent = USER_AGENT,
} = {}) {
  let good = null, backoffUntil = 0;
  return async ({ now = new Date() } = {}) => {
    const t = now.getTime();
    const out = (problem, fresh = false) => (good
      ? { plan: good.plan, session: good.session, weekly: good.weekly, windows: good.windows, stale: !fresh, ageSeconds: Math.max(0, Math.round((t - good.at) / 1000)), problems: problem ? [problem] : [] }
      : { plan: null, session: null, weekly: null, windows: [], stale: true, ageSeconds: null, problems: problem ? [problem] : [] });
    if (good && t - good.at < ttlMs) return out(null, true);
    if (t < backoffUntil) return out(`Codex usage: rate limited, next try in ${Math.ceil((backoffUntil - t) / 60_000)}m`);

    let tokens;
    if (!readAuth && !existsSync(authPath)) {
      // In Docker, Codex is signed in inside the engines container (its own home volume, so its token never reaches this one): that container runs this same
      // source over its own login and answers with percentages only. `remote` asks it.
      if (!remote) return null; // not signed in here: no meter, and no warning
      try { return await remote(); } catch { return out('Codex usage: the engines container did not answer'); }
    }
    try { tokens = JSON.parse(await (readAuth ?? ((f) => readFile(f, 'utf8')))(authPath))?.tokens; } catch { return out('Codex usage: auth file unreadable'); } // no e.message: a JSON error can quote file text
    const token = typeof tokens?.access_token === 'string' ? tokens.access_token.trim() : '';
    if (!token) return out('Codex usage: no access token (run codex login)');
    const claims = jwtClaims(tokens.id_token);
    const exp = Number.isFinite(Number(claims?.exp)) ? Number(claims.exp) * 1000 : Date.parse(tokens.expires_at ?? '');
    const hintExpired = Number.isFinite(exp) && exp <= t + 30_000; // a hint only: the call is still made
    const accountId = typeof tokens.account_id === 'string' && tokens.account_id ? tokens.account_id : null;

    const scrub = (s) => [token, accountId].filter(Boolean).reduce((acc, secret) => acc.split(secret).join('[redacted]'), String(s));
    try {
      const r = await fetchImpl(USAGE_URL, {
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': userAgent, ...(accountId ? { 'ChatGPT-Account-Id': accountId } : {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (r.status === 429) { backoffUntil = t + backoffMs; return out('Codex usage: rate limited, backing off 5m'); }
      if (r.status === 401 || r.status === 403) return out(hintExpired ? 'Codex usage: access token expired; it renews the next time Codex runs' : 'Codex usage: token rejected; it renews the next time Codex runs');
      if (!r.ok) return out(`Codex usage: endpoint answered ${r.status}`);
      const body = await r.json();
      const parsed = parseUsage(body);
      const windows = parseWindows(body);
      if (!windows.length) return out('Codex usage: response had no usage windows');
      const plan = cap(String(body?.plan_type || claims?.['https://api.openai.com/auth']?.chatgpt_plan_type || '').trim()) || null;
      good = { at: t, plan, ...parsed, windows };
      return out(null, true);
    } catch (e) { return out(`Codex usage: ${scrub(e?.message || e)}`); }
  };
}
