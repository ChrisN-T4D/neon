// This repository is public. These checks keep two promises in code: every setting read from .env is listed in .env.example,
// and a machine's own addresses, folders and notes stay out of the tracked files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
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

// Names, host names and domains that must never be published are listed on the owner's machine, not here (listing them would publish them):
// ~/.config/neon/private-words.txt, or the file NEON_PRIVATE_WORDS names. One per line, any case; a word ends where letters and digits end, so name_x counts.
test('no tracked file contains a word from the local private list', (t) => {
  const list = process.env.NEON_PRIVATE_WORDS || `${homedir()}/.config/neon/private-words.txt`;
  if (!existsSync(list) || !existsSync(`${root}.git`)) return t.skip('no local private list on this machine');
  const words = readFileSync(list, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const pattern = words.map((w) => `${/^[A-Za-z0-9]/.test(w) ? '(?<![A-Za-z0-9])' : ''}${w.replace(/[.[\]{}()*+?^$|\\]/g, '\\$&')}${/[A-Za-z0-9]$/.test(w) ? '(?![A-Za-z0-9])' : ''}`);
  if (!pattern.length) return t.skip('the local private list is empty');
  let found = '';
  try { found = execFileSync('git', ['-C', root, 'grep', '-I', '-n', '-i', '-P', pattern.join('|')], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }); }
  catch (e) { if (e.status !== 1) throw e; } // 1 = nothing found
  assert.equal(found.split('\n').filter(Boolean).map((l) => l.split(':').slice(0, 2).join(':')).slice(0, 30).join('\n'), '');
});
