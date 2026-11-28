'use strict';
// Tab router. #/home, #/write[?doc=..&ws=..] (the Writing module), #/code (the Job Board), #/coding (chat beside a terminal), #/chat, #/mockup. Views are created on first visit and kept alive while hidden, so an open
// page is exactly as you left it when you come back. The chat overlay floats over every view except Chatting,
// where the same conversation is docked into the page.
(() => {
  const BOARD = (window.NEON_UI?.boardUrl || '').replace(/\/?$/, '/'); // the Job Board's own address (behind the same sign-in)
  const $ = (id) => document.getElementById(id);
  if (new URLSearchParams(location.search).has('bare')) document.body.classList.add('bare'); // tray quick chat: just the chat, no tabs
  const views = { home: $('view-home'), plans: $('view-plans'), write: $('view-write'), code: $('view-code'), money: $('view-money'), coding: $('view-coding'), chat: $('view-chat'), mockup: $('view-mockup') };
  const titles = { home: 'Home', plans: 'Plans and goals', write: 'Writing', code: 'Job Board', money: 'Money Matters', coding: 'Coding', chat: 'Chatting', mockup: 'Mockup' };
  const mk = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else n.setAttribute(k, v); } n.append(...kids); return n; };
  // Tabs for modules that are off (or a Job Board that is not answering) are taken out, and their routes fall back to Home.
  if (!window.NEON_UI?.writing) { document.querySelector('.tab[data-view="write"]')?.remove(); delete views.write; }
  if (!window.NEON_UI?.boardUrl) { document.querySelector('.tab[data-view="code"]')?.remove(); delete views.code; }
  if (!window.NEON_UI?.moneyMattersUrl) { document.querySelector('.tab[data-view="money"]')?.remove(); delete views.money; }
  const route = () => { const [name, qs] = location.hash.replace(/^#\/?/, '').split('?'); return { name: views[name] ? name : 'home', params: new URLSearchParams(qs || '') }; };

  // ---- Writing (module): the workbench, served by this shell under /wb/ (same sign-in, no second login)
  let wbFrame = null, wbDoc = null;
  function showWrite(params) {
    const doc = params.get('doc'), ws = params.get('ws') || 'write';
    const hash = doc ? `#doc=${encodeURIComponent(doc)}&ws=${ws === 'grade' ? 'grade' : 'write'}` : '';
    if (!wbFrame) {
      try { localStorage.setItem('wb.token', 'via-shell'); } catch {} // the workbench UI wants a token to skip its login; the shell proxy supplies the real one
      wbFrame = mk('iframe', { src: `/wb/${hash}`, title: 'Writing and Grading workbench', allow: 'clipboard-read; clipboard-write' });
      views.write.replaceChildren(wbFrame); wbDoc = doc;
    } else if (doc && doc !== wbDoc) { // the workbench reads its link only when it loads, so a different document needs a reload
      wbDoc = doc; wbFrame.contentWindow.location.replace(`/wb/${hash}`); wbFrame.contentWindow.location.reload();
    }
  }
  // ---- Job Board (the route id stays "code" so old links and open_workspace calls keep working)
  let boardFrame = null, boardUrl = null;
  // Only the embedded Board may hand a card to the main chat. Card text stays an editable draft.
  function cardDraft(card) {
    if (!card || typeof card !== 'object') return null;
    const id = /^[a-z0-9_-]{1,128}$/i;
    if (typeof card.id !== 'string' || !id.test(card.id) ||
        typeof card.projectId !== 'string' || !id.test(card.projectId) ||
        typeof card.title !== 'string' || card.title.length > 500) return null;
    const title = card.title.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
    const url = `${BOARD}projects/${encodeURIComponent(card.projectId)}/tasks/${encodeURIComponent(card.id)}`;
    return `About this Job Board card: ${title || card.id}\nCard ID: ${card.id}\nProject ID: ${card.projectId}\n${url}`;
  }
  addEventListener('message', (event) => {
    if (!boardFrame || event.origin !== new URL(BOARD).origin || event.source !== boardFrame.contentWindow ||
        event.data?.type !== 'neon:board-card' || !cardDraft(event.data.card)) return;
    const card = event.data.card;
    location.hash = '#/chat?' + new URLSearchParams({ card: card.id, project: card.projectId, title: card.title });
    show();
  });
  // The embedded Board requests only the goal labels for its own cards. The shell verifies the frame and origin before returning any data.
  async function sendBoardGoalLinks() {
    if (!boardFrame || !BOARD) return;
    try {
      const response = await fetch('/plans', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      const links = (data.goals || []).flatMap((goal) => (goal.objectives || []).flatMap((objective) => (objective.cards || []).map((card) => ({
        projectId: card.projectId, cardId: card.cardId, goalId: goal.id, goalTitle: goal.title, objectiveId: objective.id, objectiveText: objective.text,
      }))));
      boardFrame.contentWindow?.postMessage({ type: 'neon:goal-links', links }, new URL(BOARD).origin);
    } catch { /* the Board continues without goal labels when plans are unavailable */ }
  }
  addEventListener('message', (event) => {
    if (boardFrame && BOARD && event.origin === new URL(BOARD).origin && event.source === boardFrame.contentWindow && event.data?.type === 'neon:goal-links:request') sendBoardGoalLinks();
  });
  addEventListener('neon:plans-changed', sendBoardGoalLinks);
  // The Job Board sits behind the same Authelia sign-in as Neon. If that sign-in has ended (or was never made in this browser), the frame
  // would show Authelia's page, which refuses to load inside a frame. So Neon asks first and offers a button that signs in in a new tab.
  function signInCard(view, name, url, retry) {
    const again = mk('a', { class: 'btn primary', href: url, target: '_blank', rel: 'noopener', text: `Sign in to ${name} ↗` });
    const done = mk('button', { class: 'btn', type: 'button', text: 'I signed in: show it' }); done.addEventListener('click', retry);
    view.replaceChildren(mk('div', { class: 'stage-empty' }, mk('b', { text: `Your sign-in for ${name} has ended` }),
      mk('p', { text: 'Sign in once in the new tab (tick “Remember me” to stay signed in for a month), then come back here.' }), mk('div', { class: 'acts' }, again, done)));
  }
  async function showCode(params) {
    const card = params.get('card'), m = card && /^([^/]+)\/([^/]+)$/.exec(card); // card = <projectId>/<cardId>
    const url = m ? `${BOARD}projects/${encodeURIComponent(m[1])}/tasks/${encodeURIComponent(m[2])}` : BOARD;
    const ok = await window.neonSso?.status('board');
    if (ok === false) { if (boardFrame) { boardFrame = null; } return signInCard(views.code, 'the Job Board', url, () => showCode(params)); }
    if (boardFrame) { if (m && url !== boardUrl) { boardUrl = url; boardFrame.src = url; } else sendBoardGoalLinks(); return; } // an open Board stays as you left it unless you asked for a card
    boardUrl = url;
    boardFrame = mk('iframe', { src: url, title: 'Job Board', referrerpolicy: 'origin', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads' });
    // The Board's own engine settings live in Neon: the role table decides which engine and model start each card (same dialog as the chat's gear).
    const roles = mk('button', { class: 'btn', type: 'button', title: 'Gateway settings: engine roles, gateway rules, soul and tokens', text: '⚙ Gateway settings' });
    roles.addEventListener('click', () => window.neonSettings?.open());
    views.code.replaceChildren(mk('div', { class: 'frame-bar' }, mk('span', { text: 'Job Board' }), mk('span', { class: 'frame-acts' }, mk('a', { class: 'btn', href: '#/plans', text: 'Plans and goals' }), roles, mk('a', { class: 'btn', href: BOARD, target: '_blank', rel: 'noopener', text: 'Open in a new tab ↗' }))), boardFrame);
  }
  // Coming back to the Board tab (or to the window) checks again, so an ended sign-in shows the card instead of a dead frame.
  window.addEventListener('focus', () => { if (route().name === 'code' && views.code) showCode(route().params); });


  // ---- Money Matters (module): the finance app on its own address, in a frame. Money Matters signs people in itself, through Authelia, and Authelia's client for it needs
  // the SECOND factor. Authelia refuses to show its own pages inside a frame, so when this browser's Authelia session has no second factor yet the frame can only fail.
  // Neon asks first (/sso-status?app=money), says so, and points at a new tab where the sign-in can finish; coming back to this window checks again and reloads the frame.
  // Once Money Matters has its own session (it keeps one) the frame needs none of this, so the note never blocks the frame.
  const MONEY_NOTE = 'Asked to sign in? Click “Sign in with Authelia”. If that shows a blank or refused page, press “Open in a tab ↗”, sign in there once, and come back: this reloads by itself.';
  const MONEY_NOTE_ENDED = 'Your Authelia sign-in does not cover Money Matters yet: it needs your second factor, which Authelia cannot ask for inside this frame. Press “Open in a tab ↗”, sign in there once, and come back: this reloads by itself.';
  let moneyFrame = null, moneyNote = null, moneyOpen = null, moneyCovered = null; // moneyCovered: does this browser's Authelia session cover Money Matters? true / false / null (cannot tell)
  async function checkMoney() {
    if (!moneyFrame) return;
    const ok = await window.neonSso?.status('money'), was = moneyCovered; moneyCovered = ok === true || ok === false ? ok : null;
    moneyNote.textContent = moneyCovered === false ? MONEY_NOTE_ENDED : MONEY_NOTE; moneyNote.classList.toggle('warn', moneyCovered === false); moneyOpen.classList.toggle('primary', moneyCovered === false);
    if (was === false && moneyCovered === true) moneyFrame.src = moneyFrame.dataset.url; // they signed in in the other tab: show Money Matters now
  }
  function showMoney() {
    if (moneyFrame) { checkMoney(); return; }
    const url = window.NEON_UI.moneyMattersUrl.replace(/\/?$/, '/');
    const reloadMoney = mk('button', { class: 'btn', type: 'button', text: 'Reload' }); reloadMoney.addEventListener('click', () => { moneyFrame.src = url; });
    moneyFrame = mk('iframe', { src: url, 'data-url': url, title: 'Money Matters', referrerpolicy: 'origin', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads' });
    moneyNote = mk('small', { class: 'stage-note', role: 'status', text: MONEY_NOTE });
    moneyOpen = mk('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener', text: 'Open in a tab ↗' });
    views.money.replaceChildren(mk('div', { class: 'frame-bar' }, mk('span', { text: 'Money Matters' }), moneyNote, mk('span', { class: 'frame-acts' }, reloadMoney, moneyOpen)), moneyFrame);
    checkMoney();
  }
  window.addEventListener('focus', () => { if (route().name === 'money' && moneyFrame) checkMoney(); }); // coming back from the sign-in tab
  // ---- Mockup: a design page from /mockups/, full page. No tab; the Stage's Mockups tab is the normal home for these, this is the way in
  // where there is no Stage (the phone app). Relative URL, so it loads from Neon's own origin with the same sign-in.
  let mockFrame = null, mockName = null;
  function showMockup(params) {
    const n = /^[a-z0-9-]{1,60}$/.test(params.get('name') ?? '') ? params.get('name') : 'avatar', src = `/mockups/${n}.html`;
    if (!mockFrame) {
      mockFrame = mk('iframe', { title: 'Design mockup', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads' });
      views.mockup.replaceChildren(mk('div', { class: 'frame-bar' }, mk('span', { text: 'Design mockup' }), mk('a', { class: 'btn', id: 'mock-open', target: '_blank', rel: 'noopener', text: 'Open in a new tab ↗' })), mockFrame);
    }
    if (mockName !== n) { mockName = n; mockFrame.src = src; document.getElementById('mock-open').href = src; }
  }

  let current = null;
  // The Android app uses one compact chrome row. The live engine chip belongs to
  // the chat header, so move that node into the row instead of rendering a copy.
  const updatePhoneChrome = (name) => {
    const top = document.querySelector('.top');
    if (!window.NeonApp || !top) return;
    document.documentElement.classList.add('phone-shell-compact');
    document.documentElement.classList.toggle('phone-chat-route', name === 'chat');
    document.documentElement.classList.toggle('phone-coding-route', name === 'coding');
    const anchor = top.querySelector('.sp');
    const engine = document.querySelector('.neon-grab .chip');
    if (engine && anchor && engine.parentNode !== top) top.insertBefore(engine, anchor);
    // The Stage's Chat/Stage switch moves into the same row (app.css shows it there on the chat route only). stage.js keeps its own reference to the
    // node, so its on/off state still updates after the move. A rebuilt Stage makes a new switch: the old one in the row is dropped.
    const switcher = document.querySelector('#view-chat .chatsplit > .split-switch');
    if (switcher && anchor) {
      for (const old of top.querySelectorAll('.split-switch')) if (old !== switcher) old.remove();
      if (switcher.parentNode !== top) top.insertBefore(switcher, anchor);
    } else if (name === 'chat' && !updatePhoneChrome.retried) { updatePhoneChrome.retried = true; requestAnimationFrame(() => { updatePhoneChrome.retried = false; updatePhoneChrome(current); }); } // the Stage draws its switch on first show
  };
  function show() {
    const { name, params } = route();
    if ((current === 'chat' || current === 'coding') && name !== current) window.neon?.undock();
    for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
    for (const a of document.querySelectorAll('.tab')) { const on = a.dataset.view === name; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
    document.body.classList.toggle('fill', name !== 'home'); // phone CSS: these views fill the screen between the top and bottom bars
    document.title = `${titles[name]} · Neon`;
    if (name === 'write' && window.NEON_UI?.writing) showWrite(params);
    if (name === 'plans') window.neonPlans?.show();
    if (name === 'code') showCode(params);
    if (name === 'money' && window.NEON_UI?.moneyMattersUrl) showMoney();
    if (name === 'coding') window.neonCoding?.show(views.coding);
    if (name === 'chat' && params.has('card')) {
      const draft = cardDraft({ id: params.get('card'), projectId: params.get('project'), title: params.get('title') || '' });
      if (draft && window.neon?.referenceCard) {
        window.neon.referenceCard(draft);
        history.replaceState(null, '', '#/chat'); // consume once; refreshing must not duplicate the reference
      }
    }
    if (name === 'mockup') showMockup(params);
    if (name === 'chat') window.neon?.dock(window.neonStage ? window.neonStage.mount(views.chat) : views.chat);
    window.neonStage?.setVisible(name === 'chat');

    current = name;
    updatePhoneChrome(name);
  }
  addEventListener('hashchange', show);
  show();

  // Phone: while the on-screen keyboard is up, hide the bottom bar so the input row sits right above the keyboard (CSS: .kb). The keyboard
  // shows as a drop in the viewport height (the app web view and Chrome both resize for it) while a text field has focus.
  let tallest = innerHeight, lastW = innerWidth;
  const typing = () => { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|file)$/.test(a.type)) || a.isContentEditable); };
  const kbCheck = () => {
    if (innerWidth !== lastW) { lastW = innerWidth; tallest = innerHeight; } // rotated or resized: start over
    tallest = Math.max(tallest, innerHeight);
    document.documentElement.classList.toggle('kb', tallest - innerHeight > 150 && typing());
  };
  addEventListener('resize', kbCheck); addEventListener('focusin', kbCheck); addEventListener('focusout', (e) => { if (e.relatedTarget?.closest?.('.neon-form')) return; setTimeout(kbCheck, 0); }); // focus moving to the chat's own buttons is not the keyboard closing
  window.visualViewport?.addEventListener('resize', kbCheck);

  // The Android WebView's NeonVoice bridge gets the radial dome. The existing anchor bar remains the
  // fallback for desktop browsers, older app builds, and any page where the bridge is unavailable.
  function setupRadialPhoneNav() {
    const bridge = window.NeonVoice;
    if (!bridge || typeof bridge.start !== 'function' || typeof bridge.stop !== 'function') return;
    const workbenches = [
      ['home', '⌂', 'Home'], ['plans', '⚑', 'Plans and goals'], ...(window.NEON_UI?.writing ? [['write', '✎', 'Write']] : []), ['chat', '◌', 'Chatting'], ...(window.NEON_UI?.boardUrl ? [['code', '▤', 'Job Board']] : []), ['coding', '⌘', 'Coding'], ...(window.NEON_UI?.moneyMattersUrl ? [['money', '$', 'Money']] : [])
    ];
    const radial = mk('div', { class: 'phone-radial', 'aria-label': 'Phone navigation and voice' });
    const scrim = mk('button', { class: 'phone-radial-scrim', type: 'button', 'aria-label': 'Close workbench menu' });
    const fan = mk('nav', { class: 'phone-radial-fan', 'aria-label': 'Workbenches' });
    const key = mk('button', { class: 'phone-radial-key', type: 'button', 'aria-label': 'Talk to Neon. Tap for workbenches; hold to talk.' });
    const ring = mk('span', { class: 'phone-radial-ring', 'aria-hidden': 'true' });
    const face = mk('span', { class: 'phone-radial-face', 'aria-hidden': 'true' });
    const badge = mk('span', { class: 'phone-radial-badge', 'aria-hidden': 'true', text: '🎙' });
    const hint = mk('span', { class: 'phone-radial-hint', text: 'Hold to talk' });
    key.append(ring, face, badge, hint);

    let open = false, held = false, pointerId = null, cancelled = false, holdTimer = null;
    let voiceActive = false, errorTimer = null;
    const states = ['idle', 'listening', 'thinking', 'speaking', 'error'];
    const setOpen = (value) => { open = value; radial.classList.toggle('fan-open', value); document.documentElement.classList.toggle('phone-fan-open', value); };
    const currentName = () => route().name;
    const updateFan = () => fan.querySelectorAll('.phone-radial-item').forEach((item) => {
      const on = item.dataset.view === currentName(); item.classList.toggle('on', on);
    });
    const setVoiceState = (next, level) => {
      const normalized = states.includes(String(next).toLowerCase()) ? String(next).toLowerCase() : 'idle';
      voiceActive = normalized !== 'idle';
      radial.dataset.voiceState = normalized;
      key.style.setProperty('--voice-level', String(Math.max(0, Math.min(1, Number(level) || 0))));
      key.setAttribute('aria-label', normalized === 'idle'
        ? 'Talk to Neon. Tap for workbenches; hold to talk.'
        : `Neon is ${normalized}. Tap to stop.`);
      if (normalized === 'error') {
        clearTimeout(errorTimer);
        errorTimer = setTimeout(() => setVoiceState('idle', 0), 900);
      }
    };
    window.neonVoiceState = setVoiceState;

    workbenches.forEach(([view, icon, label], index) => {
      const item = mk('a', { class: 'phone-radial-item', href: `#/${view}`, 'data-view': view, 'aria-label': label });
      item.append(mk('span', { class: 'phone-radial-icon', 'aria-hidden': 'true', text: icon }), mk('span', { text: label }));
      const angle = (165 - index * 30) * Math.PI / 180;
      item.style.setProperty('--x', `${(Math.cos(angle) * 128).toFixed(1)}px`);
      item.style.setProperty('--y', `${(-Math.sin(angle) * 128).toFixed(1)}px`);
      item.style.transitionDelay = `${index * 25}ms`;
      item.addEventListener('click', () => setOpen(false));
      fan.append(item);
    });
    radial.append(scrim, fan, key);
    document.body.append(radial);
    document.documentElement.classList.add('radial-phone-ready');
    updateFan();
    addEventListener('hashchange', updateFan);

    const seenHint = () => {
      try { return localStorage.getItem('neon-hold-to-talk-seen') === '1'; } catch { return false; }
    };
    const markHintSeen = () => {
      try { localStorage.setItem('neon-hold-to-talk-seen', '1'); } catch {}
      key.classList.add('hint-seen');
    };
    if (seenHint()) key.classList.add('hint-seen');
    const startVoice = () => {
      if (voiceActive) return;
      setOpen(false); markHintSeen();
      if (typeof navigator.vibrate === 'function') navigator.vibrate(20);
      setVoiceState('listening', 0);
      try { bridge.start(); } catch { setVoiceState('error', 0); }
    };
    const stopVoice = () => {
      try { bridge.stop(); } catch { setVoiceState('error', 0); return; }
      setVoiceState('idle', 0);
    };
    const cancelHold = () => { clearTimeout(holdTimer); holdTimer = null; held = false; cancelled = true; };
    key.addEventListener('contextmenu', (event) => event.preventDefault());
    key.addEventListener('pointerdown', (event) => {
      pointerId = event.pointerId; cancelled = false; held = false; key.setPointerCapture?.(pointerId);
      holdTimer = setTimeout(() => { if (!cancelled) { held = true; startVoice(); } }, 450);
    });
    key.addEventListener('pointermove', (event) => {
      if (event.pointerId !== pointerId || cancelled) return;
      const box = key.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) cancelHold();
    });
    key.addEventListener('pointerup', (event) => {
      if (event.pointerId !== pointerId) return;
      clearTimeout(holdTimer); holdTimer = null;
      const wasHeld = held; pointerId = null; held = false;
      if (wasHeld || cancelled) return;
      if (voiceActive) stopVoice(); else setOpen(!open);
    });
    key.addEventListener('pointercancel', (event) => { if (event.pointerId === pointerId) cancelHold(); });
    scrim.addEventListener('click', () => setOpen(false));
  }
  setupRadialPhoneNav();

  // Inside the phone app (a WebView with a NeonApp bridge): settings and reload controls.
  if (window.NeonApp) {
    document.documentElement.classList.add('in-app', 'dark'); // the app is always dark, like its own window
    if (!window.NeonVoice || typeof window.NeonVoice.start !== 'function' || typeof window.NeonVoice.stop !== 'function') {
      const mic = document.createElement('button'); mic.className = 'phone-mic'; mic.type = 'button'; mic.setAttribute('aria-label', 'Talk to Neon'); mic.textContent = '🎤';
      mic.addEventListener('click', () => window.NeonApp.openSheet());
      document.querySelector('.tabs .tab[data-view="chat"]')?.after(mic);
    }
    const reload = document.createElement('button');
    reload.className = 'btn phone-reload'; reload.type = 'button';
    reload.textContent = 'Reload UI'; reload.title = 'Reload Neon to get interface changes';
    reload.setAttribute('aria-label', 'Reload Neon interface');
    const reloadUi = () => {
      const draft = document.querySelector('.neon-ta');
      const attachments = document.querySelector('.neon-chips');
      if ((draft?.value.trim() || attachments?.children.length) &&
          !window.confirm('Reload Neon? Unsent text and attachments will be cleared.')) return;
      location.reload();
    };
    reload.addEventListener('click', reloadUi);
    const gear = document.createElement('button'); gear.className = 'btn phone-gear'; gear.type = 'button'; gear.setAttribute('aria-label', 'Phone app settings'); gear.textContent = '⚙';
    const menu = document.createElement('div'); menu.className = 'phone-settings-menu'; menu.hidden = true;
    const menuButton = (label, action) => { const b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.textContent = label; b.addEventListener('click', () => { menu.hidden = true; action(); }); return b; };
    // Admin elevation lives here on the phone (the header has no room for it); it opens the same dialog as the desktop Admin button, and is listed
    // only when that button is (elevation.js hides it when the server does not offer elevation to this sign-in).
    const admin = menuButton('Admin elevation', () => document.getElementById('elev-btn')?.click());
    menu.append(menuButton('App settings', () => window.NeonApp.openSettings()), menuButton('Gateway settings', () => window.neonSettings?.open()), admin, reload);
    gear.addEventListener('click', () => { const elev = document.getElementById('elev-btn'); admin.hidden = !elev || elev.hidden; menu.hidden = !menu.hidden; });
    const top = document.querySelector('.top');
    document.addEventListener('click', (event) => { if (!top?.contains(event.target)) menu.hidden = true; });
    const anchor = document.querySelector('.top .sp');
    if (anchor) { anchor.before(gear, menu); }
    updatePhoneChrome(route().name);
  }
})();
