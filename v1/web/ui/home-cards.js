'use strict';
(function () {
// Home card registry. Each card declares its id, title, a one-line `about` for the layout editor, its render
// function and which data fields it needs from the home payload. The ids must match core/home/cards.json, which
// also says where each card sits by default (test/home-places.test.mjs checks the two agree).
// A layout is a set of places, each holding one card or nothing: { v: 2, places: { need, today, done, run, lab } }.
// Any card can go in any place; a card in no place is in the library. The server converts old layouts.
// Exposed as window.NEON_CARDS for classic script loading.

// Helper functions passed to card renderers
var HELPERS = {
  sec: null,
  item: null,
  fmt: null,
  ago: null,
  fold: null,
  open: null,
};

function setHelpers(helpers) {
  Object.assign(HELPERS, helpers);
}

// Money: amounts start hidden on every page load; the card's Show button reveals them until the page reloads.
var moneyShown = false;
function money(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '?';
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 2 });
}
function amt(n) {
  var el = HELPERS.el;
  return el('span', { class: 'amt', 'data-v': money(n), text: moneyShown ? money(n) : '$ ••' });
}
function revealMoney(btn) {
  moneyShown = !moneyShown;
  var sec = btn.closest('.sec') || btn.parentNode;
  sec.querySelectorAll('.amt').forEach(function (a) { a.textContent = moneyShown ? a.getAttribute('data-v') : '$ ••'; });
  btn.textContent = moneyShown ? 'Hide amounts' : 'Show amounts';
  btn.setAttribute('aria-pressed', moneyShown ? 'true' : 'false');
}

// The card registry
var CARDS = [
  {
    id: 'k-need',
    title: 'Needs you',
    about: 'Questions, reviews, memory notes and failing jobs that are waiting on you.',
    cls: 'k-need',
    dataFields: ['needsYou'],
    render: function(h) {
      const sec = HELPERS.sec, item = HELPERS.item, ago = HELPERS.ago, fold = HELPERS.fold, open = HELPERS.open;
      const el = HELPERS.el;
      const h2 = HELPERS.h2;
      const engineName = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
      const kindLabel = { ask: 'asked you in chat', question: 'question', review: 'review', waiting: 'waiting on you', testing: 'testing', memory: 'memory', session: 'coding session', watch: 'watch failing' };
      const cardHref = (c) => `#/code?card=${encodeURIComponent(`${c.projectId}/${c.id}`)}`;

      let primaryUsed = false;
      const goTo = (n) => {
        const pri = !primaryUsed && (n.kind === 'ask' || n.kind === 'memory' || n.card || n.link);
        if (pri) primaryUsed = true;
        const cls = pri ? 'btn pri' : 'btn';
        return n.kind === 'ask' ? el('a', { class: cls, href: '#/chat', text: 'Answer' })
          : n.kind === 'memory' ? el('button', { class: cls, type: 'button', text: 'Review', onclick: HELPERS.openMemory })
            : n.kind === 'watch' ? el('button', { class: cls, type: 'button', text: 'Look', onclick: () => HELPERS.openSettings('schedules') })
              : n.card ? el('a', { class: cls, href: cardHref(n.card), text: 'Open card' })
                : n.link ? el('a', { class: cls, href: HELPERS.go(n.link), text: 'Open' }) : null;
      };

      const GROUPS = [
        ['ask', 'Question in chat', 'Questions in chat'],
        ['board', 'Board card to look at', 'Board cards to look at'],
        ['memory', 'Memory note to approve', 'Memory notes to approve'],
        ['doc', 'Document question', 'Document questions'],
        ['session', 'Coding session waiting', 'Coding sessions waiting'],
        ['watch', 'Failing job', 'Failing jobs']
      ];
      const groupOf = (n) => (n.kind === 'ask' ? 'ask' : n.kind === 'memory' ? 'memory' : n.kind === 'watch' ? 'watch' : n.kind === 'session' ? 'session' : n.card || ['review', 'testing', 'waiting'].includes(n.kind) ? 'board' : 'doc');

      const needRow = (n) => item('amber', [el('b', { text: n.title }), el('small', { text: [kindLabel[n.kind] || n.kind, n.project].filter(Boolean).join(', ') })], goTo(n), {}, n.dismiss, n.title);

      const sorted = [...h.needsYou].sort((a, b) => GROUPS.findIndex((g) => g[0] === groupOf(a)) - GROUPS.findIndex((g) => g[0] === groupOf(b)));

      if (!sorted.length) return [el('p', { class: 'empty', text: 'Nothing needs you right now.' })];
      if (sorted.length <= 3) return sorted.map(needRow);

      return GROUPS.map(([key, one, many], gi) => {
        const list = sorted.filter((n) => groupOf(n) === key);
        if (!list.length) return null;
        const d = el('details', { class: 'dgroup', open: gi === GROUPS.findIndex((g) => sorted.some((n) => groupOf(n) === g[0])) ? '' : null },
          el('summary', {}, el('span', { class: 'gn', text: String(list.length) }), el('span', { class: 'gl', text: list.length === 1 ? one : many }), el('span', { class: 'gp', text: list[0].title })));
        HELPERS.keepOpen(d, `need-${key}`);
        d.append(...list.map(needRow));
        return d;
      }).filter(Boolean);
    },
    count: (h) => h.needsYou.length
  },
  {
    id: 'k-run',
    title: 'In flight',
    about: 'Board cards and coding sessions that are working right now, and where you left off.',
    cls: 'k-run',
    dataFields: ['running', 'otherSessions', 'inProgress', 'whereWasI'],
    render: function(h) {
      const item = HELPERS.item, ago = HELPERS.ago, fold = HELPERS.fold, open = HELPERS.open, el = HELPERS.el;
      const board = h.running.map((r) => item('green', [el('b', { text: r.title }), el('small', { text: [r.agent, r.project, r.of ? `${r.done} of ${r.of}` : null].filter(Boolean).join(', ') })],
        r.card ? el('a', { class: 'btn quiet', href: `#/code?card=${encodeURIComponent(`${r.card.projectId}/${r.card.id}`)}`, text: 'Open card' }) : null));
      const os = h.otherSessions ?? { items: [], counts: {} };
      const engineName = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
      const tone = { working: 'green', 'needs-you': 'amber', recent: 'blue' };
      const word = { working: 'working', 'needs-you': 'waiting for you', recent: 'active', idle: 'idle' };
      const sessions = os.items.filter((s) => s.activity === 'working' || s.activity === 'recent').map((s) => item(tone[s.activity], [el('b', { text: `${engineName[s.engine] ?? s.engine}${s.hosted ? ' via Omnigent' : ''}` }), el('small', { text: `${s.label}, ${ago(Math.max(0, (Date.parse(h.generatedAt) - Date.parse(s.at)) / 1000))}` })], el('span', { class: 'state', text: word[s.activity] })));
      const quiet = h.inProgress?.length ? el('details', { class: 'idle' }, el('summary', { text: `${h.inProgress.length} Board card${h.inProgress.length === 1 ? '' : 's'} in progress with no agent attached` }),
        ...h.inProgress.map((c) => item('', [el('b', { text: c.title }), el('small', { text: [c.agent, c.project].filter(Boolean).join(', ') })], el('a', { class: 'btn quiet', href: `#/code?card=${encodeURIComponent(`${c.card.projectId}/${c.card.id}`)}`, text: 'Open card' })))) : null;
      const totals = Object.entries(os.counts).map(([k, v]) => `${engineName[k] ?? k} ${v.week}`).join(', ');
      const rows = [...board, ...sessions];
      const where = h.whereWasI.length ? fold(h.whereWasI.map((w, i) => item('', [el('b', { text: w.label }), el('small', { text: `${w.workspace === 'grade' ? 'Grading' : 'Writing'}${w.detail ? ', ' + w.detail : ''}` })], el('a', { class: i ? 'btn quiet' : 'btn', href: HELPERS.go(w.link), text: 'Resume' }), { class: 'item rowlink', onclick: open(HELPERS.go(w.link)) }, w.dismiss, w.label)), 3) : [];
      return [
        ...(rows.length ? rows : [el('p', { class: 'empty quiet', text: 'Nothing is running right now.' })]),
        quiet,
        where.length ? el('h3', { class: 'subh', text: 'Pick up where you left off' }) : null,
        ...where,
        totals ? el('p', { class: 'foot', title: 'Working and waiting are known for Claude Code sessions with the Neon hook, for OpenCode with its plugin, and for Codex run through Omnigent. Active means a session file changed in the last 10 minutes.', text: `Sessions in the last 7 days: ${totals}.` }) : null
      ];
    },
    count: (h) => h.running.length + (h.otherSessions?.items ?? []).filter((x) => x.activity === 'working').length
  },
  {
    id: 'k-up',
    title: 'Today',
    about: 'Your to-dos and calendar for the next week, with Done and Park buttons.',
    cls: 'k-up',
    dataFields: ['upcoming', 'generatedAt'],
    render: function(h) {
      const item = HELPERS.item, el = HELPERS.el, fold = HELPERS.fold, act = HELPERS.act, ago = HELPERS.ago;
      const nowMs = Date.parse(h.generatedAt);
      const whenShort = HELPERS.whenShort;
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
      return up;
    },
    count: (h) => h.upcoming.overdue ? `${h.upcoming.overdue} overdue` : ''
  },
  {
    id: 'k-done',
    title: 'Done',
    about: 'What got finished in the last day and week, counted from dated records.',
    cls: 'k-done',
    dataFields: ['done'],
    render: function(h) {
      const item = HELPERS.item, el = HELPERS.el, ago = HELPERS.ago;
      const dn = h.done;
      const DONE_KINDS = [['card', 'Board cards'], ['todo', 'to-dos'], ['paper', 'papers graded'], ['memory', 'memory notes'], ['answer', 'questions answered'], ['feedback', 'feedback exported']];
      if (!dn) return [el('p', { class: 'empty', text: 'Completion records are not available right now.' })];
      const top = Math.max(1, ...dn.strip.map((d) => d.total));
      const bars = el('div', { class: 'spark', role: 'img', 'aria-label': `Finished per day, last 7 days: ${dn.strip.map((d) => `${d.label} ${d.total}`).join(', ')}` }, dn.strip.map((d, i) => el('span', { class: `sp ${i === dn.strip.length - 1 ? 'now' : ''}`, title: `${d.label}: ${d.total}` }, el('i', { style: `height:${d.total ? Math.max(12, Math.round((d.total / top) * 100)) : 4}%` }), el('em', { text: d.label.slice(0, 1) }))));
      const chips = DONE_KINDS.filter(([k]) => dn.counts[k]).map(([k, label]) => el('span', { class: 'dchip' }, el('b', { text: String(dn.counts[k]) }), ` ${label}`));
      const nowMs = Date.parse(h.generatedAt);
      return [
        el('div', { class: 'dnhead' }, el('div', { class: 'dnbig' }, el('b', { text: String(dn.total) }), el('span', { text: dn.total === 1 ? 'thing finished' : 'things finished' }), el('small', { text: dn.window.label.toLowerCase() })), bars),
        chips.length ? el('div', { class: 'dchips' }, ...chips) : el('p', { class: 'empty quiet', text: `Nothing finished in the ${dn.window.label.toLowerCase()} yet.` }),
        ...dn.cards.slice(0, 3).map((c) => item('', [el('b', { text: c.title }), el('small', { text: `Board card moved to Done, ${c.project}, ${ago(Math.max(0, (nowMs - Date.parse(c.at)) / 1000))}` })], null)),
        el('p', { class: 'foot', title: "Counted from the shell's own dated logs: to-dos and memory notes you decided here, Board cards an assistant moved to Done, papers graded (a count only), feedback exported, questions you answered in chat. Cards you drag to Done by hand on the Board have no completion time, so they are not counted. Agent runs are not part of the total.", text: `This week: ${dn.weekTotal}${dn.counts.run ? ` · agent runs finished in 24 h: ${dn.counts.run}` : ''}` }),
      ];
    },
    count: (h) => h.done ? 'last 24 h' : ''
  },
  {
    // The Lab card: one line collapsed, the whole state of the lab opened. Drawn by lab-card.js (window.NEON_LAB), which keeps every section independent.
    id: 'k-dev',
    title: 'Lab',
    about: 'Devices, watches, model slots and plan quotas across the lab.',
    cls: 'k-dev',
    dataFields: ['devices', 'watches', 'slots', 'quotas', 'addons', 'problems'],
    render: function(h) {
      const el = HELPERS.el;
      try {
        return window.NEON_LAB.render(h, { el, ago: HELPERS.ago, keepOpen: HELPERS.keepOpen, meter: HELPERS.meter, quotaSub: HELPERS.quotaSub, api: HELPERS.labApi, reload: HELPERS.reload });
      } catch (e) {
        return [el('p', { class: 'empty', text: 'Lab state unavailable.' })];
      }
    },
    count: (h) => { try { const n = window.NEON_LAB.attention(h); return n ? `${n} to look at` : ''; } catch (e) { return ''; } }
  },
  {
    // Money at a glance, read-only from Money Matters. Amounts stay hidden until Show amounts is pressed.
    // h.money: null (not connected) | { error } | { asOf, stale, fun: { left, of } | null, pace: { spent, budget, dayOfMonth, daysInMonth } | null, due: [{ name, amount, date }] }
    id: 'k-money',
    title: 'Money',
    about: 'Fun money left, spending pace for the month and bills due this week. Amounts stay hidden until you tap Show.',
    cls: 'k-money',
    dataFields: ['money', 'generatedAt'],
    render: function(h) {
      const el = HELPERS.el, item = HELPERS.item, ago = HELPERS.ago;
      const m = h.money;
      if (!m) return [el('p', { class: 'empty', text: 'Money Matters is not connected to Neon yet.' })];
      if (m.error) return [el('p', { class: 'empty', text: 'Money Matters did not answer just now.' })];
      const nowMs = Date.parse(h.generatedAt);
      const out = [];
      const age = m.asOf ? ago(Math.max(0, (nowMs - Date.parse(m.asOf)) / 1000)) : null;
      out.push(el('div', { class: 'mhead' },
        // the age dates the fun-money figure (the ledger behind it), not the bank feeds in general: Money Matters' own bank data can be current while that ledger is not
        el('small', { class: m.stale ? 'stale' : '', text: age && m.fun ? `Fun money last updated ${age}${m.stale ? ', may be out of date' : ''}` : '' }),
        el('button', { class: 'btn quiet', type: 'button', 'aria-pressed': moneyShown ? 'true' : 'false', text: moneyShown ? 'Hide amounts' : 'Show amounts', onclick: (e) => revealMoney(e.currentTarget) })));
      if (m.fun) out.push(el('div', { class: 'mrow' }, el('span', { text: 'Fun money left' }), el('b', {}, amt(m.fun.left), m.fun.of != null ? el('small', {}, ' of ', amt(m.fun.of)) : null)));
      if (m.pace && m.pace.budget > 0) {
        const pct = Math.max(0, Math.min(100, Math.round((m.pace.spent / m.pace.budget) * 100)));
        const dayPct = m.pace.daysInMonth ? Math.round((m.pace.dayOfMonth / m.pace.daysInMonth) * 100) : null;
        const ahead = dayPct != null && pct > dayPct + 5;
        out.push(el('div', { class: `mpace ${ahead ? 'warn' : 'ok'}` },
          el('div', { class: 'mrow' }, el('span', { text: 'Spent this month' }), el('b', {}, amt(m.pace.spent), el('small', {}, ' of ', amt(m.pace.budget)))),
          el('div', { class: 'mbar', role: 'img', 'aria-label': `${pct}% of the month's budget spent${dayPct != null ? `, ${dayPct}% of the month gone` : ''}` },
            el('i', { style: `width:${pct}%` }), dayPct != null ? el('em', { class: 'today', style: `left:${dayPct}%`, title: 'today' }) : null),
          el('small', { text: dayPct == null ? `${pct}% of budget` : ahead ? `${pct}% spent, ${dayPct}% of the month gone: running ahead` : `${pct}% spent, ${dayPct}% of the month gone: on pace` })));
      }
      const due = (m.due || []).slice(0, 4);
      if (due.length) {
        out.push(el('h3', { class: 'subh', text: 'Due in the next 7 days' }));
        for (const d of due) out.push(item('', [el('b', { text: d.name }), el('small', { text: d.date })], amt(d.amount)));
      }
      if (out.length === 1) out.push(el('p', { class: 'empty quiet', text: 'Nothing to show yet.' }));
      out.push(el('p', { class: 'foot' }, el('a', { href: '#/money', text: 'Open Money Matters' }))); // the Money Matters tab
      return out;
    },
    count: (h) => (h.money && h.money.due && h.money.due.length ? `${h.money.due.length} due this week` : '')
  },
  {
    // Plans and goals, from Neon's own goals store. An objective can be sent to the to-do list; checking the to-do off there marks the objective done.
    // h.goals: null (unavailable) | { items: [{ id, title, why, horizon, objectives: [{ id, text, done, todo: { entity, uid } | null }] }] }
    id: 'k-goals',
    title: 'Plans and goals',
    about: 'What you are working toward, each goal broken into objectives you can send to your to-do list.',
    cls: 'k-goals',
    dataFields: ['goals'],
    render: function(h) {
      const el = HELPERS.el, item = HELPERS.item, act = HELPERS.act;
      const g = h.goals;
      if (!g) return [el('p', { class: 'empty', text: 'Goals are not available right now.' })];
      if (!g.items.length) return [el('p', { class: 'empty', text: 'No goals yet. Tell Neon in chat, for example "new goal: finish the methods chapter by December".' }), el('p', { class: 'foot' }, el('a', { href: '#/plans', text: 'Open Plans and goals →' }))];
      const HORIZON = { week: 'this week', month: 'this month', term: 'this term', year: 'this year' };
      const rendered = g.items.map((goal, gi) => {
        const objs = goal.objectives || [];
        const done = objs.filter((o) => o.done).length;
        const next = objs.find((o) => !o.done);
        const d = el('details', { class: 'dgroup goal', open: gi === 0 ? '' : null },
          el('summary', {},
            el('span', { class: 'gn', text: objs.length ? `${done} of ${objs.length}` : '—' }),
            el('span', { class: 'gl', text: goal.title }),
            el('span', { class: 'gp', text: next ? `Next: ${next.text}` : objs.length ? 'All objectives done' : 'No objectives yet' })));
        if (HELPERS.keepOpen) HELPERS.keepOpen(d, `goal-${goal.id}`);
        const meta = [goal.horizon ? HORIZON[goal.horizon] || goal.horizon : null, goal.why].filter(Boolean).join(' · ');
        if (meta) d.append(el('p', { class: 'why', text: meta }));
        if (objs.length) d.append(el('div', { class: 'gbar', role: 'img', 'aria-label': `${done} of ${objs.length} objectives done` }, el('i', { style: `width:${Math.round((done / objs.length) * 100)}%` })));
        for (const o of objs) {
          let row;
          const action = o.done ? null
            : o.todo ? el('span', { class: 'state', text: 'on your to-dos' })
              : el('button', { class: 'btn quiet', type: 'button', text: 'Send to to-dos', 'aria-label': `Send to to-dos: ${o.text}`, onclick: (e) => act(row, e.currentTarget, '/actions/goals/send', { goal: goal.id, objective: o.id }) });
          const cards = o.cards || [];
          const boardNote = cards.length ? cards.some((c) => c.unavailable) ? ' · Board status unavailable' : cards.some((c) => c.missing) ? ' · linked card missing' : ` · ${cards.filter((c) => c.columnId === 'done').length}/${cards.length} Board cards done` : '';
          row = item(o.done ? '' : o.todo ? 'blue' : '', [el(o.done ? 's' : 'b', { text: o.text }), el('small', { text: `${o.done ? 'done' : o.todo ? 'linked to a to-do' : 'objective'}${boardNote}` })], action);
          d.append(row);
        }
        return d;
      });
      rendered.push(el('p', { class: 'foot' }, el('a', { href: '#/plans', text: 'Open plans and linked Board work →' })));
      return rendered;
    },
    count: (h) => (h.goals && h.goals.items.length ? `${h.goals.items.length} active` : '')
  }
];

// The places on Home, in phone order, and what the editor calls them. Keep in step with core/home/cards.json.
var PLACES = ['need', 'today', 'done', 'run', 'lab'];
var PLACE_LABEL = { need: 'Top left', today: 'Top right', done: 'Bottom left', run: 'Bottom right', lab: 'Wide strip' };
var DEFAULT_LAYOUT = { v: 2, places: { need: 'k-need', today: 'k-up', done: 'k-done', run: 'k-run', lab: 'k-dev' } };
function copyLayout(layout) { return { v: 2, places: Object.assign({}, (layout || DEFAULT_LAYOUT).places) }; }

// Get the card definition by id
function getCard(id) {
  return CARDS.find((c) => c.id === id);
}

// A places layout: v 2, only known places, each a known card or null, no card twice.
function validateLayout(layout) {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout) || layout.v !== 2 || !layout.places || typeof layout.places !== 'object') return false;
  var known = new Set(CARDS.map((c) => c.id)), seen = new Set();
  return Object.keys(layout.places).every((p) => {
    var id = layout.places[p];
    if (PLACES.indexOf(p) < 0) return false;
    if (id === null) return true;
    if (typeof id !== 'string' || !known.has(id) || seen.has(id)) return false;
    seen.add(id); return true;
  });
}

// [{ place, id }] for every filled place, in phone order.
function placed(layout) {
  var places = (layout || DEFAULT_LAYOUT).places;
  return PLACES.filter((p) => places[p] && getCard(places[p])).map((p) => ({ place: p, id: places[p] }));
}

// Card ids on Home, in phone order.
function getVisibleCards(layout) {
  return placed(layout).map((x) => x.id);
}

// Cards in no place: what the editor offers to add.
function library(layout) {
  var used = new Set(getVisibleCards(layout));
  return CARDS.filter((c) => !used.has(c.id));
}

// Put a card (or null) in a place; returns a new layout. A card already elsewhere swaps with what was here.
function putCard(layout, place, id) {
  var next = copyLayout(layout);
  if (PLACES.indexOf(place) < 0) return next;
  var from = id ? PLACES.find((p) => next.places[p] === id) : null;
  if (from && from !== place) next.places[from] = next.places[place] || null;
  next.places[place] = id || null;
  return next;
}

window.NEON_CARDS = { CARDS, PLACES, PLACE_LABEL, DEFAULT_LAYOUT, setHelpers, getCard, getVisibleCards, validateLayout, placed, library, putCard, copyLayout };
})();
