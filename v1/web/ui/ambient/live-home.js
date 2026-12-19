// Live adapter for the Ambient Home page (Phase 4).
//
// Reads the same routes the classic Home uses, plus the Lab telemetry route:
//   /home               feed: running branch jobs, upcoming items, finished work, money and goals (both null on this server)
//   /api/lab            host memory and disk, GPU, local model, engines, paired devices, service health
//   /api/ops/pending    approvals waiting on a tap          (POST /api/ops/:id/approve | deny)
//   /api/memory/pending proposed memory notes               (POST /api/memory/approve | reject)
//   /api/schedules      prompt schedules, for the Today card
//
// A card that cannot load says so. A card with no source on this server says that. Neither falls back to sample data.
// "Needs you" keeps using appState.needs, so the header badge, command palette and voice approvals see real items too;
// an item built here carries live:true and its approve and deny go to the server instead of the mockup's local toggle.

import { relativeTime, untilText } from './live-settings.js';
export { untilText };
import { fingerprint, sameData } from './live-quiet.js';

const POLL_MS = 30_000;
const REVISIT_MS = 10_000; // Home shown again after this long refreshes quietly

// Continuous telemetry that drifts between every sample even when nothing real happened: the server rounds it,
// but the rounded number still moves. Dropped from the home signature so an idle Home does not redraw; the
// headline numbers (whole-percent meters, service health, attention items) still count as changes.
const LAB_NOISE_KEYS = ['ts', 'loadAvg', 'uptimeHours', 'memUsedGb', 'vramUsedGb', 'busyPct', 'tempC', 'turnsUsed', 'cooldownRemainingMs'];
const SCHEDULE_WINDOW_MS = 24 * 3600_000;
const DISK_WARN_PCT = 90;
const MEM_WARN_PCT = 90;
const QUOTA_WARN_PCT = 90; // the router calls a plan "hot" here and "out" at 99
const QUOTA_OUT_PCT = 99;

// ---------------------------------------------------------------- pure helpers (exported for tests)
export function pctOf(used, total) {
  const u = Number(used);
  const t = Number(total);
  if (!Number.isFinite(u) || !Number.isFinite(t) || t <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((u / t) * 100)));
}

const gb = (n) => (Number.isFinite(Number(n)) ? `${Math.round(Number(n) * 10) / 10}` : '?');

/**
 * One meter per subscription window the coding CLIs report (the same readings Auto routing uses), from /home `quotas.clis`.
 * A window whose reset time has passed is no reading at all, so it is left out rather than shown at its old number.
 */
export function quotaMeters(quotas, now = Date.now()) {
  const meters = [];
  const attention = [];
  for (const cli of Array.isArray(quotas?.clis) ? quotas.clis : []) {
    if (!cli || typeof cli !== 'object') continue;
    const name = cli.label || cli.id || 'CLI';
    const live = (Array.isArray(cli.windows) ? cli.windows : []).filter((w) => {
      if (!w || typeof w.percent !== 'number' || !Number.isFinite(w.percent) || w.status === 'reset') return false;
      const resets = Date.parse(w.resetsAt || '');
      if (Number.isFinite(resets) && resets <= now) return false;
      // Third-party model windows only matter once they have been touched.
      return !(String(w.kind || '').endsWith('-3p') && w.percent < 1);
    });
    if (!live.length) {
      meters.push({
        id: `quota-${cli.id}`, name: `${name} quota`, val: 'n/a', pct: 0,
        detail: cli.note || `${name} did not report its usage, so Auto routing assumes about half is spent.`,
        settings: 'engines',
      });
      continue;
    }
    for (const w of live) {
      const pct = Math.max(0, Math.min(100, Math.round(w.percent)));
      const resets = untilText(w.resetsAt, now);
      const verdict = pct >= QUOTA_OUT_PCT ? ' Auto routing skips it until then.'
        : pct >= QUOTA_WARN_PCT ? ' Auto routing prefers another engine while this is high.' : '';
      meters.push({
        id: `quota-${cli.id}-${w.kind || w.label}`,
        name: `${name} ${w.label}`,
        val: `${pct}%`,
        pct,
        detail: `${name}${cli.plan ? ` (${cli.plan})` : ''}: the ${w.label} window is ${pct}% used${resets ? `, resets in ${resets}` : ''}.${verdict}`,
        settings: 'engines',
      });
      if (pct >= QUOTA_WARN_PCT) attention.push(`${name} ${w.label} at ${pct}%`);
    }
  }
  return { meters, attention };
}

/** Meters for the Lab card, and a verdict on whether anything needs a look. Built from what /api/lab returned, plus the CLI quota readings when given. */
export function describeLab(lab, quotas = null, now = Date.now()) {
  if (!lab || typeof lab !== 'object') return { meters: [], attention: [], calm: false };
  const meters = [];
  const attention = [];
  const host = lab.host || {};

  const memPct = pctOf(host.memUsedGb, host.memTotalGb);
  if (memPct != null) {
    meters.push({
      id: 'ram', name: 'Host memory', val: `${memPct}%`, pct: memPct,
      detail: `${host.hostname || 'Host'}: ${gb(host.memUsedGb)} of ${gb(host.memTotalGb)} GB in use${Array.isArray(host.loadAvg) ? `, load ${host.loadAvg[0]}` : ''}${host.uptimeHours != null ? `, up ${host.uptimeHours} h` : ''}.`,
      settings: 'devices',
    });
    if (memPct >= MEM_WARN_PCT) attention.push(`host memory at ${memPct}%`);
  }

  if (host.disk) {
    const diskPct = parseInt(String(host.disk.pct || '').replace('%', ''), 10);
    if (Number.isFinite(diskPct)) {
      meters.push({
        id: 'disk', name: 'Disk', val: `${diskPct}%`, pct: diskPct,
        detail: `${host.disk.used} of ${host.disk.size} used, ${host.disk.avail} free.`,
        settings: 'devices',
      });
      if (diskPct >= DISK_WARN_PCT) attention.push(`disk at ${diskPct}%`);
    }
  }

  const gpu = lab.gpu;
  if (gpu) {
    const vramPct = pctOf(gpu.vramUsedGb, gpu.vramTotalGb);
    if (vramPct != null) {
      meters.push({
        id: 'gpu', name: 'GPU memory', val: `${vramPct}%`, pct: vramPct,
        detail: `${gb(gpu.vramUsedGb)} of ${gb(gpu.vramTotalGb)} GB VRAM${gpu.busyPct != null ? `, ${gpu.busyPct}% busy` : ''}${gpu.tempC != null ? `, ${gpu.tempC}°C` : ''}.`,
        settings: 'engines',
      });
    }
  }

  const llm = lab.localLlm;
  if (llm) {
    const models = Array.isArray(llm.models) ? llm.models : [];
    meters.push({
      id: 'llm', name: llm.label || 'Local model', val: llm.ok ? 'Up' : 'Down', pct: llm.ok ? 100 : 0,
      detail: llm.ok
        ? `Answering at ${llm.baseUrl || 'its address'}${models.length ? `, serving ${models.join(', ')}` : ''}.`
        : `Not answering at ${llm.baseUrl || 'its address'}.`,
      settings: 'engines',
    });
    if (!llm.ok) attention.push('local model is down');
  }

  const engines = (Array.isArray(lab.engines) ? lab.engines : []).filter((e) => e.enabled);
  if (engines.length) {
    const ready = engines.filter((e) => e.ready);
    meters.push({
      id: 'engines', name: 'Engines', val: `${ready.length}/${engines.length}`, pct: Math.round((ready.length / engines.length) * 100),
      detail: ready.length === engines.length
        ? `All ${engines.length} enabled engines are ready.`
        : `Not ready: ${engines.filter((e) => !e.ready).map((e) => e.label || e.id).join(', ')}.`,
      settings: 'engines',
    });
    if (ready.length < engines.length) attention.push(`${engines.length - ready.length} ${engines.length - ready.length === 1 ? 'engine' : 'engines'} not ready`);
    // An engine that just hit a limit is set aside by Auto until its reset; say so rather than let it look fine.
    for (const e of engines) {
      if (Number(e.cooldownRemainingMs) > 0) attention.push(`${e.label || e.id} paused after a limit (back in ${untilText(new Date(now + Number(e.cooldownRemainingMs)).toISOString(), now) || 'a moment'})`);
    }
  }

  const q = quotaMeters(quotas, now);
  meters.push(...q.meters);
  attention.push(...q.attention);

  const devices = Array.isArray(lab.devices) ? lab.devices : [];
  if (devices.length) {
    const online = devices.filter((d) => d.online);
    meters.push({
      id: 'devices', name: 'Paired devices', val: `${online.length}/${devices.length}`, pct: Math.round((online.length / devices.length) * 100),
      detail: online.length === devices.length
        ? `${devices.length === 1 ? 'The paired device is' : `All ${devices.length} paired devices are`} online.`
        : `Offline: ${devices.filter((d) => !d.online).map((d) => d.id).join(', ')}.`,
      settings: 'devices',
    });
    // A paired PC that is switched off is normal, so it is shown but never counts against the lab.
  }

  const services = Array.isArray(lab.services) ? lab.services : [];
  if (services.length) {
    const up = services.filter((s) => s.ok);
    meters.push({
      id: 'services', name: 'Services', val: `${up.length}/${services.length}`, pct: Math.round((up.length / services.length) * 100),
      detail: up.length === services.length
        ? `${services.map((s) => s.label).join(', ')} all answering.`
        : `Not answering: ${services.filter((s) => !s.ok).map((s) => s.label).join(', ')}.`,
      settings: 'engines',
    });
    if (up.length < services.length) attention.push(`${services.length - up.length} ${services.length - up.length === 1 ? 'service' : 'services'} not answering`);
  }

  return { meters, attention, calm: meters.length > 0 && attention.length === 0 };
}

/** Rows for the Needs you card: ops approvals first (they block a running job), then proposed memory notes. */
export function buildNeeds({ ops = [], memory = [], projectNames = {}, now = Date.now() }) {
  const out = [];
  for (const a of ops) {
    if (!a?.id || (a.status && a.status !== 'pending')) continue;
    const where = a.project ? (projectNames[a.project] || a.project) : 'Neon';
    const age = a.createdAt ? relativeTime(new Date(Number(a.createdAt)).toISOString(), now) : '';
    out.push({
      id: `ops:${a.id}`, rawId: a.id, live: true, liveKind: 'ops', kind: 'need', done: false,
      category: 'approval', categoryLabel: 'Approval',
      title: a.summary || `${a.kind || 'Action'} request`,
      meta: [where, a.credential ? `credential ${a.credential}` : '', age].filter(Boolean).join(' · '),
      detail: a.note || a.summary || 'An action is waiting for your approval.',
      projectId: a.project || null,
      inspectTitle: a.kind ? `${a.kind}` : 'Request', inspectType: 'command', inspectContent: a.summary || '',
    });
  }
  for (const m of memory) {
    if (!m?.id) continue;
    out.push({
      id: `mem:${m.id}`, rawId: m.id, live: true, liveKind: 'memory', kind: 'need', done: false,
      category: 'memory', categoryLabel: 'Memory',
      title: m.title || String(m.id),
      meta: [m.wing, m.room].filter(Boolean).join(' · ') || 'Memory inbox',
      detail: m.scope || m.snippet || 'A proposed note is waiting in the memory inbox. Approve keeps it, deny drops it.',
      projectId: null,
    });
  }
  return out;
}

/** "Today" rows: upcoming calendar items and to-dos from the feed, then prompt schedules due in the next day. */
export function buildToday({ upcoming = {}, schedules = [], now = Date.now() }) {
  const rows = [];
  for (const u of Array.isArray(upcoming.items) ? upcoming.items : []) {
    if (!u?.title) continue;
    const due = Number(u.dueMs);
    rows.push({
      id: `up:${u.uid || u.title}:${u.dueMs || ''}`,
      at: Number.isFinite(due) ? due : null,
      when: Number.isFinite(due) ? (u.allDay ? 'All day' : new Date(due).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : 'No date',
      title: u.title,
      sub: u.kind === 'event' ? 'Event' : 'To do',
      detail: '',
    });
  }
  for (const s of Array.isArray(schedules) ? schedules : []) {
    if (!s || s.paused || s.retired || ['http', 'tcp', 'device'].includes(s.kind) || !s.nextRunAt) continue;
    const at = Date.parse(s.nextRunAt);
    if (!Number.isFinite(at) || at < now - 60_000 || at > now + SCHEDULE_WINDOW_MS) continue;
    rows.push({
      id: `sch:${s.id}`, at,
      when: new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      title: s.name || 'Scheduled run', sub: `Scheduled · ${s.when || 'repeats'}`,
      detail: s.prompt ? String(s.prompt).slice(0, 240) : '',
    });
  }
  rows.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  return rows;
}

export function buildRunning(running) {
  return (Array.isArray(running) ? running : []).filter((r) => r?.title).map((r, i) => ({
    id: `run:${i}:${r.title}`,
    title: r.title,
    sub: [r.agent, r.project, r.of ? `${r.done || 0} of ${r.of}` : ''].filter(Boolean).join(' · '),
    project: r.project || '',
  }));
}

/**
 * Goals, taken from what each project is actually building: its current plan and how many steps are checked off.
 * Plans that are done are left out. Building plans come first, then the most recently touched.
 */
export function buildGoals(projects, limit = 8) {
  const rank = { building: 0, attention: 1, approved: 2, paused: 3, draft: 4 };
  const rows = [];
  for (const p of Array.isArray(projects) ? projects : []) {
    const plan = p?.planSummary;
    if (!plan?.title || plan.status === 'done') continue;
    const total = Math.max(0, Number(plan.stepsTotal) || 0);
    const done = Math.max(0, Math.min(total, Number(plan.stepsDone) || 0));
    const open = Math.max(0, Number(plan.openQuestions) || 0);
    rows.push({
      id: `goal:${p.id}`,
      project: p.id,
      title: plan.title,
      sub: [p.name || p.id, total ? `${done} of ${total} steps` : 'no steps yet', open ? `${open} open question${open === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · '),
      status: plan.status || 'draft',
      pct: total ? Math.round((done / total) * 100) : 0,
      updatedAt: Date.parse(plan.updatedAt) || 0,
    });
  }
  rows.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || b.updatedAt - a.updatedAt);
  return rows.slice(0, limit);
}

/** One line under the greeting. It only states what was loaded; an unloaded part is left out rather than guessed. */
export function summaryLine({ needsReady, needsPartial = false, needs, runningReady, running, lab }) {
  const parts = [];
  if (needsReady) parts.push(needs === 0 ? (needsPartial ? 'Nothing waiting (one source not checked)' : 'All clear') : `${needs} need${needs === 1 ? 's' : ''} you`);
  if (runningReady) parts.push(running === 0 ? 'nothing building' : `${running} running`);
  if (lab) parts.push(lab.calm ? 'Lab calm' : lab.attention?.length ? 'Lab needs a look' : 'Lab unknown');
  return parts.length ? parts.join(' · ') : 'Loading…';
}

// ---------------------------------------------------------------- adapter
export function createHomeAdapter({ appState, api, handleError, pushToast, renderApp, scheduleRender, quietRender = scheduleRender, setPage, setPersonaLine, onOpsChanged, uiConfig = () => ({ status: 'idle', data: null, error: '' }) }) {
  const state = {
    feed: { status: 'idle', data: null, error: '' },
    lab: { status: 'idle', data: null, error: '' },
    ops: { status: 'idle', items: [], error: '' },
    memory: { status: 'idle', items: [], error: '' },
    schedules: { status: 'idle', items: [], error: '' },
    loadedAt: 0,
    timer: null,
    loading: false,
    booted: false,
  };
  const busy = new Set();
  const errText = (e) => e?.message || 'unavailable';

  const projectNames = () => Object.fromEntries((appState.projects || []).map((p) => [p.id, p.name || p.id]));
  const needsReady = () => state.ops.status === 'ready' || state.memory.status === 'ready';
  /** One source of "needs you" loaded and the other did not: say so rather than let an empty list read as all clear. */
  const needsNote = () => {
    if (state.ops.status === 'error' && state.memory.status === 'ready') return `Approvals could not be checked: ${state.ops.error}.`;
    if (state.memory.status === 'error' && state.ops.status === 'ready') return `The memory inbox could not be checked: ${state.memory.error}.`;
    return '';
  };
  const labView = () => (state.lab.status === 'ready' ? describeLab(state.lab.data, state.feed.status === 'ready' ? state.feed.data?.quotas : null) : null);

  function syncNeeds() {
    if (!needsReady()) return;
    const fresh = buildNeeds({ ops: state.ops.items, memory: state.memory.items, projectNames: projectNames() });
    // An item being decided keeps its optimistic done flag until the server answers.
    for (const n of fresh) if (busy.has(n.id)) n.done = true;
    appState.needs = fresh;
  }

  // ---------------------------------------------------------------- loading
  async function loadNeeds() {
    const [ops, mem] = await Promise.allSettled([api('/api/ops/pending'), api('/api/memory/pending')]);
    if (ops.status === 'fulfilled') state.ops = { status: 'ready', items: Array.isArray(ops.value?.pending) ? ops.value.pending : [], error: '' };
    else state.ops = { ...state.ops, status: 'error', error: errText(ops.reason) };
    if (mem.status === 'fulfilled') state.memory = { status: 'ready', items: mem.value?.data?.items || mem.value?.data?.pending || [], error: '' };
    else state.memory = { ...state.memory, status: 'error', error: errText(mem.reason) };
    syncNeeds();
  }

  async function loadFeed() {
    const [feed, lab, sch] = await Promise.allSettled([api('/home'), api('/api/lab'), api('/api/schedules')]);
    state.feed = feed.status === 'fulfilled' ? { status: 'ready', data: feed.value, error: '' } : { ...state.feed, status: 'error', error: errText(feed.reason) };
    state.lab = lab.status === 'fulfilled' ? { status: 'ready', data: lab.value, error: '' } : { ...state.lab, status: 'error', error: errText(lab.reason) };
    const list = sch.status === 'fulfilled' ? (Array.isArray(sch.value) ? sch.value : (sch.value?.schedules || sch.value?.items || [])) : null;
    state.schedules = list ? { status: 'ready', items: list, error: '' } : { ...state.schedules, status: 'error', error: errText(sch.reason) };
  }

  // Everything the Home page renders, minus the telemetry that drifts between samples. If this does not change,
  // the page has nothing new to show and a background poll leaves it alone.
  // The /home feed is stamped with the clock on every call (generatedAt, device lastSeen, watch lastRun, live load text),
  // so it is never compared whole: only the parts this page draws are, and the quota meters as they are drawn
  // (whole percents), not as the CLIs report them.
  const feedView = () => {
    if (state.feed.status !== 'ready') return state.feed;
    const d = state.feed.data || {};
    const meters = quotaMeters(d.quotas).meters.map(({ id, name, val, pct }) => ({ id, name, val, pct }));
    return { running: d.running, upcoming: d.upcoming, done: d.done, goals: d.goals, quotas: meters };
  };
  const dataSig = () => fingerprint({
    ops: state.ops, memory: state.memory, schedules: state.schedules,
    feed: feedView(), lab: state.lab.status === 'ready' ? fingerprint(state.lab.data, LAB_NOISE_KEYS) : null,
  });

  // quiet: a background poll. It only redraws when something actually changed, and then waits for a pause in typing.
  // prefetch: a head start from the Home tab. It draws only if Home is on screen by the time the data lands, never the page being left.
  async function refresh({ feed = false, quiet = false, prefetch = false } = {}) {
    if (state.loading) return;
    state.loading = true;
    const before = quiet ? dataSig() : null;
    try {
      await Promise.all([loadNeeds(), feed ? loadFeed() : Promise.resolve()]);
      if (feed) state.loadedAt = Date.now();
    } finally {
      state.loading = false;
      if (prefetch) {
        if (appState.page === 'home' && !sameData(before, dataSig())) quietRender();
      } else if (!quiet || !sameData(before, dataSig())) (quiet ? quietRender : scheduleRender)();
    }
  }

  function retry() {
    state.feed.status = state.lab.status = state.ops.status = state.memory.status = 'loading';
    scheduleRender();
    refresh({ feed: true });
  }

  function boot() {
    if (state.booted) return;
    state.booted = true;
    state.feed.status = state.lab.status = state.ops.status = state.memory.status = 'loading';
    refresh({ feed: true });
    // The badge and the approval list stay current on every page; the heavier Home feed only while Home is on screen.
    state.timer = setInterval(() => {
      if (document.hidden) return;
      refresh({ feed: appState.page === 'home', quiet: true });
    }, POLL_MS);
  }

  let lastJobRefresh = 0;
  function onJobEvent() {
    if (!state.booted || appState.page !== 'home' || Date.now() - lastJobRefresh < 3000) return;
    lastJobRefresh = Date.now();
    refresh({ feed: true });
  }

  function onRender() {
    if (!state.booted || state.loading) return;
    if (appState.page === 'home' && Date.now() - state.loadedAt > REVISIT_MS) refresh({ feed: true, quiet: true });
  }

  // The pointer is on the Home tab: if what Home shows has gone stale, refresh it now so it opens current.
  function prefetch() {
    if (!state.booted || state.loading) return;
    if (Date.now() - state.loadedAt > REVISIT_MS) refresh({ feed: true, quiet: true, prefetch: true });
  }

  // ---------------------------------------------------------------- approvals
  async function decide(item, decision, sourceEl = null) {
    if (!item?.live || item.done || busy.has(item.id)) return;
    busy.add(item.id);
    item.done = true;
    item.decision = decision === 'approve' ? 'approved' : 'denied';
    renderApp();
    try {
      if (item.liveKind === 'ops') {
        await api(`/api/ops/${encodeURIComponent(item.rawId)}/${decision === 'approve' ? 'approve' : 'deny'}`, { method: 'POST', body: {} });
      } else {
        await api(`/api/memory/${decision === 'approve' ? 'approve' : 'reject'}`, { method: 'POST', body: { id: item.rawId } });
      }
      const line = item.liveKind === 'ops'
        ? (decision === 'approve' ? 'Approved. The waiting action can go ahead.' : 'Denied. Nothing was run.')
        : (decision === 'approve' ? 'Kept in memory.' : 'Dropped.');
      pushToast({ text: line, detail: item.title, kind: decision === 'approve' ? 'run' : 'info', durationMs: 3500 });
      setPersonaLine?.(line);
      busy.delete(item.id);
      await loadNeeds();
      if (item.liveKind === 'ops') onOpsChanged?.();
    } catch (err) {
      item.done = false;
      item.decision = null;
      busy.delete(item.id);
      handleError(err, `Could not ${decision === 'approve' ? 'approve' : 'deny'} that request`);
    } finally {
      busy.delete(item.id);
      renderApp();
    }
  }

  // ---------------------------------------------------------------- card models
  // One model per card feeds both layouts: the desktop card (renderCard) and the phone tab (renderSpot).
  // A model is { id, title, accent, dot, pill, pillKind, status, error, empty, rows, meters, note, foot }.
  const gateOf = (st) => (st.status === 'ready' ? null : { status: st.status === 'error' ? 'error' : 'loading', error: st.error || '' });
  const gotoSettings = (tab) => () => { appState.activeSettingsTab = tab; setPage('settings'); };
  const openProject = (nameOrId) => {
    const proj = (appState.projects || []).find((p) => p.id === nameOrId || p.name === nameOrId);
    return proj ? () => { appState.activeProject = proj.id; setPage('projects'); } : null;
  };

  // Goals come from the projects' plans, not the home feed, so they wait on the project list and nothing else.
  function goalsModel(base) {
    const m = { ...base, title: 'Goals', accent: 'var(--plan)', dot: 'plan', status: 'ready' };
    if (Array.isArray(state.feed.data?.goals)) {
      const goals = state.feed.data.goals;
      m.rows = goals.map((g, i) => ({ key: `goal:${i}`, title: g.title || g.name || 'Goal', sub: g.meta || '', pct: g.pct != null ? Math.max(0, Math.min(100, Number(g.pct) || 0)) : null }));
      m.pill = `${goals.length} active`; m.pillKind = 'plan';
      m.empty = 'No goals are set.';
      return m;
    }
    if (!appState.projectsLoaded) return { ...m, status: 'loading' };
    const rows = buildGoals(appState.projects);
    m.rows = rows.map((g) => ({ key: g.id, title: g.title, sub: g.sub, pct: g.pct, trail: g.status === 'building' ? 'Building' : g.status === 'attention' ? 'Needs you' : '', trailKind: g.status === 'attention' ? 'need' : 'run', open: openProject(g.project) }));
    m.pill = `${rows.length} active`; m.pillKind = 'plan';
    m.empty = 'No project has a plan in progress.';
    m.foot = [{ label: 'Open Projects', onclick: () => setPage('projects') }];
    return m;
  }

  // Money Matters is a separate app. It is linked here, not read: no figures cross over to this card.
  function moneyModel(base) {
    const m = { ...base, title: 'Money Matters', accent: 'var(--mood-2)', dot: '', status: 'ready' };
    const ui = uiConfig();
    if (ui.status === 'error') return { ...m, status: 'error', error: ui.error };
    if (ui.status !== 'ready') return { ...m, status: 'loading' };
    const linked = Boolean(ui.data?.moneyMattersUrl);
    const svc = (state.lab.data?.services || []).find((x) => x.id === 'money');
    if (!linked && !svc) {
      m.pill = 'No source';
      m.empty = 'No money source is set up on this Neon.';
      return m;
    }
    m.pill = svc ? (svc.ok ? 'Reachable' : 'Unreachable') : 'Linked';
    m.empty = `${linked ? 'Money Matters is linked' : 'The money source is configured'}${svc ? ` and is ${svc.ok ? 'answering' : 'not answering'}` : ''}, but its figures are not shown on this page.`;
    if (linked) {
      m.foot = [{ label: 'Open Money Matters', onclick: () => { appState.activeWorkbench = 'money'; setPage('workbench'); } }];
    }
    return m;
  }

  function modelOf(id) {
    const base = { id, rows: [], meters: [], note: '', foot: [], empty: '' };
    if (id === 'needs') {
      const failed = state.ops.status === 'error' && state.memory.status === 'error';
      return { ...base, title: 'Needs you', accent: 'var(--need)', dot: 'need', status: failed ? 'error' : 'loading', error: state.ops.error };
    }
    if (id === 'lab') {
      const gate = gateOf(state.lab);
      const m = { ...base, title: 'Home Lab', accent: 'var(--mood-1)', dot: 'run', ...(gate || { status: 'ready' }) };
      if (gate) return m;
      const view = labView();
      m.meters = view.meters;
      m.pill = view.calm ? 'All nodes calm' : (view.attention.length ? `${view.attention.length} to check` : 'No readings');
      m.pillKind = view.attention.length ? 'need' : 'run';
      m.note = view.attention.length ? `Check: ${view.attention.join(', ')}.` : (view.meters.length ? '' : 'The lab route returned no readings.');
      return m;
    }
    if (id === 'goals') return goalsModel(base);
    if (id === 'money') return moneyModel(base);
    const gate = gateOf(state.feed);
    const titles = { today: 'Today', inflight: 'In flight', done: 'Recently shipped', goals: 'Goals', money: 'Money Matters' };
    const m = { ...base, title: titles[id], accent: id === 'inflight' ? 'var(--run)' : (id === 'done' || id === 'money' ? 'var(--mood-2)' : 'var(--plan)'), dot: id === 'inflight' ? 'run' : (id === 'today' || id === 'goals' ? 'plan' : ''), ...(gate || { status: 'ready' }) };
    if (gate) return m;
    const feed = state.feed.data || {};

    if (id === 'today') {
      const rows = buildToday({ upcoming: feed.upcoming, schedules: state.schedules.items });
      m.rows = rows.map((r) => ({ key: r.id, lead: r.when, title: r.title, sub: r.sub, detail: r.detail }));
      m.pill = `${rows.length} item${rows.length === 1 ? '' : 's'}`; m.pillKind = 'plan';
      m.empty = 'Nothing scheduled in the next 24 hours.';
      m.note = state.schedules.status === 'error' ? `Schedules did not load: ${state.schedules.error}` : '';
      m.foot = [{ label: 'Manage schedules', onclick: gotoSettings('schedules') }];
    } else if (id === 'inflight') {
      const rows = buildRunning(feed.running);
      m.rows = rows.map((r) => ({ key: r.id, title: r.title, sub: r.sub, trail: 'Running', trailKind: 'run', open: openProject(r.project) }));
      m.pill = `${rows.length} active`; m.pillKind = 'run';
      m.empty = 'No branch jobs are running.';
    } else if (id === 'done') {
      const done = feed.done || {};
      const cards = Array.isArray(done.cards) ? done.cards.filter((c) => c?.title) : [];
      m.rows = cards.slice(0, 6).map((c, i) => ({ key: `done:${i}`, title: c.title, sub: c.sub || c.detail || '', trail: 'Done', trailKind: 'run' }));
      m.pill = done.window?.label || 'Recently';
      m.empty = Number(done.total) > 0 ? `${done.total} branch job${done.total === 1 ? '' : 's'} merged or completed.` : 'Nothing has finished in this window.';
    }
    return m;
  }

  // ---------------------------------------------------------------- renderers
  const emptyBlock = (ctx, m) => {
    const { h } = ctx;
    if (m.status === 'loading') return h('div', { class: 'u-empty-state' }, h('p', { text: 'Loading…' }));
    return h('div', { class: 'u-empty-state' },
      h('p', { text: `Could not load this card${m.error ? `: ${m.error}` : '.'}` }),
      h('button', { class: 'u-btn sm', type: 'button', text: 'Try again', onclick: retry }));
  };

  function renderMeters(ctx, m) {
    const { h } = ctx;
    const selected = m.meters.find((x) => x.id === appState.activeLabMeter);
    return [
      h('div', { class: 'lab-meters' }, m.meters.map((x) => h('div', {
        class: `meter-box ${selected?.id === x.id ? 'on' : ''}`.trim(), style: { cursor: 'pointer' },
        onclick: () => { appState.activeLabMeter = selected?.id === x.id ? null : x.id; renderApp(); },
      },
      h('div', { class: 'meter-top' }, h('span', { style: { color: 'var(--muted)' }, text: x.name }), h('b', { text: x.val })),
      h('div', { class: 'meter-track' }, h('i', { style: { width: `${x.pct}%` } }))))),
      selected ? h('div', { class: 'u-row-expand' }, h('p', { text: selected.detail }),
        h('button', { class: 'u-btn sm', type: 'button', text: 'Open in Settings', onclick: gotoSettings(selected.settings || 'engines') })) : null,
    ];
  }

  function renderRows(ctx, m, { phone }) {
    const { h, toggleRowExpanded } = ctx;
    const rowCls = phone ? 'mob-clean-row' : 'u-row';
    return m.rows.map((r) => {
      const ek = `home:${m.id}:${r.key}`;
      const open = Boolean(appState.expandedRows[ek]);
      const click = r.open || (r.detail ? () => { toggleRowExpanded(ek); renderApp(); } : null);
      return h('div', { class: `u-row-wrap ${open ? 'open' : ''}`.trim() },
        h('div', { class: `${rowCls} ${click ? 'clickable' : ''}`.trim(), onclick: click },
          r.lead ? h('span', { class: 'u-pill', text: r.lead }) : null,
          h('div', { class: phone ? 'mob-clean-row-main' : 'u-row-main' },
            h('div', { class: phone ? 'mob-clean-row-title' : 'u-row-title', text: r.title }),
            r.sub ? h('div', { class: phone ? 'mob-clean-row-sub' : 'u-row-sub', text: r.sub }) : null,
            r.pct != null ? h('div', { class: 'meter-track' }, h('i', { style: { width: `${r.pct}%` } })) : null),
          r.trail ? h('span', { class: `u-pill ${r.trailKind || ''}`.trim(), text: r.trail }) : null,
          r.detail ? h('span', { class: 'u-row-chev', text: open ? '▴' : '▾' }) : null),
        open && r.detail ? h('div', { class: 'u-row-expand' }, h('p', { text: r.detail })) : null);
    });
  }

  function renderBody(ctx, m, opts) {
    const { h } = ctx;
    if (m.status !== 'ready') return [emptyBlock(ctx, m)];
    const out = [];
    if (m.meters.length) out.push(...renderMeters(ctx, m));
    if (m.rows.length) out.push(h('div', opts.phone ? { class: 'mob-list-clean' } : null, renderRows(ctx, m, opts)));
    if (!m.rows.length && !m.meters.length) out.push(h('div', { class: 'u-empty-state' }, h('p', { text: m.empty || 'Nothing to show.' })));
    if (m.note) out.push(h('div', { class: opts.phone ? 'mob-spot-sub' : 'u-row-sub', text: m.note }));
    for (const f of m.foot) out.push(h('button', { class: 'u-btn sm', type: 'button', text: f.label, onclick: f.onclick }));
    return out;
  }

  function renderCard(ctx, m) {
    const { h, cardAttrs, makeCardHead } = ctx;
    const pill = m.status === 'loading' ? 'Loading' : (m.status === 'error' ? 'Not loaded' : m.pill);
    return h('section', cardAttrs(m.id, m.accent, m.id === 'lab' ? 'home-lab-bar' : ''),
      makeCardHead({ cardId: m.id, dotKind: m.dot || null, dotColor: m.dot ? null : m.accent, title: m.title, pillText: pill, pillKind: m.status === 'error' ? 'need' : (m.pillKind || '') }),
      h('div', { class: 'u-card-body' }, renderBody(ctx, m, { phone: false })));
  }

  function renderSpot(ctx, m) {
    const { h } = ctx;
    const pill = m.status === 'loading' ? 'Loading' : (m.status === 'error' ? 'Not loaded' : m.pill);
    return h('section', { class: 'mob-spot-card', 'data-mob-home-panel': m.id },
      h('div', { class: 'mob-spot-kicker' }, h('span', { text: m.title }), pill ? h('span', { class: `u-pill ${m.status === 'error' ? 'need' : (m.pillKind || '')}`.trim(), text: pill }) : null),
      renderBody(ctx, m, { phone: true }));
  }

  /** Desktop card for the five feed cards and Lab. Needs you keeps the mockup layout once its data has loaded. */
  function buildCard(ctx, id) {
    return renderCard(ctx, modelOf(id));
  }

  /** Phone tab for everything except the Needs list itself. */
  function buildSpot(ctx, tabId) {
    return renderSpot(ctx, modelOf(tabId === 'now' ? 'needs' : tabId));
  }

  /** What the phone's "Now" tab shows when nothing is waiting: the live line, not the demo copy. */
  function buildNowClear(ctx) {
    const { h } = ctx;
    const running = buildRunning(state.feed.data?.running).length;
    const lab = labView();
    return h('section', { class: 'mob-spot-card' },
      h('div', { class: 'mob-spot-kicker' }, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px' } }, h('span', { class: 'u-dot run' }), h('span', { text: 'All clear' })), h('span', { class: 'u-pill run', text: 'Calm' })),
      h('h2', { class: 'mob-spot-title', text: 'Nothing waiting on your approval' }),
      needsNote() ? h('p', { class: 'mob-spot-sub', text: needsNote() }) : null,
      h('p', { class: 'mob-spot-sub', text: state.feed.status === 'ready' ? `${running === 0 ? 'No branch jobs are running' : `${running} branch job${running === 1 ? ' is' : 's are'} running`}${lab ? (lab.calm ? '. The lab is calm.' : lab.attention.length ? `. The lab needs a look: ${lab.attention.join(', ')}.` : '.') : '.'}` : '' }),
      h('div', { class: 'mob-spot-actions' }, h('button', { class: 'u-btn pri', type: 'button', text: 'Open Projects', onclick: () => setPage('projects') })));
  }

  function summary(pendingCount) {
    return summaryLine({
      needsReady: needsReady(),
      needsPartial: Boolean(needsNote()),
      needs: pendingCount,
      runningReady: state.feed.status === 'ready',
      running: buildRunning(state.feed.data?.running).length,
      lab: labView(),
    });
  }

  /** The spoken line under Neon on the phone's Home. It states loaded facts and has no action that decides anything. */
  function cue(tab) {
    const pending = (appState.needs || []).filter((n) => !n.done);
    const go = (t) => () => { appState.mobileHomeTab = t; renderApp(); };
    if (tab === 'now') {
      if (!needsReady()) return { text: state.ops.status === 'error' && state.memory.status === 'error' ? 'I could not load your approvals just now.' : 'Checking what is waiting on you.' };
      if (pending.length) return { text: pending.length === 1 ? `One item waiting on you: ${pending[0].title}.` : `${pending.length} items are waiting on you.` };
      return { text: 'Nothing is waiting on you.', actionLabel: 'Show In flight', onAction: go('inflight') };
    }
    if (state.feed.status !== 'ready' && tab !== 'lab') return { text: state.feed.status === 'error' ? 'I could not load this just now.' : 'Loading this now.' };
    if (tab === 'today') {
      const n = buildToday({ upcoming: state.feed.data?.upcoming, schedules: state.schedules.items }).length;
      return { text: n ? `${n} item${n === 1 ? '' : 's'} on today's slate.` : 'Nothing is scheduled in the next day.', actionLabel: 'Schedules', onAction: gotoSettings('schedules') };
    }
    if (tab === 'inflight') {
      const rows = buildRunning(state.feed.data?.running);
      return { text: rows.length ? `${rows.length} branch job${rows.length === 1 ? ' is' : 's are'} running: ${rows.map((r) => r.title).join(', ')}.` : 'No branch jobs are running.', actionLabel: 'Projects', onAction: () => setPage('projects') };
    }
    if (tab === 'lab') {
      const v = labView();
      if (!v) return { text: state.lab.status === 'error' ? 'I could not read the lab just now.' : 'Reading the lab now.' };
      return { text: v.calm ? 'The lab is calm.' : v.attention.length ? `Worth a look: ${v.attention.join(', ')}.` : 'The lab returned no readings.', actionLabel: 'Back to Now', onAction: go('now') };
    }
    return { text: modelOf(tab).empty || 'Nothing to report.' };
  }

  return { boot, onRender, prefetch, needsNote, onJobEvent, buildCard, buildSpot, buildNowClear, summary, cue, decide, retry, refresh, needsReady, state };
}
