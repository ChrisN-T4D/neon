// Shared by every part of the node: the device's own wall (paths it never touches, whoever asks), output redaction and capping,
// and running a program with a hard timeout. No dependencies: the node is copied to a device as plain files.
import { spawn } from 'node:child_process';
import { homedir, platform } from 'node:os';

export const VERSION = '0.9.15';
export const WIN = platform() === 'win32';
export const HOME = homedir();
export const MAX_OUT = 120000, MAX_READ = 200000;
export const CFG = {}; // the device's config (agent.mjs fills it in at start)
export const log = (...a) => console.log(new Date().toISOString(), ...a);
export const refuse = (m) => { throw Object.assign(new Error(m), { refused: true }); };

// ---- this device's own rules: never read or write these, whoever asks (Neon's gateway has its own walls; this is the second one)
const PROTECTED = [
  /[\\/]\.ssh([\\/]|$)/i, /[\\/]\.gnupg([\\/]|$)/i, /[\\/]\.env(\.|$)/i, /[\\/]\.neon-node([\\/]|$)/i, /[\\/]\.neon[\\/]backups([\\/]|$)/i,
  /\.(pem|key|kdbx|pfx|p12)$/i, /(^|[\\/])id_(rsa|ed25519|ecdsa)/i, /(^|[^\w.-])\/run\/secrets([\\/]|$|\s)/,
  /[\\/]\.config[\\/](neon|assistant-shell|assistant-workbench|memq|board-mcp|registry-mcp|phone-gateway|omnigent|opencode|rclone|gh)([\\/]|$)/i,
  /[\\/]\.(codex|claude|aws|kube|railway)([\\/]|$)/i, /\.claude\.json$/i, /(^|[\\/])(\.netrc|\.git-credentials|\.npmrc|auth\.json)$/i,
  /bitwarden/i, /agent-bridge/i, /Login Data|Web Data|[\\/]Cookies$|Local State$/i, /AppData[\\/](Roaming|Local)[\\/].*(Credentials|Vault|Protect)/i,
  /(token|secret|credential|password)[^\\/]*$/i,
];
export const isProtected = (p) => PROTECTED.some((re) => re.test(p));
export const redact = (t) => String(t).replace(/(authorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[A-Za-z0-9._~+\/=-]{8,}/gi, '$1***').replace(/((?:token|secret|passw(?:or)?d|api[_-]?key|credential)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, '$1***').replace(/\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '***');
export const cap = (s, raw = false) => { s = raw ? String(s) : redact(s); return s.length > MAX_OUT ? `${s.slice(0, MAX_OUT)}\n… cut at ${MAX_OUT} characters` : s; };
// The containers run commands with a minimal environment; a paired PC keeps its user's own (its PATH finds the user's tools).
export const SAFE_ENV = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8', USER: process.env.USER || 'neon' };
export const psArgs = (cmd) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd];

// ---- running a program. On Linux each call gets its own process group, so a timeout kills everything it started; on Windows, taskkill /T.
// env defaults per device: a paired PC or Linux machine passes its user's environment on (CFG.fullEnv); the containers use SAFE_ENV.
export function exec(file, args, { cwd = HOME, timeout = 60, input, env = CFG.fullEnv ? { ...process.env } : SAFE_ENV, raw = false } = {}) {
  return new Promise((resolve) => {
    let p; try { p = spawn(file, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env, windowsHide: true, detached: !WIN }); } catch (e) { resolve({ code: 127, stdout: '', stderr: String(e.message) }); return; }
    let out = '', err = '', done = false;
    const kill = () => { try { if (WIN) spawn('taskkill', ['/T', '/F', '/PID', String(p.pid)], { windowsHide: true }); else process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch {} } };
    const t = setTimeout(() => { kill(); fin(124, `\n[stopped after ${timeout}s]`); }, timeout * 1000);
    const fin = (code, extra = '') => { if (done) return; done = true; clearTimeout(t); resolve({ code, stdout: raw ? out : cap(out), stderr: cap(err + extra) }); }; // raw output (a screenshot, a credential run) is not cut or redacted here
    p.stdout.on('data', (d) => { if (out.length < (raw ? 8e6 : MAX_OUT * 2)) out += d; }); p.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
    p.on('error', (e) => fin(127, String(e.message))); p.on('close', (c) => fin(c ?? 1));
    p.stdin.on('error', () => {}); p.stdin.end(input ?? '');
  });
}
