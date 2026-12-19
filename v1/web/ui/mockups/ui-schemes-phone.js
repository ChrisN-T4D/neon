// Phone-only pieces of the Ambient UI mockup: the radial dome page switcher, the message box
// with its attachment sheet, the Chats and Controls corner buttons, the Controls tray, and the
// chat scroll helpers (jump to latest, day dividers, jump-to-time picker, scrub rail).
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
// Top: the chat or page name, the camera gap, and Plan / Build
// ---------------------------------------------------------------------------

export function buildPhoneTop(ctx, { title, onTitle }) {
  const { h, appState, renderApp, pushToast } = ctx;
  const mode = (id, label, toast, kind) => h('button', {
    class: `pk-mode ${id} ${appState.chatMode === id ? 'on' : ''}`.trim(),
    type: 'button',
    'data-chat-mode': id,
    'aria-pressed': appState.chatMode === id ? 'true' : 'false',
    text: label,
    onclick: () => {
      if (appState.chatMode === id) return;
      appState.chatMode = id;
      pushToast({ text: toast, kind, durationMs: 2200 });
      renderApp();
    },
  });

  return h('div', { class: 'mob-ambient-top' },
    h('div', { class: 'mob-ambient-top-row' },
      h('div', { class: 'mob-ambient-top-left' },
        onTitle
          ? h('button', { class: 'pk-title', type: 'button', 'data-pk-title': 'true', 'aria-label': `${title}. Switch chat`, onclick: onTitle },
              h('span', { class: 'pk-title-text', text: title }),
              h('span', { class: 'pk-title-caret', 'aria-hidden': 'true', text: '▾' }),
            )
          : h('h1', { text: title }),
      ),
      h('div', { class: 'mob-camera-slot', 'aria-hidden': 'true' }),
      h('div', { class: 'mob-ambient-top-right' },
        h('div', { class: 'pk-modes', role: 'group', 'aria-label': 'Operating mode' },
          mode('plan', 'Plan-First', 'Plan-First mode active.', 'info'),
          mode('build', 'Build', 'Build mode active. Neon executes directly.', 'run'),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Message box: plus, text, mic, then Stop and send
// ---------------------------------------------------------------------------

// The app hands over the textarea, mic button and chips it already wired, so dictation,
// slash commands, paste and attachments behave the same as on a wide screen.
// Keep the box's layout in step with its text. A short line shares the row with the buttons;
// a longer one, or a steer typed while Neon works, gets a full-width row above them.
export function syncPhoneField(ta) {
  const field = ta?.closest('.pk-field');
  if (!field) return;
  const text = ta.value;
  const hasDraft = Boolean(text.trim());
  field.classList.toggle('has-draft', hasDraft);
  field.classList.toggle('tall', text.includes('\n') || text.length > 18 || (hasDraft && field.classList.contains('running')));
}

export function buildPhoneComposer(ctx, { ta, micBtn, slashMenu, chips, running, sendWord, onSend, onStop, autoResize }) {
  const { h, appState } = ctx;
  micBtn.classList.add('pk-btn');
  const field = h('div', {
    class: [
      'composer-field pk-field',
      running ? 'running' : '',
      appState.dictating ? 'dictating' : '',
      appState.privateMode ? 'private' : '',
    ].filter(Boolean).join(' '),
    'data-composer-field': 'true',
  },
    appState.privateMode
      ? h('div', { class: 'pk-private-tag', 'data-pk-private': 'true', text: 'Private · stays on the lab GPU' })
      : null,
    h('button', {
      class: 'pk-btn pk-plus',
      type: 'button',
      'data-pk-plus': 'true',
      'aria-label': 'Add a file, screenshot, audio clip or picture',
      'aria-haspopup': 'dialog',
      text: '+',
      onclick: () => openPhoneSheet(ctx, 'plus'),
    }),
    h('div', { class: 'composer-input-wrap' }, ta),
    micBtn,
    h('button', {
      class: 'pk-btn pk-stop',
      type: 'button',
      'data-pk-stop': 'true',
      'aria-label': 'Stop',
      onclick: onStop,
    }, h('span', { class: 'pk-stop-ico', 'aria-hidden': 'true' })),
    h('button', {
      class: `pk-btn pk-send composer-send ${sendWord ? 'is-word' : ''}`.trim(),
      type: 'button',
      'data-composer-send': 'true',
      'aria-label': sendWord ? `${sendWord} with this message` : 'Send',
      text: sendWord || '➤',
      onclick: onSend,
    }),
  );
  // A tap on a button must not blur the text first: that closes the keyboard and moves the button away.
  field.querySelectorAll('.pk-btn').forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
  // While Neon is working the send button only appears once there is something to say.
  syncPhoneField(ta);
  ta.addEventListener('input', () => { syncPhoneField(ta); autoResize(ta); });
  requestAnimationFrame(() => { if (ta.isConnected && ta.value) autoResize(ta); });

  return h('div', { class: 'composer-shell pk-composer', 'data-composer-shell': 'true' },
    slashMenu,
    chips.length ? h('div', { class: 'composer-meta-strip' }, chips) : null,
    field,
  );
}

// ---------------------------------------------------------------------------
// Sheets: attachments (from plus) and Controls (bottom right)
// ---------------------------------------------------------------------------

export function openPhoneSheet(ctx, name) {
  const { appState, renderApp } = ctx;
  appState.phoneSheet = name;
  appState.phoneSheetFresh = true; // slide in once, not on every re-render
  appState.phoneTrayScroll = null;
  appState.radialOpen = false;
  appState.slashMenuOpen = false;
  renderApp();
}

export function closePhoneSheet(ctx) {
  const { appState, renderApp } = ctx;
  if (!appState.phoneSheet) return false;
  appState.phoneSheet = null;
  appState.accountMenuOpen = false;
  stopRecordingClock(appState);
  renderApp();
  return true;
}

// Bottom-left and bottom-right of the dome.
export function buildPhoneCorners(ctx, { unread, contextHigh, onChats }) {
  const { h, appState } = ctx;
  return [
    h('button', {
      class: 'pk-corner pk-chats',
      type: 'button',
      'data-pk-chats': 'true',
      'aria-label': unread > 0 ? `Chats, ${unread} unread` : 'Chats',
      onclick: onChats,
    },
      h('span', { text: 'Chats' }),
      unread > 0 ? h('span', { class: 'pk-corner-n', text: String(unread) }) : null,
    ),
    h('button', {
      class: 'pk-corner pk-controls',
      type: 'button',
      'data-pk-controls': 'true',
      'aria-haspopup': 'dialog',
      'aria-expanded': appState.phoneSheet === 'tray' ? 'true' : 'false',
      'aria-label': contextHigh ? 'Controls, context nearly full' : 'Controls',
      onclick: () => openPhoneSheet(ctx, 'tray'),
    },
      h('span', { text: 'Controls' }),
      contextHigh ? h('span', { class: 'pk-corner-n need', text: '!' }) : null,
    ),
  ];
}

function sheetShell(ctx, { kind, label, title }, ...body) {
  const { h, appState } = ctx;
  const fresh = appState.phoneSheetFresh;
  appState.phoneSheetFresh = false;
  return h('div', {
    class: `pk-overlay pk-overlay-${kind} ${fresh ? 'enter' : ''}`.trim(),
    'data-pk-sheet': kind,
    onclick: (e) => { if (e.target === e.currentTarget) closePhoneSheet(ctx); },
  },
    h('div', { class: 'pk-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label },
      h('div', { class: 'pk-sheet-head' },
        h('strong', { text: title }),
        h('button', { class: 'pk-close', type: 'button', 'data-pk-close': 'true', text: 'Close', onclick: () => closePhoneSheet(ctx) }),
      ),
      body,
    ),
  );
}

// One hidden file input kept on <body>, so a re-render cannot detach it while the
// system picker is open.
let filePicker = null;
let onPicked = null;
function pickFiles({ accept = '', capture = '' }, handler) {
  if (!filePicker) {
    filePicker = document.createElement('input');
    filePicker.type = 'file';
    filePicker.hidden = true;
    filePicker.setAttribute('data-pk-file', 'true');
    filePicker.addEventListener('change', () => {
      if (onPicked) onPicked(filePicker.files);
      filePicker.value = '';
    });
    document.body.append(filePicker);
  }
  onPicked = handler;
  if (accept) filePicker.accept = accept; else filePicker.removeAttribute('accept');
  if (capture) filePicker.setAttribute('capture', capture); else filePicker.removeAttribute('capture');
  filePicker.multiple = !capture;
  filePicker.click();
}

// The mockup runs over plain http, where a browser will not open the microphone, so the
// recording is pretend: a clock, then a sample clip attached.
let recordingClock = null;
const clockText = (secs) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

function stopRecordingClock(appState) {
  if (recordingClock) clearInterval(recordingClock);
  recordingClock = null;
  appState.phoneRecordingSince = null;
}

export function buildPhonePlusSheet(ctx, { addFiles, addClip }) {
  const { h, appState, renderApp } = ctx;
  if (appState.phoneSheet !== 'plus') return null;

  const pick = (opts) => () => {
    appState.phoneSheet = null;
    pickFiles(opts, addFiles); // must run inside the tap
    renderApp();
  };
  const row = (id, label, note, onclick) => h('button', { class: 'pk-row', type: 'button', 'data-pk-add': id, onclick },
    h('span', { class: 'pk-row-label', text: label }),
    note ? h('span', { class: 'pk-row-note', text: note }) : null,
  );

  if (appState.phoneRecordingSince) {
    const elapsed = () => Math.floor((Date.now() - appState.phoneRecordingSince) / 1000);
    const time = h('span', { class: 'pk-rec-time', 'data-pk-rec-time': 'true', text: clockText(elapsed()) });
    if (recordingClock) clearInterval(recordingClock);
    recordingClock = setInterval(() => {
      if (time.isConnected) time.textContent = clockText(elapsed());
    }, 500);
    return sheetShell(ctx, { kind: 'plus', label: 'Recording audio', title: 'Recording' },
      h('div', { class: 'pk-rec' }, h('span', { class: 'pk-rec-dot', 'aria-hidden': 'true' }), time),
      h('div', { class: 'pk-row-note', text: 'Practice recording: the preview does not open the microphone.' }),
      h('div', { class: 'pk-rec-actions' },
        h('button', { class: 'pk-row', type: 'button', text: 'Discard', onclick: () => closePhoneSheet(ctx) }),
        h('button', {
          class: 'pk-row pri',
          type: 'button',
          'data-pk-rec-attach': 'true',
          text: 'Attach clip',
          onclick: () => {
            const secs = Math.max(1, elapsed());
            closePhoneSheet(ctx);
            addClip(secs);
          },
        }),
      ),
    );
  }

  return sheetShell(ctx, { kind: 'plus', label: 'Add to message', title: 'Add to message' },
    row('file', 'File', '', pick({})),
    row('screenshot', 'Screenshot', 'pick one you have taken', pick({ accept: 'image/*' })),
    row('record', 'Record audio clip', '', () => { appState.phoneRecordingSince = Date.now(); renderApp(); }),
    row('camera', 'Take picture', '', pick({ accept: 'image/*', capture: 'environment' })),
  );
}

// Every toggle redraws the app, so the tray keeps its place. It opens at the bottom, by the thumb.
function keepScroll(ctx, el) {
  requestAnimationFrame(() => {
    el.scrollTop = ctx.appState.phoneTrayScroll ?? el.scrollHeight;
    // A tray that fits never fires a scroll event, so record the place here too.
    ctx.appState.phoneTrayScroll = el.scrollTop;
  });
  return el;
}

export function buildPhoneTray(ctx, actions) {
  const { h, appState, renderApp } = ctx;
  if (appState.phoneSheet !== 'tray') return null;

  const closeThen = (fn) => () => { appState.phoneSheet = null; appState.accountMenuOpen = false; fn(); };
  const group = (title, ...kids) => h('div', { class: 'pk-group' }, h('div', { class: 'pk-group-title', text: title }), kids);
  const seg = (name, options, current, onPick) => h('div', { class: 'pk-seg', role: 'group', 'aria-label': name },
    options.map(([value, label]) => h('button', {
      class: `pk-seg-btn ${current === value ? 'on' : ''}`.trim(),
      type: 'button',
      'data-pk-opt': `${name}:${value}`,
      'aria-pressed': current === value ? 'true' : 'false',
      text: label,
      onclick: () => { if (current !== value) onPick(value); },
    })),
  );
  const row = (id, label, onclick) => h('button', { class: 'pk-row', type: 'button', 'data-pk-row': id, onclick },
    h('span', { class: 'pk-row-label', text: label }),
  );

  const voiceOn = appState.liveTalk ? 'voice' : 'text';
  const hasDraft = Boolean((appState.dictationDraft || '').trim());
  const peeking = appState.mobileDeckSnap === 'peek';

  return sheetShell(ctx, { kind: 'tray', label: 'Controls', title: 'Controls' },
    keepScroll(ctx, h('div', { class: 'pk-scroll', onscroll: (e) => { appState.phoneTrayScroll = e.target.scrollTop; } },
      actions.buildAccount(),
      row('search', 'Search and commands', closeThen(actions.openCommandPalette)),
      row('hangout', peeking ? 'Back to cards' : 'Hang out with Neon', closeThen(() => actions.setSnap(peeking ? 'full' : 'peek'))),
      hasDraft ? row('polish', 'Polish draft', closeThen(actions.polishDraft)) : null,
      group('While Neon is working, a new message',
        seg('delivery', [['steer', 'Steers it'], ['queue', 'Waits in line']], appState.deliveryMode,
          (v) => { appState.deliveryMode = v; renderApp(); }),
      ),
      group('Mode, engine and context', actions.buildControlsBar()),
      group('Privacy',
        h('button', {
          class: `pk-row pk-switch ${appState.privateMode ? 'on' : ''}`.trim(),
          type: 'button',
          role: 'switch',
          'data-pk-row': 'private',
          'aria-checked': appState.privateMode ? 'true' : 'false',
          onclick: () => actions.togglePrivateMode(),
        },
          h('span', { class: 'pk-row-label', text: 'Private: keep it on the lab GPU' }),
          h('span', { class: 'pk-knob', 'aria-hidden': 'true' }),
        ),
      ),
      group('Voice',
        seg('talk', [['text', 'Type'], ['voice', 'Talk live']], voiceOn, () => closeThen(actions.toggleLiveTalk)()),
        h('div', { class: 'pk-group-sub', text: 'Spoken replies' }),
        seg('route', [['Headphones', 'Headphones'], ['Speakers', 'Speakers'], ['Muted', 'Off']], appState.voiceMode,
          (v) => { appState.voiceMode = v; renderApp(); }),
      ),
      group('Neon', actions.buildNeonToggle(() => { appState.phoneSheet = null; })),
    )),
  );
}

// ---------------------------------------------------------------------------
// What Neon is saying: a short bubble beside her, only when the line is new
// ---------------------------------------------------------------------------

const BUBBLE_MS = 5000;

export function buildPhoneBubble(ctx, text) {
  const { h, appState } = ctx;
  if (!text) return null;
  if (appState.phoneBubbleText !== text) {
    appState.phoneBubbleText = text;
    appState.phoneBubbleAt = Date.now();
  }
  const age = Date.now() - appState.phoneBubbleAt;
  if (age >= BUBBLE_MS) return null;
  // A negative delay keeps a rebuilt bubble at the same point in its fade.
  return h('div', { class: 'pk-bubble', role: 'status', 'data-pk-bubble': 'true', style: { animationDelay: `-${age}ms` }, text });
}

// Puts the bubble just above the chips, or above the message box where there are none.
export function placePhoneBubble(root) {
  requestAnimationFrame(() => {
    const bubble = root.querySelector('.pk-bubble');
    const box = root.querySelector('[data-world-surface="mob-input"]');
    if (!bubble || !box || !root.isConnected) return;
    const chips = root.querySelector('.mob-quick-strip');
    const rootRect = root.getBoundingClientRect();
    const anchor = (chips || box).getBoundingClientRect();
    bubble.style.bottom = `${Math.round(rootRect.bottom - anchor.top + 6)}px`;
    bubble.classList.add('placed');
  });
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
    const group = feed.lastElementChild;
    (group?.dataset?.day ? group : feed).append(ctx.buildMessageBubble(m));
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
  const { earlier, shown } = ctx.windowFeed('chat', ctx.appState.activeThread, collectMessages(ctx.appState));
  if (earlier) feed.append(earlier);
  shown.forEach((m) => appendToFeed(ctx, feed, m));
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
  const st = appState.pcScroll[key] || (appState.pcScroll[key] = { atBottom: true, top: 0, seen: '', mine: '' });
  const bubbles = () => feed.querySelectorAll('.msg');
  const smooth = () => (document.documentElement.classList.contains('reduced-motion') ? 'auto' : 'smooth');

  // By message id, not by count: the feed only holds the newest messages, so its length does not keep growing.
  const lastId = (selector) => [...feed.querySelectorAll(selector)].pop()?.dataset.msgId || '';
  const newSinceSeen = () => {
    const all = [...bubbles()];
    const at = all.findLastIndex((el) => el.dataset.msgId === st.seen);
    return at < 0 ? 0 : all.length - 1 - at;
  };

  // Sending something yourself always takes you to the newest message.
  const mine = lastId('.msg.me');
  if (mine && st.mine && mine !== st.mine) st.atBottom = true;
  st.mine = mine || st.mine;
  if (st.atBottom) st.seen = lastId('.msg');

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
    if (st.atBottom) st.seen = lastId('.msg');
    jump.classList.toggle('show', !st.atBottom);
    jump.tabIndex = st.atBottom ? -1 : 0;
    const fresh = newSinceSeen();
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
