// Files on this device: read (with optional line ranges), list, recursive find, content search, read-only git_info,
// write/edit/delete (a backup first, so every change can be undone) and undo. Protected paths are refused here, whoever asks.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, readdirSync, copyFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { HOME, MAX_READ, cap, exec, liftOf, protectedWhy, protectedText, refuse } from '../lib/base.mjs';
// A path this device refuses (lib/base.mjs), unless the job's permission lift names exactly it.
const guard = (p, lift) => { const why = protectedWhy(p, lift); if (why) refuse(protectedText(why, `refused: ${p} is protected on this device`)); };

const undoFile = join(HOME, '.neon-node', 'undo.json'); let undo = existsSync(undoFile) ? JSON.parse(readFileSync(undoFile, 'utf8')) : {};
const saveUndo = () => { mkdirSync(dirname(undoFile), { recursive: true }); writeFileSync(undoFile, JSON.stringify(Object.fromEntries(Object.entries(undo).slice(-200)))); };
function backupFile(p) {
  const id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; let backup = null;
  if (existsSync(p)) { backup = join(HOME, '.neon', 'backups', `${id}`, p.replace(/^[A-Za-z]:/, '').replace(/^[\\/]+/, '')); mkdirSync(dirname(backup), { recursive: true }); copyFileSync(p, backup); }
  return { id, backup };
}
function writeFileSafe(path, content, lift = null) {
  const p = normalize(path); guard(p, lift);
  if (typeof content !== 'string' || content.length > 1_000_000) refuse('content must be text under 1 MB');
  const { id, backup } = backupFile(p);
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
function deleteFileSafe(path, lift = null) {
  const p = normalize(path); guard(p, lift);
  if (!existsSync(p)) refuse(`file not found: ${p}`);
  const st = statSync(p); if (!st.isFile()) refuse('not a file (delete_file removes files only, never folders)');
  const { id, backup } = backupFile(p);
  unlinkSync(p);
  undo[id] = { path: p, backup, deleted: true }; saveUndo();
  return { undoId: id, backedUp: !!backup, deleted: p };
}

// Slice text to a 1-based inclusive line range (optional) and add line numbers when requested (or when slicing).
export function sliceLines(text, { startLine = null, endLine = null, lineNumbers = null } = {}) {
  const s = startLine != null ? Math.max(1, Math.trunc(Number(startLine))) : null;
  const e = endLine != null ? Math.max(1, Math.trunc(Number(endLine))) : null;
  const ranged = s != null || e != null;
  if (!ranged && !lineNumbers) return text;
  const lines = text.split('\n'), total = lines.length;
  const from = s ? Math.min(s, total) : 1;
  const to = e ? Math.min(Math.max(e, from), total) : total;
  const num = lineNumbers ?? ranged;
  const body = lines.slice(from - 1, to).map((l, i) => (num ? `${from + i}: ${l}` : l)).join('\n');
  return ranged ? `${body}\n[lines ${from}-${to} of ${total}]` : body;
}

const SKIP_DIRS = new Set(['.git', 'node_modules']);
function globToRegex(glob) {
  const g = String(glob).replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < g.length; i += 1) {
    if (g[i] === '*' && g[i + 1] === '*') { re += g[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += g[i + 2] === '/' ? 2 : 1; }
    else if (g[i] === '*') re += '[^/]*';
    else if (g[i] === '?') re += '[^/]';
    else if (/[.+^${}()|[\]\\]/.test(g[i])) re += `\\${g[i]}`;
    else re += g[i];
  }
  return new RegExp(`${re}$`);
}
function matchGlob(rel, glob) {
  if (!glob) return true;
  const re = globToRegex(glob);
  const base = rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
  return glob.includes('/') ? re.test(rel) : re.test(base) || re.test(rel);
}
function walkSafe(root, { lift = null, maxDepth = 8, maxFiles = 5000, onFile }) {
  let visited = 0, stopped = false;
  const walk = (dir, relBase, depth) => {
    if (stopped || depth > maxDepth) return;
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (stopped) return;
      if (e.isSymbolicLink()) continue; // never follow symlinks out of the folder
      const full = join(dir, e.name), rel = relBase ? `${relBase}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (protectedWhy(full, lift)) continue;
        walk(full, rel, depth + 1);
      } else if (e.isFile()) {
        if (protectedWhy(full, lift)) continue;
        visited += 1;
        if (onFile(full, rel) === false || visited >= maxFiles) { stopped = true; return; }
      }
    }
  };
  walk(root, '', 0);
  return { stopped, visited };
}

export { writeFileSafe, editFileSafe, deleteFileSafe };
export async function readFile(a) {
  const p = normalize(a.path), lift = liftOf(a); guard(p, lift);
  const st = statSync(p); if (!st.isFile()) refuse('not a file'); if (st.size > MAX_READ) refuse(`file is ${st.size} bytes; the limit is ${MAX_READ}`);
  const raw = readFileSync(p, 'utf8');
  return { text: cap(sliceLines(raw, { startLine: a.start_line, endLine: a.end_line, lineNumbers: a.line_numbers })) };
}
export async function listDir(a) {
  const p = normalize(a.path); guard(p, liftOf(a));
  return { text: readdirSync(p, { withFileTypes: true }).slice(0, 500).map((e) => { let size = ''; try { size = e.isFile() ? statSync(join(p, e.name)).size : ''; } catch {} return `${e.isDirectory() ? 'd' : '-'} ${String(size).padStart(9)} ${e.name}`; }).join('\n') };
}
export async function findFiles(a) {
  const p = normalize(a.path), lift = liftOf(a); guard(p, lift);
  const st = statSync(p); if (!st.isDirectory()) refuse('not a folder');
  const maxDepth = Math.min(Math.max(Number(a.max_depth) || 8, 1), 20);
  const maxResults = Math.min(Math.max(Number(a.max_results) || 200, 1), 500);
  const glob = a.glob ? String(a.glob) : null, out = [];
  let truncated = false;
  walkSafe(p, { lift, maxDepth, onFile: (_full, rel) => {
    if (!matchGlob(rel, glob)) return true;
    if (out.length >= maxResults) { truncated = true; return false; }
    out.push(rel); return true;
  } });
  return { text: cap(out.length ? `${out.join('\n')}${truncated ? `\n… stopped at ${maxResults} matches (narrow with glob or path)` : ''}` : '(no matching files)') };
}
export async function searchFiles(a) {
  const p = normalize(a.path), lift = liftOf(a); guard(p, lift);
  if (typeof a.pattern !== 'string' || !a.pattern.length || a.pattern.length > 500) refuse('pattern must be 1-500 characters');
  let re;
  if (a.fixed) re = null;
  else { try { re = new RegExp(a.pattern, a.ignore_case ? 'i' : ''); } catch (e) { refuse(`invalid regex pattern: ${e.message}`); } }
  const needle = a.ignore_case ? a.pattern.toLowerCase() : a.pattern;
  const maxResults = Math.min(Math.max(Number(a.max_results) || 80, 1), 200);
  const glob = a.glob ? String(a.glob) : null, out = [];
  let truncated = false;
  const scanOne = (full, rel) => {
    if (glob && !matchGlob(rel, glob)) return true;
    let st; try { st = statSync(full); } catch { return true; }
    if (!st.isFile() || st.size > 512_000) return true;
    let buf; try { buf = readFileSync(full); } catch { return true; }
    if (buf.subarray(0, 4096).includes(0)) return true; // skip binary files
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const hit = re ? re.test(line) : (a.ignore_case ? line.toLowerCase().includes(needle) : line.includes(needle));
      if (!hit) continue;
      if (out.length >= maxResults) { truncated = true; return false; }
      const clipped = line.length > 300 ? `${line.slice(0, 300)}…` : line;
      out.push(`${rel}:${i + 1}: ${clipped}`);
    }
    return true;
  };
  const st = statSync(p);
  if (st.isFile()) scanOne(p, p.split(/[\\/]/).pop());
  else if (st.isDirectory()) walkSafe(p, { lift, maxDepth: 12, onFile: scanOne });
  else refuse('not a file or folder');
  return { text: cap(out.length ? `${out.join('\n')}${truncated ? `\n… stopped at ${maxResults} matches (narrow with path or glob)` : ''}` : '(no matches)') };
}

const SAFE_REF = /^[A-Za-z0-9_./@^~:-]{1,120}$/;
const SAFE_REL = (s) => typeof s === 'string' && s.length > 0 && !s.startsWith('/') && !s.startsWith('-') && !s.includes('\\') && !s.split('/').some((x) => x === '..' || x === '');
const SECRET_EXCLUDES = ['.', ':(exclude)*.env', ':(exclude)*.env.*', ':(exclude)*.pem', ':(exclude)*.key'];
export async function gitInfo(a) {
  const repo = normalize(a.repo), lift = liftOf(a); guard(repo, lift);
  if (!existsSync(repo) || !statSync(repo).isDirectory()) refuse('repo must be an existing folder');
  const action = String(a.action ?? '');
  if (!['status', 'diff', 'log', 'show', 'ls_files'].includes(action)) refuse('action must be status, diff, log, show or ls_files');
  const target = a.target != null && String(a.target).trim() ? String(a.target).trim() : null;
  if (target && (target.startsWith('-') || !SAFE_REF.test(target))) refuse(`invalid git target "${target}"`);
  const rel = a.path != null && String(a.path).trim() ? String(a.path).trim() : null;
  if (rel) { if (!SAFE_REL(rel)) refuse(`invalid relative path "${rel}"`); guard(join(repo, rel), lift); }
  const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 100);
  let argv;
  if (action === 'status') argv = ['status', '--short', '--branch', ...(rel ? ['--', rel] : [])];
  else if (action === 'diff') argv = ['diff', '--no-ext-diff', ...(a.stat ? ['--stat'] : []), ...(target ? [target] : []), '--', ...(rel ? [rel] : SECRET_EXCLUDES)];
  else if (action === 'log') argv = ['log', '--oneline', `-n${limit}`, ...(target ? [target] : []), ...(rel ? ['--', rel] : [])];
  else if (action === 'show') argv = ['show', '--no-ext-diff', ...(a.stat ? ['--stat'] : []), target || 'HEAD', '--', ...(rel ? [rel] : SECRET_EXCLUDES)];
  else argv = target ? ['ls-tree', '-r', '--name-only', target, ...(rel ? ['--', rel] : [])] : ['ls-files', ...(rel ? ['--', rel] : [])];
  const r = await exec('git', ['-C', repo, ...argv], { cwd: repo, timeout: 15 });
  if (r.code !== 0) refuse(`git ${action} failed (exit ${r.code}): ${(r.stderr || r.stdout || '').trim().slice(0, 400)}`);
  return { text: r.stdout || '(empty)' };
}

export async function undoWrite(a) {
  const u = undo[a.undoId]; if (!u) refuse('unknown undo id'); if (u.done) refuse('already undone');
  if (u.backup) { mkdirSync(dirname(u.path), { recursive: true }); copyFileSync(u.backup, u.path); }
  else if (existsSync(u.path)) unlinkSync(u.path);
  u.done = true; saveUndo(); return { restored: u.path };
}
