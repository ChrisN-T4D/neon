import { posix } from 'node:path';
import { readFileSync } from 'node:fs';
import { DEFAULT_COMPILED, DEFAULTS } from './wall-lists.mjs';

// What counts as a secret, as student data, as a write that needs a card, and which commands run without asking, is DATA: gateway/wall-lists.mjs holds the built-in
// lines (the old regexes, one per line) and compiles any list; gateway/rules-store.mjs keeps the user's edits from Settings > Gateway rules and hands the compiled
// walls to setExtraRules() whenever his saved file changes. With no saved file the active walls are exactly the built-in ones. This module only CHECKS a path
// or a string against whichever set is active.
//
// Student data: a path is student data when a real data root is a WHOLE path segment (Grading/, students/, student/files, a folder named like "student work",
// submissions/, Nextcloud/) or the grader tools' own trees. The bare word "student" inside a file or app name is NOT enough (one web app had ~19 source files
// with "student" in the name; matching them pinned ordinary coding chats to the private local model and walled the cloud assistants out of code that holds no student data).
// Secrets: the last built-in secret folders are each engine's gateway token and the paired nodes' tokens (shell/data/codex-home, opencode-home, nodes.json).
// Two things are exceptions the user asked for: `studentExempt` switches off the student-data GUESS for a path, and `secretExempt` lifts the secret wall for a path
// (it wins over every secret rule that matches; the policy, the sandbox hide list and the Claude Code gate all honor it).
let ACTIVE = DEFAULT_COMPILED;
export const setExtraRules = (c) => { ACTIVE = c ?? DEFAULT_COMPILED; };
export const getExtraRules = () => ACTIVE;
export const setWalls = setExtraRules, getWalls = getExtraRules; // the clearer names; the older ones stay because callers and tests use them
export const STUDENT = DEFAULT_COMPILED.student; // the built-in student patterns (the Claude Code gate starts from these)
// A path as the rules see it: forward slashes, and a leading ~ spelled out (a command argument arrives as `~/x`, a rule is written for `/home/neon/x`).
const slashed = (p) => { const s = String(p).replace(/\\/g, '/'); return ACTIVE.home && (s === '~' || s.startsWith('~/')) ? `${ACTIVE.home}${s.slice(1)}` : s; };

export const normalize = (p) => posix.normalize(String(p));
// A chat upload (shell/data/uploads/<session>/<id>.<ext>) that the user marked student:false in its sidecar <id>.json is ordinary data (their logo, a screenshot), not student data.
const UPLOAD = /^(\/.*\/\.local\/share\/neon\/uploads\/[A-Za-z0-9_-]+\/[0-9a-f]{24})\.(?!json$)[A-Za-z0-9]{1,8}$/;
const clearedUpload = (p) => {
  const n = posix.normalize(String(p)); const m = UPLOAD.exec(n); if (!m || n.includes('..')) return false;
  try { return JSON.parse(readFileSync(`${m[1]}.json`, 'utf8')).student === false; } catch { return false; }
};
export const isStudentPath = (p) => { if (clearedUpload(p)) return false; const s = slashed(p); return !ACTIVE.studentExempt.some((re) => re.test(s)) && ACTIVE.student.some((re) => re.test(s)); };

// ---- Timed admin elevation (gateway/elevation.mjs). The user can lift some walls for a few minutes; `ELEV(scope)` says whether a grant is running. With no grant (the
// normal state, and what the tests start from) every function below behaves exactly as before. What a grant lifts:
//   code     a secret-NAMED file that is source code (token-store.mjs, credentials.mjs: the name guess is wrong for them), Claude Code tool results and transcripts
//            (~/.claude/projects), and the "this writes code that will run as you" card for write_file.
//   secrets  every other secret-wall match, and the sandbox hide list, except the floor.
// The floor is never lifted (except credentials.json under `secrets`, see FLOOR_OPENED_BY_SECRETS): the shell's own config folder (its tokens, rules, soul and the grant itself, so an assistant cannot mint itself more time), SSH and GPG
// keys, password vaults, the engine sign-in files, and the nodes' and engines' gateway tokens. Masking of token-looking output (redact) is not touched by a grant.
let ELEV = () => false;
export const setElevationCheck = (fn) => { ELEV = typeof fn === 'function' ? fn : () => false; };
const FLOOR = [/\/\.config\/neon(\/|$)/, /\/\.ssh(\/|$)/, /\/\.gnupg(\/|$)/, /\.kdbx$/i,
  /\/\.claude\/\.credentials\.json$/, /\/\.claude\.json$/, /\/\.codex\/auth\.json$/, /\/\.local\/share\/opencode\/auth\.json$/, /\/\.omnigent\/auth_tokens/,
  /\/\.local\/share\/neon\/(codex-home|opencode-home|document-runners)(\/|$)/];
const FLOOR_FILES = ['.claude/.credentials.json', '.codex/auth.json', '.local/share/opencode/auth.json']; // inside folders a grant may open: hidden again by name
const SOURCE_NAME = /\.(mjs|cjs|js|jsx|ts|tsx|py|sh|md|html|css|yml|yaml|toml|service|timer|patch)$/i;
const CODE_PATHS = [/\/\.claude\/projects\//];
// The one exception (the user, 2026-11-18): the credential registry, ~/.config/neon/credentials.json (the allowed-commands list, pointers only). While a `secrets` grant is
// running (only the user can start one) an assistant may read and edit THIS file and nothing else in the config folder, so a new pinned script or command no longer needs a Claude Code
// session. The tokens, the grant itself, the admin code, the soul, the session key and the file's own backups stay in the floor. A `code` grant does not open it.
const FLOOR_OPENED_BY_SECRETS = [/\/\.config\/neon\/credentials\.json$/];
export const inFloor = (n) => FLOOR.some((re) => re.test(n)) && !(ELEV('secrets') && FLOOR_OPENED_BY_SECRETS.some((re) => re.test(n)));
// The registry holds pointers only (gateway/credentials.mjs refuses any env value that is not store:/file:/envfile:/bws:/railway:), so read_file returns it WITHOUT the token-shape masking:
// the mask would turn five of its pointer lines into `***`, and an assistant that then rewrote the file would save the stars over the real pointers. Only reached once the wall has let the path through.
export const isCredentialRegistry = (p) => FLOOR_OPENED_BY_SECRETS.some((re) => re.test(normalize(slashed(p))));
// Does an active grant lift the secret wall for this path? `byPath`: a folder rule matched (else only a file-name rule did).
const elevationLifts = (n, base, byPath) => {
  if (inFloor(n)) return false;
  if (ELEV('secrets')) return true;
  if (!ELEV('code')) return false;
  return byPath ? CODE_PATHS.some((re) => re.test(n)) : SOURCE_NAME.test(base) && !/^\.env/i.test(base);
};
export const isSecretPath = (p) => {
  const n = normalize(slashed(p)); /* Windows paths too */
  if (ACTIVE.secretExempt.some((re) => re.test(n))) return false;
  const b = posix.basename(n), byPath = ACTIVE.secret.some((re) => re.test(n));
  if (!byPath && !ACTIVE.secretNames.some((re) => re.test(b))) return false;
  return !elevationLifts(n, b, byPath);
};
// A secret only because its file NAME has one of the words token, secret, credential or password in it: a source file like
// ChangePasswordForm.js or token-store.mjs (the `code` grant above lifts the same thing for source files). A pipeline job's permissions
// card can lift exactly this, for exact paths in that job's working copy (core/pipeline/permissions.mjs, fence.mjs). A folder rule (.ssh,
// ~/.config/neon, ...), any other name rule (.env, *.pem, *.key, id_*, .netrc, ...) and the floor never move.
const SECRET_WORD = /token|secret|credential|password/gi;
export const secretByWordOnly = (p) => {
  const n = normalize(slashed(p)), b = posix.basename(n);
  if (inFloor(n) || ACTIVE.secret.some((re) => re.test(n)) || !ACTIVE.secretNames.some((re) => re.test(b))) return false;
  return !ACTIVE.secretNames.some((re) => re.test(b.replace(SECRET_WORD, '_')));
};
// Files an assistant must not write without a card, because the "safe" runners (npm test, node --test, pytest, systemctl --user restart workbench)
// would then execute them as the user: this repo's own code (the shell, the node agent, the workbench), node_modules (code that any node or npm test run executes),
// and project files that run commands.
export const needsCardToWrite = (p) => { if (ELEV('code')) return false; const n = slashed(p); return ACTIVE.writeCard.some((re) => re.test(n)) || ACTIVE.writeCardNames.some((re) => re.test(posix.basename(n))); };
// The same test for a loose string (a command argument that might be a path or a container name)
export const looksStudent = (s) => isStudentPath(s);
// A web address that points at grades or marked work (any part of it, query included).
const GRADING_URL = /(^|[\/\\?&=#:,. ])(grading|grader[-a-z]*|batch-grader[^\/?&=#]*|student datasets|submissions?|gradebooks?|assistant-workbench)(?=$|[\/\\?&=#:,. ])/i;
export const isGradingUrl = (s) => { let t = String(s).replace(/\+/g, ' '); try { t = decodeURIComponent(t); } catch { /* matched as written */ } return GRADING_URL.test(t); };
// The user's own file services (their Nextcloud, from the config) are private as a WHOLE: grading folders sit beside everything else there, and a web
// address does not say which it shows. Set once at start. A site named without a port covers every port.
let OWN_SITES = new Set();
export const setPrivateSites = (hosts) => { OWN_SITES = new Set((hosts ?? []).map((h) => String(h).toLowerCase())); };
export const isPrivateSite = (url) => {
  let u; try { u = new URL(String(url)); } catch { return false; }
  const name = u.hostname.replace(/\.+$/, '');
  if (ACTIVE.studentUrlExempt?.has(u.host.toLowerCase())) return false;
  return OWN_SITES.has(name) || (!!u.port && OWN_SITES.has(`${name}:${u.port}`));
};
// A command-line word that points at one of those sites. `bare` = the program is a web client, which takes an address without "http://" too.
export const namesPrivateSite = (word, bare = false) => {
  const s = String(word), urls = s.match(/https?:\/\/[^\s'"`<>|;]+/gi) ?? [];
  if (bare && !s.startsWith('-') && !s.includes('://')) urls.push(`http://${s}`);
  return urls.some(isPrivateSite);
};
// A web address that is (or sits on) a student-data service: only the private (local) model may open or act on it, unless the user said otherwise:
// a site listed under "Websites that are not private data" (never for a grading address on it).
export const looksStudentUrl = (s) => {
  const str = String(s); let host = null; try { host = new URL(str).host.toLowerCase(); } catch { /* not a whole address */ }
  if (host && ACTIVE.studentUrlExempt?.has(host) && !isGradingUrl(str)) return false;
  return isPrivateSite(str) || looksStudent(str) || !!ACTIVE.studentUrlText?.test(str);
};
// A docker argument that names a student-data container.
export const looksStudentContainer = (a) => !!ACTIVE.studentContainers?.test(String(a));
export const looksSecret = (s) => { const str = String(s); if (ACTIVE.secretExempt.length && ACTIVE.secretExempt.some((re) => re.test(normalize(slashed(str))))) return false; if (isSecretPath(str)) return true; /* a `secrets` grant also lifts the argument-text rules, except text that names the floor */ return ACTIVE.secretArgText.some((re) => re.test(str)) && !(ELEV('secrets') && !inFloor(normalize(slashed(str))) && !/\.ssh\b|\.gnupg\b|\bid_(ed25519|rsa)\b/.test(str)); };

// Hide these (tmpfs / empty file) from sandboxed commands on neon. The student list is hidden from cloud callers only. A folder the user exempted (or all of it) is no longer hidden.
export function hideList({ home, klass }) {
  const exempt = (p) => ACTIVE.secretExempt.some((re) => re.test(p) || re.test(`${p}/x`));
  let secret = [...new Set(ACTIVE.hideSecret)].map((x) => `${home}/${x}`).filter((p) => !exempt(p));
  if (ELEV('code')) { // an admin grant: ~/.claude opens for `code`, everything but the floor opens for `secrets`; the sign-in files inside the opened folders are hidden by name
    const lift = ELEV('secrets');
    secret = secret.filter((p) => inFloor(p) || inFloor(`${p}/x`) || !(lift || p === `${home}/.claude`));
    secret = [...new Set([...secret, ...FLOOR_FILES.map((x) => `${home}/${x}`)])];
  }
  const student = [...new Set(ACTIVE.hideStudent)].map((x) => `${home}/${x}`);
  return klass === 'local' ? secret : [...secret, ...student];
}

// What an engine is told when it calls ANY tool while a card (approval or question) is waiting for the user. One wording for every engine;
// the shell enforces the pause (chat/asks.mjs holds it, session/server.mjs and gateway.call refuse), the words only explain it.
export const pausedText = (kind) => `Paused: waiting for the user to ${kind === 'question' ? 'answer your question' : 'decide on the approval card'}. Do not continue and do not call more tools; end your turn now. Their reply arrives as their next message.`;

// Redact obvious secrets from anything returned to a model. This is the last line of defence, after the path rules: it masks what LOOKS like a secret by
// shape or by the name next to it. (The credential broker, gateway/credentials.mjs, additionally blanks the exact values it resolved.) Every pattern is
// anchored on a literal or a word boundary, so a long unbroken run of word characters cannot make it quadratic.
// Source-code expressions (function calls, property lookups, $VAR / ${VAR} / $(cmd), TS types, and non-secret metadata names like *_pattern or *_file)
// are left readable so workers reading code through the gateway don't see stars over code they need to edit.
const CODE_EXPR = /^\$(?:\{|\(|[A-Za-z_][A-Za-z0-9_]*)|^[A-Za-z_$][A-Za-z0-9_$]*(?:\(|\?\.|\.[A-Za-z_$]|\[)|^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+!?$|^(?:undefined|null|true|false|boolean|string|number|unknown|Record<|Promise<|Array<)|^\{\{[A-Za-z0-9_.-]+\}\}$|^<[^>\s]+>$/;
const QUOTED_VAR = /^\$(?:\{[A-Za-z_][A-Za-z0-9_.:-]*\}|[A-Za-z_][A-Za-z0-9_]*)(?:\/[^\s"']*)?$|^\$\(|^\{\{[A-Za-z0-9_.-]+\}\}$/;
const NON_SECRET_KEY = /(?:_?(?:pattern|regex|regexp|label|placeholder|title|hint|help|message|error|desc|description|header|type|mode|enabled|disabled|set|present|status|count|length|field|column|param|arg|flag|option|name|names|var|env|file|path))$/i;
const maskAssign = (m, pre, key, q, val) => (NON_SECRET_KEY.test(key) || (q ? QUOTED_VAR.test(val) : CODE_EXPR.test(val)) ? m : `${pre}***`);

export function redact(text) {
  return String(text)
    .replace(/(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)\s*[A-Za-z0-9+\/=\r\n]{30,}(?:-----END [A-Z0-9 ]*PRIVATE KEY-----)?/g, '$1 *** (key body removed)')
    .replace(/(authorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[A-Za-z0-9._~+\/=-]{8,}/gi, '$1***')
    .replace(/((?:set-)?cookie["']?\s*:\s*)[^\r\n]{8,}/gi, '$1***')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]*:)[^\s@\/]+(@)/gi, '$1***$2') // scheme://user:PASSWORD@host (database and repo URLs)
    .replace(/(((?:token|secret|passw(?:or)?d|api[_-]?key|bearer|credential)[A-Za-z0-9_]*)["']?\s*[:=]\s*(["']?))([^\s"',;]{8,})/gi, maskAssign)
    .replace(/(\b([A-Za-z0-9_]{0,60}_(?:key|pwd|pass|auth|dsn|api|secret))["']?\s*[:=]\s*(["']?))([^\s"',;]{12,})/gi, maskAssign) // MY_KEY=..., SIGNING_SECRET: ... (names that only END in a secret word)
    .replace(/\b(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '***');
}

// What the rules say about one path, for Settings > Gateway rules > "Check a path". It is the same logic as the predicates above, with the reasons kept, and the
// tests hold the two together (blocked === isSecretPath, and so on). A rule is shown as `built-in "<line>"` or `your rule "<line>"`.
const BUILT = (key) => new Set(DEFAULTS[key].map((l) => l.toLowerCase()));
export function explainPath(p) {
  const n = normalize(slashed(p)), base = posix.basename(n), sl = slashed(p);
  const tag = (key) => { const b = BUILT(key); return (re) => `${b.has(String(re.label).toLowerCase()) ? 'built-in' : 'your rule'} "${re.label}"`; };
  const secretRules = [...ACTIVE.secret.filter((re) => re.test(n)).map(tag('secretPaths')), ...ACTIVE.secretNames.filter((re) => re.test(base)).map(tag('secretFileNames'))];
  const secretEx = ACTIVE.secretExempt.find((re) => re.test(n));
  const stuRules = ACTIVE.student.filter((re) => re.test(sl)).map(tag('studentPaths'));
  const stuExRe = ACTIVE.studentExempt.find((re) => re.test(sl)), stuEx = clearedUpload(p) ? 'a chat upload you marked "not student data"' : stuExRe ? tag('studentExceptions')(stuExRe) : null;
  const writeRules = [...ACTIVE.writeCard.filter((re) => re.test(sl)).map(tag('writeCardPaths')), ...ACTIVE.writeCardNames.filter((re) => re.test(posix.basename(sl))).map(tag('writeCardFileNames'))];
  const lifted = secretRules.length > 0 && !secretEx && elevationLifts(n, base, ACTIVE.secret.some((re) => re.test(n)));
  return { path: n, secret: { blocked: secretRules.length > 0 && !secretEx && !lifted, rules: secretRules, exemptedBy: secretEx ? tag('secretExceptions')(secretEx) : lifted ? 'the admin elevation that is running now' : null },
    student: { blocked: stuRules.length > 0 && !stuEx, rules: stuRules, exemptedBy: stuEx }, writeCard: { needsCard: writeRules.length > 0 && !ELEV('code'), rules: writeRules } };
}
