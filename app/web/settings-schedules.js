'use strict';
// Settings > Schedules: everything on Neon's clock (housekeeping tasks, watches, scheduled questions). Run now, pause, edit, add.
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

  function schedulesTab(host) {
    const box = el('div', { class: 'roles' }), status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    host.replaceChildren(box);
    let view = null, editing = null, adding = 'http', historyOpen = {};
    const say = (text, bad = false) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.textContent = text; };

    async function load() {
      if (!host.isConnected) return;
      try { view = await api('/settings/jobs'); } catch (e) {
        if (/schedule is off|\(404\)/.test(e.message)) {
          box.replaceChildren(el('div', { class: 'sub', text: 'The schedule is off.' }));
        } else {
          box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load schedules: ${e.message}` }));
        }
        return;
      }
      render();
    }

    function kindOf(id) { return view.kinds.find((k) => k.id === id); }

    function scheduleCell(j) {
      if (j.runAt) return el('span', { text: `once at ${when(j.runAt)}` });
      if (j.cron) return j.cronText ? el('span', { text: j.cronText, title: j.cron }) : el('code', { text: j.cron });
      if (j.everyMin) return el('span', { text: `every ${j.everyMin} min` });
      return el('span', { text: '—' });
    }

    function lastCell(j) {
      if (j.running) return el('span', { text: 'running…' });
      if (!j.lastRun) return el('span', { text: 'never' });
      const word = j.status === 'ok' ? 'ok' : j.status === 'failing' ? 'failing' : j.status === 'warn' ? 'warning' : 'new';
      const cell = el('span', {}, word);
      if (j.lastDetail) cell.append(el('div', { class: 'sub', text: j.lastDetail }));
      cell.append(el('div', { class: 'sub', text: when(j.lastRun) }));
      return cell;
    }

    function nextCell(j) {
      if (j.paused) return el('span', { text: 'paused' });
      if (j.status === 'off') return el('span', { text: '—' });
      return el('span', { text: j.next ? when(j.next) : '—' });
    }

    function jobRow(j) {
      const k = kindOf(j.kind);
      const name = el('div', {}, el('strong', { text: j.name }));
      if (k && k.label !== j.name) name.append(el('div', { class: 'sub', text: k.label }));
      if (k && k.group === 'task' && editing !== j.id) name.title = k.about;
      if (j.status === 'off' && k && k.needs) name.append(el('div', { class: 'sub', text: `off: needs ${k.needs}` }));

      const runBtn = el('button', { class: 'btn', type: 'button', text: 'Run now', disabled: j.running || j.status === 'off', onclick: () => runJob(j.id) });
      const pauseBtn = el('button', { class: 'btn', type: 'button', text: j.paused ? 'Resume' : 'Pause', onclick: () => togglePause(j.id, !j.paused) });
      const editBtn = el('button', { class: 'btn', type: 'button', text: 'Edit', onclick: () => { editing = j.id; render(); } });
      const removeBtn = j.builtin ? null : el('button', { class: 'btn', type: 'button', text: 'Remove', onclick: () => { if (confirm(`Remove ${j.name}?`)) removeJob(j.id); } });
      const histBtn = el('button', { class: 'btn', type: 'button', text: 'History', onclick: () => { historyOpen[j.id] = !historyOpen[j.id]; render(); } });

      return [
        el('tr', {},
          el('td', {}, name),
          el('td', {}, scheduleCell(j)),
          el('td', { class: j.status === 'failing' ? 'bad' : null }, lastCell(j)),
          el('td', {}, nextCell(j)),
          el('td', {}, runBtn, ' ', pauseBtn, ' ', editBtn, ' ', removeBtn, ' ', histBtn)),
        historyOpen[j.id] ? el('tr', {}, el('td', { colspan: 5 }, el('pre', { class: 'pair-cmd', text: (j.history || []).map((h) => `${when(h.at)}  ${h.ok ? 'ok' : 'failed'}  ${h.detail || ''}`).join('\n') || 'No runs yet.' }))) : null,
        editing === j.id ? el('tr', {}, el('td', { colspan: 5 }, jobForm(j, k, (body) => saveJob(j.id, body), () => { editing = null; render(); }))) : null
      ];
    }

    function section(title, jobs, always = false) {
      if (!jobs.length && !always) return null;
      if (!jobs.length) return [el('h3', { text: title }), el('p', { class: 'sub', text: 'Nothing here.' })];
      return [
        el('h3', { text: title }),
        el('div', { class: 'tw' }, el('table', { class: 'roles-table' },
          el('thead', {}, el('tr', {}, ['Job', 'Schedule', 'Last result', 'Next', ''].map((h) => el('th', { text: h })))),
          el('tbody', {}, jobs.flatMap(jobRow))))
      ];
    }

    // One form for adding and editing. Values are read from the inputs when it is submitted.
    function jobForm(j, k, onSubmit, onCancel) {
      const group = k ? k.group : 'watch', isTask = group === 'task';
      const name = el('input', { type: 'text', value: j.name || '', placeholder: k ? k.label : 'Job name', maxlength: 60 });
      const sched = j.cron || j.everyMin ? j : (k && k.schedule) || { cron: '0 7 * * *' };
      const mode = el('select', {}, el('option', { value: 'cron', text: 'At times (cron)', selected: !!sched.cron }), el('option', { value: 'every', text: 'Every N minutes', selected: !sched.cron }));
      const cron = el('input', { type: 'text', value: sched.cron || '', placeholder: '0 7 * * 1-5' });
      const every = el('input', { type: 'number', min: 1, max: 10080, value: sched.everyMin || 15 });
      const showMode = () => { cron.hidden = mode.value !== 'cron'; every.hidden = mode.value === 'cron'; };
      mode.onchange = showMode; showMode();
      const target = isTask ? null : group === 'ask' ? el('textarea', { rows: 3, text: j.target || '', maxlength: 2000 }) : el('input', { type: 'text', value: j.target || '', placeholder: k && k.target ? k.target : '' });
      const inputs = {};
      const fields = isTask ? (k.settings || []).map((f) => {
        const cur = j.settings && j.settings[f.key] != null ? j.settings[f.key] : f.default;
        const input = f.type === 'boolean' ? el('input', { type: 'checkbox', checked: !!cur })
          : f.type === 'list' ? el('textarea', { rows: 3, text: Array.isArray(cur) ? cur.join('\n') : cur || '' })
          : el('input', { type: f.type === 'number' ? 'number' : 'text', value: cur ?? '', min: f.min, max: f.max });
        inputs[f.key] = [f, input];
        return el('div', {}, el('label', { text: f.label }), ' ', input, f.help ? el('div', { class: 'sub', text: f.help }) : null);
      }) : [];
      const submit = () => {
        const body = { name: name.value.trim() || (k ? k.label : '') };
        if (mode.value === 'cron') body.cron = cron.value.trim(); else body.everyMin = Number(every.value);
        if (target) body.target = target.value.trim();
        if (isTask) { body.settings = {}; for (const [key, [f, input]] of Object.entries(inputs)) body.settings[key] = f.type === 'boolean' ? input.checked : f.type === 'number' ? Number(input.value) : input.value; }
        onSubmit(body);
      };
      return el('div', { class: 'job-form' },
        el('div', {}, el('label', { text: 'Name' }), ' ', name),
        el('div', {}, el('label', { text: 'Schedule' }), ' ', mode, ' ', cron, every, el('div', { class: 'sub', text: 'Times: minute hour day month weekday, e.g. 0 7 * * 1-5 is 7:00 on weekdays.' })),
        target ? el('div', {}, el('label', { text: group === 'ask' ? 'Question' : `Target (${k ? k.target : ''})` }), ' ', target) : null,
        ...fields,
        el('div', { class: 'roles-actions' }, el('button', { class: 'btn pri', type: 'button', text: j.id ? 'Save' : 'Add', onclick: submit }), onCancel ? el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: onCancel }) : null));
    }

    function addSection() {
      const kinds = view.kinds.filter((k) => k.group !== 'task' || (k.available && !k.builtin));
      const pick = el('select', {}, kinds.map((k) => el('option', { value: k.id, text: k.label, selected: k.id === adding })));
      const formBox = el('div');
      const show = () => { adding = pick.value; const k = kindOf(adding); fill(formBox, el('div', { class: 'sub', text: k ? k.about : '' }), jobForm({}, k, (body) => addJob({ ...body, kind: adding }), null)); };
      pick.onchange = show; show();
      return [el('h3', { text: 'Add a job' }), el('div', {}, pick), formBox];
    }

    function render() {
      if (!view) return;
      const tasks = view.jobs.filter((j) => { const k = kindOf(j.kind); return k && k.group === 'task'; });
      const watches = view.jobs.filter((j) => ['http', 'tcp', 'device'].includes(j.kind));
      const asks = view.jobs.filter((j) => j.kind === 'ask');

      const parts = [
        el('p', { class: 'sub', text: 'Everything Neon does on a clock: its own housekeeping, your watches, and scheduled questions. Times are in your time zone.' }),
        section('Housekeeping', tasks, true),
        section('Watches', watches),
        section('Scheduled questions', asks)
      ];

      parts.push(...addSection());
      parts.push(status);
      fill(box, ...parts);
    }

    async function runJob(id) {
      say('Running…');
      const mine = view.jobs.find((x) => x.id === id); if (mine) { mine.running = true; render(); } // shown at once; the server's answer replaces it
      try {
        const r = await api(`/settings/jobs/${encodeURIComponent(id)}/run`, send('POST'));
        view.jobs = r.jobs;
        if (!r.finished) {
          say('Still running… (this page refreshes when it is done)');
          render(); const again = () => setTimeout(async () => { await load(); if (view && view.jobs.some((x) => x.id === id && x.running)) again(); else say('Finished.'); }, 5000); again();
        } else {
          const j = r.jobs.find((x) => x.id === id); say(j ? `${j.name}: ${j.status === 'ok' ? 'done' : j.status}${j.lastDetail ? ` (${j.lastDetail})` : ''}` : 'Done.', j && j.status !== 'ok');
          render();
        }
      } catch (e) { if (mine) mine.running = false; render(); say(`Could not run: ${e.message}`, true); }
    }

    async function togglePause(id, paused) {
      say(paused ? 'Pausing…' : 'Resuming…');
      try {
        const r = await api(`/settings/jobs/${encodeURIComponent(id)}/pause`, send('POST', { paused }));
        view.jobs = r.jobs;
        render();
        say(paused ? 'Paused.' : 'Resumed.');
      } catch (e) { say(`Could not ${paused ? 'pause' : 'resume'}: ${e.message}`, true); }
    }

    async function saveJob(id, body) {
      say('Saving…');
      try {
        const r = await api(`/settings/jobs/${encodeURIComponent(id)}`, send('PUT', body));
        view.jobs = r.jobs;
        editing = null;
        render();
        say('Saved.');
      } catch (e) { say(`Could not save: ${e.message}`, true); }
    }

    async function removeJob(id) {
      say('Removing…');
      try {
        const r = await api(`/settings/jobs/${encodeURIComponent(id)}`, send('DELETE'));
        view.jobs = r.jobs;
        render();
        say('Removed.');
      } catch (e) { say(`Could not remove: ${e.message}`, true); }
    }

    async function addJob(body) {
      say('Adding…');
      try {
        const r = await api('/settings/jobs', send('POST', body));
        view.jobs = r.jobs;
        render();
        say('Added.');
      } catch (e) { say(`Could not add: ${e.message}`, true); }
    }

    load();
    const timer = setInterval(() => { if (!host.isConnected) { clearInterval(timer); return; } if (!editing) load(); }, 30000);
    return { dirty: () => !!editing };
  }

  S.register({ id: 'schedules', label: 'Schedules', mount: schedulesTab });
})();
