import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { processTable, treeUnder } from '../engines/runners/stop.mjs';

// Backstop for ANY freeze of the event loop: a synchronous call that never returns, a database lock, a runaway loop.
// (2026-11-12: the stop-a-runner code looped forever on synchronous `pgrep` calls; the service stayed "active" but answered nothing, no chat,
// no terminal, no pages, until someone restarted it by hand. systemd cannot see that: the process is alive, just not serving.)
//
// How it works: the main thread bumps a shared counter every `beatMs`. A worker thread (its own event loop, so it keeps running when the main
// one is stuck) watches the counter. If it has not moved for `limitMs`, the worker writes what the main thread was waiting on straight to the
// journal (fd 2, synchronously: a worker's console output is relayed through the main thread, which is exactly what is frozen) and SIGKILLs the
// process. The unit has Restart=on-failure, so systemd brings it back in a few seconds instead of leaving it dead until someone notices.
// Monotonic clock, so a suspended VM or a clock change does not look like a stall. Off with SHELL_LOOP_WATCHDOG_MS=0.
export function startLoopWatchdog({ limitMs = Number(process.env.SHELL_LOOP_WATCHDOG_MS ?? 30000), beatMs = 1000 } = {}) {
  if (!(limitMs > 0)) return null;
  const beat = new Int32Array(new SharedArrayBuffer(4));
  const tick = setInterval(() => Atomics.add(beat, 0, 1), beatMs); tick.unref();
  // execArgv: [] so the watchdog does not inherit the service's node flags (a flag a worker cannot use would stop it from starting, silently).
  const worker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: { loopGuard: true, beat, limitMs, beatMs, pid: process.pid } });
  worker.unref();
  worker.on('error', (e) => console.error(`loop watchdog stopped: ${e?.stack ?? e}`)); // never take the service down because the watchdog itself failed
  return { stop: () => { clearInterval(tick); worker.terminate(); } };
}

// What the frozen main thread had running: its kernel wait channel and every process under it (a stuck synchronous spawn shows up here).
async function forensics(pid) {
  const lines = [];
  try { lines.push(`main thread waiting in: ${(await readFile(`/proc/${pid}/task/${pid}/wchan`, 'utf8')) || '(running)'}`); } catch {}
  try {
    const kids = treeUnder(await processTable(), pid).slice(-12);
    for (const k of kids) {
      let cmd = ''; try { cmd = (await readFile(`/proc/${k}/cmdline`, 'latin1')).split('\0').join(' ').slice(0, 160); } catch {}
      lines.push(`  child ${k}: ${cmd || '(gone)'}`);
    }
    if (!kids.length) lines.push('  no child processes (a lock, an infinite loop, or a blocking native call)');
  } catch {}
  return lines.join('\n');
}

async function watch({ beat, limitMs, beatMs, pid }) {
  let last = Atomics.load(beat, 0), since = performance.now(), reporting = false;
  setInterval(async () => {
    const v = Atomics.load(beat, 0);
    if (v !== last) { last = v; since = performance.now(); return; }
    const stalled = performance.now() - since;
    if (stalled < limitMs || reporting) return;
    reporting = true;
    let detail = ''; try { detail = await forensics(pid); } catch {}
    try { writeSync(2, `loop watchdog: the event loop has not run for ${Math.round(stalled / 1000)}s; killing the process so the service manager restarts it\n${detail}\n`); } catch {}
    process.kill(pid, 'SIGKILL');
  }, Math.max(100, Math.min(beatMs, 1000)));
}

if (!isMainThread && workerData?.loopGuard) watch(workerData);
