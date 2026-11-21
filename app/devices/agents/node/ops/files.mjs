// Files on this device: read, list, write (a backup first, so every write can be undone) and undo. Protected paths are refused here, whoever asks.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, readdirSync, copyFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { HOME, MAX_READ, cap, isProtected, refuse } from '../lib/base.mjs';

const undoFile = join(HOME, '.neon-node', 'undo.json'); let undo = existsSync(undoFile) ? JSON.parse(readFileSync(undoFile, 'utf8')) : {};
const saveUndo = () => { mkdirSync(dirname(undoFile), { recursive: true }); writeFileSync(undoFile, JSON.stringify(Object.fromEntries(Object.entries(undo).slice(-200)))); };
function writeFileSafe(path, content) {
  const p = normalize(path); if (isProtected(p)) refuse(`refused: ${p} is protected on this device`);
  if (typeof content !== 'string' || content.length > 1_000_000) refuse('content must be text under 1 MB');
  const id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; let backup = null;
  if (existsSync(p)) { backup = join(HOME, '.neon', 'backups', `${id}`, p.replace(/^[A-Za-z]:/, '').replace(/^[\\/]+/, '')); mkdirSync(dirname(backup), { recursive: true }); copyFileSync(p, backup); }
  mkdirSync(dirname(p), { recursive: true }); const tmp = `${p}.neon-tmp`; writeFileSync(tmp, content); renameSync(tmp, p);
  undo[id] = { path: p, backup }; saveUndo(); return { undoId: id, backedUp: !!backup, bytes: Buffer.byteLength(content) };
}

export { writeFileSafe };
export async function readFile(a) {
  { const p = normalize(a.path); if (isProtected(p)) refuse(`refused: ${p} is protected on this device`); const st = statSync(p); if (!st.isFile()) refuse('not a file'); if (st.size > MAX_READ) refuse(`file is ${st.size} bytes; the limit is ${MAX_READ}`); return { text: cap(readFileSync(p, 'utf8')) }; }
}
export async function listDir(a) {
  { const p = normalize(a.path); if (isProtected(p)) refuse(`refused: ${p} is protected on this device`); return { text: readdirSync(p, { withFileTypes: true }).slice(0, 500).map((e) => { let size = ''; try { size = e.isFile() ? statSync(join(p, e.name)).size : ''; } catch {} return `${e.isDirectory() ? 'd' : '-'} ${String(size).padStart(9)} ${e.name}`; }).join('\n') }; }
}
export async function undoWrite(a) {
  { const u = undo[a.undoId]; if (!u) refuse('unknown undo id'); if (u.done) refuse('already undone'); if (u.backup) copyFileSync(u.backup, u.path); else if (existsSync(u.path)) unlinkSync(u.path); u.done = true; saveUndo(); return { restored: u.path }; }
}
