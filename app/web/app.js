'use strict';
const { CARDS, setHelpers, getVisibleCards, validateLayout, DEFAULT_LAYOUT } = window.NEON_CARDS;

const go = (link) => `#/write?${link.replace(/^#/, '')}`;
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'style') n.style.cssText = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined) n.setAttribute(k, v); }
  for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const fmt = (ms, allDay) => new Intl.DateTimeFormat('en-US', allDay ? { weekday: 'short', month: 'short', day: 'numeric', timeZone: TZ } : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(ms);
const ago = (s) => (s == null ? 'not yet' : s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`);
const kindLabel = { ask: 'asked you in chat', question: 'question', review: 'review', waiting: 'waiting on you', testing: 'testing', memory: 'memory', session: 'coding session', watch: 'watch failing' };
const card = (title, cls, ...kids) => el('section', { class: `card ${cls || ''}` }, el('h2', { text: title }), ...kids);
const neonSprite = (state = 'idle', follow = true) => el('i', { class: 'nsprite', 'data-state': state, ...(follow ? { 'data-follow': '' } : {}), 'aria-hidden': 'true' });
let neonNow = 'idle';
const setNeonState = (state) => { neonNow = state; document.querySelectorAll('.nsprite[data-follow]').forEach((n) => n.setAttribute('data-state', state)); };
const ENGINE = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };

function neonSays(h) {
  const bits = [], n = h.needsYou.length;
  if (n) bits.push(`${n} ${n === 1 ? 'thing needs' : 'things need'} you`);
  const c = h.otherSessions?.counts ?? {};
  for (const [k, v] of Object.entries(c)) { if (v.working) bits.push(`${ENGINE[k] ?? k} ${v.working === 1 ? 'is' : 'are'} working`); if (v.needsYou) bits.push(`${ENGINE[k] ?? k} ${v.needsYou === 1 ? 'is' : 'are'} waiting for you`); }
  return bits.length ? `${bits.join('; ')}.` : 'Nothing on the trail right now. All quiet.';
}

function whenShort(ms, allDay, nowMs) {
  const d = (x) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(x)), dd = Math.round((Date.parse(d(ms)) - Date.parse(d(nowMs))) / 86400e3);
  const t = allDay ? '' : new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(ms));
  const day = dd === 0 ? 'Today' : dd === 1 ? 'Tomorrow' : dd === -1 ? 'Yesterday' : dd < 0 ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: TZ }).format(new Date(ms)) : dd < 7 ? new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: TZ }).format(new Date(ms)) : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: TZ }).format(new Date(ms));
  return [day, t];
}

const empty = (t) => el('div', { class: 'empty', text: t });
const openState = new Map();
function keepOpen(d, key) { if (openState.has(key)) d.open = openState.get(key); d.addEventListener('toggle', () => openState.set(key, d.open)); return d; }

let swiping = false;
const homePost = async (path, body) => {
  const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
  return j;
};
function snack(text, undo) {
  document.querySelector('.snack')?.remove();
  const bar = el('div', { class: 'snack', role: 'status' }, el('span', { text }), undo ? el('button', { class: 'btn quiet', type: 'button', text: 'Undo', onclick: async () => { bar.remove(); try { await undo(); } catch {} load(true); } }) : null);
  document.body.append(bar); setTimeout(() => bar.remove(), 7000);
}
async function dismissRow(row, desc, title) {
  row.querySelectorAll('button, a').forEach((x) => { x.disabled = true; });
  row.querySelector('.rowerr')?.remove();
  try {
    await homePost('/home/dismiss', desc);
    row.classList.add('leaving'); setTimeout(() => load(true), 250);
    snack(`Dismissed: ${title}`, () => homePost('/home/undismiss', desc));
  } catch (e) {
    row.querySelectorAll('button, a').forEach((x) => { x.disabled = false; }); row.style.transform = ''; row.style.opacity = '';
    row.append(el('div', { class: 'rowerr', role: 'alert', text: `Could not dismiss: ${e.message}` }));
  }
}
function swipeToDismiss(row, onDismiss) {
  let x0 = 0, y0 = 0, mode = null, dx = 0;
  row.style.touchAction = 'pan-y';
  row.addEventListener('touchstart', (e) => { if (e.touches.length !== 1 || e.target.closest('select')) { mode = 'no'; return; } x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; mode = null; dx = 0; }, { passive: true });
  row.addEventListener('touchmove', (e) => {
    if (mode === 'no' || mode === 'v') return;
    const t = e.touches[0]; dx = t.clientX - x0; const dy = t.clientY - y0;
    if (mode === null) { if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return; mode = Math.abs(dx) > Math.abs(dy) * 1.5 ? 'h' : 'v'; if (mode === 'v') return; swiping = true; row.style.transition = 'none'; }
    row.style.transform = `translateX(${dx}px)`; row.style.opacity = String(Math.max(0.25, 1 - Math.abs(dx) / (row.offsetWidth || 300)));
  }, { passive: true });
  const end = () => {
    if (mode !== 'h') { mode = null; return; }
    mode = null; swiping = false; row.dataset.swiped = String(Date.now()); row.style.transition = 'transform .18s, opacity .18s';
    if (Math.abs(dx) >= Math.max(80, (row.offsetWidth || 300) / 3)) { row.style.transform = `translateX(${dx > 0 ? '100%' : '-100%'})`; row.style.opacity = '0'; onDismiss(); }
    else { row.style.transform = ''; row.style.opacity = ''; }
  };
  row.addEventListener('touchend', end); row.addEventListener('touchcancel', end);
  row.addEventListener('click', (e) => { if (Date.now() - Number(row.dataset.swiped || 0) < 400) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
}

async function act(row, control, path, body) {
  const all = row.querySelectorAll('button, select'); all.forEach((x) => { x.disabled = true; });
  try {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
    row.classList.add('gone'); row.querySelector('.l small')?.replaceChildren(document.createTextNode(path.endsWith('park') ? `parked until ${j.due}` : 'done'));
    setTimeout(() => load(true), 700);
  } catch (e) { all.forEach((x) => { x.disabled = false; }); if (control.tagName === 'SELECT') control.value = ''; row.append(el('div', { class: 'rowerr', role: 'alert', text: `Could not do that: ${e.message}` })); }
}

function openMemory() { window.neonSettings?.open('memory'); }

function heroStats(h) {
  const run = h.running.length + (h.otherSessions?.items ?? []).filter((x) => x.activity === 'working').length;
  const stat = (n, label, hue, target, title) => el('a', { class: `stat ${n ? 'on' : ''}`, href: `#${target}`, title: title ?? null, style: `--h:var(--h-${hue})`, onclick: (e) => { e.preventDefault(); document.querySelector(`.${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, el('b', { text: String(n) }), el('span', { text: label }));
  return el('div', { class: 'stats', role: 'group', 'aria-label': 'At a glance' }, stat(h.needsYou.length, 'need you', 'need', 'k-need'), stat(run, 'running', 'run', 'k-run'), stat(h.upcoming.overdue, 'overdue', 'up', 'k-up'),
    h.done ? stat(h.done.total, 'done, 24 h', 'where', 'k-done', 'Finished in the last 24 hours: to-dos, papers graded, Board cards, memory notes, questions answered, feedback exported') : null);
}

const resetIn = (iso) => { const m = Math.round((Date.parse(iso) - Date.now()) / 60000); return m <= 0 ? 'now' : m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
const level = (p) => (p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'ok');
function meter(label, pct, value, sub) {
  const known = typeof pct === 'number' && Number.isFinite(pct), p = known ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
  return el('div', { class: `meter ${known ? level(p) : 'na'}` },
    el('div', { class: 'mt' }, el('span', { class: 'ml', text: label }), el('b', { class: 'mv', text: value })),
    el('div', { class: 'mbar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuetext': known ? value : 'not available', ...(known ? { 'aria-valuenow': String(p) } : {}) }, el('i', { style: `width:${p}%` })),
    el('small', { class: 'ms', title: sub || null, text: sub || ' ' }));
}
function planMeters(c, brand) {
  const stale = c?.stale && c.ageSeconds != null ? `as of ${Math.max(1, Math.round(c.ageSeconds / 60))} min ago` : '';
  const out = c ? [['5 h', c.session], ['week', c.weekly]].filter(([, x]) => x).map(([n, x]) => meter(`${brand} ${n}`, x.pct, `${x.pct}%`, [x.resetsAt ? `resets in ${resetIn(x.resetsAt)}` : '', stale].filter(Boolean).join(', '))) : [];
  return out.length ? out : [meter(`${brand} usage`, null, 'n/a', 'not available right now')];
}
function quotaSub(w) {
  const t = w.trend ?? {}, parts = [];
  if (w.status === 'reset') parts.push('reset, waiting for a new reading');
  else if (w.resetsAt) parts.push(`resets in ${resetIn(w.resetsAt)}`);
  if (w.status === 'stale') parts.push(w.checkedAt ? `as of ${Math.max(1, Math.round((Date.now() - Date.parse(w.checkedAt)) / 60000))} min ago` : 'old reading');
  if (w.used != null && w.limit != null) parts.push(`${w.used} of ${w.limit}`);
  if (t.direction === 'up' && t.perHour != null) parts.push(`+${t.perHour}%/h`);
  if (t.projectedFullAt && (!w.resetsAt || Date.parse(t.projectedFullAt) < Date.parse(w.resetsAt))) parts.push(`full in ~${resetIn(t.projectedFullAt)} at this pace`);
  return parts.join(', ');
}
function quotaMeters(q) {
  return q.clis.flatMap((c) => (c.windows.length
    ? c.windows.map((w) => meter(`${c.label} ${w.label}`, w.percent, typeof w.percent === 'number' ? `${w.percent}%` : 'n/a', quotaSub(w)))
    : [meter(`${c.label} quota`, null, 'not reported', c.note || '')]));
}
function quotaDetails(q) {
  if (!q?.clis.length) return null;
  const where = (i) => `${i.where}${i.version ? ` ${i.version}` : ''}${i.reachable === false ? ' (not answering)' : ''}`;
  return el('div', { class: 'lpsec' }, el('h3', { class: 'subh', text: 'Coding CLIs' }),
    ...q.clis.map((c) => el('div', { class: 'item plain' }, el('i', { class: 'dot', 'aria-hidden': 'true' }), el('div', { class: 'l' }, el('b', { text: `${c.label}${c.plan ? ` · ${c.plan}` : ''}` }),
      el('small', { text: [c.installs.map(where).join(', '), ...c.windows.filter((w) => w.lastReset).map((w) => `${w.label} last reset ${ago(Math.max(0, (Date.now() - Date.parse(w.lastReset)) / 1000))}`)].join(' · ') })))));
}

// Section helper (used both by card renderers and directly)
const GLYPHS = { 'k-need': 'M12 3a6 6 0 0 0-6 6v3l-2 3h16l-2-3V9a6 6 0 0 0-6-6Zm-2 14a2 2 0 0 0 4 0', 'k-run': 'M3 12h4l2-6 4 12 2-6h6', 'k-up': 'M5 5h14v15H5ZM5 9h14M9 3v4M15 3v4', 'k-done': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM7.5 12.5l3 3 6-6.5', 'k-dev': 'M4 5h16v6H4ZM4 13h16v6H4ZM8 8h.01M8 16h.01' };
function glyph(cls) {
  const k = Object.keys(GLYPHS).find((x) => cls.includes(x));
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'zi'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', GLYPHS[k] ?? ''); svg.append(path); return svg;
}
function sec(title, cls, count, ...kids) {
  return el('section', { class: `sec ${cls}` }, el('header', { class: 'zh' }, glyph(cls), el('h2', { text: title }), count != null && count !== '' ? el('span', { class: 'n', text: String(count) }) : null), el('div', { class: 'zb' }, ...kids));
}
function item(tone, body, action, attrs = {}, dismiss = null, title = '') {
  const row = el('div', { class: `item ${tone || 'plain'} ${attrs.class?.replace(/^item\s*/, '') || ''}`, ...attrs }, el('i', { class: 'dot', 'aria-hidden': 'true' }), el('div', { class: 'l' }, ...body),
    dismiss ? el('div', { class: 'acts' }, action ?? null, el('button', { class: 'btn quiet dismiss', type: 'button', text: 'Dismiss', 'aria-label': `Dismiss: ${title}`, onclick: () => dismissRow(row, dismiss, title) })) : action ?? null);
  if (dismiss) { row.classList.add('dismissable'); swipeToDismiss(row, () => dismissRow(row, dismiss, title)); }
  return row;
}

// Fold helper
function fold(items, keep, label) {
  if (items.length <= keep || window.innerWidth > 720) return items;
  const rest = items.length - keep;
  return [...items.slice(0, keep), el('details', { class: 'fold' }, el('summary', { text: label ? label(rest) : `Show ${rest} more` }), ...items.slice(keep))];
}

// Set up card registry helpers
setHelpers({
  el,
  fmt,
  ago,
  whenShort,
  go,
  act,
  keepOpen,
  openMemory,
  openSettings: (tab) => window.neonSettings?.open(tab),
  sec,
  item,
  fold
});

function getDeviceId() {
  try {
    let id = localStorage.getItem('neon_device_id');
    if (!id) {
      const bytes = new Uint8Array(12);
      self.crypto.getRandomValues(bytes);
      id = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('neon_device_id', id);
    }
    return id;
  } catch {
    return 'device-fallback-' + Date.now();
  }
}

function layoutFetch(path, opts = {}) {
  const headers = { 'credentials': 'same-origin' };
  if (opts.body) headers['content-type'] = 'application/json';
  headers['x-neon-device'] = getDeviceId();
  return fetch(path, { ...opts, headers });
}

async function loadLayout() {
  try {
    const r = await layoutFetch('/home/layout');
    if (r.ok) {
      const layout = await r.json();
      return validateLayout(layout) ? layout : DEFAULT_LAYOUT;
    }
  } catch { }
  return DEFAULT_LAYOUT;
}

async function saveLayout(layout) {
  if (!validateLayout(layout)) throw new Error('invalid layout');
  const r = await layoutFetch('/home/layout', { method: 'PUT', body: JSON.stringify(layout) });
  if (!r.ok) throw new Error('could not save layout');
  return r.json();
}

async function resetLayout() {
  const r = await layoutFetch('/home/layout/reset', { method: 'POST' });
  if (!r.ok) throw new Error('could not reset layout');
  return r.json();
}

let homeLayout = DEFAULT_LAYOUT;

function render(h, me) {
  const main = document.getElementById('view-home'); main.replaceChildren(); main.className = 'view home'; document.documentElement.dataset.mood = main.dataset.mood = h.needsYou.length ? 'attention' : (h.running.length || (h.otherSessions?.items ?? []).some((x) => x.activity === 'working') ? 'busy' : 'calm');
  const name = (me?.name || 'there').split(' ')[0];
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(h.generatedAt));
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: TZ }).format(new Date(h.generatedAt));
  const wide = window.innerWidth > 900;
  lastHome = { h, me, wide };

  const hero = el('header', { class: 'hero' }, neonSprite('greet', false), el('div', { class: 'hero-t' },
    el('h1', { text: `Good ${h.greeting.partOfDay}, ${name}.` }),
    el('p', { class: 'brief' }, neonSays(h)),
    el('p', { class: 'asof', text: `Observed at ${clock} · ${day} · last spoke ${ago(h.greeting.gapSeconds)}` })),
    heroStats(h));
  if (!wide) main.append(hero);
  if (h.problems.length) main.append(el('div', { class: 'warnbar', role: 'status', text: `Some sources did not answer: ${h.problems.map((p) => p.source).join(', ')}.` }));

  // Layout editor: allow adding, removing, reordering cards per device
  const editing = { active: false };
  let layoutPanel = null;
  function buildLayoutPanel() {
    layoutPanel = el('details', { class: 'layout-editor' });
    if (editing.active) layoutPanel.open = true;
    layoutPanel.append(el('summary', { class: 'layout-summary' }, 'Edit layout'));
    const list = el('div', { class: 'layout-list' });
    homeLayout.forEach((entry, idx) => {
      const def = CARDS.find((c) => c.id === entry.id);
      if (!def) return;
      const row = el('div', { class: 'layout-row' });
      row.append(
        el('input', { type: 'checkbox', checked: entry.show, 'aria-label': `Show ${def.title}`, onchange: (e) => {
          homeLayout[idx].show = e.target.checked;
          saveLayout(homeLayout).then(() => load(true)).catch(() => {});
        }}),
        el('span', { class: 'layout-name', text: def.title }),
        el('button', { class: 'btn quiet layout-btn', type: 'button', text: '↑', title: 'Move up', onclick: () => {
          if (idx > 0) { const t = homeLayout[idx - 1]; homeLayout[idx - 1] = homeLayout[idx]; homeLayout[idx] = t; buildLayoutPanel(); saveLayout(homeLayout).then(() => load(true)).catch(() => {}); }
        }}),
        el('button', { class: 'btn quiet layout-btn', type: 'button', text: '↓', title: 'Move down', onclick: () => {
          if (idx < homeLayout.length - 1) { const t = homeLayout[idx + 1]; homeLayout[idx + 1] = homeLayout[idx]; homeLayout[idx] = t; buildLayoutPanel(); saveLayout(homeLayout).then(() => load(true)).catch(() => {}); }
        }})
      );
      list.append(row);
    });
    layoutPanel.append(list);
    const resetBtn = el('button', { class: 'btn quiet', type: 'button', text: 'Reset to default', onclick: () => {
      resetLayout().then((l) => { homeLayout = l; load(true); }).catch(() => {});
    }});
    layoutPanel.append(resetBtn);
    layoutPanel.addEventListener('toggle', () => { editing.active = layoutPanel.open; });
    return layoutPanel;
  }
  main.append(buildLayoutPanel());

  // Build cards from registry using saved layout
  const visibleIds = getVisibleCards(homeLayout);
  const cards = [];
  for (const id of visibleIds) {
    const def = CARDS.find((c) => c.id === id);
    if (!def) continue;
    const count = typeof def.count === 'function' ? def.count(h) : null;
    const body = def.render(h);
    const s = sec(def.title, def.cls, count, ...body);
    s.dataset.area = id.replace('k-', ''); // map k-need -> need etc.
    cards.push(s);
  }

  // Lab bar (not a registry card per ticket)
  const failing = (h.watches ?? []).filter((w) => w.status === 'failing');
  const pill = (warn, text, title) => el('span', { class: `lpill ${warn ? 'warn' : 'ok'}`, title: title ?? null }, el('i', { class: `dot ${warn ? 'amber' : 'green'}`, 'aria-hidden': 'true' }), text);
  const more = keepOpen(el('details', { class: 'labmore' }, el('summary', { text: 'Details' }), el('div', { class: 'labpanel' },
    (h.watches ?? []).length ? el('div', { class: 'lpsec' }, el('h3', { class: 'subh', text: `Watching ${h.watches.length} thing${h.watches.length === 1 ? '' : 's'}` }),
      ...h.watches.map((w) => item({ ok: 'green', failing: 'coral', warn: 'amber' }[w.status] || '', [el('b', { text: w.name }), el('small', { text: [w.status, w.detail, w.lastRun ? `checked ${ago(Math.max(0, (Date.parse(h.generatedAt) - Date.parse(w.lastRun)) / 1000))}` : 'not run yet'].filter(Boolean).join(', ') })]))) : null,
    quotaDetails(h.quotas),
    el('div', { class: 'lpsec' }, el('h3', { class: 'subh', text: 'Add-ons' }),
      el('div', { class: 'chips' }, (h.addons ?? []).map((a) => el('span', { class: `chip ${a.on ? 'ok' : ''}`, title: a.note, text: `${a.label} ${a.on ? 'on' : 'off'}` }))),
      el('p', { class: 'sub', text: 'Change add-ons with ./neon setup on the server, then restart.' })))), 'lab-more');
  const lab = sec('Lab', 'k-dev', '', el('div', { class: 'meters' }, ...(h.quotas ? quotaMeters(h.quotas) : [...planMeters(h.claude, 'Claude'), ...planMeters(h.codex, 'Codex')])));
  lab.dataset.area = 'lab';
  lab.querySelector('.zh').append(el('div', { class: 'labtop' },
    pill(false, `${(h.addons ?? []).filter((a) => a.on).length} add-ons on`),
    (h.watches ?? []).length ? pill(failing.length, `Watching ${h.watches.length}${failing.length ? `, ${failing.length} failing` : ', all fine'}`) : null, more));

  // Map cards to positions for centerDesk (need, today, done, run)
  const byArea = {};
  cards.forEach((c) => { byArea[c.dataset.area] = c; });
  const orderedCards = [byArea['need'], byArea['today'], byArea['done'], byArea['run']];

  if (wide) centerDesk(main, hero, orderedCards, lab);
  else main.append(el('div', { class: 'deskgrid' }, ...cards, lab));
}

let homeFull = null, homeClose = null;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && homeClose) homeClose(); });
function centerDesk(main, hero, [need, today, done, run], lab) {
  const desk = el('div', { class: 'deskgrid desk-center' }), sprite = hero.querySelector('.nsprite');
  const areas = [['need', need], ['today', today], ['done', done], ['run', run]];
  lab.dataset.area = 'lab';
  let transitioning = false;
  const apply = (key) => {
    homeFull = key; desk.classList.toggle('is-full', Boolean(key));
    areas.forEach(([k, s]) => { if (s) { s.classList.toggle('full', k === key); s.querySelector('.expand')?.setAttribute('aria-pressed', String(k === key)); } });
  };
  const setFull = async (key) => {
    if (transitioning || key === homeFull) return;
    transitioning = true;
    const first = hero.getBoundingClientRect();
    if (!sprite) { apply(key); transitioning = false; return; }
    sprite.classList.remove('is-diving', 'is-emerging');
    void sprite.offsetWidth;
    sprite.classList.add('is-diving');
    try {
      await new Promise(resolve => setTimeout(resolve, 900));
      apply(key);
      const last = hero.getBoundingClientRect();
      if (first.width && last.width && hero.animate) {
        const movement = hero.animate([
          { transformOrigin: 'top left', transform: `translate3d(${first.left - last.left}px,${first.top - last.top}px,0) scale(${first.width / last.width},${first.height / last.height})` },
          { transformOrigin: 'top left', transform: 'none' }
        ], { duration: 560, easing: 'cubic-bezier(.22,.82,.22,1)' });
        await movement.finished.catch(() => {});
      }
      sprite.classList.remove('is-diving');
      void sprite.offsetWidth;
      sprite.classList.add('is-emerging');
      await new Promise(resolve => setTimeout(resolve, 900));
      sprite.classList.remove('is-emerging');
    } finally {
      sprite.classList.remove('is-diving', 'is-emerging');
      transitioning = false;
    }
  };
  areas.forEach(([k, s]) => {
    if (!s) return;
    s.dataset.area = k;
    const title = s.querySelector('h2')?.textContent ?? k;
    s.querySelector('.zh')?.append(el('button', { class: 'expand', type: 'button', title: 'Expand to full view', 'aria-label': `Expand ${title}`, 'aria-pressed': 'false', text: '⤢', onclick: () => setFull(homeFull === k ? null : k) }));
  });
  homeClose = () => { if (homeFull) setFull(null); };
  hero.append(el('button', { class: 'chat-link', type: 'button', title: 'Open the Neon chat', onclick: () => (window.neon?.popout ? window.neon.popout() : (location.hash = '#/chat')) },
    'Talk to Neon ', el('span', { 'aria-hidden': 'true', text: '→' })));
  desk.append(...areas.map((a) => a[1]).filter(Boolean), lab, hero);
  main.append(desk);
  apply(areas.some(([k]) => k === homeFull) ? homeFull : null);
}

async function load(fresh) {
  const main = document.getElementById('view-home');
  try {
    const [r, m] = await Promise.all([fetch(`/home${fresh ? '?fresh=1' : ''}`, { credentials: 'same-origin' }), fetch('/auth/me', { credentials: 'same-origin' })]);
    if (r.status === 401) { location.href = '/auth/login?next=/'; return; }
    if (!r.ok) throw new Error(`Home answered ${r.status}`);
    const me = m.ok ? await m.json() : null;
    document.getElementById('who').textContent = me?.user || 'signed in';
    render(await r.json(), me);
  } catch (e) { main.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load Home: ${e.message}` })); }
}
document.getElementById('refresh').addEventListener('click', () => load(true));
let lastHome = null;
addEventListener('resize', () => { if (lastHome && (window.innerWidth > 900) !== lastHome.wide) render(lastHome.h, lastHome.me); });
loadLayout().then((layout) => { homeLayout = layout; load(false); });
setInterval(() => { if (!document.hidden) load(false); }, 60000);

function pullToRefresh() {
  let startY = null, ind = null;
  const view = document.getElementById('view-home');
  const bar = () => ind || (ind = document.body.appendChild(el('div', { class: 'ptr' })));
  const hide = () => { if (ind) { ind.style.opacity = '0'; ind.style.transform = ''; } };
  addEventListener('touchstart', (e) => { startY = document.documentElement.classList.contains('in-app') && !view.hidden && window.scrollY === 0 && e.touches.length === 1 ? e.touches[0].clientY : null; }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (startY === null) return;
    if (swiping) { startY = null; hide(); return; }
    const dy = e.touches[0].clientY - startY;
    if (dy <= 0 || window.scrollY > 0) { startY = null; hide(); return; }
    const b = bar(); b.textContent = dy >= 80 ? 'Release to refresh' : 'Pull to refresh';
    b.style.opacity = String(Math.min(dy / 80, 1)); b.style.transform = `translateY(${Math.min(dy * 0.5, 60)}px)`;
  }, { passive: true });
  addEventListener('touchend', (e) => {
    if (startY === null) return;
    const dy = (e.changedTouches[0]?.clientY ?? startY) - startY; startY = null;
    if (dy >= 80) { bar().textContent = 'Refreshing…'; load(true); setTimeout(hide, 900); } else hide();
  }, { passive: true });
}
pullToRefresh();