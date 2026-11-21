// Pairing a device with a one-time code. The signed-in owner makes a code in Settings > Devices; the device's agent sends it once
// (POST /node/pair, the only device route that needs no token) and gets its own long token back. Neon keeps only hashes: of the
// code while it waits, of the token afterwards (devices/hub.mjs NodeRegistry).
//
// The route is reachable by anyone who can reach Neon, so a code is: 8 random digits, valid for 10 minutes, good for one device,
// and gone after 5 wrong guesses against it. Wrong codes in general are also rate limited (20 per 10 minutes for the whole server),
// so guessing is hopeless: at most 20 tries against 10^8 codes per window.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const PLATFORMS = ['linux', 'windows', 'macos', 'android'];

export function createPairing({ registry, now = () => Date.now(), ttlMs = 10 * 60 * 1000, maxTriesPerCode = 5, failWindowMs = 10 * 60 * 1000, maxFailsPerWindow = 20, reserved = [] } = {}) {
  const pending = new Map(); // codeHash -> { name, platform, expiresAt, tries }
  let fails = []; // times of recent wrong codes, server-wide
  const sweep = () => { const t = now(); for (const [h, p] of pending) if (p.expiresAt <= t || p.tries >= maxTriesPerCode) pending.delete(h); fails = fails.filter((x) => t - x < failWindowMs); };
  const fail = (msg) => { fails.push(now()); throw Object.assign(new Error(msg), { status: 403 }); };

  return {
    // The owner starts a pairing for a named device. Returns the code once; it is never stored or shown again.
    create({ name, platform = 'linux' } = {}) {
      sweep();
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw Object.assign(new Error('device name: lowercase letters, digits and hyphens, up to 31'), { status: 400 });
      if (reserved.includes(name)) throw Object.assign(new Error(`'${name}' is one of Neon's own containers`), { status: 400 });
      if (!PLATFORMS.includes(platform)) throw Object.assign(new Error(`platform: one of ${PLATFORMS.join(', ')}`), { status: 400 });
      if (registry.list().some((n) => n.id === name)) throw Object.assign(new Error(`a device called '${name}' is already paired (remove it first to pair it again)`), { status: 409 });
      for (const [h, p] of pending) if (p.name === name) pending.delete(h); // a new code for the same name replaces the old one
      let code; do code = String(randomInt(0, 1e8)).padStart(8, '0'); while (pending.has(sha(code)));
      const expiresAt = now() + ttlMs;
      pending.set(sha(code), { name, platform, expiresAt, tries: 0 });
      return { name, platform, code, expiresAt: new Date(expiresAt).toISOString() };
    },
    // The device redeems the code. Returns { id, token } exactly once; the agent stores the token, Neon only its hash.
    redeem({ code, hostname = null, version = null } = {}) {
      sweep();
      if (fails.length >= maxFailsPerWindow) throw Object.assign(new Error('too many wrong pairing codes; wait ten minutes'), { status: 429 });
      if (typeof code !== 'string' || !/^\d{8}$/.test(code.replace(/[\s-]/g, ''))) fail('that is not a pairing code (8 digits)');
      const h = sha(code.replace(/[\s-]/g, ''));
      let hit = null;
      for (const [k, p] of pending) if (eq(k, h)) hit = [k, p];
      if (!hit) {
        for (const p of pending.values()) p.tries++; // every live code loses a try on every wrong guess, so no code can be ground down slowly
        fail('wrong or expired pairing code');
      }
      const [k, p] = hit; pending.delete(k);
      const r = registry.add(p.name, { platform: p.platform });
      registry.update(p.name, { hostname: typeof hostname === 'string' ? hostname.slice(0, 80) : null, version: typeof version === 'string' ? version.slice(0, 40) : null, pairedVia: 'code' });
      return { id: r.id, token: r.token, platform: p.platform };
    },
    // What is waiting (for Settings): names and expiry only, never codes.
    pending() { sweep(); return [...pending.values()].map(({ name, platform, expiresAt }) => ({ name, platform, expiresAt: new Date(expiresAt).toISOString() })); },
    cancel(name) { let n = 0; for (const [h, p] of pending) if (p.name === name) { pending.delete(h); n++; } return n > 0; },
  };
}
