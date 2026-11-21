// The sandbox containers (sandbox, sandbox-net): this container IS the sandbox, so a workspace is just a folder in the shared scratch volume.
import { writeFileSync, existsSync, mkdirSync, statSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MAX_READ, SAFE_ENV, exec, refuse } from '../lib/base.mjs';

export const SANDBOX_DIR = process.env.NEON_SANDBOX_DIR || '/sandbox';
const WS = /^[a-z0-9][a-z0-9-]{0,39}$/; const wsDir = (w) => { if (!WS.test(w ?? '')) refuse('workspace name: lowercase letters, digits, hyphens, up to 40'); return join(SANDBOX_DIR, w); };
const relPath = (r) => { if (typeof r !== 'string' || !r || r.startsWith('/') || r.split(/[\\/]/).includes('..') || r.length > 300) refuse('path must be relative to the workspace, without ..'); return r; };
async function sandbox(op, a) {
  const dir = op === 'sandbox_sweep' ? null : wsDir(a.workspace);
  if (op === 'sandbox_run') {
    if (typeof a.command !== 'string' || !a.command.trim() || a.command.length > 8000) refuse('command must be 1-8000 characters');
    const secs = Math.min(Math.max(Number(a.timeout) || 120, 1), 600); mkdirSync(dir, { recursive: true });
    // Hard limits inside the run: cpu time, memory, file size. The container has no network unless it is the sandbox-net node.
    return exec('bash', ['-c', 'ulimit -t 300 -v 4194304 -f 512000; exec bash -c "$1"', 'bash', a.command], { cwd: dir, timeout: secs, env: { ...SAFE_ENV, HOME: dir, TMPDIR: '/tmp' } });
  }
  if (op === 'sandbox_put') { const p = join(dir, relPath(a.path)); if (typeof a.content !== 'string' || a.content.length > 1_000_000) refuse('content must be text under 1 MB'); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, a.content); return { bytes: Buffer.byteLength(a.content) }; }
  if (op === 'sandbox_get') { const p = join(dir, relPath(a.path)); if (!existsSync(p) || !statSync(p).isFile()) refuse(`no such file in the workspace: ${a.path}`); if (statSync(p).size > MAX_READ) refuse(`file is ${statSync(p).size} bytes; the limit is ${MAX_READ}`); return { text: readFileSync(p, 'utf8') }; }
  if (op === 'sandbox_list') {
    if (!existsSync(dir)) return { text: '(empty: the workspace has not been used yet)' };
    const out = []; const walk = (p, rel, depth) => { for (const e of readdirSync(p, { withFileTypes: true })) { if (out.length >= 300) return; const r = rel ? `${rel}/${e.name}` : e.name, full = join(p, e.name); let size = 0; try { size = statSync(full).size; } catch {} out.push(`${e.isDirectory() ? 'd' : 'f'} ${r} (${size} bytes)`); if (e.isDirectory() && depth < 4) walk(full, r, depth + 1); } };
    walk(dir, '', 1); return { text: out.join('\n') || '(empty)' };
  }
  if (op === 'sandbox_clean') { rmSync(dir, { recursive: true, force: true }); return { removed: a.workspace }; }
  if (op === 'sandbox_sweep') {
    const hours = Number(a.hours) || 24; if (!existsSync(SANDBOX_DIR)) return { ok: true };
    for (const e of readdirSync(SANDBOX_DIR)) { const p = join(SANDBOX_DIR, e); try { if (Date.now() - statSync(p).mtimeMs > hours * 3600e3) rmSync(p, { recursive: true, force: true }); } catch {} }
    return { ok: true };
  }
  refuse(`unknown sandbox operation '${op}'`);
}


export { sandbox as sandboxContainer };
