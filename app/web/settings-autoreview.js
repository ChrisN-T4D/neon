'use strict';
// Settings > Auto Review (gateway/auto-review.mjs). Off: every risky command is a card. Shadow: the local model rates each card, nothing changes.
// Live: a command the local model rates low risk (after the walls, the hard rules and a read of any script it runs) runs WITHOUT a card. Signed-in person only.
(() => {
  const S = window.neonSettings;
  if (!S) return;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const api = async (path, opts) => { const r = await fetch(path, { credentials: 'same-origin', ...opts }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `failed (${r.status})`); return j; };
  const WHAT = {
    off: 'Every risky command is an approval card. The reviewer does nothing.',
    shadow: 'Every risky command is still a card. The local local model rates each one and writes its verdict next to your decision, for the report.',
    live: 'A command the local model rates LOW risk runs without a card (on the devices below). Deploys, pushes, sudo, deletes, databases, service stops, uploads and anything touching secrets are always cards; so is any script it cannot read. Every auto-approved command is listed in the report.',
  };
  function tab(host) {
    const box = el('div', { class: 'roles' }), status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    host.replaceChildren(box);
    const say = (t, bad = false) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.textContent = t; };
    async function set(mode) {
      if (mode === 'live' && !confirm('Turn on LIVE auto review? Low-risk commands will run without asking you. You can turn it off here at any time.')) return;
      say('Saving…');
      try { render(await api('/settings/auto-review', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }) })); say(`Saved: ${mode}.`); } catch (e) { say(`Not saved: ${e.message}`, true); }
    }
    function render(v) {
      box.replaceChildren(
        el('p', { class: 'sub', text: 'Auto Review asks the local model model how risky a command is before (live) or after (shadow) it becomes an approval card. The walls (secrets, your private-data list) always apply first. Report on neon: node ~/assistant-workbench/shell/bin/auto-review-report.mjs --days 7' }),
        el('div', { class: 'set-tabs', role: 'radiogroup', 'aria-label': 'Auto Review mode' }, v.modes.map((m) => el('button', { type: 'button', class: `set-tab${v.mode === m ? ' on' : ''}`, role: 'radio', 'aria-checked': String(v.mode === m), text: m[0].toUpperCase() + m.slice(1), onclick: () => set(m) }))),
        el('p', { text: WHAT[v.mode] ?? '' }),
        el('p', { class: 'sub', text: `Live applies on: ${v.devices.join(', ')}.${v.setBy ? ` Last set by ${v.setBy}${v.setAt ? ` at ${new Date(v.setAt).toLocaleString()}` : ''}.` : ''}` }),
        status);
    }
    api('/settings/auto-review').then(render, (e) => box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load Auto Review: ${e.message}` })));
    return { dirty: () => false };
  }
  S.register({ id: 'autoreview', label: 'Auto Review', mount: tab });
})();
