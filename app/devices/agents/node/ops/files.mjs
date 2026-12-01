// Files on this device: read, list, write (a backup first, so every write can be undone) and undo. Protected paths are refused here, whoever asks.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, readdirSync, copyFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { HOME, MAX_READ, cap, liftOf, protectedWhy, protectedText, refuse } from '../lib/base.mjs';
// A path this device refuses (lib/base.mjs), unless the job's permission lift names exactly it.
const guard = (p, lift) => { const why = protectedWhy(p, lift); if (why) refuse(protectedText(why, `refused: ${p} is protected on this device`)); };

const undoFile = join(HOME, '.neon-node', 'undo.json'); let undo = existsSync(undoFile) ? JSON.parse(readFileSync(undoFile, 'utf8')) : {};
const saveUndo = () => { mkdirSync(dirname(undoFile), { recursive: true }); writeFileSync(undoFile, JSON.stringify(Object.fromEntries(Object.entries(undo).slice(-200)))); };
function writeFileSafe(path, content, lift = null) {
  const p = normalize(path); guard(p, lift);
  if (typeof content !== 'string' || content.length > 1_000_000) refuse('content must be text under 1 MB');
  const id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; let backup = null;
  if (existsSync(p)) { backup = join(HOME, '.neon', 'backups', `${id}`, p.replace(/^[A-Za-z]:/, '').replace(/^[\\/]+/, '')); mkdirSync(dirname(backup), { recursive: true }); copyFileSync(p, backup); }
  mkdirSync(dirname(p), { recursive: true }); const tmp = `${p}.neon-tmp`; writeFileSync(tmp, content); renameSync(tmp, p);
  undo[id] = { path: p, backup }; saveUndo(); return { undoId: id, backedUp: !!backup, bytes: Buffer.byteLength(content) };
}

function editFileSafe(path, oldText, newText, { replaceAll = false, lift = null } = {}) {
  const p = normalize(path); guard(p, lift);
  if (typeof oldText !== 'string' || !oldText.length) refuse('old_text must be a non-empty string');
  if (typeof newText !== 'string') refuse('new_text must be a string');
  if (!existsSync(p)) refuse(`file not found: ${p}`);
  const st = statSync(p); if (!st.isFile()) refuse('not a file');
  if (st.size > 1_000_000) refuse(`file is ${st.size} bytes; the limit is 1000000`);
  const cur = readFileSync(p, 'utf8');
  const parts = cur.split(oldText), count = parts.length - 1;
  if (count === 0) refuse('old_text was not found in the file (check exact text and whitespace)');
  if (count > 1 && !replaceAll) refuse(`old_text matched ${count} places in the file; include more surrounding context to make it unique, or set replace_all: true`);
  const updated = replaceAll ? parts.join(newText) : cur.slice(0, parts[0].length) + newText + cur.slice(parts[0].length + oldText.length);
  const w = writeFileSafe(p, updated, lift);
  return { ...w, replacements: replaceAll ? count : 1 };
}

export { writeFileSafe, editFileSafe };
export async function readFile(a) {
  { const p = normalize(a.path); guard(p, liftOf(a)); const st = statSync(p); if (!st.isFile()) refuse('not a file'); if (st.size > MAX_READ) refuse(`file is ${st.size} bytes; the limit is ${MAX_READ}`); return { text: cap(readFileSync(p, 'utf8')) }; }
}
export async function listDir(a) {
  { const p = normalize(a.path); guard(p, liftOf(a)); return { text: readdirSync(p, { withFileTypes: true }).slice(0, 500).map((e) => { let size = ''; try { size = e.isFile() ? statSync(join(p, e.name)).size : ''; } catch {} return `${e.isDirectory() ? 'd' : '-'} ${String(size).padStart(9)} ${e.name}`; }).join('\n') }; }
}
export async function undoWrite(a) {
  { const u = undo[a.undoId]; if (!u) refuse('unknown undo id'); if (u.done) refuse('already undone'); if (u.backup) copyFileSync(u.backup, u.path); else if (existsSync(u.path)) unlinkSync(u.path); u.done = true; saveUndo(); return { restored: u.path }; }
}
