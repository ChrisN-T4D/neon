// The device's own settings: what this PC lets Neon do, which apps it may touch, and when its local engines may take work.
// They live in ~/.neon-node/settings.json, apart from config.json (which holds the device token), and are edited in the tray app's
// Settings window. The node enforces them (a second wall, after Neon's gateway) and re-reads the file when it changes; a missing file
// means the defaults, which are what the node did before settings existed. Only a paired device reads them; the containers do not.
// No dependencies: the tray app imports this same file to check what it saves.
import { readFileSync, statSync, writeFileSync, renameSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const SETTINGS_FILE = process.env.NEON_NODE_SETTINGS || join(homedir(), '.neon-node', 'settings.json');
export const ENGINE_IDS = ['ollama', 'lmstudio', 'llamacpp'];
export const PERMISSIONS = {
  commands: 'Run commands',
  readFiles: 'Read files and list folders',
  writeFiles: 'Write files (a backup before each write, so it can be undone)',
  sandbox: 'Sandbox (WSL2 workspaces)',
  desktopLook: 'Look at apps on the desktop',
  desktopAct: 'Operate apps on the desktop (with the red border and stop key)',
  presence: 'Tell Neon when the PC is in use (idle time and the app in front)',
};
const WHEN = ['always', 'idle', 'hours', 'never'];

const engineDefault = () => ({ offer: false, concurrency: 1, when: 'always', idleMinutes: 10, from: '22:00', to: '07:00', port: null });
export function defaults() {
  return { version: 1, remoteEdit: true, permissions: Object.fromEntries(Object.keys(PERMISSIONS).map((k) => [k, true])),
    apps: { mode: 'all', only: [], blocked: [] }, engines: Object.fromEntries(ENGINE_IDS.map((id) => [id, engineDefault()])) };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const APP = /^[\w .()+&-]{1,80}$/; // an app's name or exe as agent-desktop shows it ("chrome.exe", "Excel"): no paths, no wildcards
// Check and normalise settings. Returns { ok, settings, errors }; on errors nothing should be saved.
export function validateSettings(input) {
  const d = defaults(), errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, settings: d, errors: ['settings must be an object'] };
  const out = defaults();
  if (input.remoteEdit !== undefined) { if (typeof input.remoteEdit === 'boolean') out.remoteEdit = input.remoteEdit; else errors.push('remoteEdit must be true or false'); }
  for (const k of Object.keys(PERMISSIONS)) {
    const v = input.permissions?.[k];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') errors.push(`permissions.${k} must be true or false`); else out.permissions[k] = v;
  }
  const apps = input.apps ?? {};
  if (apps.mode !== undefined) { if (apps.mode === 'all' || apps.mode === 'only') out.apps.mode = apps.mode; else errors.push('apps.mode must be "all" or "only"'); }
  for (const list of ['only', 'blocked']) {
    const v = apps[list];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.length > 100) { errors.push(`apps.${list} must be a list of at most 100 app names`); continue; }
    const names = [];
    for (const n of v) { const s = String(n ?? '').trim(); if (!s) continue; if (!APP.test(s)) errors.push(`apps.${list}: "${s.slice(0, 40)}" is not an app name (letters, digits, spaces, . - _ ( ) + &)`); else if (!names.some((x) => x.toLowerCase() === s.toLowerCase())) names.push(s); }
    out.apps[list] = names;
  }
  if (out.apps.mode === 'only' && !out.apps.only.length && !errors.length) errors.push('apps: "only these apps" needs at least one app (or choose "all apps")');
  for (const id of ENGINE_IDS) {
    const e = input.engines?.[id];
    if (e === undefined) continue;
    if (!e || typeof e !== 'object') { errors.push(`engines.${id} must be an object`); continue; }
    const o = out.engines[id], at = `engines.${id}`;
    if (e.offer !== undefined) { if (typeof e.offer === 'boolean') o.offer = e.offer; else errors.push(`${at}.offer must be true or false`); }
    if (e.concurrency !== undefined) { const n = Number(e.concurrency); if (Number.isInteger(n) && n >= 1 && n <= 8) o.concurrency = n; else errors.push(`${at}.concurrency must be a whole number 1-8`); }
    if (e.when !== undefined) { if (WHEN.includes(e.when)) o.when = e.when; else errors.push(`${at}.when must be one of ${WHEN.join(', ')}`); }
    if (e.idleMinutes !== undefined) { const n = Number(e.idleMinutes); if (Number.isInteger(n) && n >= 1 && n <= 240) o.idleMinutes = n; else errors.push(`${at}.idleMinutes must be 1-240`); }
    for (const t of ['from', 'to']) if (e[t] !== undefined) { if (HHMM.test(String(e[t]))) o[t] = String(e[t]); else errors.push(`${at}.${t} must be a time like 22:00`); }
    if (e.port !== undefined && e.port !== null && e.port !== '') { const p = Number(e.port); if (Number.isInteger(p) && p >= 1 && p <= 65535) o.port = p; else errors.push(`${at}.port must be 1-65535`); }
    if (o.when === 'hours' && o.from === o.to) errors.push(`${at}: the hours start and end at the same time`);
  }
  return { ok: !errors.length, settings: out, errors };
}

// ---- reading, with a small cache: the file is checked at most once a second and parsed only when it changed.
// A broken file falls back to the SAFE side for what Neon may do (nothing is allowed until it is fixed), not to the open defaults.
let cache = { mtime: -1, at: 0, value: null, error: null };
export function loadSettings({ file = SETTINGS_FILE, now = Date.now() } = {}) {
  if (cache.file === file && now - cache.at < 1000 && cache.value) return cache;
  let mtime = 0; try { mtime = statSync(file).mtimeMs; } catch {}
  if (cache.file === file && mtime === cache.mtime && cache.value) { cache.at = now; return cache; }
  let value, error = null;
  if (!mtime) value = defaults();
  else {
    try {
      const r = validateSettings(JSON.parse(readFileSync(file, 'utf8')));
      if (r.ok) value = r.settings; else { error = r.errors.join('; '); value = lockedDown(); }
    } catch (e) { error = `unreadable (${e.message})`; value = lockedDown(); }
  }
  cache = { file, mtime, at: now, value, error };
  return cache;
}
export const settings = (opts) => loadSettings(opts).value;
export const _resetSettingsCache = () => { cache = { mtime: -1, at: 0, value: null, error: null }; };
function lockedDown() { const d = defaults(); for (const k of Object.keys(d.permissions)) d.permissions[k] = false; return d; }

// Save (the tray app): checked first, the old file kept as settings.json.bak, written via a temp file so a crash never leaves half a file.
export function saveSettings(input, { file = SETTINGS_FILE } = {}) {
  const r = validateSettings(input);
  if (!r.ok) return r;
  if (existsSync(file)) copyFileSync(file, file + '.bak');
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(r.settings, null, 1) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
  _resetSettingsCache();
  return r;
}

// A change sent from Neon's Settings page (not from the tray window on this PC). It is refused while remoteEdit is off, and it can
// never turn remoteEdit itself back on or off: that switch is only on the PC, so the PC can always lock its settings against Neon.
export function remoteSave(input, { file = SETTINGS_FILE } = {}) {
  const cur = loadSettings({ file });
  if (cur.error) return { ok: false, errors: [`this PC's settings file is broken (${cur.error}); fix it in the tray app's Settings window`] };
  if (!cur.value.remoteEdit) return { ok: false, errors: ['this PC does not let Neon change its settings (turn on "Neon may change these settings" in the tray app on the PC)'] };
  if (!input || typeof input !== 'object') return { ok: false, errors: ['settings must be an object'] };
  return saveSettings({ ...input, remoteEdit: true }, { file });
}

// ---- what the node asks
const OP_PERMISSION = { run: 'commands', run_argv: 'commands', read_file: 'readFiles', list_dir: 'readFiles', find_files: 'readFiles', search_files: 'readFiles', git_info: 'readFiles', write_file: 'writeFiles', edit_file: 'writeFiles', delete_file: 'writeFiles', undo: 'writeFiles',
  guard_start: 'desktopAct', guard_stop: null, guard_status: null };
// The permission an operation needs (desktop is decided per verb in desktop.mjs; null means always allowed).
export function permissionFor(op) {
  if (op.startsWith('sandbox_')) return 'sandbox';
  return Object.hasOwn(OP_PERMISSION, op) ? OP_PERMISSION[op] : undefined;
}

// An app check for one desktop command. argv as agent-desktop takes it; the app is named with --app (or --window for a title).
// "only" mode: every command but list-apps and list-windows must name a listed app. "blocked": a listed name anywhere refuses it.
export function appCheck(argv, s = settings()) {
  const text = argv.join(' ').toLowerCase();
  const hit = s.apps.blocked.find((n) => text.includes(n.toLowerCase()));
  if (hit) return `"${hit}" is blocked in this PC's settings`;
  if (s.apps.mode !== 'only' || ['list-apps', 'list-windows', 'wait'].includes(argv[0])) return null;
  const i = argv.indexOf('--app'), app = i >= 0 ? String(argv[i + 1] ?? '').toLowerCase() : '';
  if (!app) return 'this PC only lets Neon use the apps listed in its settings, so name one with --app';
  const strip = (n) => n.toLowerCase().replace(/\.exe$/, '');
  return s.apps.only.some((n) => strip(n) === strip(app)) ? null : `"${argv[i + 1]}" is not one of the apps this PC lets Neon use`;
}

// Is an engine open for work right now? { open, why }. idleSeconds comes from presence (null when unknown).
export function engineWindow(id, { s = settings(), now = new Date(), idleSeconds = null } = {}) {
  const e = s.engines[id];
  if (!e?.offer) return { open: false, why: 'not offered in this PC\'s settings' };
  if (e.when === 'never') return { open: false, why: 'paused in this PC\'s settings' };
  if (e.when === 'idle') {
    if (idleSeconds == null) return { open: false, why: 'offered only while the PC is idle, and its idle time is unknown' };
    return idleSeconds >= e.idleMinutes * 60 ? { open: true, why: '' } : { open: false, why: `offered only after ${e.idleMinutes} idle minutes (idle ${Math.floor(idleSeconds / 60)})` };
  }
  if (e.when === 'hours') {
    const m = now.getHours() * 60 + now.getMinutes(), [f, t] = [e.from, e.to].map((x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3)));
    const inside = f < t ? m >= f && m < t : m >= f || m < t;
    return inside ? { open: true, why: '' } : { open: false, why: `offered only ${e.from}-${e.to}` };
  }
  return { open: true, why: '' };
}
