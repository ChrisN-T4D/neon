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
const HARD = [
  /[\\/]\.ssh([\\/]|$)/i, /[\\/]\.gnupg([\\/]|$)/i, /[\\/]\.env(\.|$)/i, /[\\/]\.neon-node([\\/]|$)/i, /[\\/]\.neon[\\/]backups([\\/]|$)/i,
  /\.(pem|key|kdbx|pfx|p12)$/i, /(^|[\\/])id_(rsa|ed25519|ecdsa)/i, /(^|[^\w.-])\/run\/secrets([\\/]|$|\s)/,
  /[\\/]\.config[\\/](neon|assistant-shell|assistant-workbench|memq|board-mcp|registry-mcp|phone-gateway|omnigent|opencode|rclone|gh)([\\/]|$)/i,
  /[\\/]\.(codex|claude|aws|kube|railway)([\\/]|$)/i, /\.claude\.json$/i, /(^|[\\/])(\.netrc|\.git-credentials|\.npmrc|auth\.json)$/i,
  /bitwarden/i, /agent-bridge/i, /Login Data|Web Data|[\\/]Cookies$|Local State$/i, /AppData[\\/](Roaming|Local)[\\/].*(Credentials|Vault|Protect)/i,
];
// The name rule: a file whose name says token, secret, credential or password (checked on a whole command too, so any of those
// words with no "/" after it). It is the only rule a job's permissions card can lift, and only for exact paths (below).
const NAME = /(token|secret|credential|password)[^\\/]*$/i;
export const isProtected = (p) => HARD.some((re) => re.test(p)) || NAME.test(p);

// A job's lift: { root: <home>/neon-jobs/<job id>, paths: [relative paths the user approved on that job's permissions card] }.
// It lifts the name rule for those exact paths inside that job's working copy and nothing else: every other rule still sees the
// whole text, and a command must name the copy. Not on Windows (no job copies there). Malformed: refused, never ignored.
const JOB_ROOT = /^\/[^\0\n'"\\]+\/neon-jobs\/[a-z]+-[0-9a-f]{6,16}$/;
const LIFT_PATH = (p) => typeof p === 'string' && p.length > 0 && p.length <= 300 && !/[\0\n\r]/.test(p) && !p.startsWith('/') && !p.startsWith('~') && !p.split(/[\\/]/).includes('..');
export function liftOf(a) {
  if (a?.lift == null) return null;
  const l = a.lift, root = typeof l.root === 'string' ? l.root.replace(/\/+$/, '') : '';
  if (WIN || !JOB_ROOT.test(root) || root.slice(0, root.lastIndexOf('/neon-jobs/')) !== HOME || !Array.isArray(l.paths) || !l.paths.length || l.paths.length > 300 || !l.paths.every(LIFT_PATH)) refuse('refused: a job\'s permission lift must name a job copy under ~/neon-jobs and up to 300 relative paths in it');
  return { root, paths: l.paths.map((p) => p.replace(/\/+$/, '')) };
}
// Why a path or command is protected ('hard' | 'name'), or null. With a lift, the name rule doesn't see the approved paths.
export function protectedWhy(text, lift = null, { command = false } = {}) {
  const t = String(text);
  if (HARD.some((re) => re.test(t))) return 'hard';
  if (!NAME.test(t)) return null;
  if (!lift) return 'name';
  if (command) {
    if (!t.includes(`${lift.root}`)) return 'name'; // a lifted command runs in the job's copy, and says so
    // Each approved path is taken out only as a whole word (start of a word or quote before it, its end after it), so an outside
    // path that merely ends with an approved one (/elsewhere/src/password.ts) still trips the rule.
    let rest = t; for (const p of [...lift.paths.map((x) => `${lift.root}/${x}`), ...lift.paths].sort((x, y) => y.length - x.length)) rest = rest.replace(new RegExp(`(^|[\\s'"=])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s'";&|)])`, 'g'), '$1');
    return NAME.test(rest) ? 'name' : null;
  }
  const n = t.replace(/\/+$/, '');
  return n.startsWith(`${lift.root}/`) && lift.paths.includes(n.slice(lift.root.length + 1)) ? null : 'name';
}
// The refusal: what was refused (said the way it always was), then which rule, so whoever reads it knows what could lift it.
export const protectedText = (why, said) => `${said} (${why === 'name'
  ? 'its name rule: the words token, secret, credential or password in a file name, or anywhere in a command after its last "/". A pipeline job can have it lifted for exact paths on its permissions card'
  : 'keys, .env, .ssh, credential stores and similar: no card lifts this'})`;
const CODE_EXPR = /^\$(?:\{|\(|[A-Za-z_][A-Za-z0-9_]*)|^[A-Za-z_$][A-Za-z0-9_$]*(?:\(|\?\.|\.[A-Za-z_$]|\[)|^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+!?$|^(?:undefined|null|true|false|boolean|string|number|unknown|Record<|Promise<|Array<)|^\{\{[A-Za-z0-9_.-]+\}\}$|^<[^>\s]+>$/;
const QUOTED_VAR = /^\$(?:\{[A-Za-z_][A-Za-z0-9_.:-]*\}|[A-Za-z_][A-Za-z0-9_]*)(?:\/[^\s"']*)?$|^\$\(|^\{\{[A-Za-z0-9_.-]+\}\}$/;
const NON_SECRET_KEY = /(?:_?(?:pattern|regex|regexp|label|placeholder|title|hint|help|message|error|desc|description|header|type|mode|enabled|disabled|set|present|status|count|length|field|column|param|arg|flag|option|name|names|var|env|file|path))$/i;
const maskAssign = (m, pre, key, q, val) => (NON_SECRET_KEY.test(key) || (q ? QUOTED_VAR.test(val) : CODE_EXPR.test(val)) ? m : `${pre}***`);
export const redact = (t) => String(t).replace(/(authorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[A-Za-z0-9._~+\/=-]{8,}/gi, '$1***').replace(/(((?:token|secret|passw(?:or)?d|api[_-]?key|credential)[A-Za-z0-9_]*)["']?\s*[:=]\s*(["']?))([^\s"',;]{8,})/gi, maskAssign).replace(/\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '***');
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
