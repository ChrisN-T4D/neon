import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, DATA_DIR } from '../config.mjs';

// Neon's own lines for home commands, kept in an editable file so the owner can change the wording.
// Defaults ship in config/home-replies.default.json; data/home-replies.json overrides any key.
// Both files are read again when their modification time changes, so an edit applies to the next reply.

function readLines(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const out = {};
    for (const [key, value] of Object.entries(parsed || {})) {
      if (key.startsWith('_')) continue;
      const list = (Array.isArray(value) ? value : [value]).map((x) => String(x || '').trim()).filter(Boolean);
      if (list.length) out[key] = list;
    }
    return out;
  } catch {
    return {};
  }
}

function mtime(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

export function createReplies({
  defaultFile = path.join(CONFIG_DIR, 'home-replies.default.json'),
  overrideFile = path.join(DATA_DIR, 'home-replies.json'),
  rand = Math.random,
} = {}) {
  let cache = null;
  let stamp = '';
  const last = new Map(); // key -> index spoken last, so the same line is not repeated back to back

  function table() {
    const now = `${mtime(defaultFile)}:${mtime(overrideFile)}`;
    if (!cache || now !== stamp) {
      cache = { ...readLines(defaultFile), ...readLines(overrideFile) };
      stamp = now;
    }
    return cache;
  }

  function fill(line, vars) {
    return line
      .replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''))
      .replace(/\s+([,.?!])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  /** One line for `key`, with placeholders filled. Returns '' when the key has no lines. */
  function say(key, vars = {}) {
    const lines = table()[key];
    if (!lines?.length) return '';
    let idx = Math.floor(rand() * lines.length) % lines.length;
    if (lines.length > 1 && idx === last.get(key)) idx = (idx + 1) % lines.length;
    last.set(key, idx);
    return fill(lines[idx], vars);
  }

  return { say, has: (key) => Boolean(table()[key]?.length), keys: () => Object.keys(table()) };
}

/** "is" or "are" to follow a spoken name: "kitchen lights" are, "the garage door" is. */
export function verbFor(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return 'is';
  if (/\band\b/.test(n) || /^\d+ things$/.test(n) || /^both\b/.test(n)) return 'are';
  const last = n.split(/\s+/).pop();
  if (/(ss|us|is)$/.test(last)) return 'is';
  return /s$/.test(last) ? 'are' : 'is';
}
