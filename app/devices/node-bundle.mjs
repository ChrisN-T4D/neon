// The node's own files, as Neon hands them to a paired Linux or macOS node that updates itself (Settings > Devices > Update; GET
// /node/update/bundle). The file list and the set hash come from the node's own ops/update.mjs, so both sides agree by construction.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { NODE_FILE, bundleHash } from './agents/node/ops/update.mjs';

export const NODE_DIR = fileURLToPath(new URL('./agents/node/', import.meta.url));

let cached = null; // { stamp, bundle }: the files only change when Neon itself is updated
export function nodeBundle({ dir = NODE_DIR } = {}) {
  const paths = ['agent.mjs', 'sandbox-iso.sh', 'neon-guard.ps1'].filter((p) => existsSync(join(dir, p)));
  for (const d of ['lib', 'ops']) for (const f of readdirSync(join(dir, d)).sort()) if (NODE_FILE.test(`${d}/${f}`)) paths.push(`${d}/${f}`);
  const stamp = paths.map((p) => `${p}:${statSync(join(dir, p)).mtimeMs}`).join('|');
  if (cached?.stamp === stamp && cached.dir === dir) return cached.bundle;
  const files = paths.map((p) => { const data = readFileSync(join(dir, p)); return { path: p, sha256: createHash('sha256').update(data).digest('hex'), data: data.toString('base64') }; });
  const version = readFileSync(join(dir, 'lib', 'base.mjs'), 'utf8').match(/^export const VERSION = '([^']*)';/m)?.[1] ?? null;
  const bundle = { version, sha256: bundleHash(files), files };
  cached = { stamp, dir, bundle };
  return bundle;
}
