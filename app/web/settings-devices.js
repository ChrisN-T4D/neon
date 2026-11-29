'use strict';
// Settings > Devices. Pair your own computers so Neon can work on them.
// Builtin containers are always listed; user machines are paired with a one-time code.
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

  function devicesTab(host) {
    const box = el('div', { class: 'roles' }), status = el('div', { class: 'roles-status', role: 'status', 'aria-live': 'polite' });
    host.replaceChildren(box);
    let view = null, pairBox = null;
    const say = (text, bad = false) => { status.className = `roles-status${bad ? ' bad' : ''}`; status.textContent = text; };

    async function load() {
      if (!host.isConnected) return;
      try { view = await api('/settings/devices'); } catch (e) { box.replaceChildren(el('div', { class: 'warnbar', role: 'alert', text: `Could not load devices: ${e.message}` })); return; }
      render();
    }
    async function pair(name, platform) {
      say('Making a pairing code…');
      try { const r = await api('/settings/devices/pair', send('POST', { name, platform })); view = r; showPair(r); render(); say(`Code made for "${name}".`); }
      catch (e) { say(`Could not make a code: ${e.message}`, true); }
    }
    async function remove(name) {
      if (!confirm(`Remove ${name}? Its token stops working at once and Neon can no longer reach it. To use it again, pair it again.`)) return;
      say('Removing…');
      try { view = await api(`/settings/devices/${encodeURIComponent(name)}`, send('DELETE')); render(); say(`Removed "${name}".`); }
      catch (e) { say(`Could not remove: ${e.message}`, true); }
    }
    async function cancelPending(name) {
      say('Cancelling…');
      try { view = await api(`/settings/devices/pending/${encodeURIComponent(name)}`, send('DELETE')); render(); say(`Cancelled "${name}".`); }
      catch (e) { say(`Could not cancel: ${e.message}`, true); }
    }

    function presenceLine(p) {
      if (!p) return null;
      const idle = p.idleSeconds < 60 ? 'in use now' : `idle ${Math.round(p.idleSeconds / 60)} min`;
      return el('div', { class: 'sub', text: p.app ? `${idle} · ${p.app}` : idle });
    }
    // Neon, its phone app and gateway, and the PC tray and node share one version; a device on another one is marked.
    function versionChip(version, state, what) {
      if (state === 'same') return el('span', { class: 'chip ok', text: version });
      if (state === 'older') return el('span', { class: 'chip warn', title: `Neon is ${view.neonVersion}: update ${what}.`, text: `${version}: update` });
      if (state === 'newer') return el('span', { class: 'chip warn', title: `This is newer than Neon (${view.neonVersion}): update Neon.`, text: `${version}: newer than Neon` });
      return el('span', { class: 'chip warn', title: `Made before Neon's parts shared one version. Update ${what}.`, text: version ? `${version}: old, update` : 'version unknown' });
    }
    // A node from before self-update needs this once; after that its Update button does it.
    const byHand = {
      windows: 'run the Windows installer on that PC once (Download Neon for Windows below); the pairing is kept',
      linux: 'on that machine, copy the node folder (app/devices/agents/node) from this Neon again and run sh install-linux.sh; the pairing is kept',
      macos: 'on that machine, copy the node folder (app/devices/agents/node) from this Neon again and restart it; the pairing is kept',
    };
    async function updateOne(id) {
      say(`Updating ${id}… (a Windows PC downloads the installer first, which can take a minute)`);
      updatingNow.add(id); render();
      try { const r = await api(`/settings/devices/${encodeURIComponent(id)}/update`, send('POST')); view = { ...view, ...r }; say(r.result?.already ? `${id} is already on ${view.neonVersion}.` : `${id} is updating to ${view.neonVersion}: it restarts by itself and shows the new version here when it is back.`); }
      catch (e) { say(`Could not update ${id}: ${e.message}`, true); }
      updatingNow.delete(id); render();
    }
    async function updateAll() {
      say('Updating every device that can update itself…');
      try {
        const r = await api('/settings/devices/update-all', send('POST')); view = { ...view, ...r };
        const bad = r.results.filter((x) => !x.ok), good = r.results.length - bad.length;
        say([good ? `${good} updating` : '', bad.length ? `${bad.length} could not: ${bad.map((x) => x.error).join('; ')}` : '', r.phonesNotified ? 'the phone was asked to update (a notification)' : ''].filter(Boolean).join('. ') || 'Nothing to update.', bad.length > 0);
      } catch (e) { say(`Could not update: ${e.message}`, true); }
      render();
    }
    const updatingNow = new Set();
    function updateLine(d) {
      const u = d.update ?? { how: 'none' };
      if (u.how === 'none' || u.how === 'with-neon') return null;
      if (u.how === 'updating' || updatingNow.has(d.id)) return el('div', { class: 'sub' }, el('span', { class: 'chip', text: `updating to ${u.to ?? view.neonVersion}…` }), ' it restarts by itself; the new version shows here when it is back.');
      if (u.how === 'by-hand') return el('div', { class: 'sub', text: `This device's node is from before Neon could update devices. Update it by hand once: ${byHand[d.platform] ?? byHand.linux}. After that, Update does it from here.` });
      if (u.how === 'offline') return el('div', { class: 'sub', text: 'Offline: it can be updated when it is back online.' });
      return el('div', {}, u.error ? el('div', { class: 'sub bad', text: `The last update did not work: ${u.error}` }) : null,
        el('button', { class: 'btn pri', type: 'button', text: `Update to ${view.neonVersion}`, onclick: () => updateOne(d.id) }));
    }
    function row(d) {
      const state = d.online ? el('span', { class: 'chip', text: 'online' }) : el('span', { class: 'chip bad', text: 'offline' });
      const details = el('div', { class: 'sub', text: d.caps.length ? d.caps.join(', ') : 'no extra abilities' });
      if (d.lastSeen) details.append(' · last seen ', when(d.lastSeen));
      const ver = el('div', { class: 'sub' }, 'version ', versionChip(d.version, d.versionState, d.builtin ? 'Neon' : 'this device'), d.builtin && d.versionState !== 'same' ? ' (updates with Neon: ./neon up)' : null);
      const act = d.builtin ? el('div', { class: 'sub', text: 'part of Neon' }) : el('button', { class: 'btn', type: 'button', text: 'Remove', onclick: () => remove(d.id) });
      return el('tr', {},
        el('td', {}, el('strong', { text: d.id }), el('div', { class: 'sub', text: `${d.platform}${d.hostname ? ' · ' + d.hostname : ''}` })),
        el('td', {}, state, presenceLine(d.presence)),
        el('td', {}, details, ver, updateLine(d)),
        el('td', {}, act));
    }

    // The phones the gateway knows, with their app versions (the gateway reports its own version too).
    function phonesBlock() {
      const ph = view.phones; if (!ph) return null;
      if (!ph.known) return el('p', { class: 'sub', text: 'Phone versions: the phone gateway did not answer, or does not let Neon ask (phone_status).' });
      const me = inApp() ? appInfo() : {};
      // Android never installs an app silently: on this phone the app downloads the update and Android asks you to tap Install; any other
      // phone gets a notification asking it to.
      const phoneUpdate = (p) => {
        if (p.versionState === 'same' || p.versionState === 'newer') return null;
        if (me.deviceName && me.deviceName === p.name) {
          if (typeof window.NeonApp?.updateApp !== 'function') return el('div', { class: 'sub', text: 'This app is too old to update itself. Open Neon in Chrome on this phone, go to Settings > Add-ons > Phone, tap Download the app and install it over this one (the pairing is kept).' });
          return el('button', { class: 'btn pri', type: 'button', text: 'Update this app', onclick: () => updateThisApp() });
        }
        return view.phoneNotice ? el('button', { class: 'btn', type: 'button', text: 'Ask the phone to update', onclick: () => askPhone() }) : el('span', { class: 'sub', text: ' Update it from the Neon app on the phone (Settings > Devices).' });
      };
      return el('div', {},
        el('h3', { text: 'Phones' }),
        el('p', { class: 'sub' }, 'Phone gateway ', versionChip(ph.gatewayVersion, ph.gatewayState, 'the phone gateway'), ph.gatewayState === 'same' ? null : ' (the gateway updates with Neon: ./neon up, or where it runs)'),
        ph.list.length ? el('ul', {}, ph.list.map((p) => el('li', {}, el('strong', { text: p.name || 'phone' }), ' · app ', versionChip(p.version, p.versionState, 'the phone app'), ' ', phoneUpdate(p))))
          : el('p', { class: 'sub', text: 'No phone is connected to the gateway right now, so its app version is not known.' }));
    }

    // The code comes only in the answer to "make a code" (the list of waiting devices never holds codes), so it is shown from that answer.
    function showPair(r) {
      const last = r, code = String(r.code ?? '');
      const split = code.slice(0, 4) + ' ' + code.slice(4, 8);
      const packaged = r.platform === 'windows' && r.pcInstaller?.available;
      // The packaged Windows app asks for these values on first launch; the script remains a fallback when no EXE has been built.
      const cmd = r.platform === 'windows' ? `powershell -ExecutionPolicy Bypass -File install-windows.ps1 -NeonUrl ${location.origin} -Code ${code}` : `sh install-linux.sh ${location.origin} ${code}`;
      pairBox = el('div', { class: 'roles' },
        el('h3', { text: `Pairing code for ${last.name}` }),
        ...(packaged ? [el('a', { class: 'btn pri', href: r.pcInstaller.url, download: true, text: 'Download Neon for Windows' }),
          el('p', { class: 'sub', text: 'Run the downloaded installer on the PC. When Neon opens, enter the address and code below.' }),
          el('div', { class: 'sub', text: 'Neon address' }), el('pre', { class: 'pair-cmd', text: location.origin })] : []),
        el('div', { class: 'sub', text: 'One-time code' }),
        el('div', { class: 'pair-code', text: split }),
        el('div', { class: 'sub', text: `Valid until ${when(last.expiresAt)}. It works once and is never shown again.` }),
        ...(packaged ? [] : [el('pre', { class: 'pair-cmd', text: cmd }),
          el('div', { class: 'sub', text: r.platform === 'windows' ? 'Downloadable PC installer is not available on this Neon yet. Copy the agents folder (node and tray) from the repo to the PC, then run this command in its node folder.' : 'Copy the node folder (app/devices/agents/node) to the device first (it needs Node 20 or newer), and run this in that folder. It pairs the device and keeps the node running as a user service.' })]),
        el('div', { class: 'roles-actions' }, el('button', { class: 'btn', type: 'button', text: 'Done', onclick: () => { pairBox = null; render(); } })));
    }

    // The phone pairs with its own gateway (modules/phone), which keeps the phone's key; Neon only asks the gateway for a one-time code.
    // Inside the Neon phone app (0.9.14 and newer) this page pairs the phone in one tap: the code and every gateway address go straight to
    // the app (window.NeonApp.pairGateway), which tries them in turn and answers through window.neonPairResult. Elsewhere it shows the code
    // with steps that match the app's own screens.
    const inApp = () => typeof window.NeonApp?.pairGateway === 'function';
    const appInfo = () => { try { return JSON.parse(window.NeonApp?.appInfo?.() || '{}'); } catch { return {}; } };
    const cleanName = (v) => String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 31).replace(/-+$/, '') || 'phone';
    const tailnet = (u) => { try { const h = new URL(u).hostname, p = h.split('.').map(Number); return h.endsWith('.ts.net') || (p.length === 4 && p[0] === 100 && p[1] >= 64 && p[1] <= 127); } catch { return false; } };
    const copyBtn = (text) => el('button', { class: 'btn', type: 'button', text: 'Copy', onclick: async (e) => { try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Select it and copy'; } } });
    let phoneBox = null, phoneTick = null, phoneFormEl = null;
    const closeBox = () => { phoneBox = null; clearInterval(phoneTick); render(); };

    async function pairThisPhone(name) {
      say('Making a code and pairing this phone…');
      try {
        const { phone: p } = await api('/settings/devices/phone-pair', send('POST', { name }));
        const urls = [p.url, ...(p.fallback_urls ?? [])].filter(Boolean);
        if (!urls.length) throw new Error('the phone gateway has no address set (PHONE_GATEWAY_PUBLIC_URL)');
        phoneBox = el('div', { class: 'roles' }, el('h3', { text: `Pairing this phone as "${p.name}"…` }), el('p', { class: 'sub', text: `Trying ${urls.join(', then ')}.` }));
        render();
        window.neonPairResult = (r) => {
          window.neonPairResult = null;
          phoneBox = el('div', { class: 'roles' },
            r?.ok ? [el('h3', { text: 'This phone is paired' }), el('p', { class: 'sub', text: r.message }),
              el('p', { class: 'sub', text: 'Last step: in Phone app & pairing, allow notifications (approval cards), battery, display over other apps and the microphone.' }),
              el('div', { class: 'roles-actions' }, el('button', { class: 'btn pri', type: 'button', text: 'Open Phone app & pairing', onclick: () => window.NeonApp.openSettings() }),
                el('button', { class: 'btn', type: 'button', text: 'Done', onclick: closeBox }))]
            : [el('div', { class: 'warnbar', role: 'alert', text: r?.message || 'Pairing failed.' }),
              el('div', { class: 'roles-actions' }, el('button', { class: 'btn pri', type: 'button', text: 'Try again', onclick: () => pairThisPhone(name) }),
                el('button', { class: 'btn', type: 'button', text: 'Close', onclick: closeBox }))]);
          phoneFormEl = null; render(); say(r?.ok ? 'Paired.' : 'Pairing did not work; the reason is above.', !r?.ok); load();
        };
        window.NeonApp.pairGateway(JSON.stringify({ urls, code: p.code, name: p.name }));
      } catch (e) { say(`Could not pair: ${e.message}`, true); }
    }

    async function makePhoneCode(name) {
      say('Asking the phone gateway for a code…');
      try {
        const { phone: p } = await api('/settings/devices/phone-pair', send('POST', { name }));
        const code = String(p.code ?? ''), addr = p.url || '', backup = (p.fallback_urls ?? []).filter((u) => u !== addr);
        const until = Date.now() + (p.expires_in_s ?? 300) * 1000, left = el('strong');
        const tick = () => { const sec = Math.max(0, Math.round((until - Date.now()) / 1000)); left.textContent = sec ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} left` : 'expired: make a new code'; if (!sec) clearInterval(phoneTick); };
        clearInterval(phoneTick); tick(); phoneTick = setInterval(() => (left.isConnected ? tick() : clearInterval(phoneTick)), 1000);
        phoneBox = el('div', { class: 'roles' },
          el('h3', { text: `Pair the phone "${p.name}"` }),
          el('p', { class: 'sub' }, el('strong', { text: 'Easiest: ' }), 'on the phone, open the Neon app, tap ⚙ > Neon settings > Devices there and tap ', el('strong', { text: 'Pair this phone' }), '. Nothing to type, and this code is not needed.'),
          el('p', { class: 'sub', text: 'Or type it, on the phone:' }),
          el('ol', { class: 'sub' },
            tailnet(addr) ? el('li', {}, 'Turn ', el('strong', { text: 'Tailscale on' }), ' (this address is a Tailscale one).', backup.length ? ` At home on Wi-Fi you can use ${backup[0]} instead.` : '') : null,
            el('li', {}, 'In the Neon app tap ', el('strong', { text: '⚙' }), ' at the top, then ', el('strong', { text: 'Phone app & pairing' }), '.'),
            el('li', {}, 'Under ', el('strong', { text: 'Phone gateway' }), ', enter the address and code below and tap ', el('strong', { text: 'Pair' }), '.'),
            el('li', {}, 'When it says Paired, allow notifications, then use the buttons there for battery, display over other apps and the microphone.')),
          el('div', { class: 'sub', text: addr.startsWith('http://') ? 'Gateway address (exactly this: it starts with http://, not https://)' : 'Gateway address' }),
          el('div', { class: 'roles-actions' }, el('pre', { class: 'pair-cmd', text: addr || '(the gateway has no address set: PHONE_GATEWAY_PUBLIC_URL)' }), addr ? copyBtn(addr) : null),
          el('div', { class: 'sub', text: 'Pairing code (works once)' }), el('div', { class: 'pair-code', text: `${code.slice(0, 4)} ${code.slice(4)}` }),
          el('div', { class: 'sub' }, left),
          el('div', { class: 'roles-actions' }, el('button', { class: 'btn', type: 'button', text: 'Done', onclick: closeBox })));
        render(); say('Code made. It is valid for 5 minutes.');
      } catch (e) { say(`Could not make a phone code: ${e.message}`, true); }
    }

    async function askPhone() {
      say('Sending the phone a notification…');
      try { await api('/settings/devices/phone-update-notice', send('POST')); say('The phone was asked to update: on it, open the notification or the Neon app, then Settings > Devices > Update this app.'); }
      catch (e) { say(`Could not reach the phone: ${e.message}`, true); }
    }
    function updateThisApp() {
      say('Downloading the update…');
      window.neonUpdateResult = (r) => { say(r?.message || (r?.ok ? 'Android will ask you to tap Install.' : 'The update did not work.'), !r?.ok); };
      window.NeonApp.updateApp();
    }

    // Made once and kept, so the 15-second refresh does not wipe a name being typed.
    function phoneForm() {
      if (phoneFormEl) return phoneFormEl;
      const here = inApp(), info = here ? appInfo() : {};
      const name = el('input', { class: 'roles-in', type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Phone name', maxlength: '31', value: cleanName(info.paired && info.deviceName ? info.deviceName : 'phone') });
      const hint = el('div', { class: 'sub' });
      const showName = () => { hint.textContent = `It will be called "${cleanName(name.value)}".`; };
      name.addEventListener('input', showName); showName();
      phoneFormEl = here
        ? el('div', {},
          el('p', { class: 'sub', text: info.paired ? `This phone is paired as "${info.deviceName}" with ${info.gateway}. Pairing again replaces that.` : 'This phone is not paired with the phone gateway yet. One tap does it:' }),
          el('div', { class: 'roles-actions' }, name, el('button', { class: 'btn pri', type: 'button', text: 'Pair this phone', onclick: () => pairThisPhone(cleanName(name.value)) })), hint)
        : el('div', {},
          el('p', { class: 'sub', text: 'Easiest: open this page inside the Neon app on the phone and tap Pair this phone there. From here, make a code and enter it in the app within 5 minutes.' }),
          el('div', { class: 'roles-actions' }, name, el('button', { class: 'btn pri', type: 'button', text: 'Make a phone code', onclick: () => makePhoneCode(cleanName(name.value)) })), hint);
      return phoneFormEl;
    }

    function pairForm() {
      const name = el('input', { class: 'roles-in', type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Device name', placeholder: 'name, e.g. my-pc', maxlength: '31' });
      const plat = el('select', { class: 'roles-in', 'aria-label': 'Platform' },
        el('option', { value: 'windows', text: 'windows' }),
        el('option', { value: 'linux', text: 'linux' }),
        el('option', { value: 'macos', text: 'macos' }));
      const go = () => { const n = name.value.trim().toLowerCase(); if (!n) { say('Give the device a name first.', true); return; } pair(n, plat.value).then(() => { if (!status.classList.contains('bad')) name.value = ''; }); };
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      return el('div', { class: 'roles-actions' }, name, plat, el('button', { class: 'btn pri', type: 'button', text: 'Make a pairing code', onclick: go }));
    }

    function render() {
      fill(box,
        el('p', { class: 'sub', text: "Devices are the computers Neon can work on. Neon's own containers are always here. To add your PC or another Linux machine, give it a name, make a pairing code, and enter the code on that machine within 10 minutes." }),
        view.neonVersion ? el('p', { class: 'sub' }, 'Neon ', el('strong', { text: view.neonVersion }), '. The phone app, the phone gateway and every PC should run this same version; one that does not is marked.') : null,
        (() => { const n = view.devices.filter((d) => d.update?.how === 'button').length, ph = (view.phones?.list ?? []).filter((p) => p.versionState === 'older' || p.versionState === 'unknown').length;
          return n || (ph && view.phoneNotice) ? el('div', { class: 'roles-actions' }, el('button', { class: 'btn pri', type: 'button', text: `Update all${n ? ` (${n} device${n === 1 ? '' : 's'})` : ''}${ph && view.phoneNotice ? ' and ask the phone' : ''}`, onclick: updateAll })) : null; })(),
        view.devices.length ? el('div', { class: 'tw' }, el('table', { class: 'roles-table' },
          el('thead', {}, el('tr', {}, ['Device', 'State', 'Details', ''].map((h) => el('th', { text: h })))),
          el('tbody', {}, view.devices.map(row)))) : el('p', { class: 'sub', text: 'No devices yet.' }),
        phonesBlock(),
        view.pending.length ? el('div', {}, el('h3', { text: 'Waiting to be paired' }), el('ul', {}, view.pending.map((p) => el('li', {}, `${p.name} (${p.platform}), code valid until ${when(p.expiresAt)}`, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => cancelPending(p.name) }))))) : null,
        pairBox,
        el('h3', { text: 'Pair a device' }),
        view.pcInstaller?.available ? el('p', {}, el('a', { class: 'btn pri', href: view.pcInstaller.url, download: true, text: 'Download Neon for Windows' }),
          el('span', { class: 'sub', text: ` ${Math.round(view.pcInstaller.size / 1048576)} MB · SHA-256: ${view.pcInstaller.sha256}` })) : null,
        pairForm(),
        view.phone ? [el('h3', { text: 'Pair your phone' }), phoneBox, phoneForm()] : null, status);
    }
    load();
    // Keep the online/offline column fresh while this tab is open; stop once it is gone.
    const timer = setInterval(() => { if (!host.isConnected) clearInterval(timer); else load(); }, 15000);
    return { dirty: () => false };
  }

  S.register({ id: 'devices', label: 'Devices', mount: devicesTab });
})();
