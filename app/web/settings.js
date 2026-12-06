'use strict';
// Settings. One tabbed dialog, opened from the chat's gear (overlay.js, the Chatting page) and from the Job Board bar (shell.js):
// window.neonSettings.open(tabId?). Tabs: Engine roles (here), then Gateway rules, Soul, Tokens and Auto Review (settings-rules.js registers them).
// Engine roles: a table of roles (name, engine, model, jobs, what it does now), the default engine per surface, add / rename /
// remove, and Reset to defaults. The server (GET/PUT /settings/roles, POST /settings/roles/reset) validates and saves; a save applies to the
// next chat turn or Board card with no restart. Work marked private never leaves the private local model whatever is set here.
(() => {
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const ENGINE_NAME = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
  let dlg = null, data = null, draft = null, busy = false;
  const api = async (path, opts) => {
    const r = await fetch(path, { credentials: 'same-origin', ...opts }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `failed (${r.status})`), { errors: j.errors });
    return j;
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const draftOf = (d) => ({ roles: clone(d.config.roles), defaults: clone(d.config.defaults) });

  // The same reading of an engine + model as the server's (chat/engine-roles.mjs), for the live "now" column while you edit.
  const isLocal = (engine, model) => engine === 'opencode' && (model || data.localModel).startsWith('local/');
  function nowText(engine, model, surface) {
    if (!engine) return { text: 'Unassigned: nothing is routed to this role.', tone: 'warn' };
    if (engine === 'auto') return { text: surface === 'chat' ? 'Automatic: Claude or Codex by plan headroom.' : "The card's own agent.", tone: '' };
    const st = (data.engines ?? []).find((e) => e.id === engine), local = isLocal(engine, model);
    const m = model || (engine === 'opencode' ? data.localModel : 'default model');
    const bad = st && st.available === false ? ` Unavailable: ${st.reason}.` : '';
    // The local model is a helper the other roles call (ask27b). A job word never picks it, and it owns no cards.
    const helper = !local ? '' : surface === 'card' ? ' Ignored for cards: the local model owns no cards.' : surface ? '' : ' Helper the other roles call; it owns no cards and is never picked by a job word.';
    return { text: `${ENGINE_NAME[engine]} · ${m} · ${local ? 'private (local)' : 'cloud'}.${helper}${bad}`, tone: bad ? 'bad' : local ? 'ok' : '' };
  }

  // The model picker: a select of the engine's known models, "Default" (blank: the engine's own) and "Custom...", which reveals a text box for
  // any other name. A select, not a datalist: Android WebView (the phone app) does not reliably show datalist suggestions, and a datalist hides
  // options that do not match what is already typed. `owner` is the role/default object; customOpen remembers its box was opened across re-renders.
  const CUSTOM = '__custom__', customOpen = new WeakSet();
  function modelInput(get, set, engine, owner) {
    const known = data.knownModels?.[engine] ?? [], cur = get() ?? '';
    if (cur && !known.includes(cur)) customOpen.add(owner); // a saved name the list does not know is shown as free text
    const open = customOpen.has(owner);
    const sel = el('select', { class: 'roles-in roles-model-pick', 'aria-label': 'Model (pick one, or Custom to type a name)' },
      el('option', { value: '', text: engine === 'opencode' ? `Default (${data.localModel})` : 'Default model' }),
      ...known.map((m) => el('option', { value: m, text: m })), el('option', { value: CUSTOM, text: 'Custom...' }));
    const inp = el('input', { type: 'text', class: 'roles-in roles-model-custom', value: cur, placeholder: engine === 'opencode' ? data.localModel : 'model name; blank is the default', maxlength: '100', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-label': 'Custom model name (blank is the default)', hidden: !open });
    sel.value = open ? CUSTOM : cur;
    sel.addEventListener('change', () => {
      if (sel.value === CUSTOM) { customOpen.add(owner); inp.hidden = false; inp.value = get() ?? ''; inp.focus(); return; }
      customOpen.delete(owner); inp.hidden = true; inp.value = sel.value; set(sel.value); renderNow();
    });
    inp.addEventListener('input', () => { set(inp.value.trim()); renderNow(); });
    return el('div', { class: 'roles-model' }, sel, inp);
  }
  function engineSelect(value, set, { auto = false } = {}) {
    const s = el('select', { class: 'roles-in', 'aria-label': 'Engine' }, auto ? el('option', { value: 'auto', text: 'Automatic' }) : el('option', { value: '', text: 'Unassigned' }),
      ...['claude', 'codex', 'opencode'].map((e) => el('option', { value: e, text: ENGINE_NAME[e] })));
    s.value = value; s.addEventListener('change', () => { set(s.value); render(); });
    return s;
  }

  const nowCells = []; // [{ node, get: () => ({engine, model, surface}) }] re-read as you type
  function renderNow() { for (const c of nowCells) { const { engine, model, surface } = c.get(), t = nowText(engine, model, surface); c.node.textContent = t.text; c.node.className = `roles-now ${t.tone}`; } }
  const nowCell = (get) => { const node = el('div', { class: 'roles-now', 'aria-live': 'polite' }); nowCells.push({ node, get }); return node; };

  function roleRow(r, i) {
    const jobs = el('textarea', { class: 'roles-in roles-jobs', rows: '4', 'aria-label': `Kinds of work for ${r.name || 'this role'}, one per line`, placeholder: 'one kind of work per line' });
    jobs.value = (r.jobs ?? []).join('\n');
    jobs.addEventListener('input', () => { r.jobs = jobs.value.split('\n').map((x) => x.trim()).filter(Boolean); });
    const name = el('input', { type: 'text', class: 'roles-in roles-name', value: r.name, maxlength: '40', 'aria-label': 'Role name', spellcheck: 'false' });
    name.addEventListener('input', () => { r.name = name.value; });
    const desc = el('input', { type: 'text', class: 'roles-in roles-desc', value: r.description ?? '', maxlength: '400', placeholder: 'What this role does', 'aria-label': `What ${r.name || 'this role'} does` });
    desc.addEventListener('input', () => { r.description = desc.value; });
    const rm = el('button', { class: 'btn quiet', type: 'button', text: 'Remove', 'aria-label': `Remove role ${r.name}`, onclick: () => { draft.roles.splice(i, 1); render(); } });
    return el('tr', { class: 'roles-row' },
      el('td', { 'data-label': 'Role' }, name, desc),
      el('td', { 'data-label': 'Engine' }, engineSelect(r.engine, (v) => { r.engine = v; if (v !== 'opencode' && /^local\//.test(r.model)) r.model = ''; }), modelInput(() => r.model, (v) => { r.model = v; }, r.engine, r)),
      el('td', { 'data-label': 'Takes' }, jobs),
      el('td', { 'data-label': 'Now' }, nowCell(() => ({ engine: r.engine, model: r.model })), rm));
  }
  function defaultRow(surface, label) {
    const d = draft.defaults[surface];
    return el('tr', { class: 'roles-row roles-default' },
      el('td', { 'data-label': 'For' }, el('b', { text: label }), el('div', { class: 'sub', text: surface === 'chat' ? 'Messages that match no role.' : 'Cards that match no role.' })),
      el('td', { 'data-label': 'Engine' }, engineSelect(d.engine, (v) => { d.engine = v; if (v === 'auto') d.model = ''; else if (v !== 'opencode' && /^local\//.test(d.model)) d.model = ''; }, { auto: true }), d.engine === 'auto' ? null : modelInput(() => d.model, (v) => { d.model = v; }, d.engine, d)),
      el('td', { 'data-label': 'Takes' }, el('span', { class: 'sub', text: 'Everything else' })),
      el('td', { 'data-label': 'Now' }, nowCell(() => ({ engine: d.engine, model: d.model, surface }))));
  }

  const status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
  const say = (text, bad = false, list = null) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.replaceChildren(text, ...(list ?? []).map((t) => el('div', { text: t }))); };
  const body = el('div', { class: 'roles' });

  function render() {
    nowCells.length = 0;
    if (!data) { body.replaceChildren(el('p', { class: 'sub', text: 'Loading…' })); return; }
    const table = el('table', { class: 'roles-table' }, el('thead', {}, el('tr', {}, ['Role', 'Engine and model', 'Takes these kinds of work', 'Now'].map((h) => el('th', { text: h })))),
      el('tbody', {}, draft.roles.map(roleRow), defaultRow('chat', 'Default for chat'), defaultRow('card', 'Default for Board cards')));
    const save = el('button', { class: 'btn pri', type: 'button', text: 'Save', onclick: onSave, disabled: busy });
    const add = el('button', { class: 'btn', type: 'button', text: 'Add role', onclick: () => { let n = 1; while (draft.roles.some((r) => r.name.toLowerCase() === `role ${n}`)) n++; draft.roles.push({ name: `role ${n}`, engine: '', model: '', jobs: [], description: '' }); render(); } });
    const reset = el('button', { class: 'btn', type: 'button', text: 'Reset to defaults', onclick: onReset, disabled: busy });
    body.replaceChildren(
      el('p', { class: 'sub', text: 'Each role names an engine and a model, and the kinds of work it takes. A job goes to the first role whose list names it; anything else uses the default row. Leave the model blank for the engine\'s own default. An explicit pick on a card or in the chat always wins. Saving applies to the next chat message or card: no restart.' }),
      el('p', { class: 'sub', text: 'The local model is a helper, not a card owner: the orchestrator and the designer own cards and call it for bounded grunt work, so a role on the local model is never picked by a job word. Privacy: work marked private always stays on the private local model, whatever is set here (a card runs there only as an explicit private run). A role that takes private work must use OpenCode on a local model, and Neon refuses to save it otherwise. If a role\'s engine is unavailable, Neon says so; it never quietly switches to a cloud engine.' }),
      data.problem ? el('div', { class: 'warnbar', role: 'alert', text: data.problem }) : null,
      data.brokerUp === false ? el('div', { class: 'warnbar', role: 'alert', text: 'The local model is not answering, so roles on the local model cannot run right now.' }) : null,
      el('div', { class: 'tw' }, table),
      el('div', { class: 'roles-actions' }, add, reset, el('span', { class: 'sp' }), el('span', { class: 'chip', text: data.source === 'local' ? 'your saved table' : 'built-in defaults' }), save), status);
    renderNow();
  }

  async function onSave() {
    busy = true; say('Saving…'); render();
    try { data = await api('/settings/roles', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roles: draft.roles, defaults: draft.defaults }) }); draft = draftOf(data); busy = false; render(); say('Saved. It applies to the next chat message or card.'); }
    catch (e) { busy = false; render(); say(e.errors?.length ? 'Not saved:' : `Not saved: ${e.message}`, true, e.errors); }
  }
  async function onReset() {
    if (!confirm('Reset every role and both defaults to the built-in table? Your saved changes are discarded.')) return;
    busy = true; say('Resetting…'); render();
    try { data = await api('/settings/roles/reset', { method: 'POST' }); draft = draftOf(data); busy = false; render(); say('Back to the built-in defaults.'); }
    catch (e) { busy = false; render(); say(`Could not reset: ${e.message}`, true); }
  }

  async function loadRoles() {
    data = null; draft = null; render(); say('');
    try { data = await api('/settings/roles'); draft = draftOf(data); render(); }
    catch (e) { body.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load the roles: ${e.message}` })); }
  }
  const rolesDirty = () => !!(data && draft) && JSON.stringify({ roles: draft.roles, defaults: draft.defaults }) !== JSON.stringify({ roles: data.config.roles, defaults: data.config.defaults });

  // ---- the tabs. Engine roles is here; Gateway rules and Soul register themselves from settings-rules.js.
  // A tab is { id, label, mount(host) -> { dirty() } | undefined }: mount draws into the host it is given (fresh each time the tab opens) and may report unsaved edits.
  const tabs = [
    { id: 'roles', label: 'Engine roles', mount: (host) => { host.replaceChildren(body); loadRoles(); return { dirty: rolesDirty }; } },
    { id: 'home-layout', label: 'Home layout', mount: (host) => { window.neonHomeLayout.mount(host).catch((e) => host.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load Home layout: ${e.message}` }))); } }
  ];
  const register = (tab) => { if (tab?.id && typeof tab.mount === 'function' && !tabs.some((t) => t.id === tab.id)) tabs.push(tab); };
  let current = null, tabBar = null, host = null;
  const leaveOk = () => !current?.dirty?.() || confirm('You have unsaved changes on this tab. Leave without saving them?');
  function show(id) {
    const t = tabs.find((x) => x.id === id) ?? tabs[0];
    if (!leaveOk()) return;
    for (const b of tabBar.children) { const on = b.dataset.tab === t.id; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; b.classList.toggle('on', on); }
    host.replaceChildren(); current = t.mount(host) ?? null;
  }
  const closeDlg = () => { if (leaveOk()) dlg.close(); };

  // open('soul') jumps to a tab; with no argument it opens on Engine roles. If the dialog is already open it only switches tab.
  async function open(tab = 'roles') {
    if (!dlg) {
      dlg = el('dialog', { id: 'roles-dialog', 'aria-labelledby': 'roles-title' });
      dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDlg(); });
      dlg.addEventListener('cancel', (e) => { if (!leaveOk()) e.preventDefault(); }); // Esc
      document.body.append(dlg);
    }
    if (dlg.open && tabBar?.isConnected) { show(tab); return; }
    current = null;
    tabBar = el('div', { class: 'set-tabs', role: 'tablist', 'aria-label': 'Settings' }, tabs.map((t) => el('button', { class: 'set-tab', type: 'button', role: 'tab', 'data-tab': t.id, text: t.label, onclick: () => show(t.id) })));
    tabBar.addEventListener('keydown', (e) => { // arrow keys move between tabs
      const bs = [...tabBar.children], i = bs.indexOf(document.activeElement), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (i >= 0 && d) { e.preventDefault(); const nb = bs[(i + d + bs.length) % bs.length]; nb.focus(); show(nb.dataset.tab); }
    });
    host = el('div', { class: 'set-host', role: 'tabpanel' });
    dlg.replaceChildren(el('div', { class: 'dlg-head' }, el('h2', { id: 'roles-title', text: 'Gateway settings' }), el('button', { class: 'btn', type: 'button', text: 'Close', onclick: closeDlg })), tabBar, host);
    if (!dlg.open) dlg.showModal();
    show(tab);
  }
  window.neonSettings = { open, register };
  document.getElementById('settings-open')?.addEventListener('click', () => open());
})();
