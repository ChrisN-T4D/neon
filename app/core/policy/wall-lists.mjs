// The gateway's walls as DATA: every list that used to be a hard-coded regex or Set in policy.mjs and classify.mjs, with its built-in default, the text Settings
// shows for it, and the code that checks a line and compiles it. policy.mjs and classify.mjs run on the compiled form; gateway/rules-store.mjs keeps the user's edits
// (what they added to a list and what they removed from it, relative to these defaults, so a built-in rule added to the code later still reaches them unless they removed it).
//
// A line in a path / name / text list is a pattern or `re:` followed by a regular expression. Everything is case-insensitive. A line starting with # is a comment.
//   path  - `*` inside one folder name, `**` across folders, `?` one character, a leading `~/` is the home folder; a line with no slash matches that folder or file name
//           anywhere; a match covers everything under it.
//   name  - the same, but matched against the LAST part of the path only (`*.pem`, `.env.*`).
//   text  - matched against a command argument as typed: plain text, or `re:`.
//   word  - one plain word per line (a command, a git or docker or systemctl subcommand, a unit, a container name).
//   abs   - an absolute folder (`/home`).      rel - a folder under the home folder, no wildcards (hidden from sandboxed commands on neon).
//   prefix / tool - the always-ask and run-without-asking command prefixes and the always-ask tool names (they start empty).
import { homedir } from 'node:os';

export const MAX_ITEMS = 200, MAX_LEN = 300;
const CONTROL = /[\u0000-\u001f\u007f]/;

// Command guards. A command that can run anything, reach another machine, or destroy data cannot be put on the read-only or run-without-asking lists unless the guard that
// names it has been switched off (Settings > Command guards; every guard starts on). Lifting a guard only allows you to ADD such a command to a list: the secret and student
// walls and the shell-feature check still apply to it, and a built-in line is never blocked by a guard.
const WORDS = (s) => s.split(/\s+/).filter(Boolean);
export const GUARDS = [
  { id: 'shells', title: 'Shells and command wrappers', words: WORDS('bash sh dash zsh fish ksh csh tcsh eval exec env xargs nohup setsid timeout nice ionice time watch command builtin'),
    why: 'These run whatever command they are given (bash -c "..."), so allowing one lets an assistant run anything without a card.' },
  { id: 'privilege', title: 'sudo, su and doas', words: WORDS('sudo su doas'), why: 'Root access: anything after it runs as root.' },
  { id: 'interpreters', title: 'Scripting languages', words: WORDS('python python3 perl ruby php lua node nodejs deno bun awk gawk mawk busybox'), why: 'A one-line flag (-c, -e) or a script file runs arbitrary code.' },
  { id: 'runners', title: 'Tools that can run other commands', words: WORDS('find sed tee tar unzip make npx'),
    why: 'find -exec, sed e/w, tar --to-command, make targets and npx packages all run code. find and sed already run without a card in their safe forms (find without -exec or -delete, sed -n Np); adding them to a list replaces those flag checks.' },
  { id: 'remote', title: 'ssh and remote copy', words: WORDS('ssh scp sftp rsync nc ncat netcat socat telnet'), why: 'Reach other machines, or send data out of this one.' },
  { id: 'destructive', title: 'Destructive and system commands', words: WORDS('rm dd shred mkfs wipefs fdisk parted chmod chown kill pkill killall shutdown reboot poweroff halt init mount umount iptables nft ufw crontab passwd useradd userdel usermod visudo'),
    why: 'Delete data, change permissions, stop processes or the machine, or change accounts, mounts and the firewall.' },
];
export const GUARD_IDS = new Set(GUARDS.map((g) => g.id));
export const NEVER_ALLOW = new Set(GUARDS.flatMap((g) => g.words)); // every guarded word, whether or not its guard is on
const GUARD_OF = new Map(GUARDS.flatMap((g) => g.words.map((w) => [w, g])));
// -> the guard that blocks this word right now, or null (not a guarded word, or its guard is lifted).
export const blockingGuard = (word, lifted = new Set()) => { const g = GUARD_OF.get(word); return g && !lifted.has(g.id) ? g : null; };

const PATH_HELP = 'One per line. `*` matches inside one folder name, `**` crosses folders, `~/` is your home folder; a line with no slash matches that name anywhere; a match covers everything under it. Or `re:` and a regular expression. Case does not matter; a line starting with # is a comment and is not saved.';
const NAME_HELP = 'One per line, matched against the last part of the path only: `*`, `?`, or `re:` and a regular expression. Case does not matter.';

export const SECTIONS = [
  { id: 'secrets', title: 'Secrets', blurb: 'Refused to every assistant, with no per-call override card. A path that matches a folder pattern or a file name pattern is a secret unless an exception matches it; an exception beats every rule that matches.' },
  { id: 'student', title: 'Private data', blurb: 'Cloud engines (Claude, Codex) are refused; the private local model may. The rule is a guess from the name, so one call can be overruled on its approval card.' },
  { id: 'writes', title: 'Writes that always ask', blurb: 'write_file runs directly only inside non-hidden folders under the home folder (with a backup and an undo id). These always show a card because something would later run them as you.' },
  { id: 'commands', title: 'Commands', blurb: 'Each command in a pipeline or chain must be on a list to run without a card. Any shell feature it cannot be sure about (redirect to a file, $( ), variables, globs, background &) makes the whole command ask.' },
  { id: 'guards', title: 'Command guards', blurb: 'Normally a shell, sudo, ssh, a scripting language or a destructive command cannot be added to the read-only or run-without-asking command lists, because it would let an assistant run anything without a card. Each switch below is named for what it would allow, and every switch starts OFF, which keeps that guard in place. Turn one on to be able to add those commands to a list (you are asked to confirm). It only lets you add them: the secret and private-data walls still apply, and you still decide what goes on the list.' },
  { id: 'tools', title: 'Tools', blurb: 'A tool you tick shows an approval card every time, before it runs.' },
  { id: 'sandbox', title: 'Sandbox (neon)', blurb: 'On neon, read commands run in a sandbox where these folders are really invisible. A secret folder you exempt (or exempt everything under) is unhidden.' },
];

const W = (s) => s.split(/\s+/).filter(Boolean);
export const SPEC = [
  // ---- secrets
  { key: 'secretPaths', section: 'secrets', kind: 'path', title: 'Secret folders and paths', help: PATH_HELP,
    defaults: ['.ssh', '.gnupg', '/run/secrets', ...W('neon opencode rclone gh').map((x) => `.config/${x}`), '.codex', '.neon-node', 'agent-bridge', '.claude', '.aws', '.kube', '.docker/config*', '.railway*',
      '.local/share/opencode', '.local/share/keyrings', '.local/share/neon/codex-home', '.local/share/neon/opencode-home', '.local/share/neon/document-runners'] },
  { key: 'secretFileNames', section: 'secrets', kind: 'name', title: 'Secret file names', help: NAME_HELP,
    defaults: ['.env', '.env.*', '*.env', '*.pem', '*.key', 'id_*', '*token*', '*secret*', '*credential*', 'auth.json', '.netrc', '.git-credentials', '.claude.json', '.npmrc', '.pypirc', '*.kdbx', '*password*'] },
  { key: 'secretArgText', section: 'secrets', kind: 'text', title: 'Secret-looking command arguments', help: 'Text matched against each command argument as typed, so a command is refused even when the path is not spelled out. Plain text, or `re:` and a regular expression. Case does not matter.',
    // `.env` as a file or folder name (`.env`, `.env.local`, `/app/.env`, `dir.env/`), not as source text: `process.env.PORT` and `import.meta.env.X` are code, and the old `\.env\b` refused every
    // edit that mentioned them (2026-11-19: a one-line `sed` on server.js was refused as "a secret" and stalled a billing change). A real .env file is still caught by the file-name rules.
    defaults: [String.raw`re:/\.ssh\b`, String.raw`re:\bid_(ed25519|rsa)\b`, String.raw`re:(?:^|[^\w])\.env\b|\w\.env(?=$|[\/\\])`] },
  { key: 'secretExceptions', section: 'secrets', kind: 'path', title: 'Not a secret (exceptions)', exception: true, help: `Lifts the secret wall for these paths, for every assistant, wherever any rule above would have refused them. Keep it narrow and use "Check a path" first. Do not exempt ~/.config/neon: it holds these rules and Neon's soul, and an assistant could then rewrite them. Exempt a whole hidden folder (like ~/.config/gh) and commands see it too; exempt one file inside a hidden folder and only read_file and the Claude Code gate see it. Masking of token-looking values in what a command prints stays on. ${PATH_HELP}`, defaults: [] },
  // ---- student data
  { key: 'studentPaths', section: 'student', kind: 'path', title: 'Private data paths', help: PATH_HELP,
    defaults: [String.raw`re:[\\/]grading([\\/]|$)`, String.raw`re:(^|[\\/])(students([\\/]|$)|student[\\/](work|data|files?|papers?|essays?|submissions?|records?|grades?)([\\/]|$)|students?[ _-]?(work|data|submissions?|papers?|essays?|files?|records?|grades?|names?|info\w*)([\\/]|$))`,
      String.raw`re:\.local[\\/]share[\\/]neon([\\/]|$)`, String.raw`re:(^|[\\/])private([\\/]|$)`] },
  { key: 'studentExceptions', section: 'student', kind: 'path', title: 'Not private data (exceptions)', exception: true, help: `For paths the name guess gets wrong. It only turns off the private-data rule; it never touches the secret wall. ${PATH_HELP}`, defaults: [] },
  { key: 'studentContainers', section: 'student', kind: 'word', title: 'Private-data container names', help: 'A docker command whose arguments contain any of these words (anywhere in the name) is treated as touching private data. One word per line.', defaults: W('nextcloud') },
  { key: 'studentUrlText', section: 'student', kind: 'word', title: 'Private-data web addresses', help: 'The headless browser asks before a cloud engine opens an address containing any of these words. One word per line. Your own Nextcloud site is private as a whole without being listed: cloud engines get no web page of it.', defaults: W('nextcloud') },
  { key: 'studentUrlExceptions', section: 'student', kind: 'host', exception: true, title: 'Websites that are not private data', help: 'One site per line (like docs.example.com). The private-data rules stop applying to its pages, except addresses that point at grading.', defaults: [] },
  { key: 'broadSearchRoots', section: 'student', kind: 'abs', title: 'Search roots that contain private folders', help: 'A recursive search (grep -r, find, rg, du, ls -R, tree) from one of these folders is refused for a cloud engine: name the folder you want instead. One absolute path per line.', defaults: ['/', '/home', '/home/neon', '/srv', '/mnt', '/data'] },
  // ---- writes
  { key: 'writeCardPaths', section: 'writes', kind: 'path', title: 'Write cards: folders and paths', help: PATH_HELP, defaults: ['node_modules', String.raw`re:^/opt/neon([\\/]|$)`] },
  { key: 'writeCardFileNames', section: 'writes', kind: 'name', title: 'Write cards: file names that run commands', help: NAME_HELP,
    defaults: ['package.json', 'makefile', 'gnumakefile', 'conftest.py', 'pyproject.toml', 'setup.py', 'setup.cfg', 'pytest.ini', 'tox.ini', '*.sh', '*.bash', '*.ps1', '*.bat', '*.cmd'] },
  // ---- commands
  { key: 'commandAsk', section: 'commands', kind: 'prefix', title: 'Commands that always ask', help: 'A command prefix, one per line. Any command that has these words in order (flags in between are fine) shows an approval card, even when it would normally run. Applies to Linux devices.', defaults: [] },
  { key: 'commandAllow', section: 'commands', kind: 'prefix', allow: true, title: 'Commands that run without asking (extra)', help: 'A command prefix of at least two words, one per line, matched from the start (everything after it is allowed too: flags and arguments). It only lifts "not on the safe list": the secret and private-data walls and the shell-feature check still apply. A command that belongs to a guarded group (shells, sudo, interpreters, ssh, destructive commands) can only be listed here once you lift that guard under Command guards.', defaults: [] },
  { key: 'readCommands', section: 'commands', kind: 'word', guard: 'cmd', title: 'Read-only commands (run without asking)', help: 'One command per line. Some have extra flag checks in the code (journalctl, tailscale, sort, rg, tree, diff), which stay. A guarded command (a shell, sudo, an interpreter, ssh, a destructive command) can only be added once you lift its guard under Command guards.',
    defaults: W('basename cat cd column cut date df diff dirname du echo egrep false fgrep file findmnt free getent grep head hostname id journalctl jq ls lsblk lscpu lsof md5sum nl nproc nvidia-smi pgrep printf ps pwd readlink realpath rg sensors seq sha256sum sleep sort ss stat tail tailscale timedatectl tr tree true uname uniq uptime wc which whoami') },
  { key: 'gitReadSubcommands', section: 'commands', kind: 'word', title: 'git subcommands that only look', help: 'One per line. (git add, commit, pull --ff-only and the other small changes have their own flag checks in the code.)', defaults: W('status log diff show rev-parse describe ls-files blame remote fetch shortlog ls-remote tag reflog cat-file name-rev') },
  { key: 'dockerReadSubcommands', section: 'commands', kind: 'word', title: 'docker subcommands that only look', help: 'One per line.', defaults: W('ps images logs inspect stats top port version info diff history') },
  { key: 'systemctlReadSubcommands', section: 'commands', kind: 'word', title: 'systemctl subcommands that only look', help: 'One per line.', defaults: W('status is-active is-enabled is-failed list-units list-timers list-unit-files show cat') },
  { key: 'systemctlSafeSubcommands', section: 'commands', kind: 'word', title: 'systemctl --user subcommands that run without asking', help: 'One per line. Only for the units listed below, and only with --user.', defaults: W('restart start reload reset-failed daemon-reload') },
  { key: 'systemctlUserUnits', section: 'commands', kind: 'word', title: 'User units that may be restarted without asking', help: 'One unit name per line (not the shell itself: it would end its own run; not phone-gateway: it holds the approvals).', defaults: [] },
  { key: 'dockerNeverRestart', section: 'commands', kind: 'word', title: 'Containers never restarted without asking', help: 'A docker restart or start of a container whose name contains one of these words always asks. One word per line.', defaults: W('traefik authelia postgres mariadb mysql redis nextcloud neon') },
  // ---- command guards (rendered as switches; a line is a guard id that is lifted)
  { key: 'guardsLifted', section: 'guards', kind: 'guard', title: 'Command guards that are lifted', help: 'Switches. Empty means every guard is on.', defaults: [] },
  // ---- tools
  { key: 'toolAsk', section: 'tools', kind: 'tool', title: 'Tools that always ask', help: 'Tick a tool and it shows an approval card every time, before it runs.', defaults: [] },
  // ---- sandbox
  { key: 'sandboxHideSecret', section: 'sandbox', kind: 'rel', title: 'Folders hidden from every sandboxed command', help: 'One folder per line, relative to the home folder, no wildcards.',
    defaults: ['.ssh', '.gnupg', '.codex', '.claude', '.claude.json', ...W('neon opencode rclone gh').map((x) => `.config/${x}`), '.local/share/opencode', '.local/share/neon/codex-home', '.local/share/neon/opencode-home', '.local/share/neon/document-runners', '.netrc', '.git-credentials', '.railway'] },
  { key: 'sandboxHideStudent', section: 'sandbox', kind: 'rel', title: 'Folders hidden from cloud callers\' sandboxed commands', help: 'One folder per line, relative to the home folder, no wildcards. The private local model still sees them.', defaults: ['.local/share/neon', 'workspace/private'] },
];
export const SPEC_BY_KEY = Object.fromEntries(SPEC.map((s) => [s.key, s]));
export const LIST_KEYS = SPEC.map((s) => s.key);
export const DEFAULTS = Object.freeze(Object.fromEntries(SPEC.map((s) => [s.key, Object.freeze([...s.defaults])])));

const norm = (s) => String(s).trim().toLowerCase();
// The text lines of a list as typed: trimmed, comments and blanks dropped, case-insensitive duplicates dropped.
export function cleanLines(list) {
  const seen = new Set(), out = [];
  for (const x of list ?? []) { const t = String(x).trim(); if (!t || t.startsWith('#') || seen.has(norm(t))) continue; seen.add(norm(t)); out.push(t); }
  return out;
}
// The saved delta for one list: what he added and what he removed, relative to the built-in lines.
export function toDelta(key, lines) {
  const want = cleanLines(lines), def = DEFAULTS[key], dset = new Set(def.map(norm)), wset = new Set(want.map(norm));
  return { add: want.filter((l) => !dset.has(norm(l))), remove: def.filter((l) => !wset.has(norm(l))) };
}
export function applyDelta(key, delta) {
  const rm = new Set((delta?.remove ?? []).map(norm));
  return cleanLines([...DEFAULTS[key].filter((l) => !rm.has(norm(l))), ...(delta?.add ?? [])]);
}

// ---- compiling
const REDOS = /\([^()]*[+*][^()]*\)[+*{]/; // a group that already repeats, repeated again: (a+)+
const SAMPLES = ['/home/user/projects/app/readme.txt', '/srv/data/file.csv', '/etc/hosts', 'README.md', 'file'];

export function compileRegexLine(src) {
  if (!src) return { error: 'has nothing after re:' };
  if (src.length > MAX_LEN) return { error: `is longer than ${MAX_LEN} characters` };
  if (CONTROL.test(src)) return { error: 'has a control character' };
  if (REDOS.test(src)) return { error: 'repeats a group that already repeats, which can make a check run away' };
  let regex; try { regex = new RegExp(src, 'i'); } catch (e) { return { error: `is not a valid regular expression (${String(e.message).replace(/^Invalid regular expression: /, '').slice(0, 60)})` }; }
  if (regex.test('') || SAMPLES.filter((s) => regex.test(s)).length >= 2) return { error: 'is too broad: it would match almost every path' };
  return { regex };
}

// A path pattern: see the header. A `~/` is the home folder.
export function compilePathPattern(raw, home = homedir()) {
  let s = String(raw ?? '').trim().replace(/\\/g, '/');
  if (!s) return { error: 'is empty' };
  if (s.length > MAX_LEN) return { error: `is longer than ${MAX_LEN} characters` };
  if (CONTROL.test(s)) return { error: 'has a control character' };
  if (s === '~') s = home; else if (s.startsWith('~/')) s = `${home}/${s.slice(2)}`;
  s = s.replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1');
  if (s.split('/').includes('..')) return { error: 'uses ".." (write the real path)' };
  if (s.replace(/[*?/]/g, '').length < 3) return { error: 'is too broad: it needs at least 3 plain characters besides * ? and /' };
  if ((s.match(/\*\*/g) ?? []).length > 2 || (s.match(/\*/g) ?? []).length > 8) return { error: 'has too many wildcards' };
  const re = globBody(s);
  const regex = new RegExp(s.startsWith('/') || /^[A-Za-z]:\//.test(s) ? `^${re}(/|$)` : `(^|/)${re}(/|$)`, 'i');
  // A pattern with no wildcard that sits inside the home folder can also be hidden from sandboxed commands.
  const literal = !/[*?]/.test(s) && s.startsWith(`${home}/`) ? s.slice(home.length + 1) : null;
  return { regex, literal };
}
function globBody(s) {
  let re = '';
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '*') { if (s[i + 1] === '*') { re += '.*'; i++; } else re += '[^/]*'; } else if (c === '?') re += '[^/]'; else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&'); }
  return re;
}
export function compileNamePattern(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { error: 'is empty' };
  if (s.length > MAX_LEN) return { error: `is longer than ${MAX_LEN} characters` };
  if (CONTROL.test(s)) return { error: 'has a control character' };
  if (/[\\/]/.test(s)) return { error: 'is a file name pattern, so it cannot contain / (use the folder list for paths)' };
  if (s.replace(/[*?]/g, '').length < 3) return { error: 'is too broad: it needs at least 3 plain characters besides * and ?' };
  if ((s.match(/\*/g) ?? []).length > 6) return { error: 'has too many wildcards' };
  return { regex: new RegExp(`^${globBody(s)}$`, 'i') };
}

const WORD = /^[A-Za-z0-9._:@+=\/-]{1,60}$/;
// A command prefix: 1 to 6 plain words. Anything with quotes, $, ;, | and so on is refused (a prefix is not a shell command).
export function parsePrefix(raw, { forAllow = false, lifted = new Set() } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return { error: 'is empty' };
  const words = s.split(/\s+/);
  if (words.length > 6) return { error: 'has more than 6 words' };
  const bad = words.find((w) => !WORD.test(w));
  if (bad) return { error: `has "${bad.slice(0, 20)}", which is not a plain word (letters, digits and . _ : @ + = / - only)` };
  if (forAllow) {
    const first = words[0].replace(/^.*\//, '');
    const g = blockingGuard(first, lifted); if (g) return { error: `starts with "${first}", which is guarded ("${g.title}"). Lift that guard under Command guards to allow it, or use an approval card for it` };
    if (words.length < 2) return { error: 'needs at least two words (a command and what it does, like "git push")' };
  }
  return { words };
}

const TOOL = /^[a-z][a-z0-9_]{1,63}$/;
// -> { regex? | words? | text? | error? } for one line of one list.
function compileLine(spec, line, home, lifted = new Set()) {
  const isRe = /^re:/i.test(line), body = isRe ? line.slice(3) : line;
  switch (spec.kind) {
    case 'path': { if (isRe) return compileRegexLine(body); const c = compilePathPattern(line, home); return c.error ? c : { regex: c.regex, literal: c.literal }; }
    case 'name': return isRe ? compileRegexLine(body) : compileNamePattern(line);
    case 'text': return isRe ? compileRegexLine(body) : (line.length > MAX_LEN || CONTROL.test(line) ? { error: 'is too long or has a control character' } : line.length < 3 ? { error: 'is too short (3 characters at least)' } : { regex: new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') });
    case 'word': return WORD.test(line) ? { word: line } : { error: 'is not a plain word (letters, digits and . _ : @ + = / - only)' };
    case 'host': return /^(?=.{3,200}$)[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i.test(line) ? { word: line.toLowerCase() } : { error: 'is not a site name like docs.example.com' };
    case 'abs': return /^\/[^\u0000-\u001f]{0,198}$/.test(line) && !line.split('/').includes('..') ? { word: line.length > 1 ? line.replace(/\/+$/, '') : line } : { error: 'is not an absolute path (it starts with /)' };
    case 'rel': return /^[^/*?\u0000-\u001f][^*?\u0000-\u001f]{1,198}$/.test(line) && !line.split('/').includes('..') && !line.endsWith('/') ? { word: line } : { error: 'is not a plain folder path under the home folder (no leading /, no .., no * or ?)' };
    case 'prefix': { const p = parsePrefix(line, { forAllow: !!spec.allow, lifted }); return p.error ? p : { prefix: { words: p.words, text: p.words.join(' ') } }; }
    case 'guard': return GUARD_IDS.has(line) ? { word: line } : { error: `is not a guard (${[...GUARD_IDS].join(', ')})` };
    case 'tool': return TOOL.test(line) ? { word: line } : { error: 'is not a tool name (lowercase letters, digits and _)' };
    default: return { error: 'unknown list' };
  }
}

const alt = (words) => (words.length ? new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : null);
const empty = () => ({ guardsLifted: new Set(), home: null, secret: [], secretNames: [], secretArgText: [], secretExempt: [], secretAdded: [], secretAddedNames: [], student: [], studentExempt: [], studentContainers: null, studentUrlText: null, studentUrlExempt: new Set(), broadRoots: new Set(),
  writeCard: [], writeCardNames: [], hideSecret: [], hideStudent: [], cmd: { read: new Set(), gitRead: new Set(), dockerRead: new Set(), systemctlRead: new Set(), systemctlSafe: new Set(), userUnits: new Set(), dockerNever: new Set() }, commandAsk: [], commandAllow: [], toolAsk: [] });

// lists: { key: [effective lines] } (a missing key means the built-in lines). -> { ok, errors: [sentences], compiled }
export function compileLists(lists = {}, { home = homedir() } = {}) {
  const errors = [], c = empty(); c.home = home;
  const lifted = new Set(cleanLines(lists.guardsLifted ?? DEFAULTS.guardsLifted).filter((id) => GUARD_IDS.has(id))); c.guardsLifted = lifted;
  for (const k of Object.keys(lists)) if (!SPEC_BY_KEY[k]) errors.push(`Unknown list "${k}".`);
  for (const spec of SPEC) {
    const lines = cleanLines(lists[spec.key] ?? DEFAULTS[spec.key]);
    const builtin = new Set(DEFAULTS[spec.key].map(norm));
    if (lines.length > MAX_ITEMS) { errors.push(`${spec.title}: at most ${MAX_ITEMS} lines.`); continue; }
    for (const line of lines) {
      const r = compileLine(spec, line, home, lifted);
      if (r.error) { errors.push(`${spec.title}: "${line.slice(0, 60)}" ${r.error}.`); continue; }
      if (spec.guard === 'cmd' && !builtin.has(norm(line))) { const g = blockingGuard(line, lifted); if (g) { errors.push(`${spec.title}: "${line}" is guarded ("${g.title}"), so it cannot be added until you lift that guard under Command guards.`); continue; } }
      const mine = !builtin.has(norm(line));
      if (r.regex) r.regex.label = line;
      switch (spec.key) {
        case 'secretPaths': c.secret.push(r.regex); if (mine) c.secretAdded.push(r.regex); if (r.literal) c.hideSecret.push(r.literal); break;
        case 'secretFileNames': c.secretNames.push(r.regex); if (mine) c.secretAddedNames.push(r.regex); break;
        case 'secretArgText': c.secretArgText.push(r.regex); break;
        case 'secretExceptions': c.secretExempt.push(r.regex); break;
        case 'studentPaths': c.student.push(r.regex); if (r.literal) c.hideStudent.push(r.literal); break;
        case 'studentExceptions': c.studentExempt.push(r.regex); break;
        case 'studentContainers': case 'studentUrlText': (c[`${spec.key}Words`] ??= []).push(r.word); break;
        case 'studentUrlExceptions': c.studentUrlExempt.add(r.word); break;
        case 'broadSearchRoots': c.broadRoots.add(r.word); break;
        case 'writeCardPaths': c.writeCard.push(r.regex); break;
        case 'writeCardFileNames': c.writeCardNames.push(r.regex); break;
        case 'commandAsk': c.commandAsk.push(r.prefix); break;
        case 'commandAllow': c.commandAllow.push(r.prefix); break;
        case 'readCommands': c.cmd.read.add(r.word); break;
        case 'gitReadSubcommands': c.cmd.gitRead.add(r.word); break;
        case 'dockerReadSubcommands': c.cmd.dockerRead.add(r.word); break;
        case 'systemctlReadSubcommands': c.cmd.systemctlRead.add(r.word); break;
        case 'systemctlSafeSubcommands': c.cmd.systemctlSafe.add(r.word); break;
        case 'systemctlUserUnits': c.cmd.userUnits.add(r.word); break;
        case 'dockerNeverRestart': c.cmd.dockerNever.add(r.word); break;
        case 'sandboxHideSecret': c.hideSecret.push(r.word); break;
        case 'sandboxHideStudent': c.hideStudent.push(r.word); break;
        case 'toolAsk': c.toolAsk.push(r.word); break;
        case 'guardsLifted': break; // already read above
      }
    }
  }
  c.studentContainers = alt(c.studentContainersWords ?? []); c.studentUrlText = alt(c.studentUrlTextWords ?? []);
  delete c.studentContainersWords; delete c.studentUrlTextWords;
  return { ok: errors.length === 0, errors, compiled: c };
}

export const DEFAULT_COMPILED = compileLists({}, { home: null }).compiled;
