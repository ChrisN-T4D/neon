import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DATA_DIR } from '../config/index.mjs';
import { posix } from 'node:path';

// Which Nextcloud folders are private data (local model only). Everything else in Nextcloud is ordinary and any assistant may read it.
// The list is nextcloud-private-folders.json in the data folder (a JSON array of folder paths, case-insensitive, each covering everything beneath it);
// it is re-read on every call, so editing it takes effect at once. Missing or unreadable file -> the defaults below.
export const DEFAULT_NC_STUDENT = ['/Private'];
const FILE = `${DATA_DIR}/nextcloud-private-folders.json`;
export function ncStudentFolders(file = FILE) {
  try { const a = JSON.parse(readFileSync(file, 'utf8')); if (Array.isArray(a) && a.every((x) => typeof x === 'string')) return a; } catch { /* use defaults */ }
  return DEFAULT_NC_STUDENT;
}
const norm = (p) => posix.normalize('/' + String(p ?? '/').replace(/\\/g, '/')).replace(/\/+$/, '').toLowerCase() || '/';
// Paths the owner marked "not student data" inside those folders (a textbook in /School Work): nextcloud-safe-paths.json in the data folder,
// [{ path, why, by, at }], re-read on every call like the private list. Only the owner's tap on a card (mark_not_student_data) or Settings adds
// one; it stays until removed in Settings > Gateway rules. A safe path never covers a whole private folder or a parent of one.
const SAFE_FILE = `${DATA_DIR}/nextcloud-safe-paths.json`;
export function ncSafePaths(file = SAFE_FILE) {
  try { const a = JSON.parse(readFileSync(file, 'utf8')); if (Array.isArray(a)) return a.map((x) => (typeof x === 'string' ? { path: x } : x)).filter((x) => typeof x?.path === 'string'); } catch { /* none */ }
  return [];
}
const under = (p, q) => p === q || p.startsWith(q + '/');
const dotdot = (path) => String(path ?? '').replace(/\\/g, '/').split('/').includes('..'); // checked on the RAW path: norm() would resolve it away
// An entry with listOnly opens one folder for listing (names, never contents); every other entry covers the path and everything under it.
export const isNcSafe = (path, safe = ncSafePaths()) => !dotdot(path) && safe.some((s) => !s.listOnly && under(norm(path), norm(s.path)));
// Why a path can't be marked safe (null when it can): it must be inside a private folder, and strictly below its top.
export function ncSafeProblem(path, folders = ncStudentFolders()) {
  const p = norm(path);
  if (!String(path ?? '').trim() || dotdot(path)) return 'give the full Nextcloud path of the file or folder';
  const top = folders.map(norm).find((q) => under(p, q));
  if (!top) return `${path} isn't in a folder marked as student data, so it is already open to every assistant`;
  if (p === top) return `${path} is a whole student-data folder; mark the textbook or folder inside it instead`;
  return null;
}
export function markNcSafe(path, { why = '', by = 'owner' } = {}, file = SAFE_FILE, folders = ncStudentFolders(), now = Date.now) {
  const problem = ncSafeProblem(path, folders); if (problem) throw Object.assign(new Error(problem), { status: 400 });
  const list = ncSafePaths(file).filter((x) => norm(x.path) !== norm(path));
  list.push({ path: String(path).trim(), why: String(why ?? '').slice(0, 300), by: String(by), at: new Date(now()).toISOString() });
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file);
  return list;
}
export function unmarkNcSafe(path, file = SAFE_FILE) {
  const list = ncSafePaths(file), keep = list.filter((x) => norm(x.path) !== norm(path));
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(keep, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file);
  return list.length !== keep.length;
}
// True when `path` is inside (or is) a protected folder and not marked safe. Listing the root or a parent of one is fine: it shows folder names, not contents.
export const isNcStudent = (path, folders = ncStudentFolders(), safe = ncSafePaths()) => {
  const p = norm(path); if (dotdot(path)) return true;
  if (safe.some((x) => !x.listOnly && under(p, norm(x.path)))) return false;
  return folders.some((f) => under(p, norm(f)));
};
// Is there anything private at or under this path? (Moving or deleting a folder takes its private subfolders with it.)
export const ncHolds = (path, folders = ncStudentFolders()) => folders.filter((f) => under(norm(f), norm(path)));
export const isNcListable = (path, folders = ncStudentFolders(), safe = ncSafePaths()) => !isNcStudent(path, folders, safe) || (!dotdot(path) && safe.some((x) => x.listOnly && norm(x.path) === norm(path)));
export function markNcListable(path, { by = 'owner' } = {}, file = SAFE_FILE, now = Date.now) {
  if (!String(path ?? '').trim() || dotdot(path)) throw Object.assign(new Error('give the full Nextcloud folder path'), { status: 400 });
  const list = ncSafePaths(file).filter((x) => norm(x.path) !== norm(path));
  list.push({ path: String(path).trim(), listOnly: true, why: 'listing allowed (names only)', by: String(by), at: new Date(now()).toISOString() });
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file);
  return list;
}
// The list of private folders itself, edited by the signed-in user in Settings > Gateway rules.
export function setNcPrivate(path, on, file = FILE) {
  const p = String(path ?? '').trim().replace(/\/+$/, '');
  if (!p.startsWith('/') || p.length > 300 || p === '' || dotdot(p) || /[\u0000-\u001f]/.test(p)) throw Object.assign(new Error('give a full Nextcloud folder path, like /Grading'), { status: 400 });
  const list = ncStudentFolders(file).filter((x) => norm(x) !== norm(p));
  if (on) list.push(p);
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file);
  return list;
}
