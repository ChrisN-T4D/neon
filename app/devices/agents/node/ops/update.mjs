// Updating this node to Neon's version (Settings > Devices > Update). Neon, its phone app and the PCs share one version.
// Linux and macOS: Neon's node files come over this node's own authenticated link (GET /node/update/bundle). Each is checked against its
//   SHA-256 and the whole set against the hash Neon put in the call; the running files are kept in .previous/, the new ones are written beside
//   them and renamed into place, and the node exits so its service (systemd, Restart=always) starts it again on the new code.
// Windows: the tray app carries the node and copies it in at every start, so the update is the whole installer (GET /node/update/installer),
//   checked against its SHA-256, saved to the temp folder and run silently (/S --force-run): it closes the tray and this node, installs, and
//   starts the tray again. Pairing and settings live in ~/.neon-node and are never touched.
import { createHash } from 'node:crypto';
import { writeFileSync, renameSync, mkdirSync, cpSync, rmSync, existsSync, createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VERSION, WIN, CFG, refuse, log } from '../lib/base.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The only names an update may write, relative to the node's folder.
export const NODE_FILE = /^(agent\.mjs|sandbox-iso\.sh|neon-guard\.ps1|(lib|ops)\/[A-Za-z0-9_-]+\.mjs)$/;
const sha = (b) => createHash('sha256').update(b).digest('hex');
// One hash for the whole set of files (Neon puts it in the call; the node checks what it got against it).
export const bundleHash = (files) => sha(files.map((f) => `${f.path}\t${f.sha256}\n`).sort().join(''));
const SEMVER = /^\d+\.\d+\.\d+$/;

// Something starts this node again when it exits: systemd (INVOCATION_ID) on Linux; on Windows the update goes through the installer instead.
export const supervised = () => !!(process.env.INVOCATION_ID || process.env.NEON_NODE_SUPERVISED);
export const canUpdate = () => CFG.mode === 'paired' && (WIN || supervised());

export async function update(a = {}, { fetchImpl = fetch, root = ROOT, exit = (c) => process.exit(c), spawnImpl = spawn, win = WIN, temp = tmpdir() } = {}) {
  if (!SEMVER.test(String(a.version ?? ''))) refuse('update: Neon did not say which version');
  if (a.version === VERSION) return { updated: false, version: VERSION, note: 'already at this version' };
  const auth = { authorization: `Bearer ${CFG.token}` };
  if (win) return windows(a, { fetchImpl, auth, spawnImpl, temp });
  if (!supervised()) refuse('this node is not running as a service (systemd), so nothing would start it again after an update: update it by hand');
  const r = await fetchImpl(`${CFG.url}/node/update/bundle`, { headers: auth, signal: AbortSignal.timeout(60000) });
  if (!r.ok) refuse(`update: Neon answered ${r.status} for the node files`);
  const b = await r.json();
  if (b.version !== a.version) refuse(`update: Neon offered ${b.version}, not ${a.version}`);
  const files = (Array.isArray(b.files) ? b.files : []).map((f) => ({ path: String(f.path), sha256: String(f.sha256), data: Buffer.from(String(f.data ?? ''), 'base64') }));
  if (!files.some((f) => f.path === 'agent.mjs') || !files.some((f) => f.path === 'lib/base.mjs')) refuse('update: the node files are incomplete');
  for (const f of files) {
    if (!NODE_FILE.test(f.path)) refuse(`update: refusing an unexpected file name (${f.path.slice(0, 60)})`);
    if (sha(f.data) !== f.sha256) refuse(`update: ${f.path} does not match its checksum`);
  }
  const h = bundleHash(files);
  if (h !== a.sha256 || h !== b.sha256) refuse('update: the node files do not match what Neon announced');
  // keep what runs now (to go back by hand: copy .previous/ over the folder and restart the service), then put the new files in place
  const prev = join(root, '.previous'); rmSync(prev, { recursive: true, force: true }); mkdirSync(prev, { recursive: true });
  for (const p of ['agent.mjs', 'lib', 'ops', 'sandbox-iso.sh', 'neon-guard.ps1']) if (existsSync(join(root, p))) cpSync(join(root, p), join(prev, p), { recursive: true });
  const target = (p) => join(root, ...p.split('/'));
  for (const f of files) { mkdirSync(dirname(target(f.path)), { recursive: true }); writeFileSync(`${target(f.path)}.new`, f.data); }
  for (const f of files) renameSync(`${target(f.path)}.new`, target(f.path));
  log(`updated from ${VERSION} to ${b.version}; restarting`);
  setTimeout(() => exit(0), 1500); // after the answer has gone back to Neon; the service starts the new code
  return { updated: true, from: VERSION, to: b.version, restarting: true };
}

async function windows(a, { fetchImpl, auth, spawnImpl, temp }) {
  const want = a.installer ?? {};
  if (!/^[0-9a-f]{64}$/.test(String(want.sha256 ?? ''))) refuse('update: Neon did not say which installer to expect');
  const r = await fetchImpl(`${CFG.url}/node/update/installer`, { headers: auth, signal: AbortSignal.timeout(15 * 60000) });
  if (!r.ok || !r.body) refuse(`update: Neon answered ${r.status} for the installer`);
  const file = join(temp, `neon-pc-setup-${a.version}.exe`), h = createHash('sha256');
  await pipeline(Readable.fromWeb(r.body), new Transform({ transform(c, _e, cb) { h.update(c); cb(null, c); } }), createWriteStream(file));
  if (h.digest('hex') !== want.sha256) { rmSync(file, { force: true }); refuse('update: the installer does not match its checksum'); }
  // The tray runs this node with ELECTRON_RUN_AS_NODE; the installer must not pass that on, or the tray it starts again would run as plain Node.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('NEON_NODE_')));
  const child = spawnImpl(file, ['/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.unref?.();
  log(`running the ${a.version} installer; the tray app closes and starts again on the new version`);
  return { updated: true, from: VERSION, to: a.version, installer: true };
}
