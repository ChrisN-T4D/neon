import { existsSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';

// A small history of every quota window, so usage can be followed over time: a few percentages per window (never more than `maxPoints`, never older
// than `keepMs`), when the window last reset, and a trend since then. Only fresh readings are recorded. With no `file` it lives in memory.
// File shape: { version: 1, series: { 'claude/5h': { points: [[epochMs, percent], ...], resetsAt, lastReset } } }
const TOLERANCE_MS = 5 * 60_000; // a reset time that moves by less than this is the same window (providers jitter the timestamp)
const DROP = 25; // a fall of this many points with no reset time to explain it is a reset

export function createHistory({ file = null, maxPoints = 240, keepMs = 35 * 86400_000, heartbeatMs = 30 * 60_000, minGapMs = 60_000 } = {}) {
  let series = {};
  if (file && existsSync(file)) { try { const j = JSON.parse(readFileSync(file, 'utf8')); if (j?.version === 1 && j.series && typeof j.series === 'object') series = j.series; } catch { /* a damaged file starts a new history */ } }
  const key = (cli, kind) => `${cli}/${kind}`;
  const save = () => {
    if (!file) return;
    try { const tmp = `${file}.tmp`; writeFileSync(tmp, JSON.stringify({ version: 1, series }), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file); } catch { /* history is a convenience: never fail a page over it */ }
  };

  // w: a normalised window with a numeric percent, read fresh at `at` (epoch ms). Returns true when something was stored.
  function record(cli, w, at = Date.now()) {
    if (!w || typeof w.percent !== 'number') return false;
    const k = key(cli, w.kind), s = series[k] ??= { points: [], resetsAt: null, lastReset: null };
    const prevReset = s.resetsAt ? Date.parse(s.resetsAt) : null, newReset = w.resetsAt ? Date.parse(w.resetsAt) : null, last = s.points.at(-1);
    let changed = false;
    // The window rolled over if its old reset time has passed with no later one in sight, or the reset time moved later than jitter explains.
    const moved = prevReset !== null && (newReset === null ? prevReset <= at : newReset > prevReset + TOLERANCE_MS);
    if (moved) { s.lastReset = new Date(Math.min(prevReset, at)).toISOString(); changed = true; }
    else if (last && last[1] - w.percent >= DROP) { s.lastReset = new Date(at).toISOString(); changed = true; }
    if (moved || newReset !== null) { const next = w.resetsAt ?? null; if (next !== s.resetsAt) { s.resetsAt = next; changed = true; } }
    if (!last || (at - last[0] >= heartbeatMs) || last[1] !== w.percent) {
      if (last && last[1] !== w.percent && at - last[0] < minGapMs) { last[0] = at; last[1] = w.percent; } // readings seconds apart: keep the newest
      else s.points.push([at, w.percent]);
      changed = true;
    }
    if (changed) {
      const floor = at - keepMs;
      s.points = s.points.filter((p) => p[0] >= floor).slice(-maxPoints);
      save();
    }
    return changed;
  }

  // Trend since the last reset: change per hour, direction and a short run of points for a sparkline. Unknown (null direction) with fewer than two points
  // at least five minutes apart.
  function trend(cli, kind, at = Date.now()) {
    const s = series[key(cli, kind)];
    if (!s) return { samples: 0, direction: null, perHour: null, projectedFullAt: null, since: null, spark: [] };
    const from = s.lastReset ? Date.parse(s.lastReset) : -Infinity, pts = s.points.filter((p) => p[0] >= from);
    const spark = pts.slice(-24).map((p) => p[1]);
    const first = pts[0], end = pts.at(-1);
    if (pts.length < 2 || end[0] - first[0] < 5 * 60_000) return { samples: pts.length, direction: null, perHour: null, projectedFullAt: null, since: first ? new Date(first[0]).toISOString() : null, spark };
    const perHour = Math.round(((end[1] - first[1]) / ((end[0] - first[0]) / 3600_000)) * 10) / 10;
    const direction = perHour > 0.5 ? 'up' : perHour < -0.5 ? 'down' : 'flat';
    const projectedFullAt = perHour >= 0.2 && end[1] < 100 ? new Date(at + ((100 - end[1]) / perHour) * 3600_000).toISOString() : null;
    return { samples: pts.length, direction, perHour, projectedFullAt, since: new Date(first[0]).toISOString(), spark };
  }

  const lastReset = (cli, kind) => series[key(cli, kind)]?.lastReset ?? null;
  return { record, trend, lastReset, _series: () => series };
}
