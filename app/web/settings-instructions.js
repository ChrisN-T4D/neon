'use strict';
// Settings > Instructions. Edit the system prompt sent to every assistant.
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

  function instructionsTab(host) {
    const box = el('div', { class: 'roles' }), status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    host.replaceChildren(box);
    let view = null, dirty = false, savedText = '';
    const say = (text, bad = false) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.textContent = text; };

    async function load() {
      if (!host.isConnected) return;
      try { view = await api('/settings/instructions'); } catch (e) {
        box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load instructions: ${e.message}` }));
        return;
      }
      savedText = view.text;
      dirty = false;
      render();
    }

    async function save() {
      if (!dirty) return;
      say('Saving…');
      try {
        view = await api('/settings/instructions', send('PUT', { text: savedText, memorySection: view.memorySection }));
        dirty = false;
        render();
        say('Saved. Every assistant gets these from its next session.');
      } catch (e) { say(`Could not save: ${e.message}`, true); }
    }

    async function reset() {
      if (!confirm('Replace your instructions with the default text? Your version is kept as a backup file.')) return;
      say('Resetting…');
      try {
        view = await api('/settings/instructions/reset', send('POST'));
        savedText = view.text;
        dirty = false;
        render();
        say('Reset to the default text.');
      } catch (e) { say(`Could not reset: ${e.message}`, true); }
    }

    function render() {
      const over = savedText.length > view.maxChars;
      const sourceLine = view.source === 'saved'
        ? `Your version, saved ${when(view.savedAt)}`
        : 'The default text (not changed yet)';

      const counter = el('div', { class: 'sub' }, `${savedText.length} / ${view.maxChars} characters`);
      if (over) counter.classList.add('bad');

      const saveBtn = el('button', { class: 'btn pri', type: 'button', text: 'Save', disabled: !dirty || over, onclick: save });
      const resetBtn = el('button', { class: 'btn', type: 'button', text: 'Back to the default', onclick: reset });

      const preview = el('details', {},
        el('summary', { text: 'What every assistant receives' }),
        el('pre', { class: 'pair-cmd', text: view.composed }));

      let memoryBlock = null;
      if (view.hasMemory) {
        const cb = el('input', { type: 'checkbox', checked: view.memorySection, onchange: (e) => { view.memorySection = e.target.checked; dirty = true; saveBtn.disabled = over; } });
        const memLabel = el('label', {}, cb, ' Add the notes from memory marked "always loaded"');
        let snapLine = '';
        if (view.lastSnapshot) {
          if (view.lastSnapshot.error) snapLine = `Memory could not be read last time: ${view.lastSnapshot.error}`;
          else snapLine = `From memory: ${view.lastSnapshot.chars} characters, read ${when(view.lastSnapshot.at)}`;
        }
        memoryBlock = [memLabel, snapLine ? el('div', { class: 'sub', text: snapLine }) : null];
      }

      fill(box,
        el('p', { class: 'sub' }, el('strong', { text: 'Work rules for the coding tools.' }), ' Claude Code, Codex and OpenCode get these in every Neon container: in chat turns, Job Board cards and coding sessions. Put how to work here (conventions, memory, testing), not personality.'),
        el('p', { class: 'sub' }, 'Who Neon is and how it talks to you goes in ', el('button', { class: 'btn', type: 'button', text: 'Soul', onclick: () => S.open('soul') }), '. Assistants you run outside Neon read their own instruction files, not these. Keep these short: they are sent with every request.'),
        el('p', { class: 'sub', text: sourceLine }),
        el('textarea', { class: 'roles-in instr-text', rows: 22, spellcheck: 'false', 'aria-label': 'Instructions', text: savedText, oninput: (e) => {
          savedText = e.target.value;
          dirty = true;
          counter.textContent = `${savedText.length} / ${view.maxChars} characters`;
          counter.classList.toggle('bad', savedText.length > view.maxChars);
          saveBtn.disabled = savedText.length > view.maxChars;
        }}),
        counter,
        memoryBlock, // null when the memory module is off (fill drops it)
        el('div', { class: 'roles-actions' }, saveBtn, ' ', resetBtn, ' ', preview),
        status);
    }
    load();
    return { dirty: () => dirty };
  }

  S.register({ id: 'instructions', label: 'Instructions', mount: instructionsTab });
})();
