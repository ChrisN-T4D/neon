// The sandbox on a paired device: a throwaway Linux workspace made by sandbox-iso.sh (namespaces, no network unless approved, none of the
// user's files). On Windows it runs inside WSL2.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WIN, MAX_READ, exec, refuse } from '../lib/base.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// ---- sandbox: a Linux sandbox (sandbox-iso.sh). On Windows it runs inside WSL2.
const WSL = WIN ? (process.env.NEON_WSL_DISTRO ? ['-d', process.env.NEON_WSL_DISTRO] : []) : null;
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const WS = /^[a-z0-9][a-z0-9-]{0,39}$/; const wsName = (w) => { if (!WS.test(w ?? '')) refuse('workspace name: lowercase letters, digits, hyphens, up to 40'); return w; };
const relPath = (r) => { if (typeof r !== 'string' || !r || r.startsWith('/') || /^[A-Za-z]:/.test(r) || r.split(/[\\/]/).includes('..') || r.length > 300) refuse('path must be relative to the workspace, without ..'); return r.replace(/\\/g, '/'); };
// A sh script run on the Linux side; the arguments travel base64-encoded so no quoting can go wrong (this also covers Windows' wsl.exe argument parsing)
async function linux(script, { input, timeout = 60 } = {}) {
  if (WIN) return exec('wsl.exe', [...WSL, '-e', 'sh', '-c', script], { input, timeout });
  return exec('sh', ['-c', script], { input, timeout });
}
const dec = (v) => `$(printf %s ${b64(v)} | base64 -d)`;
async function ensureIso() {
  const script = readFileSync(join(HERE, '..', 'sandbox-iso.sh'), 'utf8'); const r = await linux('mkdir -p "$HOME/.neon/bin" && cat > "$HOME/.neon/bin/sandbox-iso.sh" && chmod 755 "$HOME/.neon/bin/sandbox-iso.sh"', { input: script });
  if (r.code) throw new Error(`could not prepare the sandbox: ${r.stderr.slice(0, 200)}`);
}
let isoReady = null;
async function sandbox(op, a) {
  const ws = wsName(a.workspace); const dir = `"$HOME/.neon/sandboxes/${ws}"`;
  if (op === 'sandbox_run') {
    if (typeof a.command !== 'string' || !a.command.trim() || a.command.length > 8000) refuse('command must be 1-8000 characters');
    isoReady ??= ensureIso().catch((e) => { isoReady = null; throw e; }); await isoReady;
    const secs = Math.min(Math.max(Number(a.timeout) || 120, 1), 600);
    return linux(`mkdir -p ${dir} && C=${dec(a.command)} && exec sh "$HOME/.neon/bin/sandbox-iso.sh" ${dir} ${a.network ? 1 : 0} ${secs} -- "$C"`, { timeout: secs + 15 });
  }
  if (op === 'sandbox_put') { const p = relPath(a.path); if (typeof a.content !== 'string' || a.content.length > 1_000_000) refuse('content must be text under 1 MB'); const r = await linux(`P=${dec(p)}; D=${dir}; mkdir -p "$(dirname "$D/$P")" && cat > "$D/$P"`, { input: a.content }); if (r.code) throw new Error(r.stderr); return { bytes: Buffer.byteLength(a.content) }; }
  if (op === 'sandbox_get') { const p = relPath(a.path); const r = await linux(`P=${dec(p)}; head -c ${MAX_READ} ${dir}/"$P"`); if (r.code) throw new Error(`no such file in the workspace: ${p}`); return { text: r.stdout }; }
  if (op === 'sandbox_list') { const r = await linux(`test -d ${dir} && find ${dir} -maxdepth 4 -printf '%y %P (%s bytes)\\n' | head -300 || echo '(empty: the workspace has not been used yet)'`); return { text: r.stdout }; }
  if (op === 'sandbox_clean') { await linux(`rm -rf ${dir}`); return { removed: ws }; }
  if (op === 'sandbox_sweep') { await linux(`find "$HOME/.neon/sandboxes" -mindepth 1 -maxdepth 1 -mmin +${Math.round((Number(a.hours) || 24) * 60)} -exec rm -rf {} + 2>/dev/null; true`); return { ok: true }; }
}

export { sandbox as sandboxIso };
