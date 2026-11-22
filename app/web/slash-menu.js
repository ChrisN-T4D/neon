// The "/" list in the chat composer. Typing "/" at the start of the box opens it; it filters as you type, and a tap (or Tab / Enter, arrows to move)
// puts the command in the box. It lists only commands that work from the chat: Neon's own (handled by the shell before any engine sees the message) and
// the ones an engine CLI reported it accepts in headless mode (GET /chat/commands, kept by chat/commands.mjs). An engine Neon has not run yet is absent.
(() => {
  const ENGINE_LABEL = { 'claude-code': 'Claude Code', opencode: 'OpenCode', codex: 'Codex' };
  const TTL = 60e3;

  // Pure: the groups to show for what is typed. `data` is the /chat/commands answer; `typed` is the box text.
  function slashGroups(data, typed) {
    const m = /^\/(\S*)$/.exec(typed ?? ''); if (!m) return [];
    const q = m[1].toLowerCase(), hit = (n) => n.toLowerCase().startsWith(q) || (q.length > 1 && n.toLowerCase().includes(q));
    const groups = [];
    const neon = (data?.neon ?? []).filter((c) => hit(c.name)).map((c) => ({ name: c.name, args: c.args || '', about: c.about || '' }));
    if (neon.length) groups.push({ id: 'neon', label: 'Neon', items: neon });
    for (const [id, e] of Object.entries(data?.engines ?? {})) {
      const items = (e?.commands ?? []).filter(hit).map((n) => ({ name: n, args: '', about: `passed to ${ENGINE_LABEL[id] ?? id}` }));
      if (items.length) groups.push({ id, label: `${ENGINE_LABEL[id] ?? id} (passes through)`, items });
    }
    return groups;
  }

  function attach(ta, { api, el }) {
    let data = null, at = 0, loading = null, sel = 0, flat = [];
    const box = el('div', { class: 'neon-slash', role: 'listbox', 'aria-label': 'Slash commands', hidden: '' });
    ta.before(box);
    const load = () => {
      if (data && Date.now() - at < TTL) return Promise.resolve(data);
      return (loading ??= api('/chat/commands').then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) { data = j; at = Date.now(); } return data; }).catch(() => data).finally(() => { loading = null; }));
    };
    const close = () => { box.hidden = true; box.replaceChildren(); flat = []; };
    const choose = (it) => { ta.value = `/${it.name}${it.args ? ' ' : ''}`; close(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); };
    const render = () => {
      const groups = slashGroups(data, ta.value);
      if (!groups.length) return close();
      flat = groups.flatMap((g) => g.items); sel = Math.min(sel, flat.length - 1);
      let i = 0; const kids = [];
      for (const g of groups) {
        kids.push(el('div', { class: 'neon-slash-h', text: g.label }));
        for (const it of g.items) {
          const k = i++;
          const row = el('button', { type: 'button', class: `neon-slash-i${k === sel ? ' on' : ''}`, role: 'option', 'aria-selected': String(k === sel) },
            el('b', { text: `/${it.name}` }), it.args ? el('span', { class: 'neon-slash-a', text: ` ${it.args}` }) : '', it.about ? el('span', { class: 'neon-slash-d', text: it.about }) : '');
          row.addEventListener('mousedown', (e) => e.preventDefault()); // keep the keyboard up on a phone
          row.addEventListener('click', () => choose(it));
          kids.push(row);
        }
      }
      box.replaceChildren(...kids); box.hidden = false;
      box.querySelector('.on')?.scrollIntoView?.({ block: 'nearest' });
    };
    ta.addEventListener('input', () => { if (!/^\/\S*$/.test(ta.value)) return close(); sel = 0; if (data) render(); load().then(() => { if (/^\/\S*$/.test(ta.value)) render(); }); });
    ta.addEventListener('keydown', (e) => {
      if (box.hidden || !flat.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length; render(); }
      else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && ta.value === `/${flat[sel].name}` && !flat[sel].args) close(); // a complete command with no arguments: let Enter send it
      else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) { e.preventDefault(); e.stopImmediatePropagation(); choose(flat[sel]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    }, true); // capture: runs before the composer's own Enter-to-send
    ta.addEventListener('blur', () => setTimeout(close, 150));
    return { close, refresh: () => { at = 0; } };
  }

  (typeof window !== "undefined" ? window : globalThis).neonSlashMenu = { attach, slashGroups };
})();
