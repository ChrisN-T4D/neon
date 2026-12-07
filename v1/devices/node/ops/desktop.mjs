import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WIN, HOME, CFG, cap, exec, log, refuse } from '../lib/base.mjs';
import { loadSettings, appCheck, PERMISSIONS } from '../lib/settings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

// ---- desktop control (Windows): the agent-desktop program, run directly. The node runs in the logged-in user's session (its task starts at
// logon), which is the only place agent-desktop can see apps, so no separate bridge is needed. Every call is logged (arguments only).
const DESKTOP_LOOK = new Set(['list-apps', 'list-windows', 'snapshot', 'find', 'get', 'is', 'screenshot']);
const DESKTOP_ACT = new Set(['click', 'double-click', 'right-click', 'type', 'set-value', 'clear', 'focus', 'select', 'toggle', 'check', 'uncheck', 'expand', 'collapse', 'scroll', 'scroll-to', 'press', 'key-down', 'key-up', 'launch', 'hover', 'drag', 'mouse-move', 'mouse-click', 'mouse-wheel', 'triple-click', 'wait']);
const DESKTOP_DENY = /bitwarden|keepass|1password|lastpass|dashlane|authy|winauth|windows ?security|credential ?manager|regedit|\bmstsc\b/i;
const desktopExe = () => CFG.desktop?.exe ?? join(process.env.APPDATA ?? join(HOME, 'AppData', 'Roaming'), 'npm', 'node_modules', 'agent-desktop', 'bin', 'agent-desktop-win32-x64.exe');
const hasDesktop = () => existsSync(desktopExe());

// The guard: while the desktop is being OPERATED a red border shows on every screen and a stop hotkey is live (neon-guard.ps1). The node
// refuses to operate anything unless the guard is up, and refuses again after the owner pressed stop, until a new batch starts one.
const guard = { proc: null, halted: false };
const guardCmd = (seconds, label) => CFG.desktop?.guardCmd ?? ['powershell.exe', '-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, '..', 'neon-guard.ps1'), '-Seconds', String(seconds), '-Label', label];
async function guardStart(seconds = 300, label = 'Neon is driving this PC') {
  if (guard.proc) await guardStop();
  const [bin, ...args] = guardCmd(Math.min(Math.max(Number(seconds) || 300, 10), 900), String(label).slice(0, 80));
  const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  const ready = await new Promise((resolve) => { let buf = ''; const t = setTimeout(() => resolve(false), 15000); p.stdout.on('data', (d) => { buf += d; if (/READY/.test(buf)) { clearTimeout(t); resolve(true); } }); p.on('error', () => { clearTimeout(t); resolve(false); }); p.on('close', () => { clearTimeout(t); resolve(false); }); });
  if (!ready) { try { p.kill(); } catch {} refuse('could not show the safety border and stop key (is anyone logged in at this device?); not operating the desktop'); }
  guard.proc = p; guard.halted = false;
  p.on('close', (code) => { if (guard.proc === p) { guard.proc = null; if (code === 99) { guard.halted = true; log('desktop stopped by the stop key'); } } });
  return { guard: 'up', seconds };
}
async function guardStop() { const p = guard.proc; if (!p) return { guard: 'down' }; guard.proc = null; try { WIN ? spawn('taskkill', ['/T', '/F', '/PID', String(p.pid)], { windowsHide: true }) : p.kill('SIGTERM'); } catch {} return { guard: 'down' }; }

async function desktop(argv) {
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > 40 || argv.some((x) => typeof x !== 'string' || x.length > 400)) refuse('argv must be 1-40 strings');
  const verb = argv[0]; if (!DESKTOP_LOOK.has(verb) && !DESKTOP_ACT.has(verb)) refuse(`desktop command '${verb}' is not allowed`);
  if (DESKTOP_DENY.test(argv.join(' '))) refuse('refused: that names an app this device never lets the assistant touch (password managers, authenticators, system security)');
  const acting = DESKTOP_ACT.has(verb);
  { // this PC's own settings: looking and acting can each be off, and the app rules (only these apps, these never) apply to both
    const c = loadSettings(), need = acting ? 'desktopAct' : 'desktopLook';
    if (!c.value.permissions[need]) refuse(c.error ? `this PC's settings file is broken (${c.error}), so it allows nothing until that is fixed` : `this PC's settings turn off "${PERMISSIONS[need]}"`);
    const why = appCheck(argv, c.value); if (why) refuse(`refused: ${why}`);
  }
  if (acting && guard.halted) refuse('stopped by you with the stop key; nothing more is operated until you approve a new batch');
  if (acting && !guard.proc) refuse('operating the desktop needs the safety guard (red border and stop key) to be up; start it first');
  if (verb === 'wait') { // a pause the node does itself (apps need a moment to load); it ends early if the stop key is pressed
    const secs = Number(argv[1]); if (!(secs >= 0.1 && secs <= 10) || argv.length !== 2) refuse('wait takes one number of seconds, 0.1 to 10');
    const end = Date.now() + secs * 1000; while (Date.now() < end && guard.proc && !guard.halted) await new Promise((r) => setTimeout(r, 100));
    if (guard.halted) refuse('stopped by you with the stop key; nothing more is operated until you approve a new batch');
    return { text: JSON.stringify({ ok: true, command: 'wait', seconds: secs }) };
  }
  const exe = desktopExe(); if (!existsSync(exe)) refuse('agent-desktop is not installed on this device');
  try { mkdirSync(join(HOME, '.neon-node'), { recursive: true }); writeFileSync(join(HOME, '.neon-node', 'desktop.log'), `${new Date().toISOString()} ${JSON.stringify(argv)}\n`, { flag: 'a' }); } catch {}
  const shot = verb === 'screenshot';
  const r = await exec(exe, argv, { cwd: dirname(exe), timeout: 60, raw: shot });
  return { text: shot ? r.stdout.trim() || JSON.stringify({ ok: false, exit: r.code, stderr: r.stderr.slice(0, 2000) }) : cap(r.stdout.trim() || JSON.stringify({ ok: false, exit: r.code, stderr: r.stderr.slice(0, 2000) })) };
}

export { desktop, guardStart, guardStop, guard, hasDesktop };
