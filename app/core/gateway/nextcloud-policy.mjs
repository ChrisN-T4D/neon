import { readFileSync } from 'node:fs';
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
// True when `path` is inside (or is) a protected folder. Listing the root or a parent of one is fine: it shows folder names, not contents.
export const isNcStudent = (path, folders = ncStudentFolders()) => {
  const p = norm(path); if (p.split('/').includes('..')) return true;
  return folders.some((f) => { const q = norm(f); return p === q || p.startsWith(q + '/'); });
};
