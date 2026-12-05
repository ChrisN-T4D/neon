'use strict';
// The Stage: on the Chatting page the chat takes one half and this pane the other. Tabs: Website, Rental and CAD (when those modules are on),
// Mockups (Neon's own design pages from /mockups/, framed by a relative URL so origin and sign-in match) and Diagram (a mind map Neon draws with show_diagram). Neon can open things here (open_workspace, show_diagram); the user can too.
// The divider drags (or use the arrow keys); width, open/closed and the tab are remembered. Below 1000px it is Chat | Stage, one at a time.
(() => {
  const KEY = 'neon.stage';
  // Rental and CAD show only when their modules are on (window.NEON_UI from /ui-config.js)
  const UI = window.NEON_UI ?? {};
  const TABS = [['web', 'Website'], ...(UI.rentalUrl ? [['rental', 'Rental']] : []), ['mockup', 'Mockups'], ...(UI.cad ? [['cad', 'CAD']] : []), ['diagram', 'Diagram']];
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; } })();
  const st = { open: saved.open !== false, tab: TABS.some((t) => t[0] === saved.tab) ? saved.tab : 'web', w: Math.min(72, Math.max(28, saved.w ?? 44)), url: saved.url ?? '', mock: /^[a-z0-9-]{1,60}$/.test(saved.mock ?? '') ? saved.mock : 'avatar', narrow: 'chat' };
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ open: st.open, tab: st.tab, w: st.w, url: st.url, mock: st.mock })); } catch {} };
  const wide = () => window.innerWidth >= 1000;
  let root, chatPane, stageEl, body, tabsEl, hideBtn, showBtn, splitter, switcher;
  const frames = {}, panels = {};
  let pendingOpen = null;
  let diagram = window.neonLastDiagram ?? (() => { try { return JSON.parse(localStorage.getItem(`${KEY}.diagram`)); } catch { return null; } })();

  // ---- web addresses. A development app (/dev/<id>/) still opens in a frame; every other address goes to the shared browser (see drawWeb).
  const isDev = (raw) => /^\/dev\/[a-z][a-z0-9-]{0,39}\/$/.test(String(raw).trim());
  const LAN = /^(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|100\.\d+\.\d+\.\d+|localhost|127\.0\.0\.1)$/i;
  // what the user typed into the address bar -> a full address: "example.com" is https, a lab host with no scheme is http; anything else is not an address
  function addressOf(raw) {
    const t = String(raw ?? '').trim(); if (!t || /\s/.test(t)) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
    const host = t.split(/[/?#:]/)[0]; if (!host.includes('.') && !LAN.test(host)) return null;
    return (LAN.test(host) ? 'http://' : 'https://') + t;
  }
  // a design mockup: always a relative path on this origin (never a typed host), so the sign-in cookie is the shell's own
  const mockName = (raw) => { const n = String(raw ?? '').trim().replace(/^\/?mockups\//, '').replace(/\.html$/, ''); return /^[a-z0-9-]{1,60}(\.(gif|png|jpe?g|webp|mp4|webm|glb))?$/.test(n) ? n : null; }; // a page's name, or a picture, video or model file
  const sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads';
  const frameFor = (key, src, title) => {
    if (!frames[key]) { frames[key] = el('iframe', { src, title, sandbox, allow: 'clipboard-read; clipboard-write' }); if (key === 'web') panels[key].append(frames[key]); else panels[key].replaceChildren(frames[key]); }
    return frames[key];
  };

  // ---- Diagram: horizontal tree, one hue per top-level branch; click a node to ask Neon about it
  const HUES = ['#13c4e8', '#8b5cf6', '#e254c7', '#f0a020', '#19b58a', '#4f7cf0'];
  function layout(nodes) {
    const kids = new Map(nodes.map((n) => [n.id, []])); let root = null;
    for (const n of nodes) { if (n.parent === null) root = n; else kids.get(n.parent)?.push(n); }
    const W = 196, GAP_X = 70, SLOT = 58, pos = new Map(); let leaf = 0;
    const lines = (t) => { const w = t.split(' '), out = ['']; for (const x of w) { const l = out[out.length - 1]; if ((l + ' ' + x).trim().length > 26 && l) out.push(x); else out[out.length - 1] = (l + ' ' + x).trim(); } return out.slice(0, 2).map((s, i, a) => (i === 1 && out.length > 2 ? s.slice(0, 24) + '…' : s.length > 30 ? s.slice(0, 29) + '…' : s)); };
    const place = (n, depth, branch) => {
      const k = kids.get(n.id), b = depth === 1 ? HUES[(kids.get(root.id).indexOf(n)) % HUES.length] : branch;
      let y; if (!k.length) y = leaf++ * SLOT; else { const ys = k.map((c) => place(c, depth + 1, b)); y = (ys[0] + ys[ys.length - 1]) / 2; }
      pos.set(n.id, { n, x: depth * (W + GAP_X), y, depth, hue: b ?? '#6a7cf4', lines: lines(n.label) }); return y;
    };
    place(root, 0, null);
    return { pos, W, width: (Math.max(...[...pos.values()].map((p) => p.depth)) + 1) * (W + GAP_X) - GAP_X, height: Math.max(leaf, 1) * SLOT };
  }
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };
  const zoom = { scale: 1 }; // the main Stage's zoom; a project's Preview pane keeps its own (web/projects.js)
  function drawDiagram() {
    const p = panels.diagram; if (!p) return;
    if (!diagram?.nodes?.length) {
      p.replaceChildren(el('div', { class: 'stage-empty' }, neonSprite('idle', false), el('b', { text: 'Nothing drawn yet' }), el('p', { text: 'Ask Neon to map out an idea and it appears here. Click any box to ask about it.' }),
        el('div', { class: 'stage-try' }, ['Brainstorm ways to improve the Home page', 'Map out the Spring 2027 course prep', 'Draw how the CLIs report to Neon'].map((t) => el('button', { class: 'btn', type: 'button', text: t, onclick: () => say(t) })))));
      return;
    }
    renderDiagram(p, diagram, zoom);
  }
  // Draws a diagram (a diagram.set event's data) into box: a bar (title, zoom, Save SVG) over the tree. Clicking a box puts a question about it in the chat box.
  function renderDiagram(p, diagram, zoom) {
    const redraw = () => renderDiagram(p, diagram, zoom);
    const L = layout(diagram.nodes), PAD = 24, w = L.width + PAD * 2, h = L.height + PAD * 2;
    const svg = svgEl('svg', { class: 'dia', viewBox: `0 0 ${w} ${h}`, width: w * zoom.scale, height: h * zoom.scale, role: 'img', 'aria-label': diagram.title || 'Diagram' });
    const g = svgEl('g', { transform: `translate(${PAD},${PAD})` });
    for (const { n, x, y, hue } of L.pos.values()) { // edges first, so boxes sit on top
      if (n.parent === null) continue; const a = L.pos.get(n.parent), x1 = a.x + L.W, y1 = a.y + 20, x2 = x, y2 = y + 20, mx = (x1 + x2) / 2;
      g.append(svgEl('path', { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, fill: 'none', stroke: hue, 'stroke-width': 2, opacity: .65 }));
    }
    for (const { n, x, y, depth, hue, lines } of L.pos.values()) {
      const hh = lines.length > 1 ? 44 : 34, node = svgEl('g', { class: `dn d${Math.min(depth, 3)}`, transform: `translate(${x},${y + 20 - hh / 2})`, tabindex: 0, role: 'button', 'aria-label': n.label, style: `--c:${depth === 0 ? '#8b5cf6' : hue}` });
      node.append(svgEl('rect', { width: L.W, height: hh, rx: 12 }), ...lines.map((t, i) => svgEl('text', { x: L.W / 2, y: lines.length > 1 ? 18 + i * 15 : hh / 2 + 5, 'text-anchor': 'middle' }, t)));
      if (n.note) node.append(svgEl('title', {}, `${n.label}\n${n.note}`)); else node.append(svgEl('title', {}, n.label));
      const ask = () => say(`About "${n.label}" on the diagram: `, true);
      node.addEventListener('click', ask); node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ask(); } });
      g.append(node);
    }
    svg.append(g);
    const bar = el('div', { class: 'dia-bar' }, el('b', { text: diagram.title || 'Diagram' }), el('span', { class: 'grow' }),
      el('button', { class: 'btn', type: 'button', text: '−', 'aria-label': 'Zoom out', onclick: () => { zoom.scale = Math.max(.4, zoom.scale - .15); redraw(); } }),
      el('button', { class: 'btn', type: 'button', text: 'Fit', onclick: () => { const box = p.querySelector('.dia-wrap'); zoom.scale = Math.min(1.4, Math.max(.4, Math.min((box.clientWidth - 8) / w, (box.clientHeight - 8) / h))); redraw(); } }),
      el('button', { class: 'btn', type: 'button', text: '+', 'aria-label': 'Zoom in', onclick: () => { zoom.scale = Math.min(2, zoom.scale + .15); redraw(); } }),
      el('button', { class: 'btn', type: 'button', text: 'Save SVG', onclick: () => { const s = new XMLSerializer().serializeToString(svg).replace('<svg ', `<svg xmlns="${NS}" `); const a = el('a', { href: URL.createObjectURL(new Blob([s], { type: 'image/svg+xml' })), download: `${(diagram.title || 'diagram').replace(/[^\w-]+/g, '-')}.svg` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); } }));
    p.replaceChildren(bar, el('div', { class: 'dia-wrap' }, svg));
  }
  // put words into the chat box (and send when it is a ready-made prompt)
  function say(text, justFill) {
    const ta = document.querySelector('.neon-ta'); if (!ta) return;
    ta.value = text; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus();
    if (!justFill) ta.form?.requestSubmit();
  }

  // ---- Rental (the Rental module): the rental app framed, with a way out to its own tab. Neon is https, and browsers refuse to show an http page
  // inside an https one, so an http address gets a plain explanation and the link instead of a blank pane.
  function drawRental() {
    const p = panels.rental; if (p.dataset.drawn) return; p.dataset.drawn = '1';
    const url = UI.rentalUrl, open = el('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener', text: 'Open in a new tab ↗' });
    if (url.startsWith('http:')) { p.replaceChildren(el('div', { class: 'stage-empty' }, el('b', { text: 'The rental app opens in its own tab' }), el('p', { text: 'Its address is http, and browsers do not show an http page inside Neon (which is https). Give it an https address (through your proxy) to see it here.' }), open)); return; }
    const frame = el('iframe', { src: url, title: 'Rental', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads' });
    frames.rental = frame; p.replaceChildren(el('div', { class: 'stage-bar' }, el('span', { text: 'Rental' }), open), frame);
  }

  // ---- tabs and panels
  function show(tab, opts = {}) {
    st.tab = tab; if (opts.url != null) st.url = opts.url; persist();
    for (const [k] of TABS) { panels[k].hidden = k !== tab; const b = tabsEl.querySelector(`[data-tab=${k}]`); b.classList.toggle('on', k === tab); b.setAttribute('aria-selected', String(k === tab)); }
    syncVisibility();
    if (tab === 'web') drawWeb(opts.url);
    if (tab === 'mockup') drawMock(opts.link);
    if (tab === 'rental') drawRental();
    if (tab === 'cad') drawCad(opts.link);
    if (tab === 'diagram') drawDiagram();
  }
  // ---- Website: ONE browser that the user and Neon share (the shell's headless Chromium, the `browser` tool's own session "default"). The shell streams its
  // pictures here and forwards the user's mouse, keys and scroll back, so any site loads (even ones that refuse framing) and Neon's tool calls show up live.
  // What the user types goes to the page and nowhere else: the shell does not log it and Neon never sees it. A lab address needs their click on Allow (per origin).
  const BR = '/stage/browser', BTN = ['left', 'middle', 'right'], VPMIN = [360, 240], VPMAX = [1920, 1400];
  let web = null;
  function webPanel() {
    if (web) return web;
    const w = web = { session: 'default', mode: 'live', vp: { width: 1280, height: 900 }, since: null, open: false, active: false, streaming: false, loaded: false, err: false, timer: 0, resizeT: 0, flushT: 0, sending: false, q: [], held: new Set(), setActive: null, goTo: null };
    const input = el('input', { class: 'stage-url', type: 'text', placeholder: 'Type a web address…', 'aria-label': 'Web address', value: st.url ?? '', autocapitalize: 'none', spellcheck: 'false', autocomplete: 'off' });
    const note = el('small', { class: 'stage-note', role: 'status' }), hint = el('small', { class: 'stage-hint', text: 'Click the page to type in it (Shift+Esc to leave). Neon works on this same page and never sees what you type, so type passwords yourself.' });
    const open = el('a', { class: 'btn', href: '#', target: '_blank', rel: 'noopener', text: 'Open in a tab ↗', hidden: '' });
    const sess = el('select', { class: 'stage-sess', 'aria-label': 'Browser session', hidden: '' });
    const approve = el('div', { class: 'stage-approve', role: 'alert', hidden: '' });
    const shot = el('img', { class: 'web-shot', alt: 'The shared web page', draggable: 'false', hidden: '' });
    const empty = el('div', { class: 'stage-empty' }, neonSprite('idle', false), el('b', { text: 'Nothing open yet' }), el('p', { text: 'Type an address above. Neon uses this same page, so you both see the same thing.' }));
    const view = el('div', { class: 'web-view', tabindex: '0', role: 'application', 'aria-label': 'Shared web page. Press Shift+Escape to leave it.' }, shot, empty);
    const say = (text, err) => { note.textContent = text; w.err = !!err; };

    const call = async (op, body) => {
      const r = await fetch(`${BR}/${op}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: w.session, ...body }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `request failed (${r.status})`); return j;
    };
    const stopStream = () => { w.streaming = false; shot.removeAttribute('src'); shot.hidden = true; };
    const startStream = (since) => { w.since = since; w.streaming = true; shot.hidden = false; empty.hidden = true; shot.src = `${BR}/stream?session=${encodeURIComponent(w.session)}&t=${Date.now()}`; sendResize(); };
    shot.onerror = () => { w.streaming = false; }; // the next poll starts it again if the page is still open
    // What the shell says about the session: whether a page is open, where it is now (Neon may have moved it), its title, the open sessions.
    const apply = (s) => {
      w.loaded = true; w.open = !!s.open;
      if (s.sessions) { sess.replaceChildren(...s.sessions.map((n) => el('option', { value: n, text: n }))); sess.hidden = s.sessions.length < 2; if (s.sessions.includes(w.session)) sess.value = w.session; }
      if (!s.open) { stopStream(); empty.hidden = false; return; }
      if (s.viewport) w.vp = s.viewport;
      const shown = /^https?:/.test(s.url) ? s.url : '';
      if (shown) { if (document.activeElement !== input) input.value = shown; if (st.url !== shown) { st.url = shown; persist(); } open.href = shown; open.hidden = false; }
      if (!w.err && approve.hidden) say(s.student ? 'This page is on a student-data service: only Private mode Neon can read or act on it.' : s.title || '');
      if (w.active && w.mode === 'live' && (!w.streaming || w.since !== s.since)) startStream(s.since);
    };
    const poll = async () => {
      if (!w.active) return;
      try {
        const r = await fetch(`${BR}/state?session=${encodeURIComponent(w.session)}`, { credentials: 'same-origin', cache: 'no-store' }), j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `request failed (${r.status})`); if (w.mode === 'live') apply(j);
      } catch (e) { if (!w.loaded) { say(`The shared browser is not available: ${e.message}`, true); empty.hidden = false; } }
      if (w.active) w.timer = setTimeout(poll, 1500);
    };
    w.setActive = (on) => { if (on === w.active) return; w.active = on; clearTimeout(w.timer); if (on) poll(); else { stopStream(); release(); } };
    const setMode = (m) => { w.mode = m; view.hidden = m !== 'live'; if (frames.web) frames.web.hidden = m !== 'app'; if (m === 'app') { stopStream(); release(); } };
    const showApp = (path) => { setMode('app'); approve.hidden = true; say(''); input.value = path; st.url = path; persist(); if (frames.web) frames.web.src = path; else frameFor('web', path, 'Website'); frames.web.hidden = false; open.href = path; open.hidden = false; };
    const goTo = async (raw, allowLab) => {
      if (isDev(raw)) { showApp(String(raw).trim()); return; }
      const url = addressOf(raw); if (!url) { say('That does not look like a web address. Try https://example.com', true); return; }
      approve.hidden = true; say('Loading…');
      try {
        const j = await call('go', { url, allowLab: !!allowLab });
        if (j.needsApproval) { say(''); askLab(j.origin, url); return; }
        setMode('live'); apply(j);
      } catch (e) { say(e.message, true); }
    };
    w.goTo = goTo;
    const askLab = (origin, url) => {
      approve.replaceChildren(el('span', { text: `${origin} is a lab address. Let the shared browser open it? Neon can use that address too until this browser session closes.` }),
        el('button', { class: 'btn pri', type: 'button', text: 'Allow', onclick: () => goTo(url, true) }), el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { approve.hidden = true; } }));
      approve.hidden = false;
    };
    const navAction = async (action) => { say(''); try { apply(await call('nav', { action })); } catch (e) { say(e.message, true); } };
    sess.onchange = () => { w.session = sess.value; w.since = null; stopStream(); clearTimeout(w.timer); if (w.active) poll(); };

    // ---- the user's mouse, scroll and keys, sent to the page in order, one request at a time. Not stored here and never shown to Neon.
    const flush = async () => {
      w.flushT = 0; if (w.sending || !w.q.length) return; w.sending = true; const events = w.q.splice(0, 200);
      try { await call('input', { events }); } catch { /* the session closed: the poll notices */ }
      w.sending = false; if (w.q.length && !w.flushT) w.flushT = setTimeout(flush, 0);
    };
    const push = (ev, moveOnly) => {
      const last = w.q[w.q.length - 1];
      if (moveOnly && last?.t === 'm' && !last.a) w.q[w.q.length - 1] = ev;
      else if (ev.t === 'w' && last?.t === 'w') { last.dx += ev.dx; last.dy += ev.dy; last.x = ev.x; last.y = ev.y; }
      else w.q.push(ev);
      if (!w.flushT) w.flushT = setTimeout(flush, 25);
    };
    const pt = (e) => { const r = shot.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: Math.round((e.clientX - r.left) / r.width * w.vp.width), y: Math.round((e.clientY - r.top) / r.height * w.vp.height) } : { x: 0, y: 0 }; };
    const live = () => w.open && w.mode === 'live' && w.streaming;
    function release() { for (const k of w.held) push({ t: 'k', a: 'up', k }); w.held.clear(); }
    function sendResize() { // the page is laid out at the size of this pane (the shell clamps it to the same limits)
      clearTimeout(w.resizeT);
      w.resizeT = setTimeout(() => {
        const cw = view.clientWidth, ch = view.clientHeight; if (!cw || !ch || !w.open) return;
        const width = Math.min(VPMAX[0], Math.max(VPMIN[0], cw)), height = Math.min(VPMAX[1], Math.max(VPMIN[1], ch));
        if (width !== w.vp.width || height !== w.vp.height) { w.vp = { width, height }; push({ t: 'r', w: width, h: height }); }
      }, 300);
    }
    new ResizeObserver(sendResize).observe(view);
    let dragging = false;
    view.addEventListener('mousedown', (e) => {
      if (!live()) return; e.preventDefault(); view.focus(); const b = BTN[e.button] ?? 'left'; dragging = true;
      push({ t: 'm', a: 'down', ...pt(e), b, c: e.detail || 1 });
      const move = (ev) => push({ t: 'm', ...pt(ev) }, true);
      const up = (ev) => { dragging = false; window.removeEventListener('mousemove', move); push({ t: 'm', a: 'up', ...pt(ev), b, c: ev.detail || 1 }); };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up, { once: true });
    });
    view.addEventListener('mousemove', (e) => { if (live() && !dragging) push({ t: 'm', ...pt(e) }, true); });
    view.addEventListener('contextmenu', (e) => e.preventDefault());
    view.addEventListener('wheel', (e) => { if (!live()) return; e.preventDefault(); const k = e.deltaMode === 1 ? 16 : 1; push({ t: 'w', ...pt(e), dx: e.deltaX * k, dy: e.deltaY * k }); }, { passive: false });
    const keyOf = (e) => (e.key === 'Meta' ? 'Control' : e.key), isPaste = (e) => (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v';
    view.addEventListener('keydown', (e) => {
      if (!live() || e.isComposing || e.key === 'Dead' || e.key === 'Process') return;
      if (e.key === 'Escape' && e.shiftKey) { view.blur(); return; }
      if (isPaste(e)) return; // the paste event below carries the text
      e.preventDefault(); const k = keyOf(e); w.held.add(k); push({ t: 'k', a: 'down', k });
    });
    view.addEventListener('keyup', (e) => { if (!live() || isPaste(e)) return; e.preventDefault(); const k = keyOf(e); w.held.delete(k); push({ t: 'k', a: 'up', k }); });
    view.addEventListener('paste', (e) => { if (!live()) return; e.preventDefault(); const s = e.clipboardData?.getData('text'); if (s) push({ t: 't', s }); });
    view.addEventListener('blur', release);

    const btn = (text, label, onclick) => el('button', { class: 'btn', type: 'button', text, 'aria-label': label, title: label, onclick });
    const form = el('form', { class: 'stage-bar', onsubmit: (e) => { e.preventDefault(); goTo(input.value); } }, btn('←', 'Back', () => navAction('back')), btn('→', 'Forward', () => navAction('forward')), btn('⟳', 'Reload', () => navAction('reload')), input, el('button', { class: 'btn pri', type: 'submit', text: 'Go' }), sess, open);
    input.addEventListener('focus', () => input.select());
    // the Dev previews module: one button per configured dev app (shown in a frame behind Neon's sign-in, not in the shared browser)
    const devRow = (UI.devApps ?? []).length ? el('div', { class: 'stage-devapps' }, el('small', { text: 'Dev previews:' }), ...UI.devApps.map((a) => el('button', { class: 'btn', type: 'button', text: a.label, onclick: () => showApp(`/dev/${a.id}/`) }))) : null;
    panels.web.replaceChildren(form, ...(devRow ? [devRow] : []), hint, note, approve, view); // a development app's frame is added after these (frameFor)
    if (isDev(st.url)) showApp(st.url);
    return w;
  }
  function drawWeb(url) {
    const w = webPanel(); w.setActive(webVisible());
    if (url) w.goTo(url);
  }

  function drawMock(link) {
    const asked = link != null ? mockName(link) : null; if (asked) st.mock = asked; // asked = Neon (or a link) wants this one shown now, so reload it
    const path = (n) => `/mockups/${n.includes('.') ? n : `${n}.html`}`;
    const input = el('input', { class: 'stage-url', type: 'text', placeholder: 'mockup name, e.g. avatar', 'aria-label': 'Mockup name', value: st.mock, autocapitalize: 'none', spellcheck: 'false' });
    const open = el('a', { class: 'btn', href: path(st.mock), target: '_blank', rel: 'noopener', text: 'Open in a tab ↗' });
    const note = el('small', { class: 'stage-note', role: 'status', text: 'Design mockups served by this shell (shell/web/mockups).' });
    const go = (raw, force) => {
      const n = mockName(raw); if (!n) { note.textContent = 'A mockup name is lowercase letters, digits and dashes, like “avatar”, or a picture, video or 3D model like “walk.gif” or “robot.glb”.'; return; }
      note.textContent = ''; st.mock = n; input.value = n; open.href = path(n); persist();
      if (!frames.mockup) frameFor('mockup', path(n), 'Design mockup'); else if (force || new URL(frames.mockup.src, location.href).pathname !== path(n)) frames.mockup.src = path(n);
      frames.mockup.hidden = false;
    };
    const form = el('form', { class: 'stage-bar', onsubmit: (e) => { e.preventDefault(); go(input.value, true); } }, input, el('button', { class: 'btn pri', type: 'submit', text: 'Show' }), open);
    const keep = frames.mockup; panels.mockup.replaceChildren(form, note, ...(keep ? [keep] : []));
    go(st.mock, !!asked);
  }

  let cadViewerModule, cadSession, cadPart = '', cadVersion = 0, viewVisible = false; // the CAD module's tab (the server side is routes/cad.mjs)
  const syncCadVisibility = () => cadSession?.setVisible(viewVisible && !document.hidden && st.tab === 'cad' && (wide() ? st.open : st.narrow === 'stage'));
  const webVisible = () => viewVisible && !document.hidden && st.tab === 'web' && (wide() ? st.open : st.narrow === 'stage');
  const syncVisibility = () => { syncCadVisibility(); web?.setActive(webVisible()); }; // the CAD viewer and the live web page only run while they can be seen
  document.addEventListener('visibilitychange', syncVisibility);
  const disposeCad = () => { cadSession?.dispose(); cadSession = null; };
  async function drawCad(link) {
    const p = panels.cad, asked = link ? new URL(link, location.href).searchParams.get('part') : null;
    if (/^[A-Za-z0-9_-]{1,60}$/.test(asked ?? '')) cadPart = asked;
    disposeCad();
    const state = { part: cadPart, modelVersion: ++cadVersion }, abort = new AbortController();
    const note = el('small', { class: 'stage-note', role: 'status', text: 'CadQuery runs on your PC through its paired node.' });
    const picker = el('select', { class: 'stage-url', 'aria-label': 'CAD part' }), viewer = el('div', { class: 'cad-viewer' }), report = el('div', { class: 'cad-report' }), params = el('div', { class: 'cad-params' });
    const session = cadSession = { dispose: () => { abort.abort(); viewerCtl?.dispose(); if (cadSession === session) cadSession = null; }, setVisible: (value) => viewerCtl?.setVisible(value), alive: () => cadSession === session && !abort.signal.aborted };
    let viewerCtl, rebuilding = false, fileLinks = [];
    const get = async (url, options = {}) => { const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: abort.signal, ...options }); const j = await r.json().catch(() => null); if (!r.ok) throw new Error(j?.error || `request failed (${r.status})`); return j; };
    const stat = (name, value) => el('div', { class: 'cad-stat' }, el('b', { text: name }), el('span', { text: value }));
    const showReport = (j) => { if (!session.alive()) return; const r = j.report || {}; report.replaceChildren(stat('Valid', r.valid == null ? '—' : r.valid ? 'yes' : 'no'), stat('Solids', String(r.solids ?? '—')), stat('Volume', r.volume_mm3 == null ? '—' : `${r.volume_mm3} mm³`), stat('Bounding box', r.bbox_mm?.size ? r.bbox_mm.size.map((x) => `${x} mm`).join(' × ') : '—'), stat('Holes', String(r.cylindrical_faces?.length ?? '—')), ...(j.warnings?.length ? [el('small', { class: 'cad-warning', text: j.warnings.join(' · ') })] : [])); };
    const loadModel = async () => {
      if (!state.part || !session.alive()) return;
      viewerCtl?.dispose(); viewerCtl = null; viewer.replaceChildren(el('div', { class: 'cad-loading', text: 'Loading STL…' }));
      try { cadViewerModule ??= await import('/cad-viewer.js'); if (!session.alive()) return; viewerCtl = cadViewerModule.mount(viewer); syncCadVisibility(); const ok = await viewerCtl.load(`/cad/parts/${encodeURIComponent(state.part)}/file/stl?v=${state.modelVersion}`); if (!ok || !session.alive()) return; }
      catch (e) { if (e.name !== 'AbortError' && session.alive()) viewer.replaceChildren(el('div', { class: 'warnbar', text: `3D viewer unavailable: ${e.message}` })); }
    };
    const setBusy = (busy) => { rebuilding = busy; picker.disabled = busy; params.querySelectorAll('input,button').forEach((x) => { x.disabled = busy; }); };
    const rebuild = async () => {
      if (rebuilding || !session.alive() || !state.part) return;
      setBusy(true); note.textContent = 'Building on your PC…';
      try { const set = Object.fromEntries([...params.querySelectorAll('input')].map((x) => [x.name, x.value])); const j = await get(`/cad/parts/${encodeURIComponent(state.part)}/build`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ set }) }); if (!session.alive()) return; state.modelVersion = ++cadVersion; fileLinks.forEach((a) => { a.href = `${a.dataset.base}?v=${state.modelVersion}`; }); showReport(j); await loadModel(); if (session.alive()) note.textContent = 'Build complete'; }
      catch (e) { if (e.name !== 'AbortError' && session.alive()) note.textContent = `Build failed: ${e.message}`; }
      finally { if (session.alive()) setBusy(false); }
    };
    const loadPart = async () => {
      if (!state.part) { viewer.replaceChildren(el('div', { class: 'stage-empty' }, el('b', { text: 'Choose a CAD part' }), el('p', { text: 'Parts and builds are read from your PC.' }))); return; }
      const j = await get(`/cad/parts/${encodeURIComponent(state.part)}/params`); if (!session.alive()) return;
      const inputs = Object.entries(j.params || {}).map(([k, v]) => el('label', { class: 'cad-param' }, el('span', { text: k }), el('input', { class: 'cad-input', name: k, type: 'text', value: String(v.value ?? v.default ?? ''), inputmode: 'decimal' })));
      params.replaceChildren(...inputs, el('button', { class: 'btn pri', type: 'button', text: 'Rebuild', onclick: rebuild }));
      fileLinks = ['stl', 'step', 'preview'].map((kind) => { const base = `/cad/parts/${encodeURIComponent(state.part)}/file/${kind}`; return el('a', { class: 'btn', href: `${base}?v=${state.modelVersion}`, 'data-base': base, target: '_blank', text: kind === 'stl' ? 'Download STL' : kind === 'step' ? 'Download STEP' : 'Preview PNG' }); });
      p.append(el('div', { class: 'cad-files' }, ...fileLinks)); await loadModel();
    };
    picker.onchange = () => { if (!rebuilding) { cadPart = picker.value; drawCad(`/cad?part=${encodeURIComponent(cadPart)}`); } };
    const toolbar = el('div', { class: 'stage-bar cad-toolbar' }, picker, el('button', { class: 'btn', type: 'button', text: 'Reset view', onclick: () => viewerCtl?.reset() }), el('button', { class: 'btn', type: 'button', text: 'Wireframe', onclick: () => viewerCtl?.toggleWireframe() }));
    p.replaceChildren(toolbar, note, viewer, report, params);
    try { const j = await get('/cad/parts'); if (!session.alive()) return; const rows = j.parts || []; picker.replaceChildren(el('option', { value: '', text: rows.length ? 'Select a part…' : 'No parts found' }), ...rows.map((x) => el('option', { value: x.part, text: x.part }))); picker.value = rows.some((x) => x.part === state.part) ? state.part : (rows[0]?.part || ''); state.part ||= picker.value; if (!cadPart) cadPart = state.part; if (state.part) await loadPart(); }
    catch (e) { if (e.name !== 'AbortError' && session.alive()) note.textContent = `CAD unavailable: ${e.message}`; }
  }

  function layoutSize() { if (root) { root.style.setProperty('--chat-w', `${st.w}%`); root.classList.toggle('stage-closed', !st.open && wide()); root.dataset.narrow = st.narrow; switcher?.querySelectorAll('[data-k]').forEach((b) => { const on = b.dataset.k === st.narrow; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); showBtn.hidden = st.open; splitter.setAttribute('aria-valuenow', String(Math.round(st.w))); syncVisibility(); } }
  function setOpen(v) { st.open = v; if (!v) st.narrow = 'chat'; persist(); layoutSize(); }

  function mount(viewEl) {
    if (root) return chatPane;
    if (window.neonLastDiagram) diagram = window.neonLastDiagram;
    viewEl.classList.add('split');
    chatPane = el('div', { class: 'chatpane' });
    tabsEl = el('div', { class: 'stage-tabs', role: 'tablist', 'aria-label': 'Stage' }, TABS.map(([k, label]) => el('button', { class: 'stage-tab', type: 'button', role: 'tab', 'data-tab': k, 'aria-selected': 'false', text: label, onclick: () => show(k) })));
    hideBtn = el('button', { class: 'btn quiet', type: 'button', text: 'Hide stage', title: 'Give the chat the whole width', onclick: () => setOpen(false) });
    body = el('div', { class: 'stage-body' }, TABS.map(([k]) => (panels[k] = el('section', { class: `stage-panel p-${k}`, role: 'tabpanel', hidden: '' }))));
    stageEl = el('aside', { class: 'stage', 'aria-label': 'Stage' }, el('div', { class: 'stage-head' }, tabsEl, el('span', { class: 'grow' }), hideBtn), body);
    splitter = el('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize chat and stage', 'aria-valuemin': '28', 'aria-valuemax': '72', tabindex: '0', title: 'Drag to resize; double-click to reset' });
    showBtn = el('button', { class: 'btn stage-show', type: 'button', text: 'Show stage', onclick: () => setOpen(true), hidden: '' });
    switcher = el('div', { class: 'split-switch', role: 'group', 'aria-label': 'Chat or stage' }, ['chat', 'stage'].map((k) => el('button', { class: 'btn', type: 'button', 'data-k': k, text: k === 'chat' ? 'Chat' : 'Stage', onclick: () => { st.narrow = k; layoutSize(); if (k === 'stage') show(st.tab); } })));
    root = el('div', { class: 'chatsplit' }, switcher, chatPane, splitter, stageEl, showBtn);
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
      st.narrow = dx < 0 ? 'stage' : 'chat'; layoutSize(); if (st.narrow === 'stage') show(st.tab);
    }, { passive: true });

    // drag + keyboard
    splitter.addEventListener('pointerdown', (e) => { e.preventDefault(); splitter.setPointerCapture(e.pointerId); root.classList.add('dragging'); });
    splitter.addEventListener('pointermove', (e) => { if (!root.classList.contains('dragging')) return; const r = root.getBoundingClientRect(); st.w = Math.min(72, Math.max(28, ((e.clientX - r.left) / r.width) * 100)); layoutSize(); });
    const end = () => { root.classList.remove('dragging'); persist(); }; splitter.addEventListener('pointerup', end); splitter.addEventListener('pointercancel', end);
    splitter.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); st.w = Math.min(72, Math.max(28, st.w + (e.key === 'ArrowRight' ? 3 : -3))); layoutSize(); persist(); } });
    splitter.addEventListener('dblclick', () => { st.w = 44; layoutSize(); persist(); });
    layoutSize(); if (st.open || !wide()) show(st.tab);
    if (pendingOpen) { const spec = pendingOpen; pendingOpen = null; window.neonStage.open(spec); } // asked to open before the chat page was built
    return chatPane;
  }
  addEventListener('resize', () => root && layoutSize());

  window.neonStage = {
    mount, available: () => wide() && !!root,
    setVisible(value) { viewVisible = !!value; syncVisibility(); },
    open(spec) { if (!root) { pendingOpen = spec; return; } st.open = true; st.narrow = 'stage'; layoutSize(); show(spec.tab, spec); },
    // A project's Preview pane draws its own outline with the same drawing (web/projects.js); zoom is its own { scale }.
    renderDiagram: (box, data, zoom = { scale: 1 }) => renderDiagram(box, data, zoom),
    setDiagram(data, { reveal = false } = {}) { diagram = data; try { localStorage.setItem(`${KEY}.diagram`, JSON.stringify(data)); } catch {} zoom.scale = 1; if (root && st.tab === 'diagram') drawDiagram(); if (reveal && root) { st.open = true; layoutSize(); show('diagram'); } },
  };
})();
