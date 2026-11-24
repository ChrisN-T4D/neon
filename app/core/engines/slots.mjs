// Model slots: one structured entry per model Neon can find, wherever it runs, so the Home page, the gateway and the card gate read the same truth.
//   local   the local model broker: its queue (/api/queue: lanes with running and waiting jobs) and its model list (/v1/models)
//   node    models reported by paired PCs (a node says what it serves: engine, model ids, concurrency, optional VRAM; see devices/hub.mjs)
//   gpu     one row for a GPU the broker's GPU agent watches (config localModel.gpu: { url, name, host }): its VRAM and what is running on it, so the Lab card
//           can show a GPU that lives on another machine than the models (the broker's /api/gpu answers { gpu: { used_mib, total_mib, ... }, active_workload })
// Nothing is hard-coded: no broker configured and no node reporting means an empty list. Config only adds labels (config slots.labels).
//
// slot = { id, label, host, node, kind: 'local'|'node'|'gpu', model, capacity, running, waiting, phase, state: 'running'|'idle'|'unknown',
//          vram?: { usedMiB, totalMiB, name }, source: 'broker-queue'|'broker-models'|'node-report'|'broker-gpu', checkedAt (ISO) }
// state is 'unknown' whenever Neon cannot tell: the broker does not answer, it has no queue to look at, the node is offline or its report is stale.
// Failures never throw out of here and never empty the list of something that was seen: a slot that was found stays, as unknown.

const whole = (v, min = 0, max = 100000) => { if (v === null || v === undefined || v === '') return null; const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.max(min, Math.min(n, max)) : null; };
const str = (v, n) => String(v ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, n);
const size = (v) => (Array.isArray(v) ? v.length : whole(v));

function parseVram(v) {
  if (!v || typeof v !== 'object') return null;
  const used = Number(v.usedMiB ?? v.used_mib ?? v.used), total = Number(v.totalMiB ?? v.total_mib ?? v.total);
  return Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= 0 ? { name: str(v.name, 60), usedMiB: Math.round(used), totalMiB: Math.round(total) } : null;
}

// The broker's queue document -> { paused, vram, lanes: [{ name, running, waiting, concurrency, phase }] }, or null when it is not a queue.
// Lanes may be an object keyed by name or a list; running/waiting may be job lists (active/queued) or plain counts.
export function parseQueue(q) {
  if (!q || typeof q !== 'object' || !q.lanes || typeof q.lanes !== 'object') return null;
  const entries = Array.isArray(q.lanes) ? q.lanes.map((l) => [l?.id ?? l?.name, l]) : Object.entries(q.lanes);
  const lanes = [];
  for (const [key, l] of entries) {
    const name = str(key, 120); if (!name || !l || typeof l !== 'object') continue;
    const active = l.active ?? l.running, queued = l.queued ?? l.waiting;
    const running = size(active) ?? 0, waiting = size(queued) ?? 0;
    const job = Array.isArray(active) ? active.find((j) => j && typeof j === 'object') : null;
    lanes.push({ name, running, waiting, concurrency: whole(l.concurrency ?? l.slots ?? l.parallel ?? l.limit ?? l.max, 1, 64), phase: str(l.phase ?? job?.phase ?? job?.state ?? job?.status, 40) || null });
  }
  return { paused: q.paused === true, vram: parseVram(q.vram ?? q.gpu), lanes };
}

// The GPU agent's document -> { vram, workload, util, tempC }, or null when it has no memory figures. A workload of "none" means nothing is running on it.
function parseGpu(j, name) {
  const vram = parseVram(j?.gpu ?? j); if (!vram) return null;
  const w = str(j?.active_workload, 40), busy = !!w && !/^(none|idle|null)$/i.test(w);
  return { vram: { ...vram, name: name || vram.name }, workload: busy ? w : null, util: whole(j?.gpu?.utilization_percent, 0, 100), tempC: whole(j?.gpu?.temperature_c, -50, 200) };
}

const modelIds = (j) => [...new Set((Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : []).map((m) => str(m?.id ?? m?.name ?? m?.model, 120)).filter(Boolean))].slice(0, 100);

export function createSlots({ broker = null, nodes = null, labels = () => ({}), intervalMs = 20000, staleMs = 60000, timeoutMs = 3000, fetchImpl = fetch, now = () => Date.now(), log = () => {} } = {}) {
  // broker: { baseUrl (OpenAI style, with or without /v1), apiKey?, queueUrl?, gpu?: { url, name?, host? } } or null (no local model configured)
  const root = broker?.baseUrl ? String(broker.baseUrl).replace(/\/$/, '').replace(/\/v1$/, '') : null;
  const queueUrl = broker ? (broker.queueUrl ?? `${root}/api/queue`) : null;
  const headers = broker?.apiKey ? { authorization: `Bearer ${broker.apiKey}` } : {};
  const host = (() => { try { return new URL(root).hostname; } catch { return null; } })();
  const gpuUrl = broker?.gpu?.url ?? null, gpuName = str(broker?.gpu?.name, 60), gpuHost = str(broker?.gpu?.host, 60) || host;
  let local = null; // the last broker probe: { at, ok, found: [slot fields without label/state] , paused }
  let probing = null, timer = null, last = '', unsubscribe = null;
  const listeners = new Set();
  const iso = (t) => new Date(t).toISOString();
  const labelOf = (id, name, fallback) => { let m = {}; try { m = labels() ?? {}; } catch {} return str(m[id] ?? m[name] ?? fallback, 80) || fallback; };
  const getJson = async (url) => { const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) }); if (!r.ok) throw new Error(`${r.status}`); return r.json(); };

  // Ask the broker what it has. Both calls are best effort and independent: a queue without a model list, or the reverse, still gives slots.
  async function probeLocal() {
    const at = now();
    const [q, m, g] = await Promise.allSettled([getJson(queueUrl), getJson(`${root}/v1/models`), gpuUrl ? getJson(gpuUrl) : Promise.reject(new Error('no gpu'))]);
    const queue = q.status === 'fulfilled' ? parseQueue(q.value) : null;
    const models = m.status === 'fulfilled' ? modelIds(m.value) : null;
    // the GPU row is independent of the queue and the model list: a miss keeps what was last seen, marked stale, and never empties it
    const seenGpu = g.status === 'fulfilled' ? parseGpu(g.value, gpuName) : null;
    const gpu = seenGpu ?? local?.gpu ?? null, gpuStale = !seenGpu;
    if (!queue && !models) return { at, ok: false, why: String(q.reason?.message ?? m.reason?.message ?? 'no answer'), found: local?.found ?? [], paused: false, gpu, gpuStale };
    const found = [];
    for (const l of queue?.lanes ?? []) found.push({ name: l.name, source: 'broker-queue', lane: l, vram: queue.vram });
    const laneNames = new Set(found.map((f) => f.name.toLowerCase()));
    // A broker with a queue has LANES: they are its capacity, and the models are what the lanes run, not slots of their own (listing every model, each "unknown",
    // buried the lanes that matter). A broker with no queue at all (a plain OpenAI-style server) has only its models to show.
    const hasLanes = !!queue || (local?.found ?? []).some((f) => f.source === 'broker-queue');
    if (!hasLanes) for (const id of models ?? []) if (!laneNames.has(id.toLowerCase())) found.push({ name: id, source: 'broker-models', lane: null, vram: queue?.vram ?? null });
    // models that answered but a queue that did not: keep the lanes seen before out of it (they are not known to be gone); only add what this probe found
    if (!queue && local?.found?.length) for (const f of local.found) if (f.source === 'broker-queue' && !found.some((x) => x.name.toLowerCase() === f.name.toLowerCase())) found.push({ ...f, stale: true });
    return { at, ok: true, found, paused: queue?.paused === true, hasQueue: !!queue, gpu, gpuStale };
  }

  function gpuSlot() {
    if (!gpuUrl || !local) return [];
    const g = local.gpu, known = !!g && !local.gpuStale, label = gpuName || 'GPU', id = `gpu:${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'main'}`;
    const phase = !g ? 'GPU agent not answering' : local.gpuStale ? 'GPU agent not answering' : g.workload ? g.workload : ['idle', g.util !== null ? `${g.util}% load` : null, g.tempC !== null ? `${g.tempC} C` : null].filter(Boolean).join(', ');
    return [{ id, label: labelOf(id, label, gpuHost ? `${label} (${gpuHost})` : label), host: gpuHost, node: null, kind: 'gpu', model: label, capacity: 1, running: known && g.workload ? 1 : 0, waiting: 0, phase,
      state: !known ? 'unknown' : g.workload ? 'running' : 'idle', ...(g ? { vram: g.vram } : {}), source: 'broker-gpu', checkedAt: iso(local.at) }];
  }

  function localSlots() {
    if (!broker || !local) return [];
    return [...localModelSlots(), ...gpuSlot()];
  }

  function localModelSlots() {
    return local.found.map((f) => {
      const id = `local:${f.name}`, known = local.ok && f.source === 'broker-queue' && !f.stale;
      const running = known ? f.lane.running : 0, waiting = known ? f.lane.waiting : 0;
      const capacity = f.lane?.concurrency ?? Math.max(1, running);
      const phase = !local.ok ? 'broker not answering' : !known ? (f.stale ? 'queue not answering' : 'no queue information') : running ? (f.lane.phase ?? 'running') : waiting ? 'queued' : local.paused ? 'paused' : 'idle';
      return { id, label: labelOf(id, f.name, f.name), host, node: null, kind: 'local', model: f.name, capacity, running, waiting, phase, state: !known ? 'unknown' : running ? 'running' : 'idle',
        ...(f.vram ? { vram: f.vram } : {}), source: f.source, checkedAt: iso(local.at) };
    });
  }

  function nodeSlots() {
    const out = [], t = now();
    for (const r of nodes?.reports?.() ?? []) {
      const stale = t - r.at > staleMs;
      for (const m of r.models) {
        const unavailable = r.available === false || r.unavailableEngines?.includes?.(m.engine), known = r.online && !stale && !unavailable;
        const id = `node:${r.id}:${m.engine}:${m.id}`, running = known ? m.running : 0;
        out.push({ id, label: labelOf(id, m.id, `${m.id} @ ${r.id}`), host: r.hostname ?? r.id, node: r.id, kind: 'node', model: m.id, capacity: m.concurrency, running, waiting: 0,
          phase: !r.online ? 'node offline' : stale ? 'report stale' : unavailable ? 'engine unavailable' : running ? 'running' : 'idle', state: !known ? 'unknown' : running ? 'running' : 'idle',
          ...(m.vram ? { vram: m.vram } : {}), source: 'node-report', checkedAt: iso(r.at) });
      }
    }
    return out;
  }

  const list = () => { try { return [...localSlots(), ...nodeSlots()]; } catch (e) { log('slots:', e.message); return []; } };
  const changed = () => {
    const l = list(), key = JSON.stringify(l.map(({ checkedAt, ...s }) => s));
    if (key === last) return; last = key;
    for (const fn of listeners) { try { fn(l); } catch { /* a listener never breaks discovery */ } }
  };

  async function refresh() {
    if (!broker) { changed(); return list(); }
    probing ??= probeLocal().catch((e) => ({ at: now(), ok: false, why: String(e.message || e), found: local?.found ?? [], paused: false })).then((r) => { local = r; if (!r.ok) log(`slots: broker not answering (${r.why})`); }).finally(() => { probing = null; });
    await probing; changed(); return list();
  }

  return {
    list,
    refresh,
    // The list, probing the broker first when the last probe is older than maxAgeMs (the Home page asks with a few seconds, so a running job shows up quickly).
    async read({ maxAgeMs = 4000 } = {}) { if (broker && (!local || now() - local.at > maxAgeMs)) await refresh(); return list(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    start() {
      if (timer) return; unsubscribe = nodes?.subscribe?.(() => changed()) ?? null; // a node connecting, disconnecting or reporting changes the list at once
      refresh(); timer = setInterval(refresh, intervalMs); timer.unref?.();
    },
    stop() { clearInterval(timer); timer = null; unsubscribe?.(); unsubscribe = null; },
  };
}
