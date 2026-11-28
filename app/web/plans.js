'use strict';
// A full view of Neon's goals and their explicitly linked Job Board cards.
(() => {
  const root = document.getElementById('view-plans');
  if (!root) return;
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (key === 'onclick') node.addEventListener('click', value);
      else if (value != null) node.setAttribute(key, value);
    }
    node.append(...children.flat().filter(Boolean));
    return node;
  };
  const board = (window.NEON_UI?.boardUrl || '').replace(/\/?$/, '/');
  const cardUrl = (card) => `${board}projects/${encodeURIComponent(card.projectId)}/tasks/${encodeURIComponent(card.cardId)}`;
  const stateText = (card) => card.missing ? 'Card not found' : !card.columnId ? 'Status unavailable' : card.columnId === 'done' ? 'Done' : card.columnId === 'review' ? 'Awaiting review' : card.agentStatus === 'executing' || card.agentStatus === 'planning' ? 'Running' : card.columnId === 'in-progress' ? 'In progress' : 'Backlog';
  const api = async (path, body) => {
    const r = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
  };
  let loading = null;
  const notice = (message, error = false) => el('p', { class: `plans-notice${error ? ' error' : ''}`, role: error ? 'alert' : 'status', text: message });

  function render(data) {
    const header = el('header', { class: 'plans-head' },
      el('div', {}, el('a', { href: '#/home', class: 'plans-back', text: '← Home' }), el('h1', { text: 'Plans and goals' }), el('p', { text: 'Goals show the outcomes you want. Linked Board cards show the work toward each objective.' })),
      el('button', { class: 'btn', type: 'button', text: 'Refresh', onclick: () => load(true) }));
    const content = el('div', { class: 'plans-content' });
    const goals = data.goals || [];
    if (!goals.length) content.append(notice('No active goals yet. Tell Neon in Chatting what you want to work toward.'));
    for (const goal of goals) {
      const objectives = goal.objectives || [];
      const done = objectives.filter((o) => o.done).length;
      const head = el('div', { class: 'plans-goal-head' },
        el('div', {}, el('h2', { text: goal.title }), goal.why ? el('p', { text: goal.why }) : null),
        el('span', { class: 'plans-count', text: `${done} of ${objectives.length} objectives` }));
      const section = el('section', { class: `plans-goal ${goal.status || 'active'}` }, head);
      if (goal.status && goal.status !== 'active') section.append(el('small', { class: 'plans-horizon', text: `Goal ${goal.status}` }));
      if (goal.horizon) section.append(el('small', { class: 'plans-horizon', text: `Horizon: ${goal.horizon}` }));
      if (!objectives.length) section.append(notice('No objectives yet. Ask Neon to break this goal into steps.'));
      for (const objective of objectives) {
        const cards = objective.cards || [];
        const complete = cards.filter((card) => card.columnId === 'done').length;
        const obj = el('div', { class: `plans-objective${objective.done ? ' done' : ''}` },
          el('div', { class: 'plans-objective-head' },
            el('span', { class: 'plans-check', 'aria-hidden': 'true', text: objective.done ? '✓' : '○' }),
            el('div', {}, el('h3', { text: objective.text }), el('small', { text: objective.done ? 'Objective complete' : cards.length ? `${complete} of ${cards.length} Board cards done` : objective.todo ? 'On your to-dos' : 'No Board cards linked' }))));
        for (const card of cards) {
          const row = el('div', { class: 'plans-card' },
            board ? el('a', { href: cardUrl(card), class: 'plans-card-title', text: card.title || `Card ${card.cardId}`, target: '_blank', rel: 'noopener' }) : el('span', { class: 'plans-card-title', text: card.title || `Card ${card.cardId}` }),
            el('span', { class: `plans-card-state ${card.columnId || ''}`, text: stateText(card) }),
            el('small', { text: card.project || '' }));
          const unlink = el('button', { class: 'btn quiet', type: 'button', text: 'Unlink', 'aria-label': `Unlink ${card.title} from ${objective.text}` });
          unlink.addEventListener('click', async () => {
            unlink.disabled = true;
            try { await api('/plans/unlink', { goal: goal.id, objective: objective.id, projectId: card.projectId, cardId: card.cardId }); dispatchEvent(new Event('neon:plans-changed')); await load(true); }
            catch (e) { unlink.disabled = false; row.append(notice(e.message, true)); }
          });
          row.append(unlink); obj.append(row);
        }
        if (board && data.boardAvailable && (data.unlinked || []).length) {
          const search = el('input', { type: 'search', placeholder: 'Search unlinked Board cards', 'aria-label': `Search Board cards for ${objective.text}` });
          const select = el('select', { 'aria-label': `Choose a Board card for ${objective.text}` });
          const fill = () => {
            const query = search.value.trim().toLowerCase();
            const matches = data.unlinked.filter((card) => `${card.project} ${card.title}`.toLowerCase().includes(query));
            select.replaceChildren(el('option', { value: '', text: matches.length ? `Choose a card (${Math.min(matches.length, 40)} of ${matches.length} shown)…` : 'No matching cards' }),
              ...matches.slice(0, 40).map((card) => el('option', { value: `${card.projectId}/${card.cardId}`, text: `${card.project}: ${card.title}` })));
          };
          search.addEventListener('input', fill); fill();
          const add = el('button', { class: 'btn', type: 'button', text: 'Link card' });
          const pick = el('div', { class: 'plans-pick' }, search, select, add);
          add.addEventListener('click', async () => {
            const card = data.unlinked.find((c) => `${c.projectId}/${c.cardId}` === select.value);
            if (!card) return;
            add.disabled = true;
            try { await api('/plans/link', { goal: goal.id, objective: objective.id, projectId: card.projectId, cardId: card.cardId }); dispatchEvent(new Event('neon:plans-changed')); await load(true); }
            catch (e) { add.disabled = false; pick.append(notice(e.message, true)); }
          });
          obj.append(pick);
        }
        section.append(obj);
      }
      content.append(section);
    }
    if (!data.boardAvailable && board) content.append(notice('The Job Board is unavailable. Saved links remain; refresh when it is back.'));
    if (data.boardAvailable && data.unlinked?.length) {
      const list = el('details', { class: 'plans-unlinked' }, el('summary', { text: `${data.unlinked.length} Board card${data.unlinked.length === 1 ? '' : 's'} not linked to a goal` }));
      for (const card of data.unlinked) list.append(el('a', { href: cardUrl(card), target: '_blank', rel: 'noopener', text: `${card.project}: ${card.title}` }));
      content.append(list);
    }
    root.replaceChildren(header, content);
  }

  async function load(force = false) {
    if (loading && !force) return loading;
    root.replaceChildren(notice('Loading plans and Board cards…'));
    loading = api('/plans').then(render).catch((e) => root.replaceChildren(notice(`Could not load plans: ${e.message}`, true))).finally(() => { loading = null; });
    return loading;
  }
  window.neonPlans = { show: load };
})();
