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
    let opts = null, panel = null /* 'about' | 'import' | 'paste' */, imp = null /* the importer's status */, polling = false, busyAdd = false, addNote = null;
    const about = { name: '', role: '', style: '', rules: '', tools: '', people: '', other: '', projects: [{ name: '', about: '' }], fileNow: true };
    const importForm = { source: 'folders', folders: {}, files: [], scopeKind: 'global', scopeName: '', mode: null, originals: false, fileNow: false };
    const paste = { text: '', title: '', scopeKind: 'global', scopeName: '', pick: false, fileNow: false };
    const slugOf = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    const scopeOf = (kind, name) => (kind === 'global' ? 'global' : slugOf(name) ? `${kind}:${slugOf(name)}` : 'global');
    const say = (text, bad = false) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.textContent = text; };

    async function load() {
      if (!host.isConnected) return;
      try { view = await api('/settings/memory'); } catch (e) {
        if (/module is off|\(404\)/.test(e.message)) { // the server says so in its error (api() keeps only the message)
          box.replaceChildren(el('div', { class: 'sub' }, 'The Memory module is switched off. ', el('button', { class: 'btn', type: 'button', text: 'Install it in Add-ons', onclick: () => S.open('addons') })));
        } else {
          box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load memory: ${e.message}` }));
        }
        return;
      }
      if (view.configured === false) { notConnected(view); return; } // switched on, nothing behind it yet: say what is missing (never a trip back to Add-ons)
      try { opts = await api('/settings/memory/options'); } catch { opts = { available: false }; }
      try { if (opts.available) { imp = await api('/settings/memory/import'); if (imp.running) pollImport(); } } catch { /* the panel still works without a status */ }
      render();
    }

    function notConnected(v) {
      box.replaceChildren(
        el('p', { class: 'sub', text: 'The Memory module is on, but Neon is not connected to its vault yet, so there is nothing to review or search.' }),
        el('p', {}, el('span', { class: 'chip warn', text: 'Not connected' }), ' ', el('span', { class: 'sub', text: `Missing: ${(v.missing ?? []).join('; ') || 'its tokens'}.` })),
        el('p', { class: 'sub', text: v.mode === 'external' ? 'It is set to use a vault you already run. The Memory card in Settings > Add-ons takes its two addresses and tokens, or can build a new vault with Neon instead.' : 'The Memory card in Settings > Add-ons builds the vault for you (the memq and qmd containers and the tokens they share) and connects it to Neon, or connects one you already run.' }),
        el('div', { class: 'roles-actions' }, el('button', { class: 'btn pri', type: 'button', text: 'Set up the vault', onclick: () => S.open('addons') }), ' ', el('button', { class: 'btn', type: 'button', text: 'Check again', onclick: load })),
        el('p', { class: 'sub', text: 'To switch Memory off instead, use Settings > Add-ons > Turn off.' }));
    }

    // ---- Add to memory
    const nap = (ms) => new Promise((r) => setTimeout(r, ms));
    async function pollImport() {
      if (polling) return; polling = true;
      try { while (host.isConnected) { imp = await api('/settings/memory/import'); render(); if (!imp.running) break; await nap(2000); } } catch { /* the page may have been closed, or Neon is restarting */ }
      polling = false;
      if (host.isConnected && imp && !imp.running) { try { view = await api('/settings/memory'); opts = await api('/settings/memory/options'); } catch { /* shown as it was */ } render(); }
    }
    const fieldRow = (label, node) => el('label', { class: 'addons-field' }, el('span', { text: label }), node);
    const textarea = (key, rows, ph, store = about) => el('textarea', { rows, placeholder: ph, oninput: (e) => { store[key] = e.target.value; } }, store[key]);
    const check = (text, get, set) => el('label', { class: 'addons-choice' }, el('input', { type: 'checkbox', checked: get(), onchange: (e) => set(e.target.checked) }), el('span', { text }));
    const radio = (name, text, on, set, disabled = false) => el('label', { class: `addons-choice${on ? ' on' : ''}` }, el('input', { type: 'radio', name, checked: on, disabled: disabled ? true : null, onchange: () => set() }), el('span', { text }));
    const result = () => (addNote ? el('p', { class: addNote.bad ? 'warnbar' : 'addons-ok', role: addNote.bad ? 'alert' : 'status', text: addNote.text }) : null);
    const guarded = async (fn) => { if (busyAdd) return; busyAdd = true; addNote = { text: 'Working…' }; render(); try { await fn(); } catch (e) { addNote = { bad: true, text: e.message }; } busyAdd = false; render(); };
    const after = async () => { try { view = await api('/settings/memory'); opts = await api('/settings/memory/options'); } catch { /* keep what is shown */ } };

    async function saveAbout() {
      await guarded(async () => {
        const answers = { ...about, projects: about.projects.filter((p) => p.name.trim() && p.about.trim()) }; delete answers.fileNow;
        const r = await api('/settings/memory/about', send('POST', { answers, autoFile: about.fileNow }));
        const kept = r.made.filter((m) => m.filed).length, waiting = r.made.length - kept;
        addNote = { bad: r.failed.length > 0 && !r.made.length, text: `${kept ? `Filed ${kept} note${kept === 1 ? '' : 's'}${r.made.some((m) => m.replaced) ? ' (answering again replaces what you said before)' : ''}. ` : ''}${waiting ? `${waiting} waiting for your review below. ` : ''}${r.structured ? 'Neon also started the vault with a note on how it is organised. ' : ''}${r.failed.length ? `Not saved: ${r.failed.map((f) => `${f.title} (${f.reason})`).join('; ')}.` : ''}`.trim() };
        view.pending = r.pending; if (view.status) view.status.pending = r.pending.length; opts = { ...opts, structure: r.structure }; await after();
      });
    }
    // Text files are read here; a PDF or Word file cannot be (the browser has no reader for them), so it goes to Neon as base64 and is read there, in a locked-down process.
    const toBase64 = (buf) => { const b = new Uint8Array(buf); let t = ''; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(t); };
    async function readFiles(list) {
      const out = []; let size = 0, skipped = 0;
      for (const f of [...list].slice(0, 300)) {
        const bin = /\.(pdf|docx|png|jpe?g|tiff?)$/i.test(f.name), text = /\.(md|markdown|txt|rst|org|html?)$/i.test(f.name);
        if ((!bin && !text) || f.size > (bin ? 12_000_000 : 1_500_000)) { skipped++; continue; }
        if (size + f.size > 9_000_000) { skipped++; continue; } // base64 is a third bigger, and Neon takes about 12 MB at a time
        size += f.size; out.push(bin ? { name: f.name, data: toBase64(await f.arrayBuffer()) } : { name: f.name, text: await f.text() });
      }
      importForm.files = out; importForm.skipped = skipped; render();
    }
    const readyText = () => {
      const f = importForm.files, bins = f.filter((x) => x.data !== undefined).length, chars = f.reduce((n, x) => n + (x.text?.length ?? 0), 0), parts = [];
      if (chars) parts.push(`${chars < 1024 ? `${chars} characters` : `${Math.round(chars / 1024)} KB`} of text`);
      if (bins) parts.push(`${bins} PDF, Word or picture${bins === 1 ? '' : 's'}`);
      return `${f.length} file${f.length === 1 ? '' : 's'} ready${parts.length ? ` (${parts.join(', ')})` : ''}.${importForm.skipped ? ` ${importForm.skipped} skipped (not a type Neon reads, or too large for one go).` : ''}`;
    };
    async function startImport() {
      await guarded(async () => {
        const mode = importForm.mode ?? (opts.localModel ? 'distill' : 'asis'), body = { mode, autoFile: importForm.fileNow };
        if (importForm.source === 'folders') { body.folders = Object.keys(importForm.folders).filter((k) => importForm.folders[k]); body.keepOriginals = importForm.originals; if (!body.folders.length) throw new Error('Choose at least one folder.'); }
        else { if (!importForm.files.length) throw new Error('Choose some files first.'); body.files = importForm.files; body.scope = scopeOf(importForm.scopeKind, importForm.scopeName); }
        imp = await api('/settings/memory/import', send('POST', body)); addNote = null; pollImport();
      });
    }
    async function pasteNote() {
      await guarded(async () => {
        const r = await api('/settings/memory/paste', send('POST', { text: paste.text, title: paste.title, scope: scopeOf(paste.scopeKind, paste.scopeName), mode: paste.pick ? 'distill' : 'asis', autoFile: paste.fileNow }));
        addNote = { bad: !r.proposed, text: r.proposed ? `${r.filed ? `Filed ${r.filed}` : `${r.proposed} waiting for your review below`}${r.duplicate ? `; ${r.duplicate} already in memory` : ''}${r.skipped ? `; ${r.skipped} skipped (${(r.problems ?? []).join('; ') || 'see the review list'})` : ''}.` : `Nothing was added${r.duplicate ? ': it is already in memory' : r.skipped ? ` (${(r.problems ?? []).join('; ')})` : ''}.` };
        if (r.proposed) { paste.text = ''; paste.title = ''; } view.pending = r.pending; if (view.status) view.status.pending = r.pending.length; opts = { ...opts, structure: r.structure }; await after();
      });
    }
    async function keepAll() {
      const n = view.pending.length; if (!confirm(`Keep all ${n} waiting note${n === 1 ? '' : 's'}? Each becomes part of memory.`)) return;
      await guarded(async () => { const r = await api('/settings/memory/file-all', send('POST')); if (!r.pending.length) imp = { state: 'idle' }; /* the import's "waiting for review" is no longer true */ view.pending = r.pending; if (view.status) view.status.pending = r.pending.length; opts = { ...opts, structure: r.structure }; addNote = { bad: !r.filed && r.failed.length > 0, text: `Kept ${r.filed} note${r.filed === 1 ? '' : 's'}${r.failed.length ? `; ${r.failed.length} could not be kept (${r.failed.slice(0, 3).map((f) => `${f.title}: ${f.reason}`).join('; ')})` : ''}.` }; await after(); });
    }

    const aboutPanel = () => el('div', { class: 'addons-guide' },
      el('p', { class: 'sub', text: 'A few answers become a few well-shaped notes. Skip anything you like. Neon files them under the right scopes, and the first three are loaded into every conversation. Nothing is read by a model: this is just your words, filed. Do not put passwords here.' }),
      fieldRow('What should Neon call you?', el('input', { type: 'text', value: about.name, oninput: (e) => { about.name = e.target.value; } })),
      fieldRow('What do you do?', textarea('role', 2, 'For example: I teach statistics and build small web tools.')),
      fieldRow('How should Neon work with you?', textarea('style', 3, 'Short answers, ask before deleting anything, no emoji...')),
      fieldRow('Anything Neon must always or never do?', textarea('rules', 3, 'Never email students. Always back up before changing a database...')),
      fieldRow('Tools and services you use', textarea('tools', 2, 'Home Assistant, Nextcloud, Railway...')),
      fieldRow('People and places Neon should know about', textarea('people', 2, 'Family, team, where you live and work...')),
      el('h4', { text: 'Projects' }),
      ...about.projects.map((p, i) => el('div', { class: 'addons-step' }, fieldRow('Project name', el('input', { type: 'text', value: p.name, oninput: (e) => { p.name = e.target.value; } })), fieldRow('What it is', el('textarea', { rows: 2, oninput: (e) => { p.about = e.target.value; } }, p.about)))),
      el('div', { class: 'addons-actions' }, el('button', { class: 'btn', type: 'button', text: 'Add another project', disabled: about.projects.length >= 12 ? true : null, onclick: () => { about.projects.push({ name: '', about: '' }); render(); } })),
      fieldRow('Anything else Neon should know?', textarea('other', 2, '')),
      check('File these now (otherwise they wait for your review below)', () => about.fileNow, (v) => { about.fileNow = v; }),
      el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: 'Save to memory', disabled: busyAdd ? true : null, onclick: saveAbout })), result());

    const scopePick = (f) => el('div', { class: 'addons-choices' },
      radio(`sc-${f === importForm ? 'i' : 'p'}`, 'No particular area', f.scopeKind === 'global', () => { f.scopeKind = 'global'; render(); }),
      radio(`sc-${f === importForm ? 'i' : 'p'}`, 'An area of my life or work', f.scopeKind === 'profile', () => { f.scopeKind = 'profile'; render(); }),
      radio(`sc-${f === importForm ? 'i' : 'p'}`, 'One project', f.scopeKind === 'project', () => { f.scopeKind = 'project'; render(); }),
      f.scopeKind !== 'global' ? el('input', { type: 'text', placeholder: f.scopeKind === 'profile' ? 'code, writing, home...' : 'the project\'s name', value: f.scopeName, oninput: (e) => { f.scopeName = e.target.value; } }) : null);

    const importPanel = () => {
      const mode = importForm.mode ?? (opts.localModel ? 'distill' : 'asis'), running = imp?.running;
      const folders = opts.folders ?? [];
      return el('div', { class: 'addons-guide' },
        el('p', { class: 'sub', text: 'Point Neon at notes you already have. It reads Markdown, text, HTML, PDF and Word (.docx) files, sets up the structure from how you kept them (a folder becomes a project), and files what it finds. Secrets are refused, and files in walled folders (secrets, student data) are never read. Scanned PDFs and pictures of text are read with OCR when the OCR container is running.' }),
        el('div', { class: 'addons-choices' }, radio('src', 'Folders in my workspace', importForm.source === 'folders', () => { importForm.source = 'folders'; render(); }), radio('src', 'Files from this computer', importForm.source === 'files', () => { importForm.source = 'files'; render(); })),
        importForm.source === 'folders'
          ? (folders.length ? el('div', { class: 'addons-token' }, ...folders.map((f) => check(`${f.name} (${f.files} file${f.files === 1 ? '' : 's'})`, () => !!importForm.folders[f.name], (v) => { importForm.folders[f.name] = v; })))
            : el('p', { class: 'sub', text: 'No folders with notes were found at the top of your workspace. Put your notes in a folder there, or upload files instead.' }))
          : [el('input', { type: 'file', multiple: true, accept: '.md,.markdown,.txt,.rst,.org,.html,.htm,.pdf,.docx,.png,.jpg,.jpeg,.tif,.tiff', onchange: (e) => readFiles(e.target.files) }),
            el('p', { class: 'sub', text: importForm.files.length || importForm.skipped ? readyText() : 'Up to 300 files, about 9 MB in all.' }),
            el('p', { class: 'sub', text: 'Where do these belong?' }), scopePick(importForm)],
        ocrLine(),
        el('h4', { text: 'How should Neon read them?' }),
        el('div', { class: 'addons-choices' },
          radio('mode', 'Pick out what matters (uses your local model)', mode === 'distill', () => { importForm.mode = 'distill'; render(); }, !opts.localModel),
          radio('mode', 'Keep each file as a note', mode === 'asis', () => { importForm.mode = 'asis'; render(); })),
        !opts.localModel ? el('p', { class: 'sub', text: 'Picking out what matters needs a local model, and none is set up. Your text never goes to a cloud engine.' }) : el('p', { class: 'sub', text: 'Your local model reads the text on this machine, sequentially; a long import takes a while and keeps going if you leave this page.' }),
        importForm.source === 'folders' ? check('Also keep the original files searchable', () => importForm.originals, (v) => { importForm.originals = v; }) : null,
        check('File the notes right away (otherwise they wait for your review below)', () => importForm.fileNow, (v) => { importForm.fileNow = v; }),
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: running ? 'Importing…' : 'Start importing', disabled: running || busyAdd ? true : null, onclick: startImport })),
        importStatus(), result());
    };
    // Whether scans and pictures can be read here, in words: it needs the OCR container (part of the bundled Memory).
    const ocrLine = () => (opts.ocr?.available
      ? el('p', { class: 'sub', text: `Scanned PDFs and pictures (PNG, JPG, TIFF) are read with OCR (${opts.ocr.languages ?? 'eng'}). It takes a few seconds a page and can make mistakes, so anything that matters is worth checking.` })
      : el('p', { class: 'sub', text: 'Scanned PDFs and pictures of text cannot be read here: the OCR container is not running. It comes with the bundled Memory (Settings > Add-ons > Memory > Run Memory with Neon).' }));
    const importStatus = () => {
      if (!imp || imp.state === 'idle') return null;
      const c = imp.notes ?? {}, bar = imp.total ? Math.round((imp.done / imp.total) * 100) : 0;
      return el('div', { class: 'addons-signin', role: 'status' },
        imp.running ? [el('p', { class: 'sub', text: `Reading ${imp.current ?? '…'} (${imp.done} of ${imp.total}) · ${c.proposed ?? 0} note${c.proposed === 1 ? '' : 's'} so far` }), el('progress', { max: 100, value: bar }),
          el('div', { class: 'addons-actions' }, el('button', { class: 'btn', type: 'button', text: 'Stop', onclick: async () => { try { imp = await api('/settings/memory/import/cancel', send('POST')); } catch { /* it finishes on its own */ } render(); } }))]
          : [el('p', { class: imp.state === 'failed' ? 'warnbar' : 'addons-ok', role: imp.state === 'failed' ? 'alert' : 'status', text: imp.message ? `${imp.message} ${imp.summary ?? ''}`.trim() : imp.summary ?? '' }),
            imp.originals ? el('p', { class: 'sub', text: 'The original files are being made searchable too.' }) : null,
            (imp.problems ?? []).length ? el('details', {}, el('summary', { text: `${imp.problems.length} thing${imp.problems.length === 1 ? '' : 's'} to know` }), el('ul', {}, imp.problems.map((t) => el('li', { text: t })))) : null]);
    };

    const pastePanel = () => el('div', { class: 'addons-guide' },
      el('p', { class: 'sub', text: 'Paste something Neon should remember: a procedure, a decision, notes from a meeting. Do not paste passwords or keys.' }),
      fieldRow('Title (optional)', el('input', { type: 'text', value: paste.title, oninput: (e) => { paste.title = e.target.value; } })),
      fieldRow('The text', el('textarea', { rows: 6, oninput: (e) => { paste.text = e.target.value; } }, paste.text)),
      el('p', { class: 'sub', text: 'Where does it belong?' }), scopePick(paste),
      opts.localModel ? check('Let Neon pick out what matters (your local model reads it)', () => paste.pick, (v) => { paste.pick = v; }) : null,
      check('File it right away (otherwise it waits for your review below)', () => paste.fileNow, (v) => { paste.fileNow = v; }),
      el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: 'Add to memory', disabled: busyAdd ? true : null, onclick: pasteNote })), result());

    function addSection() {
      if (!opts?.available) return el('p', { class: 'sub', text: 'Adding to memory is not available here yet: it needs the vault and its tools connected.' });
      const open = (name) => () => { panel = panel === name ? null : name; addNote = null; render(); };
      const st = opts.structure;
      return el('div', {},
        el('p', { class: 'sub', text: 'Most people do not have their notes in the shape Neon needs. Tell Neon about yourself or point it at notes you already have, and Neon sets up the structure (scopes, kinds, the few facts every conversation needs) and files them. It uses your local model, never a cloud engine.' }),
        st ? el('p', { class: 'sub', text: st.total ? `In memory now: ${st.total} note${st.total === 1 ? '' : 's'} · ${st.scopes.slice(0, 8).map((x) => `${x.name} ${x.count}`).join(' · ')}${st.alwaysLoaded ? ` · ${st.alwaysLoaded} always loaded` : ''}` : 'Memory is empty so far.' }) : null,
        el('div', { class: 'addons-actions' },
          el('button', { class: panel === 'about' ? 'btn pri' : 'btn', type: 'button', text: 'Tell Neon about you', onclick: open('about') }),
          el('button', { class: panel === 'import' ? 'btn pri' : 'btn', type: 'button', text: 'Import notes', onclick: open('import') }),
          el('button', { class: panel === 'paste' ? 'btn pri' : 'btn', type: 'button', text: 'Paste a note', onclick: open('paste') })),
        panel === 'about' ? aboutPanel() : panel === 'import' ? importPanel() : panel === 'paste' ? pastePanel() : (imp && imp.state !== 'idle' ? importStatus() : null),
        panel ? null : result());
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
        el('h3', { text: 'Add to memory' }), addSection(),
        el('h3', { text: 'Waiting for review' }),
        view.pending.length > 1 ? el('div', { class: 'roles-actions' }, el('button', { class: 'btn', type: 'button', text: `Keep all ${view.pending.length}`, disabled: busyAdd ? true : null, onclick: keepAll })) : null,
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
