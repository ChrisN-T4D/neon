import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

// The admin authorization code ("command authorization"): a passphrase the user chooses. Once one is set, a timed admin elevation starts ONLY when the right code is
// given: in the Admin dialog, or with `/authorize ...` typed into the main Neon chat. The approval-card path is switched off (a card is one tap; the code is the point).
//
// What keeps the code private:
//  * The shell catches `/authorize ...` in POST /chat/send BEFORE any engine, transcript or archive sees the message (session/server.mjs), and the assistants are told they
//    never see or handle it. It is not accepted in a Writing document chat or from any non-UI token, and it is never forwarded.
//  * Only a salted scrypt hash is stored, in the shell's own config folder (mode 600), which no elevation and no assistant tool can touch (policy.mjs FLOOR).
//  * Wrong tries are counted and persisted: 5 in a row lock it for 15 minutes, and each further lock doubles (up to 4 hours). A right code clears the count.
//  * Fail closed: if the file exists but cannot be read, a code is still REQUIRED and nothing will match; the user repairs it with `node bin/admin-code.mjs set|clear`.
//  * The code is set and cleared only by that command on neon, never through the web or a chat.
// The code is compared after normalising (case, runs of spaces, typographic forms), so a spoken-style phrase is forgiving to type. Attempts are audited WITHOUT the text.
export const CODE_MIN = 10, CODE_MAX = 200, MAX_FAILS = 5, LOCK_MS = 15 * 60000, MAX_LOCK_MS = 4 * 3600000;
const KDF = { N: 16384, r: 8, p: 1 };

export const normalizeCode = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

// -> [] when the code is acceptable, else the reasons it is not.
export function checkNewCode(raw) {
  const n = normalizeCode(raw), errors = [];
  if (/[\u0000-\u001f\u007f]/.test(String(raw ?? '').replace(/[\t\n\r]/g, ' '))) errors.push('The code cannot contain control characters.');
  if (n.length < CODE_MIN) errors.push(`The code is too short (at least ${CODE_MIN} characters). A phrase of several words is easy to remember and hard to guess.`);
  if (n.length > CODE_MAX) errors.push(`The code is too long (at most ${CODE_MAX} characters).`);
  if (n && new Set(n.replace(/ /g, '')).size < 4) errors.push('The code needs at least 4 different characters.');
  if (/^\/authorize\b/.test(n)) errors.push('Give just the code, without "/authorize".');
  return errors;
}

// `/authorize [minutes=30] [scope=code|secrets] <the code, as many words as it has>` -> { minutes, scope, code } | null when it is not that command.
// Options are written as name=value and come first, so a code that starts with a number or the word "code" is never mistaken for one.
export function parseAuthorize(text) {
  const m = /^\s*\/authorize(?:\s+([\s\S]*))?$/i.exec(String(text ?? ''));
  if (!m) return null;
  let rest = (m[1] ?? '').trim(), minutes = null, scope = 'code', bad = null;
  for (;;) {
    const t = /^(\S+)(?:\s+([\s\S]*))?$/.exec(rest); if (!t) break;
    const mm = /^(?:minutes|min|m)=(\d+)$/i.exec(t[1]), sc = /^scope=(code|secrets)$/i.exec(t[1]);
    if (mm) { minutes = Number(mm[1]); rest = (t[2] ?? '').trim(); } else if (sc) { scope = sc[1].toLowerCase(); rest = (t[2] ?? '').trim(); } else if (/^(?:minutes|min|m|scope)=/i.test(t[1])) { bad = `I could not read "${t[1].replace(/=.*/, '=…')}". Use minutes=30 and/or scope=code or scope=secrets.`; break; } else break;
  }
  return { minutes, scope, code: rest, ...(bad ? { error: bad } : {}) };
}

export function createAdminCode({ file = null, now = () => Date.now(), audit = () => {} } = {}) {
  const log = (e) => { try { audit({ at: new Date(now()).toISOString(), tool: 'admin-code', ...e }); } catch { /* the audit never blocks a check */ } };
  // -> the record, null when there is no code, or { corrupt: true } when a file is there but unusable (a code is still required). Read fresh every time: the file is a few
  // hundred bytes, and a cache keyed on the modification time can serve a stale record after a rewrite in the same clock tick (a cleared or replaced code must take effect at once).
  const read = () => {
    if (!file || !existsSync(file)) return null;
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      const ok = j && j.v === 1 && typeof j.salt === 'string' && /^[0-9a-f]{32}$/.test(j.salt) && typeof j.hash === 'string' && /^[0-9a-f]{64}$/.test(j.hash) && [j.N, j.r, j.p].every(Number.isInteger);
      return ok ? j : { corrupt: true };
    } catch { return { corrupt: true }; }
  };
  const save = (rec) => {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify(rec)}\n`, { mode: 0o600 }); renameSync(tmp, file);
    } catch (e) { log({ op: 'persist-failed', outcome: String(e.message).slice(0, 200) }); }
  };
  const hash = (n, salt, p = KDF) => scryptSync(n, salt, 32, { N: p.N, r: p.r, p: p.p });
  const waitText = (s) => { const m = Math.max(1, Math.ceil(s / 60)); return m >= 120 ? `${Math.ceil(m / 60)} hours` : m === 1 ? '1 minute' : `${m} minutes`; };

  return {
    isSet: () => !!read(),
    // Safe to show anywhere: no hash, no salt, no counts of what was tried.
    view() { const r = read(); const t = now(); return { set: !!r, locked: !!(r && r.lockedUntil > t), retryInSec: r && r.lockedUntil > t ? Math.ceil((r.lockedUntil - t) / 1000) : 0 }; },
    // The user's own command on neon only (bin/admin-code.mjs). Throws an Error whose .errors lists what is wrong with a code that is not acceptable.
    set(code) {
      const errors = checkNewCode(code); if (errors.length) throw Object.assign(new Error(errors.join(' ')), { errors });
      if (!file) throw new Error('no file to keep the code in');
      const salt = randomBytes(16); const rec = { v: 1, kdf: 'scrypt', ...KDF, salt: salt.toString('hex'), hash: hash(normalizeCode(code), salt).toString('hex'), setAt: new Date(now()).toISOString(), fails: 0, strikes: 0, lockedUntil: 0 };
      save(rec); log({ op: 'set' }); return this.view();
    },
    clear() { if (file && existsSync(file)) { rmSync(file, { force: true }); log({ op: 'clear' }); } return this.view(); },
    // -> { ok: true } | { ok: false, reason: 'not-set' | 'wrong' | 'locked' | 'corrupt', triesLeft, retryInSec }. The text tried is never logged.
    verify(code) {
      const rec = read(); if (!rec) return { ok: false, reason: 'not-set', triesLeft: 0, retryInSec: 0 };
      if (rec.corrupt) { log({ op: 'refused-corrupt-file' }); return { ok: false, reason: 'corrupt', triesLeft: 0, retryInSec: 0 }; } // fail closed: nothing matches until the user repairs it
      const t = now();
      if (rec.lockedUntil > t) { log({ op: 'refused-while-locked' }); return { ok: false, reason: 'locked', triesLeft: 0, retryInSec: Math.ceil((rec.lockedUntil - t) / 1000) }; }
      const n = normalizeCode(code); let good = false;
      if (n && n.length <= CODE_MAX) { try { good = timingSafeEqual(hash(n, Buffer.from(rec.salt, 'hex'), rec), Buffer.from(rec.hash, 'hex')); } catch { good = false; } }
      if (good) { if (rec.fails || rec.strikes || rec.lockedUntil) save({ ...rec, fails: 0, strikes: 0, lockedUntil: 0 }); log({ op: 'accepted' }); return { ok: true }; }
      const next = { ...rec, fails: (rec.fails || 0) + 1, strikes: rec.strikes || 0, lockedUntil: 0 }; let locked = false;
      if (next.fails >= MAX_FAILS) { next.strikes += 1; next.lockedUntil = t + Math.min(LOCK_MS * 2 ** (next.strikes - 1), MAX_LOCK_MS); next.fails = 0; locked = true; }
      save(next);
      log({ op: locked ? 'locked' : 'rejected', triesLeft: locked ? 0 : MAX_FAILS - next.fails });
      return { ok: false, reason: locked ? 'locked' : 'wrong', triesLeft: locked ? 0 : MAX_FAILS - next.fails, retryInSec: locked ? Math.ceil((next.lockedUntil - t) / 1000) : 0 };
    },
    // The sentence the user sees for a refusal.
    denyText(v) {
      if (v.reason === 'not-set') return 'No admin code is set. Set one on neon with: node bin/admin-code.mjs set';
      if (v.reason === 'corrupt') return 'The admin code file is damaged, so no code can match. Repair it on neon with: node bin/admin-code.mjs set (or clear).';
      if (v.reason === 'locked') return `Too many wrong codes. Locked for ${waitText(v.retryInSec)}.`;
      return `That code was not accepted. ${v.triesLeft} ${v.triesLeft === 1 ? 'try' : 'tries'} left before a ${waitText(LOCK_MS / 1000)} lock.`;
    },
  };
}
