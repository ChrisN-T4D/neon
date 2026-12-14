// Voice commands, matched by code and never by a model. A spoken line is a command only when the WHOLE line is one (short, anchored
// phrases), so a real question or task that merely contains "stop" or "open" still goes to the assistant. parseCommand() is pure: it says
// what was asked; voice-control.mjs does it. Rule: behaviour that must happen is enforced in code, not left to a prompt.

export const VIEWS = {
  home: { label: 'Home', says: /^(?:home|home page|home screen|dashboard)$/ },
  write: { label: 'Writing', says: /^(?:write|writing|writer|writing workbench)$/ },
  office: { label: 'Office', says: /^office$/ },
  chat: { label: 'Chat', says: /^(?:chat|chatting|chats|conversation|conversations)$/ },
  projects: { label: 'Projects', says: /^(?:projects?|project list|my projects)$/ },
  money: { label: 'Money Matters', says: /^(?:money|money matters|finances?)$/ },
  plans: { label: 'Plans', says: /^plans?$/ },
};

// Names an engine can be asked for. The runner maps these to the engines this install really has.
const ENGINE_WORDS = [
  ['auto', /^(?:auto|automatic|automatically|neon|neon auto|default|let neon choose|let neon pick)$/],
  ['private', /^(?:private|private mode|neon private|local|local model|the local model|strata|my gpu)$/],
  ['claude', /^(?:claude|claude code)$/],
  ['codex', /^codex$/],
  ['opencode', /^(?:opencode|open code)$/],
];

const MAX_WORDS = 12;

/** Lower-case words only: punctuation, politeness and a leading "Neon" are dropped. */
export function normalize(text) {
  let s = String(text ?? '').toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i += 1) {
    const before = s;
    s = s
      .replace(/^(?:(?:hey|ok|okay)\s+)?neon\b\s*/, '')
      .replace(/^(?:please|can you|could you|would you|will you|i want you to|i would like you to|i'd like you to|i want to|let's|lets|go ahead and|just)\s+/, '')
      .replace(/\s+(?:please|for me|now|thanks|thank you|neon)$/, '')
      .trim();
    if (s === before) break;
  }
  return s;
}

export const isConfirm = (text) => /^(?:confirm|confirmed|confirm it|confirm that|yes|yeah|yep|yup|do it|go ahead|yes do it|yes go ahead|approve|approve it|that's right|correct|sure|ok|okay|yes please|yes confirm)$/.test(normalize(text));
export const isDecline = (text) => /^(?:cancel|cancel that|cancel it|no|nope|nah|don't|do not|never mind|nevermind|forget it|stop|leave it)$/.test(normalize(text));
export const isRunInPlace = (text) => /^(?:run in place|run it in place|in place|on the current branch|run on the current branch|use the current branch)$/.test(normalize(text));

/** The engine a spoken name stands for: 'auto' | 'private' | 'claude' | 'codex' | 'opencode', or null. */
export function engineWord(text) {
  const n = normalize(text).replace(/^the\s+/, '').replace(/\s+(?:engine|model|mode)$/, '');
  for (const [id, re] of ENGINE_WORDS) if (re.test(n) || re.test(normalize(text))) return id;
  return null;
}

/** The workbench a spoken name stands for, or null. */
export function viewWord(text) {
  const n = normalize(text).replace(/^(?:the|my)\s+/, '').replace(/\s+(?:tab|page|view|screen|workbench)$/, '');
  for (const [id, v] of Object.entries(VIEWS)) if (v.says.test(n)) return id;
  return null;
}

const JOB_LEAD = /^\s*(?:(?:hey\s+|ok\s+|okay\s+)?neon[,\s]+)?(?:(?:please|can you|could you|would you)\s+)?(?:start|create|run|kick off|begin)\s+(?:an?\s+|the\s+)?(?:new\s+)?(?:([a-z ]{3,12}?)\s+)?(?:job|task)\s+(?:in|on|for)\s+(?:the\s+)?([\s\S]+)$/i;

/**
 * "Start a job in Neon to fix the tab bar": split what follows into a project name and the work. The project list decides where the
 * name ends, so a project with "to" in its name still works. Returns { engine, candidates: [{ name, prompt }] } or null.
 */
export function parseJob(text) {
  const m = JOB_LEAD.exec(String(text ?? ''));
  if (!m) return null;
  const engineSaid = m[1] ? engineWord(m[1]) : null;
  const rest = m[2].trim();
  const candidates = [];
  for (const sep of rest.matchAll(/\s*[,:]\s+|\s+(?:to|that|and)\s+/gi)) {
    const name = rest.slice(0, sep.index).replace(/\s+project$/i, '').trim();
    const prompt = rest.slice(sep.index + sep[0].length).trim();
    if (name && prompt) candidates.push({ name, prompt });
  }
  return candidates.length ? { engine: engineSaid, candidates } : { engine: engineSaid, candidates: [], bare: rest };
}

/** What a spoken line asks for: { type, ... } or null when it is not a command. Job lines keep their own wording; the rest are normalised. */
export function parseCommand(text) {
  const job = parseJob(text);
  if (job) return { type: 'job', ...job };

  const n = normalize(text);
  if (!n || n.split(' ').length > MAX_WORDS) return null;
  let m;

  if (/^(?:what can i say|voice commands|list commands|show commands|help|what can you do by voice)$/.test(n)) return { type: 'help' };

  // Approvals.
  if (/^(?:approve|allow|accept)(?:\s+(?:it|that|this|the (?:request|card|approval|permission)|the (?:first|oldest|latest|newest) one))?$/.test(n)) return { type: 'approve' };
  if (/^(?:deny|reject|decline|refuse|block|don't allow|do not allow)(?:\s+(?:it|that|this|the (?:request|card|approval|permission)|the (?:first|oldest|latest|newest) one))?$/.test(n)) return { type: 'deny' };
  if (/^(?:what's|what is|whats)?\s*(?:waiting|pending)(?: for approval)?$|^anything (?:waiting|pending)$|^any (?:approvals|cards|requests|permissions)(?: (?:waiting|pending))?$|^what needs (?:my )?approval$|^read (?:the )?(?:approval|card|request|permission)s?$|^show (?:the )?approvals$/.test(n)) return { type: 'pending' };

  // Stop.
  if (/^(?:stop|cancel|abort|halt|stop (?:that|it|this|talking|everything|the run|the reply)|cancel (?:that|it|this|the run))$/.test(n)) return { type: 'cancel' };

  // The message box.
  if (/^(?:send|send it|send that|send message|send the message|submit|send now)$/.test(n)) return { type: 'send' };
  if (/^(?:polish|polish that|polish it|fix (?:the |my )?(?:grammar|punctuation|spelling)|fix that|fix that up|clean (?:that|it) up|proofread(?: that| it)?|check (?:the )?grammar)$/.test(n)) return { type: 'polish' };
  if (/^(?:clear|clear (?:that|it|the box|the message|the message box|the text)|scratch that|delete that|start the message over)$/.test(n)) return { type: 'clear' };

  // Chat.
  if (/^(?:new chat|new conversation|start (?:a )?(?:new|fresh) (?:chat|conversation)|fresh chat|fresh start)$/.test(n)) return { type: 'new_chat' };
  if (/^(?:read|say|speak|repeat)\s+(?:that|it|the last (?:reply|message|answer)|the (?:reply|answer)|your (?:last )?(?:reply|answer|message))(?:\s+(?:again|back))?$|^(?:say that again|repeat that|what did you say|read that back|read last reply|read last message)$/.test(n)) return { type: 'read_last' };
  if (/^(?:read|tell me|give me|say)\s+(?:me\s+)?(?:the\s+)?(?:rest|rest of (?:it|that|the reply)|details?|full (?:reply|answer)|more (?:detail|details))$|^(?:more details?|read more)$/.test(n)) return { type: 'read_rest' };

  // Scrolling comes before navigation so "go to the top" is not a workbench.
  if ((m = /^scroll\s+(up|down)(?:\s+a\s+(?:little|bit))?$/.exec(n))) return { type: 'scroll', dir: m[1] };
  if ((m = /^(?:(?:scroll|go|jump)\s+to\s+(?:the\s+)?)(top|bottom|end|beginning|start)$/.exec(n))) return { type: 'scroll', dir: /^(?:top|beginning|start)$/.test(m[1]) ? 'top' : 'bottom' };
  if ((m = /^page\s+(up|down)$/.exec(n))) return { type: 'scroll', dir: m[1] };

  // Engine pick.
  if ((m = /^(?:use|switch to|change to|pick|select|talk to|ask|set (?:the )?(?:engine|model|assistant) to)\s+(.+)$/.exec(n))) {
    const engine = engineWord(m[1]);
    if (engine) return { type: 'pick', engine };
  }

  // A workbench, then a project.
  if ((m = /^(?:go to|go|open|show me|show|switch to|take me to|navigate to|bring up|pull up)\s+(.+)$/.exec(n))) {
    const view = viewWord(m[1]);
    if (view) return { type: 'nav', view };
    const p = /^(?:(?:the|my)\s+)?(?:project\s+)?(.+?)(?:\s+project)?$/.exec(m[1]);
    if (p && (/^(?:(?:the|my)\s+)?project\s+\S/.test(m[1]) || /\sproject$/.test(m[1]))) return { type: 'open_project', name: p[1].replace(/^(?:the|my)\s+/, '') };
  }

  return null;
}

// ----- near misses: a line that reads like a command attempt but is not in the right form -----

const NEAR_MAX_WORDS = 8;
const QUESTION_LEAD = /^(?:what|why|how|when|where|who|which|is|are|am|was|were|do|does|did|should|would|will|have|has|had)\b/;
const NAV_STOP = new Set(['the', 'my', 'a', 'an', 'to', 'tab', 'page', 'view', 'screen', 'workbench', 'window', 'section']);
const VIEW_FUZZ = ['home', 'writing', 'office', 'projects', 'money', 'finances', 'plans', 'dashboard', 'conversation'];
const ENGINE_FUZZ = ['claude', 'codex', 'opencode', 'private', 'strata', 'automatic', 'local'];

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const up = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length];
}

/** True when `word` is a slightly misheard version of one of `names` (4 letters: one slip; 6 or more: two). `min` is the shortest word tried. */
function closeTo(word, names, min = 5) {
  if (word.length < min) return false;
  return names.some((name) => editDistance(word, name) <= (Math.max(word.length, name.length) >= 6 ? 2 : 1));
}

/**
 * A line that was not a command but reads like an attempt at one: it starts the way a command does, is short, and is not a question.
 * Returns { family, level, object? } or null. family is 'nav' | 'job' | 'pick' | 'scroll' | 'approval'. level says how sure it is:
 *   high   clearly a failed command: safe to answer with the right form instead of sending the line to an assistant;
 *   web    likely: worth a one-line reminder next to dictated text that is kept, never worth swallowing a line;
 *   maybe  only a command attempt if the runner's own state says so (a project of that name, a card waiting).
 * Never returns anything for a line parseCommand() accepts.
 */
export function nearMiss(text) {
  if (parseCommand(text)) return null;
  const raw = String(text ?? '').trim();
  if (!raw || /\?\s*$/.test(raw)) return null;
  const n = normalize(raw);
  const w = n ? n.split(' ') : [];
  if (!w.length || w.length > NEAR_MAX_WORDS || QUESTION_LEAD.test(n)) return null;
  let m;

  // A job with the project or the "in" left out: "start a job fix the tab bar".
  if ((m = /^(?:(?:start|create|run|kick off|begin|launch|make|queue up|queue)\s+(?:an?\s+|the\s+)?(?:new\s+)?|new\s+)(?:(?:auto|private|claude|codex|opencode)\s+)?(job|task)\b/.exec(n))) {
    return { family: 'job', level: m[1] === 'job' ? 'high' : 'web' };
  }

  if (/^scroll\b/.test(n) && w.length <= 5) return { family: 'scroll', level: 'high' };

  // An engine name that was misheard, or the engine/model named outright: "use cloud", "switch the engine to codecs".
  if ((m = /^(?:use|switch to|change to|pick|select|talk to|ask|(?:set|switch|change) (?:the )?(?:engine|model|assistant) to)\s+(.+)$/.exec(n)) && m[1].split(' ').length <= 4) {
    const obj = m[1].split(' ');
    const named = /\b(?:engine|model|assistant)\b/.test(n);
    const fuzzy = obj.some((x) => closeTo(x, ENGINE_FUZZ, 4));
    if (named || fuzzy) return { family: 'pick', level: named || obj.some((x) => closeTo(x, ENGINE_FUZZ, 5)) ? 'high' : 'web' };
  }

  if (/^(?:approve|deny|reject|decline|refuse|block|allow|accept)\b/.test(n) && w.length <= 5) return { family: 'approval', level: 'maybe' };

  // A tab or a project: "open money matter", "open the chat window", "open neon".
  if ((m = /^(?:go to|go|open|show me|show|switch to|take me to|navigate to|bring up|pull up)(?:\s+(.*))?$/.exec(n))) {
    const lead = n.slice(0, n.length - (m[1] ?? '').length).trim();
    const obj = (m[1] ?? '').split(' ').filter((x) => x && !NAV_STOP.has(x));
    if (!obj.length) return /^(?:go|show)$/.test(lead) ? null : { family: 'nav', level: 'high', object: '' };
    const object = obj.join(' ');
    if (obj.length === 1 && closeTo(obj[0], VIEW_FUZZ, 5)) return { family: 'nav', level: 'high', object };
    if (obj.some((x) => viewWord(x) || /^projects?$/.test(x) || closeTo(x, VIEW_FUZZ, 5))) return { family: 'nav', level: 'web', object };
    if (obj.length <= 4) return { family: 'nav', level: 'maybe', object };
  }
  return null;
}
