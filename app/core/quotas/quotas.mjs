import { normalizeWindow, windowState, kindRank } from './windows.mjs';

// The quota picture for the Lab card (h.quotas): every CLI that is installed somewhere (or signed in on this server), with its windows.
//   { generatedAt, clis: [{ id, label, installs: [{ where, kind, version, path, reachable }], plan, status, note, windows: [window] }], problems: [string] }
// window: { kind, label, used, limit, percent, resetsAt, source, checkedAt, status: 'ok'|'stale'|'reset', lastReset, trend }
// status of a CLI: 'ok' (a fresh window), 'stale' (only old readings), 'not-reported' (no reader or no data: shown as such, never as 0%).
// A CLI nobody has installed and no reader can see does not appear at all.
export function createQuotas({ defs, detector, readers = {}, history, now = () => new Date(), budgetMs = 3000 }) {
  const readFor = async (def, t) => {
    const results = await Promise.all((readers[def.id] ?? []).map(async (rd) => {
      try { return { rd, r: await rd.read({ now: new Date(t) }) }; } catch (e) { return { rd, r: null, problem: `${def.label} usage: ${String(e?.message || e).slice(0, 120)}` }; }
    }));
    return results;
  };

  async function compute({ now: at = now() } = {}) {
    const t = at.getTime(), problems = [];
    let found = [];
    try { found = await detector.detect(); } catch (e) { problems.push(`CLI detection: ${String(e?.message || e).slice(0, 120)}`); }
    const installs = new Map(found.map((x) => [x.cli.id, x.installs]));
    const readings = await Promise.all(defs.map((d) => readFor(d, t)));

    const clis = [];
    defs.forEach((def, i) => {
      const byKind = new Map(); let plan = null; const notes = [];
      for (const { rd, r, problem } of readings[i]) {
        if (problem) notes.push(problem);
        if (!r) continue;
        plan ??= r.plan ?? null;
        for (const p of r.problems ?? []) notes.push(p);
        const checked = r.stale ? (Number.isFinite(r.ageSeconds) ? t - r.ageSeconds * 1000 : null) : t;
        for (const raw of r.windows ?? []) {
          const w = normalizeWindow(raw, { source: rd.source, checkedAt: checked });
          if (!w || byKind.has(w.kind)) continue; // first reader to report a kind wins
          const s = windowState(w, { now: t, stale: !!r.stale });
          if (s.status === 'ok') history.record(def.id, s, t);
          byKind.set(w.kind, { ...s, lastReset: s.lastReset ?? history.lastReset(def.id, w.kind), trend: history.trend(def.id, w.kind, t) });
        }
      }
      const windows = [...byKind.values()].sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || a.kind.localeCompare(b.kind));
      let where = installs.get(def.id) ?? [];
      if (!where.length && !windows.length) return; // not installed, not signed in: not in the list
      if (!where.length) where = [{ where: 'server', kind: 'server', version: null, path: null, reachable: true, via: 'sign-in' }]; // a reader saw its account: the CLI is in use here even if no binary was found
      const status = !windows.length ? 'not-reported' : windows.some((w) => w.status === 'ok') ? 'ok' : 'stale';
      clis.push({
        id: def.id, label: def.label, installs: where, plan, status,
        note: status === 'ok' ? null : (notes[0] ?? (readers[def.id]?.length ? 'no quota data right now' : 'this CLI does not report a quota')),
        windows,
      });
    });
    return { generatedAt: at.toISOString(), clis, problems };
  }
  // Slow or offline nodes must not hold Home up or blank the card: one refresh runs at a time; a caller waits at most budgetMs,
  // then gets the last good snapshot (marked stale) while the refresh finishes in the background.
  let last = null, inflight = null;
  function snapshot(ctx = {}) {
    inflight ??= compute(ctx).then((r) => { last = r; return r; }).finally(() => { inflight = null; });
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), budgetMs); });
    return Promise.race([inflight, late]).then((r) => {
      clearTimeout(timer);
      if (r) return r;
      // Slow or still starting is not a failure: it is said with `stale` / `pending`, never as a problem. Home turns every problem into "some sources did not answer".
      if (last) return { ...last, stale: true };
      return { generatedAt: (ctx.now ?? now()).toISOString(), clis: [], problems: [], pending: true };
    });
  }
  return { snapshot };
}
