'use strict';
(() => {
  const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (typeof v === 'function') n[k] = v; else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v); } for (const k of kids.flat()) if (k != null) n.append(k.nodeType ? k : document.createTextNode(String(k))); return n; };
  const api = async (p, o) => { const r = await fetch(p, { credentials: 'same-origin', ...o }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `failed (${r.status})`); return j; };
  const names = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', qwen: 'Qwen', agy: 'Antigravity' };
  function mount(host) {
    let current = null; const box = el('div', { class: 'engines-settings' }), note = el('div', { class: 'roles-status', role: 'status' });
    const LABEL = { available: 'available', unavailable: 'unavailable', setup: 'not set up' }, CLS = { available: 'ok', unavailable: 'warn', setup: '' };
    const chipFor = (s) => { const av = s?.availability ?? { state: 'setup' }; return [el('span', { class: `chip ${CLS[av.state] ?? ''}`, text: LABEL[av.state] ?? av.state }), av.reason ? el('p', { class: 'sub engine-why', text: av.reason }) : null]; };
    const refresh = async () => { try { current = await api('/settings/engines'); render(); } catch (e) { box.replaceChildren(el('div', { class: 'warnbar', text: `Could not load engine status: ${e.message}` })); } };
    const action = async (actionName, question) => { if (!confirm(question)) return; note.textContent = 'Working…'; try { await api('/settings/engines/helper', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: actionName }) }); note.textContent = 'Requested. Checking status…'; await refresh(); } catch (e) { note.textContent = e.message; } };
    const wait = async (id) => { const r = await fetch(`/settings/engines/login/events/${encodeURIComponent(id)}`, { credentials: 'same-origin' }); if (!r.ok) throw new Error('login stream unavailable'); for await (const chunk of r.body) for (const line of new TextDecoder().decode(chunk).split('\n')) if (line) { const e = JSON.parse(line); if (e.type === 'device') note.textContent = [e.url, e.code ? `Device code: ${e.code}` : ''].filter(Boolean).join(' '); if (e.type === 'done') { note.textContent = e.ok ? 'Signed in. Checking status…' : 'Sign-in did not complete.'; await refresh(); } } };
    const signIn = async (id) => { try { const b = { engine: id }; if (id === 'opencode') { b.provider = prompt('OpenCode provider name (for example openai):'); if (!b.provider) return; b.key = prompt('OpenCode API key (sent once; never shown again):'); if (!b.key) return; } const j = await api('/settings/engines/login/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); note.textContent = id === 'codex' || id === 'claude' ? 'Open the sign-in link shown below.' : 'Signing in…'; await wait(j.id); } catch (e) { note.textContent = e.message; } };
    const localRow = (s) => { const base = el('input', { type: 'url', value: s?.baseUrl || '', placeholder: 'http://ollama:11434/v1', autocomplete: 'off', 'aria-label': 'Local model base URL' }); const model = el('input', { type: 'text', value: s?.model || '', placeholder: 'model name', autocomplete: 'off', 'aria-label': 'Local model name' }); const runner = el('select', { 'aria-label': 'Private chat runner' }, el('option', { value: 'opencode', text: 'OpenCode' }), el('option', { value: 'direct', text: 'Direct local' })); runner.value = s?.runner || 'opencode'; const key = el('input', { type: 'password', value: '', placeholder: s?.hasKey ? 'Key saved; leave blank to keep it' : 'optional API key', autocomplete: 'new-password', 'aria-label': 'Local model API key' }); const save = el('button', { class: 'btn pri', type: 'button', text: 'Save', onclick: async () => { try { const r = await api('/settings/engines/local', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseUrl: base.value, model: model.value, runner: runner.value, ...(key.value ? { apiKey: key.value } : {}) }) }); note.textContent = `${r.applies}; test the local model.`; await refresh(); } catch (e) { note.textContent = e.message; } } }); const test = el('button', { class: 'btn', type: 'button', text: 'Test', onclick: async () => { note.textContent = 'Testing local model…'; try { const r = await api('/settings/engines/local-test', { method: 'POST' }); note.textContent = r.ok ? `Local model replied: ${r.reply || '(empty reply)'}` : r.error; await refresh(); } catch (e) { note.textContent = e.message; } } }); return el('section', { class: 'engine-card' }, el('h3', { text: 'Local model' }), chipFor(s), el('label', {}, 'Base URL', base), el('label', {}, 'Model', model), el('label', {}, 'API key (optional)', key), el('label', {}, 'Private chat runner', runner), save, test); };
    const row = (id, s) => { const av = s.availability ?? { state: 'setup', action: s.installed ? 'signin' : 'install' }; const text = av.state === 'setup' ? 'Set up' : av.action === 'signin' ? 'Sign in again' : av.action === 'restart' ? 'Restart engines' : 'Reinstall'; const helperAct = av.action === 'restart' ? 'restart-engines' : 'install-engines'; const a = av.state === 'available' || av.action === 'none' ? null : av.action === 'signin' ? el('button', { class: 'btn pri', type: 'button', text, onclick: () => signIn(id) }) : el('button', { class: av.state === 'setup' ? 'btn pri' : 'btn', type: 'button', text, onclick: () => action(helperAct, `${text} for ${names[id]}? This ${av.action === 'restart' ? 'restarts' : 'starts'} the engines container.`) }); return el('section', { class: 'engine-card' }, el('h3', { text: names[id] }), chipFor(s), a); };
    // Qwen through OpenRouter: a key and a model, saved in Qwen's own settings in the engines container (the same setup as
    // `./neon login qwen` > Third-party Providers > OpenRouter). The key box is write-only; the page only ever learns provider and model.
    const qwenRow = (s) => {
      const card = row('qwen', s), connected = s.provider === 'openrouter';
      const form = el('div', { class: 'qwen-openrouter', hidden: true }), status = el('p', { class: 'sub', role: 'status' });
      const key = el('input', { type: 'password', value: '', placeholder: connected ? 'Key saved; leave blank to keep it' : 'sk-or-…', autocomplete: 'new-password', 'aria-label': 'OpenRouter API key' });
      const model = el('select', { 'aria-label': 'Model' }, el('option', { value: '', text: 'Loading models…' }));
      const show = async () => {
        form.hidden = false; key.focus();
        try {
          const { models } = await api('/settings/engines/qwen/openrouter/models');
          const opt = (m) => el('option', { value: m.id, text: m.free ? m.name : `${m.name} · $${m.in}/$${m.out} per M tokens` });
          const free = models.filter((m) => m.free), paid = models.filter((m) => !m.free);
          model.replaceChildren(el('option', { value: '', text: 'Pick a model' }),
            free.length ? el('optgroup', { label: 'Free (rate-limited)' }, ...free.map(opt)) : null,
            paid.length ? el('optgroup', { label: 'Qwen models (need OpenRouter credits)' }, ...paid.map(opt)) : null);
          if (connected && s.model) model.value = s.model;
        } catch (e) { model.replaceChildren(el('option', { value: '', text: 'Could not load the model list' })); status.textContent = e.message; }
      };
      const connect = el('button', { class: 'btn pri', type: 'button', text: connected ? 'Save' : 'Connect', onclick: async () => {
        status.textContent = key.value ? 'Checking the key with OpenRouter…' : 'Saving…';
        try {
          const r = await api('/settings/engines/qwen/openrouter', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: model.value, ...(key.value ? { apiKey: key.value } : {}) }) });
          key.value = ''; note.textContent = `Qwen is connected through OpenRouter (${r.model}).`; await refresh();
        } catch (e) { status.textContent = e.message; }
      } });
      form.append(
        el('ol', { class: 'sub' },
          el('li', {}, 'Sign in at ', el('a', { href: 'https://openrouter.ai/keys', target: '_blank', rel: 'noopener', text: 'openrouter.ai/keys' }), ' and create a key (a free account works).'),
          el('li', {}, 'Paste it below. It goes to the engines container once and is never shown again.'),
          el('li', {}, "Pick a model. Free ones cost nothing but are rate-limited, and their providers may keep your prompts. Qwen's own models on OpenRouter need credits.")),
        el('label', {}, 'OpenRouter API key', key), el('label', {}, 'Model', model), connect,
        el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { form.hidden = true; key.value = ''; status.textContent = ''; } }), status);
      if (connected) card.append(el('p', { class: 'sub', text: `Connected through OpenRouter · ${s.model}` }),
        el('button', { class: 'btn', type: 'button', text: 'Change model or key', onclick: show }),
        el('button', { class: 'btn', type: 'button', text: 'Disconnect', onclick: async () => {
          if (!confirm('Disconnect Qwen from OpenRouter? The saved key is taken out of the engines container.')) return;
          try { await api('/settings/engines/qwen/openrouter', { method: 'DELETE' }); note.textContent = 'Qwen is disconnected from OpenRouter.'; await refresh(); } catch (e) { note.textContent = e.message; }
        } }));
      else card.append(el('button', { class: 'btn pri', type: 'button', text: 'Connect OpenRouter', onclick: show }));
      card.append(form); return card;
    };
    const addonRow = (id, s) => el('section', { class: 'engine-card' }, el('h3', { text: id === 'board' ? 'Job Board agents' : 'Maintenance agents' }), el('span', { class: 'chip', text: 'installed' }), el('p', { class: 'sub', text: 'Each agent keeps its own sign-in in its own container.' }), el('p', { class: 'sub', text: s.signInCommand }));
    const nodeRow = (n) => {
      const card = [el('h3', { text: n.id }), el('span', { class: 'chip' + (n.online ? ' ok' : ''), text: n.online ? 'connected' : 'disconnected' })];
      if (n.online && !n.report) card.push(el('p', { class: 'sub', text: 'No current engine report.' }));
      if (n.online && n.report) {
        const models = n.report.models || [];
        if (!models.length) card.push(el('p', { class: 'sub', text: 'No engines reported.' }));
        for (const m of models) {
          const down = n.report.available === false || (n.report.unavailableEngines || []).includes(m.engine);
          card.push(el('p', { class: 'sub', text: (m.engine || 'Unknown engine') + ' · ' + m.id + ' · ' + (down ? 'unavailable' : m.running > 0 ? 'running' : 'available') }));
        }
      }
      return el('section', { class: 'engine-card' }, card);
    };
    const render = () => {
      const es = current?.engines ?? {}, nodes = current?.nodes ?? [];
      const strata = nodes.flatMap((n) => n.online && n.report ? n.report.models.filter((m) => String(m.engine).toLowerCase() === 'strata').map((m) => ({ node: n, model: m })) : []);
      const strataCard = el('section', { class: 'engine-card' }, el('h3', { text: 'Strata' }),
        el('span', { class: 'chip' + (strata.some(({ node }) => node.report.available !== false && !(node.report.unavailableEngines || []).includes('strata')) ? ' ok' : ''), text: strata.length ? 'reported' : 'not reported' }),
        ...strata.map(({ node, model }) => el('p', { class: 'sub', text: node.id + ' · ' + model.id + ' · ' + (node.report.available === false || (node.report.unavailableEngines || []).includes(model.engine) ? 'unavailable' : model.running > 0 ? 'running' : 'available') })),
        strata.length ? null : el('p', { class: 'sub', text: 'No connected node currently reports Strata.' }));
      box.replaceChildren(...[
        el('p', { class: 'sub', text: 'Sign-ins stay in each engine container. Status is checked when this page opens and after each action.' }),
        el('h2', { class: 'engines-heading', text: 'Local engines' }), strataCard, localRow(es.localModel ?? {}),
        es.opencode ? row('opencode', es.opencode) : null,
        el('h2', { class: 'engines-heading', text: 'Cloud engines' }),
        ...['claude', 'codex', 'qwen', 'agy'].filter((id) => es[id]).map((id) => (id === 'qwen' ? qwenRow(es[id]) : row(id, es[id]))),
        el('h2', { class: 'engines-heading', text: 'Nodes' }),
        ...(nodes.length ? nodes.map(nodeRow) : [el('p', { class: 'sub', text: 'No paired nodes.' })]),
        ...['board', 'maintenance'].filter((id) => es[id]).map((id) => addonRow(id, es[id])),
        current?.helper?.available ? null : el('div', { class: 'warnbar', text: `Host helper unavailable. Run ${current?.helper?.command || './neon setup'} on the host, then refresh.` }), note
      ].filter(Boolean));
    };
    host.replaceChildren(box); refresh(); return { dirty: () => false };
  }
  window.neonSettings?.register({ id: 'engines', label: 'Engines', mount });
})();
