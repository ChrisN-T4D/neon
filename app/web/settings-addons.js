'use strict';
(() => {
  const S = window.neonSettings;
  if (!S) return;
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (typeof value === 'function') node[key] = value;
      else if (value != null && value !== false) node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child != null) node.append(child.nodeType ? child : document.createTextNode(String(child)));
    return node;
  };
  // What is left to do once an add-on is on (add-ons without a guide of their own). Credentials and pairing are never part of the install click.
  const next = {
    maintenance: { tab: 'maintenance', steps: ['Open Settings > Maintenance, enter the address of your channel if it asks, sign its engines in, and check that it answers.'] },
    localModel: { tab: 'engines', steps: ['Enter the model server URL and model name in Settings > Engines, then test it.'] },
    autoReview: { tab: 'autoreview', steps: ['Open Auto Review and choose its mode (shadow mode first).'] },
    grading: { steps: ['Check that Writing and the local model answer, then open Grading.'] },
    writing: { steps: ['Open Writing once the service has started.'] },
    connections: { steps: ['List the MCP services and tools Neon may use in modules.json, then save each credential in Settings > Tokens.'] },
    devPreviews: { steps: ['List the development servers to expose in modules.json.'] },
    roomOrganizer: { steps: ['Check that the local vision model can read a photo.'] },
    sitemap: { steps: ['Write the site map in the configuration folder.'] },
    terminal: { steps: ['Open the Coding tab.'] },
    browser: { steps: ['Open the Stage Website tab.'] },
    websearch: { steps: ['Ask Neon to search the web.'] },
  };
  const WAIT_MS = 90000, POLL_MS = 2000;
  const copy = async (text) => { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } };
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

  function mount(host) {
    const box = el('div', { class: 'roles addons-list' });
    host.replaceChildren(box);
    let items = [], helperOk = true, stackDefined = null;
    let panel = null /* { id, kind: 'install'|'off'|'next'|'guide' } */, values = {}, existing = {}, tokenText = {}, choice = {}, tests = {}, signins = {}, busy = null, notice = null /* { id, tone, text, steps } */, loadError = null, healthBusy = false, healthFailed = false;
    const byId = (id) => items.find((x) => x.id === id);
    const nameOf = (id) => byId(id)?.label ?? id;
    const send = async (path, body, method = 'POST') => {
      const r = await fetch(path, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { data });
      return data;
    };
    const shape = (data) => ({ items: Array.isArray(data?.addons) ? data.addons : [], helper: data?.helper !== false, stack: data?.stack?.defined ?? null }); // the list, and the health answer, come in the same shape
    const fetchList = async () => {
      const r = await fetch('/settings/addons', { credentials: 'same-origin' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return shape(await r.json());
    };
    const adopt = (got) => { items = got.items; helperOk = got.helper; stackDefined = got.stack; };
    // The server works out one state per add-on (core/addons/status.mjs); the page only shows it.
    const statusOf = (a) => a.status ?? { state: a.enabled ? 'connected' : 'off', detail: '', fix: null };
    const stateOf = (a) => {
      switch (statusOf(a).state) {
        case 'off': return [['', 'off'], ...(a.containers?.missing?.length ? [['warn', 'containers not defined here']] : [])];
        case 'restarting': return [['warn', a.enabled ? 'turning off, restarting' : 'saved, restarting']];
        case 'setup': return [['warn', 'needs setup']];
        case 'fix': return [['bad', 'needs fixing']];
        case 'checking': return [healthFailed ? ['warn', 'could not check'] : ['', 'checking…']];
        default: return [['ok', 'connected']];
      }
    };
    const rank = { fix: 0, setup: 1, restarting: 2, checking: 3, connected: 4 }; // what needs you comes first
    // The live tests (Home Assistant, Railway, the vault...) reach out to the service, so they run here, once the list is up, and the chips fill in.
    const checkHealth = async (force = false) => {
      if (healthBusy) return;
      healthBusy = true; healthFailed = false; render();
      try { adopt(shape(await send('/settings/addons/health', { force }))); } catch { healthFailed = true; }
      healthBusy = false;
      if (items.some((a) => statusOf(a).state === 'checking')) healthFailed = true; // never ask twice in a row for the same thing
      render();
    };
    // Why a container cannot be started here, in words: Neon only starts what this installation's Compose files define.
    const whyNot = (a) => {
      const c = a.containers; if (!c?.missing?.length) return null;
      return `Neon can only start containers that this installation's Compose files define, and it never builds new ones by itself. ${a.label} runs in ${c.services.join(', ')}; the files here define ${stackDefined?.length ? stackDefined.join(', ') : 'a smaller set'}, which leaves out ${c.missing.join(', ')}. A standard install (./neon setup) defines all of them; this one was started with fewer.${a.existing ? ' You can still use one you already run: choose "I already run it".' : ' To use it here, add those services to the Compose files, then install again.'}`;
    };
    // After the click Neon restarts; wait for it to answer again and show the add-on as on (or off) before saying so.
    const waitForRestart = async (id, wantOn) => {
      const until = Date.now() + WAIT_MS;
      await new Promise((r) => setTimeout(r, 1500));
      while (Date.now() < until && box.isConnected !== false) {
        try {
          const got = await fetchList(); const a = got.items.find((x) => x.id === id);
          if (a && a.enabled === wantOn && !a.pendingRestart) { adopt(got); return true; }
        } catch { /* Neon is restarting, or the sign-in needs renewing: try again */ }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      return false;
    };
    // kind: 'install' (run it with Neon, or switch on with the values), 'connect' (one you already run), 'off'. A guide stays open afterwards so the next step is in front of you.
    const run = async (id, kind) => {
      const inGuide = panel?.id === id && panel.kind === 'guide';
      busy = { id, text: kind === 'off' ? 'Turning off…' : kind === 'connect' ? 'Connecting…' : 'Installing…' }; notice = null; render();
      const wantOn = kind !== 'off';
      try {
        const path = `/settings/addons/${encodeURIComponent(id)}/${kind === 'off' ? 'disable' : kind}`;
        const done = await send(path, kind === 'off' ? {} : { values: kind === 'connect' ? (existing[id] ?? {}) : (values[id] ?? {}) });
        const steps = done.steps ?? [];
        if (!done.restart?.started) {
          busy = null; panel = inGuide ? panel : null;
          notice = { id, tone: 'warn', text: `Saved, but Neon could not restart itself (${done.restart?.reason || 'no host helper'}). Restart it on the host (./neon restart) to apply this.`, steps };
          try { adopt(await fetchList()); } catch { /* the page still shows the saved result */ }
          return render();
        }
        busy = { id, text: 'Restarting Neon…' }; render();
        const ok = await waitForRestart(id, wantOn);
        busy = null; panel = inGuide ? panel : (ok && wantOn && statusOf(byId(id) ?? {}).state === 'setup' ? { id, kind: 'next' } : null);
        notice = ok ? { id, tone: 'ok', text: wantOn ? (inGuide ? `${nameOf(id)} is switched on and Neon has restarted. Test it below.` : `${nameOf(id)} is installed and on.`) : `${nameOf(id)} is off.`, steps }
          : { id, tone: 'warn', text: 'Saved, but Neon has not come back yet. Reload this page in a minute; if it stays down, check ./neon logs neon.', steps };
      } catch (error) {
        busy = null; notice = { id, tone: 'bad', text: error.message };
      }
      render();
    };
    const testIt = async (a) => {
      tests[a.id] = { pending: true }; render();
      try { tests[a.id] = await send(`/settings/addons/${encodeURIComponent(a.id)}/test`); } catch (error) { tests[a.id] = { ok: false, detail: error.message }; }
      try { adopt(await fetchList()); } catch { /* the result above is still shown */ } // the test updated the row's state on the server
      render();
    };
    // Fix > Test again: ask the server to test once more (ignoring a recent result), then say what came out.
    const recheck = async (a) => {
      tests[a.id] = { pending: true }; render();
      try { adopt(shape(await send('/settings/addons/health', { force: true }))); delete tests[a.id]; } catch (error) { tests[a.id] = { ok: false, detail: error.message }; }
      if (statusOf(byId(a.id) ?? {}).state === 'connected') { panel = null; notice = { id: a.id, tone: 'ok', text: `${a.label} is connected.` }; }
      render();
    };
    const saveToken = async (a, t) => {
      const value = (tokenText[t.name] ?? '').trim(); if (!value) { tests[`token:${t.name}`] = { ok: false, detail: 'Paste the token first.' }; return render(); }
      tests[`token:${t.name}`] = { pending: true }; render();
      try {
        await send(`/settings/tokens/${encodeURIComponent(t.name)}`, { value, description: t.label }, 'PUT');
        tokenText[t.name] = ''; t.saved = true; tests[`token:${t.name}`] = { ok: true, detail: 'Saved. Neon keeps it locked away; it is never shown again.' };
      } catch (error) { tests[`token:${t.name}`] = { ok: false, detail: error.message }; }
      render();
    };

    // Neon's own sign-in to Money Matters (an OAuth grant, not a token you paste): start it, hand over the link to open, notice when the callback page has finished it.
    const nap = (ms) => new Promise((r) => setTimeout(r, ms));
    const signinPath = (a) => `/settings/addons/${encodeURIComponent(a.id)}/signin`;
    const startSignin = async (a) => {
      signins[a.id] = { phase: 'starting' }; render();
      try {
        const r = await send(signinPath(a));
        if (!/^https?:\/\//.test(String(r.url))) throw new Error('Money Matters sent back something that is not a web address.');
        signins[a.id] = { phase: 'waiting', url: r.url }; render();
        const until = Date.now() + 5 * 60 * 1000;
        while (Date.now() < until && box.isConnected !== false && signins[a.id]?.phase === 'waiting') {
          await nap(POLL_MS);
          let s = null; try { const x = await fetch(signinPath(a), { credentials: 'same-origin' }); s = x.ok ? await x.json() : null; } catch { /* Neon may be restarting */ }
          if (s && s.signedIn && !s.pending && signins[a.id]?.phase === 'waiting') {
            signins[a.id] = { phase: 'restarting' }; render();
            await nap(3000); // the callback page restarts Neon; wait for it to answer again
            const until2 = Date.now() + 60000;
            while (Date.now() < until2 && box.isConnected !== false) { try { adopt(await fetchList()); break; } catch { await nap(POLL_MS); } }
            signins[a.id] = { phase: 'done' }; return render();
          }
        }
        if (signins[a.id]?.phase === 'waiting') signins[a.id] = { phase: 'error', text: 'Nothing came back within five minutes. Press the button to start again.' };
      } catch (error) { signins[a.id] = { phase: 'error', text: error.message }; }
      render();
    };
    const signOut = async (a) => {
      signins[a.id] = { phase: 'restarting', text: 'Signing out…' }; render();
      try { await send(signinPath(a), {}, 'DELETE'); await nap(3000); const until = Date.now() + 60000; while (Date.now() < until) { try { adopt(await fetchList()); break; } catch { await nap(POLL_MS); } } signins[a.id] = { phase: 'out' }; }
      catch (error) { signins[a.id] = { phase: 'error', text: error.message }; }
      render();
    };

    // ---- pieces
    const field = (a, f, store = values) => {
      const own = (store[a.id] ??= {});
      const label = el('span', { text: f.label });
      if (f.kind === 'device') {
        const list = a.devices ?? [];
        if (own[f.key] === undefined) own[f.key] = f.value || '';
        return el('label', { class: 'addons-field' }, label, list.length
          ? el('select', { onchange: (e) => { own[f.key] = e.target.value; } }, el('option', { value: '', text: 'Choose a paired PC…' }), list.map((d) => el('option', { value: d.id, selected: own[f.key] === d.id, text: `${d.id}${d.online ? '' : ' (offline)'}` })))
          : el('span', { class: 'sub', text: 'No PC is paired yet. Do step 1 first: pair one in Settings > Devices.' }));
      }
      return el('label', { class: 'addons-field' }, label,
        el('input', { type: 'text', value: own[f.key] ?? f.value ?? '', placeholder: f.placeholder ?? '', autocomplete: 'off', spellcheck: 'false', oninput: (e) => { own[f.key] = e.target.value; } }));
    };
    const stepList = (steps) => el('ol', { class: 'addons-steps' }, (steps ?? []).map((st) => {
      if (typeof st === 'string') return el('li', { text: st });
      return el('li', {}, st.text, st.code ? el('div', { class: 'addons-code' }, el('code', { text: st.code }), el('button', { class: 'btn', type: 'button', text: 'Copy', onclick: async (e) => { const ok = await copy(st.code); e.target.textContent = ok ? 'Copied' : 'Select and copy'; } })) : null);
    }));
    const links = (list) => (list?.length ? el('p', { class: 'addons-links' }, list.map((l) => el('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', text: `${l.label} ↗` }))) : null);
    const resultLine = (r) => (!r ? null : r.pending ? el('p', { class: 'sub', role: 'status', text: 'Working…' }) : el('p', { class: r.ok ? 'addons-ok' : 'warnbar', role: r.ok ? 'status' : 'alert', text: r.detail }));
    const tokenBox = (a, t) => {
      const r = tests[`token:${t.name}`];
      return el('div', { class: 'addons-token' }, el('label', { class: 'addons-field' }, el('span', { text: `${t.label}${t.saved ? ' (one is saved; paste a new one to replace it)' : ''}` }),
        el('input', { type: 'password', placeholder: t.saved ? '••••••••' : 'Paste it here', autocomplete: 'off', spellcheck: 'false', oninput: (e) => { tokenText[t.name] = e.target.value; } })),
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn', type: 'button', text: t.saved ? 'Replace token' : 'Save token', disabled: r?.pending ? true : null, onclick: () => saveToken(a, t) }), t.saved ? el('span', { class: 'chip ok', text: 'saved' }) : null), resultLine(r));
    };
    const signinBlock = (a) => {
      if (!a.guide?.connect?.signin) return null;
      const st = a.signin ?? {}, ui = signins[a.id] ?? { phase: 'idle' }, set = (v) => { signins[a.id] = v; render(); };
      const chip = el('span', { class: `chip ${st.signedIn ? 'ok' : 'warn'}`, text: st.signedIn ? 'Neon is signed in' : 'Not signed in yet' });
      let body;
      if (ui.phase === 'starting') body = el('p', { class: 'sub', role: 'status', text: 'Contacting Money Matters…' });
      else if (ui.phase === 'waiting') body = [
        el('p', { class: 'sub', role: 'status', text: 'A sign-in is waiting. Open the link, sign in to Money Matters and approve. This page notices when it is done.' }),
        el('div', { class: 'addons-actions' }, el('a', { class: 'btn pri', href: ui.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open the Money Matters sign-in ↗' }), el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => set({ phase: 'idle' }) }))];
      else if (ui.phase === 'restarting') body = el('p', { class: 'sub', role: 'status', text: ui.text ?? 'Signed in. Neon is restarting to load Money Matters\' tools…' });
      else if (ui.phase === 'confirm-out') body = [
        el('p', { class: 'sub', text: 'Sign Neon out of Money Matters? Neon restarts and loses its Money Matters tools until you sign in again.' }),
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: 'Sign Neon out', onclick: () => signOut(a) }), el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => set({ phase: 'idle' }) }))];
      else body = [
        ui.phase === 'done' ? el('p', { class: 'addons-ok', role: 'status', text: 'Neon is signed in to Money Matters. Test it below.' }) : null,
        ui.phase === 'out' ? el('p', { class: 'sub', role: 'status', text: 'Neon is signed out of Money Matters.' }) : null,
        ui.phase === 'error' ? el('div', { class: 'warnbar', role: 'alert', text: ui.text }) : null,
        st.address === false ? el('p', { class: 'sub', text: 'Money Matters has no address yet: start it with Neon or save the address of the one you run, then sign in.' }) : null,
        el('div', { class: 'addons-actions' },
          el('button', { class: st.signedIn ? 'btn' : 'btn pri', type: 'button', text: st.signedIn ? 'Sign in again' : 'Sign Neon in to Money Matters', disabled: st.address === false || busy ? true : null, onclick: () => startSignin(a) }),
          st.signedIn ? el('button', { class: 'btn', type: 'button', text: 'Sign Neon out', disabled: busy ? true : null, onclick: () => set({ phase: 'confirm-out' }) }) : null)];
      return el('div', { class: 'addons-signin' }, el('div', { class: 'addons-actions' }, el('strong', { text: 'Neon\'s sign-in to Money Matters' }), chip), body);
    };
    // ---- Gmail (the Email add-on): connect accounts, and for each one what Neon may do with it. Nothing here restarts Neon; the server writes each switch to the audit log.
    const gmailPath = (suffix = '') => `/settings/addons/gmail/accounts${suffix}`;
    let gmailUi = { phase: 'idle', label: '', confirm: null, text: '', url: '' }, gmailBusy = false;
    const gmailSet = (v) => { gmailUi = { ...gmailUi, ...v }; render(); };
    const reloadList = async () => { try { adopt(await fetchList()); } catch { /* keep what is shown */ } };
    const sigOf = (accounts) => JSON.stringify((accounts ?? []).map((x) => [x.key, x.email, x.connectedAt]));
    const gmailConnect = async () => {
      const label = String(gmailUi.label ?? '').trim(); gmailSet({ phase: 'starting', text: '' });
      try {
        const first = await fetch(gmailPath(), { credentials: 'same-origin' }).then((r) => r.json()), before = sigOf(first.accounts);
        const r = await send(gmailPath(), { label });
        if (!/^https:\/\//.test(String(r.url))) throw new Error('Neon got back something that is not a web address.');
        gmailSet({ phase: 'waiting', url: r.url });
        const until = Date.now() + 5 * 60 * 1000; let quiet = 0, saw = false;
        while (Date.now() < until && box.isConnected !== false && gmailUi.phase === 'waiting') {
          await nap(POLL_MS);
          let s = null; try { const x = await fetch(gmailPath(), { credentials: 'same-origin' }); s = x.ok ? await x.json() : null; } catch { /* keep waiting */ }
          if (!s) continue;
          if (sigOf(s.accounts) !== before) { await reloadList(); return gmailSet({ phase: 'done', label: '', text: '' }); }
          if (s.pending) { saw = true; quiet = 0; } else if (saw && (quiet += 1) >= 3) return gmailSet({ phase: 'error', text: 'The sign-in ended without connecting an account. Open the Google tab again to see why, or press Connect and try again.' });
        }
        if (gmailUi.phase === 'waiting') gmailSet({ phase: 'error', text: 'Nothing came back within five minutes. Press Connect to start again.' });
      } catch (error) { gmailSet({ phase: 'error', text: error.message }); }
    };
    const gmailAllow = async (x, patch) => {
      gmailBusy = true; render();
      try { await send(gmailPath(`/${encodeURIComponent(x.key)}`), { allow: patch }, 'PATCH'); gmailUi = { ...gmailUi, phase: 'idle', text: '' }; }
      catch (error) { gmailUi = { ...gmailUi, phase: 'error', text: error.message }; }
      await reloadList(); gmailBusy = false; render();
    };
    const gmailRemove = async (x) => {
      gmailBusy = true; gmailUi = { ...gmailUi, confirm: null }; render();
      try { const r = await send(gmailPath(`/${encodeURIComponent(x.key)}`), {}, 'DELETE'); gmailUi = { ...gmailUi, phase: 'removed', text: r.revoked ? `${x.email} was removed, and Google was told to drop Neon's access.` : `${x.email} was removed from Neon. Google could not be reached to drop the access, so also remove Neon at myaccount.google.com/permissions.` }; }
      catch (error) { gmailUi = { ...gmailUi, phase: 'error', text: error.message }; }
      await reloadList(); gmailBusy = false; render();
    };
    // The address Google must be told about when the client is made (step 1). It has to be exactly this, so it comes from Neon, not from a guess.
    const redirectBlock = (a) => {
      if (!a.guide?.connect?.email) return null;
      const r = a.email?.redirect;
      if (!r) return el('div', { class: 'warnbar', role: 'alert', text: 'Neon does not know the https address it is reached at, and Google only accepts https. Set publicUrl (NEON_PUBLIC_URL), restart Neon, and the address to register will appear here.' });
      return el('div', { class: 'addons-code' }, el('span', { class: 'sub', text: 'Authorized redirect URI, exactly:' }), el('code', { text: r }), el('button', { class: 'btn', type: 'button', text: 'Copy', onclick: async (e) => { const ok = await copy(r); e.target.textContent = ok ? 'Copied' : 'Select it and copy'; } }));
    };
    const emailBlock = (a) => {
      if (!a.guide?.connect?.email) return null;
      const st = a.email ?? { configured: false, accounts: [], redirect: null }, ui = gmailUi, accounts = st.accounts ?? [];
      const row = (x) => {
        const sw = (cap, text) => el('label', { class: 'addons-check' },
          el('input', { type: 'checkbox', checked: x.allow[cap] ? true : null, disabled: !x.scopes[cap] || gmailBusy ? true : null, onchange: (e) => gmailAllow(x, { [cap]: e.target.checked }) }),
          el('span', { text: x.scopes[cap] ? text : `${text} Google did not grant this: remove the account and connect it again with every box ticked.` }));
        return el('div', { class: 'gmail-account' },
          el('div', { class: 'addons-actions' }, el('strong', { text: x.email }), el('span', { class: 'sub', text: x.label }), el('span', { class: 'chip ok', text: 'connected' })),
          el('p', { class: 'sub', text: 'Neon can always read this account.' }),
          sw('organize', 'Let Neon label, archive and move mail to the trash. It asks you every time; nothing is deleted for good.'),
          sw('send', 'Let Neon send email from this account. It shows you the whole message and asks every time.'),
          ui.confirm === x.key
            ? el('div', { class: 'addons-actions' }, el('span', { class: 'sub', text: `Remove ${x.email} from Neon?` }), el('button', { class: 'btn pri', type: 'button', text: 'Remove', disabled: gmailBusy ? true : null, onclick: () => gmailRemove(x) }), el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => gmailSet({ confirm: null }) }))
            : el('div', { class: 'addons-actions' }, el('button', { class: 'btn', type: 'button', text: 'Remove this account', disabled: gmailBusy ? true : null, onclick: () => gmailSet({ confirm: x.key }) })));
      };
      let body;
      if (ui.phase === 'starting') body = el('p', { class: 'sub', role: 'status', text: 'Contacting Google…' });
      else if (ui.phase === 'waiting') body = [
        el('p', { class: 'sub', role: 'status', text: 'A connection is waiting. Open the link, choose the Google account and approve. If Google says the app is unverified, press Advanced and then Go to Neon. Leave every box ticked. This page notices when it is done.' }),
        el('div', { class: 'addons-actions' }, el('a', { class: 'btn pri', href: ui.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open the Google sign-in ↗' }), el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => gmailSet({ phase: 'idle' }) }))];
      else body = [
        ui.phase === 'done' ? el('p', { class: 'addons-ok', role: 'status', text: 'The account is connected. Test it below.' }) : null,
        ui.phase === 'removed' ? el('p', { class: 'sub', role: 'status', text: ui.text }) : null,
        ui.phase === 'error' ? el('div', { class: 'warnbar', role: 'alert', text: ui.text }) : null,
        !st.configured ? el('p', { class: 'sub', text: 'Save the Google client ID and secret above first, then connect an account.' }) : null,
        el('label', { class: 'addons-field' }, el('span', { text: 'A name for the account' }), el('input', { type: 'text', value: ui.label ?? '', maxlength: '40', placeholder: 'Personal', autocomplete: 'off', oninput: (e) => { gmailUi.label = e.target.value; } })),
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: accounts.length ? 'Connect another Gmail account' : 'Connect a Gmail account', disabled: !st.configured || !st.redirect || gmailBusy ? true : null, onclick: () => gmailConnect() }))];
      return el('div', { class: 'addons-signin' }, el('div', { class: 'addons-actions' }, el('strong', { text: 'Gmail accounts' }), el('span', { class: `chip ${accounts.length ? 'ok' : 'warn'}`, text: accounts.length ? `${accounts.length} connected` : 'none yet' })), accounts.map(row), body);
    };
    const apkBlock = (a) => {
      const k = a.apk; if (!k) return null;
      return el('section', { class: 'addons-step' }, el('h4', { text: 'The phone app' }),
        k.available ? [
          el('p', { class: 'sub', text: `${k.name} · ${mb(k.size)} · built ${new Date(k.builtAt).toLocaleDateString()}` }),
          el('p', { class: 'sub addons-hash', text: `SHA-256: ${k.sha256}` }),
          el('div', { class: 'addons-actions' },
            el('a', { class: 'btn pri', href: k.url, download: true, text: 'Download the app' }),
            el('button', { class: 'btn', type: 'button', text: 'Copy link', onclick: async (e) => { const ok = await copy(new URL(k.url, location.href).href); e.target.textContent = ok ? 'Link copied' : 'Could not copy'; } })),
          el('p', { class: 'sub', text: 'Copy the link and send it to yourself (the phone asks you to sign in to Neon), or download the file here and move it to the phone.' }),
          el('details', {}, el('summary', { text: 'How to install it on the phone (side-loading)' }), stepList(a.guide?.sideload)),
        ] : [
          el('div', { class: 'warnbar', role: 'alert', text: 'The app file has not been added to this install yet, so there is nothing to download.' }),
          el('p', { class: 'sub', text: 'On the Neon machine, build it with modules/phone/android/build.sh, then copy app/build/outputs/apk/debug/app-debug.apk to downloads/neon-phone.apk in the install folder and press Check again.' }),
        ]);
    };
    const connectActions = (a, mode) => {
      const isEx = mode === 'have' && a.existing, why = whyNot(a);
      if (a.existing && mode === 'need') return [
        why ? el('div', { class: 'warnbar', role: 'alert', text: why }) : null,
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: `Run ${a.label} with Neon`, disabled: why || busy ? true : null, title: why ? 'This installation does not define its containers' : null, onclick: () => run(a.id, 'install') }))];
      if (isEx) return [
        ...a.existing.map((f) => field(a, f, existing)),
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: a.enabled && a.mode === 'external' ? 'Save the address' : `Connect to my ${a.label}`, disabled: busy ? true : null, onclick: () => run(a.id, 'connect') }))];
      return [
        ...(a.fields ?? []).map((f) => field(a, f)),
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: a.id === 'railway' ? 'Connect' : (a.enabled ? 'Save' : 'Save and switch on'), disabled: busy ? true : null, onclick: () => run(a.id, 'install') }))];
    };
    const guidePanel = (a) => {
      const g = a.guide, mode = choice[a.id] ?? (g.connect?.email ? (a.email?.configured ? 'have' : 'need') /* until the Google client is saved, show how to make one */ : (a.enabled && a.mode === 'external' ? 'have' : (a.existing ? 'need' : (a.enabled ? 'have' : 'need'))));
      const pick = (m, title) => el('label', { class: `addons-choice${mode === m ? ' on' : ''}` }, el('input', { type: 'radio', name: `get-${a.id}`, checked: mode === m, onchange: () => { choice[a.id] = m; render(); } }), el('span', { text: title }));
      const pairBtn = g.pair ? el('button', { class: 'btn', type: 'button', text: a.id === 'cad' ? 'Open Settings > Devices' : 'Open device pairing', onclick: () => S.open('devices') }) : null;
      const showTokens = (a.tokens ?? []).filter((t) => !t.existingOnly || mode === 'have');
      return el('div', { class: 'addons-guide addons-wizard' },
        el('h3', { text: `Set up ${a.label}` }),
        el('p', { class: 'sub', text: g.what }),
        apkBlock(a),
        el('section', { class: 'addons-step' }, el('h4', { text: a.apk ? '1. The gateway the phone talks to' : '1. Get it' }),
          el('div', { class: 'addons-choices', role: 'radiogroup' }, pick('need', g.get.need.title), pick('have', g.get.have.title)),
          stepList(g.get[mode].steps), links(g.get[mode].links), redirectBlock(a), mode === 'need' && !a.existing ? pairBtn : null),
        el('section', { class: 'addons-step' }, el('h4', { text: '2. Connect it to Neon' }),
          stepList(g.connect.steps), signinBlock(a), (g.connect.commands ?? []).length ? stepList(g.connect.commands) : null, links(g.connect.links),
          ...showTokens.map((t) => tokenBox(a, t)),
          emailBlock(a),
          ...connectActions(a, mode),
          a.existing ? pairBtn : null),
        el('section', { class: 'addons-step' }, el('h4', { text: '3. Test the connection' }),
          el('p', { class: 'sub', text: 'Checks what is saved now, without changing anything.' }),
          el('div', { class: 'addons-actions' }, el('button', { class: 'btn', type: 'button', text: 'Test connection', disabled: tests[a.id]?.pending || busy ? true : null, onclick: () => testIt(a) })),
          resultLine(tests[a.id])),
        a.enabled && g.after && !a.setup?.missing?.length ? el('div', { class: 'addons-actions' }, el('button', { class: 'btn pri', type: 'button', text: g.after.label, onclick: () => S.open(g.after.tab) })) : null,
        el('div', { class: 'addons-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => { panel = null; render(); } })));
    };
    const blocker = (a) => {
      const off = (a.requires ?? []).filter((r) => !byId(r)?.enabled);
      if (off.length) return `Needs ${off.map(nameOf).join(' and ')} first. Install that, then come back.`;
      return whyNot(a);
    };
    const plan = (a) => {
      const c = a.containers, lines = [];
      if (c && !c.missing.length) lines.push(`Start ${c.services.join(', ')}${c.known ? '' : ' (the host helper is not answering, so this may fail)'}.`);
      lines.push(`Switch ${a.label} on and restart Neon. Running chats stop for a few seconds.`);
      return lines;
    };
    const installPanel = (a) => {
      const stop = blocker(a);
      return el('div', { class: 'addons-guide' },
        el('h3', { text: `Install ${a.label}` }),
        stop ? el('div', { class: 'warnbar', role: 'alert', text: stop }) : el('ul', {}, plan(a).map((l) => el('li', { text: l }))),
        ...(stop ? [] : (a.fields ?? []).map((f) => field(a, f))),
        el('div', { class: 'addons-actions' },
          stop ? null : el('button', { class: 'btn pri', type: 'button', text: `Install ${a.label}`, onclick: () => run(a.id, 'install') }),
          el('button', { class: 'btn', type: 'button', text: stop ? 'Close' : 'Cancel', onclick: () => { panel = null; render(); } })));
    };
    const offPanel = (a) => {
      const dependents = items.filter((x) => x.enabled && (x.requires ?? []).includes(a.id));
      return el('div', { class: 'addons-guide' },
        el('h3', { text: `Turn off ${a.label}` }),
        el('ul', {}, [
          el('li', { text: `Switch ${a.label}${dependents.length ? `, and ${dependents.map((d) => d.label).join(', ')} which need it,` : ''} off and restart Neon. Running chats stop for a few seconds.` }),
          a.containers ? el('li', { text: 'Its containers keep running until you stop them (./neon down).' }) : null]),
        el('div', { class: 'addons-actions' },
          el('button', { class: 'btn pri', type: 'button', text: `Turn off ${a.label}`, onclick: () => run(a.id, 'off') }),
          el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { panel = null; render(); } })));
    };
    // Fix: what is wrong, in words, and the ways out. Which of these appear depends on what is wrong and what the add-on can do.
    const fixIt = (a) => {
      const st = statusOf(a); notice = null;
      if (st.fix === 'start') panel = { id: a.id, kind: 'install' };
      else if (st.fix === 'test' && a.guide) { tests[a.id] = { ok: false, detail: st.detail }; panel = { id: a.id, kind: 'guide' }; }
      else if (st.fix === 'test' && next[a.id]?.tab) return S.open(next[a.id].tab);
      else panel = { id: a.id, kind: 'fix' };
      render();
    };
    const fixPanel = (a) => {
      const st = statusOf(a), info = next[a.id], why = st.fix === 'containers-missing' ? whyNot(a) : null, r = tests[a.id];
      const needed = st.fix === 'requires' ? (a.requires ?? []).filter((id) => byId(id) && !byId(id).enabled) : [];
      const steps = st.fix === 'problems' ? info?.steps : null; // the how-to is only a fix when the add-on's own list is what is wrong
      return el('div', { class: 'addons-guide' },
        el('h3', { text: `Fix ${a.label}` }),
        el('div', { class: 'warnbar', role: 'alert', text: st.detail || 'Something is wrong, but Neon could not say what.' }),
        why ? el('p', { class: 'sub', text: why }) : null,
        steps?.length ? el('ol', {}, steps.map((step) => el('li', { text: step }))) : null,
        resultLine(r),
        el('div', { class: 'addons-actions' },
          ...needed.map((id) => el('button', { class: 'btn pri', type: 'button', text: `${byId(id).guide ? 'Set up' : 'Install'} ${nameOf(id)}`, onclick: () => { panel = { id, kind: byId(id).guide ? 'guide' : 'install' }; notice = null; render(); box.querySelector?.(`[data-addon="${id}"]`)?.scrollIntoView?.({ block: 'start' }); } })),
          a.canTest ? el('button', { class: 'btn pri', type: 'button', text: 'Test again', disabled: r?.pending ? true : null, onclick: () => recheck(a) }) : null,
          info?.tab ? el('button', { class: 'btn', type: 'button', text: 'Open settings', onclick: () => S.open(info.tab) }) : null,
          a.guide && a.existing ? el('button', { class: 'btn', type: 'button', text: 'I already run it', onclick: () => { choice[a.id] = 'have'; panel = { id: a.id, kind: 'guide' }; render(); } }) : null,
          el('button', { class: 'btn', type: 'button', text: 'Turn off', onclick: () => { panel = { id: a.id, kind: 'off' }; render(); } }),
          el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => { panel = null; render(); } })));
    };
    const nextPanel = (a) => {
      const info = next[a.id] ?? { steps: ['Nothing else to set up.'] };
      const action = info.tab ? el('button', { class: 'btn pri', type: 'button', text: info.tab === 'devices' ? 'Open device pairing' : 'Open settings', onclick: () => S.open(info.tab) }) : null;
      return el('div', { class: 'addons-guide' },
        el('h3', { text: `Finish setting up ${a.label}` }),
        statusOf(a).detail ? el('p', { class: 'sub', text: statusOf(a).detail }) : null,
        el('ol', {}, (info.steps ?? ['Nothing else to set up.']).map((step) => el('li', { text: step }))),
        el('div', { class: 'addons-actions' }, action, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => { panel = null; render(); } })));
    };
    const card = (a) => {
      const working = busy?.id === a.id, open = panel?.id === a.id ? panel.kind : null, note = notice?.id === a.id ? notice : null;
      const act = (text, kind, cls = 'btn') => el('button', { class: cls, type: 'button', text, disabled: busy ? true : null, onclick: () => { panel = { id: a.id, kind }; notice = null; render(); } });
      const st = statusOf(a), guided = !!a.guide;
      // One main action, by state: nothing on a connected add-on (it just works), Finish setup when something is missing, Fix when something is wrong.
      const finish = guided ? act('Finish setup', 'guide', 'btn pri')
        : next[a.id]?.tab ? el('button', { class: 'btn pri', type: 'button', text: 'Finish setup', disabled: busy ? true : null, onclick: () => S.open(next[a.id].tab) }) : act('Finish setup', 'next', 'btn pri');
      const actions = st.state === 'off' ? [guided ? act('Set up', 'guide', 'btn pri') : act('Install', 'install', 'btn pri')]
        : st.state === 'restarting' ? []
        : [st.state === 'setup' ? finish : st.state === 'fix' ? el('button', { class: 'btn pri', type: 'button', text: 'Fix', disabled: busy ? true : null, onclick: () => fixIt(a) }) : null,
          guided && (st.state === 'connected' || st.state === 'checking') ? act('Manage', 'guide') : null,
          act('Turn off', 'off')];
      return el('article', { class: 'addons-card', 'data-addon': a.id },
        el('div', { class: 'addons-card-head' }, el('strong', { text: a.label }), stateOf(a).map(([tone, text]) => el('span', { class: `chip ${tone}`.trim(), text }))),
        el('p', { class: 'sub', text: a.description || '' }),
        a.requires?.length && st.state === 'off' ? el('p', { class: 'sub', text: `Requires: ${a.requires.map(nameOf).join(', ')}.` }) : null,
        st.state === 'setup' || st.state === 'connected' ? (st.detail ? el('p', { class: 'sub', role: 'status', text: st.detail }) : null) : null,
        st.state === 'fix' ? el('div', { class: 'warnbar', role: 'alert', text: st.detail }) : null,
        working ? el('p', { class: 'sub', role: 'status', text: busy.text }) : null,
        note ? el('div', { class: note.tone === 'ok' ? 'sub' : 'warnbar', role: note.tone === 'ok' ? 'status' : 'alert' }, note.text, note.steps?.length ? el('ul', {}, note.steps.map((s) => el('li', { text: s }))) : null) : null,
        working ? null : el('div', { class: 'addons-actions' }, ...actions),
        !working && open === 'guide' && guided ? guidePanel(a) : null,
        !working && open === 'install' ? installPanel(a) : null,
        !working && open === 'off' ? offPanel(a) : null,
        !working && open === 'next' ? nextPanel(a) : null,
        !working && open === 'fix' ? fixPanel(a) : null);
    };
    function render() {
      if (loadError) { box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load add-ons: ${loadError}` }), el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => load() })); return; }
      const section = (title, list, empty) => el('section', { class: 'addons-section' }, el('h3', { text: title }), ...(list.length ? list.map(card) : [el('p', { class: 'sub', text: empty })]));
      box.replaceChildren(...[
        el('p', { class: 'sub', text: 'Install switches an add-on on, starts the containers it runs in, and restarts Neon. Add-ons that connect to something outside Neon (Home Assistant, Nextcloud, Railway, CAD, Money Matters, the phone) walk you through getting it and connecting it.' }),
        helperOk ? null : el('div', { class: 'warnbar', role: 'alert', text: 'The host helper is not answering, so add-ons that run in containers cannot be started from here. Run ./neon setup on the host to install it.' }),
        section('On', items.filter((a) => a.enabled).map((a, i) => [a, i]).sort((x, y) => (rank[statusOf(x[0]).state] ?? 9) - (rank[statusOf(y[0]).state] ?? 9) || x[1] - y[1]).map(([a]) => a), 'No add-ons are on.'),
        section('Available to install', items.filter((a) => !a.enabled), 'Everything is installed.'),
        el('button', { class: 'btn', type: 'button', text: 'Check again', disabled: busy || healthBusy ? true : null, onclick: () => load(true) })].filter(Boolean)); // replaceChildren would print a null as the word "null"
      if (!healthBusy && !healthFailed && items.some((a) => statusOf(a).state === 'checking')) checkHealth();
    }
    async function load(force = false) {
      box.replaceChildren(el('p', { class: 'sub', text: 'Loading add-ons…' }));
      healthFailed = false;
      try { adopt(await fetchList()); loadError = null; }
      catch (error) { loadError = error.message; }
      render();
      if (force && !loadError) await checkHealth(true); // "Check again" also tests every connection again, ignoring a recent result
    }
    load();
    return { dirty: () => false };
  }
  S.register({ id: 'addons', label: 'Add-ons', mount });
})();
