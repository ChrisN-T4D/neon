// A refresh used to drop you back at the default page. This module keeps where you were (page, project, tool) so a
// reload can restore it. Pure and DOM-free, so node --test can exercise it; live.js wires it in separately.

export const RESUME_KEY = 'neon.ambient.resume';
export const RESUME_PAGES = ['home', 'chat', 'projects', 'workbench', 'settings'];
export const RESUME_TOOLS = ['previews', 'mockups', 'genoffice', 'money', 'terminal', 'dev-env'];

const PROJECT_ID = /^[A-Za-z0-9._-]{1,80}$/;

// The last string writeResume stored, per storage object, so an unchanged state does not touch storage again.
const lastWritten = new WeakMap();

/** Keeps only what a refresh can restore: a known page, a safe project id and a known tool; anything else drops to ''. */
export function sanitizeResume(raw) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!RESUME_PAGES.includes(raw.page)) return null;
  const project = typeof raw.project === 'string' && PROJECT_ID.test(raw.project) ? raw.project : '';
  const tool = RESUME_TOOLS.includes(raw.tool) ? raw.tool : '';
  return { page: raw.page, project, tool };
}

/** Reads the saved spot back. Missing, blocked or broken storage all read as nothing (null); never throws. */
export function readResume(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return null;
    const raw = storage.getItem(RESUME_KEY);
    if (raw == null) return null;
    return sanitizeResume(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Saves the current spot. True only when storage got a new value; an unchanged repeat is skipped; never throws. */
export function writeResume(storage, state) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    const clean = sanitizeResume(state);
    if (!clean) return false;
    const text = JSON.stringify(clean);
    if (lastWritten.get(storage) === text) return false;
    storage.setItem(RESUME_KEY, text);
    lastWritten.set(storage, text);
    return true;
  } catch {
    return false;
  }
}

/** Restore-time guard: a saved spot is kept only while its project still exists and its tool still ships; else fall back. */
export function resolveResume(saved, { projectIds = [], tools = RESUME_TOOLS } = {}) {
  const clean = sanitizeResume(saved);
  if (!clean) return { page: 'chat', project: '', tool: '' };
  let { page, project, tool } = clean;
  if (!projectIds.includes(project)) project = '';
  if (!tools.includes(tool)) tool = page === 'workbench' ? 'previews' : '';
  // Only the pages below can use each field; everywhere else it is dropped.
  if (page !== 'projects') project = '';
  if (page !== 'workbench') tool = '';
  return { page, project, tool };
}
