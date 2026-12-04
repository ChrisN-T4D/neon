// The owner's way out of a private-data guess, and the matching safety net.
//   exceptionLine / isGradingRecords  what "Always: not private data" on a card may remember (gateway.mjs).
//   overrideSaid                      the user TYPING "override" while a private-data card waits (server routes).
//   dropPrivate                       a recursive look walks into everything under its starting folder, so a cloud engine's results are filtered here.
import { posix } from 'node:path';
import { isStudentPath } from './policy.mjs';

// The grader's own trees and anything that holds marked work. A card can still allow ONE call there; it never offers "always", so real student records
// can't be opened to cloud engines by one tap. (The owner can still edit the rules themselves in Settings > Gateway rules.)
const GRADING = /(^|[\\/])(grading|grader-engine|batch-grader[^\\/]*|student datasets|submissions?|gradebooks?)([\\/]|$)|\.record\.json$|assistant-workbench[\\/](shell[\\/])?data([\\/]|$)/i;
export const isGradingRecords = (p) => GRADING.test(String(p ?? ''));
// Neon's own data folder (every conversation, private ones too) never gets "always" either; one uploaded file inside it may.
const OWN_STORE = /\.local[\\/]share[\\/]neon(?![\\/]uploads[\\/][^\\/]+[\\/][^\\/]+$)([\\/]|$)/i;
export const mayRemember = (p) => !isGradingRecords(p) && !OWN_STORE.test(String(p ?? ''));

// A path as one line of the exceptions list, or null when it can't be one: not absolute, holds pattern characters, or so wide it would switch the
// private-data rules off for a whole home folder or disk.
export function exceptionLine(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/\\/g, '/');
  if (!/^(\/|~\/|[A-Za-z]:\/)/.test(s) || s.length > 300 || /[*?#\u0000-\u001f\u007f]/.test(s) || s.split('/').includes('..')) return null;
  const p = posix.normalize(s).replace(/\/+$/, ''), seg = p.split('/').filter(Boolean);
  const wide = /^[A-Za-z]:$/.test(seg[0] ?? '') ? (/^users$/i.test(seg[1] ?? '') ? 4 : 2) : /^(home|mnt|srv|media|Users)$/.test(seg[0] ?? '') ? 3 : 2;
  return seg.length >= wide ? p : null;
}

// What the user typed, when it is nothing but an override: "override", "/override always", "override, it doesn't have student data",
// "not student data". -> { always } or null. Anything longer, or with "don't override", is an ordinary message.
const SUBJECT = "(?:(?:it|this|that|there)(?:'s| is| has| does ?n[o']t have| doesn[’']t have| contains)?\\s+)?";
const NONE = `${SUBJECT}(?:is |has )?(?:not?|no)?\\s*(?:any )?student data(?: here| there| in (?:it|this|that))?`;
const SAID = new RegExp(`^\\s*(?:/override|override|(?=(?:(?:it|this|that|there)[^.!?]{0,24})?\\b(?:no|not|doesn[’']?t)\\b)${NONE})(?:\\s*[,;:.-]?\\s*(?:and )?(?:always|${NONE}))*\\s*[.!]*\\s*$`, 'i');
export function overrideSaid(text) {
  const t = String(text ?? '').trim();
  if (!t || t.length > 100 || !SAID.test(t)) return null;
  return { always: /\balways\b/i.test(t) };
}

// find_files / search_files answers are one line per file ("rel/path", or "rel/path:12: text"). Lines from files the private-data rules cover are
// taken out before a cloud engine sees them.
export function dropPrivate(text, root, klass, kind) {
  if (klass === 'local') return text;
  const base = String(root).replace(/[\\/]+$/, '');
  let left = 0;
  const kept = String(text).split('\n').filter((line) => {
    if (!line || /^(…|\(no match|\[)/.test(line)) return true;
    const rel = kind === 'search' ? /^(.+?):\d+:/.exec(line)?.[1] : line;
    if (!rel || !isStudentPath(`${base}/${rel}`)) return true;
    left += 1; return false;
  });
  if (!left) return text;
  return [...(kept.some((l) => l.trim()) ? kept : ['(no matches outside private folders)']), `(${left} ${left === 1 ? 'line' : 'lines'} from private folders left out. Ask for that folder itself to get an override card.)`].join('\n');
}
