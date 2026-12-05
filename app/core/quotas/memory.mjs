import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// What was last known about each plan's usage. A usage source can go quiet for hours: Claude's access token in Neon expires until Claude runs there
// again, a provider rate-limits its meter, or Neon restarts. Usage only goes up until a window resets, so the last reading holds until then. This
// keeps it on disk and answers with it, marked stale and `lastKnown`, instead of "no reading".
//   wrap(key, source) -> source: the same ({ now }) => reading shape as core/home/*-usage.mjs ({ plan, session, weekly, sonnet?, windows, stale, ... })
// A source that answers null (not signed in) stays null.
const HOUR = 3600_000, DAY = 86400_000;
const MAX_AGE = { '5h': 5 * HOUR, weekly: 7 * DAY, monthly: 31 * DAY }; // for a window that came with no reset time

// Does this window still say something at `t`? `at` is when it was read.
const holds = (w, t, at) => (w.resetsAt ? Date.parse(w.resetsAt) > t : t - at < (MAX_AGE[w.kind] ?? 7 * DAY));
const windowsOf = (r) => (Array.isArray(r?.windows) && r.windows.length
  ? r.windows
  : [['5h', r?.session], ['weekly', r?.weekly], ['weekly-sonnet', r?.sonnet]].filter(([, w]) => w).map(([kind, w]) => ({ kind, percent: w.pct, resetsAt: w.resetsAt })));

export function createUsageMemory({ file = null, log = () => {} } = {}) {
  let known = {};
  if (file && existsSync(file)) { try { const j = JSON.parse(readFileSync(file, 'utf8')); if (j?.version === 1 && j.readings) known = j.readings; } catch { /* a damaged file starts again */ } }
  const save = () => {
    if (!file) return;
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, readings: known }), { mode: 0o600 }); renameSync(`${file}.tmp`, file); }
    catch (e) { log(`usage memory: save failed: ${e.message}`); }
  };

  // The remembered reading, as a source answer. `live` is what the source said this time (its plan and problems are kept).
  function recall(key, t, live) {
    const k = known[key];
    if (!k) return null;
    const current = k.windows.filter((w) => holds(w, t, k.at));
    const pick = (kind) => { const w = current.find((x) => x.kind === kind); return w ? { pct: Math.round(w.percent), resetsAt: w.resetsAt ?? null } : null; };
    return {
      plan: live?.plan ?? k.plan ?? null, session: pick('5h'), weekly: pick('weekly'), sonnet: pick('weekly-sonnet'),
      windows: k.windows.filter((w) => w.resetsAt || holds(w, t, k.at)), // a window with a passed reset stays listed, so the Lab card can say it reset
      stale: true, lastKnown: true, ageSeconds: Math.max(0, Math.round((t - k.at) / 1000)), problems: live?.problems ?? [],
    };
  }

  function wrap(key, source) {
    return async (ctx = {}) => {
      const t = (ctx.now ?? new Date()).getTime();
      let r;
      try { r = await source(ctx); } catch (e) { const old = recall(key, t, null); if (old) return { ...old, problems: [`${key} usage: ${String(e?.message || e).slice(0, 120)}`] }; throw e; }
      if (r === null || r === undefined) return null;
      const windows = windowsOf(r).filter((w) => Number.isFinite(w?.percent));
      if (!r.stale && windows.length) {
        const at = t - (Number.isFinite(r.ageSeconds) ? r.ageSeconds * 1000 : 0);
        const next = { at, plan: r.plan ?? null, windows: windows.map((w) => ({ kind: w.kind, ...(w.label ? { label: w.label } : {}), percent: w.percent, resetsAt: w.resetsAt ?? null })) };
        const changed = JSON.stringify(known[key]?.windows) !== JSON.stringify(next.windows);
        known[key] = next;
        if (changed) save();
        return r;
      }
      return recall(key, t, r) ?? r;
    };
  }
  return { wrap, _known: () => known };
}
