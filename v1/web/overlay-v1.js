'use strict';
// Neon chat overlay: a floating, draggable, resizable panel over whatever workbench is open, driven by the shared event stream
// (GET /sessions/<id>/tail, then SSE) so every screen shows the same conversation. Sending goes through POST /chat/send.
// The panel shows ONE conversation at a time and never mixes them: the main Neon chat, or, while a Writing document is open, that document's own
// session (the server keeps one per user and exact document path). Each has its own log, stream, running state, draft, files and Stop; document
// controls (state, Send, Stop, Start fresh, file upload) carry ?document=<path> so the server routes them to that document's session.
// A project's own conversation (the Projects tab, web/projects.js) is a third kind: shown while that project's tab is on screen, its controls
// carry ?project=<id> (core/projects/sessions.mjs on the server). Only the main chat shares its engine pick, unread badge and Stage.
(() => {
  const KEY = 'neon.overlay.v1', EDGE = 12, SNAP = 28;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (typeof v === 'function') n[k] = v; else if (v !== null && v !== undefined) n.setAttribute(k, v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; } })();
  const st = { runners: [], runner: saved.runner, explicit: !!saved.explicit, serverPick: null, pickDirty: false, open: !!saved.open, bx: saved.bx, by: saved.by, x: saved.x, y: saved.y, w: saved.w ?? 400, h: saved.h ?? 500, delivery: saved.delivery === 'queue' ? 'queue' : 'steer' };
  const route = window.neonChatRoute ?? { select: () => ({ key: 'main', path: null }), query: () => '' };
  // One view per conversation: its own log, event state, stream, composer draft and attached files. `V` is the view an event is being drawn into, `cur` the one on screen.
  const ENDS_THINKING = new Set(['message', 'message.delta', 'tool.call', 'run.started', 'run.finished', 'run.error']);
  const newState = () => ({ lastSeq: 0, running: false, stage: '', since: 0, userAt: 0, waiting: [], opening: false, sending: false, live: null, pace: null, speaker: null, speakTarget: null, think: null, actGroup: null, streamedTurn: false, streamedAnyText: false, tools: new Map(), seen: new Set(), asks: new Map(), lastFace: null });
  const views = new Map();
  function makeView(key, path, project = null, conversation = null) {
    const isVoice = conversation === 'voice';
    const isMoney = conversation === 'money';
    const log = el('div', { class: 'neon-log', role: 'log', 'aria-live': 'polite', 'aria-label': path ? 'Document conversation' : project ? `${project.name} conversation` : isVoice ? 'Voice conversation' : isMoney ? 'Money conversation' : 'Conversation' });
    const emptyText = path
      ? 'This is the separate Neon chat for this document. Ask about it, or say what to change; edits stay tracked.'
      : project
        ? `This is ${project.name}'s own conversation. Ask about it or say what to change; it works in ${project.home} and never mixes with your main chat.`
        : isVoice
          ? 'This is your Phone / Voice conversation. Spoken turns appear here, and you can continue them anytime.'
          : isMoney
            ? 'This is your dedicated Money Matters conversation. Ask about budgets, bills, or spending pace here.'
            : 'I am here. Ask me something, or tell me what to do.';
    const hello = el('div', { class: 'neon-empty' }, neonSprite('greet', false), el('p', { text: emptyText })); log.append(hello); // gone as soon as anything is said
    const initialSession = path || project ? null : (conversation || 'main');
    const v = { key, path, project: project?.id ?? null, projectName: project?.name ?? null, conversation, session: initialSession, log, hello, s: newState(), es: null, booted: false, engine: null, pick: null, pickDirty: false, suggestion: null, draft: '', pending: [], retryAt: 0 };
    views.set(key, v); return v;
  }
  const mainView = makeView('main', null);
  const voiceView = makeView('voice', null, null, 'voice');
  const moneyView = makeView('money', null, null, 'money');
  let selectedChat = mainView;
  let cur = mainView, V = mainView, forceMain = false, lastDocPath = null;
  const withView = (v, fn) => { const prev = V; V = v; try { return fn(); } finally { V = prev; } };
  const query = (v = cur) => (v.project ? `?project=${encodeURIComponent(v.project)}` : v.conversation ? `?conversation=${encodeURIComponent(v.conversation)}` : route.query(v.path));
  const isMain = (v) => !v.path && !v.project && v.conversation !== 'money';
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ open: st.open, bx: st.bx, by: st.by, x: st.x, y: st.y, w: st.w, h: st.h, runner: st.runner, explicit: st.explicit, delivery: st.delivery })); } catch {} };

  const pending = []; // files attached to the message being written: { name, size, kind, file, url, id, student, state: 'uploading' | 'ready' | 'failed', error }
  const badge = el('i', { class: 'neon-badge', hidden: '' });
  const bubble = el('button', { class: 'neon-bubble', type: 'button', 'aria-label': 'Open Neon chat' }, neonSprite(neonNow), badge);
  const runner = el('span', { class: 'chip', text: 'cloud', hidden: '' });
  const collapse = el('button', { class: 'neon-x', type: 'button', 'aria-label': 'Collapse chat', title: 'Collapse (Esc)', text: '–' });
  // The gear opens Settings > Engine roles (web/settings.js): which engine and model does which job. The chip beside it says who answered.
  const gear = el('button', { class: 'neon-gear', type: 'button', 'aria-label': 'Gateway settings', title: 'Gateway settings (engine roles, proposed rules, gateway rules, soul, tokens)', text: '⚙' });
  gear.addEventListener('click', () => window.neonSettings?.open());
  const title = el('b', { text: 'Neon' });
  const grab = el('div', { class: 'neon-grab', tabindex: '0', role: 'group', 'aria-label': 'Neon chat. Drag this bar to move the window, or use the arrow keys.' }, neonSprite(neonNow), title, el('span', { class: 'neon-sp' }), runner, gear, collapse);
  const chatSelect = el('select', { 'aria-label': 'Chat conversation', title: 'Choose a conversation' });
  const chatNew = el('button', { type: 'button', 'aria-label': 'New conversation', title: 'Start a new conversation in this topic', text: '+' });
  const chatManage = el('button', { type: 'button', 'aria-label': 'Manage topics and chat', title: 'Rename chat, move category, or manage topics', text: '⋯' });
  const chatControls = el('span', { class: 'neon-topic-controls' }, chatSelect, chatNew, chatManage);
  grab.insertBefore(chatControls, runner);
  document.head.append(el('style', { text: `
    .neon-topic-controls{display:inline-flex;align-items:center;gap:3px;min-width:0}
    .neon-topic-controls[hidden]{display:none}
    .neon-topic-controls select{max-width:135px;min-width:70px;height:28px;border:1px solid var(--line);border-radius:7px;background:var(--panel);color:var(--fg);font-size:.72rem}
    .neon-topic-controls button{height:28px;min-width:28px;border:1px solid var(--line);border-radius:7px;background:var(--panel);color:var(--fg);cursor:pointer}
    @media(max-width:600px){.neon-topic-controls select{max-width:90px}}
    .neon-topic-suggest{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:color-mix(in srgb,var(--accent,#6366f1) 12%,var(--panel));border-bottom:1px solid color-mix(in srgb,var(--accent,#6366f1) 35%,var(--line));font-size:.8rem}
    .neon-topic-suggest[hidden]{display:none}
    .neon-topic-suggest-a{display:inline-flex;gap:6px;flex:none}
    .neon-topic-suggest-a .btn{min-height:28px;padding:3px 9px;font-size:.76rem}
    .neon-topic-drawer{display:flex;flex-direction:column;gap:8px;padding:9px 10px;background:var(--panel2);border-bottom:1px solid var(--line);font-size:.78rem}
    .neon-topic-drawer[hidden]{display:none}
    .neon-topic-drawer-h{font:700 .66rem var(--mono);color:var(--muted);text-transform:uppercase;letter-spacing:.05em;display:flex;align-items:center;justify-content:space-between}
    .neon-topic-drawer-row{display:flex;gap:5px;align-items:center}
    .neon-topic-drawer-row input,.neon-topic-drawer-row select{flex:1 1 auto;min-width:0;height:30px;padding:0 8px;border:1px solid var(--line);border-radius:7px;background:var(--panel);color:var(--fg);font:inherit}
    .neon-topic-drawer-row .btn{height:30px;min-height:30px;padding:0 9px;font-size:.74rem;flex:none}
    .neon-topic-cat-list{display:flex;flex-direction:column;gap:5px;max-height:140px;overflow:auto}
    .neon-topic-cat-note{font-size:.7rem;color:var(--muted)}
  ` }));
  let topicData = { categories: [{ id: 'general', name: 'General' }], conversations: [{ id: 'main', categoryId: 'general', title: 'Original chat' }] };
  const topicSuggestCard = el('div', { class: 'neon-topic-suggest', role: 'region', 'aria-label': 'Topic category suggestion', hidden: '' });
  const topicDrawer = el('div', { class: 'neon-topic-drawer', role: 'region', 'aria-label': 'Manage topics and conversations', hidden: '' });
  let topicDrawerOpen = false;

  async function topicReq(url, method, body) {
    const opts = { method, credentials: 'same-origin' };
    if (body !== undefined) {
      opts.headers = { 'content-type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }

  function renderSuggestCard() {
    const sug = cur.suggestion;
    if (!sug || !cur.conversation || !cur.conversation.startsWith('chat-')) {
      topicSuggestCard.hidden = true;
      topicSuggestCard.replaceChildren();
      return;
    }
    const targetConv = cur.conversation;
    const cat = sug.category;
    const moveBtn = el('button', {
      class: 'btn pri',
      type: 'button',
      text: cat.id ? `Move to ${cat.name}` : `Create & move`,
      onclick: async () => {
        moveBtn.disabled = true;
        try {
          const chosen = cat.id ? cat : (await topicReq('/chat/topics', 'POST', { name: cat.name })).category;
          await topicReq(`/chat/conversations/${encodeURIComponent(targetConv)}/category`, 'POST', { categoryId: chosen.id });
          if (views.get(targetConv)) views.get(targetConv).suggestion = null;
          await refreshTopics();
          renderSuggestCard();
          note(`Moved to ${chosen.name}.`);
        } catch (err) {
          moveBtn.disabled = false;
          note(err.message, true);
        }
      },
    });
    const dismissBtn = el('button', {
      class: 'btn',
      type: 'button',
      text: 'Dismiss',
      onclick: () => {
        cur.suggestion = null;
        renderSuggestCard();
      },
    });
    topicSuggestCard.replaceChildren(
      el('span', { text: `Put this chat in “${cat.name}”?` }),
      el('span', { class: 'neon-topic-suggest-a' }, moveBtn, dismissBtn)
    );
    topicSuggestCard.hidden = false;
  }

  function renderTopicDrawer() {
    if (!topicDrawerOpen || chatControls.hidden) {
      topicDrawer.hidden = true;
      return;
    }
    const activeId = selectedChat.conversation || 'main';
    const activeConv = topicData.conversations.find((c) => c.id === activeId);
    const isCustomConv = activeId.startsWith('chat-') && activeConv;
    const customCats = topicData.categories.filter((c) => c.id !== 'general');

    const closeBtn = el('button', { class: 'btn', type: 'button', text: 'Done', onclick: () => { topicDrawerOpen = false; renderTopicDrawer(); } });
    const kids = [];

    if (isCustomConv) {
      const titleInput = el('input', { type: 'text', value: activeConv.title, maxlength: '72', 'aria-label': 'Conversation title', placeholder: 'Conversation title' });
      const renameBtn = el('button', {
        class: 'btn pri',
        type: 'button',
        text: 'Rename',
        onclick: async () => {
          const next = titleInput.value.trim();
          if (!next) return;
          renameBtn.disabled = true;
          try {
            await topicReq(`/chat/conversations/${encodeURIComponent(activeId)}`, 'PATCH', { title: next });
            await refreshTopics();
            renderTopicDrawer();
            note('Conversation renamed.');
          } catch (err) { note(err.message, true); } finally { renameBtn.disabled = false; }
        },
      });
      const moveSel = el('select', { 'aria-label': 'Move conversation to category' }, ...topicData.categories.map((c) => el('option', { value: c.id, text: c.name })));
      moveSel.value = activeConv.categoryId;
      moveSel.addEventListener('change', async () => {
        try {
          await topicReq(`/chat/conversations/${encodeURIComponent(activeId)}/category`, 'POST', { categoryId: moveSel.value });
          await refreshTopics();
          renderTopicDrawer();
          note('Conversation moved.');
        } catch (err) { note(err.message, true); }
      });
      kids.push(
        el('div', { class: 'neon-topic-drawer-h' }, el('span', { text: 'This conversation' }), closeBtn),
        el('div', { class: 'neon-topic-drawer-row' }, titleInput, renameBtn),
        el('div', { class: 'neon-topic-drawer-row' }, el('span', { class: 'neon-topic-cat-note', text: 'Topic:' }), moveSel)
      );
    } else {
      kids.push(el('div', { class: 'neon-topic-drawer-h' }, el('span', { text: 'Topic categories' }), closeBtn));
    }

    const newCatInput = el('input', { type: 'text', maxlength: '60', 'aria-label': 'New topic category name', placeholder: 'New topic category…' });
    const newCatBtn = el('button', {
      class: 'btn pri',
      type: 'button',
      text: 'Add topic',
      onclick: async () => {
        const name = newCatInput.value.trim();
        if (!name) return;
        newCatBtn.disabled = true;
        try {
          const { category } = await topicReq('/chat/topics', 'POST', { name });
          const { conversation } = await topicReq('/chat/conversations', 'POST', { categoryId: category.id });
          newCatInput.value = '';
          topicDrawerOpen = false;
          await refreshTopics();
          selectChat(conversation.id);
          renderTopicDrawer();
        } catch (err) { note(err.message, true); } finally { newCatBtn.disabled = false; }
      },
    });
    newCatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); newCatBtn.click(); } });
    kids.push(
      isCustomConv ? el('div', { class: 'neon-topic-drawer-h' }, el('span', { text: 'Topic categories' })) : null,
      el('div', { class: 'neon-topic-drawer-row' }, newCatInput, newCatBtn)
    );

    if (customCats.length) {
      const catList = el('div', { class: 'neon-topic-cat-list' });
      for (const cat of customCats) {
        const inp = el('input', { type: 'text', value: cat.name, maxlength: '60', 'aria-label': `Rename ${cat.name}` });
        const saveCat = el('button', {
          class: 'btn',
          type: 'button',
          text: 'Save',
          onclick: async () => {
            const next = inp.value.trim();
            if (!next || next === cat.name) return;
            saveCat.disabled = true;
            try {
              await topicReq(`/chat/topics/${encodeURIComponent(cat.id)}`, 'PATCH', { name: next });
              await refreshTopics();
              renderTopicDrawer();
            } catch (err) { note(err.message, true); } finally { saveCat.disabled = false; }
          },
        });
        const rmCat = el('button', {
          class: 'btn',
          type: 'button',
          text: '×',
          title: `Remove "${cat.name}" (its chats stay in General)`,
          'aria-label': `Remove category ${cat.name}`,
          onclick: async () => {
            rmCat.disabled = true;
            try {
              await topicReq(`/chat/topics/${encodeURIComponent(cat.id)}`, 'DELETE');
              await refreshTopics();
              renderTopicDrawer();
              note(`Removed "${cat.name}". Its conversations stay in General.`);
            } catch (err) { note(err.message, true); rmCat.disabled = false; }
          },
        });
        catList.append(el('div', { class: 'neon-topic-drawer-row' }, inp, saveCat, rmCat));
      }
      kids.push(catList, el('div', { class: 'neon-topic-cat-note', text: 'Removing a topic never deletes chats — they move back to General.' }));
    }

    topicDrawer.replaceChildren(...kids.filter(Boolean));
    topicDrawer.hidden = false;
  }

  async function refreshTopics() {
    const r = await fetch('/chat/topics', { credentials: 'same-origin' });
    if (!r.ok) throw new Error('Could not load topic chats');
    topicData = await r.json();
    const groups = topicData.categories.map((category) => {
      const group = el('optgroup', { label: category.name });
      for (const c of topicData.conversations.filter((item) => item.categoryId === category.id)) group.append(el('option', { value: c.id, text: c.title }));
      return group;
    });
    const voiceGroup = el('optgroup', { label: 'Phone' }, el('option', { value: 'voice', text: 'Voice' }));
    chatSelect.replaceChildren(...groups, voiceGroup);
    chatSelect.value = selectedChat.conversation || 'main';
    let remembered = null;
    try { remembered = localStorage.getItem('neon.chat.selected'); } catch {}
    if (selectedChat === mainView && remembered && (remembered === 'voice' || topicData.conversations.some((c) => c.id === remembered))) {
      selectChat(remembered);
    }
    if (topicDrawerOpen) renderTopicDrawer();
  }
  async function suggestCategoryFor(v, text) {
    if (!v.conversation || !v.conversation.startsWith('chat-') || text.startsWith('/')) return;
    const current = topicData.conversations.find((item) => item.id === v.conversation);
    if (current?.title !== 'New chat') return;
    await refreshTopics();
    const { category } = await topicReq('/chat/topics/suggest', 'POST', { text });
    if (!category?.name || category.name === 'General' || (category.id && category.id === current.categoryId)) return;
    v.suggestion = { category };
    if (v === cur) renderSuggestCard();
  }
  function selectChat(id) {
    if (id === 'voice') {
      selectedChat = voiceView;
    } else {
      const c = topicData.conversations.find((item) => item.id === id);
      if (!c) return;
      selectedChat = id === 'main' ? mainView : views.get(id) ?? makeView(id, null, null, id);
    }
    try { localStorage.setItem('neon.chat.selected', id); } catch {}
    if (cur === mainView || cur === voiceView || cur.conversation?.startsWith('chat-')) switchTo(selectedChat);
    chatSelect.value = id;
    if (topicDrawerOpen) renderTopicDrawer();
  }
  chatSelect.addEventListener('change', () => selectChat(chatSelect.value));
  chatNew.addEventListener('click', async () => {
    try {
      const current = topicData.conversations.find((c) => c.id === (selectedChat.conversation || 'main'));
      const { conversation } = await topicReq('/chat/conversations', 'POST', { categoryId: current?.categoryId || 'general' });
      await refreshTopics(); selectChat(conversation.id);
    } catch (err) { note(err.message, true); }
  });
  chatManage.addEventListener('click', () => {
    topicDrawerOpen = !topicDrawerOpen;
    renderTopicDrawer();
  });
  window.neonActiveConversation = () => selectedChat.conversation || 'main';
  window.neonVisibleChatScope = () => cur.session || (cur.project ? `proj-${cur.project}` : cur.conversation || 'main');
  refreshTopics().catch(() => {});
  const ta = el('textarea', { class: 'neon-ta', rows: '1', placeholder: 'Ask, or tell it what to do…', 'aria-label': 'Message to Neon', maxlength: '8000' });
  const autoGrowTa = () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(132, Math.max(36, ta.scrollHeight))}px`;
  };
  ta.addEventListener('input', autoGrowTa);
  const send = el('button', { class: 'btn pri neon-send', type: 'submit', title: 'Send message', 'aria-label': 'Send message', text: '↑' });
  const stop = el('button', { class: 'btn neon-stop', type: 'button', title: 'Stop', 'aria-label': 'Stop', text: '■', hidden: '' });
  // Shown while the private model is working: is a message sent now read after its current step, or after the whole turn?
  const deliveryBtn = el('button', { class: 'btn neon-delivery', type: 'button', hidden: '' });
  const pick = el('select', { class: 'neon-pick', 'aria-label': 'Which assistant answers', title: 'Which assistant answers' });
  const mic = el('button', { class: 'btn neon-mic', type: 'button', title: 'Talk to Neon', 'aria-label': 'Talk to Neon', text: '🎙' });
  const voicePrefs = window.NeonSpeaker?.createVoicePrefs({ neonVoice: window.NeonVoice }) ?? null;
  if (voicePrefs) {
    window.neonVoicePrefs = voicePrefs;
    window.neonVoiceOutputRoute = (r) => voicePrefs.setOutputRoute(r);
    voicePrefs.subscribe(() => {
      if (!voicePrefs.shouldSpeak()) views.forEach((v) => v.s.speaker?.stop({ flush: true }));
    });
  }
  const status = el('div', { class: 'neon-status', role: 'status' });
  // What the run is doing right now, with a timer. Its own line, because hints and errors rewrite the status line below it.
  const progressText = el('span', { role: 'status' }), progressTime = el('span', { class: 'neon-progress-time', 'aria-hidden': 'true' });
  const progress = el('div', { class: 'neon-progress', hidden: '' }, el('i', { 'aria-hidden': 'true' }), progressText, progressTime);
  document.head.append(el('style', { text: '.neon-progress{display:flex;align-items:center;gap:8px;padding:4px 12px;font-size:.84rem;color:var(--fg)}.neon-progress[hidden]{display:none}.neon-progress i{width:9px;height:9px;flex:none;border-radius:50%;background:var(--accent);animation:neon-progress-pulse .8s ease-in-out infinite alternate}.neon-progress-time{color:var(--muted);font-variant-numeric:tabular-nums}@keyframes neon-progress-pulse{from{opacity:.2}to{opacity:1}}@media (prefers-reduced-motion:reduce){.neon-progress i{animation:none}}.neon-detail{margin-top:6px;border:1px solid var(--line);border-radius:10px;background:var(--panel2);font-size:.9rem}.neon-detail[hidden]{display:none}.neon-detail-btn{cursor:pointer;list-style:none;padding:6px 10px;font:600 .8rem var(--sans);color:var(--accent);user-select:none;display:flex;align-items:center;gap:6px}.neon-detail-btn::-webkit-details-marker{display:none}.neon-detail-btn::before{content:"▸";font-size:.74rem;transition:transform .12s}.neon-detail[open] .neon-detail-btn::before{transform:rotate(90deg)}.neon-detail-body{padding:0 10px 9px;white-space:pre-wrap;word-break:break-word;border-top:1px solid var(--line);padding-top:8px}' }));
  const note = (t, bad = false) => { status.textContent = t; status.classList.toggle('bad', bad); }; // the one line under the log: hints and errors
  const attach = el('button', { class: 'btn neon-attach', type: 'button', title: 'Attach images or files (you can also drop or paste them)', 'aria-label': 'Attach an image or file', text: '📎' });
  const picker = el('input', { type: 'file', multiple: '', hidden: '', tabindex: '-1', 'aria-hidden': 'true', accept: 'image/png,image/jpeg,image/gif,image/webp,application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,.txt,.md,.csv,.tsv,.json,.log,.yaml,.yml,.xml,.html,.tex,.bib,.py,.js,.sql' });
  const chips = el('div', { class: 'neon-chips', hidden: '', 'aria-label': 'Attached files' });
  const inputRow = el('div', { class: 'neon-input-row' }, attach, ta, deliveryBtn, stop, send);
  const form = el('form', { class: 'neon-form' }, chips, inputRow, picker, el('div', { class: 'neon-btns' }, pick, mic, el('span', { class: 'neon-sp' })));
  const panel = el('section', { class: 'neon-panel', role: 'dialog', 'aria-label': 'Neon chat', hidden: '' }, grab, mainView.log, progress, status, form);
  window.neonSlashMenu?.attach(ta, { api: (...a) => api(...a), el }); // the "/" list (web/slash-menu.js); api is defined further down
  document.body.append(bubble, panel);
  // Which conversation is on screen, and the one control that changes it while a document is open (the main chat is never mixed into the document's).
  const scopeText = el('span', { class: 'neon-scope-t' }), scopeBtn = el('button', { class: 'btn neon-scope-b', type: 'button' });
  const documentScopeLabel = el('div', { class: 'neon-status neon-scope', role: 'status', hidden: '' }, scopeText, scopeBtn);
  panel.insertBefore(documentScopeLabel, mainView.log);
  panel.insertBefore(topicDrawer, mainView.log);
  panel.insertBefore(topicSuggestCard, mainView.log);
  scopeBtn.addEventListener('click', () => { forceMain = !forceMain; syncView(); ta.focus(); });
  // Keeps the visible conversation in step with the open document, project, or Money page.
  const updateDocumentScope = () => {
    const open = window.neonActiveDocument?.(), doc = open && typeof open.path === 'string' && open.path ? open : null;
    if ((doc?.path ?? null) !== lastDocPath) { lastDocPath = doc?.path ?? null; forceMain = false; } // a different document starts on its own chat
    const proj = window.neonActiveProject?.() ?? null;
    const onMoney = location.hash.replace(/^#\/?/, '').split('?')[0] === 'money';
    const sel = proj
      ? { key: `proj:${proj.id}`, path: null }
      : doc
        ? route.select(doc, forceMain)
        : onMoney
          ? { key: 'money', path: null }
          : { key: selectedChat.key, path: null };
    if (sel.key === 'main') sel.key = selectedChat.key;
    if (sel.key !== cur.key) {
      const next = sel.key === 'money' ? moneyView : (views.get(sel.key) ?? makeView(sel.key, sel.path, proj));
      switchTo(next);
    }
    chatControls.hidden = !!proj || !!cur.path || cur.conversation === 'money';
    if (chatControls.hidden && topicDrawerOpen) { topicDrawerOpen = false; renderTopicDrawer(); }
    const name = doc?.path.split('/').pop();
    documentScopeLabel.hidden = !doc || !!proj;
    if (doc) {
      scopeText.textContent = cur.path ? `Document chat: ${name}${doc.dirty ? ' (save edits before sending)' : ''}. Separate from your main Neon chat.` : `Main Neon chat. "${name}" is open, but nothing about it is shared here.`;
      scopeBtn.textContent = cur.path ? 'Main chat' : 'Document chat'; scopeBtn.title = cur.path ? 'Switch to your main Neon chat' : `Switch to the chat for ${name}`;
    }
    if (!cur.booted) bootView(cur); // a conversation that could not load is tried again (bootView waits a few seconds between tries)
    return sel;
  };
  const syncView = updateDocumentScope;
  setInterval(() => { if (!panel.hidden) updateDocumentScope(); }, 1000); ta.addEventListener('focus', updateDocumentScope);

  // ---- placement
  const clamp = () => {
    st.w = Math.min(Math.max(st.w, 300), innerWidth - 2 * EDGE); st.h = Math.min(Math.max(st.h, 260), innerHeight - 2 * EDGE);
    if (st.x == null) { st.x = innerWidth - st.w - 24; st.y = innerHeight - st.h - 24; }
    st.x = Math.min(Math.max(st.x, EDGE), Math.max(EDGE, innerWidth - st.w - EDGE)); st.y = Math.min(Math.max(st.y, EDGE), Math.max(EDGE, innerHeight - st.h - EDGE));
  };
  const place = () => { clamp(); Object.assign(panel.style, { left: `${st.x}px`, top: `${st.y}px`, width: `${st.w}px`, height: `${st.h}px` }); };
  const snap = () => { // snap to a nearby viewport edge on release
    if (st.x < SNAP + EDGE) st.x = EDGE; if (st.y < SNAP + EDGE) st.y = EDGE;
    if (innerWidth - (st.x + st.w) < SNAP + EDGE) st.x = innerWidth - st.w - EDGE; if (innerHeight - (st.y + st.h) < SNAP + EDGE) st.y = innerHeight - st.h - EDGE;
  };
  let drag = null, docked = null;
  grab.addEventListener('pointerdown', (e) => { if (docked || e.target.closest('button, select')) return; drag = { dx: e.clientX - st.x, dy: e.clientY - st.y }; grab.setPointerCapture(e.pointerId); grab.classList.add('drag'); });
  grab.addEventListener('pointermove', (e) => { if (!drag) return; st.x = e.clientX - drag.dx; st.y = e.clientY - drag.dy; place(); });
  grab.addEventListener('pointerup', () => { if (!drag) return; drag = null; grab.classList.remove('drag'); snap(); place(); persist(); });
  grab.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 80 : 24, mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (mv) { e.preventDefault(); st.x += mv[0]; st.y += mv[1]; place(); persist(); } else if (e.key === 'Home') { st.x = st.y = undefined; place(); persist(); }
  });
  let rz; new ResizeObserver(() => { if (panel.hidden || drag || docked) return; clearTimeout(rz); rz = setTimeout(() => { const r = panel.getBoundingClientRect(); st.w = Math.round(r.width); st.h = Math.round(r.height); persist(); }, 200); }).observe(panel);
  addEventListener('resize', () => { if (!panel.hidden && !docked) place(); });

  const setOpen = (v) => {
    st.open = v; panel.hidden = !v; bubble.hidden = v; persist();
    if (v) { place(); updateDocumentScope(); scrollEnd(); ta.focus(); markRead(); } else bubble.focus({ preventScroll: true });
  };
  // The launcher moves independently of the chat panel, with mouse, touch or keys.
  bubble.title = 'Open Neon chat. Drag to move, or use the arrow keys.';
  bubble.setAttribute('aria-label', 'Open Neon chat. Drag or use arrow keys to move.');
  Object.assign(bubble.style, { touchAction: 'none', userSelect: 'none', cursor: 'grab' });
  const placeBubble = () => {
    if (st.bx == null || st.by == null) return;
    const r = bubble.getBoundingClientRect();
    st.bx = Math.min(Math.max(EDGE, st.bx), Math.max(EDGE, innerWidth - (r.width || 54) - EDGE));
    st.by = Math.min(Math.max(EDGE, st.by), Math.max(EDGE, innerHeight - (r.height || 54) - EDGE));
    Object.assign(bubble.style, { left: st.bx + 'px', top: st.by + 'px', right: 'auto', bottom: 'auto' });
  };
  let bubbleDrag = null, suppressBubbleClick = false;
  bubble.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    const r = bubble.getBoundingClientRect();
    suppressBubbleClick = false;
    bubbleDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
    bubble.setPointerCapture(e.pointerId);
  });
  bubble.addEventListener('pointermove', (e) => {
    if (!bubbleDrag || e.pointerId !== bubbleDrag.id) return;
    const dx = e.clientX - bubbleDrag.x, dy = e.clientY - bubbleDrag.y;
    if (!bubbleDrag.moved && Math.hypot(dx, dy) < 5) return;
    bubbleDrag.moved = true;
    st.bx = bubbleDrag.left + dx; st.by = bubbleDrag.top + dy;
    bubble.style.cursor = 'grabbing';
    placeBubble();
  });
  const finishBubbleDrag = (e) => {
    if (!bubbleDrag || e.pointerId !== bubbleDrag.id) return;
    suppressBubbleClick = bubbleDrag.moved;
    bubbleDrag = null; bubble.style.cursor = 'grab'; persist();
  };
  bubble.addEventListener('pointerup', finishBubbleDrag);
  bubble.addEventListener('pointercancel', finishBubbleDrag);
  bubble.addEventListener('lostpointercapture', finishBubbleDrag);
  bubble.addEventListener('click', (e) => {
    if (suppressBubbleClick && e.detail !== 0) { suppressBubbleClick = false; e.preventDefault(); return; }
    suppressBubbleClick = false; setOpen(true);
  });
  bubble.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 80 : 24;
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!mv) return;
    e.preventDefault();
    const r = bubble.getBoundingClientRect();
    st.bx = r.left + mv[0]; st.by = r.top + mv[1]; placeBubble(); persist();
  });
  addEventListener('resize', placeBubble);
  placeBubble();
  collapse.addEventListener('click', () => setOpen(false));
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !docked) setOpen(false); });
  grab.addEventListener('keydown', (e) => { if (docked) e.stopImmediatePropagation(); }, true);

  // ---- rendering
  const scrollEnd = (v = cur) => { v.log.scrollTop = v.log.scrollHeight; };
  const nearEnd = (v = V) => v.log.scrollHeight - v.log.scrollTop - v.log.clientHeight < 80;
  const add = (node) => { const stick = nearEnd(); V.hello.remove(); V.log.append(node); if (stick) scrollEnd(V); return node; };
  // Retain native block anchors so the stored final answer can repair dropped
  // streaming chunks without removing intervening user/approval cards.
  const activity = (node, ids = []) => {
    if (V.s.running) (V.s.turnNodes ??= new Map()).set(node, ids.filter(Boolean));
    return add(node);
  };
  // One assistant reply = a round face of the current pose + its bubble. Only the newest reply's face follows Neon's state (data-follow); older ones rest on idle.
  // Copy button under each message (the live text is rewritten while it streams, so selecting by hand is unreliable). Falls back to execCommand off https.
  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; } catch {
      const t = el('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.append(t); t.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch {} t.remove(); return ok;
    }
  };
  // "Word" on a draft card: the .docx is built here in the browser (web/ui/docx.js) and downloaded, one page per draft.
  const saveWord = window.NeonDocx ? async (name, pages) => {
    const url = URL.createObjectURL(new Blob([window.NeonDocx.build(pages)], { type: window.NeonDocx.DOCX_TYPE }));
    const a = el('a', { href: url, download: `${name}.docx`, hidden: '' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    return true;
  } : null;
  const copyBtn = (getText) => el('button', { class: 'neon-copy', type: 'button', title: 'Copy message', 'aria-label': 'Copy message', text: 'Copy', onclick: async (e) => {
    const btn = e.currentTarget, ok = await copyText(getText() ?? '');
    btn.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  } });
  // The thinking card: a collapsed <details> whose one-line summary shows the label and the tail of what was thought so far (aria-hidden: a live region must not
  // read out every fragment); opening it shows the whole text, selectable and copyable. `live` cards pulse until done().
  const thinkCard = (text = '', live = false) => {
    const peek = el('span', { class: 'think-peek', 'aria-hidden': 'true' }), body = el('div', { class: 'neon-think-body' });
    const t = { text: '', el: null, set(s) { t.text = s; body.textContent = s; const flat = s.replace(/\s+/g, ' ').trim(); peek.textContent = flat.length > 140 ? `…${flat.slice(-139)}` : flat; }, done() { t.el.classList.remove('live'); } };
    t.el = el('details', { class: `neon-think${live ? ' live' : ''}` }, el('summary', {}, el('span', { class: 'think-label', text: 'Thinking' }), peek), body, copyBtn(() => t.text));
    t.set(text); return t;
  };
  // Compact collapsible tool-action group placed chronologically between text bubbles.
  const actionGroup = (live = false) => {
    const titleEl = el('span', { class: 'nag-title', text: 'Working…' });
    const countEl = el('span', { class: 'nag-count', text: '0' });
    const listEl = el('div', { class: 'nag-list' });
    const root = el('details', { class: `neon-act-group${live ? ' live' : ''}` },
      el('summary', {}, el('span', { class: 'nag-chev', 'aria-hidden': 'true', text: '▸' }), titleEl, countEl),
      listEl);
    const items = [];
    let ended = false;
    const shortName = (name) => {
      const clean = toolLabel(name);
      return clean.length > 34 ? `${clean.slice(0, 33)}…` : clean;
    };
    const refresh = () => {
      const total = items.length;
      countEl.textContent = String(total);
      const pendingItem = [...items].reverse().find((x) => x.ok === null);
      const anyFail = items.some((x) => x.ok === false);
      const uniq = [...new Set(items.map((x) => shortName(x.name)))];
      const preview = uniq.slice(0, 3).join(', ') + (uniq.length > 3 ? ` +${uniq.length - 3}` : '');
      if (pendingItem && !ended) {
        titleEl.textContent = `Running · ${shortName(pendingItem.name)}`;
        root.classList.add('live');
      } else {
        titleEl.textContent = `${total} action${total === 1 ? '' : 's'} · ${preview} ${anyFail ? '✗' : pendingItem ? '· incomplete' : '✓'}`;
        root.classList.remove('live');
        root.classList.toggle('bad', anyFail);
        root.classList.toggle('ok', !anyFail && !pendingItem && total > 0);
      }
    };
    return {
      el: root,
      items,
      addTool(name, ok = null, id = null, parentId = null) {
        if (id && items.some((x) => x.id === id)) return items.find((x) => x.id === id);
        const row = el('div', { class: `neon-act${ok === true ? ' ok' : ok === false ? ' bad' : ''}`, text: `${toolLabel(name)}${ok === true ? ' ✓' : ok === false ? ' ✗' : ''}` });
        listEl.append(row);
        if (parentId) { row.classList.add('nested'); row.style.marginLeft = '1rem'; }
        if (id) row.dataset.callId = id;
        const item = { name, ok, row, id, parentId };
        items.push(item);
        refresh();
        return item;
      },
      settleTool(name, ok, id = null) {
        const item = id ? items.find((x) => x.id === id) : items.find((x) => x.name === name && x.ok === null);
        if (!item) return false;
        item.ok = typeof ok === 'boolean' ? ok : null;
        item.row.classList.toggle('ok', item.ok === true); item.row.classList.toggle('bad', item.ok === false);
        item.row.textContent = `${toolLabel(item.name)} ${item.ok === true ? '✓' : item.ok === false ? '✗' : '· incomplete'}`;
        refresh();
        return true;
      },
      done() {
        ended = true;
        for (const item of items) if (item.ok === null) item.row.textContent = `${toolLabel(item.name)} · incomplete`;
        refresh();
      },
    };
  };
  const renderAssistantBlocks = (who, blocks) => {
    let curGroup = null;
    for (const b of blocks) {
      if (b.type === 'tool') {
        if (!curGroup) {
          curGroup = actionGroup(false);
          activity(curGroup.el, [b.id]);
        }
        const ids = V.s.turnNodes?.get(curGroup.el); if (ids && b.id && !ids.includes(b.id)) ids.push(b.id);
        curGroup.addTool(b.name || 'tool', typeof b.ok === 'boolean' ? b.ok : null, b.id, b.parentId);
      } else if (b.type === 'thinking') {
        if (curGroup) curGroup.done();
        curGroup = null; activity(thinkCard(b.text || '', false).el, [b.id]);
      } else if (b.type === 'text' && b.text && String(b.text).trim()) {
        if (curGroup) { curGroup.done(); curGroup = null; }
        addReply('neon-m', who, String(b.text), b.id);
      }
    }
    if (curGroup) curGroup.done();
  };
  const layoutSplit = (text) => {
    const split = window.NeonPacer?.splitReply(text) ?? { head: text, detail: '', hasDetail: false };
    if (window.NeonReplyParts?.parse(split.head).questions.length) return { head: '', detail: [split.head, split.detail].filter(Boolean).join('\n\n'), hasDetail: true };
    return split;
  };
  const addReply = (cls, who, text = '', blockId = V.s.textId) => {
    V.s.lastFace?.removeAttribute('data-follow'); V.s.lastFace?.setAttribute('data-state', 'idle');
    const face = neonSprite(neonNow); face.classList.add('face'); V.s.lastFace = face;
    const split = layoutSplit(text);
    const bubble = el('div', { class: cls, title: `Answered by ${who}`, text: split.head });
    const detailBody = el('div', { class: 'neon-detail-body', text: split.detail });
    const summary = el('summary', { class: 'neon-detail-btn', text: 'Read the rest' });
    const detailEl = el('details', { class: 'neon-detail', ...(split.hasDetail ? {} : { hidden: '' }) }, summary, detailBody);
    // Once the reply is complete, its detail is laid out (web/ui/reply-parts.js): all of it goes on screen under the head, plans, drafts and key
    // details as cards, then what the assistant needs from you in its own bubble. Only checks and background stay collapsed. While it streams it is plain text.
    const cards = el('div', { class: 'neon-cards', hidden: '' }), askSlot = el('div', { class: 'neon-ask-slot' });
    let rawDetail = split.detail;
    let rawReply = text;
    const paintParts = () => {
      let parts = null;
      try { parts = window.NeonReplyParts?.mount(rawDetail, bubble.textContent, { copy: copyText, word: saveWord }); } catch (e) { console.warn('reply parts', e); }
      if (!parts) { detailBody.textContent = rawDetail; detailEl.hidden = !rawDetail; return; }
      cards.replaceChildren(...parts.cards); cards.hidden = !parts.cards.length; cards.dataset.say = parts.say;
      detailBody.replaceChildren(...(parts.rest ? [parts.rest] : [])); detailEl.hidden = !parts.rest;
      summary.textContent = 'Checks and background'; detailEl.open = false;
      askSlot.replaceChildren(...(parts.ask ? [parts.ask] : []));
    };
    bubble._detail = {
      record(chunk) { rawReply += chunk; },
      append(chunk) {
        if (!chunk) return;
        rawDetail += chunk;
        detailEl.hidden = false; detailEl.open = true; summary.textContent = 'Reply';
        detailBody.textContent += chunk;
      },
      text: () => rawDetail,
      finish() {
        const complete = layoutSplit(rawReply);
        bubble.textContent = complete.head;
        bubble.hidden = !complete.head.trim();
        rawDetail = complete.detail;
        if (rawDetail.trim()) paintParts();
      }, // the reply is sealed: no more text is coming
    };
    bubble.hidden = Boolean(text) && !split.head.trim();
    if (split.hasDetail) paintParts(); // a reply that arrives whole (history, a finished message) is split at once
    const fullCopy = () => rawReply;
    activity(el('div', { class: 'neon-r' }, face, el('div', { class: 'neon-mw' }, bubble, cards, askSlot, detailEl, copyBtn(fullCopy))), [blockId]);
    return bubble;
  };
  const human = (s) => (s == null ? '' : s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`);
  const toolLabel = (t) => { const m = /^mcp__(.+?)__(.+)$/.exec(t); return m ? `${m[1]} · ${m[2]}` : t; };
  const labelOf = (id) => ({ opencode: 'OpenCode', codex: 'Codex', claude: 'Claude', 'claude-code': 'Claude' })[id] ?? st.runners.find((r) => r.id === id)?.label ?? id ?? 'Assistant'; // an engine name: only ever shown on hover
  const klassOf = (id) => st.runners.find((r) => r.id === id)?.klass ?? 'cloud';
  const hint = () => {
    const r = st.runners.find((x) => x.id === st.runner);
    if (r?.klass !== 'local' && pending.some((p) => p.state === 'ready' && p.student)) return note('A file here is marked private, so only the private model can see it. Press its label to change that.');
    note(r?.klass === 'local' ? 'Private mode runs on your own GPU: the first reply can take up to a minute.' : '');
  };
  // The header chip: which role, engine and model answered ("coder · OpenCode · local/deep"), coloured private or cloud. `d` is the run.started
  // data (role, engine, model, class), or the manager's current/lastRun record. It stays after the run so the header always says who answered last.
  const idlePlaceholder = () => (cur.path ? 'Ask about this document, or say what to change…' : cur.project ? `Message ${cur.projectName} (stays in this project)…` : cur.conversation === 'voice' ? 'Continue your Voice conversation…' : cur.conversation === 'money' ? 'Ask about Money Matters…' : 'Ask, or tell it what to do…');
  const paintDelivery = () => {
    const queued = st.delivery === 'queue';
    deliveryBtn.hidden = !(cur.s.running && cur.engine?.d?.class === 'local' && cur.engine?.d?.capabilities?.steering !== false);
    deliveryBtn.textContent = queued ? 'Queue' : 'Steer';
    ta.placeholder = deliveryBtn.hidden ? idlePlaceholder() : queued ? 'Next up…' : 'Add to it…'; // the button narrows the box on a phone: keep this short
    deliveryBtn.title = queued ? 'Queue: read after this whole turn ends. Press to steer instead.' : 'Steer: read after the current step. Press to queue instead.';
    deliveryBtn.setAttribute('aria-label', `${queued ? 'Queue' : 'Steer'}: press to change how a message sent now is delivered`);
  };
  deliveryBtn.addEventListener('click', () => {
    st.delivery = st.delivery === 'queue' ? 'steer' : 'queue';
    persist(); paintDelivery();
    note(st.delivery === 'queue' ? 'New messages will wait until this turn ends.' : 'New messages will be read after the current step.');
  });
  const showEngine = (id, d = {}) => { V.engine = { id, d }; V.answered = true; if (V === cur) { paintEngine(); paintDelivery(); } }; // remembered per conversation: the header always says who answered THIS one last
  const paintEngine = () => {
    if (!cur.engine) { runner.hidden = true; return; }
    const { id, d } = cur.engine;
    const k = d.class ?? d.klass ?? klassOf(id), model = d.model || 'default model';
    runner.textContent = labelOf(id);
    runner.title = `Answered by ${labelOf(id)}${d.role ? `, as the ${d.role} role` : ''}, model: ${model}. ${k === 'local' ? 'Private: runs on your own GPU.' : 'Cloud.'}`;
    runner.className = `chip ${k === 'local' ? 'ok' : 'warn'}`; runner.hidden = false;
  };
  // One assistant. The picker is about the one thing that matters: cloud (fast) or private (local, for student data and anything else cloud engines should not see). Specific engines are an advanced detail.
  function fillPicker(state) {
    st.runners = state.runners ?? [];
    const usable = (r) => r && r.ok !== false;
    const priv = st.runners.find((r) => r.klass === 'local');
    // Migrate the old Neon alias, retaining explicit engine and Private choices.
    if (!st.explicit && st.runner !== priv?.id) st.runner = 'auto';
    const adv = st.runners; // every engine by name, so Claude, Codex and OpenCode can be picked specifically
    if (st.runner !== 'auto' && !usable(st.runners.find((r) => r.id === st.runner))) { st.runner = 'auto'; st.explicit = false; }
    // Neon routes each turn; Private and explicit choices retain engine IDs.
    const opt = (r, text, title, value = r.id) => { const o = el('option', { value, text, title: r.ok === false ? `Not available: ${r.reason}` : title }); if (r.ok === false) o.disabled = true; return o; };
    const alias = (r) => (r === priv ? ' Same engine as "Neon · Private".' : '');
    pick.replaceChildren(...[el('option', { value: 'auto', text: 'Neon', title: 'Chooses an engine using the task, plan usage and local queue.' }), priv && opt(priv, 'Neon · Private', 'Runs on your own GPU, slower to start. Use it for student data or anything else cloud engines should not see.'),
      adv.length ? el('optgroup', { label: 'Engine' }, ...adv.map((r) => opt(r, labelOf(r.id), `${r.note ?? ''}${r.capabilities?.structuredTools === false ? ' Text-only activity; no native tool cards.' : ''}${r.capabilities?.steering === false ? ' Mid-turn steering unavailable.' : ''}${alias(r)}`.trim(), `engine:${r.id}`))) : null].filter(Boolean));
    pick.value = st.explicit ? `engine:${st.runner}` : st.runner;
    if (pick.selectedIndex < 0 || pick.value === '') { st.explicit = false; pick.value = st.runner; }
    window.dispatchEvent(new CustomEvent('neon:pick-updated'));
  }
  pick.addEventListener('change', () => {
    st.explicit = pick.value.startsWith('engine:');
    st.runner = pick.value.replace(/^engine:/, '');
    cur.pick = { runner: st.runner, explicit: st.explicit };
    persist(); hint(); pushPick(cur); window.dispatchEvent(new CustomEvent('neon:pick-updated'));
  });
  // Each conversation owns its own engine pick, persisted per scope via GET/PUT /chat/pick.
  const samePick = (a, b) => !!a && !!b && a.runner === b.runner && !!a.explicit === !!b.explicit;
  const takePick = (p, v = cur) => {
    v.pick = { runner: p.runner || 'auto', explicit: !!p.explicit };
    if (v === cur) {
      st.serverPick = v.pick;
      st.runner = v.pick.runner;
      st.explicit = v.pick.explicit;
      persist();
    }
  };
  const applyPick = (p, v = cur) => {
    if (!p || v.pickDirty || samePick(p, v.pick)) return false;
    takePick(p, v);
    if (v === cur) {
      if (st.runners.length) fillPicker({ runners: st.runners });
      hint();
    }
    return true;
  };
  async function pushPick(v = cur) {
    v.pickDirty = true;
    const want = { runner: v.pick?.runner || st.runner || 'auto', explicit: Boolean(v.pick ? v.pick.explicit : st.explicit) };
    try {
      const r = await api(`/chat/pick${query(v)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(want) });
      if (r.ok) {
        const savedPick = (await r.json()).pick;
        v.pick = savedPick;
        if (v === cur) st.serverPick = savedPick;
        if (samePick(want, v.pick)) v.pickDirty = false;
      } else if (r.status === 400 || r.status === 404) v.pickDirty = false;
    } catch {}
  }
  let pickSync = null;
  const syncPick = (v = cur) => pickSync ??= (async () => {
    if (v.pickDirty) return pushPick(v);
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 2500);
    try {
      const r = await api(`/chat/pick${query(v)}`, { signal: ctl.signal }); if (!r.ok) return;
      const { pick: p } = await r.json();
      if (!p) return pushPick(v);
      if (applyPick(p, v) && v === cur) note(`Now answering: ${pick.selectedOptions[0]?.text ?? 'Neon'} (picked on another device).`);
    } catch {} finally { clearTimeout(t); }
  })().finally(() => { pickSync = null; });
  // Running state belongs to the conversation: Stop, the working note and Neon's face follow the one on screen only.
  const paintRunning = () => { const v = cur.s.running; stop.hidden = !v; runner.hidden = !v && !cur.answered; note(''); paintProgress(); paintDelivery(); if (v) setNeonState('thinking'); else if (neonNow === 'thinking' || neonNow === 'working' || neonNow === 'speaking') setNeonState('idle'); };
  const setRunning = (v) => {
    const s = V.s; s.running = v;
    if (!v) { s.stage = ''; s.since = 0; s.userAt = 0; s.waiting = []; }
    else if (!s.since) s.since = s.userAt || Date.now(); // counted from the message, so a chat opened mid-run shows the real wait
    if (V === cur) paintRunning();
  };
  let progressTick = null;
  const paintProgress = () => {
    const s = cur.s, label = s.running ? s.stage || 'Working…' : s.sending ? 'Sending…' : s.opening ? 'Opening this chat…' : '';
    const secs = s.running && s.since ? Math.max(0, Math.round((Date.now() - s.since) / 1000)) : 0;
    progress.hidden = !label;
    if (progressText.textContent !== label) progressText.textContent = label;
    progressTime.textContent = secs < 1 ? '' : secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
    if (s.running && !progressTick) progressTick = setInterval(paintProgress, 1000);
    else if (!s.running && progressTick) { clearInterval(progressTick); progressTick = null; }
  };
  const setStage = (text) => { V.s.stage = text; if (V === cur) paintProgress(); };
  const toolPhrase = (tool = '') => {
    const name = String(tool).replace(/^subagent · /, '');
    if (/^mcp__memory/.test(name)) return 'Searching memory…';
    if (/^(Read|Glob|Grep)$/.test(name)) return 'Reading files…';
    if (name === 'Bash') return 'Running a command…';
    if (/^(Edit|Write|NotebookEdit)$/.test(name)) return 'Editing files…';
    return `Using ${toolLabel(name)}…`;
  };

  const fresh = (ev) => Date.now() - Date.parse(ev?.at) < 20000; // only live events move Neon's face; replayed history does not
  // Streamed reply text goes on screen at reading pace (web/ui/pacer.js, 250 words a minute), a whole word at a time, not as fast as the engine sends it.
  // The final message does not rewrite the bubble, so every event that ends or breaks the live text flushes the pacer first (PACE_FLUSH, below);
  // replayed history, a conversation off screen, a hidden tab and prefers-reduced-motion all show text at once.
  const PACE_FLUSH = new Set(['message', 'tool.call', 'thought.delta', 'ask.question', 'run.started', 'run.finished', 'run.error']);
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const speakerFor = (v) => v.s.speaker ??= (() => {
    if (!window.NeonSpeaker || !voicePrefs) return null;
    const reveal = (text) => {
      const target = v.s.speakTarget || v.s.live;
      if (!target || !text) return;
      target.textContent += text;
      if (nearEnd(v)) scrollEnd(v);
    };
    return window.NeonSpeaker.createSpeaker({
      prefs: voicePrefs,
      neonVoice: window.NeonVoice,
      mood: () => v.s.mood?.mood(window.neonApprovals?.waiting(v.project)) ?? '',
      onReveal: reveal,
      onNotice: (reason) => { if (v === cur && reason) note(reason); },
      onState: (state) => {
        if (v !== cur) return;
        if (state === 'speaking') setNeonState('speaking');
        else if (!v.s.running && neonNow === 'speaking') setNeonState('idle');
      },
    });
  })();
  const paceFor = (v) => v.s.pace ??= (() => {
    const writeHead = (text) => { const live = v.s.live; if (!live || !text) return; live.textContent += text; if (nearEnd(v)) scrollEnd(v); };
    const writeDetail = (text) => { const live = v.s.live; if (!live || !text) return; live._detail?.append(text); if (nearEnd(v)) scrollEnd(v); };
    const wordPacer = window.NeonPacer?.createPacer({
      write: writeHead,
      wpm: () => voicePrefs?.get().wpm ?? 250,
      instant: () => document.hidden || !!reduceMotion?.matches,
    }) ?? { push: writeHead, pushNow: writeHead, flush: () => false, pending: () => false };
    let mode = 'pace'; // 'pace' | 'speak' | 'now'
    let splitter = null;
    const ensureSplitter = () => {
      if (splitter) return splitter;
      splitter = window.NeonPacer?.createDetailSplitter
        ? window.NeonPacer.createDetailSplitter({
          onHead: (h) => {
            if (mode === 'now') writeHead(h);
            else if (mode === 'speak') speakerFor(v)?.push(h);
            else wordPacer.push(h);
          },
          onDetail: writeDetail,
          onSplit: () => {
            if (mode === 'speak') speakerFor(v)?.finishHead();
          },
        })
        : { push: (t) => (mode === 'now' ? writeHead(t) : mode === 'speak' ? speakerFor(v)?.push(t) : wordPacer.push(t)), flush: () => {} };
      return splitter;
    };
    return {
      push(text) {
        const sp = speakerFor(v);
        if (sp?.active()) {
          if (v.s.live && v.s.speakTarget !== v.s.live) { v.s.speakTarget = v.s.live; sp.startReply(); }
          mode = 'speak';
        } else {
          mode = 'pace';
        }
        ensureSplitter().push(text);
      },
      pushNow(text) {
        mode = 'now';
        ensureSplitter().push(text);
      },
      flush() {
        if (splitter) { splitter.flush(); splitter = null; }
        const hadWord = wordPacer.flush();
        if (mode === 'speak') speakerFor(v)?.finishHead();
        return hadWord;
      },
      pending: () => wordPacer.pending() || Boolean(speakerFor(v)?.pending?.()),
    };
  })();
  const renderTo = (v, ev) => withView(v, () => render(ev));
  function render(ev) {
    const st = V.s; // this conversation's own state (the name keeps the cases below readable)
    if (st.seen.has(ev.seq)) return; st.seen.add(ev.seq); st.lastSeq = Math.max(st.lastSeq, ev.seq);
    const d = ev.data ?? {}, view = V, face = V === cur; // `face`: only the conversation on screen moves Neon's face
    (st.mood ??= window.NeonSpeaker?.createMoodTracker?.())?.see(ev);
    if (st.think && ENDS_THINKING.has(ev.type)) { st.think.done(); st.think = null; } // the assistant moved on (or the run ended): the live card stops pulsing
    if (st.pace && PACE_FLUSH.has(ev.type)) st.pace.flush(); // before anything below seals the live bubble: the final message does not rewrite its text
    const sealLive = () => { if (st.live) { st.live._detail?.finish(); st.live.classList.remove('live'); st.live = null; } };
    const sealActGroup = () => { st.actGroup = null; };
    const finishActions = () => { for (const group of new Set(st.tools.values())) group.done(); sealActGroup(); };
    switch (ev.type) {
      case 'message':
        if (d.role === 'user') { st.userAt = Date.parse(ev.at) || 0; st.speaker?.stop({ flush: true }); st.speakTarget = null; sealLive(); sealActGroup(); if (!(d.steered && st.running)) { st.streamedTurn = false; st.streamedAnyText = false; } // a message added mid-run does not start a new reply
          const res = window.parseApprovalResult?.(d.text); // the assistant got the full text; the user sees one line, the output a click away
          if (res) add(resultView(res)); else if (!/^\[Answer to your question "/.test(d.text)) add(el('div', { class: 'neon-uw' }, el('div', { class: 'neon-m me', text: d.text }, d.attachments?.length ? attachmentsView(d.attachments) : null), copyBtn(() => d.text))); } // an answer is already shown on its card
        else if (st.streamedTurn) {
          finishActions();
          sealLive();
          if (Array.isArray(d.blocks) && d.blocks.length) {
            const old = st.turnNodes ?? new Map(), anchors = new Map();
            for (const [node, ids] of old) for (const id of ids) anchors.set(id, node);
            const end = document.createComment('reply-end'); V.log.append(end);
            st.turnNodes = new Map();
            renderAssistantBlocks(labelOf(ev.actor?.id), d.blocks);
            const fresh = [...st.turnNodes];
            for (let i = 0; i < fresh.length; i++) {
              const [node] = fresh[i];
              const anchor = fresh.slice(i).flatMap(([, ids]) => ids).map((id) => anchors.get(id)).find((n) => n?.isConnected);
              V.log.insertBefore(node, anchor || end);
            }
            for (const node of old.keys()) node.remove(); end.remove();
            st.turnNodes.clear();
          }
          else if (!st.streamedAnyText && d.text) addReply('neon-m', labelOf(ev.actor?.id), d.text);
          st.streamedTurn = false; st.streamedAnyText = false;
        }
        else if (Array.isArray(d.blocks) && d.blocks.length) { renderAssistantBlocks(labelOf(ev.actor?.id), d.blocks); }
        else addReply('neon-m', labelOf(ev.actor?.id), d.text);
        if (d.error && !st.running) add(el('div', { class: 'neon-err', role: 'alert', text: d.error }));
        break;
      case 'message.delta': if (d.blockId && st.textId && st.textId !== d.blockId) { st.pace?.flush(); sealLive(); } st.textId = d.blockId; if (face && st.running && fresh(ev)) setNeonState('speaking');
        if (st.running) setStage('Writing the reply…');
        sealActGroup();
        st.streamedTurn = true;
        if (!st.live) st.live = addReply('neon-m live', labelOf(ev.actor?.id));
        { const pace = paceFor(view);
          const chunk = String(d.text || '');
          if (chunk) { st.live._detail?.record(chunk); st.streamedAnyText = true; if (face && fresh(ev)) pace.push(chunk); else pace.pushNow(chunk); } }
        break;
      case 'tool.call': {
        if (face && st.running && fresh(ev)) setNeonState('working');
        sealLive();
        st.streamedTurn = true;
        if (!st.actGroup) { st.actGroup = actionGroup(true); activity(st.actGroup.el, [d.id]); }
        { const ids = st.turnNodes?.get(st.actGroup.el); if (ids && d.id && !ids.includes(d.id)) ids.push(d.id); }
        if (!d.id || !st.tools.has(d.id)) {
          st.actGroup.addTool(d.tool, null, d.id, d.parentId);
          st.tools.set(d.id || `legacy:${ev.seq}`, st.actGroup);
        }
        if (st.running) { st.waiting.push(d.tool); setStage(toolPhrase(d.tool)); }
        if (nearEnd()) scrollEnd(view);
        break;
      }
      case 'tool.result': {
        const group = d.id ? st.tools.get(d.id) : st.actGroup;
        group?.settleTool(d.tool, d.ok, d.id);
        if (st.running) { const i = st.waiting.indexOf(d.tool); if (i >= 0) st.waiting.splice(i, 1); setStage(st.waiting.length ? toolPhrase(st.waiting.at(-1)) : 'Thinking…'); }
        break;
      }
      case 'voice.aside': {
        if (face && fresh(ev) && d.text) speakerFor(view)?.speakAside(d.text);
        break;
      }
      // Thinking is one quiet, collapsed line ("▸ Thinking  …latest words"). It fills in live from thought.delta; the finished thought.summary has the final text
      // and settles the same card (or makes the card, for engines that only send the finished text). Anything else the assistant does ends the live one.
      case 'thought.delta': { st.streamedTurn = true; if (d.blockId && st.thinkId !== d.blockId) { st.think?.done(); st.think = null; st.thinkId = d.blockId; } if (face && st.running && fresh(ev)) setNeonState('thinking'); if (st.running) setStage('Thinking…'); sealLive(); const t = st.think ?? (st.think = thinkCard('', true)); if (!t.el.isConnected) activity(t.el, [d.blockId]); t.set(t.text + d.text); if (nearEnd()) scrollEnd(view); break; }
      case 'thought.summary': { st.streamedTurn = true; const t = st.think ?? thinkCard(d.summary); st.think = null; t.set(d.summary); t.done(); if (!t.el.isConnected) activity(t.el, [d.blockId]); break; }
      case 'plan.set': add(el('div', { class: 'neon-plan' }, d.steps.map((s) => el('span', { class: `step ${s.status ?? ''}`, text: s.text ?? s })))); break;
      case 'ask.question': { const c = askCard(ev); st.asks.set(d.askId, c); add(c.el); break; }
      case 'ask.answer': st.asks.get(d.askId)?.settle(d); break;
      case 'run.started': st.sending = false; setRunning(true); st.waiting = []; setStage(`Starting ${labelOf(d.runner)}…`); st.speakTarget = null; sealLive(); sealActGroup(); st.streamedTurn = false; st.streamedAnyText = false; finishActions(); st.tools.clear(); st.turnNodes = new Map(); st.thinkId = null; st.textId = null; showEngine(d.runner, d); if (d.notice) add(el('div', { class: 'neon-act', text: d.notice })); break; // notice: quota moved this turn to another engine
      case 'run.finished': st.sending = false; setRunning(false); sealLive(); finishActions(); st.streamedTurn = false; st.streamedAnyText = false; if (face && d.reason !== 'cancelled' && d.reason !== 'error' && fresh(ev)) { setNeonState('done'); setTimeout(() => neonNow === 'done' && setNeonState('idle'), 3500); } if (d.reason === 'cancelled') add(el('div', { class: 'neon-act', text: 'stopped' })); break;
      case 'run.error': {
        st.sending = false; setRunning(false); st.speaker?.stop({ flush: true }); sealLive(); finishActions(); st.streamedTurn = false; st.streamedAnyText = false;
        if (face && fresh(ev)) setNeonState('error');
        setTimeout(() => neonNow === 'error' && setNeonState('idle'), 6000);
        const card = el('div', { class: 'neon-err', role: 'alert' }, el('div', { text: d.message }));
        const report = d.diagnostic;
        if (report) {
          card.append(el('p', { text: report.explanation }));
          card.append(el('small', { text: 'Source: ' + report.source + ' · Report: ' + report.id + (report.saved ? ' · saved' : ' · download to keep a copy') }));
          card.append(el('button', { type: 'button', text: 'Download error report', onclick: () => {
            const href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }));
            const a = el('a', { href, download: 'neon-error-' + report.id + '.json' }); document.body.append(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(href), 1000);
          } }));
        }
        card.append(el('button', { type: 'button', text: 'Start fresh', title: 'Keep visible history; continue without the old model thread or summary.', onclick: async function () {
          this.disabled = true;
          try {
            const r = await api(`/chat/recover${query(view)}`, { method: 'POST' }); const j = await r.json(); // this conversation's own fresh start (a document's, or the main chat's)
            if (!r.ok) throw new Error(j.error || 'Could not start fresh.');
            note('Fresh segment ready. Your visible history is kept.');
          } catch (e) { note(e.message, true); }
          finally { this.disabled = false; }
        } }));
        add(card); break;
      }
      case 'workspace.open': // project preview mockups, plus project/chat handoff cards (from either main chat or a project chat)
        if (view.project && d.workspace === 'mockup') add(el('div', { class: 'neon-act ok' }, `Showing ${d.label ?? 'a mockup'} in Preview `, el('button', { class: 'neon-link', type: 'button', text: 'Show', onclick: () => window.neonProjects?.showPreview(view.project, { kind: 'mockup', name: String(d.link ?? '').replace(/^\/mockups\//, '') }) })));
        else if (d.workspace === 'project' || (d.workspace === 'chat' && (view.project || d.draft))) add(handoffView(d));
        break;
      case 'diagram.set': {
        if (view.project) { add(el('div', { class: 'neon-act ok' }, `Drew an outline${d.title ? `: ${d.title}` : ''} (${d.nodes?.length ?? 0} boxes) in Preview `, el('button', { class: 'neon-link', type: 'button', text: 'Show', onclick: () => window.neonProjects?.showPreview(view.project, { kind: 'diagram' }) }))); break; }
        if (!isMain(view)) break; // the main chat's diagrams belong to its Stage; a document session cannot draw one
        window.neonLastDiagram = d; // the Stage may not be loaded yet when history replays; it picks this up when it starts
        window.neonStage?.setDiagram(d, { reveal: fresh(ev) && location.hash.startsWith('#/chat') });
        add(el('div', { class: 'neon-act ok' }, `Drew a diagram${d.title ? `: ${d.title}` : ''} (${d.nodes?.length ?? 0} boxes) `, el('a', { href: '#/chat', text: 'Show', onclick: () => setTimeout(() => window.neonStage?.open({ tab: 'diagram' }), 0) })));
        break;
      }
      case 'session.segment':
        if (d.action === 'student') add(el('p', { class: 'sub', text: d.student ? 'This segment is marked private: only the private model answers it, and cloud assistants never see it. /student off to undo.' : 'Private mark removed from this segment.' }));
        if (d.action === 'start' && (d.previous || d.gapSeconds)) {
          const det = el('details', { class: 'neon-seg' }, el('summary', { text: `New segment${d.gapSeconds ? ` · last spoke ${human(d.gapSeconds)}` : ''}` }), d.brief ? el('p', { text: d.brief.text }) : null,
            d.brief?.openQuestions?.length ? el('p', { class: 'sub', text: `Open: ${d.brief.openQuestions.join(' · ')}` }) : null);
          add(det);
        }
        break;
    }
  }

  // Files on a sent message, from the shared stream (so every screen shows them): a thumbnail for an image, a name for anything else.
  // `note` is the shell saying plainly that this engine could not use the file (for example, the private model cannot see images).
  const url = (a) => `/chat/attachment/${encodeURIComponent(a.id)}`;
  const attachmentsView = (list) => el('div', { class: 'neon-att' }, list.map((a) => el('div', { class: 'neon-att-i' },
    a.kind === 'image'
      ? el('a', { href: url(a), target: '_blank', rel: 'noopener', title: a.name }, el('img', { src: url(a), alt: a.name, loading: 'lazy' }))
      : el('a', { class: 'neon-file', href: url(a), target: '_blank', rel: 'noopener', title: `${a.name} (${a.mime})`, text: `${a.kind === 'pdf' ? '📕' : '📄'} ${a.name}` }),
    a.note ? el('div', { class: 'neon-att-note', role: 'note', text: a.note }) : null)));

  // Inline card for switching to another project (or the main chat), with optional handoff draft prefill / send.
  function handoffView(d) {
    const label = d.label || (d.workspace === 'chat' ? 'Main chat' : d.project || 'project');
    const go = (doSend) => {
      if (d.workspace === 'project' && d.project) window.neonProjects?.open(d.project, { draft: d.draft || null, send: doSend });
      else if (d.workspace === 'chat') window.neon?.openMainChat(d.draft || '', { send: doSend });
    };
    if (!d.draft) {
      return el('div', { class: 'neon-act ok' }, `Switch to ${label}${d.reason ? ` — ${d.reason}` : ''} `, el('button', { class: 'neon-link', type: 'button', text: 'Open', onclick: () => go(false) }));
    }
    return el('div', { class: 'neon-handoff', role: 'group', 'aria-label': `Handoff to ${label}` },
      el('div', { class: 'neon-handoff-k', text: `Continue in ${label}` }),
      d.reason ? el('div', { class: 'neon-handoff-r', text: d.reason }) : null,
      el('pre', { class: 'neon-handoff-pre', text: d.draft }),
      el('div', { class: 'neon-handoff-a' },
        el('button', { class: 'btn pri', type: 'button', text: `Open ${label} with draft`, onclick: () => go(false) }),
        el('button', { class: 'btn', type: 'button', text: 'Open & send', onclick: () => go(true) })));
  }

  // The outcome of an approved action, as one line (what ran, Done or Failed, exit code); the full output opens under it.
  function resultView(r) {
    const tone = r.ok === true ? 'ok' : r.ok === false ? 'bad' : '';
    return el('details', { class: `neon-res ${tone}`, title: r.action }, el('summary', {}, el('span', { class: 'res-q', text: r.short }), el('span', { class: 'res-s', text: `${r.ok === true ? '✓' : r.ok === false ? '✗' : ''} ${r.summary}`.trim() })),
      el('pre', { class: 'res-out', text: r.output || '(no output)' }));
  }
  // A question (buttons, or your own words) or a proposal waiting for your Approve. State comes from the shared stream, so every screen agrees.
  const collapsedAsks = new Map();
  function askCard(ev) {
    if (Array.isArray(ev.data.fields)) {
      const view = V, root = document.createElement('div');
      let card, result;
      import('/ambient/ask-card.js').then(({ buildAskCard }) => {
        card = buildAskCard(ev.data, async (body) => {
          const r = await api(`/chat/answer${query(view)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ askId: ev.data.askId, ...body }) });
          const j = await r.json(); if (!r.ok) throw new Error(j.error || `Failed (${r.status})`);
        });
        root.replaceChildren(card.el);
        if (result) card.settle(result);
      }).catch(() => { root.textContent = 'Could not load the question. Reload to try again.'; });
      return { el: root, settle: (answer) => { result = answer; card?.settle(answer); } };
    }
    const d = ev.data, approval = d.kind === 'approval';
    const msg = el('div', { class: 'neon-ask-msg', role: 'status' }), controls = el('div', { class: 'neon-ask-a' }), root = el('div', { class: `neon-ask${approval ? ' approval' : ''}`, role: 'group', 'aria-label': approval ? 'Needs your approval' : 'Question for you' },
      el('button', { class: 'neon-ask-k', type: 'button', 'aria-expanded': 'true', title: 'Collapse or expand', onclick: () => toggle() }, [el('span', { text: approval ? 'Needs your approval' : `Question from ${ev.actor?.id ?? 'Neon'}` }), el('span', { class: 'neon-ask-chev', 'aria-hidden': 'true', text: '▾' })]), el('div', { class: 'neon-ask-q', text: d.question }),
      ...(d.details ?? []).map((t) => el('div', { class: 'neon-ask-d', text: t })), d.reason ? el('div', { class: 'neon-ask-r', text: `Its reason: ${d.reason}` }) : null, controls, msg);
    const toggle = (to) => { const c = to ?? !root.classList.contains('collapsed'); root.classList.toggle('collapsed', c); root.firstChild.setAttribute('aria-expanded', String(!c)); collapsedAsks.set(d.askId, c); };
    if (collapsedAsks.get(d.askId)) queueMicrotask(() => toggle(true));
    const send = async (body) => {
      controls.querySelectorAll('button, input').forEach((x) => { x.disabled = true; }); msg.textContent = 'Sending…';
      try {
        const r = await api('/chat/answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ askId: d.askId, ...body }) }); const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
        if (j.delivered === false) msg.textContent = 'Saved. Neon was busy; send a message when you want it to continue.';
      } catch (e) { controls.querySelectorAll('button, input').forEach((x) => { x.disabled = false; }); msg.textContent = `Could not send: ${e.message}`; msg.classList.add('bad'); }
    };
    if (approval) controls.append(el('button', { class: 'btn pri', type: 'button', text: 'Approve', onclick: () => send({ choice: 'Approve' }) }), ...(d.alt ? [el('button', { class: 'btn', type: 'button', text: d.alt, onclick: () => send({ choice: 'Alt' }) })] : []), el('button', { class: 'btn', type: 'button', text: 'Deny', onclick: () => send({ choice: 'Deny' }) }));
    else {
      for (const o of d.options ?? []) controls.append(el('button', { class: 'btn', type: 'button', text: o, onclick: () => send({ choice: o }) }));
      const inp = el('input', { type: 'text', class: 'neon-ask-in', placeholder: d.options?.length ? 'or type your own…' : 'Type your answer…', 'aria-label': 'Your answer', maxlength: '2000' });
      const go = () => { if (inp.value.trim()) send({ text: inp.value.trim() }); };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); } });
      controls.append(inp, el('button', { class: 'btn', type: 'button', text: 'Send', onclick: go }));
    }
    const settle = (a) => {
      controls.replaceChildren(); root.classList.add('done', a.outcome === 'error' ? 'err' : 'ok'); msg.classList.remove('bad');
      msg.textContent = a.outcome === 'approved' ? 'Approval saved; execution pending.' : a.outcome === 'interrupted' ? 'Approved; completion not recorded. Check before retrying.' : a.outcome === 'done' ? `Approved ✓${a.result ? ` ${a.result}` : ''}` : a.outcome === 'denied' ? 'Denied' : a.outcome === 'expired' ? 'Expired, denied' : a.outcome === 'error' ? `Approved, but it failed: ${a.result}` : `You answered: ${a.text}`;
    };
    return { el: root, settle };
  }

  // ---- server
  const api = (path, opts) => fetch(path, { credentials: 'same-origin', ...opts });
  let readTimer;
  // The unread badge and read cursor are the main chat's; a document session marks itself read while it is the one on screen.
  const markRead = () => { clearTimeout(readTimer); readTimer = setTimeout(async () => { const v = cur; if (panel.hidden || document.hidden || !v.s.lastSeq || !v.session) return; try { const r = await api(`/sessions/${encodeURIComponent(v.session)}/read`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ upTo: v.s.lastSeq }) }); if (r.ok && !v.path) setBadge((await r.json()).unread); } catch {} }, 400); };
  const setBadge = (n) => { badge.textContent = n > 9 ? '9+' : String(n); badge.hidden = !n; bubble.setAttribute('aria-label', n ? `Open Neon chat, ${n} unread` : 'Open Neon chat'); };
  const refreshBadge = async () => {
    try {
      const r = await api('/sessions');
      if (!r.ok) return;
      const list = await r.json();
      const total = list.reduce((sum, s) => sum + (Number(s.unread) || 0), 0);
      setBadge(total);
    } catch {}
  };

  // Loads one conversation (its server state, then its recent events) and follows its stream.
  async function bootView(v) {
    if (v.booted || Date.now() < v.retryAt) return;
    v.booted = true;
    v.s.opening = true; if (v === cur) paintProgress();
    try {
      const sr = await api(`/chat/state${query(v)}`); if (!sr.ok) throw new Error((await sr.json().catch(() => ({}))).error || `failed (${sr.status})`);
      const cs = await sr.json(); v.session = cs.session ?? v.session ?? 'main';
      if (v === cur) window.dispatchEvent(new CustomEvent('neon:conversation-changed', { detail: { scope: v.session } }));
      const r = await api(`/sessions/${encodeURIComponent(v.session)}/tail?n=500`); if (!r.ok) throw new Error(`failed (${r.status})`);
      const { events } = await r.json(); for (const e of events) renderTo(v, e);
      if (cs.pick && !v.pickDirty) takePick(cs.pick, v);
      if (v === cur) fillPicker(cs);
      else if (cs.runners?.length && !st.runners.length) st.runners = cs.runners;
      withView(v, () => { setRunning(!!cs.running); if (cs.running && cs.runner) showEngine(cs.runner, cs.current ?? {}); else if (cs.lastRun?.runner) showEngine(cs.lastRun.runner, cs.lastRun); });
      scrollEnd(v);
      v.s.opening = false; if (v === cur) paintProgress();
    } catch (e) { v.s.opening = false; if (v === cur) paintProgress(); v.booted = false; v.retryAt = Date.now() + 5000; if (v === cur) note(`Could not open this chat: ${e.message}`, true); return; } // tried again shortly
    if (isMain(v)) refreshBadge();
    const es = new EventSource(`/sessions/${encodeURIComponent(v.session)}/stream?since=${v.s.lastSeq}`); v.es = es;
    for (const t of ['message', 'message.delta', 'tool.call', 'tool.result', 'voice.aside', 'plan.set', 'thought.delta', 'thought.summary', 'run.started', 'run.finished', 'run.error', 'session.segment', 'read.cursor', 'ask.question', 'ask.answer', 'workspace.open', 'diagram.set']) {
      es.addEventListener(t, (m) => {
        const ev = JSON.parse(m.data);
        // A project's conversation shows its outline and mockups in that project's own Preview pane (web/projects.js);
        // switching to another project (or back to main chat) shows a 5-second toast when this conversation is on screen AND logs an inline card.
        // A document session never drives any screen.
        const isProjectNav = t === 'workspace.open' && (ev.data?.workspace === 'project' || (ev.data?.workspace === 'chat' && (v.project || ev.data?.draft)));
        if (v.project && ((t === 'workspace.open' && ev.data?.workspace === 'mockup') || t === 'diagram.set')) document.dispatchEvent(new CustomEvent('neon:project-preview', { detail: { project: v.project, ev } }));
        else if (!isMain(v) && !isProjectNav && (t === 'workspace.open' || t === 'diagram.set')) return;
        if (t === 'read.cursor') { if (isMain(v)) refreshBadge(); return; }
        if (t === 'workspace.open' && !v.project && !isProjectNav) { document.dispatchEvent(new CustomEvent('neon:open', { detail: ev })); return; }
        if (isProjectNav && v === cur) document.dispatchEvent(new CustomEvent('neon:open', { detail: ev }));
        renderTo(v, ev);
        if (v !== cur) trimOffscreen(v);
        if (v !== cur || panel.hidden) { if (isMain(v)) refreshBadge(); } else markRead();
      });
    }
  }
  // A chat that is not on screen keeps its stream open, so replies, unread markers and toasts still arrive, but not an unbounded log:
  // past OFFSCREEN_NODES the oldest nodes are dropped (the full history is on the server and comes back on a reload), and the dedupe set is capped.
  const OFFSCREEN_NODES = 400, SEEN_KEEP = 4000;
  function trimOffscreen(v) {
    const log = v.log;
    if (log.childElementCount - (v.trimNote ? 1 : 0) > OFFSCREEN_NODES) {
      if (!v.trimNote) {
        v.trimNote = el('div', { style: 'text-align:center;color:var(--muted);font-size:.8rem;margin:4px 0', text: 'Older messages were dropped from this tab while the chat was in the background. Reload the page to see them.' });
        log.prepend(v.trimNote);
      }
      while (log.childElementCount - 1 > OFFSCREEN_NODES) log.children[1].remove();
    }
    const seen = v.s.seen;
    if (seen.size > SEEN_KEEP) { let drop = seen.size - SEEN_KEEP; for (const q of seen) { if (drop-- <= 0) break; seen.delete(q); } }
  }
  // Puts another conversation on screen: its own log, running state, header chip, engine pick, suggestion card, draft and files.
  function switchTo(v) {
    if (v === cur) return;
    cur.s.speaker?.stop({ flush: true });
    cur.draft = ta.value; cur.pending = pending.splice(0);
    panel.replaceChild(v.log, cur.log); cur = v;
    ta.value = v.draft; pending.push(...v.pending); v.pending = [];
    if (v.pick) {
      st.serverPick = v.pick; st.runner = v.pick.runner; st.explicit = v.pick.explicit;
      if (st.runners.length) fillPicker({ runners: st.runners });
    }
    title.textContent = v.path ? 'Neon · Document' : v.project ? `Neon · ${v.projectName}` : v.conversation === 'voice' ? 'Neon · Voice' : v.conversation === 'money' ? 'Neon · Money' : 'Neon';
    panel.setAttribute('aria-label', v.path ? 'Neon document chat' : v.project ? `Neon chat for ${v.projectName}` : v.conversation === 'voice' ? 'Neon voice chat' : v.conversation === 'money' ? 'Neon money chat' : 'Neon chat');
    renderChips(); renderSuggestCard(); paintEngine(); paintRunning();
    if (v.booted) scrollEnd(v); else bootView(v);
    window.dispatchEvent(new CustomEvent('neon:conversation-changed', { detail: { scope: v.session } }));
    markRead();
  }

  // ---- attachments: the paperclip, drag and drop onto the panel, and paste (a screenshot from the clipboard). Each file uploads at once, so a refused
  // one (wrong type, too big) says so right on its chip. Any engine may see a file unless the user presses its label to keep it private.
  const MAX_FILES = 6, kb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const drop = (p) => { if (p.url) URL.revokeObjectURL(p.url); if (p.id && p.state === 'ready' && !p.sent) api(`/chat/attachment/${p.id}${query(p.view || cur)}`, { method: 'DELETE' }).catch(() => {}); };
  function chip(p) {
    const rm = el('button', { class: 'neon-chip-x', type: 'button', 'aria-label': `Remove ${p.name}`, title: 'Remove', text: '×', onclick: () => { drop(p); pending.splice(pending.indexOf(p), 1); renderChips(); ta.focus(); } });
    const mark = p.state === 'ready' ? el('button', { class: `neon-chip-p${p.student ? '' : ' open'}`, type: 'button', 'aria-pressed': String(!p.student), text: p.student ? 'Private only' : 'Any engine',
      title: p.student ? 'Only the private model can see this file. Press to let any engine see it.' : 'Any engine can see this file. Press to keep it to the private model.',
      onclick: async (ev) => { const b = ev.currentTarget, want = !p.student; b.disabled = true;
        try { const r = await api(`/chat/attachment/${p.id}${query(p.view || cur)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ student: want }) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `failed (${r.status})`); p.student = want; renderChips(); }
        catch (err) { b.disabled = false; note(`Could not change "${p.name}": ${err.message}`, true); } } }) : null;
    return el('span', { class: `neon-chip ${p.state}`, title: p.name },
      p.url ? el('img', { class: 'neon-chip-t', src: p.url, alt: '' }) : el('span', { class: 'neon-chip-t ico', 'aria-hidden': 'true', text: p.kind === 'pdf' ? '📕' : '📄' }),
      el('span', { class: 'neon-chip-n', text: p.name }),
      el('span', { class: 'neon-chip-m', role: p.state === 'failed' ? 'alert' : null, text: p.state === 'uploading' ? 'uploading…' : p.state === 'failed' ? p.error : kb(p.size) }), mark, rm);
  }
  function renderChips() { chips.replaceChildren(...pending.map(chip)); chips.hidden = !pending.length; if (!pending.some((p) => p.state === 'failed')) hint(); }
  async function upload(p) { // the file belongs to the conversation it is attached in
    const targetView = p.view || cur;
    try {
      const r = await api(`/chat/upload?name=${encodeURIComponent(p.name)}${query(targetView).replace('?', '&')}`, { method: 'POST', headers: { 'content-type': p.file.type || 'application/octet-stream' }, body: p.file });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `upload failed (${r.status})`);
      Object.assign(p, { id: j.id, kind: j.kind, size: j.size, student: j.student === true, state: 'ready', file: null });
    } catch (err) { Object.assign(p, { state: 'failed', error: err.message || 'upload failed' }); if (targetView === cur) note(`Could not attach "${p.name}": ${p.error}`, true); }
    if (targetView === cur) renderChips();
  }
  function addFiles(list) {
    const files = [...list].filter((f) => f && f.size !== undefined);
    for (const f of files) {
      if (pending.length >= MAX_FILES) { note(`At most ${MAX_FILES} files per message.`, true); break; }
      const name = f.name || (f.type.startsWith('image/') ? 'pasted-image.png' : 'file');
      const p = { name, size: f.size, kind: f.type.startsWith('image/') ? 'image' : /\.pdf$/i.test(name) ? 'pdf' : /\.docx$/i.test(name) ? 'docx' : 'text', file: f, view: cur, student: false, state: 'uploading' };
      if (p.kind === 'image') p.url = URL.createObjectURL(f);
      pending.push(p); upload(p);
    }
    renderChips();
  }
  attach.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => { addFiles(picker.files); picker.value = ''; });
  form.addEventListener('paste', (e) => { const files = [...(e.clipboardData?.files ?? [])]; if (!files.length) return; e.preventDefault(); addFiles(files); }); // pasted text still pastes as text
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  let dragDepth = 0;
  panel.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; panel.classList.add('drop'); });
  panel.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  panel.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; panel.classList.remove('drop'); } });
  panel.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; panel.classList.remove('drop'); addFiles(e.dataTransfer.files); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault(); const text = ta.value.trim();
    // Make sure the conversation on screen matches the open document, then send to THAT conversation only: a document session carries the document, the main chat never does.
    updateDocumentScope(); const v = cur, doc = v.path ? window.neonActiveDocument?.() ?? null : null;
    if (v.path && doc?.path !== v.path) return note('Open the document again, then send.', true);
    if (pending.some((p) => p.state === 'uploading')) return note('Wait for the upload to finish, then send.');
    const failed = pending.find((p) => p.state === 'failed'); if (failed) return note(`"${failed.name}" did not upload. Remove it (×) to send the rest.`, true);
    if (!text && !pending.length) return;
    v.s.speaker?.stop({ flush: true });
    send.disabled = true; v.s.sending = true; paintProgress();
    let awaitingRun = false; // the server accepts a message before the engine starts: keep "Sending…" until the run is announced
    await syncPick(); // a pick changed on another device since this one last looked: send with it (the note says so)
    const isAuth = /^\/authorize(\s|$)/i.test(text); // the admin code line: the shell handles it and never forwards it; it is cleared from the box whatever the answer
    try {
      const r = await api('/chat/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, runner: st.runner, delivery: st.delivery, attachments: pending.map((p) => p.id), clientContext: window.neonClientContext?.(), ...(doc ? { document: doc } : {}), ...(v.project ? { project: v.project } : {}), ...(v.conversation ? { conversation: v.conversation } : {}) }) });
      const j = await r.json().catch(() => ({}));
      awaitingRun = r.ok && !text.startsWith('/') && j.handled !== 'override' && !j.steered;
      if (isAuth) { if (cur === v) { ta.value = ''; autoGrowTa(); hint(); } else v.draft = ''; note(r.ok ? j.text || 'Authorized.' : j.error || `Could not authorize (${r.status})`, !r.ok); window.neonElevation?.refresh?.(); return; }
      if (r.ok) { if (cur === v) { ta.value = ''; autoGrowTa(); for (const p of pending.splice(0)) { p.sent = true; drop(p); } renderChips(); hint(); if (j.handled === 'override') note(j.text); if (j.steered) note(j.delivery === 'queue' ? 'Queued. It will be read when this turn ends.' : 'Added. It will be read after the current step.'); } else { v.draft = ''; for (const p of v.pending.splice(0)) { p.sent = true; drop(p); } } suggestCategoryFor(v, text).catch(() => {}); } else note(j.error || `Could not send (${r.status})`, true); // files stay on their chips so nothing is lost
    } catch (err) { note(`Could not send: ${err.message}`, true); } finally { send.disabled = false; if (!awaitingRun) v.s.sending = false; else setTimeout(() => { v.s.sending = false; paintProgress(); }, 30000); paintProgress(); const ae = document.activeElement; if (!ae || ae === document.body || panel.contains(ae)) ta.focus({ preventScroll: true }); }
  });
  // Phone: a tap on a button must not pull focus off the message box. Otherwise the first tap on Send only dismisses the keyboard (the
  // viewport grows, the bottom bar comes back, the layout shifts under the finger and the click is lost) and a second tap is needed.
  // Cancelling mousedown keeps the focus (and the keyboard); the click, and so the submit, still fires.
  form.addEventListener('mousedown', (e) => { if (e.target.closest?.('button')) e.preventDefault(); });

  // Voice. In the phone app the mic opens the native talk sheet (the gateway's Whisper, spoken replies). In a browser it dictates into the
  // box with the browser's own recogniser; where there is none, the button is off and says why.
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (window.NeonApp?.openSheet) {
    mic.addEventListener('click', () => window.NeonApp.openSheet());
  } else {
    // Dictation goes through Neon's own speech service (Kyutai, as on the phone: real punctuation and capitals) when it is set up
    // (web/voice-stt.js), and otherwise through the browser's recogniser, where it has one.
    let rec = null, stt = null;
    const micOff = () => { rec = null; stt = null; mic.classList.remove('on'); mic.textContent = '🎙'; };
    const startRec = () => {
      rec = new Rec(); rec.interimResults = true; rec.continuous = false; rec.lang = navigator.language || 'en-US';
      const base = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
      let heard = '';
      rec.onresult = (ev) => { heard = [...ev.results].map((r) => r[0].transcript).join(' ').trim(); ta.value = base + heard; };
      rec.onerror = (ev) => note(ev.error === 'not-allowed' || ev.error === 'service-not-allowed' ? "The microphone is blocked for this page. Allow it in the browser's site settings, then try again." : ev.error === 'no-speech' ? 'Did not hear anything. Tap 🎙 and speak.' : ev.error === 'network' ? 'Speech recognition needs a connection.' : `Voice input failed (${ev.error}).`, true);
      // When the mic stops, what was said is first checked as a spoken command ("open chat", "stop", "send"); anything else is cleaned up
      // (punctuation, capitals, the local model's grammar pass) by /api/voice/clean. See web/voice-control.js.
      rec.onend = () => { micOff(); ta.focus(); if (heard && window.NeonVoiceControl) window.NeonVoiceControl.finishDictation({ ta, base, heard, note, grow: autoGrowTa }); };
      mic.classList.add('on'); mic.textContent = '⏹'; note('');
      try { rec.start(); } catch (e) { micOff(); note(`Voice input failed: ${e.message}`, true); }
    };
    const startStt = () => {
      const base = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
      let autoStop = true;
      try { autoStop = localStorage.getItem('neon.mic.autostop') !== 'off'; } catch { /* storage blocked */ }
      mic.classList.add('on'); mic.textContent = '⏹'; note('Listening…');
      stt = window.NeonVoiceStt.start({
        autoStop,
        onText: (t) => { ta.value = base + t; autoGrowTa(); },
        onEnd: (t) => { micOff(); ta.focus(); note(''); if (t && window.NeonVoiceControl) window.NeonVoiceControl.finishDictation({ ta, base, heard: t, note, grow: autoGrowTa }); },
        onError: ({ code, message }) => {
          micOff();
          if (code === 'blocked') return note("The microphone is blocked for this page. Allow it in the browser's site settings, then try again.", true);
          if (Rec) { note("Neon's speech service is not reachable, so the browser's own is listening instead."); return startRec(); }
          return note(message || 'Voice input failed.', true);
        },
      });
    };
    mic.addEventListener('click', async () => {
      if (rec) { try { rec.stop(); } catch {} return; }
      if (stt) { stt.stop(); return; }
      if (window.NeonVoiceStt && await window.NeonVoiceStt.available()) return startStt();
      if (Rec) return startRec();
      return note('This browser has no speech recognition and Neon\'s speech service is not set up. Use Chrome, or the Neon phone app; you can type.', true);
    });
    if (!Rec) {
      // Nothing in the browser itself: the mic works only if Neon's speech service is there (the script that checks loads after this one).
      const noVoice = () => { mic.disabled = true; mic.title = 'This browser has no speech recognition. Use Chrome, or the Neon phone app; you can type.'; mic.setAttribute('aria-label', 'Voice input unavailable in this browser'); };
      const check = () => (window.NeonVoiceStt ? window.NeonVoiceStt.available() : Promise.resolve(false)).then((ok) => { if (!ok) noVoice(); });
      if (document.readyState === 'complete') check(); else window.addEventListener('load', check, { once: true });
    }
  }
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  stop.addEventListener('click', () => { cur.s.pace?.flush(); cur.s.speaker?.stop({ flush: true }); api(`/chat/cancel${query()}`, { method: 'POST' }); }); // stops the conversation on screen, not the other one
  document.addEventListener('visibilitychange', () => { if (document.hidden) views.forEach((v) => v.s.pace?.flush()); else { markRead(); syncPick(); } }); // timers slow down in a hidden tab: show what is waiting
  window.addEventListener('focus', () => syncPick()); ta.addEventListener('focus', () => syncPick());
  setInterval(() => { if (!document.hidden && !panel.hidden) syncPick(); }, 30000);

  let pendingMainDraft = null;
  function applyDraft(text, { send: doSend = false } = {}) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) return;
    if (!ta.value.includes(clean)) {
      const next = ta.value ? ta.value + (ta.value.endsWith('\n') ? '\n' : '\n\n') + clean : clean;
      if (next.length > ta.maxLength) return note('Your draft is full. Make room, then open the handoff again.', true);
      ta.value = next;
      cur.draft = next;
    }
    if (doSend) form.requestSubmit();
    else { note('Handoff draft ready. Review and press Send.'); ta.focus({ preventScroll: true }); }
  }

  // The Chatting tab docks this same conversation into the page (one stream, one state) and gives it back when you leave.
  window.neon = {
    prefillDraft(text, opts = {}) {
      updateDocumentScope();
      applyDraft(text, opts);
    },
    openMainChat(draft = '', opts = {}) {
      const clean = typeof draft === 'string' ? draft.trim() : '';
      selectedChat = mainView;
      chatSelect.value = 'main';
      try { localStorage.setItem('neon.chat.selected', 'main'); } catch {}
      if (location.hash === '#/chat') {
        forceMain = true;
        switchTo(mainView);
        if (clean) applyDraft(clean, opts);
        else ta.focus({ preventScroll: true });
      } else {
        if (clean) pendingMainDraft = { text: clean, send: !!opts.send };
        location.hash = '#/chat';
      }
    },
    openDocumentChat(context = '') {
      if (typeof context !== 'string' || context.length > 4000) return;
      forceMain = false;
      updateDocumentScope();
      const text = context.trim();
      if (text) {
        const next = ta.value ? ta.value + (ta.value.endsWith('\n') ? '\n' : '\n\n') + text : text;
        if (next.length > ta.maxLength) return note('Your draft is full. Make room, then ask Neon again.', true);
        ta.value = next; cur.draft = next;
      }
      st.open = true; panel.hidden = false; bubble.hidden = true; persist();
      if (!docked) place();
      note(text ? 'Selected passage added to the document chat draft.' : 'Document chat ready.');
      ta.focus();
    },
    referenceCard(text) {
      if (typeof text !== 'string' || text.length > 2000) return;
      forceMain = true;
      selectedChat = mainView;
      chatSelect.value = 'main';
      try { localStorage.setItem('neon.chat.selected', 'main'); } catch {}
      switchTo(mainView); // saves the document conversation's draft and attachments
      const url = text.split('\n').at(-1);
      if (!ta.value.includes(url)) {
        const next = ta.value ? ta.value + '\n\n' + text : text;
        if (next.length > ta.maxLength) {
          note('Your draft is full. Make room, then open the card in chat again.', true);
          return;
        }
        ta.value = next;
        mainView.draft = next;
      }
      st.open = true; panel.hidden = false; bubble.hidden = true; persist();
      if (!docked) place();
      note('Card reference added to your draft. Send when ready.');
      ta.focus();
    },
    popout() {
      if (docked) { docked = null; panel.classList.remove('docked'); document.body.append(panel); }
      setOpen(true);
    },
    dock(container) { docked = container; panel.classList.add('docked'); panel.hidden = false; bubble.hidden = true; container.append(panel); updateDocumentScope(); if (isMain(cur) && pendingMainDraft) { const d = pendingMainDraft; pendingMainDraft = null; applyDraft(d.text, { send: d.send }); } else { const ae = document.activeElement; const typingElsewhere = ae && !panel.contains(ae) && (ae.matches?.('input, textarea, select') || ae.isContentEditable); if (!typingElsewhere) ta.focus({ preventScroll: true }); } markRead(); scrollEnd(); },
    undock() { if (!docked) return; docked = null; panel.classList.remove('docked'); document.body.append(panel); panel.hidden = !st.open; bubble.hidden = st.open; if (st.open) place(); },
  };
  panel.hidden = !st.open; bubble.hidden = st.open; if (st.open) place();
  bootView(mainView).then(() => { if (!panel.hidden) { updateDocumentScope(); markRead(); } }); // an already-open panel (after a reload) counts as reading; a document that is open shows its own chat
})();
