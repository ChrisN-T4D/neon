// Browser-local project organization, shared by the live sidebar and its preview.
const KEY = 'neon.ambient.project-organization.v1';
export function loadOrganization(storage = globalThis.localStorage) {
  let value;
  try { value = JSON.parse(storage.getItem(KEY)); } catch { /* storage unavailable */ }
  const ids = (a) => Array.isArray(a) ? [...new Set(a.filter((id) => typeof id === 'string'))] : [];
  const categories = Array.isArray(value?.categories) ? value.categories.filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string' && c.name.trim()).filter((c, i, all) => all.findIndex((x) => x.id === c.id) === i).map((c) => ({ id: c.id, name: c.name.trim().slice(0, 60) })) : [];
  const assignments = Object.fromEntries(Object.entries(value?.assignments && typeof value.assignments === 'object' ? value.assignments : {}).filter(([, cat]) => categories.some((c) => c.id === cat)));
  return { order: ids(value?.order), recent: ids(value?.recent), categories, assignments, view: value?.view === 'all' ? 'all' : 'recent' };
}
export function saveOrganization(state, storage = globalThis.localStorage) {
  try { storage.setItem(KEY, JSON.stringify(state)); } catch { /* keep in-memory preferences */ }
}
export function visitProject(state, id) {
  if (id) state.recent = [id, ...state.recent.filter((x) => x !== id)];
}
export function orderedProjects(projects, state) {
  const ranks = new Map(state.order.map((id, i) => [id, i]));
  return [...projects].sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
}
export function recentProjects(projects, state) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const ids = [...new Set([...state.recent, ...projects.map((p) => p.id)])];
  return ids.map((id) => byId.get(id)).filter(Boolean).slice(0, 3);
}
export function moveProject(state, projects, id, beforeId, category) {
  if (!projects.some((p) => p.id === id) || id === beforeId) return;
  const ids = orderedProjects(projects, state).map((p) => p.id).filter((x) => x !== id);
  const index = beforeId ? ids.indexOf(beforeId) : -1;
  ids.splice(index < 0 ? ids.length : index, 0, id);
  state.order = ids;
  if (category && state.categories.some((c) => c.id === category)) state.assignments[id] = category;
  else delete state.assignments[id];
}
export function removeCategory(state, id) {
  state.categories = state.categories.filter((c) => c.id !== id);
  for (const [project, category] of Object.entries(state.assignments)) if (category === id) delete state.assignments[project];
}

export function buildProjectSidebar(ctx, current) {
  const { h, appState, renderApp, reactTo } = ctx;
  const state = appState.projectOrganization ??= loadOrganization();
  if (current && appState.lastVisitedSidebarProject !== current.id) {
    appState.lastVisitedSidebarProject = current.id;
    visitProject(state, current.id);
    saveOrganization(state);
  }
  const persist = () => { saveOrganization(state); renderApp(); };
  const organizing = Boolean(appState.organizeProjects);
  const filtered = orderedProjects(appState.projects, state).filter((p) => appState.projectFilter === 'all' || p.status === appState.projectFilter);
  const recent = recentProjects(filtered, state);
  const compact = !organizing && state.view === 'recent' && appState.projectFilter === 'all';
  const rest = compact ? filtered.filter((p) => !recent.includes(p)) : filtered;
  const dropAttrs = (category, beforeId = null) => ({
    ondragover: (e) => { if (!appState.draggedProject) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('project-drop-target'); },
    ondragleave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('project-drop-target'); },
    ondrop: (e) => {
      e.preventDefault(); e.stopPropagation();
      const id = appState.draggedProject;
      appState.draggedProject = null;
      moveProject(state, appState.projects, id, beforeId, category);
      // A manual arrangement switches to the full list, where that order is visible.
      state.view = 'all'; persist();
    },
  });
  const row = (p, draggable = true) => {
    const category = state.assignments[p.id] || '';
    const kind = p.status === 'needs' ? 'need' : p.status === 'building' ? 'run' : p.status;
    return h('div', {
      class: 'project-organized-row', 'data-sidebar-project': p.id, draggable: draggable ? 'true' : 'false',
      ...(draggable ? dropAttrs(category, p.id) : {}),
      ondragstart: (e) => {
        if (!draggable || e.target.closest('select')) { e.preventDefault(); return; }
        appState.draggedProject = p.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.id); e.currentTarget.classList.add('project-dragging');
      },
      ondragend: (e) => { appState.draggedProject = null; e.currentTarget.classList.remove('project-dragging'); document.querySelectorAll('.project-drop-target').forEach((n) => n.classList.remove('project-drop-target')); },
      onkeydown: (e) => {
        if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const peers = filtered.filter((x) => (state.assignments[x.id] || '') === category);
        const i = peers.indexOf(p), up = e.key === 'ArrowUp';
        if (up ? i < 1 : i >= peers.length - 1) return;
        moveProject(state, appState.projects, up ? p.id : peers[i + 1].id, up ? peers[i - 1].id : p.id, category);
        state.view = 'all'; persist();
        document.querySelectorAll('[data-sidebar-project]').forEach((n) => { if (n.dataset.sidebarProject === p.id) n.querySelector('.proj-item')?.focus(); });
      },
    },
      h('button', {
        class: `proj-item ${current?.id === p.id ? 'on' : ''}`, type: 'button',
        title: draggable ? `${p.name} — drag to reorder; Alt + ↑/↓ to move` : p.name,
        onclick: (e) => { appState.activeProject = p.id; reactTo(e.currentTarget, p.status === 'needs' ? 'alert' : 'inspect', `Switched to ${p.name} (${p.statusLabel}).`); renderApp(); },
      }, h('span', { class: 'project-drag-grip', 'aria-hidden': 'true', text: '⠿' }), h('span', { class: `u-dot ${kind}` }),
      h('div', { class: 'u-row-main' }, h('div', { class: 'u-row-title', text: `${p.name}${p.localOnly ? ' 🔒' : ''}` }), h('div', { class: 'u-row-sub', text: p.branch })),
      h('span', { class: `u-pill ${kind}`, text: p.statusLabel })),
      organizing ? h('select', { 'aria-label': `Category for ${p.name}`, onchange: (e) => { if (e.target.value) state.assignments[p.id] = e.target.value; else delete state.assignments[p.id]; persist(); } },
        h('option', { value: '', selected: !category, text: 'Uncategorized' }),
        state.categories.map((c) => h('option', { value: c.id, selected: category === c.id, text: c.name }))) : null,
    );
  };
  const groups = (items) => [...state.categories, { id: '', name: state.categories.length ? 'Uncategorized' : 'Projects' }].map((c) => {
    const members = items.filter((p) => (state.assignments[p.id] || '') === c.id);
    if (!members.length && !organizing) return null;
    return h('section', { class: 'project-category', 'data-project-category': c.id, ...dropAttrs(c.id) },
      organizing && c.id ? h('div', { class: 'project-category-editor' },
        h('input', { value: c.name, maxlength: '60', 'aria-label': `Rename ${c.name}`, onchange: (e) => { if (e.target.value.trim()) { c.name = e.target.value.trim(); persist(); } else e.target.value = c.name; } }),
        h('button', { class: 'card-action-btn', type: 'button', text: 'Remove', 'aria-label': `Remove category ${c.name}`, onclick: () => { removeCategory(state, c.id); persist(); } }))
        : h('h3', { class: 'project-group-title', text: `${c.name} · ${members.length}` }),
      h('div', { class: 'project-list' }, members.map((p) => row(p))),
      !members.length ? h('p', { class: 'project-group-hint', text: 'Drag projects here or choose this category below a project.' }) : null,
    );
  }).filter(Boolean);
  const input = h('input', { placeholder: 'Category name', maxlength: '60', 'aria-label': 'New category name', required: true });
  return h('div', { class: 'project-sidebar-content' },
    h('div', { class: 'project-list-options' },
      ['recent', 'all'].map((view) => h('button', { class: 'card-action-btn', type: 'button', 'aria-pressed': String(state.view === view), text: view === 'recent' ? 'Recent 3' : 'All projects', onclick: () => { state.view = view; appState.organizeProjects = false; persist(); } })),
      h('button', { class: 'card-action-btn', type: 'button', 'aria-pressed': String(organizing), text: organizing ? 'Done' : 'Organize', onclick: () => { appState.organizeProjects = !organizing; renderApp(); } })),
    organizing ? h('div', { class: 'project-organize-tools' },
      h('p', { class: 'project-group-hint', text: 'Drag to reorder or move between categories. Alt + ↑/↓ also reorders.' }),
      h('form', { class: 'project-category-editor', onsubmit: (e) => { e.preventDefault(); const name = input.value.trim(); if (!name) return; if (!state.categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) state.categories.push({ id: globalThis.crypto?.randomUUID?.() ?? `category-${Date.now()}-${Math.random().toString(36).slice(2)}`, name }); persist(); } }, input,
        h('button', { class: 'card-action-btn', type: 'submit', text: '+ Category' }))) : null,
    !filtered.length ? h('p', { class: 'project-group-hint', text: 'No projects match this filter.' }) : null,
    compact ? h('section', { class: 'project-category' }, h('h3', { class: 'project-group-title', text: 'Recently opened' }), h('div', { class: 'project-list' }, recent.map((p) => row(p)))) : null,
    compact && rest.length ? h('details', { class: 'project-other-list', open: Boolean(appState.otherProjectsOpen), ontoggle: (e) => { appState.otherProjectsOpen = e.currentTarget.open; } },
      h('summary', { text: `Other projects (${rest.length})` }), ...groups(rest)) : null,
    !compact ? groups(filtered) : null,
  );
}
