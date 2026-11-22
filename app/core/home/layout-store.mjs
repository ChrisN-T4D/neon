import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Per-device home layout store. Layout is saved server-side so it survives reinstall.
// Each device (identified by a stable device id sent from the client) gets its own layout.
// Falls back to a hash of user + user-agent if no device id is provided.

// Known card ids (must match the client-side registry)
const KNOWN_CARDS = ['k-need', 'k-run', 'k-up', 'k-done', 'k-dev'];

export const DEFAULT_LAYOUT = KNOWN_CARDS.map((id) => ({ id, show: true }));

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

export function createLayoutStore({ dir, knownCards = KNOWN_CARDS } = {}) {
  const layoutsDir = `${dir}/home-layouts`;
  const cardIds = new Set(knownCards);

  // Never let a client-supplied id reach the file system as typed: anything unsafe
  // (../, slashes, dots, empty) is replaced by a hash of the user and that text.
  function layoutFile(user, device) {
    const key = typeof device === 'string' && SAFE_DEVICE.test(device) ? device : hashFallback(user, String(device));
    return `${layoutsDir}/${key}.json`;
  }

  function validateLayout(layout) {
    if (!Array.isArray(layout)) return false;
    return layout.every((l) => l && typeof l.id === 'string' && cardIds.has(l.id) && typeof l.show === 'boolean');
  }

  return {
    get(user, device) {
      if (!device) throw new Error('device id required');
      const file = layoutFile(user, device);
      if (!existsSync(file)) return DEFAULT_LAYOUT;
      try {
        const layout = JSON.parse(readFileSync(file, 'utf8'));
        return validateLayout(layout) ? layout : DEFAULT_LAYOUT;
      } catch {
        return DEFAULT_LAYOUT;
      }
    },
    set(user, device, layout) {
      if (!device) throw new Error('device id required');
      if (!validateLayout(layout)) {
        throw Object.assign(new Error('invalid layout'), { status: 400 });
      }
      const file = layoutFile(user, device);
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(layout, null, 2));
      renameSync(tmp, file);
      return layout;
    },
    reset(user, device) {
      if (!device) throw new Error('device id required');
      rmSync(layoutFile(user, device), { force: true });
      return DEFAULT_LAYOUT;
    },
    knownCards: KNOWN_CARDS
  };
}
