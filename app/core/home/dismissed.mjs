// Home items the user has dismissed ("needs you" and "pick up where you left off" rows). A small file on the server, not browser storage, so the phone and
// the desktop agree. An item is identified by kind + title + at: when the thing changes (a watch fails again, a session asks again) its `at` moves and
// it comes back on its own. Dismissing only hides the row from Home; it never touches the session, card or note behind it.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_ENTRIES = 300, MAX_AGE_MS = 30 * 86400e3; // old entries are pruned: an item that old is gone from Home anyway
const NEVER = new Set(['memory']); // a pending memory review is real work, never dismissable
const bad = (m) => Object.assign(new Error(m), { status: 400 });

export const dismissKey = (kind, title, at) => JSON.stringify([String(kind), String(title), at == null ? '' : String(at)]);

// Check and normalise a client-supplied { kind, title, at }.
export function parseItem(x) {
  if (!x || typeof x !== 'object') throw bad('say which item to dismiss');
  const { kind, title, at } = x;
  if (typeof kind !== 'string' || !/^[a-z][a-z-]{0,30}$/.test(kind)) throw bad('bad kind');
  if (NEVER.has(kind)) throw bad('that item cannot be dismissed: it is a pending review');
  if (typeof title !== 'string' || !title || title.length > 400) throw bad('bad title');
  if (at != null && (typeof at !== 'string' || at.length > 64)) throw bad('bad time');
  return { kind, title, at: at ?? null };
}

export function createDismissals({ file = null, now = () => Date.now() } = {}) {
  let entries = new Map(); // key -> { kind, title, at, dismissedAt }
  const prune = () => {
    const cutoff = now() - MAX_AGE_MS;
    for (const [k, v] of entries) if (v.dismissedAt < cutoff) entries.delete(k);
    if (entries.size > MAX_ENTRIES) for (const k of [...entries.keys()].slice(0, entries.size - MAX_ENTRIES)) entries.delete(k); // Map keeps insertion order: oldest first
  };
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`; writeFileSync(tmp, JSON.stringify({ v: 1, items: [...entries.values()] }), { mode: 0o600 }); renameSync(tmp, file);
  };
  if (file) {
    try {
      for (const e of JSON.parse(readFileSync(file, 'utf8')).items ?? []) if (e && typeof e.kind === 'string' && typeof e.title === 'string' && Number.isFinite(e.dismissedAt)) entries.set(dismissKey(e.kind, e.title, e.at), { kind: e.kind, title: e.title, at: e.at ?? null, dismissedAt: e.dismissedAt });
    } catch { /* no file yet, or unreadable: start empty rather than fail Home */ }
    prune();
  }
  return {
    has: (kind, title, at) => !NEVER.has(kind) && entries.has(dismissKey(kind, title, at)),
    add(x) { const i = parseItem(x), k = dismissKey(i.kind, i.title, i.at); entries.delete(k); entries.set(k, { ...i, dismissedAt: now() }); prune(); save(); return { ok: true }; },
    remove(x) { const i = parseItem(x); const had = entries.delete(dismissKey(i.kind, i.title, i.at)); if (had) save(); return { ok: true, restored: had }; },
    get size() { return entries.size; },
  };
}
