'use strict';
(function () {
// Home card registry. Each card declares its id, title, render function, and which
// data fields it needs from the home payload. Cards are independently editable and
// interchangeable. The default layout is the four cards in their current order.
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

// The card registry
var CARDS = [
  {
    id: 'k-need',
    title: 'Needs you',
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
    cls: 'k-up',
    area: 'today', // the desk grid calls this place "today"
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
    cls: 'k-dev',
    area: 'lab', // the desk grid place (the others use their id without "k-")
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
  }
];

// Default layout: all cards in this order
var DEFAULT_LAYOUT = CARDS.map((c) => ({ id: c.id, show: true }));

// A saved layout that predates a card (it has no entry for it) gets that card added at the end, shown. Entries already saved keep their order and show flag.
function mergeLayout(layout) {
  var known = new Set(CARDS.map((c) => c.id));
  var kept = (layout || []).filter((l) => l && known.has(l.id));
  var have = new Set(kept.map((l) => l.id));
  return kept.concat(CARDS.filter((c) => !have.has(c.id)).map((c) => ({ id: c.id, show: true })));
}

// Get the card definition by id
function getCard(id) {
  return CARDS.find((c) => c.id === id);
}

// Get card ids in layout order, filtering by show flag
function getVisibleCards(layout) {
  var order = layout || DEFAULT_LAYOUT;
  return order.filter((l) => l.show).map((l) => l.id);
}

// Validate a layout: ensure all entries reference known cards
function validateLayout(layout) {
  if (!Array.isArray(layout)) return false;
  var known = new Set(CARDS.map((c) => c.id));
  return layout.every((l) => l && typeof l.id === 'string' && known.has(l.id) && typeof l.show === 'boolean');
}

window.NEON_CARDS = { CARDS, DEFAULT_LAYOUT, setHelpers, getCard, getVisibleCards, validateLayout, mergeLayout };
})();
