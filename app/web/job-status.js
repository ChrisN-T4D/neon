'use strict';
// The job chip next to "Neon" in the header: what the build pipeline is doing right now (core/pipeline/runner.mjs status(),
// GET /pipeline/jobs/status). It shows while a job or quick fix is going, and for 15 minutes after one ends. The dot pulses
// while the current model run is calling tools, turns amber after 5 quiet minutes, and says when a card is waiting. Tap it
// for the details: the model, how long, how many tool calls and the last one, plan tries and why one was turned down, steps.
// Polls every 4 s while a job is going (30 s otherwise), never while the page is hidden. Text is always set with textContent.
(() => {
  const brand = document.querySelector('header.top .brand');
  if (!brand || window.neonJobChip) return;
  window.neonJobChip = true;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v === true) n.setAttribute(k, ''); else if (v !== false && v != null) n.setAttribute(k, String(v)); }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const FINAL = ['done', 'failed', 'cancelled', 'stopped'];
  const QUIET_S = 300; // no tool call for this long: the dot turns amber (a long think is possible, so it says "quiet", not "stuck")
  const CARD = { repo: 'repo picker', private: 'student data question', plan: 'plan', delta: 'plan change', adjust: 'plan change', ship: 'review & ship', blocked: 'stuck job', diff: 'quick-fix diff', build: 'build', permissions: 'permissions' };
  const STATE = { starting: 'Starting in Herdr', awaiting_repo_card: 'Pick a repo', awaiting_private_card: 'Student data?', working: 'Working in Herdr', planning: 'Planning', replanning: 'Re-planning a step', adapting: 'Adjusting the plan', awaiting_adjust_card: 'Change ready', awaiting_plan_card: 'Plan ready', awaiting_permissions_card: 'Permissions', executing: 'Working', awaiting_delta_card: 'Plan change ready',
    accepting: 'Final checks', awaiting_ship_card: 'Ready to ship', shipping: 'Shipping', blocked: 'Needs attention', scoping: 'Sizing the fix', fixing: 'Fixing', fix_checking: 'Checking the fix',
    fix_reviewing: 'Reviewing the fix', awaiting_diff_card: 'Fix ready', done: 'Done', failed: 'Failed', cancelled: 'Cancelled', stopped: 'Stopped' };

  const lblS = el('span', { class: 'lbl-s' }), lblL = el('span', { class: 'lbl-l' });
  const chip = el('button', { class: 'jobchip', type: 'button', hidden: true, 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, el('i', { class: 'dot', 'aria-hidden': 'true' }), lblS, lblL);
  brand.append(chip);
  const pop = el('div', { class: 'jobpop', role: 'dialog', 'aria-label': 'Pipeline jobs', hidden: true });
  document.body.append(pop);

  let jobs = [], skew = 0, timer = null, ticker = null, off = false;
  const ageS = (iso) => (iso ? Math.max(0, Math.round((Date.now() + skew - Date.parse(iso)) / 1000)) : null);
  const dur = (s) => (s == null ? '' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);
  const shortId = (id) => String(id).replace(/^job-/, '');
  const noun = (j) => (j.lane === 'fix' ? 'Fix' : 'Job');

  // What a job is doing, for the chip and the list: k picks the dot (work | quiet | you | stuck | ended | done).
  function phase(j) {
    const name = STATE[j.state] ?? j.state.replace(/_/g, ' ');
    if (FINAL.includes(j.state)) return j.state === 'done' && j.unfinished ? { k: 'ended', name: 'Not finished', since: j.outcome?.at } : { k: j.state === 'done' ? 'done' : 'ended', name, since: j.outcome?.at };
    if (j.state === 'blocked') return { k: 'stuck', name };
    if (j.checking) return { k: 'work', name: 'Checking report', since: j.updatedAt };
    if (j.card) return { k: 'you', name: j.state === 'awaiting_plan_card' ? 'Plan ready' : j.state === 'awaiting_permissions_card' ? 'Permissions' : j.state === 'awaiting_ship_card' ? (j.unfinished ? 'Not finished' : 'Ready to ship') : j.state === 'awaiting_repo_card' ? 'Pick repo' : j.state === 'awaiting_private_card' ? 'Student data?' : 'Needs you', since: j.updatedAt };
    if (j.backend === 'herdr') {
      const panes = j.herdr?.panes ?? [];
      const active = panes.filter((x) => x.status === 'working').length;
      const label = j.state === 'starting' ? 'Starting' : active > 1 ? `Herdr (${active} active)` : 'Herdr';
      return { k: 'work', name: label, since: j.run?.startedAt ?? j.createdAt };
    }
    const r = j.run, quiet = r ? ageS(r.lastAt ?? r.startedAt) : null;
    const step = j.state === 'executing' && j.steps.total ? `Step ${Math.min(j.steps.done + 1, j.steps.total)}/${j.steps.total}` : null;
    return { k: quiet != null && quiet >= QUIET_S ? 'quiet' : 'work', name: step ?? name, since: r?.startedAt ?? j.updatedAt, quiet };
  }
  // The job the chip speaks for: one waiting on you, then a stuck one, then one at work, then the latest that ended.
  const RANK = { you: 0, stuck: 1, work: 2, quiet: 2, ended: 3, done: 4 };
  const lead = () => [...jobs].sort((a, b) => RANK[phase(a).k] - RANK[phase(b).k])[0];

  function paintChip() {
    const j = lead();
    chip.hidden = !j || off;
    if (!j) { closePop(); return; }
    const p = phase(j), live = jobs.filter((x) => !FINAL.includes(x.state)).length, more = jobs.length > 1 ? ` +${jobs.length - 1}` : '';
    chip.dataset.k = p.k;
    const t = p.since ? dur(ageS(p.since)) : '';
    lblS.textContent = `${p.k === 'you' ? 'Needs you' : p.name}${t && p.k !== 'you' && p.k !== 'stuck' ? ` ${t}` : ''}`; // the short label leaves out "+1": the panel lists every job
    lblL.textContent = [p.k === 'you' ? `${p.name}: waiting on you` : p.name, j.backend === 'herdr' ? (j.herdr?.leadKind ?? 'herdr') : (j.run && !FINAL.includes(j.state) ? j.run.engine : null), t || null,
      j.backend === 'herdr' && !FINAL.includes(j.state) ? `${(j.herdr?.panes ?? []).length} pane${(j.herdr?.panes ?? []).length === 1 ? '' : 's'}` : (j.run && !FINAL.includes(j.state) ? `${j.run.calls} call${j.run.calls === 1 ? '' : 's'}` : null), p.k === 'quiet' ? `quiet ${dur(p.quiet)}` : null].filter(Boolean).join(' · ') + more;
    chip.title = `${noun(j)} ${shortId(j.id)}${j.title ? `: ${j.title}` : ''}. ${live ? `${live} pipeline job${live > 1 ? 's' : ''} going` : 'Pipeline jobs'}; tap for details`;
    if (!pop.hidden) paintPop();
  }

  function paintPop() {
    pop.replaceChildren(el('div', { class: 'jp-head' }, el('b', { text: 'Build pipeline' }), el('span', { class: 'grow' }), el('button', { class: 'jp-x', type: 'button', 'aria-label': 'Close', text: '×', onclick: closePop })));
    for (const j of jobs) {
      const p = phase(j), r = !FINAL.includes(j.state) ? j.run : null, rows = [];
      rows.push(el('div', { class: 'jp-top' }, el('i', { class: `dot k-${p.k}`, 'aria-hidden': 'true' }), el('b', { text: `${noun(j)} ${shortId(j.id)}` }), el('span', { text: ` ${p.name}${p.since && p.k !== 'you' ? ` · ${dur(ageS(p.since))}` : ''}` }), j.local ? el('span', { class: 'jp-tag', text: 'local only' }) : null));
      if (j.title) rows.push(el('div', { class: 'jp-title', text: j.title }));
      if (j.backend === 'herdr' && j.herdr && !FINAL.includes(j.state)) {
        const panes = j.herdr.panes ?? [];
        if (j.repo) rows.push(el('div', { text: `Repo: ${j.repo}` }));
        if (panes.length) rows.push(el('div', { text: `Herdr panes: ${panes.map((x) => `${x.agent || x.name || x.paneId} (${x.status})`).join(', ')}` }));
      } else if (r) {
        const what = { plan: 'planning', adapt: 'adjusting the plan', work: 'doing a step', review: 'reviewing', accept: 'signing off', scope: 'sizing', fix: 'fixing' }[r.purpose] ?? r.purpose;
        rows.push(el('div', { text: `${r.role} on ${r.engine ?? '?'}${r.model && r.model !== 'default' ? ` (${r.model})` : ''}, ${what} for ${dur(ageS(r.startedAt))}` }));
        rows.push(el('div', { class: p.k === 'quiet' ? 'jp-warn' : '', text: r.calls ? `${r.calls} tool call${r.calls === 1 ? '' : 's'}; the last, ${r.lastTool}, ${dur(ageS(r.lastAt))} ago${p.k === 'quiet' ? '. Quiet for a while: it may be thinking a long time, or stalled.' : ''}` : `No tool calls yet${p.k === 'quiet' ? `, ${dur(p.quiet)} in: it may be stalled` : ''}.` }));
        if (r.purpose === 'plan' && (j.planTries || r.rejected)) rows.push(el('div', { class: 'jp-warn', text: `Plans turned down so far: ${Math.max(j.planTries, r.rejected)} of 3${r.lastRejection ? `. Last reason: ${r.lastRejection}` : ''}` }));
      }
      if (j.plan && (j.plan.version > 1 || j.plan.adjustments)) rows.push(el('div', { text: `Plan v${j.plan.version}, adjusted ${j.plan.adjustments} time${j.plan.adjustments === 1 ? '' : 's'}${j.plan.last ? `. Last change: ${j.plan.last.ops}, because ${j.plan.last.reason}` : ''}` }));
      if (j.steps.total) rows.push(el('div', { text: `Steps: ${j.steps.done} of ${j.steps.total} done${j.steps.current ? `; now ${j.steps.current.title}${j.steps.current.state !== 'running' ? ` (${j.steps.current.state === 'checking' ? 'checks' : 'review'})` : ''}` : ''}` }));
      if (j.op && !r) rows.push(el('div', { text: `Neon is ${({ check_step: 'running the step\'s checks', check_fix: 'running the fix\'s checks', final_checks: 'running the final checks', commit: 'committing', ship: 'shipping', 'neon-swap': 'restarting onto the new image' })[j.op] ?? j.op}.` }));
      if (j.card) rows.push(el('div', { class: 'jp-you', text: `Waiting on you: the ${CARD[j.card.kind] ?? j.card.kind} card in the chat.` }));
      if (j.state === 'blocked' && j.blocked) rows.push(el('div', { class: 'jp-bad', text: j.blocked }));
      if (FINAL.includes(j.state) && j.outcome?.text) rows.push(el('div', { class: j.state === 'done' && !j.unfinished ? '' : 'jp-bad', text: j.outcome.text }));
      if (!FINAL.includes(j.state)) {
        const acts = [];
        if (j.backend === 'herdr' && j.herdr?.workspaceId) {
          acts.push(el('button', { class: 'jp-btn', type: 'button', text: 'Open in Terminal', onclick: async () => {
            try { await fetch(`/pipeline/jobs/${encodeURIComponent(j.id)}/focus`, { method: 'POST', credentials: 'same-origin' }); } catch {}
            closePop();
            if (j.projectId && window.neonProjects?.showTerminal) window.neonProjects.showTerminal(j.projectId);
            else location.hash = '#/coding';
          } }));
        }
        acts.push(el('button', { class: 'jp-btn jp-cancel', type: 'button', text: 'Cancel job', onclick: async (e) => {
          const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Cancelling…';
          try { await fetch(`/pipeline/jobs/${encodeURIComponent(j.id)}/cancel`, { method: 'POST', credentials: 'same-origin' }); await poll(); }
          catch { btn.disabled = false; btn.textContent = 'Cancel job'; }
        } }));
        rows.push(el('div', { class: 'jp-acts' }, acts));
      }
      pop.append(el('section', { class: 'jp-job' }, rows));
    }
    if (!jobs.length) pop.append(el('p', { class: 'jp-none', text: 'Nothing is going in the pipeline.' }));
  }
  function place() { const b = chip.getBoundingClientRect(); pop.style.top = `${Math.round(b.bottom + 6)}px`; pop.style.left = `${Math.round(Math.max(8, Math.min(b.left, window.innerWidth - pop.offsetWidth - 8)))}px`; }
  function openPop() { pop.hidden = false; chip.setAttribute('aria-expanded', 'true'); paintPop(); place(); }
  function closePop() { if (pop.hidden) return; pop.hidden = true; chip.setAttribute('aria-expanded', 'false'); }
  chip.addEventListener('click', (e) => { e.stopPropagation(); if (pop.hidden) openPop(); else closePop(); });
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target) && e.target !== chip) closePop(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });
  window.addEventListener('resize', () => { if (!pop.hidden) place(); });

  async function poll() {
    clearTimeout(timer);
    if (document.hidden) return;
    let wait = 30000;
    try {
      const r = await fetch('/pipeline/jobs/status', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 403 || r.status === 404) { off = true; jobs = []; wait = 120000; } // not the owner, or no pipeline on this Neon
      else if (r.ok) { const d = await r.json(); off = false; jobs = Array.isArray(d.jobs) ? d.jobs : []; if (d.now) skew = Date.parse(d.now) - Date.now(); if (jobs.some((j) => !FINAL.includes(j.state))) wait = 4000; }
    } catch { /* offline for a moment: keep what we had */ }
    paintChip();
    timer = setTimeout(poll, wait);
  }
  // Times tick every second while something is going, between polls.
  ticker = setInterval(() => { if (!document.hidden && jobs.length) paintChip(); }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  poll();
  void ticker;
})();
