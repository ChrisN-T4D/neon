'use strict';
// Home > Lab card. The state of the lab on one card: devices, watches (with an add-a-watch form), model slots, CLI quota meters, add-ons.
// Collapsed it is one line (devices up/down, watches fine/failing, slots busy/idle, quota meters); opened it shows everything.
//
// Every section is read and drawn on its own. A section whose data is missing says "not reported"; one whose source failed (a Home problem for
// it, or data of the wrong shape, or a draw error) says "unavailable"; neither ever blanks the card or the other sections.
//
// Classic script, no DOM of its own: the page hands in its element factory and helpers (see render), so tests can run it against a tiny fake DOM.
// Exposed as window.NEON_LAB = { model, summary, attention, render }.
(function () {
  const WATCH_KINDS = ['http', 'tcp', 'device'];
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const text = (v, n = 200) => String(v ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, n);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  // ---- data -> view model. Pure: no DOM, never throws for odd input (a section that cannot be read comes back state 'unavailable').

  // state: 'ok' | 'not reported' (the feed has no such field) | 'unavailable' (the source failed, or sent something unreadable).
  // A Home problem for the source only means "unavailable" when there is nothing usable from it (a quota feed can carry a note and still have CLIs).
  function gate(h, key, isShape, hasData) {
    const problems = Array.isArray(h && h.problems) ? h.problems.filter((p) => p && p.source === key) : [];
    const v = h ? h[key] : undefined;
    if (v === undefined || v === null) return problems.length ? { state: 'unavailable', note: text(problems[0].error, 160) } : { state: 'not reported' };
    if (!isShape(v)) return { state: 'unavailable', note: 'unexpected data' };
    if (problems.length && !hasData(v)) return { state: 'unavailable', note: text(problems[0].error, 160) };
    return { state: 'ok', note: problems.length ? text(problems[0].error, 160) : null };
  }

  const deviceStatus = (s) => (/^(up|ok|online|connected)$/i.test(String(s)) ? 'up' : /^(down|offline|failing|disconnected|not answering)$/i.test(String(s)) ? 'down' : 'unknown');

  function devicesModel(h) {
    const g = gate(h, 'devices', Array.isArray, (v) => v.length > 0);
    const out = { ...g, rows: [], counts: { up: 0, down: 0, unknown: 0 } };
    if (g.state !== 'ok') return out;
    for (const d of h.devices) {
      if (!isObj(d) || !text(d.id, 60)) continue;
      const status = deviceStatus(d.status), paired = d.paired === true || d.via === 'node';
      let engines = null; // null = not a paired PC (the line is not drawn)
      if (paired) {
        // A PC that is not connected tells us nothing about its engines: unknown, never "none". Likewise a PC that never reported them.
        if (status !== 'up') engines = { state: 'unknown' };
        else if (!Array.isArray(d.engines)) engines = { state: 'not reported' };
        else if (!d.engines.length) engines = { state: 'none reported' };
        else engines = { state: 'ok', list: d.engines.filter(isObj).map((e) => ({ engine: text(e.engine, 40), available: e.state !== 'unavailable', models: (Array.isArray(e.models) ? e.models : []).filter(isObj).map((m) => text(m.id, 80)).filter(Boolean) })) };
      }
      out.rows.push({
        id: text(d.id, 60), status, paired, via: text(d.via, 10) || null, platform: text(d.platform, 30) || null, detail: text(d.detail, 120) || null,
        connection: paired ? (d.connection === 'connected' || d.connection === 'disconnected' ? d.connection : status === 'up' ? 'connected' : status === 'down' ? 'disconnected' : 'unknown') : null,
        lastSeen: text(d.lastSeen, 40) || null, offers: Array.isArray(d.offers) ? d.offers.map((o) => text(o, 30)).filter(Boolean) : null, engines,
        // only what the node itself reported; online/offline is never turned into a tray state
        tray: d.tray === 'running' ? 'running' : d.tray === 'stopped' ? 'not running' : null,
      });
      out.counts[status]++;
    }
    return out;
  }

  const watchStatus = (s) => (s === 'ok' ? 'fine' : s === 'failing' ? 'failing' : s === 'paused' ? 'paused' : 'pending');

  function watchesModel(h) {
    const g = gate(h, 'watches', Array.isArray, (v) => v.length > 0);
    const out = { ...g, rows: [], counts: { fine: 0, failing: 0, paused: 0, pending: 0 } };
    if (g.state !== 'ok') return out;
    for (const w of h.watches) {
      if (!isObj(w) || !WATCH_KINDS.includes(w.kind) || !text(w.id, 40)) continue; // watches only: ask jobs and housekeeping are not watches
      const status = watchStatus(w.status);
      out.rows.push({ id: text(w.id, 40), name: text(w.name, 80) || text(w.id, 40), kind: w.kind, target: text(w.target, 200) || null, status, paused: status === 'paused' || w.paused === true, builtin: w.builtin === true, detail: text(w.detail, 160) || null, lastRun: text(w.lastRun, 40) || null });
      out.counts[status]++;
    }
    return out;
  }

  const SLOT_DOWN = /unavailable|offline|not answering/i;
  // in use / idle / unavailable (the thing that serves it is gone or silent) / unknown (we cannot tell)
  const slotState = (s) => (s.state === 'running' ? 'in use' : s.state === 'idle' ? 'idle' : SLOT_DOWN.test(String(s.phase ?? '')) ? 'unavailable' : 'unknown');

  function slotsModel(h) {
    const g = gate(h, 'slots', Array.isArray, (v) => v.length > 0);
    const out = { ...g, rows: [], counts: { busy: 0, idle: 0, unavailable: 0, unknown: 0 }, waiting: 0 };
    if (g.state !== 'ok') return out;
    for (const s of h.slots) {
      if (!isObj(s) || !text(s.id, 160)) continue;
      const state = slotState(s), known = state === 'in use' || state === 'idle';
      const v = isObj(s.vram) && num(s.vram.usedMiB) !== null && num(s.vram.totalMiB) > 0 ? { usedMiB: s.vram.usedMiB, totalMiB: s.vram.totalMiB, name: text(s.vram.name, 60) || null } : null;
      // counts are only meaningful when the state is known; an unknown slot carries zeros that must not read as "idle with an empty queue"
      const waiting = known ? num(s.waiting) ?? 0 : null;
      out.rows.push({ id: text(s.id, 160), label: text(s.label, 100) || text(s.model, 100) || text(s.id, 160), where: text(s.node || s.host, 60) || null, state, phase: text(s.phase, 60) || null, running: known ? num(s.running) ?? 0 : null, capacity: num(s.capacity), waiting, vram: v, checkedAt: text(s.checkedAt, 40) || null });
      out.counts[state === 'in use' ? 'busy' : state]++;
      out.waiting += waiting ?? 0;
    }
    return out;
  }

  function quotasModel(h) {
    const g = gate(h, 'quotas', (v) => isObj(v) && Array.isArray(v.clis), (v) => v.clis.length > 0);
    const out = { ...g, clis: [], windows: [] };
    if (g.state !== 'ok') return out;
    for (const c of h.quotas.clis) {
      if (!isObj(c)) continue;
      const label = text(c.label || c.id, 40) || 'CLI';
      const windows = (Array.isArray(c.windows) ? c.windows : []).filter(isObj).map((w) => ({ label: text(w.label, 30), percent: num(w.percent), raw: w }));
      out.clis.push({ label, plan: text(c.plan, 40) || null, note: text(c.note, 160) || null, windows, installs: Array.isArray(c.installs) ? c.installs.filter(isObj) : [] });
      for (const w of windows) out.windows.push({ name: `${label} ${w.label}`.trim(), percent: w.percent });
    }
    return out;
  }

  function addonsModel(h) {
    const g = gate(h, 'addons', Array.isArray, (v) => v.length > 0);
    return { ...g, rows: g.state === 'ok' ? h.addons.filter((a) => isObj(a) && text(a.label, 40)).map((a) => ({ label: text(a.label, 40), on: a.on === true, note: text(a.note, 160) })) : [] };
  }

  // One section failing to build never reaches the others.
  const safely = (fn, empty) => { try { return fn(); } catch (e) { return { ...empty, state: 'unavailable', note: 'could not be read' }; } };
  function model(h) {
    return {
      devices: safely(() => devicesModel(h), { rows: [], counts: { up: 0, down: 0, unknown: 0 } }),
      watches: safely(() => watchesModel(h), { rows: [], counts: { fine: 0, failing: 0, paused: 0, pending: 0 } }),
      slots: safely(() => slotsModel(h), { rows: [], counts: { busy: 0, idle: 0, unavailable: 0, unknown: 0 }, waiting: 0 }),
      quotas: safely(() => quotasModel(h), { clis: [], windows: [] }),
      addons: safely(() => addonsModel(h), { rows: [] }),
    };
  }

  // The one-line state: [{ key, label, text, tone }] (tone: ok | warn | na); the quota segment carries meters instead of text.
  function summary(m) {
    const gone = (s) => (s.state === 'not reported' ? 'not reported' : 'unavailable');
    const segs = [];
    const d = m.devices;
    segs.push(d.state !== 'ok' ? { key: 'devices', label: 'Devices', text: gone(d), tone: 'na' }
      : !d.rows.length ? { key: 'devices', label: 'Devices', text: 'none', tone: 'na' }
        : { key: 'devices', label: 'Devices', text: [`${d.counts.up} up`, d.counts.down ? `${d.counts.down} down` : '', d.counts.unknown ? `${d.counts.unknown} unknown` : ''].filter(Boolean).join(', '), tone: d.counts.down || d.counts.unknown ? 'warn' : 'ok' });
    const w = m.watches;
    segs.push(w.state !== 'ok' ? { key: 'watches', label: 'Watches', text: gone(w), tone: 'na' }
      : !w.rows.length ? { key: 'watches', label: 'Watches', text: 'none', tone: 'na' }
        : { key: 'watches', label: 'Watches', text: [`${w.counts.fine} fine`, w.counts.failing ? `${w.counts.failing} failing` : '', w.counts.paused ? `${w.counts.paused} paused` : '', w.counts.pending ? `${w.counts.pending} not run yet` : ''].filter(Boolean).join(', '), tone: w.counts.failing ? 'warn' : 'ok' });
    const s = m.slots;
    segs.push(s.state !== 'ok' ? { key: 'slots', label: 'Slots', text: gone(s), tone: 'na' }
      : !s.rows.length ? { key: 'slots', label: 'Slots', text: 'none', tone: 'na' }
        : { key: 'slots', label: 'Slots', text: [`${s.counts.busy} busy`, `${s.counts.idle} idle`, s.counts.unavailable ? `${s.counts.unavailable} unavailable` : '', s.counts.unknown ? `${s.counts.unknown} unknown` : '', s.waiting ? `${s.waiting} queued` : ''].filter(Boolean).join(', '), tone: s.counts.unavailable || s.counts.unknown ? 'warn' : 'ok' });
    const q = m.quotas;
    segs.push(q.state !== 'ok' ? { key: 'quotas', label: 'Quota', text: gone(q), tone: 'na' }
      : !q.windows.length ? { key: 'quotas', label: 'Quota', text: 'not reported', tone: 'na' }
        : { key: 'quotas', label: 'Quota', text: '', tone: q.windows.some((x) => x.percent !== null && x.percent >= 90) ? 'warn' : 'ok', meters: q.windows.slice(0, 4), more: Math.max(0, q.windows.length - 4) });
    return segs;
  }

  // How many things want a look: down devices, failing watches, slots that are not answering. Shown as the card's count.
  function attention(h) {
    const m = model(h || {});
    return m.devices.counts.down + m.watches.counts.failing + m.slots.counts.unavailable;
  }

  // ---- drawing

  // ctx: { el, ago(seconds), nowMs?(), keepOpen?(details, key), meter?(label, pct, value, sub), quotaSub?(window), api(path, method, body) -> Promise, reload?() }
  function render(h, ctx) {
    const el = ctx.el, ago = ctx.ago || (() => ''), nowMs = ctx.nowMs ? ctx.nowMs() : Date.now();
    const since = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? 'unknown' : ago(Math.max(0, (nowMs - t) / 1000)); };
    const m = model(h || {});
    const note = (t) => el('p', { class: 'sub na', text: t });
    const stateNote = (s, what) => (s.state === 'not reported' ? note(`${what} not reported`) : note(`${what} unavailable${s.note ? `: ${s.note}` : ''}`));
    const row = (tone, body, acts) => el('div', { class: `item ${tone || 'plain'}` }, el('i', { class: 'dot', 'aria-hidden': 'true' }), el('div', { class: 'l' }, ...body), acts || null);
    // a section that throws while drawing says "unavailable" and leaves the others alone
    const section = (key, title, fn) => {
      let kids;
      try { kids = fn(); } catch (e) { kids = [note(`${title} unavailable`)]; }
      return el('div', { class: 'lpsec', 'data-section': key }, el('h3', { class: 'subh', text: title }), ...kids.filter(Boolean));
    };
    const fail = (e) => (e && e.message ? String(e.message).slice(0, 200) : 'failed');

    // ---- devices
    const devicesSection = () => {
      const d = m.devices;
      if (d.state !== 'ok') return [stateNote(d, 'Devices')];
      if (!d.rows.length) return [note('No devices known.')];
      return d.rows.map((x) => {
        const bits = [
          el('b', { text: x.id }),
          el('small', { text: [x.platform, x.status, x.detail].filter(Boolean).join(', ') }),
          el('small', { class: 'dline', text: `Last seen: ${x.lastSeen ? since(x.lastSeen) : (x.status === 'up' ? 'now' : 'never')}` }),
          el('small', { class: 'dline', text: `Offers: ${x.offers && x.offers.length ? x.offers.join(', ') : 'not reported'}` }),
        ];
        if (x.paired) {
          const e = x.engines;
          bits.push(el('small', { class: 'dline', text: `Connection: ${x.connection}` }));
          bits.push(el('small', { class: 'dline', text: e.state === 'ok'
            ? `Local AI: ${e.list.map((g) => `${g.engine}${g.available ? '' : ' (unavailable)'}${g.models.length ? ` [${g.models.join(', ')}]` : ''}`).join('; ')}`
            : `Local AI: ${e.state === 'unknown' ? 'unknown (not connected)' : e.state}` }));
        }
        if (x.tray) bits.push(el('small', { class: 'dline', text: `Tray: ${x.tray}` }));
        return row(x.status === 'up' ? 'green' : x.status === 'down' ? 'coral' : 'amber', bits);
      });
    };

    // ---- watches
    const errBox = (box, msg) => { box.textContent = msg || ''; if (box.setAttribute) box.setAttribute('role', 'alert'); };
    const call = async (box, path, method, body) => {
      errBox(box, '');
      try { await ctx.api(path, method, body); if (ctx.reload) ctx.reload(); return true; } catch (e) { errBox(box, `Could not do that: ${fail(e)}`); return false; }
    };
    const watchRow = (w) => {
      const err = el('div', { class: 'rowerr' });
      let armed = false;
      const rm = el('button', { class: 'btn quiet', type: 'button', text: 'Remove', 'aria-label': `Remove watch ${w.name}` });
      rm.onclick = () => { if (!armed) { armed = true; rm.textContent = 'Really remove?'; return Promise.resolve(false); } return call(err, `/settings/jobs/${encodeURIComponent(w.id)}`, 'DELETE'); };
      const pause = el('button', { class: 'btn quiet', type: 'button', text: w.paused ? 'Resume' : 'Pause', 'aria-label': `${w.paused ? 'Resume' : 'Pause'} watch ${w.name}` });
      pause.onclick = () => call(err, `/settings/jobs/${encodeURIComponent(w.id)}/pause`, 'POST', { paused: !w.paused });
      const stateWord = w.status === 'pending' ? 'not run yet' : w.status;
      return row(w.status === 'fine' ? 'green' : w.status === 'failing' ? 'coral' : 'amber',
        [el('b', { text: w.name }), el('small', { text: [`${w.kind} ${w.target || ''}`.trim(), stateWord, w.detail, w.lastRun ? `checked ${since(w.lastRun)}` : 'not checked yet'].filter(Boolean).join(', ') }), err],
        el('div', { class: 'acts' }, pause, w.builtin ? null : rm));
    };
    const watchForm = () => {
      const PH = { http: 'https://example.com/health', tcp: 'host:port, e.g. 192.168.1.20:8080', device: 'device id' };
      const kind = el('select', { name: 'kind', 'aria-label': 'What to watch' }, el('option', { value: 'http', text: 'Web address' }), el('option', { value: 'tcp', text: 'Port' }), el('option', { value: 'device', text: 'Device' }));
      const target = el('input', { type: 'text', name: 'target', placeholder: PH.http, 'aria-label': 'Address, host:port or device id', autocomplete: 'off', list: 'lab-watch-devices' });
      const name = el('input', { type: 'text', name: 'name', placeholder: 'Name (optional)', 'aria-label': 'Watch name', maxlength: '60' });
      const every = el('input', { type: 'number', name: 'every', min: '1', max: '10080', value: '5', 'aria-label': 'Check every (minutes)' });
      const err = el('div', { class: 'rowerr' });
      const ids = m.devices.state === 'ok' ? m.devices.rows.map((x) => x.id) : [];
      kind.onchange = () => { target.setAttribute('placeholder', PH[kind.value] || ''); };
      const form = el('form', { class: 'watchform', 'aria-label': 'Add a watch' },
        el('div', { class: 'wf-row' }, kind, target), el('div', { class: 'wf-row' }, name, el('label', { class: 'wf-every' }, 'every ', every, ' min')),
        el('button', { class: 'btn pri', type: 'submit', text: 'Add watch' }), err,
        el('p', { class: 'sub', text: 'To watch a process, watch the port or web address it serves.' }),
        el('datalist', { id: 'lab-watch-devices' }, ...ids.map((i) => el('option', { value: i }))));
      form.onsubmit = async (e) => {
        if (e && e.preventDefault) e.preventDefault();
        const t = String(target.value || '').trim(), k = kind.value, mins = Number(every.value);
        if (!t) { errBox(err, 'Give the address, host:port or device to watch.'); return false; }
        if (!Number.isInteger(mins) || mins < 1 || mins > 10080) { errBox(err, 'Check every: a whole number of minutes from 1 to 10080.'); return false; }
        const nm = String(name.value || '').trim() || `${k} ${t}`.slice(0, 60);
        const ok = await call(err, '/settings/jobs', 'POST', { name: nm, kind: k, target: t, everyMin: mins });
        if (ok) { target.value = ''; name.value = ''; }
        return ok;
      };
      return form;
    };
    const watchesSection = () => {
      const w = m.watches, kids = [];
      if (w.state !== 'ok') kids.push(stateNote(w, 'Watches'));
      else if (!w.rows.length) kids.push(note('Nothing is being watched yet.'));
      else kids.push(...w.rows.map(watchRow));
      // The form needs the scheduler, not the watch list: a failed list still lets you add one.
      const add = el('details', { class: 'addwatch' }, el('summary', { text: 'Add watch' }), watchForm());
      if (ctx.keepOpen) ctx.keepOpen(add, 'lab-addwatch'); // survives the page's refresh
      kids.push(add);
      return kids;
    };

    // ---- model slots
    const gb = (mib) => `${(mib / 1024).toFixed(mib >= 10240 ? 0 : 1)} GB`;
    const slotsSection = () => {
      const s = m.slots;
      if (s.state !== 'ok') return [stateNote(s, 'Model slots')];
      if (!s.rows.length) return [note('No model slots found.')];
      return s.rows.map((x) => {
        const known = x.state === 'in use' || x.state === 'idle';
        const detail = [x.where, known ? (x.capacity !== null && x.running !== null ? `${x.running} of ${x.capacity} busy` : null) : x.phase,
          x.waiting ? `${x.waiting} waiting` : x.waiting === 0 ? 'queue empty' : null, x.vram ? `VRAM ${gb(x.vram.usedMiB)} of ${gb(x.vram.totalMiB)}${x.vram.name ? ` (${x.vram.name})` : ''}` : null].filter(Boolean).join(', ');
        // One light per slot of capacity (the 27B has one, the 4B two): lit while a job runs in it, dim when it is free, dashed when Neon cannot tell.
        const n = Math.max(1, Math.min(8, x.capacity ?? 1)), lit = known ? Math.min(x.running ?? 0, n) : 0;
        const lights = Array.from({ length: n }, (_, i) => el('i', { class: `slot-light${!known ? ' unknown' : i < lit ? ' running' : ''}`, 'aria-hidden': 'true', title: `${x.label} slot ${i + 1}: ${!known ? 'unknown' : i < lit ? 'running' : 'free'}` }));
        return row(known ? '' : 'amber', [el('b', { text: x.label }), el('small', { text: detail }), x.checkedAt ? el('small', { class: 'dline', text: `checked ${since(x.checkedAt)}` }) : null],
          el('span', { class: 'slot-right' }, el('span', { class: 'slot-lights' }, ...lights), el('span', { class: 'state', text: x.state })));
      });
    };

    // ---- CLI quotas
    const quotaSection = () => {
      const q = m.quotas;
      if (q.state !== 'ok') return [stateNote(q, 'CLI quotas')];
      if (!q.clis.length) return [note('No coding CLIs detected.')];
      const meterOf = (label, pct, value, sub) => (ctx.meter ? ctx.meter(label, pct, value, sub) : el('div', { class: 'meter' }, `${label}: ${value}`));
      const out = [];
      if (q.note) out.push(note(q.note));
      for (const c of q.clis) {
        const where = c.installs.map((i) => `${text(i.where, 40)}${i.version ? ` ${text(i.version, 20)}` : ''}${i.reachable === false ? ' (not answering)' : ''}`).filter(Boolean).join(', ');
        out.push(el('div', { class: 'qcli' }, el('b', { text: `${c.label}${c.plan ? ` · ${c.plan}` : ''}` }), where ? el('small', { text: where }) : null));
        if (c.windows.length) for (const w of c.windows) out.push(meterOf(`${c.label} ${w.label}`, w.percent, w.percent !== null ? `${w.percent}%` : 'n/a', ctx.quotaSub ? ctx.quotaSub(w.raw) : ''));
        else out.push(meterOf(`${c.label} quota`, null, 'not reported', c.note || ''));
      }
      return out;
    };

    const addonsSection = () => {
      const a = m.addons;
      if (a.state !== 'ok') return [stateNote(a, 'Add-ons')];
      return [el('div', { class: 'chips' }, ...a.rows.map((x) => el('span', { class: `chip ${x.on ? 'ok' : ''}`, title: x.note || null, text: `${x.label} ${x.on ? 'on' : 'off'}` }))),
        el('p', { class: 'sub', text: 'Install, connect or turn off add-ons in Settings > Add-ons.' })];
    };

    // ---- the one line
    const line = summary(m).map((g) => {
      const head = [el('i', { class: 'dot', 'aria-hidden': 'true' }), el('span', { class: 'lk', text: `${g.label} ` })];
      if (g.meters) {
        return el('span', { class: `lseg ${g.tone}`, 'data-seg': g.key }, ...head,
          ...g.meters.map((x) => el('span', { class: 'lq', title: x.name }, `${x.name} `, el('b', { text: x.percent !== null ? `${Math.round(x.percent)}%` : 'n/a' }))),
          g.more ? el('span', { class: 'lq', text: `+${g.more} more` }) : null);
      }
      return el('span', { class: `lseg ${g.tone}`, 'data-seg': g.key }, ...head, el('span', { class: 'lv', text: g.text }));
    });

    const body = el('div', { class: 'labgrid labpanel' },
      section('devices', 'Devices', devicesSection), section('watches', 'Watches', watchesSection), section('slots', 'Model slots', slotsSection),
      section('quotas', 'Coding CLI quotas', quotaSection), section('addons', 'Add-ons', addonsSection));
    const details = el('details', { class: 'labdetails' }, el('summary', { class: 'labsum' }, el('span', { class: 'labline', role: 'status' }, ...line), el('span', { class: 'labopen', 'aria-hidden': 'true', text: 'Details' })), body);
    if (ctx.keepOpen) ctx.keepOpen(details, 'lab-card');
    return [details];
  }

  window.NEON_LAB = { model, summary, attention, render };
})();
