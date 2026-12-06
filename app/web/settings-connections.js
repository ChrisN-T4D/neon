'use strict';
(() => {
  const S = window.neonSettings;
  if (!S) return;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  const api = async (path, opts) => {
    const r = await fetch(path, { credentials: 'same-origin', ...opts }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `failed (${r.status})`), { errors: j.errors });
    return j;
  };
  const send = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const statusBar = () => {
    const node = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    return { node, say(text, bad = false, list = null) { node.className = `roles-status${bad ? ' bad' : ''}`; node.replaceChildren(text, ...(list ?? []).map((t) => el('div', { text: t }))); } };
  };

  const WHO = [['all', 'All engines'], ['local', 'Local model only'], ['off', 'Off']];
  const ASK = [['normal', 'Normal'], ['always', 'Always ask'], ['never', "Don't ask"]];

  function connectionsTab(host) {
    let view = null;
    const pending = new Map(); // key `${conn}.${type}` -> { conn, type, who?, ask? }
    const status = statusBar();

    const dirty = () => pending.size > 0;

    const originalOf = (conn, type) => {
      for (const c of view.connections) if (c.id === conn) for (const t of c.types) if (t.id === type) return t;
      return null;
    };

    function setPending(conn, type, field, value) {
      const orig = originalOf(conn, type);
      const key = `${conn}.${type}`;
      const entry = pending.get(key) || { conn, type };
      if (value === orig[field]) delete entry[field]; else entry[field] = value;
      if (!entry.who && !entry.ask) pending.delete(key); else pending.set(key, entry);
    }

    function render() {
      const kids = [];
      const saveBtn = el('button', { class: 'btn pri', text: 'Save changes' });
      saveBtn.disabled = !dirty();
      kids.push(el('p', { class: 'sub', text: "Every connection an assistant can use, and what each kind of permission allows. Who: which engines may use it (all engines, only the local model, or nobody). Ask: whether it shows an approval card first." }));
      if (view.problem) kids.push(el('p', { class: 'roles-status bad', role: 'alert', text: view.problem }));

      for (const conn of view.connections) {
        const rows = [];
        for (const t of conn.types) {
          const key = `${conn.id}.${t.id}`;
          const cur = (f) => pending.get(key)?.[f] ?? t[f]; // what the person has picked, else what is saved
          const whoSel = el('select', { class: 'roles-in', 'aria-label': `${conn.label}: ${t.label}: who can use it` });
          for (const [v, label] of WHO) {
            const opt = el('option', { value: v, text: label + (v === t.defaultWho ? ' (default)' : '') });
            if (v === cur('who')) opt.selected = true;
            whoSel.append(opt);
          }

          const askSel = el('select', { class: 'roles-in', 'aria-label': `${conn.label}: ${t.label}: approval card` });
          for (const [v, label] of ASK) {
            const opt = el('option', { value: v, text: label });
            if (v === cur('ask')) opt.selected = true;
            askSel.append(opt);
          }

          const toolsCell = el('td', { 'data-label': 'Tools' });
          if (!t.tools || !t.tools.length) toolsCell.textContent = 'none';
          else {
            const det = el('details');
            const names = el('div', { class: 'roles-desc' });
            t.tools.forEach((name, i) => names.append(i ? ' ' : '', el('code', { text: name })));
            det.append(el('summary', { text: `${t.tools.length} tool${t.tools.length === 1 ? '' : 's'}` }), names);
            toolsCell.append(det);
          }

          const mark = el('span', { class: 'roles-desc' }), warnNode = el('div', { class: 'roles-desc' });
          // Updates this row only (no redraw), so the select keeps keyboard focus.
          const refreshRow = () => {
            mark.textContent = (cur('who') !== t.defaultWho || cur('ask') !== 'normal') ? ' (changed)' : '';
            warnNode.textContent = (cur('ask') === 'never' && t.warn) ? t.warn : '';
            saveBtn.disabled = !dirty();
          };
          whoSel.addEventListener('change', () => { setPending(conn.id, t.id, 'who', whoSel.value); refreshRow(); });
          askSel.addEventListener('change', () => { setPending(conn.id, t.id, 'ask', askSel.value); refreshRow(); });
          refreshRow();

          rows.push(el('tr', {},
            el('td', { 'data-label': 'Permission' }, el('span', { text: t.label }), mark),
            el('td', { 'data-label': 'Who can use it' }, whoSel),
            el('td', { 'data-label': 'Approval card' }, askSel, warnNode),
            toolsCell
          ));
        }
        const table = el('table', { class: 'roles-table' });
        fill(table, el('thead', {}, el('tr', {}, el('th', { text: 'Permission' }), el('th', { text: 'Who can use it' }), el('th', { text: 'Approval card' }), el('th', { text: 'Tools' }))), el('tbody', {}, ...rows));
        kids.push(el('section', {}, el('h3', { class: 'rules-h', text: conn.label }), table));
      }

      saveBtn.addEventListener('click', async () => {
        try {
          view = await api('/settings/connections', send('PUT', { changes: [...pending.values()] }));
          pending.clear();
          render();
          status.say('Saved.');
        } catch (e) { status.say('Could not save: ' + e.message, true); }
      });

      const discardBtn = el('button', { class: 'btn', text: 'Discard' });
      discardBtn.addEventListener('click', async () => {
        try { view = await api('/settings/connections'); pending.clear(); render(); status.say('Changes discarded.'); }
        catch (e) { status.say('Could not reload: ' + e.message, true); }
      });

      const resetBtn = el('button', { class: 'btn', text: 'Reset all to defaults' });
      resetBtn.addEventListener('click', async () => {
        if (!confirm("Put every connection back to its default? Your changes here will be lost.")) return;
        try { view = await api('/settings/connections/reset', send('POST', {})); pending.clear(); render(); status.say('Back to the defaults.'); }
        catch (e) { status.say('Could not save: ' + e.message, true); }
      });

      kids.push(el('div', { class: 'roles-actions' }, saveBtn, discardBtn, resetBtn, status.node));
      kids.push(el('p', { class: 'sub', text: "Pipeline jobs run unattended and cannot answer a card, so 'Always ask' makes them stop on that tool. Deploys, pushes, scripts you must read first, and changes to what counts as private always show a card, even when this says 'Don't ask'. Secrets are never available to any engine." }));

      host.replaceChildren(...kids);
    }

    fill(host, el('p', { class: 'sub', text: 'Loading…' }));
    api('/settings/connections').then((v) => { view = v; render(); }).catch((e) => fill(host, el('p', { class: 'roles-status bad', role: 'alert', text: e.message })));

    return { dirty };
  }

  S.register({ id: 'connections', label: 'Connections', mount: connectionsTab });
})();
