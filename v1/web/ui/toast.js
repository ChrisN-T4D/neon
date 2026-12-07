'use strict';
// "Neon wants to open ..." prompt. When an assistant asks (workspace.open on the shared stream) every screen shows this toast with a
// 5-second countdown, then switches. Cancel (or Esc) keeps you where you are; Switch now goes immediately. Only live events count:
// history replayed at load, or an event older than 30 s (e.g. after a reconnect), never prompts.
(() => {
  const SECONDS = 5, STALE_MS = 30000;
  const NAMES = { web: 'a web page', write: 'Writing', grade: 'Grading', code: 'Job Board', coding: 'Coding', chat: 'Chatting', project: 'a project', home: 'Home', mockup: 'a mockup', cad: 'CAD', rental: 'Rental' };
  const mk = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (typeof v === 'function') n[k] = v; else n.setAttribute(k, v); } n.append(...kids); return n; };
  const mockName = (link) => { const m = /^\/mockups\/(?:([a-z0-9-]+)\.html|([a-z0-9-]+\.(?:gif|png|jpe?g|webp|mp4|webm|glb)))$/.exec(link ?? ''); return m ? m[1] ?? m[2] : null; }; // mockups are served by Neon itself: always a relative link
  const targetOf = (d) => {
    if (d.workspace === 'write' || d.workspace === 'grade') return d.link ? `#/write?${d.link.replace(/^#/, '')}` : '#/write';
    if (d.workspace === 'code') return d.link ? `#/code?card=${encodeURIComponent(d.link)}` : '#/code';
    if (d.workspace === 'coding') return '#/coding';
    if (d.workspace === 'mockup') return `#/mockup?name=${encodeURIComponent(mockName(d.link) ?? '')}`; // fallback when the Stage is unavailable
    if (d.workspace === 'project' && d.project) return `#/projects?p=${encodeURIComponent(d.project)}`;
    return d.workspace === 'chat' ? '#/chat' : '#/home';
  };
  // On the Chatting page (or for a web page) a request opens beside the chat, on the Stage, instead of leaving the conversation.
  const stageSpec = (d) => {
    if (!window.neonStage) return null;
    const onChat = location.hash.startsWith('#/chat');
    // Web pages and mockups work at any width (below 1000px the Stage is a Chat | Stage switch); falling through to Home was the bug on phones.
    if (d.workspace === 'mockup') return mockName(d.link) ? { tab: 'mockup', link: d.link } : null;
    if (d.workspace === 'web') return { tab: 'web', url: d.link };
    if (d.workspace === 'cad') return { tab: 'cad', link: d.link || undefined };
    if (d.workspace === 'rental') return { tab: 'rental' };
    if (!onChat) return null;
    return null;
  };
  let cur = null; // { el, timer, done }

  function close(delay = 0) { const c = cur; if (!c) return; clearInterval(c.timer); cur = null; setTimeout(() => { c.el.classList.add('out'); setTimeout(() => c.el.remove(), 250); }, delay); }

  function show(ev) {
    if (Date.now() - Date.parse(ev.at) > STALE_MS) return;
    const d = ev.data ?? {}, spec = stageSpec(d), to = spec ? '#/chat' : targetOf(d);
    if (d.workspace === 'project') { if (window.neonActiveProject?.()?.id === d.project && !d.draft) return; }
    else if (d.workspace === 'chat') { if (location.hash === '#/chat' && !d.draft) return; }
    else if (!spec && location.hash === to || (!location.hash && to === '#/home')) return; // already there
    if (cur) close(); // a newer request replaces an older one
    const suffix = spec ? (window.innerWidth < 1000 ? ' in the Stage' : ' beside the chat') : d.draft ? ' with a handoff draft' : '';
    const count = mk('span', { class: 'toast-count' }), bar = mk('i'), who = mk('span', { class: 'toast-title' }, 'Neon wants to open ', mk('b', { text: d.label || NAMES[d.workspace] || 'a screen' }), suffix);
    const sub = d.reason ? mk('div', { class: 'toast-sub', text: d.reason }) : null;
    const cancel = mk('button', { class: 'btn', type: 'button', text: 'Cancel', 'aria-label': 'Cancel: stay where I am' }), now = mk('button', { class: 'btn pri', type: 'button', text: 'Switch now' });
    const el = mk('div', { class: 'toast', role: 'alert' }, who, sub, mk('div', { class: 'toast-row' }, count, mk('span', { class: 'toast-sp' }), cancel, now), mk('div', { class: 'toast-bar' }, bar));
    el.dataset.to = to; document.body.append(el);
    const t0 = performance.now(); const c = (cur = { el, timer: null });
    const finish = (text, delay) => { if (cur !== c) return; clearInterval(c.timer); count.textContent = text; cancel.disabled = now.disabled = true; bar.style.width = '0'; close(delay); };
    const go = () => {
      if (cur !== c) return;
      finish('Opened', 1200);
      if (d.workspace === 'project' && d.project && window.neonProjects?.open) { window.neonProjects.open(d.project, { draft: d.draft ?? null }); return; }
      if (d.workspace === 'chat' && d.draft && window.neon?.openMainChat) { window.neon.openMainChat(d.draft); return; }
      if (location.hash !== to) location.hash = to;
      if (spec) setTimeout(() => window.neonStage?.open(spec), 0);
    };
    c.timer = setInterval(() => { const left = SECONDS - (performance.now() - t0) / 1000; if (left <= 0) return go(); count.textContent = `Switching in ${Math.ceil(left)}…`; bar.style.width = `${(left / SECONDS) * 100}%`; }, 100);
    count.textContent = `Switching in ${SECONDS}…`; bar.style.width = '100%';
    cancel.onclick = () => finish('Staying here', 1000); now.onclick = go;
  }

  document.addEventListener('neon:open', (e) => show(e.detail));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cur) { const b = cur.el.querySelector('.btn:not(.pri)'); if (b && !b.disabled) b.click(); } });
  addEventListener('hashchange', () => { if (cur && location.hash === cur.el.dataset.to) close(); });
})();
