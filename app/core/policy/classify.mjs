import { posix } from 'node:path';
import { looksStudent, looksSecret, isSecretPath, looksStudentContainer, getExtraRules, secretByWordOnly, namesPrivateSite } from './policy.mjs';

// Reads a command string the way a shell would, but refuses anything it cannot be SURE about. The result decides how the gateway treats it:
//   read  - only looks (runs directly)        safe  - small reversible changes (runs directly)       risky - anything else (needs the user's Approve)
// A command that uses any shell feature (substitution, redirection, globbing, chaining, variables) is never read/safe: it is risky, and
// The user sees the exact text before it runs.
const META = new Set(['<', '`', '$', '(', ')', '{', '}', '\\', '\n', '\r', '#', '*', '?', '[', ']', '~', '!']);

// Beyond a plain pipeline this accepts the shell features that carry no surprise: `;` `&&` `||` between commands, a leading `~/`, and the
// redirects that only discard or merge output (`2>&1`, `>/dev/null`, `2>/dev/null`, `&>/dev/null`). A redirect to any real file, a
// substitution, a variable, a glob, a background `&` or a here-doc stays refused, so those still need the user's Approve.
const isWordEnd = (c) => c === undefined || c === ' ' || c === '\t' || c === '|' || c === ';' || c === '&' || c === '>' || c === '<';
export function tokenize(cmd) {
  const out = []; let cur = '', has = false, q = null;
  const flush = () => { if (has || cur) { out.push(cur); cur = ''; has = false; } };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q === "'") { if (c === "'") q = null; else cur += c; continue; }
    if (q === '"') {
      if (c === '"') q = null;
      else if (c === '\\') {
        // POSIX sh: inside "..." a backslash escapes only $ ` " \ (and a newline, which stays refused). Before anything else it is a plain backslash,
        // so "a\|b" is the very token 'a\|b' that single quotes already gave. (grep "a\|b" was 180 of the ~1,400 needless approval cards in 15 days.)
        const n = cmd[i + 1];
        if (n === undefined) return { ok: false, reason: 'unterminated quote' };
        if (n === '\n' || n === '\r') return { ok: false, reason: 'substitution or escape inside double quotes' };
        if (n === '"' || n === '\\' || n === '$' || n === '`') { cur += n; i++; } else cur += c;
      } else if (c === '$' || c === '`' || c === '!') return { ok: false, reason: 'substitution or escape inside double quotes' };
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') { q = c; has = true; continue; }
    if (c === ' ' || c === '\t') { flush(); continue; }
    if (c === '|') { flush(); if (cmd[i + 1] === '|') { out.push({ op: '||' }); i++; } else if (cmd[i + 1] === '&') return { ok: false, reason: 'shell feature "|&"' }; else out.push({ pipe: true }); continue; }
    if (c === ';') { flush(); if (cmd[i + 1] === ';') return { ok: false, reason: 'shell feature ";;"' }; out.push({ op: ';' }); continue; }
    if (c === '&' && cmd[i + 1] === '&') { flush(); out.push({ op: '&&' }); i++; continue; }
    if (c === '&' && cmd[i + 1] !== '>') return { ok: false, reason: 'background "&"' };
    if (c === '&' || c === '>') { // a redirect: &>  >  >>  N>  N>>  2>&1
      let fd = 1;
      if (c === '&') { fd = 'both'; i++; } else if (!q && has && /^[12]$/.test(cur) && out.length >= 0) { fd = Number(cur); cur = ''; has = false; } else flush();
      let j = i + 1; if (cmd[j] === '>') j++; // >>
      if (cmd[j] === '&') { const d = cmd[j + 1]; if (fd === 2 && d === '1' && isWordEnd(cmd[j + 2])) { out.push({ redir: { fd: 2, merge: true } }); i = j + 1; continue; } return { ok: false, reason: 'redirect between file descriptors' }; }
      while (cmd[j] === ' ' || cmd[j] === '\t') j++;
      let tgt = ''; while (!isWordEnd(cmd[j]) && !META.has(cmd[j]) && cmd[j] !== "'" && cmd[j] !== '"') tgt += cmd[j++];
      if (tgt !== '/dev/null') return { ok: false, reason: 'redirect to a file' };
      out.push({ redir: { fd, discard: true } }); i = j - 1; continue;
    }
    if (c === '~' && !has && !cur && (cmd[i + 1] === '/' || isWordEnd(cmd[i + 1]))) { cur += c; has = true; continue; }
    if (META.has(c)) return { ok: false, reason: `shell feature "${c === '\n' ? '\\n' : c}"` };
    cur += c; has = true;
  }
  if (q) return { ok: false, reason: 'unterminated quote' };
  flush();
  return { ok: true, tokens: out };
}

// -> { ok, groups: [{ op, pipes: [{ argv, redir }] }], segs: [argv...] }   op = how the group joins the one before it (null for the first)
export function parse(cmd) {
  if (typeof cmd !== 'string' || !cmd.trim() || cmd.length > 2000) return { ok: false, reason: 'empty or too long' };
  const t = tokenize(cmd); if (!t.ok) return t;
  const groups = []; let op = null, pipes = [{ argv: [], redir: {} }];
  const close = (next) => { if (pipes.some((s) => !s.argv.length)) return false; groups.push({ op, pipes }); op = next; pipes = [{ argv: [], redir: {} }]; return true; };
  for (const x of t.tokens) {
    if (typeof x === 'string') pipes.at(-1).argv.push(x);
    else if (x.pipe) pipes.push({ argv: [], redir: {} });
    else if (x.redir) { const r = pipes.at(-1).redir; if (x.redir.merge) r.merge = true; else if (x.redir.fd === 2) r.errNull = true; else if (x.redir.fd === 1) r.outNull = true; else { r.errNull = true; r.outNull = true; } }
    else if (x.op) { if (!pipes.at(-1).argv.length && pipes.length === 1 && x.op === ';' && groups.length) continue; if (!close(x.op)) return { ok: false, reason: 'unclear pipeline' }; }
  }
  if (pipes.length === 1 && !pipes[0].argv.length && groups.length && op === ';') { /* trailing ; */ } else if (!close(null)) return { ok: false, reason: 'unclear pipeline' };
  const segs = groups.flatMap((g) => g.pipes.map((s) => s.argv));
  if (groups.length > 8 || groups.some((g) => g.pipes.length > 4) || segs.length > 14) return { ok: false, reason: 'unclear pipeline' };
  if (segs.some((s) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(s[0]))) return { ok: false, reason: 'variable assignment' };
  return { ok: true, groups, segs };
}

// The same command as a shell string for a remote machine, from tokens already checked (every word re-quoted; a leading ~ stays live).
const q1 = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const word = (s) => (s === '~' ? '~' : s.startsWith('~/') ? `~/${q1(s.slice(2))}` : q1(s));
export function render(groups) {
  return groups.map((g, i) => `${i ? (g.op === '&&' ? ' && ' : g.op === '||' ? ' || ' : '; ') : ''}${g.pipes.map((p) => `${p.argv.map(word).join(' ')}${p.redir.merge ? ' 2>&1' : ''}${p.redir.errNull ? ' 2>/dev/null' : ''}${p.redir.outNull ? ' >/dev/null' : ''}`).join(' | ')}`).join('');
}

// The command lists below (read-only commands, git/docker/systemctl subcommands, restartable units, containers never restarted) are data now: gateway/wall-lists.mjs
// holds the built-in lines and the user edits them in Settings > Gateway rules. C() is the active set; the per-command flag checks that follow stay code.
const C = () => getExtraRules().cmd;
const dockerNever = (x) => x.startsWith('-') || [...C().dockerNever].some((w) => x.toLowerCase().includes(w.toLowerCase()));
const BAD_FIND = /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fls|fprint0)$/;
// Never restarted without a card: the gateway that runs the assistants, the router, sign-in, and databases (a restart there drops everything or loses data)
// User units that may be restarted without a card. Not the shell itself (it would end its own run mid-turn) nor phone-gateway (it holds the approvals);
// everything else is a card until the user adds it here.
const SYSTEMCTL_FLAGS = new Set(['--user', '--no-pager', '--no-block', '-q', '--quiet']);

// ---- per-command flag checks (audit F04): for these commands "everything except a deny-list" is not enough, so each one has an explicit rule.
// GNU getopt and git's option parser accept an unambiguous ABBREVIATION of a long option (`--compress` for `--compress-program`), so a
// refused long option is refused under every abbreviation of it as well (`--c` is ambiguous but is refused too, which is the safe side).
const isLongFlagOf = (arg, name) => { if (!arg.startsWith('--')) return false; const base = arg.split('=')[0]; return base.length > 2 && (name.startsWith(base) || base.startsWith(name)); };
const hasLongFlag = (args, ...names) => args.some((a) => names.some((n) => isLongFlagOf(a, n)));
const SORT_LONG = new Set(['--reverse', '--numeric-sort', '--unique', '--ignore-case', '--version-sort', '--human-numeric-sort', '--general-numeric-sort', '--month-sort', '--stable', '--zero-terminated', '--ignore-leading-blanks', '--dictionary-order', '--ignore-nonprinting', '--check', '--merge', '--debug']);
const SORT_SHORT = /^-[bdfghiMnrRsuVzcCm]*([kSt].*)?$/; // no -o (output file), no -T (temp dir); a trailing -k/-t/-S takes the rest of the word
// `sed -n Np [file...]` is the only sed that is a read: any -e/-f/-i/-s/-E (or --expression, --file, --in-place ...) can run (`e`) or write (`w`) from the script.
const SED_SCRIPT = /^(\d+|\$)(,(\d+|\$))?p$/;
const sedIsRead = (r) => { const flags = r.filter((x) => x.startsWith('-')), words = r.filter((x) => !x.startsWith('-')); return flags.length > 0 && flags.every((f) => f === '-n' || f === '--quiet' || f === '--silent') && SED_SCRIPT.test(words[0] ?? ''); };
// `systemctl --user restart <unit>...`: user units on an allow-list only. Any other option (-H, -M, --system ...) makes it a card.
function systemctlUserSafe(r) {
  const flags = r.filter((x) => x.startsWith('-')); if (!flags.includes('--user') || !flags.every((f) => SYSTEMCTL_FLAGS.has(f))) return false;
  const [sub, ...units] = r.filter((x) => !x.startsWith('-')); if (!C().systemctlSafe.has(sub)) return false;
  if (sub === 'daemon-reload') return units.length === 0;
  return units.length > 0 && units.every((u) => C().userUnits.has(u.replace(/\.service$/, '')));
}
// Anything under ~/.neon (the sandbox workspaces and the write backups) holds files the assistants wrote, so no "safe" runner may work in or on it.
const NEON_DIR = /(^|\/)\.neon(\/|$)/;

function classifySeg(a) {
  const [cmd, ...r] = a, flags = r.filter((x) => x.startsWith('-'));
  if (C().read.has(cmd)) {
    if (cmd === 'journalctl' && flags.some((f) => /^--(vacuum|rotate|flush|sync|relinquish|setup-keys|verify)/.test(f))) return 'risky';
    if (cmd === 'tailscale' && !['status', 'ip', 'version', 'netcheck', 'whois'].includes(r[0])) return 'risky';
    if (cmd === 'sort' && !flags.every((f) => (f.startsWith('--') ? SORT_LONG.has(f) || /^--(key|field-separator)=/.test(f) : SORT_SHORT.test(f)))) return 'risky'; // -o, --compress-program (runs a program), -T ... are not on the list
    if (cmd === 'rg' && hasLongFlag(flags, '--pre', '--pre-glob', '--hostname-bin')) return 'risky'; // --pre runs a command on every file
    if (cmd === 'tree' && (flags.some((f) => /^-[^-]*o/.test(f)) || hasLongFlag(flags, '--output'))) return 'risky'; // -o FILE writes the listing
    if (cmd === 'diff' && flags.some((f) => f.includes('output'))) return 'risky';
    return 'read';
  }
  if (cmd === 'find') return r.some((x) => BAD_FIND.test(x)) ? 'risky' : 'read';
  if (cmd === 'git') {
    let g = [...r]; while (g[0] === '-C' && g.length > 2) g = g.slice(2);
    if (!g.length || g[0].startsWith('-')) return 'risky'; // global options such as -c can run code
    const sub = g[0], rest = g.slice(1);
    if (rest.some((x) => x.startsWith('--output') || x === '--ext-diff' || x === '--textconv')) return 'risky';
    if (C().gitRead.has(sub)) {
      if (sub === 'tag') return rest.every((x) => /^(-l|--list|-n\d*|--contains|--sort=\S+)$/.test(x)) ? 'read' : 'risky';
      if (sub === 'reflog') return rest.length === 0 || rest[0] === 'show' || rest[0].startsWith('-') ? 'read' : 'risky'; // `reflog expire|delete` destroys recovery data
      if ((sub === 'fetch' || sub === 'ls-remote') && (hasLongFlag(rest, '--upload-pack', '--receive-pack', '--exec') || rest.some((x) => x.includes('::')))) return 'risky'; // these run a program for the remote
      if (sub === 'remote') return rest.length === 0 || ['-v', 'show', 'get-url'].includes(rest[0]) ? 'read' : 'risky';
      return 'read';
    }
    if (sub === 'branch') { if (rest.some((x) => /^(-d|-D|-m|-M|-c|-C|-f|-u|--delete|--move|--copy|--force|--set-upstream-to.*|--unset-upstream)$/.test(x))) return 'risky'; return rest.some((x) => !x.startsWith('-')) ? 'safe' : 'read'; }
    if (sub === 'pull') return rest.includes('--ff-only') && !rest.some((x) => ['--rebase', '-r', '--force', '-f'].includes(x)) ? 'safe' : 'risky';
    if (sub === 'merge') return rest.includes('--ff-only') && !rest.includes('--abort') ? 'safe' : 'risky';
    if (sub === 'restore') return rest.includes('--staged') && !rest.includes('--worktree') && !rest.includes('-W') ? 'safe' : 'risky';
    if (sub === 'stash') return ['list', 'show'].includes(rest[0]) ? 'read' : 'risky';
    if (sub === 'worktree') return rest[0] === 'list' ? 'read' : 'risky';
    if (sub === 'config') return rest[0] === '--get' || rest[0] === '--list' || rest[0] === '-l' ? 'read' : 'risky';
    if (sub === 'add') return 'safe';
    if (sub === 'commit') return rest.some((x) => ['--amend', '--no-verify', '-n', '--no-gpg-sign'].includes(x)) ? 'risky' : 'safe';
    if (sub === 'switch') return rest.includes('-c') && !rest.some((x) => ['-C', '--force-create', '--discard-changes', '-f', '--force'].includes(x)) ? 'safe' : 'risky';
    if (sub === 'checkout') return rest.includes('-b') && !rest.some((x) => ['-B', '-f', '--force'].includes(x)) ? 'safe' : 'risky';
    return 'risky';
  }
  if (cmd === 'docker') { const sub = r.find((x) => !x.startsWith('-')); if (sub === 'compose') { const s2 = r[r.indexOf('compose') + 1 ]; if (['ps', 'logs', 'config', 'ls', 'top', 'images'].includes(s2)) return 'read'; return ['restart', 'start'].includes(s2) && !r.slice(r.indexOf('compose') + 2).some((x) => dockerNever(x)) ? 'safe' : 'risky'; } if (sub === 'restart' || sub === 'start') { const names = r.slice(r.indexOf(sub) + 1).filter((x) => !x.startsWith('-')); return names.length && !names.some((x) => dockerNever(x)) ? 'safe' : 'risky'; } if (sub === 'network' || sub === 'volume' || sub === 'image' || sub === 'container') return ['ls', 'inspect', 'list'].includes(r[r.indexOf(sub) + 1]) ? 'read' : 'risky'; return C().dockerRead.has(sub) ? 'read' : 'risky'; }
  if (cmd === 'systemctl') { const sub = r.find((x) => !x.startsWith('-')); if (C().systemctlRead.has(sub)) return 'read'; return systemctlUserSafe(r) ? 'safe' : 'risky'; }
  if (cmd === 'ip') return ['a', 'addr', 'address', 'route', 'link', 'neigh', '-br', '-s', '-4', '-6'].includes(r[0]) && !r.some((x) => /^(add|del|delete|set|flush|change|replace)$/.test(x)) ? 'read' : 'risky';
  if (cmd === 'gh') { const [a1, a2] = r.filter((x) => !x.startsWith('-')); return ({ pr: ['list', 'view', 'status', 'diff', 'checks'], issue: ['list', 'view', 'status'], run: ['list', 'view'], repo: ['view', 'list'], release: ['list', 'view'], auth: ['status'] }[a1] ?? []).includes(a2) ? 'read' : 'risky'; }
  if (cmd === 'tmux') return ['ls', 'list-sessions', 'list-windows', 'capture-pane', 'has-session'].includes(r[0]) ? 'read' : 'risky';
  if (cmd === 'sed') return sedIsRead(r) ? 'read' : 'risky';
  // running a project's own tests or build: it executes that repo's code, but only the user's own repos on the lab machines, and it needs no approval to look at the result
  if (cmd === 'npm') { const s1 = r.find((x) => !x.startsWith('-')); const s2 = r[r.indexOf(s1) + 1]; return s1 === 'test' || s1 === 't' || (s1 === 'run' && ['test', 'lint', 'check', 'build', 'typecheck'].includes(s2)) || ['ls', 'outdated', 'view'].includes(s1) ? 'safe' : 'risky'; }
  if (cmd === 'node') return (r[0] === '--test' || r[0] === '--check') && r.slice(1).every((x) => !x.startsWith('-') || x === '--test-reporter=spec') ? 'safe' : 'risky';
  if (cmd === 'pytest' || (cmd === 'python3' || cmd === 'python') && r[0] === '-m' && r[1] === 'pytest' || cmd === 'uv' && r[0] === 'run' && r[1] === 'pytest') return flags.some((f) => /^--(rootdir|basetemp|junitxml|resultlog|html|cov-report)/.test(f)) ? 'risky' : 'safe';
  if (cmd === 'python3' || cmd === 'python') return r[0] === '-m' && ['py_compile', 'json.tool'].includes(r[1]) ? 'safe' : 'risky';
  // ask27b: asks the local model model and prints its answer; it writes nothing and reaches nothing but the local broker. Allowed to run directly only in its plain form:
  // the flags -s/-m/-t/-j each with a value, and exactly one positional argument (the task text). A file argument is not allowed (it would let an engine point it at any file and read the answer).
  if (cmd === 'ask27b') {
    let pos = 0;
    for (let i = 0; i < r.length; i++) { if (['-s', '-m', '-t', '-j'].includes(r[i])) { if (i + 1 >= r.length) return 'risky'; i++; } else if (r[i].startsWith('-')) return 'risky'; else pos++; }
    return pos === 1 ? 'read' : 'risky';
  }
  if (cmd === 'ping') return r.includes('-c') && !r.includes('-f') ? 'read' : 'risky';
  if (cmd === 'curl') { const ok = r.every((x) => !x.startsWith('-') || ['-s', '-S', '-sS', '-f', '-L', '-I', '-m', '--max-time', '-sf', '-fsS', '-sL'].includes(x)); const urls = r.filter((x) => !x.startsWith('-') && !/^\d+$/.test(x)); return ok && urls.length === 1 && /^https?:\/\//.test(urls[0]) ? 'read' : 'risky'; }
  return 'risky';
}

// -> { tier, why, segs: [argv...] | null, groups }   (segs is every command's argv, flat, for the policy checks)
const RANK = { read: 0, safe: 1, risky: 2 };
// The user's own command rules (Settings > Gateway rules, gateway/rules-store.mjs). An "always ask" prefix matches when its words appear in order in a command
// that starts with the first one (flags in between are fine, so `git -C x push` still matches `git push`); over-asking is the safe failure. A "run without
// asking" prefix must match the START of the command exactly, and only lifts "not on the safe list": shell features, the secret and student walls and the
// no-change-receives-a-pipe rule all still apply, because they are checked before or after this.
const askRuleFor = (argv, rules) => {
  const w = argv.map((x, i) => (i === 0 ? x.replace(/^.*\//, '') : x));
  for (const r of rules) { if (w[0] !== r.words[0]) continue; let i = 1; for (let k = 1; k < w.length && i < r.words.length; k++) if (w[k] === r.words[i]) i++; if (i >= r.words.length) return r.text; }
  return null;
};
const segTier = (argv, extra) => { const t = classifySeg(argv); return t === 'risky' && extra.commandAllow.some((r) => r.words.every((w, i) => argv[i] === w)) ? 'safe' : t; };

export function classify(cmd) {
  const p = parse(cmd); if (!p.ok) return { tier: 'risky', why: `uses a ${p.reason}`, segs: null };
  let tier = 'read', why = '';
  const extra = getExtraRules();
  for (const s of p.segs) { const hit = askRuleFor(s, extra.commandAsk); if (hit) return { tier: 'risky', why: `your gateway rule "${hit}" always asks first`, segs: p.segs, groups: p.groups }; }
  for (const g of p.groups) {
    const tiers = g.pipes.map((s) => segTier(s.argv, extra)), bad = tiers.indexOf('risky');
    if (bad >= 0) return { tier: 'risky', why: `${g.pipes[bad].argv[0]} is not on the safe list`, segs: p.segs, groups: p.groups };
    if (tiers.slice(1).some((t) => t === 'safe')) /* a change may feed a pipe (npm test | tail) but never receive one */ return { tier: 'risky', why: 'a change inside a pipeline', segs: p.segs, groups: p.groups };
    for (const t of tiers) if (RANK[t] > RANK[tier]) tier = t;
  }
  if (tier === 'safe' && p.segs.flat().some((x) => NEON_DIR.test(x))) return { tier: 'risky', why: 'a command that runs code must not work inside ~/.neon (sandbox workspaces and backups hold files the assistants wrote)', segs: p.segs, groups: p.groups };
  return { tier, why, segs: p.segs, groups: p.groups };
}


// Only search-pattern operands are text. File operands (including -f/--file)
// still pass through all policy checks. Unknown options keep the conservative
// behavior rather than guessing which following operand is a pattern.
// Besides grep/rg this knows two more places where an argument is a MATCH EXPRESSION, never a file that gets opened: the value after find's -name/-path/-regex
// family, and git's search pattern (`git grep PATTERN`) plus glob pathspecs of `git ls-files` (which only lists names). Pathspecs of any command that reads
// contents (git grep ... -- PATH, git log/diff/show -- PATH) stay operands, so a tracked .env still cannot be searched by naming it.
const FIND_MATCHERS = new Set(['-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-lname', '-ilname']);
function gitPatternIndexes(argv) {
  let i = 1; while (i < argv.length && argv[i].startsWith('-')) i += ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(argv[i]) ? 2 : 1;
  const sub = argv[i], out = new Set();
  if (sub === 'ls-files') for (let k = i + 1; k < argv.length; k++) if (!argv[k].startsWith('-') && /[*?[]/.test(argv[k])) out.add(k);
  if (sub === 'grep') {
    let positional = null, explicit = false;
    for (let k = i + 1; k < argv.length; k++) {
      const a = argv[k];
      if (a === '--') break;
      if (a === '-e') { if (++k >= argv.length) return new Set(); out.add(k); explicit = true; continue; }
      if (['-A', '-B', '-C', '-m', '--max-depth', '-f', '-O', '--threads'].includes(a)) { if (++k >= argv.length) return new Set(); continue; } // -f FILE is a file: left as an operand
      if (a.startsWith('-')) continue;
      if (positional === null) positional = k;
    }
    if (!explicit && positional !== null) out.add(positional);
  }
  return out;
}
export function searchPatternIndexes(argv) {
  if (argv[0] === 'find') { const out = new Set(); for (let i = 1; i < argv.length - 1; i++) if (FIND_MATCHERS.has(argv[i])) out.add(i + 1); return out; }
  if (argv[0] === 'git') return gitPatternIndexes(argv);
  if (!['grep', 'egrep', 'fgrep', 'rg'].includes(argv[0])) return new Set();
  const patterns = new Set(); let explicit = false, options = true, positional = null;
  const valueFlags = new Set(['-f', '--file', '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '-A', '-B', '-C', '--after-context', '--before-context', '--context', '-m', '--max-count', '--max-depth', '--encoding', '--color', '--colors', '--include', '--exclude', '--exclude-dir']);
  const simpleLong = new Set(['--recursive', '--line-number', '--fixed-strings', '--extended-regexp', '--perl-regexp', '--ignore-case', '--word-regexp', '--count', '--files-with-matches', '--files-without-match', '--no-messages', '--invert-match', '--only-matching', '--quiet', '--hidden', '--no-ignore', '--heading', '--no-heading', '--with-filename', '--no-filename']);
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (options && a === '--') { options = false; continue; }
    if (options && (a === '-e' || a === '--regexp')) {
      if (++i >= argv.length) return new Set();
      patterns.add(i); explicit = true; continue;
    }
    if (options && (a.startsWith('--regexp=') || /^-e./.test(a))) { patterns.add(i); explicit = true; continue; }
    if (options && (a === '-f' || a === '--file' || a.startsWith('--file=') || /^-f./.test(a))) explicit = true;
    if (options && valueFlags.has(a)) { if (++i >= argv.length) return new Set(); continue; }
    if (options && /^--[^=]+=/.test(a)) { if (!valueFlags.has(a.split('=')[0])) return new Set(); continue; }
    if (options && a.startsWith('-') && a !== '-') {
      if (simpleLong.has(a) || /^-[rRnHhFiEwvcLlsoqIaUx]+$/.test(a) || /^-[mABC][0-9]+$/.test(a) || /^-f./.test(a)) continue;
      return new Set();
    }
    if (positional === null) positional = i;
  }
  if (!explicit && positional !== null) patterns.add(positional);
  return patterns;
}

// The directory rules in policy.mjs need a "/" in front of the name (`/.ssh/`), so an operand written RELATIVE to where an earlier `cd` left us
// (`cd ~ && cat .ssh/config`, `cd ~ && cd .ssh && cat config`) used to pass. This walks the groups in order, follows each `cd`, and checks every relative
// operand where it really points. A `cd` it cannot follow (`cd -`, `cd ~user`, two operands) is refused rather than guessed.
function cwdHits(groups, klass, home, lift = null, start = null) {
  if (!Array.isArray(groups) || typeof home !== 'string' || !home.startsWith('/')) return null; // POSIX shells only
  let cwd = posix.normalize(typeof start === 'string' && start.startsWith('/') ? start : home).replace(/(.)\/$/, '$1');
  const hitFor = (abs, shown) => (looksSecret(abs) && !liftedArg(abs, lift) ? { kind: 'secret', arg: shown } : klass !== 'local' && looksStudent(abs) ? { kind: 'student', arg: shown } : null);
  for (const g of groups) {
    for (const { argv } of g.pipes ?? []) {
      if (!argv?.length) continue;
      if (argv[0] === 'cd' && g.pipes.length === 1) {
        const ops = argv.slice(1).filter((a) => a !== '-L' && a !== '-P' && a !== '--');
        if (ops.length > 1 || (ops[0] ?? '').startsWith('-') || /^~[^/]/.test(ops[0] ?? '')) return { kind: 'broad', arg: `cd ${ops.join(' ')}`.trim() };
        const t = ops[0] ?? '~';
        cwd = posix.resolve(t === '~' ? home : t.startsWith('~/') ? `${home}/${t.slice(2)}` : t.startsWith('/') ? t : `${cwd}/${t}`);
        const h = hitFor(cwd, argv.slice(1).join(' ')); if (h) return h;
        continue;
      }
      const text = searchPatternIndexes(argv);
      for (let i = 1; i < argv.length; i++) {
        if (text.has(i)) continue;
        let a = argv[i];
        if (a.startsWith('--')) { const eq = a.indexOf('='); if (eq < 0) continue; a = a.slice(eq + 1); } else if (a.startsWith('-')) continue; // --file=.ssh/x carries a path
        if (!a || a.startsWith('/') || a.startsWith('~')) continue; // absolute and ~ operands were checked as typed
        const h = hitFor(posix.resolve(cwd, a), argv[i]); if (h) return h;
      }
    }
  }
  return null;
}

// What a student-data or secret rule would object to in this command (strings only; the sandbox is the real wall on neon).
// `groups` + `home` (both optional) switch on the folder-aware pass above; callers that only have argv lists keep the old behaviour.
// With secret exceptions (Settings > Gateway rules) a RELATIVE operand cannot be judged as typed (`.env` after `cd ~/projects/app` is an exempt path, `.env` after `cd ~/x`
// is not), so when the folder-aware pass is available it alone decides those; absolute and ~/ operands are still checked as typed. With no exceptions nothing changes.
// lift: a pipeline job's approved paths ({ root, paths, repo? }, core/pipeline/permissions.mjs). An argument that is exactly one of them
// (relative, or inside root or repo) passes the secret wall when only a word in its file name made it a secret (secretByWordOnly).
// cwd: where the command starts, when that isn't home (a job's check runs in its working copy; it is checked as the repo it stands for).
export function policyHits(segs, klass, { groups = null, home = null, cwd = null, lift = null } = {}) { return argvHits(segs, klass, !!groups && getExtraRules().secretExempt.length > 0, lift) ?? (groups ? cwdHits(groups, klass, home, lift, cwd) : null); }
const isRelativeOperand = (a) => !/^(\/|~|[A-Za-z]:[\\/])/.test(a);
const liftedArg = (a, lift) => !!lift && [null, lift.root, lift.repo].some((base) => (base ? a.startsWith(`${base}/`) && lift.paths.includes(a.slice(base.length + 1)) : lift.paths.includes(a))) && secretByWordOnly(a);
// The user's own Nextcloud site is private as a whole, so the shell is not a way to the pages the browser and web_fetch refuse: a web client pointed at it, or
// a script given on the command line that names it. (An address merely mentioned, as in a commit message, is not a fetch.)
const WEB_CLIENT = /^(\S*\/)?(curl|wget|xh|httpie)$/, SCRIPT_HOST = /^(\S*\/)?(python3?|node|perl|ruby|bash|sh|zsh)$/, REMOTE_CLIENT = /(^|[\s;|&(])(curl|wget)\s/;
function privateSiteHit(segs) {
  for (const s of segs ?? []) {
    const client = s.some((w) => WEB_CLIENT.test(w)) || (s[0] === 'ssh' && s.some((w) => REMOTE_CLIENT.test(w)));
    if (!client && !(s.some((w) => SCRIPT_HOST.test(w)) && s.some((w) => /^-[a-z]*[ce]$/.test(w)))) continue;
    const hit = s.find((w) => namesPrivateSite(w, client));
    if (hit) return hit;
  }
  return null;
}
function argvHits(segs, klass, deferRelativeSecrets = false, lift = null) {
  // Search expressions are text, not resource operands. Pattern files and all
  // other arguments remain subject to credential and protected-data checks.
  const resources = (segs ?? []).flatMap((s) => { const patterns = searchPatternIndexes(s); return s.filter((_a, i) => !patterns.has(i)); });
  const blockedCredential = resources.find((a) => looksSecret(a) && !(deferRelativeSecrets && isRelativeOperand(a)) && !liftedArg(a, lift));
  // `by: 'text'` = only an argument-TEXT rule matched (not a file or folder name), so the refusal can say so: an admin `secrets` grant lifts it, a `code` grant does not.
  if (blockedCredential) return isSecretPath(blockedCredential) ? { kind: 'secret', arg: blockedCredential } : { kind: 'secret', arg: blockedCredential, by: 'text' };
  if (klass !== 'local') {
    const site = privateSiteHit(segs); // ahead of the name rules: this one has no override card
    if (site) return { kind: 'site', arg: site };
    const stu = resources.find((a) => looksStudent(a));
    if (stu) return { kind: 'student', arg: stu };
    // docker logs/exec/cp against a container that holds student data
    // Only a word that can be a container (or image) NAME counts here: a path, a mount (`/x/assistant-workbench/app:/work`) or a NAME=value is not one. A mount that really
    // reaches student data is still refused by the path rules in `resources` above, so this only stops this repo's own name ("workbench") from refusing every docker run (audit F15).
    const dockerSeg = (segs ?? []).find((s) => s[0] === 'docker'); if (dockerSeg && dockerSeg.slice(1).some((a) => !a.startsWith('-') && !/[\/~=]/.test(a) && looksStudentContainer(a))) return { kind: 'student', arg: 'a student-data container' };
    // a recursive search from a broad root would walk into student folders (-r or -R anywhere in a flag bundle: `grep -rn` is the usual spelling, and it used to slip past this check)
    const rec = (segs ?? []).find((s) => (['grep', 'egrep', 'fgrep', 'rg', 'find', 'du', 'ls', 'tree'].includes(s[0])) && (s[0] === 'find' || s[0] === 'tree' || s.some((a) => /^-[a-zA-Z]*[rR][a-zA-Z]*$|^--recursive/.test(a)) || s[0] === 'rg'));
    if (rec && rec.slice(1).some((a) => getExtraRules().broadRoots.has(a.length > 1 ? a.replace(/\/$/, '') : a))) return { kind: 'broad', arg: 'a search from a root that contains student folders' };
  }
  return null;
}

export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// The command lists in force, for Settings > Gateway rules (gateway/rules-describe.mjs). The git line is a summary of the git branches in classifySeg.
export const describeClassifier = () => { const c = C(), sorted = (set) => [...set].sort(); return {
  read: sorted(c.read), gitRead: sorted(c.gitRead),
  gitSafe: ['add', 'commit (not --amend or --no-verify)', 'branch NAME', 'pull --ff-only', 'merge --ff-only', 'restore --staged', 'switch -c', 'checkout -b'],
  dockerRead: sorted(c.dockerRead), dockerNever: sorted(c.dockerNever).join('|'), systemctlRead: sorted(c.systemctlRead), systemctlSafe: sorted(c.systemctlSafe), userUnits: sorted(c.userUnits) }; };
