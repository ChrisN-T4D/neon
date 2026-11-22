// Quota windows: one normalised shape for every CLI, whatever its reader found.
//   { kind, label, used, limit, percent, resetsAt, source, checkedAt }
// kind is '5h', 'weekly' or 'monthly', or any other slug a reader invents ('weekly-sonnet', 'daily', '3d'). used/limit are absolute counts when a
// reader knows them; percent is 0-100. A window with neither a percent nor a used+limit pair carries no data and is dropped (null): a missing
// reading must show "not reported", never 0%.
export const KINDS = ['5h', 'weekly', 'monthly'];
const KIND_LABEL = { '5h': '5 h', weekly: 'week', monthly: 'month' };
const HOUR = 3600, DAY = 86400;

export const slug = (s) => String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const iso = (v) => { const t = typeof v === 'number' ? v : Date.parse(v ?? ''); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

// The kind of a window from its length in seconds. Plans send "a 5 hour window", "a 7 day window"; anything else becomes its own custom kind.
export function kindFromSeconds(secs) {
  const s = Number(secs);
  if (!Number.isFinite(s) || s <= 0) return null;
  if (s >= 4.5 * HOUR && s <= 5.5 * HOUR) return '5h';
  if (s >= 6 * DAY && s <= 8 * DAY) return 'weekly';
  if (s >= 27 * DAY && s <= 32 * DAY) return 'monthly';
  return s < 2 * DAY ? `${Math.max(1, Math.round(s / HOUR))}h` : `${Math.round(s / DAY)}d`;
}

export const defaultLabel = (kind) => KIND_LABEL[kind] ?? kind.replace(/-/g, ' ');
export const kindRank = (kind) => { const i = KINDS.indexOf(kind); return i < 0 ? KINDS.length : i; };

// raw: { kind, label?, used?, limit?, percent?, resetsAt? }. Returns the normalised window or null when it holds no usable number.
export function normalizeWindow(raw, { source = null, checkedAt = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : slug(raw.kind);
  if (!kind) return null;
  let used = num(raw.used), limit = num(raw.limit), percent = num(raw.percent);
  if (used !== null && used < 0) used = null;
  if (limit !== null && limit <= 0) limit = null;
  if (percent === null && used !== null && limit !== null) percent = (used / limit) * 100;
  if (percent === null) return null; // used without a limit says nothing about how full the window is
  percent = Math.round(Math.min(100, Math.max(0, percent)) * 10) / 10;
  return {
    kind, label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 40) : defaultLabel(kind),
    used, limit, percent, resetsAt: iso(raw.resetsAt), source: raw.source ?? source, checkedAt: iso(raw.checkedAt ?? checkedAt),
  };
}

// What to show now. A window whose reset time has passed is a reading from the old window: its percent no longer holds, and we do not guess it is 0.
//   ok     fresh reading, reset still ahead      stale  last good reading, the reader could not refresh it
//   reset  the window rolled over since the reading; waiting for a new one (lastReset says when)
export function windowState(w, { now = Date.now(), stale = false } = {}) {
  if (w.resetsAt && Date.parse(w.resetsAt) <= now) return { ...w, status: 'reset', used: null, percent: null, lastReset: w.resetsAt, resetsAt: null };
  return { ...w, status: stale ? 'stale' : 'ok', lastReset: null };
}
