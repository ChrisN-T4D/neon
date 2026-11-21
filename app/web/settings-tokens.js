'use strict';
// Settings > Tokens. Paste a token once; the credential broker (gateway/credentials.mjs, registry source `store:NAME`) lets an assistant USE it without ever reading it.
// Write-only: the server never sends a value back, so this page cannot show one either. Signed-in person only (the routes refuse every assistant token).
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
    if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
    return j;
  };
  const send = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const when = (iso) => { try { return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
  const secretInput = (label) => el('input', { class: 'roles-in', type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': label, placeholder: 'Paste the token' });

  function tokensTab(host) {
    const box = el('div', { class: 'roles' }), status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    host.replaceChildren(box);
    let view = null, editing = null; // editing: the name whose paste box is open
    const say = (text, bad = false) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.textContent = text; };

    async function load() {
      box.replaceChildren(el('p', { class: 'sub', text: 'Loading…' }));
      try { view = await api('/settings/tokens'); } catch (e) { box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load the tokens: ${e.message}` })); return; }
      render();
    }
    async function save(name, valueInput, descInput) {
      const value = valueInput.value; valueInput.value = '';
      if (!value.trim()) { say('Paste the token first.', true); return; }
      say('Saving…');
      try { view = await api(`/settings/tokens/${encodeURIComponent(name)}`, send('PUT', { value, ...(descInput && descInput.value.trim() ? { description: descInput.value.trim() } : {}) })); editing = null; render(); say(`Saved "${name}". It is never shown again; an assistant can use it but not read it.`); }
      catch (e) { say(`Not saved: ${e.message}`, true); }
    }
    async function remove(name) {
      if (!confirm(`Remove the saved token "${name}"? Anything that uses it stops working until you paste it again.`)) return;
      say('Removing…');
      try { view = await api(`/settings/tokens/${encodeURIComponent(name)}`, send('DELETE')); editing = null; render(); say(`Removed "${name}".`); } catch (e) { say(`Could not remove: ${e.message}`, true); }
    }

    function row(t) {
      const open = editing === t.name, input = secretInput(`New value for ${t.name}`);
      const act = el('div', { class: 'roles-actions' },
        el('button', { class: 'btn', type: 'button', text: t.set ? 'Replace' : 'Paste token', onclick: () => { editing = open ? null : t.name; render(); } }),
        t.set ? el('button', { class: 'btn', type: 'button', text: 'Remove', onclick: () => remove(t.name) }) : null);
      const form = open ? el('div', { class: 'roles-actions' }, input, el('button', { class: 'btn pri', type: 'button', text: 'Save', onclick: () => save(t.name, input) }), el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { editing = null; render(); } })) : null;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(t.name, input); } });
      const tr = el('tr', {},
        el('td', {}, el('strong', { text: t.name }), t.description ? el('div', { class: 'sub', text: t.description }) : null),
        el('td', {}, el('span', { class: t.set ? 'chip' : 'chip bad', text: t.set ? `saved ${when(t.updatedAt)}`.trim() : 'missing' })),
        el('td', { class: 'sub', text: t.usedBy.length ? t.usedBy.join(', ') : 'not used by any credential yet' }),
        el('td', {}, act, form));
      if (open) setTimeout(() => input.focus(), 0);
      return tr;
    }

    function addForm() {
      const name = el('input', { class: 'roles-in', type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Token name', placeholder: 'name, e.g. railway', maxlength: '40' });
      const desc = el('input', { class: 'roles-in', type: 'text', autocomplete: 'off', 'aria-label': 'What it is for', placeholder: 'what it is for (optional)', maxlength: String(view.limits.descriptionMax) });
      const value = secretInput('Token value');
      const go = () => { const n = name.value.trim().toLowerCase(); if (!n) { say('Give the token a name first.', true); return; } save(n, value, desc).then(() => { if (!status.classList.contains('bad')) { name.value = ''; desc.value = ''; } }); };
      value.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      return el('div', { class: 'roles-actions' }, name, desc, value, el('button', { class: 'btn pri', type: 'button', text: 'Save token', onclick: go }));
    }

    function render() {
      const missing = view.tokens.filter((t) => !t.set && t.usedBy.length).length;
      fill(box,
        el('p', { class: 'sub', text: 'Paste a token here once. Neon\'s assistants can then use it through a credential (the broker puts it in the environment of one allowed command, or in one API call) but can never read it, and this page never shows it again. To change a token, paste a new one over it. To use a token in a credential, give the credential an environment entry whose source is store:NAME.' }),
        view.problem ? el('div', { class: 'warnbar', role: 'alert', text: view.problem }) : null,
        missing ? el('div', { class: 'warnbar', role: 'alert', text: `${missing} token${missing === 1 ? ' is' : 's are'} wanted by a credential but not saved yet.` }) : null,
        view.tokens.length ? el('div', { class: 'tw' }, el('table', { class: 'roles-table' },
          el('thead', {}, el('tr', {}, ['Token', 'State', 'Used by', ''].map((h) => el('th', { text: h })))),
          el('tbody', {}, view.tokens.map(row)))) : el('p', { class: 'sub', text: 'No tokens yet.' }),
        el('h3', { text: 'Add a token' }), addForm(), status);
    }
    load();
    return { dirty: () => false };
  }

  S.register({ id: 'tokens', label: 'Tokens', mount: tokensTab });
})();
