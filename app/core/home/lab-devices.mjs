// Home > Lab card: the devices section. One row per device Neon knows (the same list as list_nodes / devices.known()), with live status,
// when it was last seen, what it offers, and for a paired PC its connection state and the local AI engines it reports.
//
// Status comes from the same probe list_nodes uses (devices.nodeProbe), kept for a short while so the Home page never waits on a slow machine:
//   - a paired PC is "up" while its node connection is open (that connection IS the live check) and "down" when it is not;
//   - Neon's own machine and ssh-only devices are probed with nodeProbe, cached for ttlMs, refreshed in the background.
// What is not known stays unknown: engines of a PC that is not connected are null (never "none"), and tray state is only passed on when the node
// itself reported one (registry entry `tray`: 'running' | 'stopped'); it is never inferred from whether the PC is online.

const clip = (v, n) => String(v ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, n);
const iso = (t) => new Date(t).toISOString();

// What a node reports about its local engines (hub.reports()) -> [{ engine, state: 'available'|'unavailable', models: [{ id, running, capacity }] }], or null when it has not reported.
export function enginesOf(report) {
  if (!report || !Array.isArray(report.models)) return null;
  const down = new Set(report.unavailableEngines ?? []), by = new Map();
  for (const m of report.models) {
    if (!m?.engine) continue;
    const e = by.get(m.engine) ?? { engine: clip(m.engine, 40), state: down.has(m.engine) || report.available === false ? 'unavailable' : 'available', models: [] };
    e.models.push({ id: clip(m.id, 120), running: Number.isFinite(m.running) ? m.running : null, capacity: Number.isFinite(m.concurrency) ? m.concurrency : null });
    by.set(m.engine, e);
  }
  return [...by.values()];
}

export function createLabDevices({ devices, hub = null, now = () => Date.now(), ttlMs = 45000, probeMs = 8000, staleReportMs = 60000 } = {}) {
  const cache = new Map(); // id -> { at, ok, detail, lastOk, probing }
  const withTimeout = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('not answering')), ms); })]).finally(() => clearTimeout(t)); };

  function probe(id) {
    const prev = cache.get(id) ?? {};
    if (prev.probing) return prev.probing;
    const run = (async () => {
      let r;
      try { const text = String(await withTimeout(Promise.resolve(devices.nodeProbe(id)), probeMs)); r = { at: now(), ok: true, detail: clip(text.split('\n')[0], 120), lastOk: now(), text }; }
      catch (e) { r = { at: now(), ok: false, detail: clip(e.message, 120), lastOk: cache.get(id)?.lastOk ?? null, text: '' }; }
      cache.set(id, r); return r;
    })();
    cache.set(id, { ...prev, probing: run });
    return run;
  }

  // A cached answer is used at once; an old one is refreshed in the background. Only a device never probed makes the caller wait (bounded by probeMs).
  async function probed(id) {
    const c = cache.get(id);
    if (c && c.at !== undefined) { if (now() - c.at > ttlMs) probe(id).catch(() => {}); return c; }
    return probe(id);
  }

  async function row(id) {
    const via = devices.via?.(id) ?? 'none';
    const node = devices.nodeOf?.(id) ?? null;
    const base = { id, via, platform: node?.platform ?? (via === 'local' ? 'neon' : null), hostname: node?.hostname ?? null, version: node?.version ?? null };
    if (via === 'node' && node) {
      const online = !!hub?.online?.(id), report = hub?.reports?.().find((r) => r.id === id) ?? null;
      const stale = report ? now() - report.at > staleReportMs : false;
      return { ...base, paired: true, status: online ? 'up' : 'down', connection: online ? 'connected' : 'disconnected', lastSeen: node.lastSeen ?? null,
        offers: Array.isArray(node.caps) && node.caps.length ? node.caps.map((c) => clip(c, 30)) : null,
        engines: online && report && !stale ? enginesOf(report) : null, enginesAt: report ? iso(report.at) : null,
        ...(online && (node.tray === 'running' || node.tray === 'stopped') ? { tray: node.tray } : {}) }; // a PC that is not connected cannot vouch for its tray: no state at all
    }
    // local machine or ssh device: the shared probe
    const p = await probed(id), first = (p.text ?? '').split('\n')[0];
    const offers = ['control', ...(/no sandbox/.test(first) ? [] : ['sandbox']), ...(devices.hasCap?.(id, 'desktop') ? ['desktop'] : [])];
    return { ...base, paired: false, status: p.ok ? 'up' : 'down', detail: p.detail || null, lastSeen: p.lastOk ? iso(p.lastOk) : null, checkedAt: iso(p.at), offers };
  }

  // The Home source: never throws for one device; a device that cannot be read is listed as unknown.
  return async function labDevices() {
    const ids = devices.known();
    return Promise.all(ids.map((id) => row(id).catch((e) => ({ id, via: 'none', status: 'unknown', paired: false, lastSeen: null, offers: null, engines: null, detail: clip(e.message, 120) }))));
  };
}
