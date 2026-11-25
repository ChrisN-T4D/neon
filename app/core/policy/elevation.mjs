import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Timed admin elevation ("break glass"). The user can lift some of the gateway's walls for a fixed number of minutes, for work like editing the shell's own code or
// reading a tool result that was saved under ~/.claude. The grant is a single record: which scopes, until when, who granted it. Nothing here widens a wall by
// itself; gateway/policy.mjs asks `active(scope)` at the moment of each decision and applies the lifts listed there (and the floor it never lifts).
//
// Who can grant: only the user. The routes (session/server.mjs, signed-in person only) and the approval card (an assistant may ASK with request_elevation, but only
// their tap on the card runs `grant`) are the two doors; no tool an assistant can call grants anything. An assistant may END a grant early (that only narrows).
// The record is kept in memory and in a file in the shell's config folder (mode 600), which the elevation never lifts the wall on, so a restart in the middle of
// a session keeps the grant until its end time, and an assistant cannot extend it by writing the file. An expired or unreadable file is ignored.
//
// `secrets` includes `code`: whoever may read the secret files may also edit the code.
// `unattended` (ported from the old shell, 2026-11-21) is the one grant with a DEADLINE instead of minutes (up to 24 hours): the user goes away and the assistant keeps
// working. It stands alone, needs a reason, implies `code` only (never `secrets`), and only the signed-in owner can start it (route + admin code); no card, tool or
// assistant can. What it lifts is decided where it is used: the gateway's run_command (the workspace container only) and write_file (gateway/tools/devices.mjs).
export const MAX_MINUTES = 120;
export const MAX_UNATTENDED_MINUTES = 24 * 60;
export const DEFAULT_MINUTES = 30;
export const MINUTE_CHOICES = [15, 30, 60, 120];
export const SCOPES = {
  unattended: {
    title: 'Unattended work',
    say: 'Code and logs access, plus commands in Neon\'s workspace container and file writes without individual cards until your deadline (up to 24 hours). Commands run only in the workspace container, which holds none of Neon\'s secrets. Commands on other devices, deployments, credential-backed changes, and tools marked always-ask still need approval. Requires an explicit deadline and a reason; only you can start it, in Admin.',
  },
  code: {
    title: 'Code and logs',
    say: 'Edit the shell, workbench and lab code directly (no card for each write; every write keeps a backup and an undo id), open source files whose names only look secret (like token-store.mjs), and read Claude Code tool results and transcripts under ~/.claude/projects.',
  },
  secrets: {
    title: 'Secrets',
    say: 'Everything in Code and logs, plus read and write secret files and folders (.env files, token files, ~/.claude, ~/.codex, cloud CLI configs). Token-looking values in anything it reads are still masked, so an edit can overwrite a masked value: it keeps a backup. It also opens ONE file in the shell\'s config folder, credentials.json (the list of commands each credential may run), which read_file then shows unmasked so it can be edited safely.',
  },
};
export const FLOOR_SAY = 'Never lifted, whatever is granted: the shell\'s own config folder (its tokens, rules, soul and this grant; the one exception is credentials.json, which a Secrets grant opens), SSH and GPG keys, password vaults, and the Claude, Codex and OpenCode sign-in files. Student data keeps its own per-call card.';

const bad = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

// Normalize either a duration or an absolute deadline -> { scopes, reason, minutes | until } or throws a 400. `secrets` alone is stored as itself (it implies code).
// Unattended grants stand alone, need an explicit `until` (ISO date-time with a UTC offset, in the future, within 24 h) and a reason, and imply code access only.
export function validateGrant(input = {}, { now = Date.now() } = {}) {
  const raw = Array.isArray(input.scopes) ? input.scopes : typeof input.scope === 'string' ? [input.scope] : [];
  const scopes = [...new Set(raw)];
  if (!scopes.length) bad('say what to lift: scopes must list code, secrets or unattended');
  for (const s of scopes) if (!Object.hasOwn(SCOPES, s)) bad(`unknown scope "${String(s).slice(0, 40)}"; use ${Object.keys(SCOPES).join(' or ')}`);
  const unattended = scopes.includes('unattended');
  if (unattended && scopes.length !== 1) bad('unattended must be granted on its own');
  if (unattended && input.until == null) bad('unattended work needs an explicit until deadline');
  if (input.until != null && input.minutes != null) bad('give until or minutes, not both');
  let until;
  if (input.until != null) {
    if (typeof input.until !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(input.until)) bad('until must be an ISO date and time with a timezone offset');
    if (!Number.isFinite(Date.parse(`${input.until.slice(0, 10)}T00:00:00Z`)) || new Date(`${input.until.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== input.until.slice(0, 10) || Number(input.until.slice(11, 13)) > 23) bad('until must name a valid date and time');
    until = Date.parse(input.until);
    const limit = unattended ? MAX_UNATTENDED_MINUTES : MAX_MINUTES;
    if (!Number.isFinite(until) || until <= now || until - now > limit * 60000) bad(`until must be in the future and within ${limit} minutes`);
  }
  const minutes = input.minutes === undefined || input.minutes === null ? DEFAULT_MINUTES : input.minutes;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) bad(`minutes must be a whole number from 1 to ${MAX_MINUTES}`);
  if (input.reason !== undefined && input.reason !== null && typeof input.reason !== 'string') bad('reason must be text');
  const reason = (input.reason ?? '').trim().slice(0, 300);
  if (unattended && !reason) bad('say what unattended work is authorized: reason is required');
  return { ...(until === undefined ? { minutes } : { until: new Date(until).toISOString() }), scopes: unattended ? ['unattended'] : scopes.includes('secrets') ? ['secrets'] : ['code'], reason };
}

// The zone the Admin dialog shows deadlines in: the same one the rest of Neon uses (NEON_TZ, then TZ), UTC when neither is a real zone.
const zoneName = () => { const z = process.env.NEON_TZ || process.env.TZ || 'UTC'; try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return z; } catch { return 'UTC'; } };

export function createElevation({ file = null, audit = () => {}, now = () => Date.now(), onChange = () => {} } = {}) {
  let state = null;
  const log = (e) => { try { audit({ at: new Date(now()).toISOString(), tool: 'elevation', ...e }); } catch { /* the audit never blocks a grant or an expiry */ } };
  const persist = (required = false) => {
    if (!file) return;
    try {
      if (!state) { rmSync(file, { force: true }); return; }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 }); renameSync(tmp, file);
    } catch (e) { log({ op: 'persist-failed', outcome: String(e.message).slice(0, 200) }); if (required) throw Object.assign(new Error('Could not save authorization; no new grant was started'), { status: 500 }); }
  };
  // A saved grant is taken back only when it is well-formed and still in the future.
  if (file && existsSync(file)) {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      if (j?.scopes?.includes?.('unattended')) { // a saved unattended grant is taken back only if it still passes the rules it was made under
        if (!['ui', 'admin code'].includes(j.via) || !Number.isFinite(j.grantedAt)) throw new Error('invalid unattended grant');
        validateGrant({ scopes: j.scopes, until: new Date(j.until).toISOString(), reason: j.reason }, { now: j.grantedAt });
      }
      if (j && Array.isArray(j.scopes) && j.scopes.length && j.scopes.every((s) => Object.hasOwn(SCOPES, s)) && Number.isFinite(j.until) && j.until > now()) { state = { scopes: j.scopes, grantedAt: Number(j.grantedAt) || now(), until: j.until, by: String(j.by ?? 'owner').slice(0, 60), via: String(j.via ?? 'ui').slice(0, 40), reason: String(j.reason ?? '').slice(0, 300) }; log({ op: 'resume', scopes: state.scopes, until: new Date(state.until).toISOString() }); }
      else rmSync(file, { force: true });
    } catch { /* an unreadable file is the same as no grant */ }
  }
  // Called on every check, so a grant ends at its time even if nothing else is running.
  const live = () => {
    if (state && now() >= state.until) { const s = state; state = null; persist(); log({ op: 'expire', scopes: s.scopes, by: s.by }); try { onChange(); } catch { /* listeners never break a check */ } }
    return state;
  };
  const view = () => {
    const s = live();
    return { active: !!s, scopes: s?.scopes ?? [], grantedAt: s ? new Date(s.grantedAt).toISOString() : null, until: s ? new Date(s.until).toISOString() : null, remainingMs: s ? Math.max(0, s.until - now()) : 0,
      by: s?.by ?? null, via: s?.via ?? null, reason: s?.reason ?? '', maxMinutes: MAX_MINUTES, unattendedMaxMinutes: MAX_UNATTENDED_MINUTES, timeZone: zoneName(), defaultMinutes: DEFAULT_MINUTES, minuteChoices: MINUTE_CHOICES,
      scopeInfo: Object.entries(SCOPES).map(([id, v]) => ({ id, title: v.title, say: v.say })), floor: FLOOR_SAY };
  };
  return {
    status: view,
    validate: (input) => validateGrant(input, { now: now() }),
    tick: () => { live(); },
    // The hot path: policy.mjs calls this for each wall decision.
    active(scope) { const s = live(); return !!s && (s.scopes.includes(scope) || (scope === 'code' && (s.scopes.includes('secrets') || s.scopes.includes('unattended')))); },
    // Replaces any grant that is running (a new end time, possibly different scopes).
    grant(input, { actor = 'owner', via = 'ui' } = {}) {
      const g = validateGrant(input, { now: now() });
      if (g.scopes.includes('unattended') && !['ui', 'admin code'].includes(via)) bad('start unattended work yourself in Admin', 403);
      if (typeof actor !== 'string' || !actor.trim()) bad('a grant needs the name of the person who gave it');
      const previous = state;
      const t = now(); state = { scopes: g.scopes, grantedAt: t, until: g.until ? Date.parse(g.until) : t + g.minutes * 60000, by: actor.trim().slice(0, 60), via: String(via).slice(0, 40), reason: g.reason };
      try { persist(true); } catch (e) { state = previous; throw e; }
      log({ op: 'grant', actor: state.by, via: state.via, scopes: state.scopes, minutes: (state.until - t) / 60000, until: new Date(state.until).toISOString(), reason: g.reason });
      try { onChange(); } catch { /* ignore */ }
      return view();
    },
    // Ending early only narrows, so an assistant may do it too.
    revoke({ actor = 'owner', via = 'ui' } = {}) {
      if (live()) { const s = state; state = null; persist(); log({ op: 'revoke', actor: String(actor).slice(0, 60), via: String(via).slice(0, 40), scopes: s.scopes }); try { onChange(); } catch { /* ignore */ } }
      return view();
    },
  };
}
