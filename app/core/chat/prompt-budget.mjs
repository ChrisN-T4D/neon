// Bounded prompts: the shell decides how much history and context a turn carries, so token use per turn stays flat as a conversation grows.
// Never trimmed (callers must not pass them through here): the current user message, the persona/system text, and the last KEEP_LAST messages
// of a catch-up (each still capped in length, with a marker). Everything that is cut is marked, so the model knows content was left out.
export const PROMPT_BUDGETS = Object.freeze({
  catchUpMessages: 10, // most messages shown in a catch-up transcript
  catchUpMessageChars: 500, // one message longer than this is cut, with a marker
  catchUpTotalChars: 3000, // all catch-up lines together (the last KEEP_LAST are exempt from this total)
  keepLast: 3, // the newest messages are always shown
  brief: 1000, openQuestions: 600, // the carried-forward brief and its open questions
  presence: 300, sessionsNote: 400, // the variable parts of the time line (the clock and the gap are never cut)
  projectState: 1500, // a project conversation's state block (core/projects/state.mjs)
  checklist: 2000, // a project conversation's list: Now and the open tasks (core/projects/checklist.mjs listBlock)
});

export const estimateTokens = (chars) => Math.ceil((Number.isFinite(chars) ? chars : 0) / 4); // rough: about 4 characters per token

export const trimText = (value, max) => { const t = String(value ?? ''); return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}…`; };

// Cut a block to at most `max` characters and say so, so the model does not mistake it for the whole.
export function boundedSection(value, max, label = 'text') {
  const t = String(value ?? ''); if (t.length <= max) return t;
  const note = ` […${label} cut: ${t.length - max} characters omitted]`;
  return `${t.slice(0, Math.max(0, max - note.length))}${note}`;
}

const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const cap = (s, max) => (s.length <= max ? s : `${s.slice(0, max - 1)}… [${s.length - max + 1} more characters omitted]`);

// entries: oldest first, [{ who, text }]. Returns { text, shown, omitted, repeated, chars }; text is '' when there is nothing to show.
// Older entries that repeat a newer one (same words) are dropped and counted; then the oldest are dropped until the count and size budgets hold.
export function boundCatchUp(entries, b = PROMPT_BUDGETS) {
  const all = entries.filter((e) => e?.text), keep = Math.min(b.keepLast, all.length);
  const tail = all.slice(all.length - keep), head = all.slice(0, all.length - keep);
  const line = (e) => `${e.who}: ${cap(String(e.text), b.catchUpMessageChars)}`;
  const seen = new Set(tail.map((e) => norm(e.text))), uniq = []; let repeated = 0;
  for (let i = head.length - 1; i >= 0; i--) { const k = norm(head[i].text); if (seen.has(k)) { repeated++; continue; } seen.add(k); uniq.unshift(head[i]); }
  const room = Math.max(0, b.catchUpMessages - keep), lines = tail.map(line);
  let used = lines.join('\n').length, shown = [];
  for (let i = uniq.length - 1; i >= 0 && shown.length < room; i--) { const l = line(uniq[i]); if (used + l.length + 1 > b.catchUpTotalChars) break; shown.unshift(l); used += l.length + 1; }
  const omitted = all.length - keep - shown.length; // everything older than the tail that is not shown (repeats included)
  const marker = omitted > 0 ? `[${omitted} earlier message${omitted === 1 ? '' : 's'} omitted${repeated ? ` (${repeated} of them repeats of newer ones)` : ''}; only the most recent are shown. Use conversation_history to retrieve what was left out; do not ask the user to repeat it.]` : '';
  const text = [marker, ...shown, ...lines].filter(Boolean).join('\n');
  return { text, shown: shown.length + lines.length, omitted: Math.max(0, omitted), repeated, chars: text.length };
}

// Size of a turn's prompt, section by section. A section is a string or a character count.
export function promptMeasurements(sections) {
  const out = {}; let chars = 0;
  for (const [k, v] of Object.entries(sections)) { const n = typeof v === 'number' ? v : String(v ?? '').length; out[k] = { chars: n, tokens: estimateTokens(n) }; chars += n; }
  return { sections: out, chars, tokens: estimateTokens(chars) };
}
