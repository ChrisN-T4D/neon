// This repository is public. These checks keep two promises in code: every setting read from .env is listed in .env.example,
// and a machine's own addresses, folders and notes stay out of the tracked files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (f) => readFileSync(`${root}${f}`, 'utf8');
const composeFiles = readdirSync(root).filter((f) => /^compose.*\.yaml$/.test(f));
const code = (f) => read(f).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const listed = new Set([...read('.env.example').matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));

test('.env.example lists every variable the compose files read', () => {
  const used = composeFiles.flatMap((f) => [...code(f).matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1])).filter((v) => v !== 'HOME');
  assert.ok(used.length > 10);
  assert.deepEqual([...new Set(used)].filter((v) => !listed.has(v)).sort(), []);
});

test('.env.example lists every key ./neon setup writes into .env', () => {
  const block = /cat > "\$ENV_FILE" <<ENV\n([\s\S]*?)\nENV\n/.exec(read('neon'));
  assert.ok(block, 'the .env block in ./neon was not found');
  const keys = [...block[1].matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  assert.deepEqual(keys.filter((k) => !listed.has(k)), []);
});

test('the compose files hold no private network addresses or home folders', () => {
  const found = composeFiles.flatMap((f) => (code(f).match(/\b(?:192\.168|10\.\d{1,3})\.\d{1,3}\.\d{1,3}\b|\/home\/(?!(?:neon|maint)\b)[a-z][a-z0-9_-]*/g) ?? []).map((m) => `${f}: ${m}`));
  assert.deepEqual(found, []);
});

test('no .env or side-config file is tracked', (t) => {
  if (!existsSync(`${root}.git`)) return t.skip('not a git checkout');
  const tracked = execFileSync('git', ['-C', root, 'ls-files'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n');
  assert.deepEqual(tracked.filter((f) => (/(^|\/)\.env($|\.)/.test(f) && !f.endsWith('.env.example')) || f.startsWith('side-config/')), []);
});
