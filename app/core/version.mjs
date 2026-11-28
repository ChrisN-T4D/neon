// Neon's version: one number shared by the web/server, the phone app and its gateway, and the PC tray and node. VERSION at the repo root is
// the source and tools/version.mjs writes it into package.json, which the image carries, so that is what the server reads.
import { readFileSync } from 'node:fs';

let cached;
export function neonVersion() {
  if (cached === undefined) {
    try { cached = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? null; } catch { cached = null; }
  }
  return cached;
}

const parts = (v) => (typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v.trim()) ? v.trim().split('.').map(Number) : null);

// -1, 0 or 1; null when either is not a version like 0.9.13 (a node from before shared versions reports "2").
export function compareVersions(a, b) {
  const x = parts(a), y = parts(b); if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

// What a device's version means next to Neon's: same, older (it needs the update), newer (Neon does), or unknown.
export function versionState(device, neon = neonVersion()) {
  const c = compareVersions(device, neon);
  return c === null ? 'unknown' : c === 0 ? 'same' : c < 0 ? 'older' : 'newer';
}
