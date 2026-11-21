import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { treeUnder, processTable, descendants, stopChild } from '../core/engines/runners/stop.mjs';

// 2026-11-12 freeze: descendants() recursed on `pgrep -P` output, a trailing newline became pid 0, `pgrep -P 0` lists pids 1 and 2, and the
// recursion never ended. Every step was a synchronous spawn, so the whole shell stopped answering. These tests keep it from coming back.

const until = async (f, ms = 3000) => { const t = Date.now(); while (!(await f()) && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 20)); };
const gone = (p) => { try { const s = readFileSync(`/proc/${p}/stat`, 'latin1'); return s[s.lastIndexOf(')') + 2] === 'Z'; } catch { return true; } };

test('treeUnder: everything below a pid, deepest first, never the top of the table', () => {
  const rows = [{ pid: 1, ppid: 0 }, { pid: 2, ppid: 0 }, { pid: 10, ppid: 1 }, { pid: 11, ppid: 10 }, { pid: 12, ppid: 10 }, { pid: 13, ppid: 11 }, { pid: 99, ppid: 50 }];
  const got = treeUnder(rows, 10);
  assert.deepEqual([...got].sort((a, b) => a - b), [11, 12, 13]);
  assert.ok(got.indexOf(13) < got.indexOf(11), 'a grandchild is listed before its parent');
  for (const bad of [0, 1, 2]) assert.ok(!got.includes(bad), `pid ${bad} must never appear`);
  assert.deepEqual(treeUnder(rows, 12), [], 'a leaf has nothing under it');
  assert.deepEqual(treeUnder(rows, 777), [], 'an unknown pid has nothing under it');
});

test('treeUnder: the input that caused the freeze (pid 0, or 1) is refused, not walked', () => {
  const rows = [{ pid: 1, ppid: 0 }, { pid: 2, ppid: 0 }, { pid: 10, ppid: 1 }, { pid: 11, ppid: 2 }];
  for (const root of [0, 1, -5, NaN, undefined, '10']) assert.deepEqual(treeUnder(rows, root), [], `root ${String(root)}`);
});

test('treeUnder: a cycle or a huge fan-out terminates', () => {
  assert.deepEqual(treeUnder([{ pid: 20, ppid: 21 }, { pid: 21, ppid: 20 }], 20), [21]);
  const wide = Array.from({ length: 5000 }, (_, i) => ({ pid: 1000 + i, ppid: 5 }));
  assert.equal(treeUnder(wide, 5, { max: 100 }).length, 100);
});

test('processTable reads the live process table, including this process and its parent', async () => {
  const rows = await processTable();
  const me = rows.find((r) => r.pid === process.pid);
  assert.ok(me, 'this process is listed');
  assert.equal(me.ppid, process.ppid);
});

test('descendants finds the real children of a live process quickly, and nothing else', async () => {
  const child = spawn('sh', ['-c', 'sleep 30 & sleep 30 & wait'], { stdio: 'ignore' });
  try {
    await until(async () => (await descendants(child.pid)).length >= 2);
    const t = Date.now(); const d = await descendants(child.pid);
    assert.equal(d.length, 2, 'exactly the two sleeps');
    assert.ok(Date.now() - t < 1000, 'one pass over /proc, not a spawn per process');
    for (const p of d) assert.match(readFileSync(`/proc/${p}/comm`, 'utf8'), /^sleep/);
  } finally { for (const p of await descendants(child.pid)) { try { process.kill(p, 'SIGKILL'); } catch {} } child.kill('SIGKILL'); }
});

test('stopChild on a SIGTERM-proof process WITH children: kills it all, never stalls the event loop, leaves nothing behind', async () => {
  const script = `const { spawn } = require('node:child_process'); process.on('SIGTERM', () => {});
    const kids = [spawn('sleep', ['60']), spawn('sleep', ['60'])]; console.log(JSON.stringify(kids.map((k) => k.pid))); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  const kidPids = JSON.parse(await new Promise((r) => child.stdout.once('data', (d) => r(String(d)))));
  const closed = new Promise((r) => child.once('close', (_c, sig) => r(sig)));
  let maxGap = 0, last = Date.now();
  const lag = setInterval(() => { const n = Date.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 20);
  try {
    stopChild(child, { graceMs: 150, forcedAfterMs: 2000 });
    assert.equal(await closed, 'SIGKILL', 'SIGTERM was ignored, so it was escalated to SIGKILL');
    await until(() => kidPids.every(gone), 3000);
  } finally { clearInterval(lag); for (const p of kidPids) { try { process.kill(p, 'SIGKILL'); } catch {} } }
  for (const p of kidPids) assert.ok(gone(p), `grandchild ${p} was left running`);
  assert.ok(maxGap < 400, `the event loop stalled for ${maxGap} ms while a runner was being stopped`);
});
