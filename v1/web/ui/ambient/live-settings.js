// Live adapter for the Ambient Settings page (Phase 3).
//
// Reads and writes the same routes the classic Settings drawer uses:
//   engines   /api/engines (+ PATCH :id, PUT local, POST local-test, POST scan)
//   devices   /api/devices, /api/phone/status, /api/downloads, POST /api/devices/pair, POST /api/phone/pair
//   memory    /api/memory/health, /pending, /approve, /reject, /file-all
//   mcps      /api/mcps (read only)
//   tokens    /api/tokens (write only: values are never read back)
//   schedules /api/schedules (+ run, PATCH, DELETE)
//   soul      /api/soul
//
// A tab that cannot load says so. It never falls back to the sample data in the mockup.

import { dataFingerprint, sameData } from './live-quiet.js';

const POLL_MS = 30_000;
const CONFIRM_MS = 5_000;
const REVISIT_MS = 10_000; // a tab shown again after this long refreshes quietly
const TOKEN_NAME_RE = /^[A-Za-z0-9_-]{1,49}$/;
// Engine cooldowns count down in milliseconds, so they differ between every sample even when nothing happened;
// dropped from the silent-reload fingerprint. Turn counters and quota state only move when something real
// happens, so they stay. Git ages ("25 minutes ago") are stripped by dataFingerprint itself.
const SETTINGS_NOISE_KEYS = ['ts', 'loadAvg', 'uptimeHours', 'memUsedGb', 'vramUsedGb', 'busyPct', 'tempC', 'cooldownRemainingMs'];
const SECTION_IDS = ['engines', 'devices', 'memory', 'mcps', 'tokens', 'schedules', 'soul'];
const SECTION_LABELS = {
  engines: 'engines', devices: 'devices', memory: 'the memory inbox', mcps: 'MCP servers',
  tokens: 'tokens', schedules: 'schedules', soul: 'the soul text',
};

// ---------------------------------------------------------------- pure helpers (exported for tests)
/** "3 h 20 min" until a future ISO time; '' when the time is unknown or already past. */
export function untilText(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t) || t <= now) return '';
  const min = Math.max(1, Math.round((t - now) / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 10 && min % 60) return `${h} h ${min % 60} min`;
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

/**
 * What Auto routing currently thinks of one engine, in words: { text, tone } or null for a local engine.
 * Built from the engine's /api/engines entry and its row in `router` (cooldown + quota reading).
 */
export function engineQuotaLine(engine, routerEntry, now = Date.now()) {
  if (!engine || engine.tier === 'local') return null;
  const r = routerEntry || {};
  const wait = r.cooldownRemainingMs > 0 ? untilText(new Date(now + r.cooldownRemainingMs).toISOString(), now) || 'a moment' : '';
  if (wait) {
    return { text: `Paused after hitting a limit, back in ${wait}. Auto routing skips it until then.`, short: `paused, back in ${wait}`, tone: 'need' };
  }
  const q = r.quota;
  if (!q || !q.known) return { text: 'Usage not reported, so Auto routing assumes about half is spent.', short: '', tone: '' };
  const w = q.worstWindow || {};
  const pct = Math.round(q.spentPct);
  const resets = untilText(w.resetsAt, now);
  const what = `${w.label || 'Plan'} window ${pct}% used${resets ? `, resets in ${resets}` : ''}`;
  const short = `${w.label || 'plan'} ${pct}% used`;
  if (q.exhausted) return { text: `${what}. Auto routing skips it until it resets.`, short: `${short}, Auto skips it`, tone: 'need' };
  if (q.hot) return { text: `${what}. Auto routing prefers another engine while this is high.`, short: `${short}, Auto avoids it`, tone: 'need' };
  return { text: what, short, tone: '' };
}

export function relativeTime(iso, now = Date.now()) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

export function isValidTokenName(name) {
  return TOKEN_NAME_RE.test(String(name || '').trim());
}

export function clampEveryMin(value, fallback = 360) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(10080, Math.max(5, Math.round(n)));
}

// Which projects map this token into their environment. Names only; the values never reach the browser.
export function tokenUsage(projects, tokenName) {
  const want = String(tokenName || '').toLowerCase();
  const out = [];
  for (const p of projects || []) {
    for (const [envName, tokName] of Object.entries(p?.env || {})) {
      if (String(tokName || '').toLowerCase() === want) out.push({ project: p.name || p.id, env: envName });
    }
  }
  return out;
}

// The first message of the rotate walkthrough. It carries the token's name and age, never its value.
export function buildRotatePrompt({ name, updatedAt = '', usedBy = [] }) {
  const age = relativeTime(updatedAt);
  const lines = [
    `I want to rotate the token that Neon stores under the name "${name}".${age ? ` It was last written ${age}.` : ''}`,
  ];
  if (usedBy.length) {
    lines.push(`Projects that map it into their environment: ${usedBy.map((u) => `${u.project} (${u.env})`).join(', ')}.`);
  }
  lines.push(
    'Walk me through the rotation one step at a time and wait for me after each step: where to create the new token at the provider and which scopes it needs, where the old one is used, how to store the new one in Neon (Settings, Tokens, Rotate, paste into the write-only field), how to update any other place that holds it, and how to revoke the old one.',
    'Rules: never ask me to paste the token value into this chat, and never print one. If a shell command has to handle the secret, have it read the value silently (for example read -rs VAR) so nothing is echoed or kept in shell history. Keep each reply short.',
  );
  return lines.join('\n');
}

function formatStamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function versionChip(version, neonVersion) {
  if (!version) return { text: 'version unknown', kind: 'need' };
  if (!neonVersion || version === neonVersion) return { text: `v${version}`, kind: 'run' };
  const older = String(version).localeCompare(String(neonVersion), undefined, { numeric: true }) < 0;
  return { text: `v${version} · ${older ? 'older' : 'newer'} than Neon`, kind: 'need' };
}

// ---------------------------------------------------------------- adapter
export function createSettingsAdapter(deps) {
  const { appState, api, handleError, pushToast, scheduleRender, quietRender = scheduleRender, startLocalChat } = deps;

  const sections = Object.fromEntries(SECTION_IDS.map((id) => [id, { status: 'idle', data: null, error: '', stale: '', loading: false, loadedAt: 0 }]));
  const wanted = new Set();
  const busy = new Set();
  const customModel = new Set();
  // Form drafts live here, not in the DOM (the page re-renders while you type) and not in appState.
  // The secrets map holds token values that are being typed; nothing else reads it.
  const drafts = {};
  const secrets = {};
  const ui = { armedKey: '', armTimer: null, pairing: null, localMsg: null, memoryNote: '', rotate: '' };
  let pollTimer = null;

  /** Fingerprint of a section as rendered, without the telemetry that drifts between samples. */
  const settingsSig = (sec) => dataFingerprint(
    { data: sec.data, status: sec.status, error: sec.error, stale: sec.stale },
    SETTINGS_NOISE_KEYS,
  );

  // ---------------------------------------------------------------- loading
  const loaders = {
    engines: () => api('/api/engines?models=1'),
    devices: async () => {
      const [dev, phone, downloads] = await Promise.all([
        api('/api/devices'),
        api('/api/phone/status').catch(() => null),
        api('/api/downloads').catch(() => null),
      ]);
      return { ...dev, phone, downloads };
    },
    memory: async () => {
      const [health, pend] = await Promise.all([
        api('/api/memory/health'),
        api('/api/memory/pending').then((r) => ({ items: r?.data?.items || r?.data?.pending || [], error: '' })).catch((e) => ({ items: [], error: e?.message || 'unavailable' })),
      ]);
      return { health, pending: pend };
    },
    mcps: () => api('/api/mcps'),
    tokens: async () => {
      const [tok, proj] = await Promise.all([api('/api/tokens'), api('/api/projects').catch(() => ({ projects: [] }))]);
      return { tokens: tok.tokens || [], projects: proj.projects || [] };
    },
    schedules: () => api('/api/schedules'),
    soul: () => api('/api/soul'),
  };

  async function load(id, { silent = false, prefetch = false } = {}) {
    const sec = sections[id];
    if (!sec || sec.loading) return;
    sec.loading = true;
    if (!silent && sec.status !== 'ready') sec.status = 'loading';
    // A silent (background) reload only redraws when the data actually changed, and then waits for a pause in typing.
    const before = silent ? settingsSig(sec) : null;
    try {
      sec.data = await loaders[id]();
      sec.status = 'ready';
      sec.error = '';
      sec.stale = '';
      sec.loadedAt = Date.now();
      afterLoad(id);
    } catch (err) {
      if (err?.status === 401) handleError(err, `Could not load ${SECTION_LABELS[id]}`);
      if (sec.status === 'ready') sec.stale = err?.message || 'unavailable';
      else { sec.status = 'error'; sec.error = err?.message || 'unavailable'; }
    } finally {
      sec.loading = false;
      if (prefetch) {
        // A head start from the Settings tab: draw only if the person has arrived by now.
        if (appState.page === 'settings') scheduleRender();
      } else if (!silent || !sameData(before, settingsSig(sec))) {
        (silent ? quietRender : scheduleRender)();
      }
    }
  }

  // The command palette searches the inbox, so it gets the real notes, not the sample ones.
  function afterLoad(id) {
    if (id !== 'memory' || !appState.settingsData) return;
    appState.settingsData.memoryInbox = (sections.memory.data?.pending?.items || []).map((m) => ({
      id: m.id, title: m.title || m.id, wing: m.wing || '', room: m.room || '', snippet: m.scope || '', status: 'pending',
    }));
  }

  function retry(id) {
    sections[id].status = 'idle';
    load(id);
    scheduleRender();
  }

  async function act(key, fn, failText) {
    if (busy.has(key)) return undefined;
    busy.add(key);
    scheduleRender();
    try { return await fn(); } catch (err) { handleError(err, failText); return undefined; } finally { busy.delete(key); scheduleRender(); }
  }

  function arm(key) {
    ui.armedKey = key;
    clearTimeout(ui.armTimer);
    ui.armTimer = setTimeout(() => { ui.armedKey = ''; scheduleRender(); }, CONFIRM_MS);
    scheduleRender();
  }
  function disarm() {
    ui.armedKey = '';
    clearTimeout(ui.armTimer);
  }

  // ---------------------------------------------------------------- engines
  function patchEngine(id, patch) {
    return act(`eng:${id}`, async () => {
      await api(`/api/engines/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
      await load('engines', { silent: true });
    }, 'Could not change this engine');
  }

  function addLocalEngine() {
    const value = (key) => String(drafts[`worker.${key}`] || '').trim();
    if (!value('id') || !value('url') || !value('model')) {
      pushToast({ text: 'Enter an ID, endpoint URL and model for this worker.', kind: 'need', durationMs: 3000 });
      return;
    }
    return act('eng:add-local', async () => {
      await api('/api/engines', { method: 'POST', body: {
        id: value('id'), label: value('label') || value('id'), driver: 'opencode', bin: 'opencode', tier: 'local',
        baseUrl: value('url'), model: `local/${value('model').replace(/^local\//, '')}`,
        routing: { tasks: [], maxConcurrent: 1, privateAllowed: true },
      } });
      for (const key of ['id', 'label', 'url', 'model']) delete drafts[`worker.${key}`];
      await load('engines', { silent: true });
    }, 'Could not add local worker');
  }

  function setEngineModel(id, model) {
    customModel.delete(id);
    delete drafts[`eng.model.${id}`];
    return patchEngine(id, { model });
  }

  function scanEngines() {
    return act('eng:scan', async () => {
      await api('/api/engines/scan', { method: 'POST', body: { register: true } });
      await load('engines', { silent: true });
      pushToast({ text: 'Scanned the host for engine CLIs.', kind: 'run', durationMs: 2600 });
    }, 'Could not scan for engines');
  }

  function saveLocalModel(current) {
    const baseUrl = String(drafts['local.url'] ?? current?.baseUrl ?? '').trim();
    const model = String(drafts['local.model'] ?? current?.model ?? '').trim();
    if (!baseUrl) { pushToast({ text: 'Enter the local model URL first.', kind: 'need', durationMs: 2600 }); return undefined; }
    return act('eng:local-save', async () => {
      await api('/api/engines/local', { method: 'PUT', body: { baseUrl, model } });
      delete drafts['local.url'];
      delete drafts['local.model'];
      ui.localMsg = { ok: true, text: 'Saved.' };
      await load('engines', { silent: true });
    }, 'Could not save the local model');
  }

  function testLocalModel() {
    return act('eng:local-test', async () => {
      ui.localMsg = { ok: true, text: 'Testing…' };
      scheduleRender();
      const res = await api('/api/engines/local-test', { method: 'POST', body: {} });
      ui.localMsg = res.ok
        ? { ok: true, text: `Connected${(res.models || []).length ? ` · ${(res.models || []).slice(0, 4).join(', ')}` : ''}` }
        : { ok: false, text: `Not reachable: ${res.error || 'no answer'}` };
    }, 'Could not test the local model');
  }

  // ---------------------------------------------------------------- devices
  function pairPc() {
    const name = String(drafts['dev.name'] ?? 'my-pc').trim() || 'my-pc';
    return act('dev:pair-pc', async () => {
      const res = await api('/api/devices/pair', { method: 'POST', body: { name, platform: 'windows' } });
      ui.pairing = { kind: 'pc', name: res.name || name, code: res.code, at: Date.now(), ttlMin: 10 };
    }, 'Could not make a pairing code');
  }

  function pairPhone() {
    return act('dev:pair-phone', async () => {
      const res = await api('/api/phone/pair', { method: 'POST', body: { name: 'my-phone' } });
      const sent = typeof window.NeonApp?.pairGateway === 'function';
      if (sent) {
        const urls = [res.url, ...(res.fallback_urls || [])].filter(Boolean);
        window.NeonApp.pairGateway(JSON.stringify({ urls, code: res.code, name: res.name || 'my-phone' }));
      }
      ui.pairing = { kind: 'phone', name: res.name || 'my-phone', code: res.code, at: Date.now(), ttlMin: 5, sent, gateway: res.url || '' };
    }, 'Could not pair the phone');
  }

  // ---------------------------------------------------------------- memory
  function decideMemory(id, decision) {
    return act(`mem:${id}`, async () => {
      await api(`/api/memory/${decision}`, { method: 'POST', body: { id } });
      ui.memoryNote = '';
      await load('memory', { silent: true });
      pushToast({ text: decision === 'approve' ? 'Kept in memory.' : 'Dropped.', kind: 'run', durationMs: 2200 });
    }, decision === 'approve' ? 'Could not keep this note' : 'Could not drop this note');
  }

  function keepAllMemory(count) {
    return act('mem:all', async () => {
      try {
        const res = await api('/api/memory/file-all', { method: 'POST' });
        const data = res?.data || {};
        const left = data.left || [];
        ui.memoryNote = `Kept ${data.kept ?? 0} note(s).${left.length ? ` ${left.length} could not be kept: ${left.slice(0, 3).map((x) => `${x.title} (${x.reason})`).join('; ')}` : ''}`;
      } catch (err) {
        ui.memoryNote = `Keep all failed: ${err?.message || 'unknown error'}`;
      }
      await load('memory', { silent: true });
    }, `Could not keep ${count} notes`);
  }

  // ---------------------------------------------------------------- tokens
  function saveToken(nameRaw, value, { replaced = false } = {}) {
    const name = String(nameRaw || '').trim();
    if (!isValidTokenName(name)) {
      pushToast({ text: 'A token name is 1 to 49 letters, digits, hyphens or underscores.', kind: 'need', durationMs: 3200 });
      return undefined;
    }
    if (!value) {
      pushToast({ text: 'Paste the token value first.', kind: 'need', durationMs: 2400 });
      return undefined;
    }
    return act(`tok:save:${name}`, async () => {
      await api('/api/tokens', { method: 'POST', body: { name, value } });
      pushToast({ text: replaced ? `Replaced ${name}.` : `Saved ${name}.`, kind: 'run', durationMs: 2600 });
      await load('tokens', { silent: true });
      return true;
    }, 'Could not save the token');
  }

  async function addToken() {
    const name = String(drafts['tok.name'] || '').trim();
    const value = secrets['tok.value'] || '';
    const exists = (sections.tokens.data?.tokens || []).some((t) => t.name === name.toLowerCase());
    const ok = await saveToken(name, value, { replaced: exists });
    if (ok) { delete drafts['tok.name']; delete secrets['tok.value']; scheduleRender(); }
  }

  async function saveRotated(name) {
    const value = secrets[`rot.${name}`] || '';
    const ok = await saveToken(name, value, { replaced: true });
    if (ok) {
      delete secrets[`rot.${name}`];
      pushToast({ text: `${name} is updated here. Revoke the old one at the provider next.`, kind: 'info', durationMs: 5200 });
      scheduleRender();
    }
  }

  function deleteToken(name) {
    disarm();
    return act(`tok:del:${name}`, async () => {
      await api(`/api/tokens/${encodeURIComponent(name)}`, { method: 'DELETE' });
      if (ui.rotate === name) ui.rotate = '';
      pushToast({ text: `Deleted ${name}.`, kind: 'run', durationMs: 2400 });
      await load('tokens', { silent: true });
    }, 'Could not delete the token');
  }

  function openRotate(name) {
    ui.rotate = ui.rotate === name ? '' : name;
    scheduleRender();
  }

  function rotateChat(name) {
    const data = sections.tokens.data || {};
    const tok = (data.tokens || []).find((t) => t.name === name);
    const text = buildRotatePrompt({ name, updatedAt: tok?.updatedAt, usedBy: tokenUsage(data.projects, name) });
    return act(`tok:chat:${name}`, async () => {
      await startLocalChat(`Rotate ${name}`, text);
    }, 'Could not start the local chat');
  }

  function openTerminal() {
    window.open('/term/main/', '_blank', 'noopener');
  }

  // ---------------------------------------------------------------- schedules
  function addSchedule() {
    const name = String(drafts['sch.name'] || '').trim();
    const prompt = String(drafts['sch.prompt'] || '').trim();
    if (!name || !prompt) { pushToast({ text: 'A schedule needs a name and a prompt.', kind: 'need', durationMs: 2600 }); return undefined; }
    const everyMin = clampEveryMin(drafts['sch.min']);
    const engine = drafts['sch.engine'] || 'opencode';
    return act('sch:add', async () => {
      await api('/api/schedules', { method: 'POST', body: { name, prompt, everyMin, engine } });
      for (const k of ['sch.name', 'sch.prompt', 'sch.min', 'sch.engine']) delete drafts[k];
      pushToast({ text: `Added ${name}.`, kind: 'run', durationMs: 2400 });
      await load('schedules', { silent: true });
    }, 'Could not add the schedule');
  }

  function runSchedule(s) {
    return act(`sch:run:${s.id}`, async () => {
      await api(`/api/schedules/${encodeURIComponent(s.id)}/run`, { method: 'POST', body: {} });
      pushToast({ text: `Ran ${s.name}.`, kind: 'run', durationMs: 2400 });
      await load('schedules', { silent: true });
    }, 'Could not run the schedule');
  }

  function pauseSchedule(s) {
    return act(`sch:pause:${s.id}`, async () => {
      await api(`/api/schedules/${encodeURIComponent(s.id)}`, { method: 'PATCH', body: { paused: !s.paused } });
      await load('schedules', { silent: true });
    }, 'Could not change the schedule');
  }

  function deleteSchedule(s) {
    disarm();
    return act(`sch:del:${s.id}`, async () => {
      await api(`/api/schedules/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
      pushToast({ text: `Deleted ${s.name}.`, kind: 'run', durationMs: 2400 });
      await load('schedules', { silent: true });
    }, 'Could not delete the schedule');
  }

  // ---------------------------------------------------------------- soul
  function saveSoul() {
    const text = drafts.soul;
    if (text === undefined) { pushToast({ text: 'Nothing changed.', kind: 'info', durationMs: 1800 }); return undefined; }
    return act('soul:save', async () => {
      await api('/api/soul', { method: 'PUT', body: { soul: text } });
      if (sections.soul.data) sections.soul.data.soul = text;
      delete drafts.soul;
      pushToast({ text: 'Soul saved. It applies on the next turn.', kind: 'run', durationMs: 3000 });
    }, 'Could not save the soul text');
  }

  function revertSoul() {
    delete drafts.soul;
    scheduleRender();
  }

  // ---------------------------------------------------------------- views
  function makeViews(ctx) {
    const { h } = ctx;

    const pill = (text, kind = 'plan') => h('span', { class: `u-pill ${kind}`, text });
    const note = (text, cls = '') => h('p', { class: `live-note ${cls}`.trim(), text });
    const btn = (text, onclick, { cls = '', disabled = false, title = '', attrs = {} } = {}) =>
      h('button', { class: `u-btn sm ${cls}`.trim(), type: 'button', text, onclick, disabled: disabled || null, title: title || null, ...attrs });
    const card = (title, headRight, ...body) =>
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' }, h('strong', { text: title }), headRight || null),
        ...body);
    const row = ({ dot = '', title, sub = '', right = null, wrap = false }) =>
      h('div', { class: 'u-row' },
        dot ? h('span', { class: `u-dot ${dot}` }) : null,
        h('div', { class: 'u-row-main' },
          h('div', { class: `u-row-title${wrap ? ' live-wrap' : ''}`, text: title }),
          sub ? h('div', { class: `u-row-sub${wrap ? ' live-wrap' : ''}`, text: sub }) : null),
        right);
    const empty = (text) => h('div', { class: 'u-empty-state' }, h('p', { text }));

    function field({ key, type = 'text', placeholder = '', rows = 0, fallback = '', secret = false, label = '', attrs = {} }) {
      const store = secret ? secrets : drafts;
      const el = rows
        ? h('textarea', { class: 'beta-input live-textarea', rows, placeholder, 'data-keep': key, 'aria-label': label || placeholder, spellcheck: 'false', ...attrs })
        : h('input', {
            class: 'beta-input', type, placeholder, 'data-keep': key, 'aria-label': label || placeholder,
            autocomplete: secret ? 'new-password' : 'off',
            ...(secret ? { autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' } : {}),
            ...attrs,
          });
      el.value = store[key] !== undefined ? store[key] : fallback;
      el.addEventListener('input', () => { store[key] = el.value; });
      return el;
    }

    function select(key, options, fallback) {
      const el = h('select', { class: 'beta-input sm live-select', 'data-keep': key, 'aria-label': key },
        options.map((o) => h('option', { value: o.value, text: o.label })));
      el.value = drafts[key] !== undefined ? drafts[key] : fallback;
      el.addEventListener('change', () => { drafts[key] = el.value; });
      return el;
    }

    function confirmBtn(key, label, armedLabel, onConfirm, cls = '') {
      const armed = ui.armedKey === key;
      return btn(armed ? armedLabel : label, () => { if (armed) { disarm(); onConfirm(); } else arm(key); }, { cls: armed ? 'need' : cls });
    }

    // One shell for every tab: loading, error and ready.
    function shell(id, render) {
      const sec = sections[id];
      wanted.add(id);
      if (sec.status === 'error') {
        return h('div', { class: 'settings-pane-stack' },
          card(`Could not load ${SECTION_LABELS[id]}`, pill('Offline', 'need'),
            note(sec.error || 'No answer from Neon.', 'err'),
            h('div', { class: 'live-set-controls' }, btn('Try again', () => retry(id), { cls: 'pri' }))));
      }
      if (sec.status !== 'ready') {
        return h('div', { class: 'settings-pane-stack' }, card('Loading…', null, note(`Reading ${SECTION_LABELS[id]} from Neon.`)));
      }
      const stack = render(sec.data);
      if (sec.stale) stack.append(note(`Could not refresh just now: ${sec.stale}. Showing the last result.`, 'err'));
      return stack;
    }

    // -------------------------------------------------------------- engines
    function enginesTab() {
      return shell('engines', (data) => {
        const { engines = [], router = [], localModel = null, modelsByEngine = {} } = data;
        const turns = new Map(router.map((r) => [r.id, r.turnsUsed || 0]));
        const routerById = new Map(router.map((r) => [r.id, r]));
        const readyCount = engines.filter((e) => e.enabled !== false && e.status?.ready).length;

        const engineBlock = (e) => {
          const st = e.status || {};
          const on = e.enabled !== false;
          const auto = e.autoApprove !== false;
          const opts = Array.isArray(modelsByEngine[e.id]) ? modelsByEngine[e.id] : [];
          const cur = e.model || '';
          const selOptions = [
            { value: '', label: 'CLI default model' },
            ...opts.map((o) => ({ value: o.id, label: o.label || o.id })),
            ...(cur && !opts.some((o) => o.id === cur) ? [{ value: cur, label: cur }] : []),
            { value: '__custom__', label: 'Custom…' },
          ];
          const sel = h('select', { class: 'beta-input sm live-select', 'data-keep': `eng.sel.${e.id}`, 'aria-label': `Default model for ${e.label}` },
            selOptions.map((o) => h('option', { value: o.value, text: o.label })));
          sel.value = customModel.has(e.id) ? '__custom__' : cur;
          sel.addEventListener('change', () => {
            if (sel.value === '__custom__') { customModel.add(e.id); drafts[`eng.model.${e.id}`] = cur; scheduleRender(); return; }
            setEngineModel(e.id, sel.value);
          });
          const badge = !on ? pill('Off', 'paused') : st.ready ? pill('Ready', 'run') : pill('Check', 'need');
          const working = busy.has(`eng:${e.id}`);
          return h('div', { class: 'live-set-block' },
            row({
              dot: on && st.ready ? 'run' : 'plan',
              title: e.label || e.id,
              sub: [e.id, e.tier, st.version || st.bin || e.bin, `${turns.get(e.id) || 0} turns`].filter(Boolean).join(' · '),
              right: badge,
            }),
            (() => {
              const q = on ? engineQuotaLine(e, routerById.get(e.id)) : null;
              return q ? note(q.text, q.tone === 'need' ? 'err' : '') : null;
            })(),
            e.tier === 'local' ? h('div', { class: 'live-set-controls' },
              field({ key: `eng.url.${e.id}`, fallback: e.baseUrl || '', placeholder: 'OpenAI-compatible endpoint URL', label: `Endpoint for ${e.label}` }),
              btn('Save endpoint', () => patchEngine(e.id, { baseUrl: String(drafts[`eng.url.${e.id}`] ?? e.baseUrl ?? '').trim() }), { disabled: working }),
              ...['code', 'text'].map((task) => btn(`${task === 'code' ? 'Code work' : 'Text work'}${e.routing?.tasks?.includes(task) ? ' ✓' : ''}`, () => {
                const tasks = new Set(e.routing?.tasks || []);
                tasks.has(task) ? tasks.delete(task) : tasks.add(task);
                patchEngine(e.id, { routing: { ...e.routing, tasks: [...tasks] } });
              }, { disabled: working, cls: e.routing?.tasks?.includes(task) ? 'pri' : '' })),
            ) : null,
            h('div', { class: 'live-set-controls' },
              btn(on ? 'Enabled' : 'Disabled', () => patchEngine(e.id, { enabled: !on }), { cls: on ? 'pri' : '', disabled: working }),
              btn(auto ? 'Approve for me: on' : 'Approve for me: off', () => patchEngine(e.id, { autoApprove: !auto }), {
                cls: auto ? 'pri' : '', disabled: working,
                title: "Runs this engine's CLI with its skip-permissions flag so tool calls are never held for a tap. Applies to the next run.",
              }),
              sel,
              customModel.has(e.id)
                ? [
                    field({ key: `eng.model.${e.id}`, placeholder: 'custom model id', fallback: cur, label: `Custom model for ${e.label}`, attrs: { style: { maxWidth: '200px' } } }),
                    btn('Set', () => setEngineModel(e.id, String(drafts[`eng.model.${e.id}`] || '').trim()), { cls: 'pri', disabled: working }),
                  ]
                : null),
          );
        };

        return h('div', { class: 'settings-pane-stack' },
          card('Engines', pill(`${readyCount} of ${engines.length} ready`, readyCount ? 'run' : 'need'),
            engines.length ? engines.map(engineBlock) : empty('No engines are registered yet.'),
            h('div', { class: 'live-set-controls' },
              btn(busy.has('eng:scan') ? 'Scanning…' : 'Scan host CLIs', scanEngines, { cls: 'pri', disabled: busy.has('eng:scan') }),
              note('The local model takes grunt work and voice first. Frontier engines take deep work. Auto routing skips an engine whose plan is used up, and switches to another one if it hits a limit mid-turn.'))),
          card('Add local OpenCode worker', null,
            note('Register each computer separately with their own endpoint and model. Auto prefers free workers, then task fit and current load. A plan can pin either worker.'),
            h('div', { class: 'live-form' },
              field({ key: 'worker.id', label: 'Worker ID', placeholder: 'For example desktop-gpu' }),
              field({ key: 'worker.label', label: 'Worker name', placeholder: 'Desktop GPU or GPU server' }),
              field({ key: 'worker.url', label: 'Worker endpoint', placeholder: 'http://host:port/v1' }),
              field({ key: 'worker.model', label: 'Worker model', placeholder: 'Model ID served by this endpoint' }),
              btn('Add worker', addLocalEngine, { cls: 'pri', disabled: busy.has('eng:add-local') }))),
          card('Local model', ui.localMsg ? pill(ui.localMsg.ok ? 'OK' : 'Error', ui.localMsg.ok ? 'run' : 'need') : null,
            note('Any OpenAI-compatible endpoint.'),
            h('div', { class: 'live-form' },
              field({ key: 'local.url', placeholder: 'Base URL, for example http://127.0.0.1:11434/v1', fallback: localModel?.baseUrl || '', label: 'Local model base URL' }),
              field({ key: 'local.model', placeholder: 'Model name', fallback: localModel?.model || '', label: 'Local model name' }),
              h('div', { class: 'live-set-controls' },
                btn(busy.has('eng:local-save') ? 'Saving…' : 'Save', () => saveLocalModel(localModel), { cls: 'pri', disabled: busy.has('eng:local-save') }),
                btn(busy.has('eng:local-test') ? 'Testing…' : 'Test connection', testLocalModel, { disabled: busy.has('eng:local-test') }),
                ui.localMsg ? note(ui.localMsg.text, ui.localMsg.ok ? '' : 'err') : null))),
        );
      });
    }

    // -------------------------------------------------------------- devices
    function pairingBox() {
      const p = ui.pairing;
      if (!p) return null;
      const left = Math.round(p.ttlMin - (Date.now() - p.at) / 60000);
      const expired = left <= 0;
      return h('div', { class: 'pairing-code-box' },
        h('div', null,
          h('div', { class: 'pairing-label', text: p.kind === 'pc' ? `Pairing code for ${p.name}` : 'Phone pairing code' }),
          h('div', { class: 'pairing-code', text: p.code || '' }),
          h('div', { class: 'u-row-sub live-wrap', text: expired
            ? 'This code has expired. Make a new one.'
            : p.kind === 'pc'
              ? `Enter it in the Neon tray app on the PC, server ${location.origin}. About ${left} min left.`
              : p.sent
                ? 'Sent to the Neon app on this phone.'
                : `Enter it in the Neon phone app${p.gateway ? `, gateway ${p.gateway}` : ''}. About ${left} min left.` })),
        btn('Hide', () => { ui.pairing = null; scheduleRender(); }));
    }

    function devicesTab() {
      return shell('devices', (data) => {
        const { devices = [], neonVersion = '', maintenanceUrl = '', phone = null, downloads = null } = data;
        const online = devices.filter((d) => d.online).length;
        const fmtSize = (b) => (b ? `${(b / (1024 * 1024)).toFixed(1)} MB` : '');
        const dl = (label, info, href, fileLabel) => info?.available
          ? row({
              title: label,
              sub: `${fmtSize(info.size)}${info.builtAt ? ` · updated ${new Date(info.builtAt).toLocaleDateString()}` : ''}`,
              right: h('a', { class: 'u-btn sm pri', href, download: '', text: fileLabel }),
            })
          : null;
        const phones = phone?.phones || [];
        const apkRow = dl('Android app', downloads?.phone, '/downloads/neon-phone.apk', 'Download APK');
        const pcRow = dl('Windows installer', downloads?.pc, '/downloads/neon-pc-setup.exe', 'Download EXE');
        // The server counts any answer below 500 as ok, so say so plainly when there is no token to log in with.
        const gwText = !phone?.ok ? 'Gateway offline' : phone.hasNeonToken === false ? 'Gateway reachable, no token' : 'Gateway connected';
        const gwChip = phone?.gatewayVersion ? versionChip(phone.gatewayVersion, neonVersion) : null;
        return h('div', { class: 'settings-pane-stack' },
          card('Paired computers', pill(`${online} of ${devices.length} online`, online ? 'run' : 'plan'),
            neonVersion ? note(`Neon is running v${neonVersion}.`) : null,
            devices.length
              ? devices.map((d) => {
                  const v = versionChip(d.meta?.version, neonVersion);
                  return row({
                    dot: d.online ? 'run' : 'plan',
                    title: d.id,
                    sub: [d.platform, d.hostname, d.presence?.app].filter(Boolean).join(' · '),
                    right: h('div', { class: 'live-set-controls tight' }, pill(v.text, v.kind), pill(d.online ? 'Online' : 'Offline', d.online ? 'run' : 'plan')),
                  });
                })
              : empty('No PC is paired yet. Make a code below and enter it in the Neon tray app.')),
          card('Phone', pill(gwText, phone?.ok && phone.hasNeonToken !== false ? 'run' : 'plan'),
            phone
              ? [
                  !phone.ok && phone.error ? note(`The gateway did not answer: ${phone.error}`, 'err') : null,
                  ...(phones.length
                    ? phones.map((p) => {
                        const v = versionChip(p.version, neonVersion);
                        return row({ dot: 'run', title: p.name || 'Phone', right: pill(v.text, v.kind) });
                      })
                    : [note('No phone is connected right now, so its version is not known.')]),
                  gwChip ? row({ title: 'Phone gateway', right: pill(gwChip.text, gwChip.kind) }) : null,
                ]
              : note('The phone gateway did not answer.', 'err')),
          card('Pair a device', null,
            h('div', { class: 'live-form' },
              field({ key: 'dev.name', placeholder: 'PC name', fallback: 'my-pc', label: 'PC node name' }),
              h('div', { class: 'live-set-controls' },
                btn(busy.has('dev:pair-pc') ? 'Making a code…' : 'Pair Windows PC', pairPc, { cls: 'pri', disabled: busy.has('dev:pair-pc') }),
                btn(busy.has('dev:pair-phone') ? 'Making a code…' : 'Pair phone', pairPhone, { disabled: busy.has('dev:pair-phone') }))),
            pairingBox()),
          apkRow || pcRow ? card('App downloads', null, apkRow, pcRow) : null,
          maintenanceUrl
            ? card('Emergency fallback', null,
                row({ title: 'Maintenance channel', sub: 'A separate fallback container', right: h('a', { class: 'u-btn sm', href: maintenanceUrl, target: '_blank', rel: 'noopener', text: 'Open' }) }))
            : null);
      });
    }

    // -------------------------------------------------------------- memory
    function memoryTab() {
      return shell('memory', (data) => {
        const { health = {}, pending = { items: [], error: '' } } = data;
        const items = pending.items || [];
        const healthRow = (label, sub, st) => row({
          dot: st?.ok ? 'run' : 'plan', title: label, sub: st?.url || sub, right: pill(st?.ok ? 'Connected' : 'Offline', st?.ok ? 'run' : 'need'),
        });
        return h('div', { class: 'settings-pane-stack' },
          card('Memory services', null,
            healthRow('memq', 'Takes proposals', health.memq),
            healthRow('qmd', 'Vault search', health.qmd)),
          card(pending.error ? 'Inbox' : `Inbox (${items.length} waiting)`,
            items.length > 1
              ? confirmBtn('mem:all', `Keep all ${items.length}`, `Keep all ${items.length}? Tap again`, () => keepAllMemory(items.length), 'pri')
              : null,
            ui.memoryNote ? note(ui.memoryNote) : null,
            pending.error ? note(`Could not read the inbox: ${pending.error}`, 'err') : null,
            !pending.error && !items.length ? empty('Nothing waiting. Every proposed note has been reviewed.') : null,
            items.map((m) => row({
              title: m.title || m.id,
              sub: [m.scope, [m.wing, m.room].filter(Boolean).join('/')].filter(Boolean).join(' · '),
              wrap: true,
              right: h('div', { class: 'live-set-controls tight' },
                btn('Keep', () => decideMemory(m.id, 'approve'), { cls: 'pri', disabled: busy.has(`mem:${m.id}`) || busy.has('mem:all') }),
                btn('Drop', () => decideMemory(m.id, 'reject'), { disabled: busy.has(`mem:${m.id}`) || busy.has('mem:all') })),
            }))),
        );
      });
    }

    // -------------------------------------------------------------- mcps
    function mcpsTab() {
      return shell('mcps', (data) => {
        const servers = data.servers || [];
        return h('div', { class: 'settings-pane-stack' },
          card('MCP servers', pill(`${servers.length} registered`, servers.length ? 'run' : 'plan'),
            note('Read only here. Adding a server or choosing which projects load it still happens in the classic Settings.'),
            servers.length
              ? servers.map((s) => row({
                  dot: 'run',
                  title: s.label || s.id,
                  sub: `${s.id} · ${s.url || s.path || s.command || ''}`,
                  right: pill(`${s.transport || 'mcp'}${s.hasToken ? ' · auth' : ''}`, s.hasToken ? 'accent' : 'plan'),
                }))
              : empty('No MCP servers are registered.')));
      });
    }

    // -------------------------------------------------------------- tokens
    function rotatePanel(t) {
      const data = sections.tokens.data || {};
      const used = tokenUsage(data.projects, t.name);
      return h('div', { class: 'live-rotate' },
        h('p', { class: 'live-note', text: `Rotate ${t.name}. Create the new token at the provider, store it here, then revoke the old one there. Neon cannot revoke it for you.` }),
        used.length ? h('p', { class: 'live-note', text: `Used by: ${used.map((u) => `${u.project} (${u.env})`).join(', ')}.` }) : null,
        h('div', { class: 'live-set-controls' },
          btn(busy.has(`tok:chat:${t.name}`) ? 'Starting…' : 'Walk me through it', () => rotateChat(t.name), { cls: 'pri', disabled: busy.has(`tok:chat:${t.name}`), title: 'A local-only chat. The model sees the name and age, never the value.' }),
          btn('Open terminal', openTerminal, { title: 'A terminal in a new tab, for pasting the new token into other places.' })),
        h('p', { class: 'live-note', text: 'The chat runs on your local model only and never sees the token. Do not paste a token into it. Use the terminal for other places that hold it, and read it silently there.' }),
        h('div', { class: 'live-form' },
          field({ key: `rot.${t.name}`, type: 'password', secret: true, placeholder: `New value for ${t.name} (saved write-only)`, label: `New value for ${t.name}` }),
          h('div', { class: 'live-set-controls' },
            btn(busy.has(`tok:save:${t.name}`) ? 'Saving…' : 'Save new value', () => saveRotated(t.name), { cls: 'pri', disabled: busy.has(`tok:save:${t.name}`) }),
            btn('Close', () => openRotate(t.name)))));
    }

    function tokensTab() {
      return shell('tokens', (data) => {
        const tokens = data.tokens || [];
        const draftName = String(drafts['tok.name'] || '').trim().toLowerCase();
        const replacing = Boolean(draftName) && tokens.some((t) => t.name === draftName);
        return h('div', { class: 'settings-pane-stack' },
          card(`Stored tokens (${tokens.length})`, null,
            note('Write only. Neon never shows a stored value back. Other parts of Neon refer to a token by its name.'),
            tokens.length
              ? tokens.map((t) => h('div', { class: 'live-set-block' },
                  row({
                    dot: t.set ? 'run' : 'plan',
                    title: t.name,
                    sub: t.set ? `Updated ${relativeTime(t.updatedAt) || 'at an unknown time'}` : 'Not set',
                    wrap: true,
                    right: h('div', { class: 'live-set-controls tight' },
                      pill(t.set ? 'Set' : 'Empty', t.set ? 'run' : 'need'),
                      btn(ui.rotate === t.name ? 'Close' : 'Rotate', () => openRotate(t.name), { cls: ui.rotate === t.name ? 'pri' : '' }),
                      confirmBtn(`tok:del:${t.name}`, 'Delete', 'Delete? Tap again', () => deleteToken(t.name))),
                  }),
                  ui.rotate === t.name ? rotatePanel(t) : null))
              : empty('No tokens are stored yet.')),
          card('Add or replace a token', null,
            h('div', { class: 'live-form' },
              field({ key: 'tok.name', placeholder: 'Name, for example railway or blender-mcp', label: 'Token name' }),
              field({ key: 'tok.value', type: 'password', secret: true, placeholder: 'Value (saved write-only)', label: 'Token value' }),
              h('div', { class: 'live-set-controls' },
                btn(busy.has(`tok:save:${draftName}`) ? 'Saving…' : replacing ? 'Replace token' : 'Save token', addToken, { cls: 'pri', disabled: busy.has(`tok:save:${draftName}`) }),
                replacing ? note(`${draftName} already exists. Saving replaces its value.`) : null))));
      });
    }

    // -------------------------------------------------------------- schedules
    function schedulesTab() {
      return shell('schedules', (data) => {
        const all = data.schedules || [];
        const sorted = [...all].sort((a, b) => Boolean(a.retired) - Boolean(b.retired));
        const active = all.filter((s) => !s.retired).length;
        const isPrompt = (s) => ['prompt', 'ask'].includes(s.kind);
        return h('div', { class: 'settings-pane-stack' },
          card(`Schedules (${active})`, null,
            note('Jobs and watches Neon runs by itself. A prompt you add here runs on your local model unless you pick another engine. A failure goes to your phone.'),
            sorted.length
              ? sorted.map((s) => h('div', { class: 'live-set-block' },
                  row({
                    dot: s.retired ? '' : s.paused ? 'plan' : 'run',
                    title: s.name,
                    sub: [s.retired ? 'retired' : s.when, s.paused && !s.retired ? 'paused' : '', isPrompt(s) ? s.engine : ''].filter(Boolean).join(' · '),
                    right: s.retired ? pill('Retired', 'paused') : pill(s.paused ? 'Paused' : 'On', s.paused ? 'paused' : 'run'),
                  }),
                  s.retired
                    ? note(String(s.retired))
                    : [
                        isPrompt(s) ? note(String(s.prompt || s.target || '').slice(0, 160)) : null,
                        s.lastRunAt ? note(`Last: ${s.lastStatus || 'ran'} (${formatStamp(s.lastRunAt)}) ${s.lastSnippet || ''}`.trim()) : null,
                        s.nextRunAt && !['http', 'tcp', 'device'].includes(s.kind) && !s.paused ? note(`Next: ${formatStamp(s.nextRunAt)}`) : null,
                      ],
                  h('div', { class: 'live-set-controls' },
                    s.retired ? null : btn(busy.has(`sch:run:${s.id}`) ? 'Running…' : 'Run now', () => runSchedule(s), { disabled: busy.has(`sch:run:${s.id}`) }),
                    s.retired ? null : btn(s.paused ? 'Resume' : 'Pause', () => pauseSchedule(s), { disabled: busy.has(`sch:pause:${s.id}`) }),
                    confirmBtn(`sch:del:${s.id}`, 'Delete', 'Delete? Tap again', () => deleteSchedule(s)))))
              : empty('No scheduled jobs yet.')),
          card('Add a schedule', null,
            h('div', { class: 'live-form' },
              field({ key: 'sch.name', placeholder: 'Name, for example Morning status check', label: 'Schedule name' }),
              field({ key: 'sch.prompt', rows: 3, placeholder: 'Prompt to run on schedule', label: 'Schedule prompt' }),
              h('div', { class: 'live-set-controls' },
                h('label', { class: 'live-note' }, 'Every '),
                field({ key: 'sch.min', type: 'number', fallback: '360', label: 'Minutes between runs', attrs: { min: '5', max: '10080', style: { width: '90px' } } }),
                h('span', { class: 'live-note', text: 'min' }),
                select('sch.engine', [
                  { value: 'opencode', label: 'Local (opencode)' },
                  { value: 'auto', label: 'Auto' },
                  { value: 'claude', label: 'Claude' },
                  { value: 'agy', label: 'Antigravity' },
                ], 'opencode'),
                btn(busy.has('sch:add') ? 'Adding…' : 'Add schedule', addSchedule, { cls: 'pri', disabled: busy.has('sch:add') })))));
      });
    }

    // -------------------------------------------------------------- soul
    function soulCard() {
      const sec = sections.soul;
      wanted.add('soul');
      if (sec.status === 'error') {
        return card('Soul and global instructions', pill('Offline', 'need'),
          note(`Could not load the soul text: ${sec.error}`, 'err'),
          h('div', { class: 'live-set-controls' }, btn('Try again', () => retry('soul'), { cls: 'pri' })));
      }
      if (sec.status !== 'ready') return card('Soul and global instructions', null, note('Reading the soul text from Neon.'));
      const saved = sec.data?.soul ?? '';
      const dirty = drafts.soul !== undefined && drafts.soul !== saved;
      return card('Soul and global instructions', pill(dirty ? 'Unsaved' : 'Saved', dirty ? 'need' : 'run'),
        h('div', { class: 'live-form' },
          field({ key: 'soul', rows: 9, fallback: saved, label: 'Soul text' }),
          h('div', { class: 'live-set-controls' },
            btn(busy.has('soul:save') ? 'Saving…' : 'Save soul', saveSoul, { cls: 'pri', disabled: busy.has('soul:save') }),
            btn('Revert', revertSoul),
            note('Applies on the next turn. No restart.'))));
    }

    // Who is signed in, the way back to the classic shell, and Sign out. It does not read the server, so it is
    // there on a phone (no account chip) and when the devices list cannot load.
    function accountCard() {
      const id = appState.userIdentity || {};
      return card('Account', id.name ? pill(id.name, 'accent') : null,
        id.email && id.email !== id.name ? row({ title: 'Signed in as', sub: id.email }) : null,
        row({
          title: 'Classic view',
          sub: 'The earlier Neon layout, kept as the way back.',
          right: h('a', { class: 'u-btn sm', href: '/classic', 'data-classic-link': 'true', text: 'Open' }),
        }),
        row({
          title: 'Sign out',
          sub: 'Ends this browser session.',
          right: btn('Sign out', () => { location.href = '/auth/logout'; }, { cls: 'need', attrs: { 'data-signout': 'true' } }),
        }));
    }

    return { enginesTab, devicesTab, memoryTab, mcpsTab, tokensTab, schedulesTab, soulCard, accountCard };
  }

  // Called by the Beta settings builder for every tab except the soul tab's local controls.
  function buildTab(ctx, tabId) {
    const v = makeViews(ctx);
    switch (tabId) {
      case 'engines': return v.enginesTab();
      case 'devices': {
        const stack = v.devicesTab();
        stack.prepend(v.accountCard());
        return stack;
      }
      case 'memory': return v.memoryTab();
      case 'mcps': return v.mcpsTab();
      case 'tokens': return v.tokensTab();
      case 'schedules': return v.schedulesTab();
      default: return null;
    }
  }

  function buildSoulCard(ctx) {
    return makeViews(ctx).soulCard();
  }

  // ---------------------------------------------------------------- lifecycle
  // Runs at the end of every render: loads whatever the Settings page showed for the first time.
  function onRender() {
    if (!wanted.size) return;
    const ids = [...wanted];
    wanted.clear();
    for (const id of ids) {
      const sec = sections[id];
      if (!sec) continue;
      if (sec.status === 'idle') load(id);
      else if (sec.status === 'ready' && !sec.loading && id !== 'soul' && Date.now() - sec.loadedAt > REVISIT_MS) load(id, { silent: true });
    }
  }

  // The pointer is on the Settings tab: read the tab it will open on, so it opens with its content rather than "Loading…".
  function prefetch() {
    const id = appState.activeSettingsTab || 'engines';
    if (sections[id]?.status === 'idle') load(id, { prefetch: true });
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      if (document.hidden || appState.page !== 'settings') return;
      // Do not rebuild the page under someone who is typing.
      if (document.activeElement?.dataset?.keep) return;
      const id = appState.activeSettingsTab || 'engines';
      if (id === 'soul' || !sections[id]) return;
      load(id, { silent: true });
    }, POLL_MS);
    pollTimer.unref?.(); // Node (tests) only; a browser timer id is a number
  }

  function stop() {
    clearInterval(pollTimer);
    pollTimer = null;
    clearTimeout(ui.armTimer);
  }

  function boot() {
    // The mockup ships sample rows. In live mode none of them may show.
    const sd = appState.settingsData;
    if (sd) {
      for (const k of ['engineRoles', 'devices', 'memoryInbox', 'mcps', 'tokens', 'schedules']) sd[k] = [];
    }
    startPolling();
  }

  return { boot, stop, onRender, prefetch, buildTab, buildSoulCard, load };
}
