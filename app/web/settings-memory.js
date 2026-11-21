'use strict';
// Settings > Memory. Review and approve assistant memory proposals.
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

  function memoryTab(host) {
    const box = el('div', { class: 'roles' }), status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    host.replaceChildren(box);
    let view = null, expanded = {};
    const say = (text, bad = false) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.textContent = text; };

    async function load() {
      if (!host.isConnected) return;
      try { view = await api('/settings/memory'); } catch (e) {
        if (/module is off|\(404\)/.test(e.message)) { // the server says so in its error (api() keeps only the message)
          box.replaceChildren(el('div', { class: 'sub', text: 'The Memory module is off. Switch it on with ./neon addons.' }));
        } else {
          box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load memory: ${e.message}` }));
        }
        return;
      }
      render();
    }

    async function approve(id) {
      say('Keeping…');
      try {
        const r = await api(`/settings/memory/proposal/${encodeURIComponent(id)}/approve`, send('POST'));
        view.pending = r.pending; view.status.pending = r.pending.length; view.status.notes += 1;
        expanded = {};
        render();
        say(r.text);
      } catch (e) { say(`Could not keep: ${e.message}`, true); }
    }

    async function reject(id) {
      const reason = prompt('Why drop it? (optional, a few words)');
      if (reason === null) return;
      say('Dropping…');
      try {
        const r = await api(`/settings/memory/proposal/${encodeURIComponent(id)}/reject`, send('POST', { reason }));
        view.pending = r.pending; view.status.pending = r.pending.length;
        expanded = {};
        render();
        say(r.text);
      } catch (e) { say(`Could not drop: ${e.message}`, true); }
    }

    async function archive() {
      say('Archiving…');
      try {
        const r = await api('/settings/memory/archive', send('POST'));
        view.lastArchive = r.archive;
        render();
        say('Archived.');
      } catch (e) { say(`Could not archive: ${e.message}`, true); }
    }

    async function loadProposal(id) {
      try {
        const r = await api(`/settings/memory/proposal/${encodeURIComponent(id)}`);
        return r.text;
      } catch { return 'Could not load proposal.'; }
    }

    function proposalRow(p) {
      const note = el('div', {}, el('strong', { text: p.title }));
      const meta = el('div', { class: 'sub' });
      meta.append(p.kind);
      if (p.supersedes) meta.append(' · replaces ', p.supersedes);
      if (p.tier0) meta.append(' · always loaded');
      note.append(meta);

      const from = el('div', {}, p.agent, el('div', { class: 'sub', text: when(p.proposed) }));

      const readBtn = el('button', { class: 'btn', type: 'button', text: 'Read', onclick: async () => {
        expanded[p.id] = expanded[p.id] ? null : 'Loading…';
        render();
        if (expanded[p.id] === 'Loading…') {
          expanded[p.id] = await loadProposal(p.id);
          render();
        }
      }});
      const keepBtn = el('button', { class: 'btn pri', type: 'button', text: 'Keep', onclick: () => approve(p.id) });
      const dropBtn = el('button', { class: 'btn', type: 'button', text: 'Drop', onclick: () => reject(p.id) });

      return [
        el('tr', {},
          el('td', {}, note),
          el('td', {}, p.scope),
          el('td', {}, from),
          el('td', {}, readBtn, ' ', keepBtn, ' ', dropBtn)),
        expanded[p.id] ? el('tr', {}, el('td', { colspan: 4 }, el('pre', { class: 'pair-cmd', text: expanded[p.id] }))) : null
      ];
    }

    function render() {
      const notes = view.status.notes, pending = view.status.pending;
      const modeText = view.mode === 'bundled' ? 'kept on this machine' : 'an existing vault';
      fill(box,
        el('p', { class: 'sub', text: 'Neon and its assistants keep durable notes in the memory vault, one fact per file, so every engine can find them later. Assistants only propose; nothing is kept until you approve it here.' }),
        el('p', { class: 'sub', text: `${notes} notes in the vault · ${pending} waiting for review · ${modeText}` }),
        el('h3', { text: 'Waiting for review' }),
        view.pending.length ? el('div', { class: 'tw' }, el('table', { class: 'roles-table' },
          el('thead', {}, el('tr', {}, ['Note', 'Scope', 'From', ''].map((h) => el('th', { text: h })))),
          el('tbody', {}, view.pending.flatMap(proposalRow)))) : el('p', { class: 'sub', text: 'Nothing to review.' }),
        el('h3', { text: 'Chat archive' }),
        el('p', { class: 'sub', text: 'Your conversations (never private or student data) are kept in the vault as notes the search can find.' }),
        view.lastArchive ? el('p', { class: 'sub', text: `Last archived ${when(view.lastArchive.at)}: ${view.lastArchive.written} new or changed, ${view.lastArchive.unchanged} unchanged${view.lastArchive.failed ? ', ' + view.lastArchive.failed + ' failed' : ''}` }) : el('p', { class: 'sub', text: 'Not archived since Neon started.' }),
        el('div', { class: 'roles-actions' }, el('button', { class: 'btn', type: 'button', text: 'Archive now', onclick: archive })),
        status);
    }
    load();
    return { dirty: () => false };
  }

  S.register({ id: 'memory', label: 'Memory', mount: memoryTab });
})();
