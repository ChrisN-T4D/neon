import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

// Per-device Home layout store. Layout is saved server-side so it survives reinstall.
// Each device (identified by a stable device id sent from the client) gets its own layout.
// Falls back to a hash of user + user-agent if no device id is provided.
//
// A layout is a set of places on the Home screen, each holding one card from the catalog or nothing:
//   { v: 2, places: { need: 'k-need', today: 'k-up', done: null, run: 'k-money', lab: 'k-dev' } }
// A card sits in at most one place. Cards in no place are in the library (the editor offers them).
// Layouts saved before places existed were a list [{ id, show }]; they are still read, and converted:
// each shown card goes to its own default place, a hidden card leaves its place empty.

const CATALOG = JSON.parse(readFileSync(new URL('./cards.json', import.meta.url), 'utf8'));
export const PLACES = Object.freeze([...CATALOG.places]);
export const KNOWN_CARDS = Object.freeze(CATALOG.cards.map((c) => c.id));
const HOME_OF = Object.fromEntries(CATALOG.cards.map((c) => [c.id, c.home]));

export const DEFAULT_LAYOUT = Object.freeze({ v: 2, places: Object.freeze(Object.fromEntries(PLACES.map((p) => [p, CATALOG.cards.find((c) => c.home === p)?.id ?? null]))) });
const fresh = () => ({ v: 2, places: { ...DEFAULT_LAYOUT.places } });

// A device id becomes part of a file name, so it may only be letters, digits, - and _.
export const SAFE_DEVICE = /^[A-Za-z0-9_-]{1,64}$/;

function hashFallback(user, userAgent) {
  const s = `${user}:${userAgent || 'unknown'}`;
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h) + s.charCodeAt(i);
    h |= 0;
  }
  return `ua-${Math.abs(h).toString(36)}`;
}

const isLegacy = (layout, cardIds) => Array.isArray(layout) && layout.every((l) => l && typeof l.id === 'string' && cardIds.has(l.id) && typeof l.show === 'boolean');

// Old list form -> places. Entries the list does not mention keep their default place.
export function fromLegacy(list) {
  const out = fresh();
  for (const l of list) { const home = HOME_OF[l.id]; if (home && out.places[home] === l.id && !l.show) out.places[home] = null; }
  return out;
}

// The one check for a places layout: v 2, only known places, each a known card or null, no card twice.
// Missing places are allowed on input and come back filled with null by normalize().
export function validPlaces(layout, cardIds = new Set(KNOWN_CARDS)) {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout) || layout.v !== 2) return false;
  const places = layout.places;
  if (!places || typeof places !== 'object' || Array.isArray(places)) return false;
  const seen = new Set();
  for (const [place, id] of Object.entries(places)) {
    if (!PLACES.includes(place)) return false;
    if (id === null) continue;
    if (typeof id !== 'string' || !cardIds.has(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

const normalize = (layout) => ({ v: 2, places: Object.fromEntries(PLACES.map((p) => [p, layout.places[p] ?? null])) });

export function createLayoutStore({ dir, knownCards = KNOWN_CARDS } = {}) {
  const layoutsDir = `${dir}/home-layouts`;
  const cardIds = new Set(knownCards);

  // Never let a client-supplied id reach the file system as typed: anything unsafe
  // (../, slashes, dots, empty) is replaced by a hash of the user and that text.
  function userDir(user) {
    return `${layoutsDir}/${createHash('sha256').update(String(user)).digest('hex')}`;
  }
  function layoutFile(user, device) {
    const key = typeof device === 'string' && SAFE_DEVICE.test(device) ? device : hashFallback(user, String(device));
    return `${userDir(user)}/${key}.json`;
  }
  const metaFile = (user, device) => layoutFile(user, device).replace(/\.json$/, '.meta.json');
  function save(user, device, clean, label) {
    const file = layoutFile(user, device);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(clean, null, 2));
    renameSync(tmp, file);
    if (label) {
      const meta = metaFile(user, device), metaTmp = `${meta}.tmp-${process.pid}`;
      writeFileSync(metaTmp, JSON.stringify({ label }));
      renameSync(metaTmp, meta);
    }
  }

  // Either form in, places out; null when it is neither.
  function accept(layout) {
    if (validPlaces(layout, cardIds)) return normalize(layout);
    if (isLegacy(layout, cardIds)) return fromLegacy(layout);
    return null;
  }

  // Flat files predate user scoping. They belonged to the original owner account.
  function migrateLegacy(user) {
    if (user !== 'owner' || !existsSync(layoutsDir)) return;
    for (const name of readdirSync(layoutsDir).filter((n) => /^[A-Za-z0-9_-]{1,64}\.json$/.test(n))) {
      const id = name.slice(0, -5), oldFile = `${layoutsDir}/${name}`;
      if (existsSync(layoutFile(user, id))) { rmSync(oldFile); continue; }
      try {
        const clean = accept(JSON.parse(readFileSync(oldFile, 'utf8')));
        if (clean) {
          save(user, id, clean);
          rmSync(oldFile);
        }
      } catch {}
    }
  }

  return {
    get(user, device) {
      if (!device) throw new Error('device id required');
      migrateLegacy(user);
      const file = layoutFile(user, device);
      if (!existsSync(file)) {
        if (user === 'owner' && SAFE_DEVICE.test(device) && existsSync(`${layoutsDir}/${device}.json`))
          throw new Error('could not read saved layout; it has not been changed');
        return fresh();
      }
      let layout;
      try { layout = accept(JSON.parse(readFileSync(file, 'utf8'))); } catch { layout = null; }
      if (!layout) throw new Error('could not read saved layout; it has not been changed');
      return layout;
    },
    set(user, device, layout, label) {
      if (!device) throw new Error('device id required');
      const clean = accept(layout);
      if (!clean) throw Object.assign(new Error('invalid layout'), { status: 400 });
      save(user, device, clean, label);
      return clean;
    },
    list(user) {
      migrateLegacy(user);
      const folder = userDir(user);
      if (!existsSync(folder)) return [];
      return readdirSync(folder).filter((name) => /^[A-Za-z0-9_-]{1,64}\.json$/.test(name)).map((name) => {
        const id = name.slice(0, -5), file = layoutFile(user, id);
        let label = `Saved device (${id.slice(0, 8)})`;
        try { label = JSON.parse(readFileSync(metaFile(user, id), 'utf8')).label || label; } catch {}
        return { id, label, savedAt: statSync(file).mtime.toISOString(), layout: this.get(user, id) };
      }).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    },
    applyAll(user, currentDevice, layout, label) {
      const clean = accept(layout);
      if (!clean) throw Object.assign(new Error('invalid layout'), { status: 400 });
      const ids = new Set([...this.list(user).map((entry) => entry.id), currentDevice]);
      for (const id of ids) save(user, id, clean, id === currentDevice ? label : null);
      return { written: ids.size };
    },
    reset(user, device) {
      if (!device) throw new Error('device id required');
      rmSync(layoutFile(user, device), { force: true });
      rmSync(metaFile(user, device), { force: true });
      if (user === 'owner' && SAFE_DEVICE.test(device)) rmSync(`${layoutsDir}/${device}.json`, { force: true });
      return fresh();
    },
    knownCards: KNOWN_CARDS,
    places: PLACES
  };
}
