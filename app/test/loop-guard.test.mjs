import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

// The watchdog is the backstop for any future freeze of the event loop (see session/loop-guard.mjs). Each case runs in its own process.
const MOD = new URL('../core/server/loop-guard.mjs', import.meta.url).href;
const run = (body, { limitMs = 1500 } = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { startLoopWatchdog } from ${JSON.stringify(MOD)}; startLoopWatchdog({ limitMs: ${limitMs}, beatMs: 100 }); ${body}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; child.stderr.on('data', (d) => { err += d; });
  const t0 = Date.now();
  const guard = setTimeout(() => child.kill('SIGKILL'), 15000); // the test itself must never hang
  child.on('close', (code, signal) => { clearTimeout(guard); resolve({ code, signal, err, ms: Date.now() - t0 }); });
});
const BLOCK = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000)`; // a frozen main thread: nothing else on it can run

test('a frozen event loop is killed after the limit, with what it was stuck on written to stderr', async () => {
  const r = await run(`setTimeout(() => { ${BLOCK} }, 200);`);
  assert.equal(r.signal, 'SIGKILL', 'killed so that systemd (Restart=on-failure) restarts it');
  assert.ok(r.ms < 8000, `took ${r.ms} ms`);
  assert.match(r.err, /loop watchdog: the event loop has not run for/);
});

test('the report lists the child processes the frozen thread was waiting on', async () => {
  const r = await run(`import('node:child_process').then(({ spawn }) => { spawn('sleep', ['4'], { stdio: 'ignore' }); setTimeout(() => { ${BLOCK} }, 300); });`);
  assert.equal(r.signal, 'SIGKILL');
  assert.match(r.err, /child \d+: sleep 4/);
});

test('a healthy process that outlives the limit is left alone', async () => {
  const r = await run(`setTimeout(() => process.exit(0), 3000);`);
  assert.equal(r.code, 0); assert.equal(r.signal, null);
  assert.doesNotMatch(r.err, /watchdog stopped/, 'the watchdog really was running (this case must not pass because it failed to start)');
});

test('a short stall under the limit (a slow query, a GC pause) is not a freeze', async () => {
  const r = await run(`setTimeout(() => { const t = Date.now(); while (Date.now() - t < 700); }, 200); setTimeout(() => process.exit(0), 3000);`);
  assert.equal(r.code, 0); assert.equal(r.signal, null);
  assert.doesNotMatch(r.err, /watchdog stopped/, 'the watchdog really was running');
});

test('SHELL_LOOP_WATCHDOG_MS=0 turns it off', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { startLoopWatchdog } from ${JSON.stringify(MOD)}; console.log(startLoopWatchdog());`], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, SHELL_LOOP_WATCHDOG_MS: '0' } });
  let out = ''; child.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => child.on('close', r));
  assert.equal(out.trim(), 'null');
});
