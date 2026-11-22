'use strict';
const go = (link) => `#/write?${link.replace(/^#/, '')}`; // a workbench deep link becomes a shell route
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'style') n.style.cssText = v; /* CSP is style-src 'self': a style= attribute is dropped, the CSSOM is allowed */ else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined) n.setAttribute(k, v); }
  for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone; // the viewer's own zone
const fmt = (ms, allDay) => new Intl.DateTimeFormat('en-US', allDay ? { weekday: 'short', month: 'short', day: 'numeric', timeZone: TZ } : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(ms);
const ago = (s) => (s == null ? 'not yet' : s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`);
const kindLabel = { ask: 'asked you in chat', question: 'question', review: 'review', waiting: 'waiting on you', testing: 'testing', memory: 'memory', session: 'coding session', watch: 'watch failing' };
const card = (title, cls, ...kids) => el('section', { class: `card ${cls || ''}` }, el('h2', { text: title }), ...kids);
// Neon's face. State names match the sprite sheets: idle thinking working writing speaking listening error greet done.
const neonSprite = (state = 'idle', follow = true) => el('i', { class: 'nsprite', 'data-state': state, ...(follow ? { 'data-follow': '' } : {}), 'aria-hidden': 'true' });
let neonNow = 'idle';
const setNeonState = (state) => { neonNow = state; document.querySelectorAll('.nsprite[data-follow]').forEach((n) => n.setAttribute('data-state', state)); };
const ENGINE = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
// One sentence about right now, built only from what Home just fetched, so it is always an observation (never a guess).
function neonSays(h) {
  const bits = [], n = h.needsYou.length;
  if (n) bits.push(`${n} ${n === 1 ? 'thing needs' : 'things need'} you`);
  const c = h.otherSessions?.counts ?? {};
  for (const [k, v] of Object.entries(c)) { if (v.working) bits.push(`${ENGINE[k] ?? k} ${v.working === 1 ? 'is' : 'are'} working`); if (v.needsYou) bits.push(`${ENGINE[k] ?? k} ${v.needsYou === 1 ? 'is' : 'are'} waiting for you`); }
  return bits.length ? `${bits.join('; ')}.` : 'Nothing on the trail right now. All quiet.';
}
// Timeline label: "1:03 PM" today, "Tomorrow", a weekday within the week, else the date.
function whenShort(ms, allDay, nowMs) {
  const d = (x) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(x)), dd = Math.round((Date.parse(d(ms)) - Date.parse(d(nowMs))) / 86400e3);
  const t = allDay ? '' : new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(ms));
  const day = dd === 0 ? 'Today' : dd === 1 ? 'Tomorrow' : dd === -1 ? 'Yesterday' : dd < 0 ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: TZ }).format(new Date(ms)) : dd < 7 ? new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: TZ }).format(new Date(ms)) : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: TZ }).format(new Date(ms));
  return [day, t];
}
const empty = (t) => el('div', { class: 'empty', text: t });
// A refresh rebuilds Home every minute; a folded group or panel you opened must stay open through it.
const openState = new Map();
function keepOpen(d, key) { if (openState.has(key)) d.open = openState.get(key); d.addEventListener('toggle', () => openState.set(key, d.open)); return d; }

// Dismissing a Home row ("needs you", "pick up where you left off") hides it on every device; the session, card or note behind it is untouched.
// The server keeps the list. A row that changes (a watch fails again, a new time) comes back by itself. `desc` is the row's own `dismiss` field.
let swiping = false; // a sideways drag in progress: pull-to-refresh must not mistake it for a downward pull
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
// Swipe a row sideways (phone) past a third of its width to dismiss it; anything less snaps back. Vertical scrolling is left to the browser.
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
  row.addEventListener('click', (e) => { if (Date.now() - Number(row.dataset.swiped || 0) < 400) { e.stopImmediatePropagation(); e.preventDefault(); } }, true); // the end of a swipe is not a tap
}

// Run a change (complete / park a to-do), show the result in the row, then refresh Home.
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

// Memory review: read each proposed note, then approve or reject it. Approving is yours; nothing becomes shared memory without it.
// Memory proposals are reviewed in Settings > Memory (settings-memory.js).
function openMemory() { window.neonSettings?.open('memory'); }

// The four numbers worth a glance, each a jump link to its section. Wide screens only (the sentence above says the same on a phone).
function heroStats(h) {
  const run = h.running.length + (h.otherSessions?.items ?? []).filter((x) => x.activity === 'working').length;
  const stat = (n, label, hue, target, title) => el('a', { class: `stat ${n ? 'on' : ''}`, href: `#${target}`, title: title ?? null, style: `--h:var(--h-${hue})`, onclick: (e) => { e.preventDefault(); document.querySelector(`.${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, el('b', { text: String(n) }), el('span', { text: label }));
  return el('div', { class: 'stats', role: 'group', 'aria-label': 'At a glance' }, stat(h.needsYou.length, 'need you', 'need', 'k-need'), stat(run, 'running', 'run', 'k-run'), stat(h.upcoming.overdue, 'overdue', 'up', 'k-up'),
    h.done ? stat(h.done.total, 'done, 24 h', 'where', 'k-done', 'Finished in the last 24 hours: to-dos, papers graded, Board cards, memory notes, questions answered, feedback exported') : null);
}
// The Lab bar shows one meter per measured number, always visible at the bottom. pct null means "not measured right now": an empty bar that says n/a, never an invented value.
const resetIn = (iso) => { const m = Math.round((Date.parse(iso) - Date.now()) / 60000); return m <= 0 ? 'now' : m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
const level = (p) => (p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'ok');
function meter(label, pct, value, sub) {
  const known = typeof pct === 'number' && Number.isFinite(pct), p = known ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
  return el('div', { class: `meter ${known ? level(p) : 'na'}` },
    el('div', { class: 'mt' }, el('span', { class: 'ml', text: label }), el('b', { class: 'mv', text: value })),
    el('div', { class: 'mbar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuetext': known ? value : 'not available', ...(known ? { 'aria-valuenow': String(p) } : {}) }, el('i', { style: `width:${p}%` })),
    el('small', { class: 'ms', title: sub || null, text: sub || ' ' }));
}
// Plan usage (Claude, Codex; read-only, percentages only). Missing windows say so; stale numbers say how old they are.
function planMeters(c, brand) {
  const stale = c?.stale && c.ageSeconds != null ? `as of ${Math.max(1, Math.round(c.ageSeconds / 60))} min ago` : '';
  const out = c ? [['5 h', c.session], ['week', c.weekly]].filter(([, x]) => x).map(([n, x]) => meter(`${brand} ${n}`, x.pct, `${x.pct}%`, [x.resetsAt ? `resets in ${resetIn(x.resetsAt)}` : '', stale].filter(Boolean).join(', '))) : [];
  return out.length ? out : [meter(`${brand} usage`, null, 'n/a', 'not available right now')];
}
// Quota windows (h.quotas, from core/quotas): one meter per window of every CLI found on the server or a paired PC. A CLI whose quota cannot be read gets
// one empty "not reported" meter, never 0%. A window that has reset since its last reading shows an empty bar until a new reading arrives.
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
function render(h, me) {
  const main = document.getElementById('view-home'); main.replaceChildren(); main.className = 'view home'; document.documentElement.dataset.mood = main.dataset.mood = h.needsYou.length ? 'attention' : (h.running.length || (h.otherSessions?.items ?? []).some((x) => x.activity === 'working') ? 'busy' : 'calm'); // the page glow follows the situation
  const name = (me?.name || 'there').split(' ')[0];
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(h.generatedAt));
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: TZ }).format(new Date(h.generatedAt));
  const wide = window.innerWidth > 900; // wide screens: Neon sits in the middle of the zones
  lastHome = { h, me, wide };
  const hero = el('header', { class: 'hero' }, neonSprite('greet', false), el('div', { class: 'hero-t' },
    el('h1', { text: `Good ${h.greeting.partOfDay}, ${name}.` }),
    el('p', { class: 'brief' }, neonSays(h)),
    el('p', { class: 'asof', text: `Observed at ${clock} · ${day} · last spoke ${ago(h.greeting.gapSeconds)}` })),
    heroStats(h));
  if (!wide) main.append(hero);
  if (h.problems.length) main.append(el('div', { class: 'warnbar', role: 'status', text: `Some sources did not answer: ${h.problems.map((p) => p.source).join(', ')}.` }));

  const open = (hash) => (e) => { if (e.target.closest('a, button, select')) return; location.hash = hash; }; // a whole row is tappable, not just its button
  const GLYPH = { 'k-need': 'M12 3a6 6 0 0 0-6 6v3l-2 3h16l-2-3V9a6 6 0 0 0-6-6Zm-2 14a2 2 0 0 0 4 0', 'k-run': 'M3 12h4l2-6 4 12 2-6h6', 'k-up': 'M5 5h14v15H5ZM5 9h14M9 3v4M15 3v4', 'k-done': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM7.5 12.5l3 3 6-6.5', 'k-dev': 'M4 5h16v6H4ZM4 13h16v6H4ZM8 8h.01M8 16h.01' };
  const glyph = (cls) => { const k = Object.keys(GLYPH).find((x) => cls.includes(x)); const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'zi'); svg.setAttribute('aria-hidden', 'true'); path.setAttribute('d', GLYPH[k] ?? ''); svg.append(path); return svg; };
  // A zone has a permanent place on the screen: a title bar (glyph, name, count) and a body that scrolls on its own.
  const sec = (title, cls, count, ...kids) => el('section', { class: `sec ${cls}` }, el('header', { class: 'zh' }, glyph(cls), el('h2', { text: title }), count != null && count !== '' ? el('span', { class: 'n', text: String(count) }) : null), el('div', { class: 'zb' }, ...kids));
  // `dismiss` (the row's own descriptor from the server) adds a Dismiss button next to the row's action, and swipe-to-dismiss on a phone.
  const item = (tone, body, action, { class: extra = '', ...attrs } = {}, dismiss = null, title = '') => {
    const row = el('div', { class: `item ${tone || 'plain'} ${extra.replace(/^item\s*/, '')}`.trim(), ...attrs }, el('i', { class: 'dot', 'aria-hidden': 'true' }), el('div', { class: 'l' }, ...body),
      dismiss ? el('div', { class: 'acts' }, action ?? null, el('button', { class: 'btn quiet dismiss', type: 'button', text: 'Dismiss', 'aria-label': `Dismiss: ${title}`, onclick: () => dismissRow(row, dismiss, title) })) : action ?? null);
    if (dismiss) { row.classList.add('dismissable'); swipeToDismiss(row, () => dismissRow(row, dismiss, title)); }
    return row;
  };
  const cardHref = (c) => `#/code?card=${encodeURIComponent(`${c.projectId}/${c.id}`)}`;

  // ---- Needs you: the one boxed surface. The first item that has an action gets the one filled button on the page.
  let primaryUsed = false;
  const goTo = (n) => {
    const pri = !primaryUsed && (n.kind === 'ask' || n.kind === 'memory' || n.card || n.link); if (pri) primaryUsed = true;
    const cls = pri ? 'btn pri' : 'btn';
    return n.kind === 'ask' ? el('a', { class: cls, href: '#/chat', text: 'Answer' }) : n.kind === 'memory' ? el('button', { class: cls, type: 'button', text: 'Review', onclick: openMemory })
      : n.kind === 'watch' ? el('button', { class: cls, type: 'button', text: 'Look', onclick: () => window.neonSettings?.open('schedules') })
      : n.card ? el('a', { class: cls, href: cardHref(n.card), text: 'Open card' }) : n.link ? el('a', { class: cls, href: go(n.link), text: 'Open' }) : null;
  };
  // Grouped by where you go to deal with it. A few items are one flat list; many are folded under one line per group (count, what, first title),
  // the first group open. Every row keeps its own action and Dismiss. A memory review has no `dismiss`: it is real pending work.
  const GROUPS = [['ask', 'Question in chat', 'Questions in chat'], ['board', 'Board card to look at', 'Board cards to look at'], ['memory', 'Memory note to approve', 'Memory notes to approve'], ['doc', 'Document question', 'Document questions'], ['session', 'Coding session waiting', 'Coding sessions waiting'], ['watch', 'Failing job', 'Failing jobs']];
  const groupOf = (n) => (n.kind === 'ask' ? 'ask' : n.kind === 'memory' ? 'memory' : n.kind === 'watch' ? 'watch' : n.kind === 'session' ? 'session' : n.card || ['review', 'testing', 'waiting'].includes(n.kind) ? 'board' : 'doc');
  const needRow = (n) => item('amber', [el('b', { text: n.title }), el('small', { text: [kindLabel[n.kind] || n.kind, n.project].filter(Boolean).join(', ') })], goTo(n), {}, n.dismiss, n.title);
  const sorted = [...h.needsYou].sort((a, b) => GROUPS.findIndex((g) => g[0] === groupOf(a)) - GROUPS.findIndex((g) => g[0] === groupOf(b)));
  let need;
  if (!sorted.length) need = [el('p', { class: 'empty', text: 'Nothing needs you right now.' })];
  else if (sorted.length <= 3) need = sorted.map(needRow);
  else need = GROUPS.map(([key, one, many], gi) => {
    const list = sorted.filter((n) => groupOf(n) === key); if (!list.length) return null;
    const d = el('details', { class: 'dgroup', open: gi === GROUPS.findIndex((g) => sorted.some((n) => groupOf(n) === g[0])) ? '' : null }, el('summary', {}, el('span', { class: 'gn', text: String(list.length) }), el('span', { class: 'gl', text: list.length === 1 ? one : many }), el('span', { class: 'gp', text: list[0].title })));
    keepOpen(d, `need-${key}`);
    d.append(...list.map(needRow)); return d;
  }).filter(Boolean);

  // ---- Running now: board agents, then coding sessions from other CLIs. State is a dot plus a word.
  const board = h.running.map((r) => item('green', [el('b', { text: r.title }), el('small', { text: [r.agent, r.project, r.of ? `${r.done} of ${r.of}` : null].filter(Boolean).join(', ') }), r.of ? el('div', { class: 'prog' }, el('i', { style: `width:${Math.round((r.done / r.of) * 100)}%` })) : null],
    r.card ? el('a', { class: 'btn quiet', href: cardHref(r.card), text: 'Open card' }) : null));
  const os = h.otherSessions ?? { items: [], counts: {} }, engineName = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
  const tone = { working: 'green', 'needs-you': 'amber', recent: 'blue' }, word = { working: 'working', 'needs-you': 'waiting for you', recent: 'active', idle: 'idle' };
  const sessions = os.items.filter((s) => s.activity === 'working' || s.activity === 'recent').map((s) => item(tone[s.activity], [el('b', { text: `${engineName[s.engine] ?? s.engine}${s.hosted ? ' via Omnigent' : ''}` }), el('small', { text: `${s.label}, ${ago(Math.max(0, (Date.parse(h.generatedAt) - Date.parse(s.at)) / 1000))}` })], el('span', { class: 'state', text: word[s.activity] })));
  const quiet = h.inProgress?.length ? el('details', { class: 'idle' }, el('summary', { text: `${h.inProgress.length} Board card${h.inProgress.length === 1 ? '' : 's'} in progress with no agent attached` }),
    ...h.inProgress.map((c) => item('', [el('b', { text: c.title }), el('small', { text: [c.agent, c.project].filter(Boolean).join(', ') })], el('a', { class: 'btn quiet', href: cardHref(c.card), text: 'Open card' })))) : null;
  const totals = Object.entries(os.counts).map(([k, v]) => `${engineName[k] ?? k} ${v.week}`).join(', ');
  const rows = [...board, ...sessions];
  const runCount = rows.length;
  // Pick up where you left off: the newest documents and grading sets, one tap to resume. It sits under what is running, so this card is "everything in flight".
  const where = h.whereWasI.length ? fold(h.whereWasI.map((w, i) => item('', [el('b', { text: w.label }), el('small', { text: `${w.workspace === 'grade' ? 'Grading' : 'Writing'}${w.detail ? ', ' + w.detail : ''}, ${fmt(Date.parse(w.at))}` })], el('a', { class: i ? 'btn quiet' : 'btn', href: go(w.link), text: 'Resume' }), { class: 'item rowlink', onclick: open(go(w.link)) }, w.dismiss, w.label)), 3) : [];
  const run = sec('In flight', 'k-run', runCount || '', ...(rows.length ? rows : [el('p', { class: 'empty quiet', text: 'Nothing is running right now.' })]), quiet,
    where.length ? el('h3', { class: 'subh', text: 'Pick up where you left off' }) : null, ...where,
    totals ? el('p', { class: 'foot', title: 'Working and waiting are known for Claude Code sessions with the Neon hook, for OpenCode with its plugin, and for Codex run through Omnigent. Active means a session file changed in the last 10 minutes.', text: `Sessions in the last 7 days: ${totals}.` }) : null);

  // ---- Today: a real sequence, so it reads as a timeline
  const nowMs = Date.parse(h.generatedAt);
  const up = h.upcoming.items.length ? fold(h.upcoming.items.slice(0, 10).map((u) => {
    const over = u.dueMs != null && u.dueMs < nowMs && !u.allDay && u.kind === 'todo';
    const [wDay, wTime] = u.dueMs == null ? ['No date', ''] : whenShort(u.dueMs, u.allDay, nowMs);
    const row = el('div', { class: `item tl ${over ? 'coral' : ''}` }, el('time', { class: 'when' }, el('span', { text: wDay }), wTime ? el('span', { text: wTime }) : null), el('div', { class: 'l' }, el('b', { text: u.title }), el('small', { text: `${u.kind === 'event' ? 'Event' : 'To do'}${over ? ', overdue' : ''}` }),
      u.kind === 'todo' && u.uid ? el('div', { class: 'acts' },
        el('button', { class: 'btn quiet', type: 'button', text: 'Done', 'aria-label': `Mark done: ${u.title}`, onclick: (e) => act(row, e.currentTarget, '/actions/todo/complete', { entity: u.source, uid: u.uid }) }),
        el('select', { class: 'park', 'aria-label': `Park: ${u.title}`, onchange: (e) => { const days = Number(e.currentTarget.value); if (days) act(row, e.currentTarget, '/actions/todo/park', { entity: u.source, uid: u.uid, days }); } },
          el('option', { value: '', text: 'Park…' }), el('option', { value: '1', text: 'Tomorrow' }), el('option', { value: '7', text: 'Next week' }))) : null));
    return row;
  }), 4) : [el('p', { class: 'empty', text: 'Nothing coming up.' })];

  // ---- Done: what got finished in the last 24 hours, from dated records only (see shell/home/done.mjs). Counts, plus titles of Board cards.
  const DONE_KINDS = [['card', 'Board cards'], ['todo', 'to-dos'], ['paper', 'papers graded'], ['memory', 'memory notes'], ['answer', 'questions answered'], ['feedback', 'feedback exported']];
  const dn = h.done;
  let doneBody;
  if (!dn) doneBody = [el('p', { class: 'empty', text: 'Completion records are not available right now.' })];
  else {
    const top = Math.max(1, ...dn.strip.map((d) => d.total));
    const bars = el('div', { class: 'spark', role: 'img', 'aria-label': `Finished per day, last 7 days: ${dn.strip.map((d) => `${d.label} ${d.total}`).join(', ')}` }, dn.strip.map((d, i) => el('span', { class: `sp ${i === dn.strip.length - 1 ? 'now' : ''}`, title: `${d.label}: ${d.total}` }, el('i', { style: `height:${d.total ? Math.max(12, Math.round((d.total / top) * 100)) : 4}%` }), el('em', { text: d.label.slice(0, 1) }))));
    const chips = DONE_KINDS.filter(([k]) => dn.counts[k]).map(([k, label]) => el('span', { class: 'dchip' }, el('b', { text: String(dn.counts[k]) }), ` ${label}`));
    doneBody = [
      el('div', { class: 'dnhead' }, el('div', { class: 'dnbig' }, el('b', { text: String(dn.total) }), el('span', { text: dn.total === 1 ? 'thing finished' : 'things finished' }), el('small', { text: dn.window.label.toLowerCase() })), bars),
      chips.length ? el('div', { class: 'dchips' }, ...chips) : el('p', { class: 'empty quiet', text: `Nothing finished in the ${dn.window.label.toLowerCase()} yet.` }),
      ...dn.cards.slice(0, 3).map((c) => item('', [el('b', { text: c.title }), el('small', { text: `Board card moved to Done, ${c.project}, ${ago(Math.max(0, (nowMs - Date.parse(c.at)) / 1000))}` })], null)),
      el('p', { class: 'foot', title: 'Counted from the shell\'s own dated logs: to-dos and memory notes you decided here, Board cards an assistant moved to Done, papers graded (a count only), feedback exported, questions you answered in chat. Cards you drag to Done by hand on the Board have no completion time, so they are not counted. Agent runs are not part of the total.', text: `This week: ${dn.weekTotal}${dn.counts.run ? ` · agent runs finished in 24 h: ${dn.counts.run}` : ''}` }),
    ];
  }

  // ---- Lab: usage across the bottom, always visible. Plan windows and GPU memory are meters; devices and watches are one pill each; the access table is one tap away.
  const failing = (h.watches ?? []).filter((w) => w.status === 'failing');
  const pill = (warn, text, title) => el('span', { class: `lpill ${warn ? 'warn' : 'ok'}`, title: title ?? null }, el('i', { class: `dot ${warn ? 'amber' : 'green'}`, 'aria-hidden': 'true' }), text);
  const more = keepOpen(el('details', { class: 'labmore' }, el('summary', { text: 'Details' }), el('div', { class: 'labpanel' },
    (h.watches ?? []).length ? el('div', { class: 'lpsec' }, el('h3', { class: 'subh', text: `Watching ${h.watches.length} thing${h.watches.length === 1 ? '' : 's'}` }),
      ...h.watches.map((w) => item({ ok: 'green', failing: 'coral', warn: 'amber' }[w.status] || '', [el('b', { text: w.name }), el('small', { text: [w.status, w.detail, w.lastRun ? `checked ${ago(Math.max(0, (Date.parse(h.generatedAt) - Date.parse(w.lastRun)) / 1000))}` : 'not run yet'].filter(Boolean).join(', ') })]))) : null,
    quotaDetails(h.quotas),
    el('div', { class: 'lpsec' }, el('h3', { class: 'subh', text: 'Add-ons' }),
      el('div', { class: 'chips' }, (h.addons ?? []).map((a) => el('span', { class: `chip ${a.on ? 'ok' : ''}`, title: a.note, text: `${a.label} ${a.on ? 'on' : 'off'}` }))),
      el('p', { class: 'sub', text: 'Change add-ons with ./neon setup on the server, then restart.' })))), 'lab-more');
  const lab = sec('Lab', 'k-dev', '', el('div', { class: 'meters' }, ...(h.quotas ? quotaMeters(h.quotas) : [...planMeters(h.claude, 'Claude'), ...planMeters(h.codex, 'Codex')]))); // h.quotas null = an older server: the fixed Claude + Codex meters
  lab.querySelector('.zh').append(el('div', { class: 'labtop' }, // status pills and the Details button sit in the title bar, so the meters get the whole body
    pill(false, `${(h.addons ?? []).filter((a) => a.on).length} add-ons on`),
    (h.watches ?? []).length ? pill(failing.length, `Watching ${h.watches.length}${failing.length ? `, ${failing.length} failing` : ', all fine'}`) : null, more));

  const sNeed = sec('Needs you', `k-need ${h.needsYou.length ? 'need' : ''}`, h.needsYou.length, ...need), sUp = sec(`Today`, 'k-up', h.upcoming.overdue ? `${h.upcoming.overdue} overdue` : '', ...up),
    sDone = sec('Done', 'k-done', 'last 24 h', ...doneBody);
  if (wide) centerDesk(main, hero, [sNeed, sUp, sDone, run], lab);
  else main.append(el('div', { class: 'deskgrid' }, sNeed, sUp, sDone, run, lab));
}

// Wide screens: Neon in the middle, four cards around her (Needs you, Today, Done, In flight), the Lab bar underneath. A zone's expand button opens it full size:
// Neon dives (sprite), the box slides to the corner, she emerges small beside it; closing reverses it. Escape closes.
let homeFull = null, homeClose = null;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && homeClose) homeClose(); });
function centerDesk(main, hero, [need, up, done, run], lab) {
  const desk = el('div', { class: 'deskgrid desk-center' }), sprite = hero.querySelector('.nsprite');
  const areas = [['need', need], ['today', up], ['done', done], ['run', run]]; // the Lab bar is not one of these: it stays on screen, even when a card is opened full size
  lab.dataset.area = 'lab';
  let transitioning = false;
  const apply = (key) => {
    homeFull = key; desk.classList.toggle('is-full', Boolean(key));
    areas.forEach(([k, s]) => { s.classList.toggle('full', k === key); s.querySelector('.expand')?.setAttribute('aria-pressed', String(k === key)); });
  };
  const setFull = async (key) => {
    if (transitioning || key === homeFull) return;
    transitioning = true;
    const first = hero.getBoundingClientRect();
    if (!sprite) {
      apply(key);
      transitioning = false;
      return;
    }
    sprite.classList.remove('is-diving', 'is-emerging');
    void sprite.offsetWidth;
    sprite.classList.add('is-diving');
    try {
      // Let the full dive play in place before changing the layout.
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
      void sprite.offsetWidth; // restart the clip: same animation name as the dive
      sprite.classList.add('is-emerging');
      await new Promise(resolve => setTimeout(resolve, 900));
      sprite.classList.remove('is-emerging');
    } finally {
      sprite.classList.remove('is-diving', 'is-emerging');
      transitioning = false;
    }
  };
  areas.forEach(([k, s]) => {
    s.dataset.area = k;
    const title = s.querySelector('h2')?.textContent ?? k;
    s.querySelector('.zh')?.append(el('button', { class: 'expand', type: 'button', title: 'Expand to full view', 'aria-label': `Expand ${title}`, 'aria-pressed': 'false', text: '⤢', onclick: () => setFull(homeFull === k ? null : k) }));
  });
  homeClose = () => { if (homeFull) setFull(null); };
  hero.append(el('button', { class: 'chat-link', type: 'button', title: 'Open the Neon chat', onclick: () => (window.neon?.popout ? window.neon.popout() : (location.hash = '#/chat')) },
    'Talk to Neon ', el('span', { 'aria-hidden': 'true', text: '\u2192' })));
  desk.append(...areas.map((a) => a[1]), lab, hero);
  main.append(desk);
  apply(areas.some(([k]) => k === homeFull) ? homeFull : null); // a refresh keeps an open zone open, without replaying the animation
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
// Rotating a tablet or resizing a window across the 900px line changes the layout (Neon in the middle, or a single column): draw it again from the data already fetched.
let lastHome = null;
addEventListener('resize', () => { if (lastHome && (window.innerWidth > 900) !== lastHome.wide) render(lastHome.h, lastHome.me); });
load(false);
setInterval(() => { if (!document.hidden) load(false); }, 60000);

// Phone: show only the first few rows of a long list, the rest behind "Show N more" (desktop keeps everything visible).
function fold(items, keep, label) {
  if (items.length <= keep || window.innerWidth > 720) return items;
  const rest = items.length - keep;
  return [...items.slice(0, keep), el('details', { class: 'fold' }, el('summary', { text: label ? label(rest) : `Show ${rest} more` }), ...items.slice(keep))];
}

// Phone (inside the app): pull down from the top of Home to refresh it.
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
