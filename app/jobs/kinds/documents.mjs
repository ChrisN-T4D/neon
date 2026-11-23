// Index documents: the folders you choose in your workspace become searchable next to the vault (the "documents" collection in search).
// Neon copies the text files it may read into the search container's documents folder and asks search to re-index. The walls apply to every
// file: secret files and student data are never copied, whatever folder they sit in, and a folder that is itself walled is refused.
import { readdirSync, lstatSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, renameSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, dirname, sep } from 'node:path';
import { SECRET_LIKE } from '../../memory/structure.mjs';
import { BINARY } from '../../memory/extract.mjs';

const TEXT = /\.(md|markdown|txt|rst|org)$/i;
const SKIP_DIR = /^(\.|node_modules$|__pycache__$|venv$|dist$|build$)/;
const MAX_FILE = 1_000_000, MAX_FILES = 5000;
const WITH_DOCS = /\.(md|markdown|txt|rst|org|pdf|docx)$/i, MAX_BINARY_FILE = 25_000_000, MAX_BINARY_PER_RUN = 200; // PDF and Word files are read too when a reader is given

export function collectDocuments({ root, folders, isSecretPath, isStudentPath, pattern = TEXT, maxBytes = MAX_FILE }) {
  const files = [], refused = [];
  let held = 0;
  for (const f of folders) {
    const abs = resolve(root, f.replace(/^\/+/, ''));
    if (abs !== root && !abs.startsWith(`${root}${sep}`)) { refused.push(`${f} (outside the workspace)`); continue; }
    if (isSecretPath(abs) || isStudentPath(abs) || isSecretPath(`${abs}/`) || isStudentPath(`${abs}/`)) { refused.push(`${f} (walled: secrets or student data)`); continue; }
    let st; try { st = lstatSync(abs); } catch { refused.push(`${f} (not found)`); continue; }
    if (!st.isDirectory()) { refused.push(`${f} (not a folder)`); continue; }
    const walk = (dir) => {
      let names; try { names = readdirSync(dir); } catch { return; }
      for (const n of names) {
        if (files.length >= MAX_FILES) return;
        const p = join(dir, n); let s; try { s = lstatSync(p); } catch { continue; }
        if (s.isSymbolicLink()) continue; // never followed: a link could point behind a wall
        if (s.isDirectory()) { if (!SKIP_DIR.test(n) && !isSecretPath(`${p}/`) && !isStudentPath(`${p}/`)) walk(p); continue; }
        if (!s.isFile() || !pattern.test(n) || s.size > maxBytes) continue;
        if (isSecretPath(p) || isStudentPath(p)) { held++; continue; }
        files.push(relative(root, p));
      }
    };
    walk(abs);
  }
  return { files, refused, held, capped: files.length >= MAX_FILES };
}

export const indexDocuments = {
  id: 'index-documents', builtin: true, label: 'Index documents', schedule: { cron: '45 2 * * *' }, needs: 'the bundled Memory module',
  about: 'Makes the workspace folders you choose searchable next to the vault (text, markdown, PDF and Word files). Secret files, student data and any file whose text looks like it holds a secret are always left out.',
  settings: [{ key: 'folders', label: 'Folders in your workspace (one per line)', type: 'list', default: [], max: 20 }],
  available: (ctx) => !!ctx.documents,
  async run({ settings, ctx }) {
    const { root, out, isSecretPath, isStudentPath, extract = null, cacheDir = null } = ctx.documents;
    if (!settings.folders?.length) { if (existsSync(out)) for (const n of readdirSync(out)) rmSync(join(out, n), { recursive: true, force: true }); return { ok: true, detail: 'no folders chosen' }; }
    const r = collectDocuments({ root, folders: settings.folders, isSecretPath, isStudentPath, ...(extract ? { pattern: WITH_DOCS, maxBytes: MAX_BINARY_FILE } : {}) });
    // rebuild the copy from scratch each run, so a file you deleted (or that became walled) disappears from search too
    mkdirSync(out, { recursive: true }); const tmp = `${out}/.next`; rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
    // Whatever the path says, a file whose text looks like it holds a secret (a password in a plain note) is not copied: search is open to every engine.
    let copied = 0, copiedDocs = 0, readDocs = 0, deferred = 0; const secretish = [], unreadable = [], scans = [], used = new Set();
    if (cacheDir) mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    for (const f of r.files) {
      let data = readFileSync(join(root, f)), isDoc = false;
      if (BINARY.test(f)) { // a PDF or Word file: its text, from the cache when the file has not changed (reading a PDF is not free)
        if (!extract) continue;
        if (readDocs >= MAX_BINARY_PER_RUN) { deferred++; continue; }
        const st = lstatSync(join(root, f)), key = createHash('sha256').update(`${f}:${st.size}:${st.mtimeMs}`).digest('hex'), cf = cacheDir ? join(cacheDir, `${key}.txt`) : null;
        let text = cf && existsSync(cf) ? readFileSync(cf, 'utf8') : null;
        if (text === null) {
          const x = await extract(f, data); if (x.reason) { (/scan/.test(x.reason) ? scans : unreadable).push(f); continue; } // a scan needs OCR, which this nightly job does not do
          text = x.text; if (cf) { writeFileSync(cf, text, { mode: 0o600 }); chmodSync(cf, 0o600); }
        }
        if (cf) used.add(`${key}.txt`);
        readDocs++; isDoc = true; data = Buffer.from(`# ${f.split('/').pop().replace(/\.[^.]+$/, '')}\n\n${text}\n`);
      }
      if (SECRET_LIKE.test(data.toString('utf8'))) { secretish.push(f); continue; }
      const dst = join(tmp, `${f}${/\.(md|markdown)$/i.test(f) ? '' : '.md'}`); mkdirSync(dirname(dst), { recursive: true }); writeFileSync(dst, data); copied++; if (isDoc) copiedDocs++;
    }
    if (cacheDir) for (const n of readdirSync(cacheDir)) if (n.endsWith('.txt') && !used.has(n)) rmSync(join(cacheDir, n), { force: true }); // files that changed or went away
    for (const n of readdirSync(out)) if (n !== '.next') rmSync(join(out, n), { recursive: true, force: true });
    for (const n of readdirSync(tmp)) renameSync(join(tmp, n), join(out, n));
    rmSync(tmp, { recursive: true, force: true });
    await ctx.reindex?.().catch(() => {});
    const parts = [`${copied} file${copied === 1 ? '' : 's'}${copiedDocs ? ` (${copiedDocs} PDF or Word)` : ''}`, scans.length ? `${scans.length} scanned PDF${scans.length === 1 ? ' is' : 's are'} not searchable here (${scans.slice(0, 3).join(', ')}${scans.length > 3 ? ', …' : ''}): reading scans takes OCR, which happens when you import them from Settings > Memory > Add to memory` : '', unreadable.length ? `${unreadable.length} PDF or Word file${unreadable.length === 1 ? '' : 's'} could not be read (${unreadable.slice(0, 3).join(', ')}${unreadable.length > 3 ? ', …' : ''})` : '', deferred ? `${deferred} more PDF or Word files wait for the next run (${MAX_BINARY_PER_RUN} per run)` : '', r.held ? `${r.held} walled files left out` : '', secretish.length ? `${secretish.length} left out because they look like they hold a secret (${secretish.slice(0, 3).join(', ')}${secretish.length > 3 ? ', …' : ''})` : '', r.capped ? `stopped at ${MAX_FILES}` : '', r.refused.length ? `refused: ${r.refused.join(', ')}` : ''].filter(Boolean);
    return { ok: !r.refused.length, detail: parts.join('; ') };
  },
};
