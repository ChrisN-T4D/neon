#!/usr/bin/env node
// One version for all of Neon: the web/server, the phone app and its gateway, and the PC tray and node. VERSION (repo root) is the source.
// This writes it into every file a build reads it from, and `check` names each one that differs (app/test/version-sync.test.mjs runs it, so
// the suite fails when they drift). A release is one tag, vX.Y.Z, carrying the phone APK and the PC installer built from that commit.
//   node tools/version.mjs              print the version
//   node tools/version.mjs check        exit 1 and list what differs
//   node tools/version.mjs set 0.9.14   write it everywhere (then build the APK and the PC installer, and tag)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SEMVER = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
// Android needs a whole number that grows with every release: 0.9.13 -> 9013, 1.2.3 -> 1002003 (the 0.9.x APKs before this used 90..102).
export const androidCode = (v) => { const [a, b, c] = v.split('.').map(Number); return a * 1_000_000 + b * 1_000 + c; };

// package.json: only the top-level "version" line changes, so each file keeps its own layout.
const pkg = {
  read: (t) => JSON.parse(t).version,
  write: (t, v) => t.replace(/^(\s{2}"version":\s*")[^"]*(")/m, `$1${v}$2`),
};
// package-lock.json: the top level and the root package must agree; npm writes this layout itself.
const lock = {
  read: (t) => { const j = JSON.parse(t); return j.version === j.packages?.['']?.version ? j.version : `${j.version} / ${j.packages?.['']?.version}`; },
  write: (t, v) => { const j = JSON.parse(t); j.version = v; if (j.packages?.['']) j.packages[''].version = v; return JSON.stringify(j, null, 2) + '\n'; },
};

export const PLACES = [
  { file: 'VERSION', what: 'the source', read: (t) => t.trim(), write: (_t, v) => `${v}\n` },
  { file: 'package.json', what: 'the Neon server (it reports this one)', ...pkg },
  { file: 'package-lock.json', what: 'the Neon server lock', ...lock },
  { file: 'v1/package.json', what: 'Neon 1.0 core package', ...pkg },
  { file: 'v1/devices/node/lib/base.mjs', what: 'Neon 1.0 PC/Linux node bundle',
    read: (t) => t.match(/^export const VERSION = '([^']*)';/m)?.[1], write: (t, v) => t.replace(/^export const VERSION = '[^']*';/m, `export const VERSION = '${v}';`) },
  { file: 'app/devices/agents/node/lib/base.mjs', what: 'the PC/Linux node (reported at every hello)',
    read: (t) => t.match(/^export const VERSION = '([^']*)';/m)?.[1], write: (t, v) => t.replace(/^export const VERSION = '[^']*';/m, `export const VERSION = '${v}';`) },
  { file: 'app/devices/agents/tray/package.json', what: 'the Windows tray app and its installer', ...pkg },
  { file: 'app/devices/agents/tray/package-lock.json', what: 'the Windows tray lock', ...lock },
  { file: 'modules/phone/gateway/pyproject.toml', what: 'the phone gateway',
    read: (t) => t.match(/^\[project\]\n(?:(?!\[)[^\n]*\n)*?version = "([^"]*)"/m)?.[1],
    write: (t, v) => t.replace(/^(\[project\]\n(?:(?!\[)[^\n]*\n)*?version = ")[^"]*(")/m, `$1${v}$2`) },
  { file: 'modules/phone/gateway/uv.lock', what: 'the phone gateway lock',
    read: (t) => t.match(/^name = "phone-gateway"\nversion = "([^"]*)"/m)?.[1], write: (t, v) => t.replace(/^(name = "phone-gateway"\nversion = ")[^"]*(")/m, `$1${v}$2`) },
  { file: 'modules/phone/android/version.properties', what: 'the phone app (Gradle reads it)',
    read: (t) => { const n = t.match(/^versionName=(.*)$/m)?.[1]?.trim(), c = t.match(/^versionCode=(\d+)$/m)?.[1]; return n && c && Number(c) === androidCode(n) ? n : `${n} (code ${c})`; },
    write: (_t, v) => `# Written by tools/version.mjs from VERSION at the repo root. Do not edit by hand.\nversionName=${v}\nversionCode=${androidCode(v)}\n` },
];

const text = (root, f) => { try { return readFileSync(join(root, f), 'utf8'); } catch { return null; } };

export function current(root = ROOT) { return (text(root, 'VERSION') ?? '').trim(); }

// -> [{ file, what, found }] for every place that does not carry VERSION (found is null when the file or its version line is missing).
export function check(root = ROOT) {
  const v = current(root), out = [];
  if (!SEMVER.test(v)) return [{ file: 'VERSION', what: 'the source', found: v || null }];
  for (const p of PLACES.slice(1)) {
    const t = text(root, p.file); let found = null;
    if (t !== null) { try { found = p.read(t) ?? null; } catch { found = null; } }
    if (found !== v) out.push({ file: p.file, what: p.what, found });
  }
  return out;
}

// Writes v into every place; returns the files it changed. A missing file or version line is an error, never skipped.
export function set(v, root = ROOT) {
  if (!SEMVER.test(String(v))) throw new Error(`not a version like 0.9.14: ${v}`);
  const changed = [];
  for (const p of PLACES) {
    const t = text(root, p.file);
    if (t === null && p.file !== 'VERSION' && !p.file.endsWith('version.properties')) throw new Error(`${p.file} is missing`);
    const next = p.write(t ?? '', v);
    if (p.read(next) !== v) throw new Error(`could not write the version into ${p.file}`);
    if (next !== t) { writeFileSync(join(root, p.file), next); changed.push(p.file); }
  }
  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd) console.log(current());
  else if (cmd === 'check') {
    const bad = check();
    if (!bad.length) console.log(`all parts of Neon are at ${current()}`);
    else { console.error(`VERSION is ${current() || '(empty)'}, but:`); for (const b of bad) console.error(`  ${b.file} (${b.what}): ${b.found ?? 'missing'}`); console.error('Fix: node tools/version.mjs set <version>'); process.exit(1); }
  } else if (cmd === 'set') {
    try { const c = set(arg); console.log(c.length ? `set ${arg} in:\n  ${c.join('\n  ')}` : `already ${arg} everywhere`); }
    catch (e) { console.error(e.message); process.exit(1); }
  } else { console.error('usage: node tools/version.mjs [check | set X.Y.Z]'); process.exit(2); }
}
