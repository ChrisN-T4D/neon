'use strict';
// Admin elevation: the Admin button in the header. the user lifts some of the gateway's walls for a fixed time (gateway/elevation.mjs decides what each scope lifts and
// what is never lifted); this page only asks the shell to start or end it, and shows how long is left. The routes refuse every assistant token, so this button is
// the one place besides an approval card where a grant can start. Text is always set with textContent.
(() => {
  const who = document.getElementById('who'), top = who && who.parentElement;
  if (!top || window.neonElevation) return;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : String(v)); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const api = async (method, body) => {
    const r = await fetch('/elevation', { method, credentials: 'same-origin', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || `failed (${r.status})`); e.status = r.status; throw e; }
    return j;
  };
  const btn = el('button', { class: 'btn elev-btn', type: 'button', id: 'elev-btn', title: 'Admin elevation: lift some walls for a few minutes', text: 'Admin' });
  who.before(btn);

  let st = null, dlg = null, note = '', scope = 'code', minutes = null, reason = '', codeVal = ''; // codeVal: the admin code while it is being typed; cleared the moment it is sent
  const remaining = () => (st && st.active ? Date.parse(st.until) - Date.now() : 0);
  const left = (ms) => { const m = Math.max(1, Math.ceil(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const titleOf = (id) => (st?.scopeInfo?.find((s) => s.id === id)?.title ?? id);
  function paint() {
    const on = !!(st && st.active && remaining() > 0);
    btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.textContent = on ? `Admin · ${left(remaining())}` : 'Admin';
    btn.title = on ? `Admin elevation is on until ${clock(st.until)}` : 'Admin elevation: lift some walls for a few minutes';
  }
  const sig = (s) => (s ? `${s.active}|${s.until}|${s.scopes}` : '');
  async function refresh() {
    const before = sig(st);
    try { st = await api('GET'); btn.hidden = false; }
    catch (e) { if (e.status === 403 || e.status === 404) btn.hidden = true; return; }
    paint(); if (dlg && dlg.open && sig(st) !== before) render(); // only when the grant changed, so typing in the dialog is not interrupted
  }
  async function act(method, body) {
    note = '';
    try { st = await api(method, body); } catch (e) { note = e.message; }
    paint(); render();
  }
  // With an admin code set (gateway/admin-code.mjs) the shell refuses a grant without it; the code goes only to this one route and is never kept.
  function submit() { const b = { scopes: [scope], minutes, reason: reason.trim(), ...(st && st.codeRequired ? { code: codeVal } : {}) }; codeVal = ''; return act('POST', b); }
  function render() {
    if (!dlg || !st) return;
    minutes = minutes ?? st.defaultMinutes;
    const on = st.active && remaining() > 0;
    dlg.replaceChildren(el('div', { class: 'elev' },
      el('h2', { id: 'elev-title', text: 'Admin elevation' }),
      on ? el('div', { class: 'on-box', role: 'status' },
        el('b', { text: `On until ${clock(st.until)} (${left(remaining())} left)` }), el('br'),
        `${st.scopes.map(titleOf).join(' + ')}. Granted by ${st.by} (${st.via}).${st.reason ? ` Reason: ${st.reason}` : ''}`)
        : el('p', { class: 'fine', text: 'Off. Neon works inside the normal walls. Turn this on for a fixed time when it needs to read or edit something the walls hide; it ends by itself.' }),
      ...st.scopeInfo.map((s) => el('label', { class: 'opt' }, el('input', { type: 'radio', name: 'elev-scope', value: s.id, ...(scope === s.id ? { checked: true } : {}), onchange: () => { scope = s.id; } }), el('div', {}, el('b', { text: s.title }), el('span', { text: s.say })))),
      st.codeRequired ? el('div', { class: 'row' }, el('label', { text: 'Code ' }), (() => { const i = el('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Admin authorization code', placeholder: st.code && st.code.locked ? `Locked for ${left(st.code.retryInSec * 1000)}` : 'Your authorization code', value: codeVal, oninput: () => { codeVal = i.value; }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } } }); return i; })()) : null,
      el('div', { class: 'row' },
        el('label', { text: 'For ' }), (() => { const sel = el('select', { 'aria-label': 'Minutes', onchange: () => { minutes = Number(sel.value); } }, ...st.minuteChoices.map((m) => el('option', { value: m, text: `${m} minutes`, ...(m === minutes ? { selected: true } : {}) }))); return sel; })(),
        (() => { const i = el('input', { type: 'text', maxlength: 300, placeholder: 'What it is for (shown in the log)', 'aria-label': 'Reason', value: reason, oninput: () => { reason = i.value; } }); return i; })()),
      el('p', { class: 'fine', text: st.floor }),
      st.codeRequired ? el('p', { class: 'fine', text: 'You can also type /authorize [minutes=30] [scope=code|secrets] <your code> in the Neon chat. The shell keeps that line from every assistant, the transcript and the archive.' }) : null,
      el('p', { class: 'fine', text: 'Every tool call made while this is on is marked "elevated" in the audit log. Token-looking values in what Neon reads stay masked.' }),
      note ? el('p', { class: 'err', role: 'alert', text: note }) : null,
      el('div', { class: 'row' },
        el('button', { class: 'btn pri', type: 'button', text: on ? 'Replace with this' : 'Turn on', onclick: submit }),
        on ? el('button', { class: 'btn', type: 'button', text: 'End now', onclick: () => act('DELETE') }) : null,
        el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => dlg.close() }))));
  }
  function open() {
    if (!dlg) { dlg = el('dialog', { id: 'elev-dialog', 'aria-labelledby': 'elev-title' }); document.body.append(dlg); dlg.addEventListener('close', () => { note = ''; }); }
    note = ''; if (!dlg.open) dlg.showModal();
    render(); refresh().then(render); // draw what is already known at once, then the fresh status
  }
  btn.addEventListener('click', open);
  window.neonElevation = { open, refresh };
  refresh();
  setInterval(refresh, 10000);
  setInterval(paint, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
