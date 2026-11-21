import { spawn } from 'node:child_process';
import { mkdirSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// The Coding page's terminal: ttyd (a web terminal) running `tmux new-session -A -s <session>`, so the shell survives closing the tab, a
// dropped connection and a restart of this service (tmux keeps running; the next connection re-attaches). ttyd listens on a UNIX socket in a
// 700 directory, never a TCP port, so the only way to it is through the shell's /term/ route (signed-in person, same-origin). A crash restarts
// it after a pause. Turn it off with SHELL_TERMINAL=off.
export function startTerminal({ dir, cwd, session = 'coding', bin = 'ttyd', tmux = 'tmux', log = console.log, spawnFn = spawn } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
  const socketPath = join(dir, 'term.sock');
  const args = ['-W', '-i', socketPath, '-t', 'fontSize=14', '-t', 'cursorBlink=true', '-t', 'theme={"background":"#0b0f14"}', '-w', cwd, tmux, 'new-session', '-A', '-s', session];
  let child = null, stopped = false, delay = 2000, timer = null;
  const run = () => {
    if (stopped) return;
    try { rmSync(socketPath, { force: true }); } catch {}
    const started = Date.now();
    child = spawnFn(bin, args, { stdio: 'ignore', cwd });
    child.on('error', (e) => { log(`terminal: could not start ${bin}: ${e.message}`); });
    child.on('exit', (code, sig) => {
      child = null; if (stopped) return;
      if (Date.now() - started > 30000) delay = 2000; // a long run starts fresh; quick crashes back off (2s, 4s, ... 60s)
      const wait = delay; delay = Math.min(delay * 2, 60000);
      log(`terminal: ttyd exited (${sig ?? code}); restarting in ${Math.round(wait / 1000)}s`);
      timer = setTimeout(run, wait); timer.unref?.();
    });
  };
  run();
  return { socketPath, args, stop() { stopped = true; clearTimeout(timer); child?.kill(); } };
}
