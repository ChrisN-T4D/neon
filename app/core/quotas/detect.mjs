import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { homedir } from 'node:os';

// Which coding CLIs are installed, and where. A CLI is a definition { id, label, bins }; add one here and it is looked for everywhere.
// A "place" is somewhere a CLI can live: { id, kind: 'server' | 'node' | 'engines', detect(defs) -> { [cliId]: { version, path } | null } }.
// Detection runs `<bin> --version` only (a fixed argv, no shell, output never stored beyond the version number).
export const CLI_DEFS = [
  { id: 'claude', label: 'Claude', bins: ['claude'] },
  { id: 'codex', label: 'Codex', bins: ['codex'] },
  { id: 'opencode', label: 'OpenCode', bins: ['opencode'] },
  { id: 'qwen', label: 'Qwen', bins: ['qwen'] },
  { id: 'agy', label: 'Antigravity', bins: ['agy'] },
];
export const BIN_NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/i; // a name sent to a node must be a plain program name

// "claude 2.1.3 (Claude Code)", "codex-cli 0.46.0", "v1.2.3", "1.4.2-beta.1": the first dotted number on the first non-empty line.
export function parseVersion(text) {
  const line = String(text ?? '').split('\n').find((l) => l.trim()) ?? '';
  return /\bv?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/.exec(line)?.[1] ?? null;
}

const run = (file, args, timeout = 8000) => new Promise((resolve) => {
  const p = execFile(file, args, { timeout, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}\n${stderr}` }));
  try { p.stdin?.end(); } catch { /* nothing to feed */ }
});

async function onPath(name, dirs) {
  for (const d of dirs) { const f = join(d, name); try { await access(f, constants.X_OK); return f; } catch { /* next directory */ } }
  return null;
}

// The Neon server itself. `extra` adds argv prefixes to try when the program is not on PATH: { codex: [[process.execPath, '/opt/.../codex.js']] }.
export function serverPlace({ id = 'server', exec = run, dirs = null, extra = {} } = {}) {
  const searchDirs = dirs ?? [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), join(homedir(), '.local', 'bin')];
  return {
    id, kind: 'server',
    async detect(defs) {
      const out = {};
      for (const def of defs) {
        out[def.id] = null;
        const tries = [];
        for (const b of def.bins) { const f = await onPath(b, searchDirs); if (f) tries.push({ argv: [f], path: f }); }
        for (const argv of extra[def.id] ?? []) tries.push({ argv, path: argv.at(-1) });
        for (const t of tries) {
          const r = await exec(t.argv[0], [...t.argv.slice(1), '--version']);
          if (r.ok) { out[def.id] = { version: parseVersion(r.out), path: t.path }; break; }
        }
      }
      return out;
    },
  };
}

// The engines container (Docker): the shell cannot run its programs, but its agent reports which are installed (no version).
export function statusPlace({ id = 'engines', status }) {
  return { id, kind: 'engines', async detect(defs) { const st = await status(); if (!st) throw new Error('not answering'); return Object.fromEntries(defs.map((d) => [d.id, st[d.id]?.installed ? { version: null, path: null } : null])); } };
}

// A paired device: one `info` call carries the program names; the node answers with { clis: { name: version | null } } (older nodes send no clis: nothing found).
export function nodePlace({ id, nodeOp }) {
  return {
    id, kind: 'node',
    async detect(defs) {
      const names = [...new Set(defs.flatMap((d) => d.bins).filter((b) => BIN_NAME.test(b)))];
      const info = await nodeOp(id, 'info', { clis: names }, 40000), found = info?.clis && typeof info.clis === 'object' ? info.clis : {};
      return Object.fromEntries(defs.map((d) => {
        const bin = d.bins.find((b) => Object.hasOwn(found, b) && found[b] !== null && found[b] !== undefined);
        const v = bin ? found[bin] : null;
        return [d.id, bin ? { version: typeof v === 'string' ? parseVersion(v) ?? v.slice(0, 40) : (typeof v?.version === 'string' ? v.version.slice(0, 40) : null), path: null } : null];
      }));
    },
  };
}

// Detection is cached: installs change rarely and a node call is slow. A place that fails keeps its last answer, marked unreachable.
export function createDetector({ defs = CLI_DEFS, places, ttlMs = 10 * 60_000, now = Date.now }) {
  const cache = new Map(); // place id -> { at, found, reachable, error }
  async function refreshPlace(p) {
    try { cache.set(p.id, { at: now(), found: await p.detect(defs), reachable: true, error: null }); }
    catch (e) { const old = cache.get(p.id); cache.set(p.id, { at: now(), found: old?.found ?? {}, reachable: false, error: String(e?.message || e).slice(0, 120), failedAt: now() }); }
  }
  const refreshing = new Map(); // place id -> the refresh in flight, so a place is never asked twice at once
  const refresh = (p) => { if (!refreshing.has(p.id)) refreshing.set(p.id, refreshPlace(p).finally(() => refreshing.delete(p.id))); return refreshing.get(p.id); };
  // -> [{ cli: def, installs: [{ where, kind, version, path, reachable }] }], only CLIs found somewhere.
  async function detect() {
    const list = typeof places === 'function' ? await places() : places;
    const live = new Set(list.map((p) => p.id));
    for (const k of [...cache.keys()]) if (!live.has(k)) cache.delete(k); // an unpaired node is gone
    const due = list.filter((p) => { const c = cache.get(p.id); return !c || now() - c.at >= ttlMs; });
    // A place never asked has nothing to show yet, so the caller waits for it (the quota snapshot gives up on its own budget). A place asked before keeps showing its last
    // answer while it is asked again behind this call: a slow PC must not make every reading wait for it, or Home say "quotas did not answer" every ten minutes.
    for (const p of due) if (cache.has(p.id)) refresh(p);
    const first = due.filter((p) => !cache.has(p.id));
    if (first.length) await Promise.all(first.map(refresh));
    return defs.map((cli) => ({
      cli, installs: list.flatMap((p) => { const c = cache.get(p.id), f = c?.found?.[cli.id]; return f ? [{ where: p.id, kind: p.kind, version: f.version ?? null, path: f.path ?? null, reachable: c.reachable }] : []; }),
    })).filter((x) => x.installs.length);
  }
  return { detect, idle: () => Promise.all([...refreshing.values()]).then(() => {}), _cache: cache }; // idle(): every refresh that is running has finished (for tests)
}
