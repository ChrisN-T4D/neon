'use strict';
// The Coding page: the chat on one side, a real terminal on the other. The terminal is ttyd running `tmux new -A -s coding`, served by the
// shell under /term/ (same sign-in, same origin; see proxy/proxy.mjs and bin/serve.mjs), so closing the tab or losing the network never kills
// what is running: coming back re-attaches to the same tmux session. The chat is the same conversation as everywhere else (neon.dock).
// The divider drags (or use the arrow keys); the width is remembered. Below 1000px it is Chat | Terminal, one at a time.
(() => {
  const KEY = 'neon.coding', TERM = '/term/';
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; } })();
  const st = { w: Math.min(72, Math.max(28, saved.w ?? 42)), narrow: saved.narrow === 'stage' ? 'stage' : 'chat' };
  const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (typeof v === 'function') n[k] = v; else n.setAttribute(k, v); } n.append(...kids.flat()); return n; };
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ w: st.w, narrow: st.narrow })); } catch {} };
  let root, chatPane, termPane, splitter, body, frame = null, status;

  const layout = () => { root.style.setProperty('--chat-w', `${st.w}%`); root.dataset.narrow = st.narrow; root.querySelectorAll('.split-switch [data-k]').forEach((b) => { const on = b.dataset.k === st.narrow; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); splitter.setAttribute('aria-valuenow', String(Math.round(st.w))); };

  // Ask the shell whether the terminal is there before framing it, so a stopped terminal says so instead of showing a JSON error.
  async function connect() {
    status.textContent = 'Connecting to the terminal…';
    let ok = false, why = '';
    try { const r = await fetch(TERM, { credentials: 'same-origin', cache: 'no-store' }); ok = r.ok; if (!ok) why = r.status === 404 ? 'The terminal is switched off on this server.' : 'The terminal is not answering.'; } catch { why = 'Could not reach the terminal.'; }
    if (!ok) {
      frame?.remove(); frame = null;
      body.replaceChildren(el('div', { class: 'stage-empty' }, el('b', { text: 'No terminal yet' }), el('p', { text: why }), el('p', { text: 'The shell service starts it (ttyd and tmux must be installed). Check “journalctl --user -u neon”.' }), el('button', { class: 'btn pri', type: 'button', text: 'Try again', onclick: connect })));
      status.textContent = 'offline'; return;
    }
    frame = el('iframe', { src: TERM, title: 'Terminal', sandbox: 'allow-scripts allow-same-origin allow-forms', allow: 'clipboard-read; clipboard-write' });
    body.replaceChildren(frame); status.textContent = 'tmux session “coding”';
  }

  function build(viewEl) {
    chatPane = el('div', { class: 'chatpane' });
    status = el('span', { class: 'term-status', role: 'status' });
    const reload = el('button', { class: 'btn quiet', type: 'button', text: 'Reconnect', title: 'Reload the terminal; your tmux session keeps running', onclick: connect });
    const tab = el('a', { class: 'btn quiet', href: TERM, target: '_blank', rel: 'noopener', text: 'Open in a tab ↗' });
    body = el('div', { class: 'stage-body term-body' });
    termPane = el('aside', { class: 'stage term', 'aria-label': 'Terminal' }, el('div', { class: 'stage-head' }, el('b', { text: 'Terminal' }), status, el('span', { class: 'grow' }), reload, tab), body);
    splitter = el('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize chat and terminal', 'aria-valuemin': '28', 'aria-valuemax': '72', tabindex: '0', title: 'Drag to resize; double-click to reset' });
    const switcher = el('div', { class: 'split-switch', role: 'group', 'aria-label': 'Chat or terminal' }, ['chat', 'stage'].map((k) => el('button', { class: 'btn', type: 'button', 'data-k': k, text: k === 'chat' ? 'Chat' : 'Terminal', onclick: () => { st.narrow = k; layout(); persist(); } })));
    root = el('div', { class: 'chatsplit codingsplit' }, switcher, chatPane, splitter, termPane);
    viewEl.replaceChildren(root);
    // Ignore form controls, text selection, and content that scrolls horizontally.
    // Iframes own their gestures; their view selector remains available above them.
    let swipe = null;
    root.addEventListener('touchstart', (e) => {
      swipe = null;
      if (innerWidth >= 1000 || e.touches.length !== 1) return;
      const target = e.target;
      if (!(target instanceof Element) || target.closest('input,textarea,select,button,a,[contenteditable],iframe,.term-body,.dia-wrap')) return;
      for (let n = target; n && n !== root; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return;
      }
      const t = e.touches[0];
      swipe = { x: t.clientX, y: t.clientY, at: Date.now() };
    }, { passive: true });
    root.addEventListener('touchcancel', () => { swipe = null; }, { passive: true });
    root.addEventListener('touchend', (e) => {
      const start = swipe; swipe = null;
      if (!start || e.touches.length || innerWidth >= 1000 || Date.now() - start.at > 700 || String(getSelection()).trim()) return;
      const t = e.changedTouches[0]; if (!t) return;
      const dx = t.clientX - start.x, dy = t.clientY - start.y;
      if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.7) return;
      st.narrow = dx < 0 ? 'stage' : 'chat'; layout(); persist();
    }, { passive: true });

    splitter.addEventListener('pointerdown', (e) => { e.preventDefault(); splitter.setPointerCapture(e.pointerId); root.classList.add('dragging'); });
    splitter.addEventListener('pointermove', (e) => { if (!root.classList.contains('dragging')) return; const r = root.getBoundingClientRect(); st.w = Math.min(72, Math.max(28, ((e.clientX - r.left) / r.width) * 100)); layout(); });
    const end = () => { root.classList.remove('dragging'); persist(); }; splitter.addEventListener('pointerup', end); splitter.addEventListener('pointercancel', end);
    splitter.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); st.w = Math.min(72, Math.max(28, st.w + (e.key === 'ArrowRight' ? 3 : -3))); layout(); persist(); } });
    splitter.addEventListener('dblclick', () => { st.w = 42; layout(); persist(); });
    layout(); connect();
  }

  window.neonCoding = {
    // Called by the router each time the Coding tab is shown: build once, and dock the one conversation into the left half.
    show(viewEl) {
      if (!root) build(viewEl);
      window.neon?.dock(chatPane);
    },
  };
})();
