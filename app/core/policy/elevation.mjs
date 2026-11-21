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
export const MAX_MINUTES = 120;
export const DEFAULT_MINUTES = 30;
export const MINUTE_CHOICES = [15, 30, 60, 120];
export const SCOPES = {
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

// -> { scopes: ['code'] | ['secrets'] | ['code','secrets'], minutes, reason } or throws a 400. `secrets` alone is stored as itself (it implies code).
export function validateGrant(input = {}) {
  const raw = Array.isArray(input.scopes) ? input.scopes : typeof input.scope === 'string' ? [input.scope] : [];
  const scopes = [...new Set(raw)];
  if (!scopes.length) bad('say what to lift: scopes must list "code", "secrets" or both');
  for (const s of scopes) if (!Object.hasOwn(SCOPES, s)) bad(`unknown scope "${String(s).slice(0, 40)}"; use ${Object.keys(SCOPES).join(' or ')}`);
  const minutes = input.minutes === undefined || input.minutes === null ? DEFAULT_MINUTES : input.minutes;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) bad(`minutes must be a whole number from 1 to ${MAX_MINUTES}`);
  if (input.reason !== undefined && input.reason !== null && typeof input.reason !== 'string') bad('reason must be text');
  const reason = (input.reason ?? '').trim().slice(0, 300);
  return { scopes: scopes.includes('secrets') ? ['secrets'] : ['code'], minutes, reason };
}

export function createElevation({ file = null, audit = () => {}, now = () => Date.now(), onChange = () => {} } = {}) {
  let state = null;
  const log = (e) => { try { audit({ at: new Date(now()).toISOString(), tool: 'elevation', ...e }); } catch { /* the audit never blocks a grant or an expiry */ } };
  const persist = () => {
    if (!file) return;
    try {
      if (!state) { rmSync(file, { force: true }); return; }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 }); renameSync(tmp, file);
    } catch (e) { log({ op: 'persist-failed', outcome: String(e.message).slice(0, 200) }); }
  };
  // A saved grant is taken back only when it is well-formed and still in the future.
  if (file && existsSync(file)) {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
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
      by: s?.by ?? null, via: s?.via ?? null, reason: s?.reason ?? '', maxMinutes: MAX_MINUTES, defaultMinutes: DEFAULT_MINUTES, minuteChoices: MINUTE_CHOICES,
      scopeInfo: Object.entries(SCOPES).map(([id, v]) => ({ id, title: v.title, say: v.say })), floor: FLOOR_SAY };
  };
  return {
    status: view,
    tick: () => { live(); },
    // The hot path: policy.mjs calls this for each wall decision.
    active(scope) { const s = live(); return !!s && (s.scopes.includes(scope) || (scope === 'code' && s.scopes.includes('secrets'))); },
    // Replaces any grant that is running (a new end time, possibly different scopes).
    grant(input, { actor = 'owner', via = 'ui' } = {}) {
      const g = validateGrant(input);
      if (typeof actor !== 'string' || !actor.trim()) bad('a grant needs the name of the person who gave it');
      const t = now(); state = { scopes: g.scopes, grantedAt: t, until: t + g.minutes * 60000, by: actor.trim().slice(0, 60), via: String(via).slice(0, 40), reason: g.reason };
      persist(); log({ op: 'grant', actor: state.by, via: state.via, scopes: state.scopes, minutes: g.minutes, until: new Date(state.until).toISOString(), reason: g.reason });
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
