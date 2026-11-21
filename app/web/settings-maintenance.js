'use strict';
// Settings > Maintenance: where the maintenance channel is and whether it answers. Neon only links to it; it never goes through Neon.
(() => {
  const S = window.neonSettings;
  if (!S) return;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const api = async (path) => {
    const r = await fetch(path, { credentials: 'same-origin' }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
    return j;
  };

  function maintenanceTab(host) {
    const box = el('div', { class: 'roles' });
    host.replaceChildren(box);
    async function load() {
      let v;
      try { v = await api('/settings/maintenance'); } catch (e) {
        box.replaceChildren(/Maintenance channel is off|\(404\)/.test(e.message)
          ? el('div', { class: 'sub', text: 'The Maintenance channel is off. Switch it on with ./neon addons.' })
          : el('div', { class: 'warnbar', role: 'alert', text: `Could not load: ${e.message}` }));
        return;
      }
      const bundled = v.mode !== 'external';
      box.replaceChildren(
        el('p', { class: 'sub', text: 'A separate way in for repairs and emergencies: Omnigent, with its own Claude Code, Codex and OpenCode. It does not go through Neon, so it still works when Neon is broken. Neon only links to it.' }),
        el('p', {}, el('span', { class: v.status.ok ? 'chip ok' : 'chip bad', text: v.status.ok ? 'Answering' : 'Not answering' }), ' ', el('span', { class: 'sub', text: v.status.detail })),
        el('div', { class: 'roles-actions' },
          el('a', { class: 'btn pri', href: v.url, target: '_blank', rel: 'noopener', text: 'Open the maintenance channel' }), ' ',
          el('button', { class: 'btn', type: 'button', text: 'Check again', onclick: load })),
        el('p', { class: 'sub', text: v.url }),
        bundled ? [
          el('h3', { text: 'What it can do' }),
          el('ul', {},
            el('li', { text: 'Read and fix this install’s configuration (config/, .env, the code), with secrets hidden from it.' }),
            el('li', { text: 'See every service’s status and logs, and restart a service. It cannot run commands inside containers or create new ones.' }),
            el('li', { text: 'Work in your workspace.' })),
          el('h3', { text: 'Sign-in' }),
          el('p', { class: 'sub', text: 'Always your password and an authenticator code, even at home, and only your account. Its engines have their own sign-ins: on the machine, run ./neon login maint-claude (or maint-codex, maint-opencode).' }),
        ] : el('p', { class: 'sub', text: 'This install links to a maintenance channel you run elsewhere.' }));
    }
    load();
    return { dirty: () => false };
  }

  S.register({ id: 'maintenance', label: 'Maintenance', mount: maintenanceTab });
})();
