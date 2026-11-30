'use strict';
// Settings > Intake: label real chat messages (chat, brainstorm, fix or job), then check the intake decider against them before
// it is allowed to route anything (core/pipeline/intake-labels.mjs). The messages stay on this machine; only the local model reads them.
(() => {
  const S = window.neonSettings; if (!S) return;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const api = async (path, opts) => { const r = await fetch(path, { credentials: 'same-origin', ...opts }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `failed (${r.status})`); return j; };
  const send = (path, method, b) => api(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b ?? {}) });
  const CHOICES = [['chat', 'Chat'], ['brainstorm', 'Brainstorm'], ['fix', 'Fix'], ['job', 'Job'], ['skip', 'Skip']];
  const NAME = Object.fromEntries(CHOICES), LANES = ['chat', 'brainstorm', 'fix', 'job'];
  const MEANS = [['Chat', 'answered in a reply, a one-off action (look something up, check or restart a thing), or carrying on with what Neon just did or offered (go ahead, deploy, continue)'], ['Brainstorm', 'exploring ideas or options, no single answer'],
    ['Fix', 'one small change to a file or code'], ['Job', 'build or change something over several steps or files, tested and shipped']];
  const gapText = (c) => (!c ? 'first message' : c.newSegment ? 'first message after /new' : c.gapMin >= 120 ? `after ${Math.round(c.gapMin / 60)} hours of quiet` : `after ${c.gapMin} minutes of quiet`);
  const day = (at) => { try { return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch { return ''; } };

  function tab(host) {
    const root = el('div', { class: 'ilab' }); host.replaceChildren(root);
    let V = null, R = null, filter = 'todo', busy = false, poll = null; // V: the labelled set; R: routing (shadow or live, and whether the bar is met)
    const status = el('div', { class: 'ilab-status', role: 'status', 'aria-live': 'polite' });
    const say = (t, bad = false) => { status.className = `ilab-status${bad ? ' bad' : ''}`; status.textContent = t; };

    function resultBox(r, check) {
      if (check?.running) return el('div', { class: 'ilab-result' }, el('p', { class: 'ilab-big', text: `Checking ${check.done} of ${check.total}…` }), el('p', { class: 'sub', text: 'Strata reads each labelled message as the decider would, one at a time (a few seconds each). You can keep labelling.' }));
      if (!r) return null;
      const pct = r.valid ? r.right / r.valid : 0, pass = !!R?.meets?.ok; // the server decides whether the bar is met
      return el('div', { class: `ilab-result ${pass ? 'pass' : 'short'}` },
        el('p', { class: 'ilab-big' }, `The decider agrees with you on ${r.right} of ${r.valid}`, el('span', { class: 'ilab-pct', text: ` (${Math.round(pct * 100)}%)` })),
        el('ul', { class: 'ilab-per' }, LANES.filter((l) => r.per[l].n).map((l) => el('li', {}, el('b', { text: NAME[l] }), ` ${r.per[l].right} of ${r.per[l].n}`))),
        el('ul', { class: 'ilab-facts' },
          el('li', { class: r.chatToWork ? 'bad' : '' }, `Chat messages it would have turned into work: ${r.chatToWork}`),
          el('li', {}, `Work it would have answered as chat: ${r.workToChat}`),
          r.unsure ? el('li', {}, `Not sure (it would ask): ${r.unsure}`) : null,
          r.invalid ? el('li', { class: 'bad' }, `No usable answer: ${r.invalid}`) : null,
          r.medianMs ? el('li', {}, `Typical time: ${(r.medianMs / 1000).toFixed(1)} s`) : null),
        r.notes ? el('table', { class: 'ilab-notes' }, el('caption', { text: 'Suggest mode: notes at each threshold' }),
          el('tr', {}, ['P(work) at least', 'Notes', 'Right (it was work)', 'Work caught', 'Notes on chat'].map((h) => el('th', { text: h }))),
          Object.entries(r.notes).map(([t, x]) => el('tr', { class: R && Math.abs(Number(t) - R.threshold) < 0.001 ? 'cur' : '' }, [Number(t).toFixed(2), x.notes, x.right, `${x.caught} of ${x.work}`, x.chat].map((v) => el('td', { text: String(v) }))))) : null,
        el('p', { class: 'sub', text: `${R ? barText(R.bar) : ''} ${pass ? 'This check meets it.' : `Not met yet: ${R?.meets?.why ?? ''}`}${r.checked < V.counts.chat + V.counts.brainstorm + V.counts.fix + V.counts.job ? ' Some labels are newer than this check; run it again to include them.' : ''}` }));
    }
    const barText = (b) => `The bar for going live: at least ${b.minChecked} messages checked, ${Math.round(b.agree * 100)}% agreement, and no chat message turned into work.`;
    // Routing: shadow (the decider only notes what it would do) or live (it acts). Live unlocks only past the bar.
    function routeBox() {
      if (!R) return null;
      const live = R.mode === 'live', locked = !live && !R.meets.ok, o = R.outcomes ?? {};
      const btn = (m, label) => el('button', { type: 'button', 'aria-pressed': String(R.mode === m), disabled: busy || (m === 'live' && locked), text: label, onclick: () => { if (R.mode !== m) setMode(m); } }); // the current one shows as pressed, not faded
      const who = R.decider ? `${R.decider.model ?? 'A decision model'} at ${R.decider.url.replace(/^https?:\/\//, '')}` : 'Strata, which is not good at this (set up the Decision model add-on: Settings > Add-ons)';
      const suggested = V?.results?.suggestedThreshold;
      const thr = el('label', { class: 'ilab-thr' }, 'Note when P(work) is at least ',
        el('select', { disabled: busy, onchange: (e) => setThreshold(e.target.value) }, [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7].map((t) => el('option', { value: String(t), selected: Math.abs(t - R.threshold) < 0.001 ? 'selected' : null, text: t.toFixed(2) }))),
        suggested != null ? el('span', { class: 'sub', text: ` (your labels suggest ${suggested.toFixed(2)})` }) : null);
      return el('div', { class: `ilab-route${live || R.mode === 'suggest' ? ' live' : ''}` },
        el('div', { class: 'ilab-route-head' }, el('b', { text: 'Routing' }), el('div', { class: 'ilab-seg', role: 'group', 'aria-label': 'Routing' }, btn('shadow', 'Shadow'), btn('suggest', 'Suggest'), btn('live', locked ? 'Live (locked)' : 'Live'))),
        el('p', { class: 'sub', text: R.mode === 'suggest'
          ? 'Suggest: before the chat answers, the decision model reads your message. When it thinks it is work or a brainstorm, the chat engine gets a private note and may ask whether to start a job, quick fix or brainstorm. Only your tap on its card starts one. /chat <message> skips it.'
          : live ? `Live: when the decider is sure (${Math.round(R.minConfidence * 100)}% or more) a message is a job, a quick fix or a brainstorm, Neon stops the chat reply and starts it; when it isn't sure, a card under the reply offers the lanes. /chat <message> always skips it.`
            : 'Shadow: the decider only notes what it would have done with each message; nothing acts on it.' }),
        R.mode === 'suggest' ? thr : null,
        el('p', { class: 'sub', text: `Decision model: ${who}.` }),
        o.notes || o.started || o.declined ? el('p', { class: 'sub', text: `So far: ${o.notes} note${o.notes === 1 ? '' : 's'}; ${o.startedAfterNote} started after a note; ${Math.max(0, o.started - o.startedAfterNote)} you started without one; ${o.declined} "Not now". What you start is added to your labels below, so it learns (${V?.fromOutcomes ?? 0} so far).` }) : null,
        live ? el('p', { class: 'sub', text: `${R.setBy ? `Turned on by ${R.setBy}${R.setAt ? ` on ${new Date(R.setAt).toLocaleString()}` : ''}. ` : ''}Switch back at any time.` }) : !R.meets.ok && R.mode !== 'suggest' ? el('p', { class: 'sub', text: `Live unlocks when a check meets the bar. ${R.meets.why}` }) : null);
    }
    async function setThreshold(t) {
      busy = true; say('Saving…');
      try { R = await send('/pipeline/intake/mode', 'PUT', { threshold: Number(t) }); say(`Notes from P(work) ${Number(t).toFixed(2)}.`); } catch (e) { say(e.message, true); }
      finally { busy = false; render(); }
    }
    async function setMode(m) {
      if (m === 'suggest' && !confirm('Turn on suggestions? The chat engine gets a private note when the decision model thinks a message is work or a brainstorm, and may ask you about it. Nothing starts without your tap.')) return;
      if (m === 'live' && !confirm('Turn on live routing? When the decider is sure a message is a job, a quick fix or a brainstorm, Neon will stop the chat reply and start it. You can switch back to Shadow at any time.')) return;
      busy = true; say('Saving…');
      try { R = await send('/pipeline/intake/mode', 'PUT', { mode: m }); say(m === 'live' ? 'Routing is live.' : m === 'suggest' ? 'Suggestions are on.' : 'Back to shadow.'); } catch (e) { say(e.message, true); }
      finally { busy = false; render(); }
    }
    function item(it) {
      const miss = it.decision?.lane && LANES.includes(it.label) && it.decision.lane !== it.label;
      const text = el('p', { class: 'ilab-text', text: it.text });
      const more = it.text.length > 280 || it.text.split('\n').length > 6 ? el('button', { type: 'button', class: 'ilab-more', text: 'Show all', onclick: (e) => { const open = text.classList.toggle('open'); e.target.textContent = open ? 'Show less' : 'Show all'; } }) : null;
      const pick = el('div', { class: 'ilab-pick', role: 'group', 'aria-label': 'What should Neon have done with this message?' },
        CHOICES.map(([v, l], k) => el('button', { type: 'button', class: `ilab-btn${v === 'skip' ? ' skip' : ''}`, 'aria-pressed': String(it.label === v), title: `${l} (key ${k + 1})`, text: l, onclick: () => setLabel(it.id, it.label === v ? null : v) })));
      const dec = it.decision ? el('p', { class: `ilab-dec${miss ? ' miss' : it.decision.lane && it.decision.lane === it.label ? ' hit' : ''}` },
        it.decision.lane ? `Decider: ${it.decision.lane === 'ask' ? 'not sure' : NAME[it.decision.lane] ?? it.decision.lane}${it.decision.why ? ` — ${it.decision.why}` : ''}` : `Decider gave no usable answer${it.decision.error ? ` (${it.decision.error})` : ''}`) : null;
      // What came just before (the decider sees it too): your previous message and the end of Neon's reply.
      const c = it.context, ctx = !c ? null : c.hidden ? el('p', { class: 'ilab-ctx sub', text: 'What came before is private or student data, so it isn\'t shown.' })
        : el('div', { class: 'ilab-ctx' }, el('div', { class: 'ilab-ctx-h', text: 'Just before' }),
          el('p', { class: 'ilab-ctx-line' }, el('b', { text: 'You: ' }), c.you || '—'), el('p', { class: 'ilab-ctx-line' }, el('b', { text: 'Neon: ' }), c.neon || '(no reply)'));
      return el('li', { class: `ilab-item${it.label ? ' done' : ''}${miss ? ' miss' : ''}`, 'data-id': it.id },
        el('div', { class: 'ilab-meta', text: `${day(it.at)} · ${gapText(c)}` }), ctx, text, more, pick, dec);
    }
    function render(keepFocusAt = null) {
      const c = V.counts, labelled = c.chat + c.brainstorm + c.fix + c.job, total = V.items.length;
      if (!total) {
        root.replaceChildren(el('p', { class: 'sub', text: 'Neon hasn\'t picked any messages yet. It picks about 60 of yours that start something (the first after 10 minutes of quiet, or after /new), spread over your whole chat history: only ones you typed, without files, never student or private ones, never commands. They stay on this machine; only the local model reads them.' }),
          el('button', { type: 'button', class: 'primary', text: 'Pick messages', onclick: () => act(() => send('/pipeline/intake/labels/sample', 'POST', { size: 60 }), 'Picked.') }), status);
        return;
      }
      const misses = V.items.filter((i) => i.decision?.lane && LANES.includes(i.label) && i.decision.lane !== i.label);
      const shown = filter === 'todo' ? V.items.filter((i) => !i.label) : filter === 'misses' ? misses : V.items;
      const seg = el('div', { class: 'ilab-seg', role: 'group', 'aria-label': 'Show' }, [['todo', `To label (${V.unlabelled})`], ['misses', `Misses (${misses.length})`], ['all', `All (${total})`]]
        .map(([v, l]) => el('button', { type: 'button', 'aria-pressed': String(filter === v), text: l, onclick: () => { filter = v; render(); } })));
      root.replaceChildren(...[
        routeBox(),
        el('p', { class: 'sub', text: 'Only messages that start something are ever routed: the first after 10 minutes of quiet, or after /new. Everything else stays with the conversation it carries on. Each card shows what came just before (the decider sees that too). Pick what Neon should have done with the new message. Skip only if you still can\'t tell.' }),
        el('dl', { class: 'ilab-means' }, MEANS.map(([t, d]) => [el('dt', { text: t }), el('dd', { text: d })])),
        el('div', { class: 'ilab-bar' },
          el('div', { class: 'ilab-progress' }, el('span', {}, el('b', { text: String(labelled) }), ` of ${total} labelled${c.skip ? ` · ${c.skip} skipped` : ''}`),
            el('div', { class: 'ilab-meter', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(labelled + c.skip), 'aria-label': 'Labelled' }, el('span', { style: `width:${Math.round(((labelled + c.skip) / total) * 100)}%` }))),
          el('div', { class: 'ilab-actions' },
            el('button', { type: 'button', class: 'primary', disabled: busy || V.check?.running || !labelled || !V.decider, text: V.check?.running ? 'Checking…' : V.results ? 'Check again' : 'Check the decider', onclick: startCheck }),
            el('button', { type: 'button', disabled: busy, text: 'More messages', onclick: () => act(() => send('/pipeline/intake/labels/sample', 'POST', { size: total + 20 }), 'Added more messages.') }))),
        V.decider ? null : el('div', { class: 'warnbar', role: 'alert', text: 'The decider needs the local model (Settings > Engines), so checking is off.' }),
        resultBox(V.results, V.check), status, seg,
        shown.length ? el('ol', { class: 'ilab-list' }, shown.map(item)) : el('p', { class: 'sub ilab-empty', text: filter === 'todo' ? 'All labelled. Check the decider, or add more messages.' : filter === 'misses' ? (V.results ? 'No misses.' : 'Check the decider to see where it disagrees.') : 'Nothing here.' })].filter(Boolean)); // optional parts are null
      if (keepFocusAt != null) { const items = root.querySelectorAll('.ilab-item'); const next = items[Math.min(keepFocusAt, items.length - 1)]; next?.querySelector('.ilab-btn')?.focus({ preventScroll: false }); }
    }
    async function act(fn, done) { busy = true; say('Working…'); try { V = await fn(); say(done); } catch (e) { say(e.message, true); } finally { busy = false; if (V) render(); } }
    async function setLabel(id, label) {
      const at = [...root.querySelectorAll('.ilab-item')].findIndex((n) => n.dataset.id === id);
      try { V = await send(`/pipeline/intake/labels/${encodeURIComponent(id)}`, 'PUT', { label }); say(''); render(filter === 'todo' ? at : at + 1); }
      catch (e) { say(`Not saved: ${e.message}`, true); }
    }
    async function startCheck() {
      try { V = await send('/pipeline/intake/labels/check', 'POST'); render(); watch(); } catch (e) { say(e.message, true); }
    }
    function watch() {
      clearInterval(poll);
      poll = setInterval(async () => {
        if (!root.isConnected) { clearInterval(poll); return; }
        try { const v = await api('/pipeline/intake/labels'); const was = V.check?.done; V = v; if (!v.check?.running) { clearInterval(poll); R = await api('/pipeline/intake/mode').catch(() => R); render(); say('Check finished.'); } else if (v.check.done !== was) { const box = root.querySelector('.ilab-result'); const nb = resultBox(v.results, v.check); if (box && nb) box.replaceWith(nb); } }
        catch { /* try again next tick */ }
      }, 1500);
    }
    // Keys 1-5 label the message that has focus (or holds the focused button).
    root.addEventListener('keydown', (ev) => {
      const li = ev.target.closest?.('.ilab-item'); if (!li || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const k = Number(ev.key); if (!(k >= 1 && k <= 5)) return;
      ev.preventDefault(); setLabel(li.dataset.id, CHOICES[k - 1][0]);
    });
    Promise.all([api('/pipeline/intake/labels'), api('/pipeline/intake/mode').catch(() => null)]).then(([v, r]) => { V = v; R = r; render(); if (v.check?.running) watch(); }, (e) => root.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load the intake set: ${e.message}` })));
    return { dirty: () => false };
  }
  S.register({ id: 'intake', label: 'Intake', mount: tab });
})();
