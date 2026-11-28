// The parts of the tray app that do not need Electron, so a test can check them: reading the config, reading the node's log lines,
// and the restart backoff. CommonJS, because Electron's main process loads main.js that way.
const path = require('path');

const DEFAULTS = { hotkey: 'CommandOrControl+Alt+N', noteHotkey: 'CommandOrControl+Alt+J', node: true, extraOrigins: [] };

// Neon's address comes from the pairing (~/.neon-node/config.json, written by `agent.mjs pair`); tray.json beside it may override
// the hotkeys, turn the node off ("node": false), point at another node folder ("nodeDir"), or allow more origins in the windows
// (an sign-in page on another host, "extraOrigins"). The device token in config.json is never kept here.
function readTrayConfig(home, fs, env = {}) {
  const dir = path.join(home, '.neon-node');
  const json = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
  const paired = json('config.json'), tray = json('tray.json') ?? {};
  const url = String(env.NEON_URL || tray.url || paired?.url || '').replace(/\/$/, '') || null;
  let origin = null; try { if (url) origin = new URL(url).origin; } catch {}
  const extra = (Array.isArray(tray.extraOrigins) ? tray.extraOrigins : []).map((o) => { try { return new URL(o).origin; } catch { return null; } }).filter(Boolean);
  return {
    ...DEFAULTS, ...pick(tray, ['hotkey', 'noteHotkey', 'node']),
    url: origin ? url : null, paired: !!paired, name: paired?.name ?? null,
    nodeDir: typeof tray.nodeDir === 'string' && tray.nodeDir ? tray.nodeDir : path.join(home, 'neon-node'),
    allowedOrigins: origin ? [origin, ...extra] : extra,
  };
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

// The node prints "<iso time> connected to <url> as <name> paired node", "<iso time> disconnected: <why>" and "<iso time> stream ended",
// and after each hello "<iso time> neon version 0.9.13 (this device 0.9.13)" (Neon, the phone app and the PC share one version).
function parseLinkLine(line) {
  const msg = String(line).trim().replace(/^\d{4}-\d\d-\d\dT\S+\s+/, '');
  const nv = /^neon version (\d+\.\d+\.\d+)\b/.exec(msg); if (nv) return { neonVersion: nv[1] };
  if (/^connected( to |$)/.test(msg)) return { state: 'connected', detail: '' };
  if (msg.startsWith('disconnected:')) return { state: 'reconnecting', detail: msg.replace(/^disconnected:\s*/, '') };
  if (msg === 'stream ended') return { state: 'reconnecting', detail: 'stream ended' };
  return null;
}

// Restart backoff: 2 s, doubling to a minute; back to 2 s once a run had lasted five minutes.
const FIRST = 2000, MAX = 60000, SETTLED = 5 * 60 * 1000;
function nextDelay(delay, ranMs) { return ranMs > SETTLED ? FIRST : Math.min(Math.max(delay, FIRST), MAX); }
const grow = (delay) => Math.min(delay * 2, MAX);

const allowed = (origins, url) => { try { return origins.includes(new URL(url).origin); } catch { return false; } };

// ---- the sign-in server (Authelia) ----
// Every Neon install has its own sign-in server, so the app carries none: it asks Neon where it sends a signed-out person (reading, not
// following, the redirect), shows that to the person, and keeps it in tray.json's extraOrigins only once they agree.
const SIGNIN_PROBES = ['/auth/login?next=%2F', '/']; // Neon's own sign-in start, then its front page (a proxy in front may redirect)

// The sign-in server a redirect from Neon points at, as an origin; null when it stays on Neon's origin or is not HTTPS (Authelia needs HTTPS).
function signInOriginFrom(neonUrl, location) {
  if (!location) return null;
  try {
    const t = new URL(String(location), neonUrl), n = new URL(neonUrl);
    return t.protocol === 'https:' && !t.username && !t.password && t.origin !== n.origin ? t.origin : null;
  } catch { return null; }
}

// What the person typed as the sign-in server, as an HTTPS origin; null when it is not one.
function signInOrigin(input) {
  const s = String(input ?? '').trim(); if (!s) return null;
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s); return u.protocol === 'https:' && !u.username && !u.password && u.hostname ? u.origin : null; } catch { return null; }
}

// Asks Neon where it signs people in. fetchImpl is fetch (or a fake in tests). Null when Neon names no other server or cannot be reached.
async function findSignIn(neonUrl, fetchImpl, timeoutMs = 6000) {
  for (const p of SIGNIN_PROBES) {
    try {
      const r = await fetchImpl(new URL(p, neonUrl).href, { redirect: 'manual', headers: { accept: 'text/html' }, signal: AbortSignal.timeout(timeoutMs) });
      try { await r.body?.cancel?.(); } catch {}
      if (r.status >= 300 && r.status < 400) { const o = signInOriginFrom(neonUrl, r.headers.get('location')); if (o) return o; }
    } catch { /* unreachable, refused or an untrusted certificate: try the next path */ }
  }
  return null;
}

// Is Neon newer than this PC's app? Versions like 0.9.13; anything else is never "newer".
function isNewer(neon, mine) {
  const p = (v) => (/^\d+\.\d+\.\d+$/.test(String(v)) ? String(v).split('.').map(Number) : null), a = p(neon), b = p(mine);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// tray.json with this origin added to extraOrigins, every other setting kept; the same object when it is already there.
function withExtraOrigin(trayJson, origin) {
  const t = trayJson && typeof trayJson === 'object' && !Array.isArray(trayJson) ? trayJson : {};
  const list = Array.isArray(t.extraOrigins) ? t.extraOrigins : [];
  if (list.some((o) => { try { return new URL(o).origin === origin; } catch { return false; } })) return t;
  return { ...t, extraOrigins: [...list, origin] };
}

module.exports = { readTrayConfig, parseLinkLine, nextDelay, grow, allowed, FIRST, MAX, signInOriginFrom, signInOrigin, findSignIn, withExtraOrigin, isNewer };
