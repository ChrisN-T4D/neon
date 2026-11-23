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

  // Switched on, but Neon has no address for it: ask for one right here. (Never send the person back to Add-ons: that page lists it as on.)
  function connectForm(box, v, reload) {
    let value = '', note = null;
    const say = (text, tone) => { note = el('p', { class: tone === 'bad' ? 'warnbar' : 'sub', role: tone === 'bad' ? 'alert' : 'status', text }); draw(); };
    const connect = async () => {
      say('Saving…');
      try {
        const r = await fetch('/settings/maintenance/address', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: value }) });
        const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
        if (!j.restart?.started) return say(`Saved, but Neon could not restart itself (${j.restart?.reason || 'no host helper'}). Restart it on the host (./neon restart) to apply this.`, 'bad');
        say('Saved. Neon is restarting…');
        const until = Date.now() + 90000; await new Promise((r2) => setTimeout(r2, 1500));
        while (Date.now() < until && box.isConnected !== false) {
          try { const x = await api('/settings/maintenance'); if (x.configured !== false) return reload(); } catch { /* restarting, or signing in again */ }
          await new Promise((r2) => setTimeout(r2, 2000));
        }
        say('Saved, but Neon has not come back yet. Reload this page in a minute; if it stays down, check ./neon logs neon.', 'bad');
      } catch (e) { say(e.message, 'bad'); }
    };
    const draw = () => box.replaceChildren(...[ // (a null child would print as the word "null")
      el('p', { class: 'sub', text: 'The Maintenance channel is on, but Neon has no address for it yet. Neon only links to the channel and checks that it answers; it does not run it from here.' }),
      el('p', {}, el('span', { class: 'chip warn', text: 'Not connected' }), ' ', el('span', { class: 'sub', text: `Missing: ${(v.missing ?? []).join(', ') || 'an address'}.` })),
      el('label', { class: 'addons-field' }, el('span', { text: 'Address of a maintenance channel you already run' }),
        el('input', { type: 'text', value, placeholder: 'https://maintenance.example.com', autocomplete: 'off', spellcheck: 'false', oninput: (e) => { value = e.target.value; } })),
      el('div', { class: 'roles-actions' }, el('button', { class: 'btn pri', type: 'button', text: 'Connect', onclick: connect }), ' ', el('button', { class: 'btn', type: 'button', text: 'Check again', onclick: reload })),
      note,
      el('p', { class: 'sub', text: 'The bundled channel (Omnigent in its own containers) is started by the full install (./neon setup). If this installation\'s Compose files do not define those containers, connect one you already run. To switch Maintenance off instead, use Settings > Add-ons > Turn off.' })].filter(Boolean));
    draw();
  }

  function maintenanceTab(host) {
    const box = el('div', { class: 'roles' });
    host.replaceChildren(box);
    async function load() {
      let v;
      try { v = await api('/settings/maintenance'); } catch (e) {
        box.replaceChildren(/Maintenance channel is off|\(404\)/.test(e.message)
          ? el('div', { class: 'sub' }, 'The Maintenance channel is switched off. ', el('button', { class: 'btn', type: 'button', text: 'Install it in Add-ons', onclick: () => S.open('addons') }))
          : el('div', { class: 'warnbar', role: 'alert', text: `Could not load: ${e.message}` }));
        return;
      }
      if (v.configured === false) return connectForm(box, v, load);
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
