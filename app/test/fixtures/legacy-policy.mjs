// FROZEN COPY (2026-11-13) of gateway/policy.mjs from before the walls became editable lists (gateway/wall-lists.mjs). It is a test fixture only: test/walls-defaults.test.mjs compares the
// built-in defaults of the live code against it, so the pre-filled lists can never drift from the original walls unnoticed. Do not edit it and do not import it from real code.
import { posix } from 'node:path';
import { readFileSync } from 'node:fs';

// Where student data and secrets live on these machines. Cloud-backed turns never touch the first; nobody touches the second through the gateway.
// A path is student data when a real data root is a WHOLE path segment (Grading/, students/, student/files, a folder named like "student work", submissions/, Nextcloud/) or the
// grader tools' own trees. The bare word "student" inside a file or app name is NOT enough (one web app has ~19 source files with "student" in the
// name; matching them pinned ordinary coding chats to the private local model and walled the cloud assistants out of code that holds no student data).
export const STUDENT = [/[\\/]grading([\\/]|$)/i, /(^|[\\/])(students([\\/]|$)|student[\\/](work|data|files?|papers?|essays?|submissions?|records?|grades?)([\\/]|$)|students?[ _-]?(work|data|submissions?|papers?|essays?|files?|records?|grades?|names?|info\w*)([\\/]|$))/i, /batch-grader/i, /grader-engine/i, /old-workbench[\\/]data([\\/]|$)/, /old-workbench[\\/]shell[\\/]data([\\/]|$)/, /(^|[\\/])submissions?([\\/]|$)/i, /\.record\.json$/, /(^|[\\/])nextcloud([\\/]|$)/i, /canvas.?import/i];
export const STUDENT_CONTAINER = /grader|batch|nextcloud|workbench/i;
const SECRET_DIRS = [/\/\.ssh(\/|$)/, /\/\.gnupg(\/|$)/, /\/\.config\/(neon|old-workbench|memq|board-mcp|old-secrets|registry-mcp|pcdo|omnigent|opencode|rclone|gh)(\/|$)/, /\/\.codex(\/|$)/, /\/\.neon-node(\/|$)/, /\/agent-bridge(\/|$)/i, /\/\.claude(\/|$)/, /\/\.aws(\/|$)/, /\/\.kube(\/|$)/, /\/\.docker\/config/, /\/\.railway/, /\/\.local\/share\/(opencode|keyrings)(\/|$)/, /\/old-workbench\/shell\/data\/(codex-home|opencode-home)(\/|$)/, /\/old-workbench\/shell\/data\/nodes\.json$/]; // the last two: each engine's gateway token, and the paired nodes' tokens
const SECRET_FILES = /^(\.env(\..*)?|.*\.env|.*\.pem|.*\.key|id_[a-z0-9_]+|.*token.*|.*secret.*|.*credential.*|auth\.json|\.netrc|\.git-credentials|\.claude\.json|\.npmrc|\.pypirc|.*\.kdbx|.*password.*)$/i;

// Rules the user adds in Settings > Gateway rules (gateway/rules-store.mjs hands them over, compiled, whenever their saved file changes). They only ever ADD
// protection, with two deliberate exceptions the user asked for: `studentExempt` switches off the student-data GUESS for a path, and `secretExempt` lifts the
// secret wall for a path (it wins over every secret rule that matches, built-in or his own; the policy, the sandbox hide list and the Claude Code hook all honor it).
const NO_EXTRA = Object.freeze({ home: null, secret: [], secretExempt: [], student: [], studentExempt: [], writeCard: [], hideSecret: [], hideStudent: [], commandAsk: [], commandAllow: [], toolAsk: [] });
let EXTRA = NO_EXTRA;
export const setExtraRules = (c) => { EXTRA = { ...NO_EXTRA, ...(c ?? {}) }; };
export const getExtraRules = () => EXTRA;
// A path as the rules see it: forward slashes, and a leading ~ spelled out (a command argument arrives as `~/x`, a rule is written for `/home/neon/x`).
const slashed = (p) => { const s = String(p).replace(/\\/g, '/'); return EXTRA.home && (s === '~' || s.startsWith('~/')) ? `${EXTRA.home}${s.slice(1)}` : s; };

export const normalize = (p) => posix.normalize(String(p));
// A chat upload (shell/data/uploads/<session>/<id>.<ext>) that the user marked student:false in its sidecar <id>.json is ordinary data (their logo, a screenshot), not student data.
const UPLOAD = /^(\/.*\/old-workbench\/shell\/data\/uploads\/[A-Za-z0-9_-]+\/[0-9a-f]{24})\.(?!json$)[A-Za-z0-9]{1,8}$/;
const clearedUpload = (p) => {
  const n = posix.normalize(String(p)); const m = UPLOAD.exec(n); if (!m || n.includes('..')) return false;
  try { return JSON.parse(readFileSync(`${m[1]}.json`, 'utf8')).student === false; } catch { return false; }
};
export const isStudentPath = (p) => !clearedUpload(p) && !EXTRA.studentExempt.some((re) => re.test(slashed(p))) && (STUDENT.some((re) => re.test(String(p))) || EXTRA.student.some((re) => re.test(slashed(p))));
export const isSecretPath = (p) => { const n = normalize(slashed(p)); /* Windows paths too */ if (EXTRA.secretExempt.some((re) => re.test(n))) return false; return SECRET_DIRS.some((re) => re.test(n)) || SECRET_FILES.test(posix.basename(n)) || EXTRA.secret.some((re) => re.test(n)); };
// Files an assistant must not write without a card, because the "safe" runners (npm test, node --test, pytest, systemctl --user restart workbench)
// would then execute them as the user: this repo's own code (the shell, the node agent, the workbench), and project files that run commands.
const SELF_TREE = /(^|[\\/])old-workbench([\\/]|$)/i;
const RUNS_CODE = /^(package\.json|makefile|gnumakefile|conftest\.py|pyproject\.toml|setup\.py|setup\.cfg|pytest\.ini|tox\.ini|.*\.(sh|bash|ps1|bat|cmd))$/i;
// node_modules is code that any `node` or `npm test` run executes as the user (and, with a credential, with a secret in its environment): never a silent write.
const NODE_MODULES = /(^|[\\/])node_modules([\\/]|$)/;
export const needsCardToWrite = (p) => { const n = slashed(p); return SELF_TREE.test(n) || NODE_MODULES.test(n) || RUNS_CODE.test(posix.basename(n)) || EXTRA.writeCard.some((re) => re.test(n)); };
// The same test for a loose string (a command argument that might be a path or a container name)
export const looksStudent = (s) => isStudentPath(s) || /\b(grader-engine|batch-grader)\b/i.test(s);
// A web address that is (or sits on) a student-data service: only the private (local) model may open or act on it.
export const looksStudentUrl = (s) => looksStudent(String(s)) || /grader|nextcloud|workbench/i.test(String(s));
export const looksSecret = (s) => { if (EXTRA.secretExempt.length && EXTRA.secretExempt.some((re) => re.test(normalize(slashed(s))))) return false; return isSecretPath(s) || /\/\.ssh\b|\bid_(ed25519|rsa)\b|\.env\b/.test(s); };

// Hide these (tmpfs / empty file) from sandboxed commands on neon. The student list is hidden from cloud callers only.
export function hideList({ home, klass }) {
  const secret = ['.ssh', '.gnupg', '.codex', '.claude', '.claude.json', '.config/neon', '.config/old-workbench', '.config/memq', '.config/board-mcp', '.config/old-secrets', '.config/registry-mcp', '.config/pcdo', '.config/omnigent', '.config/opencode', '.config/rclone', '.config/gh', '.local/share/opencode', 'old-workbench/shell/data/codex-home', 'old-workbench/shell/data/opencode-home', 'old-workbench/shell/data/nodes.json', 'old-app/.env', 'old-app/.env.ha-mcp', '.netrc', '.git-credentials', '.railway', ...EXTRA.hideSecret].map((x) => `${home}/${x}`).filter((p) => !EXTRA.secretExempt.some((re) => re.test(p) || re.test(`${p}/x`))); // a folder the user exempted (or all of it) is no longer hidden
  const student = ['old-workbench/data', 'old-workbench/shell/data', 'batch-grader-backups', 'grader-engine', 'batch-grader', ...EXTRA.hideStudent].map((x) => `${home}/${x}`);
  return klass === 'local' ? secret : [...secret, ...student];
}

// What an engine is told when it calls ANY tool while a card (approval or question) is waiting for the user. One wording for every engine;
// the shell enforces the pause (chat/asks.mjs holds it, session/server.mjs and gateway.call refuse), the words only explain it.
export const pausedText = (kind) => `Paused: waiting for the user to ${kind === 'question' ? 'answer your question' : 'decide on the approval card'}. Do not continue and do not call more tools; end your turn now. Their reply arrives as their next message.`;

// Redact obvious secrets from anything returned to a model. This is the last line of defence, after the path rules: it masks what LOOKS like a secret by
// shape or by the name next to it. (The credential broker, gateway/credentials.mjs, additionally blanks the exact values it resolved.) Every pattern is
// anchored on a literal or a word boundary, so a long unbroken run of word characters cannot make it quadratic.
export function redact(text) {
  return String(text)
    .replace(/(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)\s*[A-Za-z0-9+\/=\r\n]{30,}(?:-----END [A-Z0-9 ]*PRIVATE KEY-----)?/g, '$1 *** (key body removed)')
    .replace(/(authorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[A-Za-z0-9._~+\/=-]{8,}/gi, '$1***')
    .replace(/((?:set-)?cookie["']?\s*:\s*)[^\r\n]{8,}/gi, '$1***')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]*:)[^\s@\/]+(@)/gi, '$1***$2') // scheme://user:PASSWORD@host (database and repo URLs)
    .replace(/((?:token|secret|passw(?:or)?d|api[_-]?key|bearer|credential)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, '$1***')
    .replace(/(\b[A-Za-z0-9_]{0,60}_(?:key|pwd|pass|auth|dsn|api|secret)["']?\s*[:=]\s*["']?)[^\s"',;]{12,}/gi, '$1***') // MY_KEY=..., SIGNING_SECRET: ... (names that only END in a secret word)
    .replace(/\b(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '***');
}

// The built-in lists, exposed read-only so Settings > Gateway rules can show exactly what is in force (gateway/rules-describe.mjs).
export const BUILTIN = Object.freeze({ studentPatterns: STUDENT, secretDirs: SECRET_DIRS, secretFiles: SECRET_FILES, selfTree: SELF_TREE, runsCode: RUNS_CODE, nodeModules: NODE_MODULES });

// What the rules say about one path, for Settings > Gateway rules > "Check a path". It is the same logic as the predicates above, with the reasons kept, and the
// tests hold the two together (blocked === isSecretPath, and so on). `rules` are the built-in patterns as text, or `your rule "<line>"` for the user's own.
export function explainPath(p) {
  const n = normalize(slashed(p)), base = posix.basename(n), raw = String(p), re2s = (re) => (re.label ? `your rule "${re.label}"` : `built-in: ${re.source.replace(/\\\//g, '/')}`);
  const secretRules = [...SECRET_DIRS.filter((re) => re.test(n)).map(re2s), ...(SECRET_FILES.test(base) ? [`built-in file name rule (matches "${base}")`] : []), ...EXTRA.secret.filter((re) => re.test(n)).map(re2s)];
  const secretEx = EXTRA.secretExempt.find((re) => re.test(n));
  const stuRules = [...STUDENT.filter((re) => re.test(raw)).map(re2s), ...EXTRA.student.filter((re) => re.test(slashed(p))).map(re2s)];
  const stuEx = clearedUpload(p) ? 'a chat upload you marked "not student data"' : (EXTRA.studentExempt.find((re) => re.test(slashed(p))) ? re2s(EXTRA.studentExempt.find((re) => re.test(slashed(p)))) : null);
  const writeRules = [...(SELF_TREE.test(n) ? ['built-in: the shell and workbench code (it would run later as you)'] : []), ...(NODE_MODULES.test(n) ? ['built-in: node_modules (code that any node run executes)'] : []), ...(RUNS_CODE.test(base) ? [`built-in: ${base} is a file that runs commands`] : []), ...EXTRA.writeCard.filter((re) => re.test(n)).map(re2s)];
  return { path: n, secret: { blocked: secretRules.length > 0 && !secretEx, rules: secretRules, exemptedBy: secretEx ? re2s(secretEx) : null },
    student: { blocked: stuRules.length > 0 && !stuEx, rules: stuRules, exemptedBy: stuEx }, writeCard: { needsCard: writeRules.length > 0, rules: writeRules } };
}
