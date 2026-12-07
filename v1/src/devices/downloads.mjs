import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT_DIR } from '../config.mjs';

export const APK_NAME = 'neon-phone.apk';
export const PC_INSTALLER_NAME = 'neon-pc-setup.exe';
export const NODE_DIR = path.join(ROOT_DIR, 'devices', 'node');

const NODE_FILE = /^(agent\.mjs|sandbox-iso\.sh|neon-guard\.ps1|(lib|ops)\/[A-Za-z0-9_-]+\.mjs)$/;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function bundleHash(files) {
  return sha256(
    files
      .map((f) => `${f.path}\t${f.sha256}\n`)
      .sort()
      .join('')
  );
}

export function createDownloadStore({ dirs = [], name = APK_NAME } = {}) {
  let cache = null;
  const find = () => {
    for (const d of dirs) {
      if (!d) continue;
      const f = path.join(d, name);
      try {
        if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
      } catch {
        // try next directory
      }
    }
    return null;
  };

  return {
    info() {
      const f = find();
      if (!f) {
        return { available: false, name };
      }
      const st = fs.statSync(f);
      const stamp = `${f}:${st.mtimeMs}:${st.size}`;
      if (cache?.stamp !== stamp) {
        cache = { stamp, sha256: sha256(fs.readFileSync(f)) };
      }
      return {
        available: true,
        name,
        size: st.size,
        sha256: cache.sha256,
        builtAt: new Date(st.mtimeMs).toISOString(),
        url: `/downloads/${name}`,
      };
    },
    open() {
      const f = find();
      if (!f) return null;
      const st = fs.statSync(f);
      return { stream: fs.createReadStream(f), size: st.size };
    },
  };
}

let cachedBundle = null;

export function buildNodeBundle({ dir = NODE_DIR } = {}) {
  const paths = ['agent.mjs', 'sandbox-iso.sh', 'neon-guard.ps1'].filter((p) => fs.existsSync(path.join(dir, p)));
  for (const sub of ['lib', 'ops']) {
    const subDir = path.join(dir, sub);
    if (!fs.existsSync(subDir)) continue;
    for (const f of fs.readdirSync(subDir).sort()) {
      if (NODE_FILE.test(`${sub}/${f}`)) paths.push(`${sub}/${f}`);
    }
  }
  const stamp = paths.map((p) => `${p}:${fs.statSync(path.join(dir, p)).mtimeMs}`).join('|');
  if (cachedBundle?.stamp === stamp && cachedBundle.dir === dir) return cachedBundle.bundle;
  const files = paths.map((p) => {
    const data = fs.readFileSync(path.join(dir, p));
    return { path: p, sha256: sha256(data), data: data.toString('base64') };
  });
  const basePath = path.join(dir, 'lib', 'base.mjs');
  const version = fs.existsSync(basePath)
    ? fs.readFileSync(basePath, 'utf8').match(/^export const VERSION = '([^']*)';/m)?.[1] ?? null
    : null;
  const bundle = { version, sha256: bundleHash(files), files };
  cachedBundle = { stamp, dir, bundle };
  return bundle;
}

export async function streamDownloadFile(res, fileObj, { contentType, filename = null } = {}) {
  const headers = {
    'content-type': contentType || 'application/octet-stream',
    'content-length': fileObj.size,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
  if (filename) {
    headers['content-disposition'] = `attachment; filename="${filename}"`;
  }
  res.writeHead(200, headers);
  await new Promise((resolve) => {
    fileObj.stream.on('error', () => {
      res.destroy();
      resolve();
    });
    fileObj.stream.on('end', resolve);
    res.on('close', () => {
      fileObj.stream.destroy();
      resolve();
    });
    fileObj.stream.pipe(res);
  });
}
