// Settings window for this PC's node (sandboxed renderer, no node). Talks only through window.neonSettings (preload):
// get() -> { settings, error, labels, engines }, save(settings) -> { ok, errors }. First draft by the local 27B, reviewed.
'use strict';
const ENGINE_IDS = ['ollama', 'lmstudio', 'llamacpp'];
const ENGINE_LABELS = { ollama: 'Ollama', lmstudio: 'LM Studio', llamacpp: 'llama.cpp' };
const WHEN_OPTIONS = [['always', 'Always'], ['idle', 'When the PC is idle'], ['hours', 'Between these hours'], ['never', 'Never (paused)']];
const $ = (id) => document.getElementById(id);
let permKeys = [];
let engineInfo = [];

function el(tag, props = {}, kids = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) n[k] = v;
  for (const c of kids) n.appendChild(c);
  return n;
}

function showBanner(msg, type, list = []) {
  const b = $('banner');
  b.textContent = msg;
  if (list.length) b.appendChild(el('ul', {}, list.map((t) => el('li', { textContent: String(t) }))));
  b.className = type;
}
const hideBanner = () => { $('banner').className = 'hidden'; $('banner').textContent = ''; };

function buildPermissions(labels) {
  const box = $('permissions');
  box.textContent = '';
  permKeys = Object.keys(labels);
  for (const key of permKeys) {
    box.appendChild(el('div', { className: 'row' }, [
      el('input', { type: 'checkbox', id: 'perm-' + key }),
      el('label', { htmlFor: 'perm-' + key, textContent: labels[key] }),
    ]));
  }
}

function numberInput(id, min, max) { return el('input', { type: 'number', id, min, max }); }

function buildEngines() {
  const box = $('engines');
  for (const id of ENGINE_IDS) {
    const info = engineInfo.find((e) => e.id === id);
    const when = el('select', { id: 'engine-when-' + id }, WHEN_OPTIONS.map(([v, t]) => el('option', { value: v, textContent: t })));
    const idleRow = el('div', { className: 'row hidden', id: 'engine-idle-row-' + id }, [
      el('label', { htmlFor: 'engine-idle-' + id, textContent: 'Idle for at least (minutes)' }), numberInput('engine-idle-' + id, 1, 240)]);
    const hoursRow = el('div', { className: 'row hidden', id: 'engine-hours-row-' + id }, [
      el('label', { htmlFor: 'engine-from-' + id, textContent: 'From' }), el('input', { type: 'time', id: 'engine-from-' + id }),
      el('label', { htmlFor: 'engine-to-' + id, textContent: 'to' }), el('input', { type: 'time', id: 'engine-to-' + id })]);
    const status = el('span', { className: 'engine-status', id: 'engine-status-' + id });
    if (info) {
      status.textContent = info.up ? 'up' + (info.models && info.models.length ? `, ${info.models.length} model${info.models.length === 1 ? '' : 's'}` : '') : 'not running';
      status.className = 'engine-status ' + (info.up ? 'up' : 'down');
    }
    when.addEventListener('change', () => {
      idleRow.classList.toggle('hidden', when.value !== 'idle');
      hoursRow.classList.toggle('hidden', when.value !== 'hours');
    });
    box.appendChild(el('div', { className: 'engine-card' }, [
      el('div', { className: 'row' }, [
        el('input', { type: 'checkbox', id: 'engine-offer-' + id }),
        el('label', { htmlFor: 'engine-offer-' + id, textContent: 'Offer ' + ((info && info.label) || ENGINE_LABELS[id]) + ' to Neon' }), status]),
      el('div', { className: 'row' }, [el('label', { htmlFor: 'engine-jobs-' + id, textContent: 'Jobs at once' }), numberInput('engine-jobs-' + id, 1, 8)]),
      el('div', { className: 'row' }, [el('label', { htmlFor: 'engine-when-' + id, textContent: 'Take work' }), when]),
      idleRow, hoursRow,
      el('div', { className: 'row' }, [el('label', { htmlFor: 'engine-port-' + id, textContent: 'Port (blank for the usual one)' }), numberInput('engine-port-' + id, 1, 65535)]),
    ]));
  }
}

function setAppsMode(mode) {
  $('apps-all').checked = mode !== 'only';
  $('apps-only').checked = mode === 'only';
  $('only-section').classList.toggle('hidden', mode !== 'only');
}

function apply(s) {
  for (const key of permKeys) $('perm-' + key).checked = !!(s.permissions && s.permissions[key]);
  setAppsMode(s.apps.mode);
  $('apps-only-list').value = s.apps.only.join('\n');
  $('apps-blocked-list').value = s.apps.blocked.join('\n');
  for (const id of ENGINE_IDS) {
    const e = s.engines[id];
    $('engine-offer-' + id).checked = !!e.offer;
    $('engine-jobs-' + id).value = e.concurrency;
    $('engine-when-' + id).value = e.when;
    $('engine-when-' + id).dispatchEvent(new Event('change'));
    $('engine-idle-' + id).value = e.idleMinutes;
    $('engine-from-' + id).value = e.from;
    $('engine-to-' + id).value = e.to;
    $('engine-port-' + id).value = e.port == null ? '' : e.port;
  }
  $('remote-edit').checked = !!s.remoteEdit;
}

const lines = (id) => $(id).value.split('\n').map((x) => x.trim()).filter(Boolean);
const int = (id) => { const v = $(id).value.trim(); return v === '' ? NaN : Number(v); }; // NaN reaches validateSettings, which names the field

function read() {
  const s = { version: 1, remoteEdit: $('remote-edit').checked, permissions: {}, apps: { mode: $('apps-only').checked ? 'only' : 'all', only: lines('apps-only-list'), blocked: lines('apps-blocked-list') }, engines: {} };
  for (const key of permKeys) s.permissions[key] = $('perm-' + key).checked;
  for (const id of ENGINE_IDS) {
    const port = $('engine-port-' + id).value.trim();
    s.engines[id] = { offer: $('engine-offer-' + id).checked, concurrency: int('engine-jobs-' + id), when: $('engine-when-' + id).value,
      idleMinutes: int('engine-idle-' + id), from: $('engine-from-' + id).value, to: $('engine-to-' + id).value, port: port === '' ? null : Number(port) };
  }
  return s;
}

$('apps-all').addEventListener('change', () => setAppsMode('all'));
$('apps-only').addEventListener('change', () => setAppsMode('only'));
$('cancel-btn').addEventListener('click', () => window.close());
$('save-btn').addEventListener('click', async () => {
  const btn = $('save-btn');
  hideBanner();
  btn.disabled = true;
  try {
    const r = await window.neonSettings.save(read());
    if (r && r.ok) showBanner('Saved.', 'success');
    else showBanner('Not saved. Please fix:', 'error', (r && r.errors) || ['unknown error']);
  } catch (e) {
    showBanner('Not saved: ' + (e && e.message ? e.message : String(e)), 'error');
  } finally {
    btn.disabled = false;
  }
});

(async () => {
  $('save-btn').disabled = true;
  try {
    const r = await window.neonSettings.get();
    engineInfo = Array.isArray(r.engines) ? r.engines : [];
    buildPermissions(r.labels || {});
    buildEngines();
    if (r.settings) { apply(r.settings); $('save-btn').disabled = false; }
    // A broken settings file comes back as error plus the defaults: show both, and saving writes a good file again.
    if (r.error) showBanner('The settings file could not be read: ' + r.error, 'error');
  } catch (e) {
    showBanner('Could not load the settings: ' + (e && e.message ? e.message : String(e)), 'error');
  }
})();
