// Ask instead of lock. When only a GUESS would send a message to the private model (a document nobody has classified, or a word like "FERPA"),
// a screen that can show buttons asks the user first (server/routes/chat.mjs). Their own marks (/student, [student], a private project, a file they
// set to "Private only") are not guesses and are never asked about.
import { studentFlag, studentMarker } from './jobs.mjs';

// -> null (nothing to ask) | { why: 'files', files: [names], question } | { why: 'words', question }
export function studentQuestion({ text = '', runner = 'auto', klass = null, files = [], marked = false } = {}) {
  if (marked || klass === 'local' || studentFlag(text)) return null;
  const held = files.filter((f) => f && f.student !== false);
  if (held.some((f) => f.decided)) return null;
  if (held.length) {
    const names = held.map((f) => f.name);
    return { why: 'files', files: names, question: `Is there student data in ${names.length === 1 ? `"${names[0]}"` : `these ${names.length} files`}?` };
  }
  if ((!runner || runner === 'auto') && studentMarker(text)) return { why: 'words', question: 'This mentions FERPA or a gradebook. Does the message itself contain student data?' };
  return null;
}
