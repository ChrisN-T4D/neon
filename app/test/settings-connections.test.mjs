import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Settings > Connections tab, run in a tiny fake DOM. Synthetic connection lists only; fetch is a stub that records every call.
const SRC = readFileSync(new URL('../web/settings-connections.js', import.meta.url), 'utf8');

function makeEl(tag) {
  const n = { nodeType: 1, tagName: String(tag).toLowerCase(), children: [], attrs: {}, className: '', listeners: {}, disabled: false, selected: false, _v: undefined };
  const adopt = (x) => (typeof x === 'string' ? { nodeType: 3, textContent: x } : x);
  n.append = (...xs) => { n.children.push(...xs.map(adopt)); };
  n.replaceChildren = (...xs) => { n.children = xs.map(adopt); };
  n.setAttribute = (k, v) => { n.attrs[k] = String(v); };
  n.addEventListener = (type, f) => { (n.listeners[type] ??= []).push(f); };
  Object.defineProperty(n, 'textContent', {
    get() { return n.children.map((c) => c.textContent).join(''); },
    set(v) { n.children = v === '' || v == null ? [] : [{ nodeType: 3, textContent: String(v) }]; },
  });
  // a <select> reports the chosen option's value, like the browser does; the test sets it to simulate a pick
  Object.defineProperty(n, 'value', {
    get() { return n._v ?? n.children.find((c) => c.selected)?.attrs?.value ?? ''; },
    set(v) { n._v = v; for (const c of n.children) if (c.tagName === 'option') c.selected = c.attrs.value === v; },
  });
  return n;
}
const walk = (node) => { const out = []; const stack = [node]; while (stack.length) { const n = stack.pop(); if (!n || typeof n !== 'object') continue; if (n.nodeType === 1) out.push(n); for (const c of [...(n.children ?? [])].reverse()) stack.push(c); } return out; };
const all = (root, pred) => walk(root).filter(pred);
const find = (root, pred) => walk(root).find(pred);
const tick = () => new Promise((r) => setImmediate(r));
const pick = (sel, v) => { sel.value = v; for (const f of sel.listeners.change ?? []) f(); };
const row = (host, label) => find(host, (n) => n.tagName === 'tr' && n.children[0]?.tagName === 'td' && find(n.children[0], (s) => s.tagName === 'span' && s.textContent === label));
const sel = (r, what) => find(r, (n) => n.tagName === 'select' && n.attrs['aria-label'].endsWith(what));
const who = (r) => sel(r, 'who can use it'), ask = (r) => sel(r, 'approval card');
const chosen = (s) => s.children.find((c) => c.selected)?.attrs.value;
const button = (host, label) => find(host, (n) => n.tagName === 'button' && n.textContent === label);

const VIEW = () => ({
  problem: null,
  connections: [
    { id: 'email', label: 'Email', types: [
      { id: 'read', label: 'Read mail', who: 'all', defaultWho: 'all', ask: 'normal', tools: ['email_search', 'email_read'] },
      { id: 'send', label: 'Send mail', who: 'all', defaultWho: 'all', ask: 'normal', warn: 'Mail goes out without you seeing it first.', tools: ['email_send'] },
    ] },
    { id: 'desktop', label: 'PC desktop', types: [
      { id: 'look', label: 'Look at the screen', who: 'local', defaultWho: 'local', ask: 'normal', tools: [] },
    ] },
  ],
});

// routes: {'GET /settings/connections': () => view | Response-ish}
function boot(routes, { confirmAnswer = true } = {}) {
  const registered = [], calls = [], confirms = [];
  const document = { createElement: makeEl, createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) };
  const window = { neonSettings: { register(tab) { registered.push(tab); } } };
  const fetchImpl = async (path, opts = {}) => {
    const method = opts.method ?? 'GET';
    calls.push({ path, method, body: opts.body ? JSON.parse(opts.body) : undefined, headers: opts.headers });
    const h = routes[`${method} ${path}`];
    if (!h) return { ok: false, status: 404, json: async () => ({ error: 'no such route' }) };
    const r = await h(opts.body ? JSON.parse(opts.body) : undefined);
    return r && 'status' in r ? { ok: r.status < 400, status: r.status, json: async () => r.body } : { ok: true, status: 200, json: async () => r };
  };
  const ctx = vm.createContext({ window, document, fetch: fetchImpl, confirm: (t) => { confirms.push(t); return confirmAnswer; } });
  vm.runInContext(SRC, ctx);
  return { registered, calls, confirms };
}
async function mounted(routes, opts) {
  const b = boot(routes, opts), host = makeEl('div'), api = b.registered[0].mount(host);
  await tick();
  return { ...b, host, api };
}

test('the Connections tab registers itself on window.neonSettings and loads the list from /settings/connections', async () => {
  const t = await mounted({ 'GET /settings/connections': () => VIEW() });
  assert.equal(t.registered.length, 1); assert.deepEqual([t.registered[0].id, t.registered[0].label], ['connections', 'Connections']);
  assert.deepEqual(t.calls.map((c) => `${c.method} ${c.path}`), ['GET /settings/connections']);
  assert.deepEqual(all(t.host, (n) => n.tagName === 'h3').map((n) => n.textContent), ['Email', 'PC desktop'], 'one heading per connection');
  assert.equal(all(t.host, (n) => n.tagName === 'tr' && n.children[0]?.tagName === 'td').length, 3, 'one row per permission type');
  assert.equal(typeof t.api.dirty, 'function'); assert.equal(t.api.dirty(), false);
});

test('before the list arrives the tab says it is loading, and a failed load is an alert, not a blank pane', async () => {
  const b = boot({ 'GET /settings/connections': () => ({ status: 500, body: { error: 'the gateway is not ready' } }) }), host = makeEl('div');
  b.registered[0].mount(host); assert.match(host.textContent, /Loading/);
  await tick();
  const alert = find(host, (n) => n.attrs.role === 'alert'); assert.ok(alert); assert.equal(alert.textContent, 'the gateway is not ready');
});

test('each row has a who select (all engines / local model only / off) and an ask select (normal / always ask / don\'t ask) showing what is saved, each with its own accessible name', async () => {
  const t = await mounted({ 'GET /settings/connections': () => VIEW() });
  const send = row(t.host, 'Send mail'), look = row(t.host, 'Look at the screen');
  assert.deepEqual(who(send).children.map((o) => o.attrs.value), ['all', 'local', 'off']); assert.deepEqual(ask(send).children.map((o) => o.attrs.value), ['normal', 'always', 'never']);
  assert.deepEqual([chosen(who(send)), chosen(ask(send))], ['all', 'normal']); assert.deepEqual([chosen(who(look)), chosen(ask(look))], ['local', 'normal'], 'a saved local-only default shows as local');
  assert.equal(who(send).attrs['aria-label'], 'Email: Send mail: who can use it'); assert.equal(ask(send).attrs['aria-label'], 'Email: Send mail: approval card');
  assert.match(who(send).children[0].textContent, /\(default\)/, 'the default choice is labelled');
  assert.doesNotMatch(who(look).children[0].textContent, /\(default\)/); assert.match(who(look).children[1].textContent, /\(default\)/);
  assert.ok(find(row(t.host, 'Read mail'), (n) => n.tagName === 'summary' && n.textContent === '2 tools'), 'the tool names are listed behind a summary');
  assert.equal(row(t.host, 'Look at the screen').children[3].textContent, 'none', 'a type with no tools says so');
});

test('choosing a different value marks the row changed and enables Save; choosing the saved value again undoes it', async () => {
  const t = await mounted({ 'GET /settings/connections': () => VIEW() });
  const save = button(t.host, 'Save changes'), r = row(t.host, 'Read mail'); assert.equal(save.disabled, true, 'nothing to save yet');
  pick(who(r), 'local'); assert.equal(save.disabled, false); assert.equal(t.api.dirty(), true); assert.match(r.children[0].textContent, /\(changed\)/);
  pick(who(r), 'all'); assert.equal(save.disabled, true); assert.equal(t.api.dirty(), false); assert.doesNotMatch(r.children[0].textContent, /\(changed\)/);
  assert.equal(t.calls.length, 1, 'picking never talks to the server until Save');
});

test('"Don\'t ask" shows the warning for that permission and only then', async () => {
  const t = await mounted({ 'GET /settings/connections': () => VIEW() });
  const send = row(t.host, 'Send mail'), warn = () => send.children[2].textContent;
  assert.doesNotMatch(warn(), /goes out/); pick(ask(send), 'never'); assert.match(warn(), /Mail goes out without you seeing it first/);
  pick(ask(send), 'always'); assert.doesNotMatch(warn(), /goes out/);
  const read = row(t.host, 'Read mail'); pick(ask(read), 'never'); assert.doesNotMatch(read.children[2].textContent, /goes out|\./, 'a type with no warning shows none');
});

test('Save sends only the fields that differ, as {changes:[{conn,type,who?,ask?}]}, then shows the saved list and clears the pending edits', async () => {
  const after = VIEW(); after.connections[0].types[1].ask = 'never'; after.connections[0].types[0].who = 'local';
  const t = await mounted({ 'GET /settings/connections': () => VIEW(), 'PUT /settings/connections': () => after });
  pick(ask(row(t.host, 'Send mail')), 'never'); pick(who(row(t.host, 'Read mail')), 'local');
  button(t.host, 'Save changes').listeners.click[0](); await tick();
  const c = t.calls[1]; assert.deepEqual([c.method, c.path, c.headers['content-type']], ['PUT', '/settings/connections', 'application/json']);
  assert.deepEqual([...c.body.changes].sort((a, b) => a.type.localeCompare(b.type)), [{ conn: 'email', type: 'read', who: 'local' }, { conn: 'email', type: 'send', ask: 'never' }]);
  assert.equal(t.api.dirty(), false); assert.equal(button(t.host, 'Save changes').disabled, true);
  assert.equal(chosen(ask(row(t.host, 'Send mail'))), 'never', 'the redrawn list shows what the server saved'); assert.equal(chosen(who(row(t.host, 'Read mail'))), 'local');
  assert.equal(find(t.host, (n) => n.attrs.role === 'status').textContent, 'Saved.');
});

test('a refused save keeps the edits so nothing is lost, and says why', async () => {
  const t = await mounted({ 'GET /settings/connections': () => VIEW(), 'PUT /settings/connections': () => ({ status: 400, body: { error: 'send is not a permission of desktop' } }) });
  pick(who(row(t.host, 'Send mail')), 'off'); button(t.host, 'Save changes').listeners.click[0](); await tick();
  const st = find(t.host, (n) => n.attrs.role === 'status'); assert.match(st.textContent, /Could not save: send is not a permission of desktop/); assert.match(st.className, /bad/);
  assert.equal(t.api.dirty(), true); assert.equal(chosen(who(row(t.host, 'Send mail'))), 'off', 'the pick is still there');
});

test('Discard reloads from the server and drops unsaved picks', async () => {
  const t = await mounted({ 'GET /settings/connections': () => VIEW() });
  pick(who(row(t.host, 'Send mail')), 'off'); assert.equal(t.api.dirty(), true);
  button(t.host, 'Discard').listeners.click[0](); await tick();
  assert.equal(t.calls.length, 2); assert.equal(t.api.dirty(), false); assert.equal(chosen(who(row(t.host, 'Send mail'))), 'all');
  assert.equal(find(t.host, (n) => n.attrs.role === 'status').textContent, 'Changes discarded.');
});

test('Reset all to defaults asks first; declining sends nothing, accepting posts to /settings/connections/reset and shows the defaults', async () => {
  const saved = VIEW(); saved.connections[0].types[1].ask = 'never';
  const defaults = VIEW();
  let t = await mounted({ 'GET /settings/connections': () => saved, 'POST /settings/connections/reset': () => defaults }, { confirmAnswer: false });
  button(t.host, 'Reset all to defaults').listeners.click[0](); await tick();
  assert.equal(t.confirms.length, 1); assert.match(t.confirms[0], /default/); assert.equal(t.calls.length, 1, 'declined: no request'); assert.equal(chosen(ask(row(t.host, 'Send mail'))), 'never');
  t = await mounted({ 'GET /settings/connections': () => saved, 'POST /settings/connections/reset': () => defaults }, { confirmAnswer: true });
  button(t.host, 'Reset all to defaults').listeners.click[0](); await tick();
  assert.deepEqual(t.calls.map((c) => `${c.method} ${c.path}`), ['GET /settings/connections', 'POST /settings/connections/reset']);
  assert.equal(chosen(ask(row(t.host, 'Send mail'))), 'normal'); assert.equal(find(t.host, (n) => n.attrs.role === 'status').textContent, 'Back to the defaults.');
});

test('a problem with the saved file is shown as an alert above the list', async () => {
  const v = VIEW(); v.problem = 'The saved connection settings could not be read; everything is limited to the local model until you save again.';
  const t = await mounted({ 'GET /settings/connections': () => v });
  const alert = find(t.host, (n) => n.attrs.role === 'alert'); assert.ok(alert); assert.equal(alert.textContent, v.problem);
  assert.ok(t.host.children.indexOf(alert) < t.host.children.indexOf(find(t.host, (n) => n.tagName === 'section')), 'before the first connection');
});

test('the footnote says what never skips a card and that jobs cannot answer one', async () => {
  const t = await mounted({ 'GET /settings/connections': () => VIEW() });
  const text = t.host.textContent; assert.match(text, /Deploys, pushes/); assert.match(text, /even when this says 'Don't ask'/); assert.match(text, /Secrets are never available to any engine/); assert.match(text, /unattended/);
});
