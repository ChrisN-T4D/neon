import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import url from 'node:url';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const SELF = 'test/sanitize.test.mjs';

const TRACKED_DIRS = ['src', 'web', 'bin', 'systemd', 'test', 'devices'];
const ROOT_FILES = ['README.md', 'package.json', '.gitignore'];
const CONFIG_EXAMPLES = fs.readdirSync(path.join(ROOT, 'config')).filter((f) => f.endsWith('.example.json'));
const SOUL_DEFAULT = path.join(ROOT, 'config', 'soul.default.md');

const EXTENSIONS = new Set(['.mjs', '.js', '.html', '.css', '.md', '.json', '.service', '.sh', '.ps1']);

const GENERIC_PATTERNS = [
  /\b192\.168\.\d+\.\d+\b/,
  /\b100\.\d+\.\d+\.\d+\b/,
  /sk-ant-[A-Za-z0-9_-]{10,}/,
  /gh[po]_[A-Za-z0-9]{20,}/,
  /AIza[0-9A-Za-z_-]{30,}/,
];

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function loadLocalPrivatePatterns() {
  const file = path.join(os.homedir(), '.config', 'neon', 'private-words.txt');
  if (!fs.existsSync(file)) return [];
  const words = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  return words.map((w) => {
    const pre = /^[A-Za-z0-9]/.test(w) ? '(?<![A-Za-z0-9])' : '';
    const post = /[A-Za-z0-9]$/.test(w) ? '(?![A-Za-z0-9])' : '';
    return new RegExp(`${pre}${escapeRe(w)}${post}`, 'i');
  });
}

function* walk(dir) {
  const entries = fs.readdirSync(dir);
  for (const entry of entries) {
    if (entry === 'node_modules' || entry === 'data') continue;
    const full = path.join(dir, entry);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      yield* walk(full);
    } else if (EXTENSIONS.has(path.extname(entry))) {
      yield full;
    }
  }
}

function collectFiles() {
  const files = [];
  for (const dir of TRACKED_DIRS) {
    const absDir = path.join(ROOT, dir);
    if (!fs.existsSync(absDir)) continue;
    for (const file of walk(absDir)) {
      const rel = path.relative(ROOT, file);
      if (rel === SELF) continue;
      files.push(file);
    }
  }

  for (const f of ROOT_FILES) {
    const absFile = path.join(ROOT, f);
    if (fs.existsSync(absFile)) files.push(absFile);
  }

  for (const example of CONFIG_EXAMPLES) {
    const absFile = path.join(ROOT, 'config', example);
    if (fs.existsSync(absFile)) files.push(absFile);
  }

  if (fs.existsSync(SOUL_DEFAULT)) files.push(SOUL_DEFAULT);

  return files;
}

function scanFile(file, patterns) {
  const rel = path.relative(ROOT, file);
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split('\n');
  const matches = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    for (const pattern of patterns) {
      if (pattern.test(lines[i])) {
        matches.push(`${rel}:${lineNum}: ${pattern.source}`);
      }
    }
  }

  return matches;
}

test('no personal/instance-specific patterns or secrets leak into tracked source, UI, tests, or docs', () => {
  const patterns = [...GENERIC_PATTERNS, ...loadLocalPrivatePatterns()];
  const files = collectFiles();
  const allMatches = [];

  for (const file of files) {
    allMatches.push(...scanFile(file, patterns));
  }

  if (allMatches.length > 0) {
    const msg = `Found ${allMatches.length} forbidden pattern(s):\n` + allMatches.join('\n');
    assert.fail(msg);
  }
});

test('v1/.gitignore excludes all machine-specific config files including credentials.json', () => {
  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  for (const req of ['data/', 'config/neon.json', 'config/engines.json', 'config/mcps.json', 'config/pages.json', 'config/projects.json', 'config/credentials.json']) {
    assert.ok(gi.includes(req), `v1/.gitignore must ignore ${req}`);
  }
});
