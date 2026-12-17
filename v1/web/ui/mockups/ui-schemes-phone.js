// Phone-only pieces of the Ambient UI mockup: the radial dome page switcher and the chat
// scroll helpers (jump to latest, day dividers, jump-to-time picker, scrub rail).
// Desktop and tablet never import anything from here into their layouts.

// ---------------------------------------------------------------------------
// Radial dome
// ---------------------------------------------------------------------------

const HOLD_MS = 450;
const ARC_RADIUS = 116;
const ARC_ANGLES = [162, 126, 90, 54, 18]; // one slot per page, left to right

function voiceStateFor(appState) {
  if (appState.radialHeld || appState.neonState === 'listening') return 'listening';
  if (appState.neonState === 'thinking' || appState.neonState === 'working') return 'thinking';
  return appState.neonState === 'speaking' ? 'speaking' : 'idle';
}

// Repaints whichever dome is on screen now. The app rebuilds its DOM on many events, so
// gesture handlers must not hold on to the element they started on.
function paintDome(appState) {
  document.querySelectorAll('.nd-radial').forEach((el) => {
    const open = Boolean(appState.radialOpen);
    el.classList.toggle('fan-open', open);
    el.dataset.voiceState = voiceStateFor(appState);
    el.querySelector('.nd-label').textContent = appState.radialHeld ? 'Listening' : el.dataset.pageLabel;
    el.querySelector('.nd-key').setAttribute('aria-expanded', open ? 'true' : 'false');
    el.querySelectorAll('.nd-item').forEach((item) => { item.tabIndex = open ? 0 : -1; });
  });
}

// Set when a touch or mouse gesture ends, so the click that trails it is not handled twice.
let pointerEndedAt = 0;

let escBound = false;
function bindEscape(appState) {
  if (escBound) return;
  escBound = true;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !appState.radialOpen) return;
    appState.radialOpen = false;
    paintDome(appState);
  });
}

// badgeFor(page) returns { text, need } or null.
export function buildPhoneDome(ctx, { pages, badgeFor }) {
  const { h, appState, setPage, pushToast, stage } = ctx;
  const activeId = appState.pendingPage || appState.page;
  const active = pages.find((p) => p.id === activeId) || pages[0];

  // Count of things waiting on other pages (approvals on Home, unread chat).
  let waiting = 0;
  let needsYou = false;
  pages.forEach((p) => {
    if (p.id === active.id || (p.id !== 'home' && p.id !== 'chat')) return;
    const badge = badgeFor(p);
    if (!badge) return;
    waiting += Number(badge.text) || 0;
    needsYou = needsYou || badge.need;
  });

  const toggle = () => {
    appState.radialOpen = !appState.radialOpen;
    paintDome(appState);
  };

  const scrim = h('button', {
    class: 'nd-scrim',
    type: 'button',
    tabindex: '-1',
    'aria-label': 'Close page menu',
    onclick: () => { appState.radialOpen = false; paintDome(appState); },
  });

  const fan = h('nav', { class: 'nd-fan', 'aria-label': 'Pages' },
    pages.map((p, i) => {
      const angle = (ARC_ANGLES[i] ?? 90) * Math.PI / 180;
      const badge = badgeFor(p);
      return h('button', {
        class: `nd-item ${p.id === active.id ? 'on' : ''}`.trim(),
        type: 'button',
        'data-nav-page': p.id,
        style: {
          '--x': `${(Math.cos(angle) * ARC_RADIUS).toFixed(1)}px`,
          '--y': `${(-Math.sin(angle) * ARC_RADIUS).toFixed(1)}px`,
          transitionDelay: `${i * 22}ms`,
        },
        onclick: () => {
          appState.radialOpen = false;
          paintDome(appState);
          setPage(p.id);
        },
      },
        h('span', { class: 'nd-item-ico', 'aria-hidden': 'true', text: p.ico }),
        h('span', { text: p.label }),
        badge ? h('span', { class: `mob-nav-badge ${badge.need ? 'need' : ''}`.trim(), text: badge.text }) : null,
      );
    }),
  );

  const key = h('button', {
    class: 'nd-key',
    type: 'button',
    'aria-label': `${active.label}. Tap to change page, hold to talk.`,
    oncontextmenu: (e) => e.preventDefault(),
    onclick: () => { if (Date.now() - pointerEndedAt > 500) toggle(); }, // keyboard activation
    onpointerdown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const timer = setTimeout(() => {
        appState.radialHeld = true;
        appState.radialOpen = false;
        paintDome(appState);
        stage.setState('listening');
      }, HOLD_MS);
      const end = (ev) => {
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        clearTimeout(timer);
        pointerEndedAt = Date.now();
        if (appState.radialHeld) {
          appState.radialHeld = false;
          paintDome(appState);
          stage.setState(appState.neonState);
          pushToast({ text: 'Released', detail: 'In the live app, holding the dome talks to Neon.' });
          return;
        }
        if (ev.type === 'pointerup' && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 24) toggle();
      };
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    },
  },
    h('span', { class: 'nd-ring', 'aria-hidden': 'true' }),
    h('span', { class: 'nd-mic', 'aria-hidden': 'true', text: '🎙' }),
    h('span', { class: 'nd-label', text: appState.radialHeld ? 'Listening' : active.label }),
    waiting > 0 ? h('span', { class: `nd-count ${needsYou ? 'need' : ''}`.trim(), text: String(waiting) }) : null,
  );
  key.setAttribute('aria-expanded', appState.radialOpen ? 'true' : 'false');
  fan.querySelectorAll('.nd-item').forEach((item) => { item.tabIndex = appState.radialOpen ? 0 : -1; });

  bindEscape(appState);
  return h('div', {
    class: `nd-radial ${appState.radialOpen ? 'fan-open' : ''}`.trim(),
    'data-voice-state': voiceStateFor(appState),
    'data-page-label': active.label,
  }, scrim, fan, key);
}

// Holds the room at the bottom of the deck that the dome sits over.
export function buildPhoneDomeFloor(ctx) {
  return ctx.h('div', { class: 'nd-floor', 'aria-hidden': 'true' });
}

// ---------------------------------------------------------------------------
// Chat history: timestamps, day groups, sample messages
// ---------------------------------------------------------------------------

const MIN = 60 * 1000;
const NEAR_BOTTOM = 48;

// Sample history so the time index has something to index. Minutes ago, role, text.
const SAMPLE_HISTORY = [
  [1620, 'me', 'What is still open on the Ambient UI?'],
  [1618, 'neon', 'Three things: how you move between pages on a phone, how chat scrolls, and wiring the screens to real data.'],
  [1380, 'me', 'Remind me to charge the headset tonight.'],
  [1378, 'neon', 'Done. I will bring it up this evening.'],
  [360, 'me', 'Morning. Anything that needs me today?'],
  [358, 'neon', 'One approval on Home and one project step waiting on a choice. Neither is urgent.'],
  [180, 'me', 'Short version of the GPU node, please.'],
  [178, 'neon', 'Both cards are idle and the speech service is up. These are sample numbers for the mockup.'],
  [45, 'me', 'Try the phone layout with a smaller button.'],
  [43, 'neon', 'Smaller dome with the page name on it. Scroll this chat to try the time index.'],
];

const KNOWN_AGE_MIN = { m1: 8, m2: 7 };

function stampOf(m) {
  if (!m.at) m.at = Date.now() - (KNOWN_AGE_MIN[m.id] || 0) * MIN;
  return m.at;
}

function dayLabel(at) {
  const day = new Date(at).toDateString();
  if (day === new Date().toDateString()) return 'Today';
  if (day === new Date(Date.now() - 24 * 60 * MIN).toDateString()) return 'Yesterday';
  return new Date(at).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

const clockLabel = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const hourLabel = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric' });

function usesSample(appState) {
  return appState.activeThread === 't-ambient' && appState.messages.some((m) => m.id === 'm1');
}

function collectMessages(appState) {
  if (!usesSample(appState)) return appState.messages;
  if (!appState.pcHistory) {
    const now = Date.now();
    appState.pcHistory = SAMPLE_HISTORY.map(([age, role, text], i) => ({
      id: `pc-h${i}`,
      role,
      text,
      engine: role === 'neon' ? 'Auto · Neon' : undefined,
      at: now - age * MIN,
      sample: true,
    }));
  }
  return [...appState.pcHistory, ...appState.messages, ...(appState.pcIncoming || [])]
    .map((m, i) => ({ m, i, at: stampOf(m) }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map((x) => x.m);
}

function buildTimedBubble(ctx, m) {
  const el = ctx.buildMessageBubble(m);
  const at = stampOf(m);
  el.dataset.at = String(at);
  el.querySelector('.msg-head-row')?.append(ctx.h('span', { class: 'pc-time', text: clockLabel(at) }));
  // Sample history is not in app state, so its edit and regenerate buttons would do nothing.
  if (m.sample) el.querySelector('.msg-actions')?.remove();
  return el;
}

function appendToFeed(ctx, feed, m) {
  if (m.role === 'system-compact') {
    feed.append(ctx.buildMessageBubble(m));
    return;
  }
  const at = stampOf(m);
  const day = new Date(at).toDateString();
  let group = feed.lastElementChild;
  if (!group || group.dataset?.day !== day) {
    group = ctx.h('div', { class: 'pc-day', 'data-day': day },
      ctx.h('button', { class: 'pc-day-chip', type: 'button', 'aria-label': `${dayLabel(at)}, jump to a time` },
        ctx.h('span', { text: dayLabel(at) }),
        ctx.h('span', { 'aria-hidden': 'true', text: '▾' }),
      ),
    );
    feed.append(group);
  }
  group.append(buildTimedBubble(ctx, m));
}

export function fillPhoneChatFeed(ctx, feed) {
  collectMessages(ctx.appState).forEach((m) => appendToFeed(ctx, feed, m));
}

// One entry per hour that has messages.
function timeBlocks(feed) {
  const blocks = [];
  let last = '';
  feed.querySelectorAll('.msg[data-at]').forEach((el) => {
    const at = Number(el.dataset.at);
    const day = new Date(at).toDateString();
    const id = `${day} ${new Date(at).getHours()}`;
    if (id !== last) {
      last = id;
      blocks.push({ el, at, day, count: 0, preview: '', hasMine: false });
    }
    const block = blocks[blocks.length - 1];
    block.count += 1;
    const mine = el.classList.contains('me');
    if (!block.preview || (mine && !block.hasMine)) {
      block.preview = el.querySelector('.msg-spoken-head')?.textContent || '';
      block.hasMine = mine;
    }
  });
  return blocks;
}

// ---------------------------------------------------------------------------
// Jump to latest, jump-to-time picker, scrub rail
// ---------------------------------------------------------------------------

let demoTimer = null;

// Once per session, a sample reply lands while you are scrolled up, to show the count.
function scheduleSampleReply(ctx, key) {
  const { appState } = ctx;
  if (demoTimer || appState.pcIncoming?.length || !usesSample(appState)) return;
  demoTimer = setTimeout(() => {
    demoTimer = null;
    const feed = document.querySelector('.mob-chat-feed');
    if (!feed || appState.pcScroll?.[key]?.atBottom !== false || !usesSample(appState)) return;
    const reply = {
      id: ctx.nextMsgId(),
      role: 'neon',
      engine: 'Auto · Neon',
      at: Date.now(),
      sample: true,
      text: 'Sample reply, added so you can see the new-message count on the jump button.',
    };
    appState.pcIncoming = [reply];
    appendToFeed(ctx, feed, reply);
    feed.dispatchEvent(new Event('scroll'));
  }, 3500);
}

// Takes a feed already in place inside its parent and wraps it with the scroll helpers.
// index: true also adds the jump-to-time picker and the scrub rail.
export function enhancePhoneChatFeed(ctx, feed, key, { index = false } = {}) {
  const { h, appState } = ctx;
  if (!appState.pcScroll) appState.pcScroll = {};
  const st = appState.pcScroll[key] || (appState.pcScroll[key] = { atBottom: true, top: 0, seen: 0, total: 0 });
  const bubbles = () => feed.querySelectorAll('.msg');
  const smooth = () => (document.documentElement.classList.contains('reduced-motion') ? 'auto' : 'smooth');

  // Sending something yourself always takes you to the newest message.
  const current = [...bubbles()];
  if (st.total && current.slice(st.total).some((el) => el.classList.contains('me'))) st.atBottom = true;
  st.total = current.length;
  if (st.atBottom) st.seen = current.length;

  const newCount = h('span', { class: 'pc-jump-n' });
  const jump = h('button', {
    class: 'pc-jump',
    type: 'button',
    'aria-label': 'Jump to latest message',
    onclick: () => feed.scrollTo({ top: feed.scrollHeight, behavior: smooth() }),
  }, h('span', { text: '↓ Latest' }), newCount);

  const wrap = h('div', { class: 'pc-wrap' });
  feed.replaceWith(wrap);
  wrap.append(feed, jump);

  let quiet = true; // true while we are the ones moving the feed
  let dragging = false;
  let idleTimer = null;
  let rail = null;
  let railLabel = null;
  let ticks = [];

  const sync = () => {
    if (!feed.clientHeight) return;
    const max = feed.scrollHeight - feed.clientHeight;
    st.top = feed.scrollTop;
    st.atBottom = max - feed.scrollTop <= NEAR_BOTTOM;
    if (st.atBottom) st.seen = bubbles().length;
    jump.classList.toggle('show', !st.atBottom);
    jump.tabIndex = st.atBottom ? -1 : 0;
    const fresh = bubbles().length - st.seen;
    newCount.textContent = fresh > 0 ? `${fresh} new` : '';
  };

  const buildTicks = () => {
    if (!rail || !feed.clientHeight) return;
    const blocks = timeBlocks(feed);
    const height = feed.scrollHeight || 1;
    rail.replaceChildren();
    let day = '';
    ticks = blocks.map((block) => {
      const at = Math.min(1, block.el.offsetTop / height);
      const tick = h('span', { class: `pc-tick ${block.day !== day ? 'day' : ''}`.trim(), style: { top: `${(at * 100).toFixed(2)}%` } });
      day = block.day;
      rail.append(tick);
      return { ...block, pos: at, tick };
    });
    wrap.classList.toggle('has-rail', ticks.length > 1 && feed.scrollHeight - feed.clientHeight > 40);
  };

  const showRail = () => {
    wrap.classList.add('scrolling');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!dragging) wrap.classList.remove('scrolling'); }, 1600);
  };

  const goTo = (block, behavior) => {
    feed.scrollTo({ top: Math.max(0, block.el.offsetTop - 36), behavior });
  };

  if (index) {
    railLabel = h('div', { class: 'pc-rail-label', 'aria-hidden': 'true' });
    rail = h('div', { class: 'pc-rail', 'aria-hidden': 'true' });

    const scrub = (clientY) => {
      const box = rail.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (clientY - box.top) / box.height));
      let best = ticks[0];
      ticks.forEach((t) => { if (Math.abs(t.pos - pos) < Math.abs(best.pos - pos)) best = t; });
      if (!best) return;
      ticks.forEach((t) => t.tick.classList.toggle('on', t === best));
      railLabel.textContent = `${dayLabel(best.at)} · ${hourLabel(best.at)}`;
      railLabel.style.top = `${Math.max(16, Math.min(box.height - 16, best.pos * box.height)) + rail.offsetTop}px`;
      goTo(best, 'auto');
    };
    const release = () => {
      if (!dragging) return;
      dragging = false;
      wrap.classList.remove('dragging');
      showRail();
    };
    rail.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      rail.setPointerCapture(e.pointerId);
      wrap.classList.add('dragging');
      scrub(e.clientY);
    });
    rail.addEventListener('pointermove', (e) => { if (dragging) scrub(e.clientY); });
    rail.addEventListener('pointerup', release);
    rail.addEventListener('pointercancel', release);
    rail.addEventListener('lostpointercapture', release);

    const picker = h('div', { class: 'pc-picker', role: 'dialog', 'aria-label': 'Jump to a time' });
    const closePicker = () => {
      appState.pcPicker = null;
      wrap.classList.remove('picking');
    };
    const openPicker = (day) => {
      appState.pcPicker = key;
      const rows = [];
      let heading = '';
      timeBlocks(feed).forEach((block) => {
        if (block.day !== heading) {
          heading = block.day;
          rows.push(h('div', { class: 'pc-picker-day', 'data-picker-day': block.day, text: dayLabel(block.at) }));
        }
        rows.push(h('button', {
          class: 'pc-picker-row',
          type: 'button',
          onclick: () => {
            closePicker();
            goTo(block, smooth());
            block.el.classList.add('pc-flash');
            setTimeout(() => block.el.classList.remove('pc-flash'), 1800);
          },
        },
          h('span', { class: 'pc-picker-time', text: clockLabel(block.at) }),
          h('span', { class: 'pc-picker-preview', text: block.preview }),
          h('span', { class: 'pc-picker-count', text: String(block.count) }),
        ));
      });
      const list = h('div', { class: 'pc-picker-list' }, rows);
      picker.replaceChildren(
        h('div', { class: 'pc-picker-head' },
          h('strong', { text: 'Jump to a time' }),
          h('button', { class: 'pc-picker-close', type: 'button', 'aria-label': 'Close', text: '✕', onclick: closePicker }),
        ),
        list,
      );
      wrap.classList.add('picking');
      const mark = list.querySelector(`[data-picker-day="${day}"]`);
      if (mark) list.scrollTop = mark.offsetTop - list.offsetTop;
    };
    feed.addEventListener('click', (e) => {
      const chip = e.target.closest('.pc-day-chip');
      if (chip) openPicker(chip.parentElement.dataset.day);
    });
    wrap.append(rail, railLabel, picker);
    if (appState.pcPicker === key) requestAnimationFrame(() => openPicker(new Date().toDateString()));
  }

  feed.addEventListener('scroll', () => {
    sync();
    if (quiet) return;
    showRail();
    if (index && !st.atBottom) scheduleSampleReply(ctx, key);
  }, { passive: true });
  feed.addEventListener('toggle', sync, true); // opening "What I checked" changes the height

  // Restore where you were after a re-render, or stay pinned to the newest message.
  const place = () => {
    if (!feed.isConnected || !feed.clientHeight) return;
    quiet = true;
    feed.scrollTop = st.atBottom ? feed.scrollHeight : st.top;
    sync();
    buildTicks();
    requestAnimationFrame(() => requestAnimationFrame(() => { quiet = false; }));
  };
  requestAnimationFrame(() => {
    place();
    requestAnimationFrame(place);
  });

  // The keyboard opening or closing resizes the feed: keep the newest message in view.
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      if (!feed.isConnected) { observer.disconnect(); return; }
      if (st.atBottom) feed.scrollTop = feed.scrollHeight;
      sync();
      buildTicks();
    });
    observer.observe(feed);
  }

  return wrap;
}
