'use strict';
// Settings > Gateway rules and Soul. The dialog and its tab bar live in settings.js; each tab here registers itself with
// window.neonSettings.register({ id, label, mount(host) -> { dirty() } }) and draws into the host it is given. Signed-in person only: every change goes
// through the shell's own routes (/settings/gateway, /settings/persona), which refuse an assistant's token.
(() => {
  const S = window.neonSettings;
  if (!S) return;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  // replaceChildren turns a null into the word "null", so everything optional goes through this.
  const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  const api = async (path, opts) => {
    const r = await fetch(path, { credentials: 'same-origin', ...opts }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `failed (${r.status})`), { errors: j.errors });
    return j;
  };
  const send = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  // Gateway rules section: which Nextcloud folders are private at all.
  function ncPrivateBox() {
    const sec = el('section'), list = el('div'), status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    const say = (msg, bad) => { status.textContent = msg; status.className = bad ? 'roles-status bad' : 'roles-status'; };
    const path = el('input', { type: 'text', required: true, placeholder: '/School Work/Gradebooks' });
    const draw = (folders) => fill(list, folders.length ? folders.map((f) => el('div', { style: 'display:flex;gap:10px;align-items:center;margin:4px 0' }, el('code', { text: f.path }), f.fixed
      ? el('span', { class: 'sub', text: ' grading records: stays private' })
      : el('button', { class: 'btn', type: 'button', text: 'Not private', 'aria-label': 'Stop treating ' + f.path + ' as private', onclick: async () => {
        if (!confirm('Open ' + f.path + ' to cloud assistants? Everything in it can then be read without a card.')) return;
        try { draw((await api('/settings/nextcloud-private?path=' + encodeURIComponent(f.path), { method: 'DELETE' })).folders); say('Opened.'); } catch (e) { say('Could not do that: ' + e.message, true); }
      } }))) : el('p', { class: 'sub', text: 'No Nextcloud folder is private.' }));
    const form = el('form', { onsubmit: async (ev) => { ev.preventDefault(); try { draw((await api('/settings/nextcloud-private', send('POST', { path: path.value }))).folders); path.value = ''; say('Added.'); } catch (e) { say('Could not do that: ' + e.message, true); } } },
      el('label', {}, 'Folder ', path), el('button', { class: 'btn', text: 'Make private' }));
    sec.append(el('h3', { class: 'rules-h', text: 'Private Nextcloud folders' }), el('p', { class: 'sub', text: 'Only your own GPU reads these without a card. If only part of a folder holds student work, open the folder and list just that part.' }), list, form, status);
    api('/settings/nextcloud-private').then((r) => draw(r.folders)).catch((e) => say('Could not do that: ' + e.message, true));
    return sec;
  }
  // Gateway rules section: files/folders the owner marked as not student data.
  // Shows the list, lets the owner remove or add entries, and reports status/errors.
  function ncSafeBox() {
    const sec = el('section');
    sec.appendChild(el('h3', { class: 'rules-h', text: 'Not student data (Nextcloud)' }));
    sec.appendChild(el('p', { class: 'sub', text: 'Files or folders inside the student-data folders that you marked as not student data, such as a course textbook. Every assistant may read them without a card. An assistant can ask with a card; you can also add or remove one here.' }));
    const list = el('div');
    sec.appendChild(list);

    const form = el('form');
    const pathInput = el('input', { type: 'text', required: true, placeholder: '/School Work/Family Therapy An Overview 9th Edition.pdf' });
    const whyInput = el('input', { type: 'text', required: true, placeholder: 'the course textbook' });
    form.appendChild(el('label', {}, 'Nextcloud path ', pathInput)); // the label wraps its input, so it is announced with it
    form.appendChild(el('label', {}, ' What it is ', whyInput));
    form.appendChild(el('button', { class: 'btn pri', text: 'Mark as not student data' }));
    sec.appendChild(form);

    const status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    sec.appendChild(status);

    function setStatus(msg, bad) {
      status.textContent = msg;
      status.className = bad ? 'roles-status bad' : 'roles-status';
    }

    function draw(items) {
      list.textContent = '';
      if (!items || !items.length) {
        list.appendChild(el('p', { class: 'sub', text: 'Nothing marked yet.' }));
        return;
      }
      items.forEach((item) => {
        const row = el('div');
        row.appendChild(el('code', { text: item.path }));
        row.appendChild(el('span', { class: 'sub', text: (item.listOnly ? 'names only: ' : '') + (item.why || '') + ' · marked ' + String(item.at).slice(0, 10) }));
        row.appendChild(el('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + item.path, onclick: async () => {
          if (!confirm('Make ' + item.path + ' student data again? Cloud assistants will need a card to read it.')) return;
          try {
            const res = await api('/settings/nextcloud-safe?path=' + encodeURIComponent(item.path), { method: 'DELETE' });
            draw(res.items);
            setStatus('Removed.', false);
          } catch (e) {
            setStatus('Could not do that: ' + e.message, true);
          }
        } }));
        list.appendChild(row);
      });
    }

    form.onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        const res = await api('/settings/nextcloud-safe', send('POST', { path: pathInput.value, why: whyInput.value }));
        draw(res.items);
        pathInput.value = '';
        whyInput.value = '';
        setStatus('Marked. Every assistant may read it now.', false);
      } catch (e) {
        setStatus('Could not do that: ' + e.message, true);
      }
    };

    api('/settings/nextcloud-safe').then((res) => draw(res.items)).catch((e) => setStatus('Could not do that: ' + e.message, true));

    return sec;
  }
  const statusBar = () => {
    const node = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    return { node, say(text, bad = false, list = null) { node.className = `roles-status${bad ? ' bad' : ''}`; node.replaceChildren(text, ...(list ?? []).map((t) => el('div', { text: t }))); } };
  };
  let soulSeed = null; // a line added from a proposal ("Add to Soul"), waiting for the Soul tab to open

  // ---------------------------------------------------------------------------------------------------------------- Gateway rules
  // The walls are lists that start as the built-in rules; what you see is what is in force. Edit a list directly (add, change or delete lines), Reset returns it to the
  // built-in lines, and the server stores only what differs from the built-ins (gateway/rules-store.mjs).
  const plain = (t) => String(t).replace(/`/g, '"'); // the help text is written with markdown-style backticks
  const lineKey = (x) => x.trim().toLowerCase();
  const cleanLines = (text) => { const seen = new Set(), out = []; for (const raw of text.split('\n')) { const t = raw.trim(); if (!t || t.startsWith('#') || seen.has(lineKey(t))) continue; seen.add(lineKey(t)); out.push(t); } return out; };
  const diffOf = (lines, defaults) => { const d = new Set(defaults.map(lineKey)), w = new Set(lines.map(lineKey)); return { added: lines.filter((l) => !d.has(lineKey(l))), removed: defaults.filter((l) => !w.has(lineKey(l))) }; };

  function gatewayTab(host) {
    const st = statusBar(), form = el('div', { class: 'roles' });
    host.replaceChildren(form);
    let view = null, dirty = false;
    const boxes = {}; const askSet = new Set(); let toolFilter = '';
    const openSec = new Set(['secrets']); // the sections you have open stay open after a save or a reload of the view
    const mark = () => { dirty = true; };

    // "Check a path": the same logic the gateway uses, with the reasons (GET /settings/gateway/check). It uses the SAVED walls.
    function checkBox() {
      const inp = el('input', { type: 'text', class: 'roles-in', placeholder: '~/.ssh/config', spellcheck: 'false', autocomplete: 'off', maxlength: '400', 'aria-label': 'A path to check' }), out = el('div', { class: 'rules-check', role: 'status', 'aria-live': 'polite' });
      const lines = (r) => [
        r.secret.blocked ? `Secret: REFUSED for every assistant. ${r.secret.rules.join('; ')}` : r.secret.exemptedBy ? `Secret: allowed, because of ${r.secret.exemptedBy}. It would otherwise be refused: ${r.secret.rules.join('; ')}` : 'Secret: no rule matches.',
        r.student.blocked ? `Student data: refused for cloud engines (the private local model may; a card can override one call). ${r.student.rules.join('; ')}` : r.student.exemptedBy ? `Student data: allowed, because of ${r.student.exemptedBy}. It would otherwise be refused: ${r.student.rules.join('; ')}` : 'Student data: no rule matches.',
        r.writeCard.needsCard ? `Writes: write_file always shows a card here. ${r.writeCard.rules.join('; ')}` : 'Writes: no rule here (write_file still asks outside non-hidden home folders).'];
      const go = async () => {
        const q = inp.value.trim(); if (!q) return; out.textContent = 'Checking…'; out.className = 'rules-check';
        try { const r = await api(`/settings/gateway/check?path=${encodeURIComponent(q)}`); out.className = 'rules-check on'; out.replaceChildren(el('div', { class: 'sub', text: `Path as the rules read it: ${r.path}` }), ...lines(r).map((t) => el('div', { class: t.startsWith('Secret: REFUSED') || t.startsWith('Student data: refused') ? 'bad' : '', text: t }))); }
        catch (e) { out.className = 'rules-check on'; out.textContent = `Could not check: ${e.message}`; }
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      return el('div', {}, el('div', { class: 'roles-actions' }, inp, el('button', { class: 'btn', type: 'button', text: 'Check', onclick: go })), out);
    }

    // One editable list: its help, the lines in force, a live built-in/edited status, click-to-restore for removed built-in lines, and Reset.
    function listEditor(l) {
      const ta = el('textarea', { class: 'roles-in rules-ta', rows: String(Math.min(14, Math.max(3, l.lines.length + 1))), spellcheck: 'false', 'aria-label': l.title, placeholder: l.defaults.length ? '' : 'nothing here yet: one line per rule' });
      ta.value = l.lines.join('\n'); boxes[l.key] = ta;
      const badge = el('span', { class: 'chip' }), removedBox = el('div', { class: 'rules-removed' });
      const upd = () => {
        const d = diffOf(cleanLines(ta.value), l.defaults), same = !d.added.length && !d.removed.length;
        badge.textContent = !l.defaults.length ? (d.added.length ? `${d.added.length} rule${d.added.length === 1 ? '' : 's'}` : 'none') : same ? 'built-in' : `edited: +${d.added.length} −${d.removed.length}`; badge.className = `chip${same || !l.defaults.length ? '' : ' warn'}`;
        removedBox.replaceChildren(...(d.removed.length ? [el('span', { class: 'sub', text: 'Removed from the built-in list (click to put one back): ' }), ...d.removed.map((r) => el('button', { class: 'chip rm', type: 'button', title: 'Put this line back', text: r, onclick: () => { ta.value = `${ta.value.replace(/\s+$/, '')}\n${r}`; mark(); upd(); } }))] : []));
        reset.hidden = same;
      };
      const reset = el('button', { class: 'btn quiet', type: 'button', text: l.defaults.length ? 'Reset to built-in' : 'Clear', onclick: () => { ta.value = l.defaults.join('\n'); mark(); upd(); } });
      ta.addEventListener('input', () => { mark(); upd(); });
      const node = el('div', { class: 'rules-field' }, el('div', { class: 'rules-lh' }, el('b', { text: l.title }), badge, el('span', { class: 'sp' }), reset), el('span', { class: 'sub', text: plain(l.help) }), ta, removedBox);
      upd(); return node;
    }

    function toolsTable() {
      const live = new Set(view.tools.map((t) => t.name)), gone = [...askSet].filter((n) => !live.has(n)), rows = el('tbody');
      const draw = () => {
        const q = toolFilter.trim().toLowerCase();
        rows.replaceChildren(...[...gone.map((n) => ({ name: n, server: 'not available now', how: 'This tool is not on the gateway right now; the rule stays until you remove it.', summary: '' })), ...view.tools]
          .filter((t) => !q || `${t.name} ${t.how} ${t.summary} ${t.server}`.toLowerCase().includes(q))
          .map((t) => { const cb = el('input', { type: 'checkbox', 'aria-label': `Always ask before ${t.name}` }); cb.checked = askSet.has(t.name); cb.addEventListener('change', () => { if (cb.checked) askSet.add(t.name); else askSet.delete(t.name); mark(); });
            return el('tr', { class: 'roles-row' }, el('td', { 'data-label': 'Always ask' }, cb), el('td', { 'data-label': 'Tool' }, el('b', { text: t.name }), el('div', { class: 'sub', text: t.server })), el('td', { 'data-label': 'What it does' }, t.summary), el('td', { 'data-label': 'By default' }, t.how)); }));
      };
      const filter = el('input', { type: 'search', class: 'roles-in', placeholder: 'Filter tools', 'aria-label': 'Filter tools' }); filter.addEventListener('input', () => { toolFilter = filter.value; draw(); }); draw();
      return [filter, el('div', { class: 'tw' }, el('table', { class: 'roles-table rules-tools' }, el('thead', {}, el('tr', {}, ['Always ask', 'Tool', 'What it does', 'By default'].map((h) => el('th', { text: h })))), rows))];
    }

    // Command guards: one switch per group of risky commands. ON (switched on here) = lifted = those commands may be added to the no-card command lists.
    const lifted = new Set();
    let guardSumEl = null; const guardSum = () => ` · ${view.guards.length} guards · ${lifted.size ? `${lifted.size} lifted` : 'all on'}`; const paintGuardSum = () => { if (guardSumEl) guardSumEl.textContent = guardSum(); };
    function guardToggles() {
      return view.guards.map((g) => {
        const cb = el('input', { type: 'checkbox', role: 'switch', 'aria-label': `Allow ${g.title} on the no-card command lists` }), state = el('span', { class: 'chip' });
        const paint = () => { cb.checked = lifted.has(g.id); state.textContent = cb.checked ? 'lifted: may be added to the lists' : 'guarded'; state.className = `chip${cb.checked ? ' warn' : ''}`; };
        cb.addEventListener('change', () => {
          if (cb.checked && !confirm(`Lift the guard "${g.title}"?\n\nIt lets you add these commands to the read-only or run-without-asking lists, where they run with no approval card:\n${g.words.join(', ')}\n\nThe secret and student walls still apply, and nothing is allowed until you add a command to a list. Continue?`)) { cb.checked = false; return; }
          if (cb.checked) lifted.add(g.id); else lifted.delete(g.id); mark(); paint(); paintGuardSum();
        });
        paint();
        return el('label', { class: 'rules-guard' }, el('div', { class: 'rules-lh' }, cb, el('b', { text: `Allow ${g.title}` }), state), el('span', { class: 'sub', text: plain(g.why) }), el('code', { class: 'rules-words', text: g.words.join(' ') }));
      });
    }

    function render() {
      for (const k of Object.keys(boxes)) delete boxes[k];
      lifted.clear(); for (const id of view.lists.find((l) => l.key === 'guardsLifted')?.lines ?? []) lifted.add(id);
      askSet.clear(); for (const n of view.lists.find((l) => l.key === 'toolAsk')?.lines ?? []) askSet.add(n);
      const sections = view.sections.map((sec) => {
        let sumEl = null;
        const ls = view.lists.filter((l) => l.section === sec.id), edited = ls.filter((l) => l.added.length || l.removed.length).length;
        const body = sec.id === 'tools' ? [el('p', { class: 'sub', text: sec.blurb }), ...toolsTable()] : sec.id === 'guards' ? [el('p', { class: 'sub', text: plain(sec.blurb) }), ...guardToggles()] : [el('p', { class: 'sub', text: sec.blurb }), ...ls.map(listEditor)];
        const det = el('details', { class: 'rules-det', open: openSec.has(sec.id) }, el('summary', {}, el('b', { text: sec.title }), (sumEl = el('span', { class: 'sub', text: sec.id === 'guards' ? guardSum() : ` · ${ls.length} list${ls.length === 1 ? '' : 's'}${edited ? ` · ${edited} edited` : ''}` }))), ...body);
        if (sec.id === 'guards') guardSumEl = sumEl;
        det.addEventListener('toggle', () => { if (det.open) openSec.add(sec.id); else openSec.delete(sec.id); });
        return det;
      });
      const save = el('button', { class: 'btn pri', type: 'button', text: 'Save walls', onclick: onSave });
      const revert = el('button', { class: 'btn', type: 'button', text: 'Discard edits', onclick: () => { if (!dirty || confirm('Discard your unsaved edits?')) load(); } });
      const resetAll = el('button', { class: 'btn', type: 'button', text: 'Reset everything to built-in', onclick: onReset });
      fill(form,
        el('p', { class: 'sub', text: 'These are the walls the gateway enforces for every assistant (Claude, Codex, the local model), and the Claude Code gate for secrets and student data. Every list starts as the built-in rules and shows what is in force right now: edit it directly (add a line, change one, delete one), or Reset a list to go back. A save applies to the next tool call, with no restart, and the previous version is kept next to the file. Only what you changed is stored, so a built-in rule added to the code later still reaches you unless you removed that line.' }),
        view.problem ? el('div', { class: 'warnbar', role: 'alert', text: view.problem }) : null,
        el('h3', { class: 'rules-h', text: 'Check a path' }),
        el('p', { class: 'sub', text: 'Type a path to see what the walls say about it: secret, student data, and whether a write needs a card. It uses your SAVED walls, so save first to test an edit.' }),
        checkBox(), ncPrivateBox(), ncSafeBox(), ...sections,
        el('div', { class: 'rules-bar' }, el('div', { class: 'roles-actions' }, save, revert, resetAll, el('span', { class: 'sp' }), el('span', { class: 'chip', text: view.source === 'local' ? 'you have edited the walls' : 'all built-in' })), st.node),
        el('h3', { class: 'rules-h', text: 'Logic in the code (read-only)' }),
        el('p', { class: 'sub', text: 'What the lists above cannot express: how a command is judged, the per-flag checks, and the layers that stay on. To change one of these, ask for a code change.' }),
        ...view.logic.map((b) => el('details', { class: 'rules-det' }, el('summary', {}, el('b', { text: b.title }), el('span', { class: 'sub', text: ` · ${b.who}` })), el('p', { class: 'sub', text: plain(b.blurb) }), b.items.length ? el('ul', { class: 'rules-items' }, b.items.map((x) => el('li', {}, plain(x)))) : null)));
      dirty = false;
    }
    async function onSave() {
      const lists = {}; for (const l of view.lists) lists[l.key] = l.key === 'toolAsk' ? [...askSet].sort() : l.key === 'guardsLifted' ? [...lifted].sort() : cleanLines(boxes[l.key].value);
      st.say('Saving…');
      try { view = await api('/settings/gateway', send('PUT', { version: 2, lists })); render(); st.say('Saved. It applies to the next tool call.'); }
      catch (e) { st.say(e.errors?.length ? 'Not saved:' : `Not saved: ${e.message}`, true, e.errors); }
    }
    async function onReset() {
      if (!confirm('Put EVERY list back to the built-in rules? Everything you changed here is discarded (a backup of the file is kept).')) return;
      st.say('Resetting…');
      try { view = await api('/settings/gateway/reset', send('POST')); render(); st.say('Everything is back to the built-in walls.'); }
      catch (e) { st.say(`Could not reset: ${e.message}`, true); }
    }
    async function load() {
      form.replaceChildren(el('p', { class: 'sub', text: 'Loading…' }));
      try { view = await api('/settings/gateway'); render(); } catch (e) { form.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load the gateway rules: ${e.message}` })); }
    }
    load();
    return { dirty: () => dirty };
  }

  // ---------------------------------------------------------------------------------------------------------------- Soul
  function soulTab(host) {
    const st = statusBar(), box = el('div', { class: 'roles' });
    host.replaceChildren(box);
    let view = null, dirty = false;
    async function load() {
      box.replaceChildren(el('p', { class: 'sub', text: 'Loading…' }));
      try { view = await api('/settings/persona'); } catch (e) { box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load the soul: ${e.message}` })); return; }
      render();
    }
    function render() {
      const ta = el('textarea', { class: 'roles-in soul-ta', rows: '18', spellcheck: 'true', 'aria-label': 'Neon\'s soul' }); ta.value = view.text.replace(/\n+$/, '');
      const count = el('span', { class: 'sub' }), builtin = el('pre', { class: 'memtext', hidden: '' }); builtin.textContent = view.defaultText;
      const upd = () => { const n = ta.value.length; count.textContent = `${n.toLocaleString()} / ${view.max.toLocaleString()} characters`; count.className = n > view.max || n < view.min ? 'sub bad' : 'sub'; };
      ta.addEventListener('input', () => { dirty = true; upd(); });
      const save = el('button', { class: 'btn pri', type: 'button', text: 'Save soul', onclick: async () => {
        st.say('Saving…');
        try { view = await api('/settings/persona', send('PUT', { text: ta.value })); dirty = false; render(); st.say('Saved. Claude uses it from the next message; a Codex or OpenCode thread already running keeps the old text until you start fresh.'); }
        catch (e) { st.say(e.errors?.length ? 'Not saved:' : `Not saved: ${e.message}`, true, e.errors); }
      } });
      const discard = el('button', { class: 'btn', type: 'button', text: 'Discard edits', onclick: () => { if (!dirty || confirm('Discard your unsaved edits?')) { dirty = false; render(); st.say(''); } } });
      const showB = el('button', { class: 'btn', type: 'button', text: 'Show built-in', onclick: () => { builtin.hidden = !builtin.hidden; showB.textContent = builtin.hidden ? 'Show built-in' : 'Hide built-in'; } });
      const useB = el('button', { class: 'btn', type: 'button', text: 'Load built-in into editor', title: 'Replaces what is in the editor with the built-in text (nothing is saved until you save)', onclick: () => { ta.value = view.defaultText.replace(/\n+$/, ''); dirty = true; upd(); st.say('Built-in text loaded. Save to use it, or discard.'); } });
      const reset = el('button', { class: 'btn', type: 'button', text: 'Reset to built-in', onclick: async () => {
        if (!confirm('Throw away your edited soul and go back to the built-in one?')) return;
        st.say('Resetting…');
        try { view = await api('/settings/persona/reset', send('POST')); dirty = false; render(); st.say('Back to the built-in soul.'); } catch (e) { st.say(`Could not reset: ${e.message}`, true); }
      } });
      fill(box,
        el('p', { class: 'sub' }, el('strong', { text: 'Who Neon is when you chat with it.' }), ' Neon\'s chat gets this text at the start of every turn, whichever engine answers: its personality and voice, how it works with you, its tools and the rules it keeps. Job Board cards and coding sessions do not read it.'),
        el('p', { class: 'sub' }, 'Work rules for the coding tools (Claude Code, Codex, OpenCode) go in ', el('button', { class: 'btn', type: 'button', text: 'Instructions', onclick: () => S.open('instructions') }), '. Assistants you run outside Neon read their own instruction files, not either of these.'),
        el('p', { class: 'sub', text: 'It is only words: the gateway enforces secrets, private data and approval cards whatever it says, and Neon cannot edit its own soul. Claude uses a saved change from the next message; a Codex or OpenCode thread already running keeps the old text until you start fresh.' }),
        view.problem ? el('div', { class: 'warnbar', role: 'alert', text: view.problem }) : null,
        ta, el('div', { class: 'roles-actions' }, count, el('span', { class: 'sp' }), el('span', { class: 'chip', text: view.source === 'custom' ? 'your edited soul' : 'built-in soul' })),
        el('div', { class: 'roles-actions' }, save, discard, showB, useB, reset), st.node, builtin);
      upd();
      if (soulSeed) { ta.value = `${ta.value.replace(/\s+$/, '')}\n- ${soulSeed}`; soulSeed = null; dirty = true; upd(); st.say('Added at the end from a proposal. Move it where it belongs (for example under "Rules that do not bend"), then save.'); ta.focus(); ta.scrollTop = ta.scrollHeight; }
    }
    load();
    return { dirty: () => dirty };
  }

  S.register({ id: 'gateway', label: 'Gateway rules', mount: gatewayTab });
  S.register({ id: 'soul', label: 'Soul', mount: soulTab });
})();
