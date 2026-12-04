// What kind of work a piece of text asks for. Pure text rules, no I/O. The chat router and the card gate both read these, and the role table
// (chat/engine-roles.mjs) maps the kinds of work found here to a role. The rules are deliberately conservative: anything that smells hard or risky is NOT grunt.

export const HARD = /\b(debug\w*|root cause|why (is|does|did|isn'?t|doesn'?t)|security|secure|auth\w*|secrets?|credentials?|tokens?|migrat\w+|deploy\w*|production|push|architect\w*|design|race condition|investigate|multi-?file|refactor\w*|performance|concurren\w+|across (the |all )?(repo|codebase|files|project))\b/i;
export const GRUNT = /\b(boilerplate|scaffold\w*|stubs?|skeleton|docstrings?|jsdoc|type hints?|renam\w+|re-?format\w*|format|convert|translate|summari[sz]e|tidy|lint|first draft|draft|extract|first-?pass review|review notes|add (a |some )?(unit )?(tests?|comments?|types?)|write (a |some )?(unit )?tests?|generate (a |some )?(tests?|fixtures?|mocks?|data))\b/i;

export const DEFAULT_MAX_GRUNT_CHARS = 2000;

// The user's explicit "use the cloud" flag: /cloud, [cloud], #cloud, "cloud:" at the start, or "use cloud|claude|codex".
export const cloudFlag = (text) => /(^|\s)(\/cloud|\[cloud\]|#cloud)(\s|$)|^\s*cloud\s*:|\buse (the )?(cloud|claude|codex)\b/i.test(String(text ?? ''));

// What kind of grunt work it is, for the reason line ("grunt (test scaffolding)"). A label lookup only; classify() decides whether it is grunt at all.
const GRUNT_LABELS = [[/first-?pass review|review notes/i, 'first-pass review'], [/tests?\b|fixtures?|mocks?|scaffold\w*/i, 'test scaffolding'], [/boilerplate|stubs?|skeleton|docstrings?|jsdoc|type hints?|comments?|types?\b/i, 'boilerplate'], [/renam\w+/i, 'rename'], [/format|lint|tidy|convert|translate/i, 'reformatting'], [/summari[sz]e/i, 'summary'], [/draft|extract/i, 'first draft']];
export const gruntLabel = (text) => GRUNT_LABELS.find(([re]) => re.test(String(text ?? '')))?.[1] ?? 'mechanical work';

export function classify(text, { maxGruntChars = DEFAULT_MAX_GRUNT_CHARS } = {}) {
  const t = String(text ?? '');
  if (HARD.test(t) || t.length > maxGruntChars) return 'hard';
  return GRUNT.test(t) ? 'grunt' : 'general';
}

// Why a text counts as hard, for the reason line.
export function hardWhy(text) {
  const m = HARD.exec(String(text ?? ''));
  if (m) return m[0].toLowerCase();
  return String(text ?? '').length > DEFAULT_MAX_GRUNT_CHARS ? 'long brief' : 'not recognisably grunt';
}

// Work that touches student data. The role table can never move this off the private (local) model. It is a text heuristic: it errs toward
// "private", which costs nothing but a slower reply. The strong signals are explicit: FERPA, a gradebook, "student data/work/names/submissions/...",
// or the user's own [student] / #student / /student flag. Files marked possibly-student in the chat and private documents are handled by the chat manager.
// Live chat only: the user is present and can flag a segment (/student), so ordinary words like "student data" in what they type do NOT reroute or tag the turn (talking ABOUT the guard tripped it).
// Only an explicit marker, FERPA or a gradebook does. Cards keep the wider looksStudent: nobody is there to say what a card is about.
export const studentMarker = (text) => /\bferpa\b|\bgradebooks?\b|(^|\s)(\[student\]|#student|\/student)(\s|$)/i.test(String(text ?? ''));
export const studentFlag = (text) => /(^|\s)(\[student\]|#student|\/student)(\s|$)/i.test(String(text ?? '')); // the user's own mark, as opposed to a word we guess from
export const looksStudent = (text) => /\bferpa\b|\bgradebooks?\b|\bstudent[- ](data|work|names?|submissions?|records?|papers?|essays?|grades?|files?|info\w*)\b|(^|\s)(\[student\]|#student|\/student)(\s|$)/i.test(String(text ?? ''));

// ---- kinds of work (the vocabulary a role's `jobs` list is matched against) ----
// A job in a role's list matches when it names a kind found here (same words, any case), or when the task text simply contains the job's own
// words (so a job the user types into Settings, such as "changelog", works without any code change).
const GRUNT_JOB = { 'first-pass review': 'first-pass review', 'test scaffolding': 'test scaffolding', boilerplate: 'boilerplate', rename: 'renames', reformatting: 'reformatting', summary: 'summaries', 'first draft': 'first drafts', 'mechanical work': 'boilerplate' };
const KINDS = [
  ['bounded implementation from a spec', /\b(from|per|to|against) (a |the |this |that )?spec(ification)?\b|\bimplement\w*\b[^.\n]{0,60}\bspec(ification)?\b/i],
  ['second opinion on diffs', /\bsecond opinion\b|\breview (this|the|my|that|these) (diffs?|patch|pr|pull request|changes)\b|\bcode review\b/i],
  ['ui and ux', /\b(ui|ux|user interface|user experience)\b/i],
  ['mockups', /\b(mock-?ups?|wireframes?|prototype)\b/i],
  ['layout and css', /\b(layout|css|stylesheet|styling|responsive|flexbox)\b/i],
  ['visual polish', /\b(visual polish|polish|look and feel|spacing|typography|colou?rs?|icons?|animations?)\b/i],
  ['planning', /\b(plan|planning|roadmap|break (this|it) down|decompose)\b/i],
  ['splitting work', /\bsplit(ting)? (this|the|up)\b|\bdivide the work\b/i],
  ['review and approval', /\b(approve|approval|sign[- ]off)\b/i],
  ['accept, merge and apply decisions', /\b(merge|accept|apply) (this|the|that|these|my) (pr|branch|patch|diff|candidate|changes?)\b/i],
];
export const normJob = (j) => String(j ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
export const KNOWN_JOBS = ['first-pass review', 'test scaffolding', 'boilerplate', 'renames', 'reformatting', 'summaries', 'first drafts', ...KINDS.map(([k]) => k)];

// The kinds of work a text asks for, as normalised job names, strongest first.
export function detectJobs(text) {
  const t = String(text ?? ''), out = [];
  if (GRUNT.test(t)) out.push(GRUNT_JOB[gruntLabel(t)] ?? 'boilerplate');
  for (const [job, re] of KINDS) if (re.test(t)) out.push(job);
  return out;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Does the text contain this job's own words (whole words, any case)?
export const mentionsJob = (text, job) => { const j = normJob(job); return j.length >= 2 && new RegExp(`(^|[^a-z0-9])${esc(j).replace(/ /g, '\\s+')}([^a-z0-9]|$)`, 'i').test(String(text ?? '')); };
