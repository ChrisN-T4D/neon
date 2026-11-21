// Index documents: the folders you choose in your workspace become searchable next to the vault (the "documents" collection in search).
// Neon copies the text files it may read into the search container's documents folder and asks search to re-index. The walls apply to every
// file: secret files and student data are never copied, whatever folder they sit in, and a folder that is itself walled is refused.
import { readdirSync, lstatSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, renameSync } from 'node:fs';
import { join, resolve, relative, dirname, sep } from 'node:path';

const TEXT = /\.(md|markdown|txt|rst|org)$/i;
const SKIP_DIR = /^(\.|node_modules$|__pycache__$|venv$|dist$|build$)/;
const MAX_FILE = 1_000_000, MAX_FILES = 5000;

export function collectDocuments({ root, folders, isSecretPath, isStudentPath }) {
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
        if (!s.isFile() || !TEXT.test(n) || s.size > MAX_FILE) continue;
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
  about: 'Makes the workspace folders you choose searchable next to the vault (text and markdown files). Secret files and student data are always left out.',
  settings: [{ key: 'folders', label: 'Folders in your workspace (one per line)', type: 'list', default: [], max: 20 }],
  available: (ctx) => !!ctx.documents,
  async run({ settings, ctx }) {
    const { root, out, isSecretPath, isStudentPath } = ctx.documents;
    if (!settings.folders?.length) { if (existsSync(out)) for (const n of readdirSync(out)) rmSync(join(out, n), { recursive: true, force: true }); return { ok: true, detail: 'no folders chosen' }; }
    const r = collectDocuments({ root, folders: settings.folders, isSecretPath, isStudentPath });
    // rebuild the copy from scratch each run, so a file you deleted (or that became walled) disappears from search too
    mkdirSync(out, { recursive: true }); const tmp = `${out}/.next`; rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
    for (const f of r.files) { const dst = join(tmp, `${f}${/\.(md|markdown)$/i.test(f) ? '' : '.md'}`); mkdirSync(dirname(dst), { recursive: true }); writeFileSync(dst, readFileSync(join(root, f))); }
    for (const n of readdirSync(out)) if (n !== '.next') rmSync(join(out, n), { recursive: true, force: true });
    for (const n of readdirSync(tmp)) renameSync(join(tmp, n), join(out, n));
    rmSync(tmp, { recursive: true, force: true });
    await ctx.reindex?.().catch(() => {});
    const parts = [`${r.files.length} file${r.files.length === 1 ? '' : 's'}`, r.held ? `${r.held} walled files left out` : '', r.capped ? `stopped at ${MAX_FILES}` : '', r.refused.length ? `refused: ${r.refused.join(', ')}` : ''].filter(Boolean);
    return { ok: !r.refused.length, detail: parts.join('; ') };
  },
};
