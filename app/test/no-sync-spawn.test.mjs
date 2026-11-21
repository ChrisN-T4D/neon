import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// A synchronous child-process call freezes the WHOLE shell (every chat, the terminal, every page) for as long as it runs; a loop of them froze it
// for good on 2026-11-12 (runner/stop.mjs). Server code must spawn asynchronously. The only exceptions are listed here, each with the reason it
// is safe, and each must pass `timeout:` so one call cannot wait forever. Anything new needs a decision, not a drive-by.
const SHELL = new URL('..', import.meta.url).pathname;
const ALLOWED = {
  'core/engines/runners.mjs': 'one probe at startup: can this machine make a user namespace (unshare -Urm true)',
};
const SKIP = new Set(['test', 'data', 'node_modules']);
function* files(dir) {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) yield* files(p); else if (n.endsWith('.mjs')) yield p;
  }
}

test('server code makes no synchronous child-process calls outside the audited exceptions, and those carry a timeout', () => {
  const hits = [];
  for (const f of files(SHELL)) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*\/\//.test(line) || !/\b(execSync|spawnSync|execFileSync)\s*\(/.test(line)) return;
      hits.push({ file: relative(SHELL, f), line: i + 1, text: line.trim().slice(0, 120) });
    });
  }
  const bad = hits.filter((h) => !(h.file in ALLOWED) || !/timeout\s*:/.test(h.text));
  assert.deepEqual(bad, [], 'synchronous spawn in server code (use an async spawn with a timeout, or add an audited exception with a timeout)');
  assert.ok(hits.length >= 1, 'the scan found the audited exceptions, so it is looking at the right files');
});
