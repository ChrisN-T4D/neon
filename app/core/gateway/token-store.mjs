// The token store: where the user pastes a token ONCE (Settings > Tokens) so an assistant can USE it without ever reading it.
//
// It sits behind the credential broker (gateway/credentials.mjs): a registry entry whose source is `store:NAME` (for example { "TOKEN": "store:railway" })
// is resolved here, put in the environment of one allow-listed command or in one API call's Authorization header, and scrubbed from whatever comes back.
// Nothing else reads this file.
//
//   file = { version: 1, tokens: { "railway": { value, description, updatedAt } } }   (~/.config/neon/saved-tokens.json, mode 600)
//   (not tokens.json: that is the shell's own map of bearer token -> who it is, a different file with a different shape)
//
// Write-only by design: view() lists names, descriptions, dates and what uses each token, never a value or any part of one (no "last 4"). The folder is in
// the secret wall (wall-lists.mjs: .config/neon), so no assistant can read the file through the gateway, and the routes that save it
// (session/server.mjs, /settings/tokens) refuse every token that is not the signed-in person's. The audit log records the name, the length and who, never the value.
// A file that is group- or world-readable is not used (like credentials.json) until it is chmod 600; a file that cannot be parsed is reported and never overwritten.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const TOKEN_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/; // same shape as a credential name, so `store:NAME` and the registry agree
export const VALUE_MIN = 8, VALUE_MAX = 4096, DESC_MAX = 200;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

export function createTokenStore({ file, audit = () => {}, now = () => new Date() } = {}) {
  let cache = null; // { sig, value }
  const sig = () => { try { const s = statSync(file); return `${s.mtimeMs}:${s.size}:${s.mode}`; } catch { return '-'; } };
  const log = (e) => { try { audit({ at: now().toISOString(), tool: 'tokens', ...e }); } catch { /* auditing never blocks a save */ } };

  // -> { tokens: { name: { value, description, updatedAt } }, problem, loose, unreadable }
  function load() {
    const empty = { tokens: Object.create(null), problem: null, loose: false, unreadable: false };
    if (!file || !existsSync(file)) return empty;
    const st = statSync(file); let raw;
    try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { ...empty, unreadable: true, problem: `${file} is not valid JSON (${e.message}). No token is used, and nothing is saved until you fix or remove the file.` }; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.tokens !== 'object' || raw.tokens === null || Array.isArray(raw.tokens)) return { ...empty, unreadable: true, problem: `${file} does not look like a token file (it needs { "version": 1, "tokens": { ... } }). No token is used, and nothing is saved until you fix or remove it.` };
    const tokens = Object.create(null), skipped = [];
    for (const [name, t] of Object.entries(raw.tokens)) {
      if (TOKEN_NAME.test(name) && t && typeof t.value === 'string' && t.value) tokens[name] = { value: t.value, description: typeof t.description === 'string' ? t.description.slice(0, DESC_MAX) : '', updatedAt: typeof t.updatedAt === 'string' ? t.updatedAt : null };
      else skipped.push(name);
    }
    const loose = (st.mode & 0o077) !== 0;
    return { tokens, loose, unreadable: false, problem: loose ? `${file} can be read by other users, so no token is used until it is chmod 600 (saving a token here fixes that).` : skipped.length ? `Ignored ${skipped.length} unusable entr${skipped.length === 1 ? 'y' : 'ies'} in the token file: ${skipped.slice(0, 5).join(', ')}.` : null };
  }
  const read = () => { const s = sig(); if (cache?.sig !== s) cache = { sig: s, value: load() }; return cache.value; };

  function writeFileAtomic(tokens) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, tokens }, null, 2)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file);
    cache = null;
  }
  const plain = (r) => { const o = {}; for (const [k, v] of Object.entries(r.tokens)) o[k] = v; return o; };

  return {
    // For the credential broker only: the value, or null when it is missing, empty or the file is not usable.
    get(name) { const r = read(); return !r.loose && TOKEN_NAME.test(String(name)) && own(r.tokens, name) ? r.tokens[name].value : null; },
    has(name) { return this.get(name) !== null; },

    // What Settings draws. `wanted` is { tokenName: [credential names that use it] } from the broker's registry. Never a value.
    view(wanted = {}) {
      const r = read(), names = new Set([...Object.keys(r.tokens), ...Object.keys(wanted)]);
      const tokens = [...names].sort().map((name) => {
        const t = own(r.tokens, name) ? r.tokens[name] : null;
        return { name, set: !!t && !r.loose, description: t?.description ?? '', updatedAt: t?.updatedAt ?? null, usedBy: own(wanted, name) ? [...wanted[name]].sort() : [] };
      }).sort((a, b) => Number(a.set) - Number(b.set) || a.name.localeCompare(b.name)); // missing ones first: those are the to-do list
      return { problem: r.problem, tokens, limits: { valueMin: VALUE_MIN, valueMax: VALUE_MAX, descriptionMax: DESC_MAX } };
    },

    // Saves (or replaces) one token. `description` undefined keeps the old one.
    save(name, value, description, actor = 'owner') {
      if (!file) throw bad('this store is read-only', 500);
      if (typeof name !== 'string' || !TOKEN_NAME.test(name)) throw bad('The name must be lowercase letters, digits and hyphens, 1 to 40 characters, starting with a letter or digit.');
      if (typeof value !== 'string') throw bad('Paste the token value.');
      const v = value.trim();
      if (v.length < VALUE_MIN) throw bad(`That is too short to be a token (at least ${VALUE_MIN} characters).`);
      if (v.length > VALUE_MAX) throw bad(`That is too long (at most ${VALUE_MAX} characters).`);
      if (/[\u0000-\u001f\u007f]/.test(v)) throw bad('A token is one line of text: remove any line breaks or control characters.');
      if (description !== undefined && description !== null && typeof description !== 'string') throw bad('The description must be text.');
      const r = load();
      if (r.unreadable) throw bad(r.problem, 409); // never overwrite a file we could not read: it may hold tokens
      const tokens = plain(r), prev = own(tokens, name) ? tokens[name] : null;
      const desc = description === undefined || description === null ? (prev?.description ?? '') : description.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, DESC_MAX);
      tokens[name] = { value: v, description: desc, updatedAt: now().toISOString() };
      writeFileAtomic(tokens);
      log({ op: prev ? 'replace' : 'add', actor, name, chars: v.length });
      return this.view();
    },

    remove(name, actor = 'owner') {
      if (typeof name !== 'string' || !TOKEN_NAME.test(name)) throw bad('That is not a token name.');
      const r = load();
      if (r.unreadable) throw bad(r.problem, 409);
      const tokens = plain(r); if (!own(tokens, name)) throw bad(`There is no saved token "${name}".`, 404);
      delete tokens[name]; writeFileAtomic(tokens);
      log({ op: 'remove', actor, name });
      return this.view();
    },
  };
}
