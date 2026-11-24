// How far the browser's Authelia session has got: 0 not signed in, 1 first factor, 2 second factor as well. It is read from Authelia's own /api/state, with the browser's own
// cookie (Authelia sets it for the parent domain, so it reaches Neon too), which is the call Authelia's login page makes. Nothing is stored, and the cookie goes only to Authelia.
//
// Why Neon asks: Money Matters signs people in itself, through Authelia, and Authelia's client for it needs the second factor. Authelia refuses to show its own pages inside a
// frame, so a session that lacks the second factor can only make the Money Matters tab fail. Neon asks first and says what to do.
const COOKIE = /(?:^|;\s*)authelia_session=([A-Za-z0-9._~%+=-]{1,600})(?:;|$)/;

export function createAutheliaLevel({ issuer, fetchImpl = (...a) => fetch(...a), timeoutMs = 5000 } = {}) {
  let base = ''; try { const u = new URL(issuer); if (/^https?:$/.test(u.protocol)) base = u.origin; } catch { /* no Authelia address */ }
  // -> 0, 1 or 2; null when it cannot be told (no address, Authelia did not answer, or it answered something else)
  async function level(cookieHeader) {
    if (!base) return null;
    const m = COOKIE.exec(String(cookieHeader ?? '')); if (!m) return 0; // no Authelia cookie at all: not signed in
    try {
      const r = await fetchImpl(`${base}/api/state`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { cookie: `authelia_session=${m[1]}`, accept: 'application/json' } });
      if (!r.ok) return null;
      const n = (await r.json())?.data?.authentication_level;
      return Number.isInteger(n) && n >= 0 && n <= 2 ? n : null;
    } catch { return null; }
  }
  // true when the session is at least `needed` (2 = second factor), false when it is not, null when that cannot be told
  const covers = async (cookieHeader, needed = 2) => { const n = await level(cookieHeader); return n === null ? null : n >= needed; };
  return { level, covers };
}
