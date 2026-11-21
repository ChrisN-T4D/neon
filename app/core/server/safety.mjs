import { chmodSync, mkdirSync } from 'node:fs';

// Process-wide safety net (audit F02/F28). One malformed request or one closed pipe must not end the service: every chat run and every pending
// approval card lives in this process. Errors are logged and the service keeps serving. A process that keeps throwing in a tight loop is not
// healthy, so after `max` of them within `windowMs` it exits and lets systemd restart it.
export function installCrashGuards({ proc = process, log = (m) => console.error(m), max = 50, windowMs = 60000, now = () => Date.now() } = {}) {
  const times = [];
  const note = (kind, e) => {
    log(`${kind}: ${e?.stack ?? e}`);
    const t = now(); times.push(t); while (times.length && t - times[0] > windowMs) times.shift();
    if (times.length > max) { log(`more than ${max} unhandled errors in ${windowMs / 1000}s; exiting so the service manager restarts it`); proc.exit(1); }
  };
  const onException = (e) => note('uncaughtException', e), onRejection = (e) => note('unhandledRejection', e);
  proc.on('uncaughtException', onException); proc.on('unhandledRejection', onRejection);
  return () => { proc.off('uncaughtException', onException); proc.off('unhandledRejection', onRejection); };
}

// The data folder holds the whole chat log, the cards' arguments, the audit log and the engines' gateway tokens: owner only (audit F41).
// Best effort: a folder we do not own (or a read-only mount) must not stop the service from starting.
export function ensurePrivateDir(dir, { log = (m) => console.error(m) } = {}) {
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); return true; }
  catch (e) { log(`could not make ${dir} private (chmod 700): ${e.message}`); return false; }
}
