// Live adapter for the Ambient Workbench page (Phase 5).
//
// The tools are real pages that already exist on this server, shown inside the Ambient chrome:
//   /term/<project>/       terminal for Main or one project (tmux behind ttyd), with its own key bar
//   /preview/<project>/    the project's preview URL, through the preview proxy
//   /wb/                   Writing and Grading (only when a writing service is configured)
//   /office/               GenOffice desktop stream (only when an office stream is configured)
//   <money url>            Money Matters (only when a URL is configured)
//   /mockups/<file>        design pages
//   /api/lab               what Dev Environments reads: engines, local model, devices, services
//   /ui-config.js          which of the above this Neon has set up
//
// Ambient rebuilds the whole page on every render, and a rebuilt iframe reloads (a terminal reconnects, a Writing
// document closes, the Office desktop restarts). So frames never live inside the page. They live in one layer that
// sits beside the page inside the device frame, and each render only leaves an empty slot where the frame goes.
// After every render this adapter moves the matching frame over its slot, clips it to whatever scrolls around it,
// and hides every other frame (hidden, never removed, so nothing reloads).
//
// A tool that is not set up on this Neon says so. Nothing here falls back to sample data.

// ---------------------------------------------------------------- pure helpers (exported for tests)

/** `window.NEON_UI = {...};` from /ui-config.js, reduced to the few fields used here. Null when it cannot be read. */
export function parseUiConfig(text) {
  const m = /window\.NEON_UI\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(String(text || '').trim());
  if (!m) return null;
  let raw;
  try { raw = JSON.parse(m[1]); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  return {
    writing: Boolean(raw.writing),
    office: Boolean(raw.office),
    moneyMattersUrl: safeHttpUrl(raw.moneyMattersUrl),
  };
}

/** http(s) only, with a trailing slash on a bare origin; anything else (javascript:, data:, blank) is dropped. */
export function safeHttpUrl(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.href;
  } catch { return ''; }
}

/** Terminals the server will start: Main, then one per project. */
export function terminalHosts(projects) {
  const hosts = [{ key: 'main', label: 'Main' }];
  for (const p of Array.isArray(projects) ? projects : []) {
    if (p?.id && p.id !== 'main') hosts.push({ key: String(p.id), label: String(p.name || p.id) });
  }
  return hosts;
}

/** Projects that have a preview URL set. */
export function previewTargets(projects) {
  return (Array.isArray(projects) ? projects : [])
    .filter((p) => p?.id && String(p.previewUrl || '').trim())
    .map((p) => ({ key: String(p.id), label: String(p.name || p.id), url: String(p.previewUrl).trim(), direct: p.previewDirect === true }));
}

/** Which GenOffice sub-views this Neon has: Writing and Grading share the writing service, Documents needs the office stream. */
export function genOfficeTabs(ui) {
  const tabs = [];
  if (ui?.writing) {
    tabs.push({ id: 'write', label: 'Writing', open: '/wb/' });
    tabs.push({ id: 'grade', label: 'Grading', open: '/wb/#ws=grade' });
  }
  if (ui?.office) tabs.push({ id: 'docs', label: 'Documents & Sheets', open: OFFICE_SRC });
  return tabs;
}

export const OFFICE_SRC = '/office/?autoconnect=true&resize=remote&reconnect=true&path=office/websockify#show_control_bar=true';

/** Mockup pages the server may serve. Only the ones that answer are offered. */
export const MOCKUP_FILES = [
  { file: 'ui-schemes.html', label: 'Ambient UI (demo data)' },
  { file: 'avatar.html', label: 'Avatar' },
  { file: 'avatar-refresh.html', label: 'Avatar refresh' },
];

/**
 * Where a frame sits once the parts of it that scrolled out of view are cut away.
 * `rect` is the slot, `clips` are the rectangles of every scrolling or clipping ancestor.
 * Returns the insets (in px, from each side of the slot) to clip the frame by, or { empty: true } when nothing shows.
 */
export function clipInset(rect, clips) {
  let left = rect.left;
  let top = rect.top;
  let right = rect.right;
  let bottom = rect.bottom;
  for (const c of clips || []) {
    left = Math.max(left, c.left);
    top = Math.max(top, c.top);
    right = Math.min(right, c.right);
    bottom = Math.min(bottom, c.bottom);
  }
  if (right - left < 2 || bottom - top < 2) return { empty: true, top: 0, right: 0, bottom: 0, left: 0 };
  return { empty: false, top: top - rect.top, left: left - rect.left, right: rect.right - right, bottom: rect.bottom - bottom };
}

const enc = encodeURIComponent;

/** The frame a tool needs. `key` is also the slot name, so it is stable across renders. */
export function frameSpec(kind, arg = {}) {
  if (kind === 'terminal') {
    return { key: `term:${arg.key}`, src: `/term/${enc(arg.key)}/`, title: `Terminal: ${arg.label || arg.key}`, allow: 'clipboard-read; clipboard-write', open: `/term/${enc(arg.key)}/` };
  }
  if (kind === 'preview') {
    // "Frame directly": load the dev address itself. The proxy under /preview/ moves a page under a path prefix, which
    // breaks apps whose router or API calls assume the root; a frame on the app's own origin needs none of that.
    const direct = arg.direct ? safeHttpUrl(arg.url) : '';
    if (direct) {
      return {
        key: `preview:${arg.key}`, src: direct, title: `Preview: ${arg.label || arg.key}`, open: direct,
        sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads',
        reloadSrc: () => direct,
      };
    }
    const base = `/preview/${enc(arg.key)}/`;
    return {
      key: `preview:${arg.key}`, src: base, title: `Preview: ${arg.label || arg.key}`, open: base,
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads',
      reloadSrc: () => `${base}?_pv=${Date.now()}`,
    };
  }
  if (kind === 'mockup') {
    const src = `/mockups/${enc(arg.file)}`;
    return { key: `mockup:${arg.file}`, src, title: `Mockup: ${arg.label || arg.file}`, open: src, sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads' };
  }
  if (kind === 'wb') {
    const hash = arg.id === 'grade' ? '#ws=grade' : '';
    return { key: `wb:${arg.id}`, src: `/wb/${hash}`, title: arg.id === 'grade' ? 'Grading' : 'Writing', allow: 'clipboard-read; clipboard-write', open: `/wb/${hash}`, needsWbToken: true };
  }
  if (kind === 'office') {
    return { key: 'office', src: OFFICE_SRC, title: 'GenOffice desktop', allow: 'clipboard-read; clipboard-write; fullscreen', open: OFFICE_SRC };
  }
  if (kind === 'money') {
    return {
      key: 'money', src: arg.url, title: 'Money Matters', open: arg.url, referrerpolicy: 'origin',
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads',
    };
  }
  return null;
}

const FRAME_LIMIT = 6;
const SUB_DEFAULTS = { terminal: 'main', genoffice: 'write', previews: '', mockups: '' };

// ---------------------------------------------------------------- adapter
export function createWorkbenchAdapter({ appState, api, handleError, pushToast, renderApp, scheduleRender, setPage, savePreviewUrl }) {
  const S = {
    ui: { status: 'idle', data: null, error: '' },
    lab: { status: 'idle', data: null, error: '' },
    mockups: { status: 'idle', items: [], error: '' },
    sub: { ...SUB_DEFAULTS },
    specs: new Map(), // slot key -> frame spec, written by each render
    frames: new Map(), // slot key -> { key, el, spec, last }
    layer: null,
    ro: null,
    raf: 0,
    booted: false,
    previewDraft: {},
    previewDirectDraft: {},
    previewProject: '',
    previewBusy: false,
    previewMenuOpen: false, // the ⋯ menu that reveals the address form; closed by default so the bar stays one line
  };
  const errText = (e) => e?.message || 'unavailable';

  // ---------------------------------------------------------------- loading
  async function loadUi() {
    S.ui = { ...S.ui, status: 'loading', error: '' };
    try {
      const res = await api('/ui-config.js');
      const data = parseUiConfig(res?.raw);
      if (!data) throw new Error('The server answered, but not with the expected settings.');
      S.ui = { status: 'ready', data, error: '' };
      appState.liveUi = data;
    } catch (err) {
      S.ui = { status: 'error', data: null, error: errText(err) };
    }
    scheduleRender();
  }

  async function loadLab() {
    S.lab = { ...S.lab, status: 'loading', error: '' };
    try {
      S.lab = { status: 'ready', data: await api('/api/lab'), error: '' };
    } catch (err) {
      S.lab = { status: 'error', data: null, error: errText(err) };
    }
    scheduleRender();
  }

  async function loadMockups() {
    S.mockups = { ...S.mockups, status: 'loading', error: '' };
    try {
      const found = [];
      for (const m of MOCKUP_FILES) {
        try {
          // The static handler answers GET only, so ask with GET and drop the body unread.
          const res = await fetch(`/mockups/${enc(m.file)}`, { cache: 'no-store' });
          try { await res.body?.cancel(); } catch { /* nothing to cancel */ }
          if (res.ok) found.push(m);
        } catch { /* a page that does not answer is not offered */ }
      }
      S.mockups = { status: 'ready', items: found, error: '' };
    } catch (err) {
      S.mockups = { status: 'error', items: [], error: errText(err) };
    }
    scheduleRender();
  }

  /** Each tool loads what it needs the first time it is shown. */
  function ensureLoaded(toolId) {
    if ((toolId === 'genoffice' || toolId === 'money') && S.ui.status === 'idle') loadUi();
    if (toolId === 'dev-env' && S.lab.status === 'idle') loadLab();
    if (toolId === 'mockups' && S.mockups.status === 'idle') loadMockups();
  }

  function boot() {
    S.booted = true;
    loadUi(); // Home also needs to know whether Money Matters is linked
  }

  // ---------------------------------------------------------------- frames
  function ensureLayer() {
    if (S.layer?.isConnected) return S.layer;
    const host = document.getElementById('device-frame');
    if (!host) return null;
    const layer = document.createElement('div');
    layer.id = 'wb-frame-layer';
    layer.className = 'wb-frame-layer';
    host.appendChild(layer);
    S.layer = layer;
    return layer;
  }

  function frameFor(spec) {
    let f = S.frames.get(spec.key);
    // A preview can switch between Neon's proxy and the address itself: same slot, new address.
    if (f && f.spec.src !== spec.src) { f.spec = spec; f.el.src = spec.src; }
    if (!f) {
      const layer = ensureLayer();
      if (!layer) return null;
      if (spec.needsWbToken) {
        // The Writing workbench wants a token to skip its own login; this server's proxy supplies the real one.
        try { localStorage.setItem('wb.token', 'via-shell'); } catch { /* storage blocked */ }
      }
      const el = document.createElement('iframe');
      el.className = 'wb-live-frame';
      el.dataset.wbFrame = spec.key;
      el.title = spec.title;
      if (spec.allow) el.allow = spec.allow;
      if (spec.sandbox) el.setAttribute('sandbox', spec.sandbox);
      if (spec.referrerpolicy) el.referrerPolicy = spec.referrerpolicy;
      el.style.display = 'none';
      el.src = spec.src;
      layer.appendChild(el);
      f = { key: spec.key, el, spec, last: Date.now() };
      S.frames.set(spec.key, f);
      evict(spec.key);
    }
    f.last = Date.now();
    return f;
  }

  /** Keep a few frames alive so switching back is instant, but not an unbounded pile of terminals and desktops. */
  function evict(keep) {
    if (S.frames.size <= FRAME_LIMIT) return;
    const idle = [...S.frames.values()].filter((f) => f.key !== keep).sort((a, b) => a.last - b.last);
    while (S.frames.size > FRAME_LIMIT && idle.length) {
      const f = idle.shift();
      f.el.remove();
      S.frames.delete(f.key);
    }
  }

  function reloadFrame(key) {
    const f = S.frames.get(key);
    if (!f) return;
    if (f.spec.reloadSrc) { f.el.src = f.spec.reloadSrc(); return; }
    try { f.el.contentWindow.location.reload(); return; } catch { /* cross-origin: set the address again */ }
    f.el.src = f.spec.src;
  }

  /** A menu, sheet, palette or drawer is open over the page: the frames sit above the page, so they step aside. */
  function overlayOpen() {
    const shell = document.getElementById('app-shell');
    if (shell) {
      const [root, ...extras] = shell.children;
      if (extras.some((el) => !el.matches('[data-toast-stack]'))) return true;
      if (!root) return false;
    }
    return Boolean(appState.accountMenuOpen || appState.radialOpen || appState.phoneSheet || appState.mobileStudioSheetOpen
      || appState.notesOpen || appState.homeCustomizeOpen || appState.mobileHomeCustomizeOpen || appState.threadManageOpen);
  }

  function clipsOf(slot) {
    const rects = [];
    for (let n = slot.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') rects.push(n.getBoundingClientRect());
    }
    return rects;
  }

  function sync() {
    S.raf = 0;
    const layer = ensureLayer();
    if (!layer) return;
    const slot = document.querySelector('[data-wb-slot]');
    const wantKey = slot?.dataset.wbSlot || '';
    const spec = wantKey ? S.specs.get(wantKey) : null;
    const f = spec ? frameFor(spec) : null;
    const covered = overlayOpen();
    for (const other of S.frames.values()) {
      if (other !== f) other.el.style.display = 'none';
    }
    if (!f || !slot) return;
    const host = layer.parentElement;
    const hostRect = host.getBoundingClientRect();
    const r = slot.getBoundingClientRect();
    const clip = clipInset(r, clipsOf(slot));
    const s = f.el.style;
    s.display = 'block';
    s.left = `${r.left - hostRect.left - host.clientLeft}px`;
    s.top = `${r.top - hostRect.top - host.clientTop}px`;
    s.width = `${r.width}px`;
    s.height = `${r.height}px`;
    s.clipPath = clip.empty ? 'inset(50%)' : `inset(${clip.top}px ${clip.right}px ${clip.bottom}px ${clip.left}px)`;
    s.visibility = clip.empty || covered ? 'hidden' : 'visible';
    s.pointerEvents = clip.empty || covered ? 'none' : 'auto';
    // The slot says what is behind the frame while it loads, and why it is hidden when a menu is open.
    slot.dataset.covered = covered ? 'true' : 'false';
  }

  function queueSync() {
    if (!S.raf) S.raf = requestAnimationFrame(sync);
  }

  function watchSlot(slot) {
    if (!S.ro) {
      S.ro = new ResizeObserver(queueSync);
      window.addEventListener('resize', queueSync);
      // Scrolling anywhere (the canvas, the phone's content column) moves the slot.
      document.addEventListener('scroll', queueSync, true);
    }
    S.ro.disconnect();
    if (slot) S.ro.observe(slot);
    const host = document.getElementById('device-frame');
    if (host) S.ro.observe(host);
  }

  function onRender() {
    const slot = document.querySelector('[data-wb-slot]');
    if (!slot && !S.frames.size) return;
    watchSlot(slot);
    sync();
  }

  // ---------------------------------------------------------------- views
  const toolNote = {
    previews: 'Each project that has a preview URL, shown through Neon so it opens from anywhere you reach Neon, or framed directly when its app needs its own address.',
    mockups: 'Design pages kept in this repo.',
    'dev-env': 'What is running for you right now: projects, engines, the local model, paired devices and services.',
    genoffice: 'Writing, Grading and the Office desktop, each shown only when this Neon has it set up.',
    money: 'Money Matters, opened from the address this Neon is configured with.',
    terminal: 'A real shell, one per project. Each keeps running when you switch away.',
  };

  function noteFor(item) {
    return toolNote[item.id] || item.note;
  }

  /** Nav caption: say plainly when a tool is not set up here. */
  function subFor(item) {
    const ui = S.ui.status === 'ready' ? S.ui.data : null;
    if (ui && item.id === 'genoffice' && !ui.writing && !ui.office) return 'Not set up here';
    if (ui && item.id === 'money' && !ui.moneyMattersUrl) return 'Not set up here';
    return item.sub;
  }

  function emptyBlock(h, text, { retry = null, tone = '' } = {}) {
    return h('div', { class: `u-empty-state ${tone}`.trim(), 'data-wb-empty': 'true' },
      h('p', { text }),
      retry ? h('button', { class: 'u-btn sm', type: 'button', text: 'Try again', onclick: retry }) : null);
  }

  function slotBlock(h, spec, mobile) {
    S.specs.set(spec.key, spec);
    return h('div', { class: `wb-live-slot ${mobile ? 'mob' : ''}`.trim(), 'data-wb-slot': spec.key, 'aria-label': spec.title },
      h('span', { class: 'wb-live-slot-note', text: 'Loading…' }));
  }

  function tabRow(h, tabs, current, onPick, attr) {
    if (!tabs.length) return null;
    // One scrollable group, so a long list of projects scrolls on its own and never pushes Reload and Open off the bar.
    return h('div', { class: 'wb-live-tabs' }, tabs.map((t) => h('button', {
      class: `u-btn sm ${t.key === current ? 'pri' : ''}`.trim(), type: 'button',
      ...(attr ? { [attr]: t.key } : {}), text: t.label, onclick: () => onPick(t.key),
    })));
  }

  // While the stage head asks for it (desktop and tablet), the tool's bar is handed to the head, which shows the
  // title, the group and this bar as one row. The phone has no stage head, so there the bar stays above the frame.
  let headSlot = null;
  /** Put a bar above the frame, or give it to the stage head when the head asked for it. Returns what to place in the body. */
  function placeBar(bar) {
    if (headSlot && !headSlot.bar) { headSlot.bar = bar; return null; }
    return bar;
  }

  /**
   * The one compact bar above a tool's frame: picker chips, then Reload, Open and — when `menu` is given —
   * the ⋯ button that expands the address form only when it is wanted.
   */
  function toolbar(h, { tabs = [], current = '', onPick = () => {}, attr = '', spec = null, extra = null, menu = null }) {
    return placeBar(h('div', { class: 'wb-subtab-row wb-live-bar', 'data-wb-bar': 'true' },
      tabRow(h, tabs, current, onPick, attr),
      h('span', { class: 'wb-live-bar-spacer' }),
      extra,
      spec ? h('button', { class: 'u-btn sm', type: 'button', 'data-wb-reload': spec.key, text: 'Reload', onclick: () => reloadFrame(spec.key) }) : null,
      spec ? h('a', { class: 'u-btn sm', href: spec.open, target: '_blank', rel: 'noopener', 'data-wb-open': spec.key, text: 'Open ↗' }) : null,
      menu ? h('button', {
        class: `u-btn sm ${menu.open ? 'pri' : ''}`.trim(),
        type: 'button',
        'data-wb-bar-menu': 'true',
        'aria-expanded': menu.open ? 'true' : 'false',
        title: 'Preview address',
        'aria-label': 'Preview address',
        text: '⋯',
        onclick: menu.onToggle,
      }) : null));
  }

  const pick = (tool) => (key) => { S.sub[tool] = key; renderApp(); };

  function viewTerminal(ctx, mobile) {
    const { h } = ctx;
    const hosts = terminalHosts(appState.projects);
    const key = hosts.some((x) => x.key === S.sub.terminal) ? S.sub.terminal : 'main';
    const host = hosts.find((x) => x.key === key);
    const spec = frameSpec('terminal', { key, label: host.label });
    return h('div', { class: 'wb-live', 'data-wb-live': 'terminal' },
      toolbar(h, { tabs: hosts, current: key, onPick: pick('terminal'), attr: 'data-term-host', spec }),
      slotBlock(h, spec, mobile));
  }

  function viewPreviews(ctx, mobile) {
    const { h } = ctx;
    if (!appState.projectsLoaded) return emptyBlock(h, 'Loading projects…');
    const projects = appState.projects || [];
    const targets = previewTargets(projects);
    const selectedKey = targets.some((t) => t.key === S.sub.previews) ? S.sub.previews : (targets[0]?.key || '');
    const formPid = projects.some((p) => p.id === S.previewProject) ? S.previewProject : (selectedKey || projects[0]?.id || '');
    const formProj = projects.find((p) => p.id === formPid);
    const draft = S.previewDraft[formPid] !== undefined ? S.previewDraft[formPid] : (formProj?.previewUrl || '');
    const directNow = S.previewDirectDraft[formPid] !== undefined ? S.previewDirectDraft[formPid] : formProj?.previewDirect === true;

    const select = h('select', { class: 'beta-input sm live-select', 'data-keep': 'wb.pv.project', 'aria-label': 'Project for the preview address' },
      projects.map((p) => h('option', { value: p.id, text: p.name || p.id })));
    select.value = formPid;
    select.addEventListener('change', () => {
      S.previewProject = select.value;
      if (previewTargets(appState.projects).some((t) => t.key === select.value)) S.sub.previews = select.value;
      renderApp();
    });
    const input = h('input', { class: 'beta-input sm', type: 'url', 'data-keep': 'wb.pv.url', placeholder: 'http://localhost:3000', 'aria-label': 'Preview address' });
    input.value = draft;
    input.addEventListener('input', () => { S.previewDraft[formPid] = input.value; });
    const directBox = h('input', { type: 'checkbox', 'data-keep': 'wb.pv.direct', 'data-wb-preview-direct': 'true' });
    directBox.checked = directNow;
    directBox.addEventListener('change', () => { S.previewDirectDraft[formPid] = directBox.checked; renderApp(); });
    const save = async () => {
      if (!formPid || S.previewBusy) return;
      S.previewBusy = true;
      renderApp();
      try {
        const url = String(S.previewDraft[formPid] ?? formProj?.previewUrl ?? '').trim();
        // The projects adapter toasts on success and reports its own failure, then leaves the project unchanged.
        await savePreviewUrl(formPid, url, directNow);
        const saved = (appState.projects || []).find((p) => p.id === formPid);
        if (String(saved?.previewUrl || '').trim() === url && (saved?.previewDirect === true) === directNow) {
          delete S.previewDraft[formPid];
          delete S.previewDirectDraft[formPid];
          if (url) S.sub.previews = formPid;
          reloadFrame(`preview:${formPid}`);
        }
      } catch (err) {
        handleError(err, 'Could not save the preview address');
      } finally {
        S.previewBusy = false;
        renderApp();
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    // https page + http address: the browser refuses to frame it, so say so rather than leave a blank frame.
    const blocked = directNow && window.location.protocol === 'https:' && /^http:/i.test(String(draft).trim());
    const form = h('div', { class: 'wb-live-form', 'data-wb-preview-form': 'true' },
      select, input,
      h('label', { class: 'wb-live-check', title: 'Load the address itself in the frame instead of through Neon. Use it for an app that needs its own address, such as one with its own router or API calls.' },
        directBox, h('span', { text: 'Frame directly' })),
      h('button', { class: 'u-btn sm pri', type: 'button', text: S.previewBusy ? 'Saving…' : 'Save address', disabled: S.previewBusy ? true : null, onclick: save }),
      blocked ? h('p', { class: 'wb-live-hint', text: 'This page is https, so the browser will not frame an http address. Use the Open link, or give an https address.' }) : null);

    if (!projects.length) return emptyBlock(h, 'There are no projects yet. Add a project first, then give it a preview address.');
    if (!targets.length) {
      // Nowhere to preview yet, so the form IS the tool: it stays open and the bar has no menu to hide it.
      return h('div', { class: 'wb-live', 'data-wb-live': 'previews' },
        emptyBlock(h, 'No project has a preview address yet. Pick a project and give it the address of its dev server.'),
        form);
    }
    const target = targets.find((t) => t.key === selectedKey);
    const spec = frameSpec('preview', { key: target.key, label: target.label, url: target.url, direct: target.direct });
    return h('div', { class: 'wb-live', 'data-wb-live': 'previews' },
      toolbar(h, {
        tabs: targets, current: selectedKey, onPick: pick('previews'), attr: 'data-wb-preview', spec,
        menu: { open: S.previewMenuOpen, onToggle: () => { S.previewMenuOpen = !S.previewMenuOpen; renderApp(); } },
      }),
      // One compact bar by default; the address form appears only when the ⋯ menu asks for it.
      S.previewMenuOpen ? form : null,
      slotBlock(h, spec, mobile));
  }

  function viewMockups(ctx, mobile) {
    const { h } = ctx;
    if (S.mockups.status === 'idle' || S.mockups.status === 'loading') return emptyBlock(h, 'Looking for mockup pages…');
    if (S.mockups.status === 'error') return emptyBlock(h, `Could not look for mockup pages: ${S.mockups.error}.`, { retry: loadMockups });
    const items = S.mockups.items.map((m) => ({ key: m.file, label: m.label }));
    if (!items.length) return emptyBlock(h, 'No mockup pages are served by this Neon.');
    const key = items.some((x) => x.key === S.sub.mockups) ? S.sub.mockups : items[0].key;
    const m = S.mockups.items.find((x) => x.file === key);
    const spec = frameSpec('mockup', { file: key, label: m.label });
    return h('div', { class: 'wb-live', 'data-wb-live': 'mockups' },
      toolbar(h, { tabs: items, current: key, onPick: pick('mockups'), attr: 'data-wb-mockup', spec }),
      slotBlock(h, spec, mobile));
  }

  function viewGenOffice(ctx, mobile) {
    const { h } = ctx;
    if (S.ui.status === 'idle' || S.ui.status === 'loading') return emptyBlock(h, 'Checking what is set up…');
    if (S.ui.status === 'error') return emptyBlock(h, `Could not check what is set up: ${S.ui.error}.`, { retry: loadUi });
    const tabs = genOfficeTabs(S.ui.data);
    if (!tabs.length) return emptyBlock(h, 'Neither Writing nor the Office desktop is set up on this Neon.');
    const id = tabs.some((t) => t.id === S.sub.genoffice) ? S.sub.genoffice : tabs[0].id;
    const spec = id === 'docs' ? frameSpec('office') : frameSpec('wb', { id });
    return h('div', { class: 'wb-live', 'data-wb-live': 'genoffice' },
      toolbar(h, { tabs: tabs.map((t) => ({ key: t.id, label: t.label })), current: id, onPick: pick('genoffice'), attr: 'data-wb-office', spec }),
      slotBlock(h, spec, mobile));
  }

  function viewMoney(ctx, mobile) {
    const { h } = ctx;
    if (S.ui.status === 'idle' || S.ui.status === 'loading') return emptyBlock(h, 'Checking what is set up…');
    if (S.ui.status === 'error') return emptyBlock(h, `Could not check what is set up: ${S.ui.error}.`, { retry: loadUi });
    const url = S.ui.data.moneyMattersUrl;
    if (!url) return emptyBlock(h, 'Money Matters is not set up on this Neon.');
    const spec = frameSpec('money', { url });
    return h('div', { class: 'wb-live', 'data-wb-live': 'money' },
      toolbar(h, { spec }),
      slotBlock(h, spec, mobile));
  }

  function viewDevEnv(ctx) {
    const { h } = ctx;
    const projects = appState.projects || [];
    const refresh = h('button', { class: 'u-btn sm', type: 'button', text: 'Refresh', onclick: loadLab });
    const tiles = [];

    tiles.push(h('div', { class: 'wb-tile', 'data-wb-dev': 'projects' },
      h('div', { class: 'wb-tile-top' }, h('strong', { text: 'Projects' }), h('span', { class: 'u-pill plan', text: appState.projectsLoaded ? String(projects.length) : '…' })),
      !appState.projectsLoaded
        ? h('p', { text: 'Loading projects…' })
        : (projects.length
          ? projects.map((p) => h('button', {
            class: 'u-row-btn live-dev-row', type: 'button', title: 'Open in Projects',
            onclick: () => { appState.activeProject = p.id; setPage('projects'); },
          }, h('span', { text: p.name || p.id }), h('span', { class: 'live-dev-sub', text: p.statusLabel || '' })))
          : h('p', { text: 'No projects yet.' }))));

    if (S.lab.status === 'idle' || S.lab.status === 'loading') {
      tiles.push(h('div', { class: 'wb-tile' }, h('p', { text: 'Reading the lab…' })));
    } else if (S.lab.status === 'error') {
      tiles.push(h('div', { class: 'wb-tile' },
        h('div', { class: 'wb-tile-top' }, h('strong', { text: 'Lab' }), h('span', { class: 'u-pill need', text: 'Not loaded' })),
        h('p', { text: `Could not read the lab: ${S.lab.error}.` })));
    } else {
      const lab = S.lab.data || {};
      const engines = Array.isArray(lab.engines) ? lab.engines.filter((e) => e.enabled) : [];
      const devices = Array.isArray(lab.devices) ? lab.devices : [];
      const services = Array.isArray(lab.services) ? lab.services : [];
      const llm = lab.localLlm;
      const row = (name, ok, text) => h('div', { class: 'live-dev-row static' }, h('span', { text: name }), h('span', { class: `u-pill ${ok ? 'run' : 'need'}`, text }));
      tiles.push(h('div', { class: 'wb-tile', 'data-wb-dev': 'engines' },
        h('div', { class: 'wb-tile-top' }, h('strong', { text: 'Engines' }), h('span', { class: 'u-pill plan', text: `${engines.filter((e) => e.ready).length}/${engines.length} ready` })),
        engines.length ? engines.map((e) => row(e.label || e.id, e.ready, e.ready ? 'Ready' : 'Not ready')) : h('p', { text: 'No engine is enabled.' })));
      tiles.push(h('div', { class: 'wb-tile', 'data-wb-dev': 'local-model' },
        h('div', { class: 'wb-tile-top' }, h('strong', { text: 'Local model' }), llm ? h('span', { class: `u-pill ${llm.ok ? 'run' : 'need'}`, text: llm.ok ? 'Up' : 'Down' }) : null),
        llm
          ? h('p', { text: llm.ok ? `${llm.label || 'Local model'} is answering${Array.isArray(llm.models) && llm.models.length ? `, serving ${llm.models.join(', ')}` : ''}.` : `${llm.label || 'Local model'} is not answering.` })
          : h('p', { text: 'No local model is set up.' })));
      tiles.push(h('div', { class: 'wb-tile', 'data-wb-dev': 'devices' },
        h('div', { class: 'wb-tile-top' }, h('strong', { text: 'Paired devices' }), h('span', { class: 'u-pill plan', text: `${devices.filter((d) => d.online).length}/${devices.length} online` })),
        devices.length ? devices.map((d) => row(d.label || d.id, d.online, d.online ? 'Online' : 'Offline')) : h('p', { text: 'No device is paired.' })));
      tiles.push(h('div', { class: 'wb-tile', 'data-wb-dev': 'services' },
        h('div', { class: 'wb-tile-top' }, h('strong', { text: 'Services' }), h('span', { class: 'u-pill plan', text: `${services.filter((s) => s.ok).length}/${services.length} answering` })),
        services.length ? services.map((s) => row(s.label || s.id, s.ok, s.ok ? 'Answering' : 'Not answering')) : h('p', { text: 'No services are listed.' })));
    }
    return h('div', { class: 'wb-live', 'data-wb-live': 'dev-env' },
      placeBar(h('div', { class: 'wb-subtab-row wb-live-bar', 'data-wb-bar': 'true' }, h('span', { class: 'wb-live-bar-spacer' }), refresh)),
      h('div', { class: 'wb-surface-grid' }, tiles));
  }

  /** The body of one tool, for both the desktop canvas and the phone card. */
  function render(ctx, toolId, { mobile = false, headSlot: slot = null } = {}) {
    ensureLoaded(toolId);
    headSlot = slot;
    try {
      if (toolId === 'terminal') return viewTerminal(ctx, mobile);
      if (toolId === 'previews') return viewPreviews(ctx, mobile);
      if (toolId === 'mockups') return viewMockups(ctx, mobile);
      if (toolId === 'genoffice') return viewGenOffice(ctx, mobile);
      if (toolId === 'money') return viewMoney(ctx, mobile);
      if (toolId === 'dev-env') return viewDevEnv(ctx);
      return emptyBlock(ctx.h, 'This tool is not available on this Neon.');
    } finally {
      headSlot = null;
    }
  }

  return { boot, onRender, render, noteFor, subFor, reloadFrame, loadUi, ui: () => S.ui };
}
