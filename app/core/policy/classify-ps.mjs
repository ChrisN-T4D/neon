// The same idea as classify.mjs, for PowerShell on a Windows node: only look, never change. A command that uses any PowerShell feature
// (variables, script blocks, subexpressions, redirection, chaining, globs, aliases for ForEach, ...) is risky and shown verbatim for approval.
const META = new Set([';', '&', '>', '<', '`', '$', '(', ')', '{', '}', '@', '#', '!', '%', '*', '?', '[', ']', '~', '\n', '\r']);

export function tokenizePs(cmd) {
  const out = []; let cur = '', has = false, q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q === "'") { if (c === "'") q = null; else cur += c; continue; }
    if (q === '"') { if (c === '"') q = null; else if (c === '$' || c === '`') return { ok: false, reason: 'substitution inside double quotes' }; else cur += c; continue; }
    if (c === "'" || c === '"') { q = c; has = true; continue; }
    if (c === ' ' || c === '\t') { if (has || cur) { out.push(cur); cur = ''; has = false; } continue; }
    if (c === '|') { if (has || cur) { out.push(cur); cur = ''; has = false; } out.push({ pipe: true }); continue; }
    if (META.has(c)) return { ok: false, reason: `PowerShell feature "${c === '\n' ? '\\n' : c}"` };
    cur += c; has = true;
  }
  if (q) return { ok: false, reason: 'unterminated quote' };
  if (has || cur) out.push(cur);
  return { ok: true, tokens: out };
}

const READ = new Set(['get-childitem', 'gci', 'dir', 'ls', 'get-content', 'gc', 'cat', 'type', 'get-item', 'get-process', 'gps', 'ps', 'get-service', 'gsv', 'get-location', 'pwd', 'get-date', 'get-computerinfo', 'get-ciminstance', 'get-netipaddress',
  'get-netadapter', 'get-psdrive', 'get-volume', 'select-string', 'sls', 'select-object', 'select', 'where-object', 'sort-object', 'sort', 'measure-object', 'measure', 'format-table', 'ft', 'format-list', 'fl', 'out-string', 'convertto-json', 'hostname', 'whoami',
  'ipconfig', 'systeminfo', 'tasklist', 'netstat', 'ver', 'echo', 'write-output', 'test-path', 'resolve-path', 'get-hotfix', 'get-timezone', 'get-uptime', 'nvidia-smi']);
const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'describe', 'ls-files', 'blame', 'remote']);

function segTier(a) {
  const cmd = a[0].toLowerCase(), r = a.slice(1), flags = r.filter((x) => x.startsWith('-')).map((x) => x.toLowerCase());
  if (READ.has(cmd)) return flags.some((f) => ['-wait', '-tail'].includes(f)) && cmd !== 'select-object' ? 'risky' : 'read';
  if (cmd === 'git') { const sub = r.find((x) => !x.startsWith('-')); return GIT_READ.has(sub) && !r.some((x) => /^(-d|-D|-m|-M|add|remove|set-url)$/.test(x)) ? 'read' : 'risky'; }
  if (cmd === 'wsl' || cmd === 'wsl.exe') return r.length === 1 && ['--list', '-l', '--status', '--version'].includes(r[0].toLowerCase()) ? 'read' : r.length === 2 && ['--list', '-l'].includes(r[0].toLowerCase()) && ['--verbose', '-v', '--running', '--quiet', '-q'].includes(r[1].toLowerCase()) ? 'read' : 'risky';
  if (cmd === 'tailscale') return ['status', 'ip', 'version'].includes(r[0]) ? 'read' : 'risky';
  if (cmd === 'python' || cmd === 'node') return r.length === 1 && r[0] === '--version' ? 'read' : 'risky';
  return 'risky';
}

export function classifyPs(cmd) {
  if (typeof cmd !== 'string' || !cmd.trim() || cmd.length > 2000) return { tier: 'risky', why: 'empty or too long', segs: null };
  const t = tokenizePs(cmd); if (!t.ok) return { tier: 'risky', why: `uses a ${t.reason}`, segs: null };
  const segs = [[]]; for (const x of t.tokens) { if (x.pipe) segs.push([]); else segs.at(-1).push(x); }
  if (segs.length > 4 || segs.some((s) => !s.length)) return { tier: 'risky', why: 'unclear pipeline', segs: null };
  const tiers = segs.map(segTier);
  if (tiers.includes('risky')) return { tier: 'risky', why: `${segs[tiers.indexOf('risky')][0]} is not on the safe list`, segs };
  return { tier: 'read', why: '', segs };
}
