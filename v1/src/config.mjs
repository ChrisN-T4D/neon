import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const CONFIG_DIR = path.join(ROOT_DIR, 'config');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
// package.json is written by tools/version.mjs, so a release changes the number everywhere at once.
export const NEON_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version;

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(filePath, fallback = undefined) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

export function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

export function readTokenFile(tokenFile) {
  if (!tokenFile) return '';
  try {
    return fs.readFileSync(tokenFile, 'utf8').trim();
  } catch {
    return '';
  }
}

export function loadConfig(configDir = CONFIG_DIR) {
  return {
    neon: readJson(path.join(configDir, 'neon.json'), {}),
    engines: readJson(path.join(configDir, 'engines.json'), { engines: {} }),
    mcps: readJson(path.join(configDir, 'mcps.json'), { servers: {} }),
    pages: readJson(path.join(configDir, 'pages.json'), { pages: {} }),
    projects: readJson(path.join(configDir, 'projects.json'), { projects: [] }),
  };
}
