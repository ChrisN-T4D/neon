import { readdir, readFile } from 'node:fs/promises';

// Stop a runner's child process for real. A single SIGTERM is not enough: the CLI runs inside a sandbox wrapper (unshare ... --kill-child),
// and a busy or wedged CLI inside it can ignore SIGTERM, which left Stop doing nothing (2026-11-10: a local-model run held the chat for 18 minutes).
// So: SIGTERM first, then after graceMs SIGKILL the child and everything under it, then tell the runner (onForced) so it can report the run
// as cancelled even if the OS is slow to deliver the child's `close` event.
//
// 2026-11-12: the first version found "everything under it" by calling `pgrep -P` recursively with execFileSync. A trailing newline in pgrep's
// output became a phantom pid 0, `pgrep -P 0` lists pids 1 and 2 (the roots of the whole process table), and every level added another phantom 0,
// so the recursion never ended. Each step was a SYNCHRONOUS spawn, so the whole shell (every chat, the terminal, every page) froze until
// restarted. Never spawn synchronously and never recurse on text output here: read the process table once from /proc and walk it in memory.

// Pure. `rows` = [{ pid, ppid }]. Every process under `root`, deepest first (so children go before their parents). Walks each pid once (so a
// cycle cannot loop), skips pids 0 and 1 (the roots of the table; never a runner's child), and stops at `max` as a last-resort cap.
export function treeUnder(rows, root, { max = 2000 } = {}) {
  if (!Number.isInteger(root) || root <= 1) return []; // pid 0 or 1 is the top of the whole table, never a runner's child: refuse rather than walk everything
  const kids = new Map();
  for (const { pid, ppid } of rows) { if (!kids.has(ppid)) kids.set(ppid, []); kids.get(ppid).push(pid); }
  const found = [], seen = new Set([root]);
  let level = [root];
  while (level.length && found.length < max) {
    const next = [];
    for (const p of level) for (const c of kids.get(p) ?? []) {
      if (!Number.isInteger(c) || c <= 1 || seen.has(c)) continue;
      seen.add(c); found.push(c); next.push(c);
    }
    level = next;
  }
  return found.slice(0, max).reverse();
}

// Every live process as { pid, ppid }, from /proc. Async and spawn-free. A process that exits while we look is skipped.
export async function processTable({ proc = '/proc' } = {}) {
  const names = (await readdir(proc)).filter((n) => /^\d+$/.test(n));
  const rows = await Promise.all(names.map(async (n) => {
    try {
      const s = await readFile(`${proc}/${n}/stat`, 'latin1');
      const rest = s.slice(s.lastIndexOf(')') + 2).split(' '); // "pid (comm) state ppid ...": comm may contain spaces and parens, so split after the LAST ')'
      const ppid = Number(rest[1]);
      return Number.isInteger(ppid) ? { pid: Number(n), ppid } : null;
    } catch { return null; }
  }));
  return rows.filter(Boolean);
}

// Everything under `pid`, deepest first. Never throws and never blocks the event loop; [] if the table cannot be read.
export async function descendants(pid, { proc } = {}) {
  try { return treeUnder(await processTable({ proc }), pid); } catch { return []; }
}

export function stopChild(child, { onForced = () => {}, graceMs = 4000, forcedAfterMs = 1500 } = {}) {
  try { child.kill('SIGTERM'); } catch {}
  let done = false;
  child.once?.('close', () => { done = true; });
  const t = setTimeout(async () => {
    if (done || child.exitCode != null || child.signalCode != null) return;
    try { for (const p of child.pid ? await descendants(child.pid) : []) { try { process.kill(p, 'SIGKILL'); } catch {} } } catch {}
    try { child.kill('SIGKILL'); } catch {}
    const t2 = setTimeout(() => { if (!done) onForced(); }, forcedAfterMs); t2.unref?.();
  }, graceMs);
  t.unref?.();
  return t;
}
