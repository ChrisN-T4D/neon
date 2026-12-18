// Background refreshes that do not rebuild the page for nothing, and do not rebuild it under someone who is typing.
//
// Every redraw replaces the whole page. That is fine when something changed or the person just clicked, but the
// background updates (projects, Home, Settings, push events) used to redraw every 30 seconds whether or not anything
// had changed, and that was visible as a flicker in the middle of a sentence.

const TYPING_IDLE_MS = 1000;
const NON_TEXT_INPUTS = /^(checkbox|radio|button|submit|reset|range|color|file|image)$/i;

/** True for something you type words into. */
function isTextField(el) {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') return !NON_TEXT_INPUTS.test(el.type || 'text');
  return Boolean(el.isContentEditable);
}

/** A stable fingerprint of some data, or null when it cannot be taken (a cycle or an odd value), which reads as "changed". */
export function fingerprint(value, skip = []) {
  try {
    return JSON.stringify(value, (key, v) => (skip.includes(key) ? undefined : v)) ?? '';
  } catch {
    return null;
  }
}

/** True when two fingerprints are the same data. A fingerprint that could not be taken never matches. */
export const sameData = (a, b) => a !== null && b !== null && a === b;

// git's %cr age ("25 minutes ago") ticks with the clock, not with the repo, and the server folds it into
// lastCommit. Stripping the age phrase from a fingerprint keeps a quiet repo fingerprinting the same from
// poll to poll, while a real new commit (its hash and subject) still counts as a change.
const GIT_AGE_PHRASE = /\s*\((?:a|an|\d+)\s+(?:second|minute|hour|day|week|month|year)s?\s+ago\)/g;

/** Fingerprint of server data that ignores clock-ticking text, so "unchanged" means unchanged. */
export function dataFingerprint(value, skip = []) {
  const sig = fingerprint(value, skip);
  return sig == null ? null : sig.replace(GIT_AGE_PHRASE, '');
}

export function createQuietRender(scheduleRender) {
  let lastTypedAt = 0;
  let timer = null;

  if (typeof document !== 'undefined') {
    const stamp = (e) => { if (isTextField(e.target)) lastTypedAt = Date.now(); };
    document.addEventListener('input', stamp, true);
    document.addEventListener('compositionupdate', stamp, true);
  }

  const typingNow = () => (
    typeof document !== 'undefined'
    && isTextField(document.activeElement)
    && Date.now() - lastTypedAt < TYPING_IDLE_MS
  );

  /** Redraw soon, but not while a key has just been pressed: wait for a pause, then redraw once. */
  function quietRender() {
    if (timer) return;
    const attempt = () => {
      timer = null;
      if (typingNow()) {
        timer = setTimeout(attempt, Math.max(80, TYPING_IDLE_MS - (Date.now() - lastTypedAt) + 20));
        return;
      }
      scheduleRender();
    };
    attempt();
  }

  return { quietRender, typingNow };
}
