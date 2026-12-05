'use strict';
// The Projects tab (docs/NEON-PROJECTS-PLAN.md, phase 2). Browser-style tabs, one per open project (a project is one repo: core/projects/registry.mjs).
// Each tab is that project's own conversation (the chat panel docks into the left column and shows the project's session: web/overlay.js
// asks window.neonActiveProject() which one) beside panes for what is Next (its checklist: Now, tasks with a Build button, Later, Done),
// its Work (pipeline jobs, their steps and waiting cards), Repo (the same state block the model gets, and its working copies), Preview (the
// outline and mockups its conversation shows there) and Terminal. Closing a tab only hides it; its jobs keep running. Which tabs are open
// is remembered on this device.
// On a phone (under 1000px) the tab strip gives way to a switcher (the current project; a sheet lists the open ones) and one segment shows at a
// time: Chat, Next, Work, Repo, or More (Preview, Terminal). Projects plan, phase 4.
(() => {
  const KEY = 'neon.projects.v1', POLL_MS = 10000, ENDED = ['done', 'failed', 'cancelled', 'stopped'];
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  // Next is a project's first pane. What a device remembered before it existed (v 2) opens on it too: Notes is gone, and Work was the default.
  const panesFrom = (s) => Object.fromEntries(Object.entries(s.pane ?? {}).map(([id, k]) => [id, k === 'notes' || (s.v !== 2 && k === 'work') ? 'next' : k]));
  const load = () => { try { const s = JSON.parse(localStorage.getItem(KEY)) ?? {}; return { open: Array.isArray(s.open) ? s.open : [], closed: Array.isArray(s.closed) ? s.closed : [], active: s.active ?? null, pane: panesFrom(s), seg: ['chat', 'next', 'work', 'repo', 'more'].includes(s.seg) ? (s.v !== 2 && s.seg === 'work' ? 'next' : s.seg) : 'chat' }; } catch { return { open: [], closed: [], active: null, pane: {}, seg: 'chat' }; } };
  const st = load();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ v: 2, open: st.open, closed: st.closed.slice(0, 8), active: st.active, pane: st.pane, seg: st.seg })); } catch {} };
  const get = async (url) => { const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' }); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); };
  const short = (id) => String(id).replace(/^job-/, '');

  let projects = [], jobs = [], view = null, root = null, tabsEl = null, chatCol = null, panesEl = null, panebar = null, paneEl = null, picker = null, visible = false, timer = null;
  let switchEl = null, segEl = null, bodyEl = null, sheet = null; // the phone's switcher, segment bar and sheet
  const byId = (id) => projects.find((p) => p.id === id) ?? null;
  // A job stamped with its project (core/pipeline/runner.mjs); older jobs (made before projects existed) by their repo.
  const under = (path, root) => path === root || path.startsWith(`${root}/`);
  const ownsRepo = (p, repo) => !!repo && [p.home.path, ...p.worktrees, ...p.otherRepos.filter((r) => r.device === p.home.device).map((r) => r.path)].some((root) => under(repo, root));
  const jobsOf = (id) => { const p = byId(id); return p ? jobs.filter((j) => j.projectId === id || (!j.projectId && ownsRepo(p, j.repo))) : []; };
  // What a project's tab shows: needs (a job waits on a card), run (a job is working), else its status.
  const statusOf = (p) => {
    const js = jobsOf(p.id), live = js.filter((j) => !ENDED.includes(j.state));
    if (js.some((j) => j.card && !ENDED.includes(j.state))) return { kind: 'needs', badge: 'Needs you' };
    if (live.length) { const j = live[0], done = j.steps.filter((s) => s.state === 'passed' || s.state === 'skipped').length; return { kind: 'run', badge: j.steps.length ? `Step ${Math.min(done + 1, j.steps.length)}/${j.steps.length}` : j.state.replace(/_/g, ' ') }; }
    return { kind: 'idle', badge: p.local ? 'Local only' : p.status === 'dormant' ? 'Dormant' : '' };
  };

  async function refresh() {
    try { const [p, j] = await Promise.all([get('/projects'), get('/pipeline/jobs').catch(() => ({ jobs: [] }))]); projects = p.projects ?? []; jobs = j.jobs ?? []; }
    catch { return; }
    st.open = st.open.filter((id) => byId(id)); if (st.active && !st.open.includes(st.active)) st.active = st.open[0] ?? null;
    paintTabs(); paintNeeds();
    if (!visible || !st.active) return;
    if (paneOf(st.active) === 'work') paintPane(); else if (paneOf(st.active) === 'next') loadList(st.active);
  }

  // ---- tabs
  function paintTabs() {
    if (!tabsEl) return;
    const tabs = st.open.map(byId).filter(Boolean).map((p) => {
      const s = statusOf(p), on = p.id === st.active;
      return el('div', { class: `pj-tab${on ? ' on' : ''}`, role: 'presentation' },
        el('button', { class: 'pj-tab-main', type: 'button', role: 'tab', 'aria-selected': String(on), title: p.home.path, onclick: () => select(p.id) },
          el('span', { class: `pj-dot ${s.kind}`, 'aria-hidden': 'true' }), el('span', { class: 'pj-tab-name', text: p.name }), s.badge ? el('span', { class: `pj-badge ${s.kind === 'idle' && p.local ? 'local' : s.kind}`, text: s.badge }) : null),
        el('button', { class: 'pj-x', type: 'button', 'aria-label': `Close ${p.name}`, title: 'Close (its jobs keep running)', text: '×', onclick: () => close(p.id) }));
    });
    tabsEl.replaceChildren(...tabs, el('button', { class: 'pj-add', type: 'button', 'aria-label': 'Open a project', title: 'Open a project', text: '+', onclick: (e) => togglePicker(e.currentTarget) }));
    const empty = !st.open.length;
    root.querySelector('.pj-empty').hidden = !empty; root.querySelector('.pj-body').hidden = empty;
    paintSwitch(); paintSeg();
  }
  function select(id) {
    if (!byId(id)) return;
    if (!st.open.includes(id)) st.open.push(id);
    st.closed = st.closed.filter((x) => x !== id);
    st.active = id;
    const pendingDraft = st.pendingDraft && st.pendingDraft.id === id ? st.pendingDraft : null;
    if (pendingDraft) { st.pendingDraft = null; if (innerWidth < 1000) st.seg = 'chat'; }
    save(); closePicker(); paintTabs(); paintPanebar(); paintPane();
    window.neon?.dock(chatCol);
    if (pendingDraft) window.neon?.prefillDraft?.(pendingDraft.text, { send: !!pendingDraft.send });
  }
  function close(id) {
    const i = st.open.indexOf(id); st.open = st.open.filter((x) => x !== id); st.closed = [id, ...st.closed.filter((x) => x !== id)];
    if (st.active === id) st.active = st.open[i] ?? st.open[i - 1] ?? null;
    save(); paintTabs(); paintPanebar(); paintPane();
    const p = byId(id), s = p ? statusOf(p) : null;
    note(s?.kind === 'run' ? `Closed ${p.name}. Its job keeps running.` : s?.kind === 'needs' ? `Closed ${p.name}. Its card still waits; + reopens it.` : `Closed ${p?.name ?? id}.`);
  }

  // A short line under the tabs (closing a tab says what happens to its work).
  let noteTimer = null;
  function note(text) { const n = root?.querySelector('.pj-note'); if (!n) return; n.textContent = text; n.hidden = false; clearTimeout(noteTimer); noteTimer = setTimeout(() => { n.hidden = true; }, 5000); }

  // ---- the + menu
  function closePicker() { picker?.remove(); picker = null; }
  function togglePicker(anchor) {
    if (picker) return closePicker();
    const q = el('input', { type: 'search', placeholder: 'Find a project', 'aria-label': 'Find a project' }), list = el('div', { class: 'pj-list' });
    const fill = () => {
      const t = q.value.trim().toLowerCase(), match = (p) => !t || p.name.toLowerCase().includes(t) || p.aliases.some((a) => a.includes(t)) || p.home.path.toLowerCase().includes(t);
      const closed = st.closed.map(byId).filter((p) => p && !st.open.includes(p.id) && match(p));
      const rest = projects.filter((p) => !st.open.includes(p.id) && !st.closed.includes(p.id) && match(p));
      const pick = (p) => el('button', { class: 'pj-pick', type: 'button', onclick: () => select(p.id) }, el('span', { class: `pj-dot ${statusOf(p).kind}`, 'aria-hidden': 'true' }), el('span', { class: 'grow', text: p.name }), el('span', { class: 'pj-muted pj-mono', text: p.home.path.replace(/^\/home\/[^/]+/, '~') }));
      list.replaceChildren(...(closed.length ? [el('h4', { text: 'Recently closed' }), ...closed.map(pick)] : []), el('h4', { text: 'Projects' }), ...rest.map(pick),
        ...(!rest.length && !closed.length ? [el('p', { class: 'pj-muted', text: 'No project matches.' })] : []),
        el('p', { class: 'pj-muted', text: 'Or say "open the rental project" in Chatting.' }));
    };
    q.addEventListener('input', fill); fill();
    picker = el('div', { class: 'pj-picker', role: 'dialog', 'aria-label': 'Open a project' }, el('b', { text: 'Open a project' }), q, list);
    const r = anchor.getBoundingClientRect(); picker.style.top = `${Math.round(r.bottom + 6)}px`; picker.style.left = `${Math.round(Math.min(r.left, innerWidth - 392))}px`;
    document.body.append(picker); q.focus();
    setTimeout(() => addEventListener('pointerdown', function away(e) { if (picker && !picker.contains(e.target) && e.target !== anchor) { closePicker(); removeEventListener('pointerdown', away); } }), 0);
    picker.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePicker(); anchor.focus(); } });
  }

  // ---- panes
  const PANES = [['next', 'Next'], ['work', 'Work'], ['repo', 'Repo'], ['preview', 'Preview'], ['terminal', 'Terminal']];
  const paneOf = (id) => st.pane[id] ?? 'next';
  function paintPanebar() {
    if (!panebar) return;
    const p = byId(st.active), cur = paneOf(st.active), waiting = p ? jobsOf(p.id).filter((j) => j.card && !ENDED.includes(j.state)).length : 0;
    panebar.replaceChildren(...PANES.map(([k, label]) => el('button', { type: 'button', 'data-k': k, 'aria-pressed': String(k === cur), text: k === 'work' && waiting ? `${label} · ${waiting}` : label, onclick: () => { st.pane[st.active] = k; save(); paintPanebar(); paintPane(); } })));
  }
  // ---- Next: the project's checklist (core/projects/checklist.mjs): Now, the open tasks, each with Build, then Later and Done folded away.
  // Tap a line for Edit, Later and Remove. The chat beside it reads and changes the same list, and Neon's own code ticks a task when its
  // build ships. A background read never repaints under someone's typing.
  const lists = {}; // project id -> what the pane shows and what is open in it
  const listState = (id) => lists[id] ?? (lists[id] = { data: null, error: null, msg: '', sel: null, edit: null, draft: '', add: '', fold: {}, busy: null, armed: null, focus: null, seq: 0, shown: '' });
  const lineId = (t) => JSON.stringify([t.section, t.n, t.text]);
  const refOf = (t) => ({ section: t.section, text: t.text, n: t.n });
  const plain = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.!]+$/, '');
  async function loadList(id) {
    const n = listState(id), seq = ++n.seq;
    try { const d = await get(`/projects/${encodeURIComponent(id)}/next`); if (seq !== n.seq) return; n.data = d; n.error = d.error ?? null; }
    catch (e) { if (seq !== n.seq) return; n.error = e.message; }
    drawList(id);
  }
  async function changeList(id, body) {
    const n = listState(id); if (n.busy) return false;
    n.seq += 1; n.busy = body.action === 'build' ? lineId(body.ref) : body.action; n.msg = ''; n.armed = null; drawList(id, true);
    let ok = false;
    try {
      const r = await fetch(`/projects/${encodeURIComponent(id)}/next`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Neon answered ${r.status}`);
      n.data = d; n.error = d.error ?? null; ok = true;
      if (body.action === 'build') { n.msg = 'Build started. Its cards come to this project’s chat.'; refresh(); }
    } catch (e) { n.msg = e.message; }
    n.busy = null; drawList(id, true);
    if (!ok) loadList(id);
    return ok;
  }
  // A one-line editor: Enter saves, Escape leaves it as it was.
  function lineEditor(id, label, save) {
    const n = listState(id), cancel = () => { n.edit = null; drawList(id, true); };
    const input = el('input', { type: 'text', class: 'pj-input', value: n.draft, maxlength: 300, 'aria-label': label, 'data-focus': 'edit',
      oninput: (e) => { n.draft = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') cancel(); } });
    return el('div', { class: 'pj-editline' }, input, el('button', { class: 'pj-btn primary', type: 'button', text: 'Save', onclick: save }), el('button', { class: 'pj-btn', type: 'button', text: 'Cancel', onclick: cancel }));
  }
  const openEditor = (id, key, text) => { const n = listState(id); n.edit = key; n.draft = text; n.sel = null; n.focus = 'edit'; drawList(id, true); };
  function buildMark(p, n, t) {
    const b = (n.data.builds ?? []).find((x) => x.task && plain(x.task) === plain(t.text));
    if (b) {
      const j = jobs.find((x) => x.id === b.jobId), needs = !!j?.card, stuck = (j?.state ?? b.state) === 'blocked';
      return el('button', { class: `pj-badge pj-building ${needs || stuck ? 'needs' : 'run'}`, type: 'button', title: 'Show its job in Work', text: needs ? 'Needs you' : stuck ? 'Stuck' : 'Building', onclick: () => { st.pane[p.id] = 'work'; if (innerWidth < 1000) st.seg = 'work'; save(); paintSeg(); paintPanebar(); paintPane(); } });
    }
    if (!n.data.canBuild || t.section !== 'Tasks') return null;
    const busy = n.busy === lineId(t);
    return el('button', { class: 'pj-btn pj-go', type: 'button', disabled: !!n.busy, text: busy ? 'Starting…' : 'Build', title: 'Start a build for this task', onclick: () => changeList(p.id, { action: 'build', ref: refOf(t) }) });
  }
  function taskRow(p, n, t) {
    const key = lineId(t), indent = t.depth ? `margin-left:${t.depth * 20}px` : null;
    if (n.edit === key) return el('li', { class: 'pj-task editing', style: indent }, lineEditor(p.id, 'Reword the task', async () => { if (!n.draft.trim()) return; if (await changeList(p.id, { action: 'edit', ref: refOf(t), text: n.draft })) { n.edit = null; drawList(p.id, true); } }));
    const open = n.sel === key, armed = n.armed === key;
    const act = (text, fn, cls = '') => el('button', { class: `pj-btn ${cls}`, type: 'button', disabled: !!n.busy, text, onclick: fn });
    return el('li', { class: `pj-task${t.done ? ' done' : ''}${open ? ' open' : ''}`, style: indent },
      el('div', { class: 'pj-taskline' },
        el('button', { class: 'pj-check', type: 'button', role: 'checkbox', 'aria-checked': String(t.done), 'aria-label': `${t.done ? 'Open again' : 'Done'}: ${t.text}`, disabled: !!n.busy, onclick: () => changeList(p.id, { action: 'tick', ref: refOf(t), done: !t.done }) }, el('span', { 'aria-hidden': 'true', text: t.done ? '✓' : '' })),
        el('button', { class: 'pj-tasktext', type: 'button', 'aria-expanded': String(open), onclick: () => { n.sel = open ? null : key; n.armed = null; drawList(p.id, true); } }, el('span', { text: t.text }), t.note ? el('small', { text: t.note }) : null),
        t.done ? null : buildMark(p, n, t)),
      open ? el('div', { class: 'pj-taskacts' },
        t.done ? null : act('Edit', () => openEditor(p.id, key, t.text)),
        t.done ? null : act(t.section === 'Later' ? 'Move up to tasks' : 'Move to Later', () => { n.sel = null; changeList(p.id, { action: 'move', ref: refOf(t), to: t.section === 'Later' ? 'tasks' : 'later' }); }),
        act(armed ? 'Tap again to remove' : 'Remove', () => { if (!armed) { n.armed = key; drawList(p.id, true); return; } n.sel = null; changeList(p.id, { action: 'remove', ref: refOf(t) }); }, armed ? 'danger' : '')) : null);
  }
  function fold(p, n, key, title, body) {
    const on = !!n.fold[key];
    return el('section', { class: 'pj-fold' }, el('button', { class: 'pj-fold-head', type: 'button', 'aria-expanded': String(on), onclick: () => { n.fold[key] = !on; drawList(p.id, true); } }, el('span', { class: 'pj-chev', 'aria-hidden': 'true', text: on ? '▾' : '▸' }), el('span', { text: title })), on ? body() : null);
  }
  function listParts(p, n) {
    const d = n.data;
    if (!d) return [el('p', { class: 'pj-muted', text: n.error ? `Could not read the list: ${n.error}` : 'Reading the list…' })];
    if (n.error) return [el('p', { class: 'pj-muted', text: `Could not read the list: ${n.error}` }), el('button', { class: 'pj-btn', type: 'button', text: 'Try again', onclick: () => loadList(p.id) })];
    const rows = (items) => el('ul', { class: 'pj-tasks' }, items.map((t) => taskRow(p, n, t)));
    const now = n.edit === 'now'
      ? lineEditor(p.id, 'What is being worked on now', async () => { if (await changeList(p.id, { action: 'now', text: n.draft })) { n.edit = null; drawList(p.id, true); } })
      : el('button', { class: `pj-nowline${d.now ? '' : ' empty'}`, type: 'button', title: 'Edit the Now line', onclick: () => openEditor(p.id, 'now', d.now) }, el('span', { class: 'grow', text: d.now || 'Nothing noted. Tap to write what you are on.' }), el('span', { class: 'pj-pencil', 'aria-hidden': 'true', text: '✎' }));
    const add = async () => { if (!n.add.trim()) return; const text = n.add; n.add = ''; n.focus = 'add'; if (!(await changeList(p.id, { action: 'add', text }))) { n.add = text; drawList(p.id, true); } };
    const addLine = el('div', { class: 'pj-editline pj-addline' },
      el('input', { type: 'text', class: 'pj-input', value: n.add, maxlength: 300, placeholder: 'Add a task', 'aria-label': 'Add a task', 'data-focus': 'add', enterkeyhint: 'done', oninput: (e) => { n.add = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } } }),
      el('button', { class: 'pj-btn', type: 'button', text: 'Add', disabled: !!n.busy, onclick: add }));
    const plan = d.plan ?? [], planDone = plan.filter((t) => t.done).length;
    return [
      el('div', { class: 'pj-now' }, el('h4', { text: 'Now' }), now),
      d.goal ? el('p', { class: 'pj-muted', text: `Goal: ${d.goal}` }) : null,
      n.msg ? el('p', { class: 'pj-msg', role: 'status', text: n.msg }) : null,
      el('h4', { text: d.tasks.length ? `Tasks · ${d.tasks.length}` : 'Tasks' }),
      d.tasks.length ? rows(d.tasks) : el('p', { class: 'pj-muted', text: 'No open tasks. Add one below, or ask the chat to.' }),
      addLine,
      d.buildNote && d.tasks.length ? el('p', { class: 'pj-muted', text: d.buildNote }) : null,
      d.later.length ? fold(p, n, 'later', `Later (${d.later.length})`, () => rows(d.later)) : null,
      d.done.length ? fold(p, n, 'done', `Done (${d.done.length})`, () => rows([...d.done].reverse())) : null,
      plan.length ? fold(p, n, 'plan', `Agent’s plan (${planDone}/${plan.length})`, () => el('ul', { class: 'pj-plain' }, plan.map((t) => el('li', { class: t.done ? 'done' : '', style: t.depth ? `margin-left:${t.depth * 20}px` : null }, el('span', { class: 'pj-mark', 'aria-label': t.done ? 'done' : 'open', text: t.done ? '☑' : '☐' }), el('span', { class: 'grow', text: t.text }))))) : null,
      d.recent.length ? fold(p, n, 'log', 'Recently', () => el('ul', { class: 'pj-plain log' }, d.recent.map((x) => el('li', {}, el('span', { class: 'grow', text: x }))))) : null,
      el('p', { class: 'pj-muted pj-mono pj-file', text: d.exists ? d.file : `${d.file} (made with the first line you add)` }),
    ];
  }
  function drawList(id, force = false) {
    if (st.active !== id || paneOf(id) !== 'next') return;
    const box = paneEl?.querySelector('.pj-next'), p = byId(id); if (!box || !p) return;
    const n = listState(id), held = box.contains(document.activeElement) ? document.activeElement : null;
    if (!force && held?.matches('input')) return;
    const sig = JSON.stringify([n.data, n.error, n.msg, n.sel, n.edit, n.fold, n.busy, n.armed, jobsOf(id).map((j) => [j.id, j.state, !!j.card])]);
    if (!force && sig === n.shown && box.childElementCount) return;
    n.shown = sig;
    const want = n.focus ?? held?.getAttribute('data-focus'), top = paneEl.scrollTop;
    box.replaceChildren(...listParts(p, n).filter(Boolean));
    paneEl.scrollTop = top;
    const target = want ? box.querySelector(`input[data-focus="${want}"]`) : null;
    if (target && !n.busy) { n.focus = null; target.focus({ preventScroll: true }); target.setSelectionRange(target.value.length, target.value.length); }
  }
  function nextPane(p) {
    paneEl.replaceChildren(el('section', { class: 'pj-next', 'aria-label': 'Next' }));
    drawList(p.id, true); loadList(p.id);
  }
  const stepClass = (s) => (s.state === 'passed' || s.state === 'skipped' ? 'done' : ['running', 'checking', 'reviewing'].includes(s.state) ? 'doing' : s.state === 'failed' ? 'stuck' : '');
  function workPane(p) {
    const js = jobsOf(p.id).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const live = js.filter((j) => !ENDED.includes(j.state)), recent = js.filter((j) => ENDED.includes(j.state)).slice(0, 5);
    const card = (j) => {
      const panes = j.herdr?.panes ?? [];
      const acts = !ENDED.includes(j.state) ? el('div', { class: 'pj-row' },
        j.backend === 'herdr' && j.herdr?.workspaceId ? el('button', { class: 'pj-btn', type: 'button', text: 'Open in Terminal', onclick: async () => {
          try { await fetch(`/pipeline/jobs/${encodeURIComponent(j.id)}/focus`, { method: 'POST', credentials: 'same-origin' }); } catch {}
          showTerminal(p.id);
        } }) : null,
        el('button', { class: 'pj-btn', type: 'button', text: 'Cancel job', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true; b.textContent = 'Cancelling…';
          try { await fetch(`/pipeline/jobs/${encodeURIComponent(j.id)}/cancel`, { method: 'POST', credentials: 'same-origin' }); await refresh(); paintPane(); }
          catch { b.disabled = false; b.textContent = 'Cancel job'; }
        } })
      ) : null;
      return el('div', { class: `pj-job${j.card && !ENDED.includes(j.state) ? ' needs' : ''}` },
        el('div', { class: 'pj-head' }, el('h3', { text: `${j.lane === 'fix' ? 'Fix' : 'Job'} ${short(j.id)}` }), el('span', { class: 'pj-badge', text: j.checking ? 'checking report' : j.unfinished ? 'not finished' : j.state.replace(/_/g, ' ') })),
        el('div', { text: j.request?.text?.split('\n')[0]?.slice(0, 200) ?? '' }),
        j.reportSummary ? el('p', { text: j.reportSummary }) : null,
        j.backend === 'herdr' && panes.length ? el('p', { class: 'pj-muted', text: `Herdr: ${panes.map((x) => `${x.agent || x.name || x.paneId} (${x.status})`).join(', ')}` }) : null,
        j.steps.length ? el('ol', { class: 'pj-steps' }, j.steps.map((s, i) => { const c = stepClass(s); return el('li', { class: c }, el('span', { class: 'pj-mark', 'aria-hidden': 'true', text: c === 'done' ? '✓' : c === 'stuck' ? '!' : '' }), el('span', { class: 'grow', text: `${i + 1}. ${s.title}` }), el('span', { class: 'pj-muted', text: s.state })); })) : null,
        j.card && !ENDED.includes(j.state) ? el('p', { class: 'pj-muted' }, el('b', { text: 'Waiting on you: ' }), `a ${j.card.kind} card. Answer it in the chat.`) : null,
        j.blocked?.reason ? el('p', { class: 'pj-muted', text: `Stuck: ${j.blocked.reason}` }) : null,
        j.outcome?.text && ENDED.includes(j.state) ? el('p', { class: 'pj-muted', text: j.outcome.text }) : null,
        acts);
    };
    return [el('div', { class: 'pj-head' }, el('h3', { text: 'Jobs' }), el('span', { class: 'pj-muted', text: 'Press Build on a task in Next, or type /job <what> in this project\'s chat.' })),
      ...(live.length ? live.map(card) : [el('p', { class: 'pj-muted', text: 'Nothing running in this project.' })]),
      ...(recent.length ? [el('h3', { text: 'Recently ended' }), ...recent.map(card)] : [])];
  }
  // The repo grant (core/projects/grants.mjs): the owner lets this project's conversation run commands inside its repo without a card for a
  // few hours. Pushes, deploys, deletes and anything outside the repo still ask; the walls never move.
  async function grantBox(p, box) {
    const paint = (g) => {
      const until = g.on ? new Date(g.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      box.replaceChildren(el('span', { class: 'grow' }, el('b', { text: g.on ? 'Repo grant on ' : 'Repo grant off ' }), el('span', { class: 'pj-muted', text: g.on ? `until ${until}: commands inside ${p.home.path.replace(/^\/home\/[^/]+/, '~')} run without a card (pushes, deploys, deletes and anything outside still ask).` : ': each command that changes something asks first.' })),
        el('button', { class: 'pj-btn', type: 'button', text: g.on ? 'Turn off' : 'Let it work here for 4 hours', onclick: async (e) => { e.currentTarget.disabled = true; try { const r = await fetch(`/projects/${encodeURIComponent(p.id)}/grant`, { method: g.on ? 'DELETE' : 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...(g.on ? {} : { body: JSON.stringify({ hours: 4 }) }) }); paint(await r.json()); } catch { e.currentTarget.disabled = false; } } }));
    };
    try { paint(await get(`/projects/${encodeURIComponent(p.id)}/grant`)); } catch { box.remove(); }
  }
  // "Private model only": the owner's switch (PATCH /projects/ID). Opening a project to cloud assistants asks once.
  function privacyBox(p) {
    return el('div', { class: 'pj-row pj-grant' },
      el('span', { class: 'grow' }, el('b', { text: p.local ? 'Private model only ' : 'Open to every assistant ' }), el('span', { class: 'pj-muted', text: p.local ? 'only your own GPU works in this project.' : 'cloud assistants may work in this project.' })),
      el('button', { class: 'pj-btn', type: 'button', text: p.local ? 'Not student data: allow cloud' : 'Make private', onclick: async (e) => {
        if (p.local && !confirm(`Open ${p.name} to cloud assistants? Do this only if it holds no student data. What was already said in its conversation stays private.`)) return;
        e.currentTarget.disabled = true;
        const r = await fetch(`/projects/${encodeURIComponent(p.id)}`, { method: 'PATCH', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ local: !p.local }) });
        if (!r.ok) alert((await r.json().catch(() => ({}))).error || `Could not change it (${r.status})`);
        await refresh(); paintPane();
      } }));
  }
  async function repoPane(p, box) {
    const pre = el('pre', { class: 'pj-state', text: 'Reading git…' });
    const rows = (label, items) => (items.length ? [el('h3', { text: label }), el('div', { class: 'pj-list' }, items.map((t) => el('div', { class: 'pj-row' }, el('span', { class: 'grow pj-mono', text: t }))))] : []);
    const refreshBtn = el('button', { class: 'pj-btn', type: 'button', text: 'Re-read worktrees', onclick: async () => { refreshBtn.disabled = true; try { await fetch(`/projects/${encodeURIComponent(p.id)}/worktrees`, { method: 'POST', credentials: 'same-origin' }); await refresh(); paintPane(); } finally { refreshBtn.disabled = false; } } });
    box.replaceChildren(el('div', { class: 'pj-head' }, el('h3', { text: `${p.home.device}:${p.home.path}` }), refreshBtn), pre,
      ...rows('Working copies', p.worktrees), ...rows('Other repos', p.otherRepos.map((r) => `${r.device}:${r.path}${r.note ? `  (${r.note})` : ''}`)), ...rows('Folders', p.folders));
    try { const s = await get(`/projects/${encodeURIComponent(p.id)}/state`); pre.textContent = s.text ?? 'No state.'; } catch (e) { pre.textContent = `Could not read the state: ${e.message}`; }
  }
  function framePane(src, title) { paneEl.classList.add('frame'); return [el('iframe', { src, title, loading: 'lazy' })]; }
  function paintPane() {
    if (!paneEl) return;
    paneEl.classList.remove('frame');
    const p = byId(st.active); if (!p) { paneEl.replaceChildren(); return; }
    const k = paneOf(p.id);
    if (k === 'next') nextPane(p);
    else if (k === 'work') { const g = el('div', { class: 'pj-row pj-grant' }, el('span', { class: 'grow pj-muted', text: 'Repo grant…' })); paneEl.replaceChildren(privacyBox(p), g, ...workPane(p)); grantBox(p, g); }
    else if (k === 'repo') repoPane(p, paneEl);
    else if (k === 'preview') previewPane(p);
    else if (k === 'terminal') paneEl.replaceChildren(el('p', { class: 'pj-muted' }, 'Herdr session “neon” (stays alive when you leave). This project lives in ', el('span', { class: 'pj-mono', text: `${p.home.path}` }), ' on ', p.home.device, '.'), ...framePane('/term/', 'Terminal'));
  }

  // ---- Preview: what this project's own conversation put there (core/projects/previews.mjs): the outline it drew (show_diagram) and its mockups
  // (open_workspace adds one to the project). The thing it showed last comes up first; the row of buttons switches between them. On a computer a new
  // outline or mockup turns the pane to Preview; on a phone the chat stays on screen and its line has a Show button (window.neonProjects.showPreview).
  const previews = {}; // project id -> { diagram, show, mockups, blocked (page -> what it asks for that its wall refuses), sel (the user's pick, or what Neon showed last), zoom, loaded }
  const blankPreview = (id) => ({ diagram: null, show: null, mockups: byId(id)?.mockups ?? [], blocked: {}, sel: null, zoom: { scale: 1 }, loaded: false });
  const samePick = (a, b) => !!a && !!b && a.kind === b.kind && (a.kind === 'diagram' || a.name === b.name);
  async function loadPreview(id) {
    const pv = previews[id] ?? (previews[id] = blankPreview(id));
    try {
      const r = await get(`/projects/${encodeURIComponent(id)}/preview`);
      if (pv.loaded && r.show && !samePick(r.show, pv.show)) pv.sel = null; // Neon showed something new since the last read (on another screen): it comes up first
      Object.assign(pv, { diagram: r.diagram, show: r.show, mockups: r.mockups ?? [], blocked: r.blocked ?? {}, loaded: true });
    } catch { /* keep what we have */ }
    return pv;
  }
  function drawPreview(p, pv) {
    if (st.active !== p.id || paneOf(p.id) !== 'preview') return; // moved on while it loaded
    const items = [...(pv.diagram ? [{ kind: 'diagram', label: pv.diagram.title ? `Outline: ${pv.diagram.title}` : 'Outline' }] : []), ...[...new Set(pv.mockups)].map((m) => ({ kind: 'mockup', name: m, label: m.replace(/\.html$/, '') }))];
    paneEl.classList.remove('frame');
    if (!items.length) { paneEl.replaceChildren(el('p', { class: 'pj-muted', text: `Nothing to preview yet. Ask ${p.name}'s chat to outline something (it draws the outline here) or to make a mockup page (it shows here and joins this project's mockups).` })); return; }
    const sel = items.find((it) => samePick(it, pv.sel)) ?? items.find((it) => samePick(it, pv.show)) ?? items[0]; // pv.sel is kept: a pick not loaded yet wins once it is
    const src = sel.kind === 'mockup' ? `/mockups/${encodeURIComponent(sel.name)}` : null;
    const bar = el('div', { class: 'pj-pv-bar', role: 'group', 'aria-label': 'What Preview shows' },
      items.map((it) => el('button', { class: 'pj-pv-pick', type: 'button', 'aria-pressed': String(it === sel), text: it.label, title: it.kind === 'mockup' ? `Mockup ${it.name}` : 'The outline this project\'s chat drew', onclick: () => { pv.sel = { kind: it.kind, ...(it.name ? { name: it.name } : {}) }; drawPreview(p, pv); } })),
      src ? el('a', { class: 'pj-btn', href: src, target: '_blank', rel: 'noopener', text: 'Open ↗', title: 'Open this mockup in its own tab' }) : null);
    let body;
    if (src) { const old = paneEl.querySelector('iframe.pj-pv-frame'); body = old && old.getAttribute('src') === src ? old : el('iframe', { class: 'pj-pv-frame', src, title: `${p.name}: ${sel.label}` }); } // the same page is not reloaded
    else { body = el('div', { class: 'pj-pv-dia' }); if (window.neonStage?.renderDiagram) window.neonStage.renderDiagram(body, pv.diagram, pv.zoom); else body.append(el('p', { class: 'pj-muted', text: 'The outline could not be drawn (the drawing code did not load). Reload the page.' })); }
    const asks = sel.kind === 'mockup' ? pv.blocked[sel.name] : null; // say why a page is blank, instead of leaving a white square
    const why = asks ? el('p', { class: 'pj-pv-why', role: 'note', text: `This page may come up blank: it asks for ${asks.join(', ')}, and a page Neon wrote cannot load anything. Ask ${p.name}'s chat to put it all in one page, or to show a GIF or video of it. For a 3D model, ask it to show the .glb file itself.` }) : null;
    paneEl.classList.add('frame'); paneEl.replaceChildren(...[bar, why, body].filter(Boolean));
  }
  function previewPane(p) {
    const pv = previews[p.id];
    if (pv) drawPreview(p, pv); else paneEl.replaceChildren(el('p', { class: 'pj-muted', text: 'Reading the Preview…' }));
    loadPreview(p.id).then((x) => drawPreview(p, x));
  }
  // web/overlay.js: a project's conversation drew an outline or opened a mockup (live, not history).
  document.addEventListener('neon:project-preview', (e) => {
    const { project, ev } = e.detail ?? {}; if (!project || !ev) return;
    const pv = previews[project] ?? (previews[project] = blankPreview(project));
    if (ev.type === 'diagram.set') { pv.diagram = ev.data; pv.show = { kind: 'diagram' }; pv.sel = { kind: 'diagram' }; pv.zoom = { scale: 1 }; }
    else if (ev.type === 'workspace.open' && ev.data?.workspace === 'mockup') { const name = String(ev.data.link ?? '').replace(/^\/mockups\//, ''); if (!pv.mockups.includes(name)) pv.mockups = [...pv.mockups, name]; delete pv.blocked[name]; pv.show = { kind: 'mockup', name }; pv.sel = { kind: 'mockup', name }; } // it was just checked
    else return;
    if (!visible || st.active !== project) return; // it shows first when that project's Preview is opened
    if (innerWidth >= 1000 && paneOf(project) !== 'preview') { st.pane[project] = 'preview'; save(); paintPanebar(); }
    if (paneOf(project) === 'preview') paintPane();
  });
  function showPreview(id, pick) {
    if (!byId(id)) return;
    const pv = previews[id] ?? (previews[id] = blankPreview(id));
    if (pick) pv.sel = pick;
    st.pane[id] = 'preview'; if (innerWidth < 1000) st.seg = 'more'; save();
    if (st.active !== id) { select(id); return; }
    paintSeg(); paintPanebar(); paintPane();
  }
  function showTerminal(id) {
    const target = id || st.active;
    if (!target) { location.hash = '#/coding'; return; }
    st.pane[target] = 'terminal'; if (innerWidth < 1000) st.seg = 'more'; save();
    if (!visible) { window.neonProjects.open(target); return; }
    if (st.active !== target) { select(target); return; }
    paintSeg(); paintPanebar(); paintPane();
  }

  // ---- phone: the switcher, its sheet, and one segment at a time
  const needCount = () => projects.filter((p) => statusOf(p).kind === 'needs').length;
  function paintSwitch() {
    if (!switchEl) return;
    const p = byId(st.active), s = p ? statusOf(p) : null, n = needCount();
    switchEl.replaceChildren(
      el('span', { class: `pj-dot ${s?.kind ?? 'idle'}`, 'aria-hidden': 'true' }),
      el('span', { class: 'pj-switch-name', text: p ? p.name : 'Open a project' }),
      el('span', { class: 'pj-chev', 'aria-hidden': 'true', text: '▾' }),
      ...(n ? [el('span', { class: 'pj-badge needs', text: String(n), title: `${n} waiting on you` })] : [])
    );
    switchEl.setAttribute('aria-label', `${p ? p.name : 'No project'}: switch project${n ? ` (${n} waiting on you)` : ''}`);
  }
  function closeSheet() { sheet?.remove(); sheet = null; switchEl?.setAttribute('aria-expanded', 'false'); }
  function openSheet() {
    if (sheet) return closeSheet();
    const rows = st.open.map(byId).filter(Boolean).map((p) => { const s = statusOf(p); return el('div', { class: 'pj-sheet-row' },
      el('button', { class: 'pj-sheet-pick', type: 'button', onclick: () => { closeSheet(); select(p.id); } }, el('span', { class: `pj-dot ${s.kind}`, 'aria-hidden': 'true' }), el('span', { class: 'grow', text: p.name }), s.badge ? el('span', { class: `pj-badge ${s.kind === 'idle' && p.local ? 'local' : s.kind}`, text: s.badge }) : null),
      el('button', { class: 'pj-x', type: 'button', 'aria-label': `Close ${p.name}`, text: '×', onclick: () => { close(p.id); closeSheet(); openSheet(); } })); });
    sheet = el('div', { class: 'pj-sheet-wrap' },
      el('button', { class: 'pj-sheet-scrim', type: 'button', 'aria-label': 'Close the project list', onclick: closeSheet }),
      el('div', { class: 'pj-sheet', role: 'dialog', 'aria-label': 'Switch project' }, el('div', { class: 'pj-sheet-grip', 'aria-hidden': 'true' }), el('h4', { text: 'Open projects' }),
        ...(rows.length ? rows : [el('p', { class: 'pj-muted', text: 'None open yet.' })]),
        el('button', { class: 'pj-btn', type: 'button', text: '+ Open another project', onclick: (e) => { closeSheet(); togglePicker(switchEl); } }),
        el('a', { class: 'pj-btn', href: '#/chat', text: 'Main chat', onclick: closeSheet })));
    document.body.append(sheet); switchEl.setAttribute('aria-expanded', 'true');
    sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSheet(); switchEl.focus(); } });
    sheet.querySelector('.pj-sheet-pick, .pj-btn')?.focus();
  }
  const SEGS = [['chat', 'Chat'], ['next', 'Next'], ['work', 'Work'], ['repo', 'Repo'], ['more', 'More']];
  function paintSeg() {
    if (!segEl || !bodyEl) return;
    const p = byId(st.active), waiting = p ? jobsOf(p.id).filter((j) => j.card && !ENDED.includes(j.state)).length : 0;
    segEl.replaceChildren(...SEGS.map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(k === st.seg), text: k === 'work' && waiting ? `${label} · ${waiting}` : label, onclick: () => setSeg(k) })));
    bodyEl.dataset.seg = st.seg; // phone CSS shows the chat or the panes by this
  }
  function setSeg(k) {
    st.seg = k;
    if (st.active) { const own = ['next', 'work', 'repo']; if (own.includes(k)) st.pane[st.active] = k; else if (k === 'more' && own.includes(paneOf(st.active))) st.pane[st.active] = 'preview'; }
    save(); paintSeg(); paintPanebar(); paintPane();
  }

  // ---- the strip on Chatting: projects that need you (a job waiting on a card), wherever their tab is
  function paintNeeds() {
    const host = document.getElementById('view-chat'); if (!host) return;
    let strip = host.querySelector(':scope > .pj-needs');
    const need = projects.filter((p) => statusOf(p).kind === 'needs');
    if (!need.length) { strip?.remove(); return; }
    if (!strip) { strip = el('div', { class: 'pj-needs', role: 'status' }); host.prepend(strip); }
    strip.replaceChildren(el('b', { text: 'Projects needing you:' }), ...need.map((p) => el('button', { type: 'button', text: p.name, onclick: () => { select(p.id); location.hash = '#/projects'; } })));
  }

  function build(viewEl) {
    view = viewEl;
    tabsEl = el('div', { class: 'pj-tabs', role: 'tablist', 'aria-label': 'Open projects' });
    switchEl = el('button', { class: 'pj-switch', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: openSheet });
    segEl = el('div', { class: 'pj-seg', role: 'group', 'aria-label': 'Show' });
    chatCol = el('div', { class: 'pj-chat' });
    panebar = el('div', { class: 'pj-panebar', role: 'group', 'aria-label': 'Project panes' });
    paneEl = el('div', { class: 'pj-pane' });
    panesEl = el('div', { class: 'pj-panes' }, panebar, paneEl);
    root = el('div', { class: 'pj-root', style: 'display:contents' }, tabsEl, el('p', { class: 'pj-note', role: 'status', hidden: true }),
      el('div', { class: 'pj-empty', hidden: true }, el('h3', { text: 'No projects open' }), el('p', { class: 'pj-muted', text: 'Press + to open one, or say "open the rental project" in Chatting. Closed tabs keep their jobs running.' })),
      el('div', { class: 'pj-phonebar' }, switchEl, segEl),
      bodyEl = el('div', { class: 'pj-body', 'data-seg': st.seg }, chatCol, panesEl));
    view.replaceChildren(root);
  }

  window.neonProjects = {
    // Called by the router each time the Projects tab is shown: build once, then dock the chat (it shows the active project's conversation).
    show(viewEl, params) {
      if (!view) build(viewEl);
      visible = true;
      const want = params?.get?.('p'); if (want) st.pendingOpen = want;
      refresh().then(() => { if (st.pendingOpen) { select(st.pendingOpen); st.pendingOpen = null; } else { paintTabs(); paintPanebar(); paintPane(); } });
      if (st.active) window.neon?.dock(chatCol);
      clearInterval(timer); timer = setInterval(refresh, POLL_MS);
    },
    hide() { visible = false; closePicker(); closeSheet(); clearInterval(timer); timer = setInterval(refresh, POLL_MS * 6); },
    open(id, { draft = null, send = false } = {}) {
      if (!id) return;
      st.pendingOpen = id;
      if (draft) st.pendingDraft = { id, text: String(draft), send: !!send };
      const wantHash = `#/projects?p=${encodeURIComponent(id)}`;
      if (visible) {
        if (location.hash !== wantHash) history.replaceState(null, '', wantHash);
        refresh().then(() => { if (st.pendingOpen) { const w = st.pendingOpen; st.pendingOpen = null; select(w); } });
      } else {
        location.hash = wantHash;
      }
    },
    showPreview, // the Show button on a chat line about an outline or mockup (web/overlay.js)
    showTerminal, // Open in Terminal from a project's Work pane or the header job chip
  };
  // web/overlay.js: which project's conversation the chat panel shows (only while the Projects tab is on screen with a project open).
  window.neonActiveProject = () => { const p = visible ? byId(st.active) : null; return p ? { id: p.id, name: p.name, home: p.home.path } : null; };
  refresh(); timer = setInterval(refresh, POLL_MS * 6); // the Chatting strip stays current even before the tab is opened
  // The Stage rebuilds the Chatting view the first time it is shown, which drops the strip: draw it again once the router has run (its listener is first).
  addEventListener('hashchange', () => { if (/^#\/chat\b/.test(location.hash)) setTimeout(paintNeeds, 0); });
})();
