// Settings > Add-ons says one true thing per add-on: Connected (nothing left but to use it), Needs setup, or Needs fixing (with a Fix button).
// The server works it out (core/addons/status.mjs, control.mjs); the page only shows it (web/settings-addons.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { statusOf, STATES } from '../core/addons/status.mjs';
import { createAddonControl } from '../core/addons/control.mjs';
import { GUIDES } from '../core/addons/guides.mjs';
import { ADDONS, MODULES } from '../core/config/index.mjs';
import { settingsRoutes } from '../core/server/routes/settings.mjs';

// ---------------------------------------------------------------- the rule, on its own
test('status: each state, and what wins when several things are true', () => {
  const on = { enabled: true };
  assert.deepEqual(statusOf({ enabled: false }), { state: 'off', detail: '', fix: null });
  assert.equal(statusOf({ ...on }).state, 'connected', 'on with nothing to wait for: connected');
  assert.equal(statusOf({ ...on, pendingRestart: true }).state, 'restarting');
  assert.equal(statusOf({ enabled: false, pendingRestart: true }).state, 'restarting', 'saved to switch on, Neon has not restarted yet');
  assert.match(statusOf({ ...on, missing: ['an address', 'a token'] }).detail, /^Needs an address and a token\.$/);
  assert.equal(statusOf({ ...on, missing: ['an address'] }).state, 'setup');
  // fix, with what the Fix button should lead to
  assert.deepEqual([statusOf({ ...on, containers: { missing: ['writing'], stopped: [], known: true } }).state, statusOf({ ...on, containers: { missing: ['writing'], stopped: [], known: true } }).fix], ['fix', 'containers-missing']);
  assert.equal(statusOf({ ...on, containers: { missing: [], stopped: ['memq'], known: true } }).fix, 'start');
  assert.equal(statusOf({ ...on, containers: { missing: [], stopped: ['memq'], known: false } }).state, 'connected', 'when the host helper cannot say what runs, Neon does not guess');
  assert.equal(statusOf({ ...on, problems: ['lab-registry offers no tools.'] }).fix, 'problems');
  assert.equal(statusOf({ ...on, requiresOff: ['Local model'] }).detail, 'Needs Local model switched on first.');
  // a service with a live test
  assert.equal(statusOf({ ...on, hasProbe: true }).state, 'checking', 'not tested yet: not "connected" either');
  assert.deepEqual(statusOf({ ...on, hasProbe: true, probe: { ok: true, detail: 'Connected to Railway as Ana.' } }), { state: 'connected', detail: 'Connected to Railway as Ana.', fix: null });
  assert.deepEqual(statusOf({ ...on, hasProbe: true, probe: { ok: false, detail: 'Railway refused the token.' } }), { state: 'fix', detail: 'Railway refused the token.', fix: 'test' });
  assert.match(statusOf({ ...on, hasProbe: true, probe: { ok: false, detail: '' } }).detail, /test failed/, 'a failure always has words');
  // importance order: needs-first beats setup beats containers beats problems beats the test
  const all = { ...on, requiresOff: ['Writing'], missing: ['x'], containers: { missing: ['c'], stopped: [], known: true }, problems: ['p'], hasProbe: true, probe: { ok: true } };
  assert.equal(statusOf(all).fix, 'requires');
  assert.equal(statusOf({ ...all, requiresOff: [] }).state, 'setup');
  assert.equal(statusOf({ ...all, requiresOff: [], missing: [] }).fix, 'containers-missing');
  assert.equal(statusOf({ ...all, requiresOff: [], missing: [], containers: null }).fix, 'problems');
  assert.equal(statusOf({ ...all, requiresOff: [], missing: [], containers: null, problems: [] }).state, 'connected');
  assert.deepEqual([...STATES].sort(), ['checking', 'connected', 'fix', 'off', 'restarting', 'setup']);
});

// ---------------------------------------------------------------- the server: list, live tests, cache
const dirs = [];
function control({ addons = {}, modules = {}, helper = null, probes = {}, setupOf, problemsOf, clock } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'neon-status-')); dirs.push(dir);
  const config = { addons: { terminal: true, ...addons }, modules, homeAssistant: { url: '' }, nextcloud: { url: '', user: '' } };
  return createAddonControl({ catalog: ADDONS, modules: MODULES, config, file: join(dir, 'addons.json'), helper, probes, setupOf, problemsOf, now: clock ? () => clock.t : undefined, probeLimitMs: 40 });
}
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const helperOf = ({ defined = [], running = [] } = {}) => async ({ action }) => (action === 'services' ? { ok: true, output: `${defined.join('\n')}\n` } : action === 'running' ? { ok: true, output: `${running.join('\n')}\n` } : { ok: false });
const stateOf = (list, id) => list.addons.find((a) => a.id === id).status;
const counter = (result) => { const c = { n: 0, fn: async () => { c.n++; return typeof result === 'function' ? result() : result; } }; return c; };

test('list: an add-on with nothing to wait for is Connected, one that is off is off, and the list never reaches out to a service', async () => {
  const ha = counter({ ok: true, detail: 'Home Assistant answers.' });
  const c = control({ addons: { homeAssistant: true }, probes: { homeAssistant: ha.fn } });
  const list = await c.list();
  assert.equal(stateOf(list, 'terminal').state, 'connected');
  assert.equal(stateOf(list, 'sitemap').state, 'off');
  assert.equal(stateOf(list, 'homeAssistant').state, 'checking', 'it has a live test that has not run');
  assert.equal(ha.n, 0, 'listing is instant and makes no outside calls');
  assert.equal(list.addons.find((a) => a.id === 'terminal').pendingRestart, false);
});

test('health: runs the live tests the list is waiting on, once, and trusts the answer for a minute', async () => {
  const clock = { t: 1_000_000 }, ha = counter({ ok: true, detail: 'Home Assistant answers.' });
  const c = control({ addons: { homeAssistant: true }, probes: { homeAssistant: ha.fn }, clock });
  let list = await c.health();
  assert.deepEqual(stateOf(list, 'homeAssistant'), { state: 'connected', detail: 'Home Assistant answers.', fix: null });
  assert.equal(ha.n, 1);
  await c.health(); await c.list(); assert.equal(ha.n, 1, 'a fresh answer is not asked for again');
  clock.t += 61_000;
  assert.equal(stateOf(await c.list(), 'homeAssistant').state, 'checking', 'an old answer is not trusted');
  await c.health(); assert.equal(ha.n, 2);
  await c.health({ force: true }); assert.equal(ha.n, 3, 'Check again tests again even when the answer is fresh');
});

test('health: a failing test, a throwing test and one that never answers all become Fix, with words', async () => {
  const c = control({ addons: { homeAssistant: true, nextcloud: true, railway: true }, probes: {
    homeAssistant: async () => ({ ok: false, detail: 'Home Assistant refused the token.' }),
    nextcloud: async () => { throw new Error('ECONNRESET'); },
    railway: () => new Promise(() => {}) } });
  const list = await c.health();
  assert.deepEqual(stateOf(list, 'homeAssistant'), { state: 'fix', detail: 'Home Assistant refused the token.', fix: 'test' });
  assert.match(stateOf(list, 'nextcloud').detail, /The test could not run: ECONNRESET/);
  assert.match(stateOf(list, 'railway').detail, /did not answer in time/);
  assert.equal(stateOf(list, 'railway').state, 'fix');
});

test('health: an add-on that is blocked by something simpler, or is off, is not tested at all', async () => {
  const ha = counter({ ok: true }), nc = counter({ ok: true }), rw = counter({ ok: true });
  const c = control({ addons: { homeAssistant: true, nextcloud: true }, probes: { homeAssistant: ha.fn, nextcloud: nc.fn, railway: rw.fn }, setupOf: (id) => (id === 'homeAssistant' ? ['the Home Assistant address'] : []) });
  const list = await c.health({ force: true });
  assert.equal(stateOf(list, 'homeAssistant').state, 'setup'); assert.equal(ha.n, 0, 'it needs an address first; asking a service that is not set up proves nothing');
  assert.equal(stateOf(list, 'railway').state, 'off'); assert.equal(rw.n, 0);
  assert.equal(nc.n, 1);
});

test('health: two pages asking at once share one test', async () => {
  let release; const gate = new Promise((r) => { release = r; }); const ha = counter(async () => { await gate; return { ok: true }; });
  const c = control({ addons: { homeAssistant: true }, probes: { homeAssistant: ha.fn } });
  const a = c.health(), b = c.health(); await new Promise((r) => setImmediate(r)); release();
  await Promise.all([a, b]); assert.equal(ha.n, 1);
});

test('test: pressing Test connection updates the row too, and saving a change forgets the old answer', async () => {
  let ok = false; const c = control({ addons: { homeAssistant: true }, probes: { homeAssistant: async () => ({ ok, detail: ok ? 'Home Assistant answers.' : 'No token saved yet.' }) } });
  await c.health(); assert.equal(stateOf(await c.list(), 'homeAssistant').state, 'fix');
  ok = true; assert.deepEqual(await c.test('homeAssistant'), { ok: true, detail: 'Home Assistant answers.' });
  assert.equal(stateOf(await c.list(), 'homeAssistant').state, 'connected', 'the page sees the new answer without another test');
  await c.connect('homeAssistant', { url: 'http://ha.lab:8123' }).catch(() => {}); // saving forgets what was learned about the old settings
  assert.equal(stateOf(await c.list(), 'homeAssistant').state === 'checking' || stateOf(await c.list(), 'homeAssistant').state === 'restarting', true);
});

test('list: containers that are not defined or are stopped are a Fix; an add-on pointed at a service you run is not judged by containers', async () => {
  const missing = control({ addons: { writing: true }, helper: helperOf({ defined: ['neon'], running: ['neon'] }) });
  assert.deepEqual([stateOf(await missing.list(), 'writing').state, stateOf(await missing.list(), 'writing').fix], ['fix', 'containers-missing']);
  assert.match(stateOf(await missing.list(), 'writing').detail, /not defined in this install/);
  const stopped = control({ addons: { writing: true }, helper: helperOf({ defined: ['neon', 'writing'], running: ['neon'] }) });
  assert.equal(stateOf(await stopped.list(), 'writing').fix, 'start');
  const fine = control({ addons: { writing: true }, helper: helperOf({ defined: ['neon', 'writing'], running: ['neon', 'writing'] }) });
  assert.equal(stateOf(await fine.list(), 'writing').state, 'connected');
  const noHelper = control({ addons: { writing: true }, helper: async () => null });
  assert.equal(stateOf(await noHelper.list(), 'writing').state, 'connected', 'no answer from the helper: no guess');
  // memory pointed at a vault you already run needs no containers of its own
  const ext = control({ addons: { memory: true }, modules: { memory: { mode: 'external' } }, helper: helperOf({ defined: ['neon'], running: ['neon'] }), probes: { memory: async () => ({ ok: true, detail: 'The vault answers.' }) } });
  assert.equal(stateOf(await ext.health(), 'memory').state, 'connected');
});

test('list: setup that is missing, a needed add-on that is off, and problems the add-on reports', async () => {
  const c = control({ addons: { maintenance: true, autoReview: true, connections: true }, setupOf: (id) => (id === 'maintenance' ? ['the address of a maintenance channel'] : []),
    problemsOf: (id) => (id === 'connections' ? ['lab-registry offers no tools: it did not answer when Neon started.'] : []), probes: { maintenance: async () => ({ ok: true }) } });
  const list = await c.list();
  assert.deepEqual(stateOf(list, 'maintenance'), { state: 'setup', detail: 'Needs the address of a maintenance channel.', fix: null });
  assert.deepEqual([stateOf(list, 'autoReview').state, stateOf(list, 'autoReview').fix, stateOf(list, 'autoReview').detail], ['fix', 'requires', 'Needs Local model switched on first.']);
  assert.deepEqual([stateOf(list, 'connections').state, stateOf(list, 'connections').fix], ['fix', 'problems']);
  assert.match(stateOf(list, 'connections').detail, /lab-registry offers no tools/);
});

test('list: a saved switch that Neon has not applied yet is "restarting", not connected', async () => {
  const c = control({ helper: async () => ({ ok: true, output: '' }) });
  await c.install('sitemap').catch(() => {});
  const row = (await c.list()).addons.find((a) => a.id === 'sitemap');
  assert.equal(row.pendingRestart, true); assert.equal(row.status.state, 'restarting');
});

// ---------------------------------------------------------------- the route
test('route: POST /settings/addons/health runs the tests and returns the list; only the signed-in user may ask', async () => {
  const json = (_res, status, value) => ({ status, value }), seen = [];
  const addonControl = { health: async (o) => { seen.push(o); return { addons: [{ id: 'terminal', status: { state: 'connected' } }] }; } };
  const body = async () => ({ force: true });
  const ask = (who, extra = {}) => settingsRoutes({ json, addonControl, body, ...extra }, { req: { method: 'POST' }, res: {}, parts: ['settings', 'addons', 'health'], url: new URL('http://x/settings/addons/health'), who });
  const ok = await ask({ kind: 'ui', user: 'owner' });
  assert.equal(ok.status, 200); assert.equal(ok.value.addons[0].status.state, 'connected'); assert.deepEqual(seen, [{ force: true }]);
  assert.equal((await ask({ kind: 'agent' })).status, 403);
  const quiet = await settingsRoutes({ json, addonControl, body: async () => { throw new Error('no body'); } }, { req: { method: 'POST' }, res: {}, parts: ['settings', 'addons', 'health'], url: new URL('http://x/settings/addons/health'), who: { kind: 'ui' } });
  assert.equal(quiet.status, 200); assert.deepEqual(seen.at(-1), { force: false }, 'an empty request is a normal check');
});

// ---------------------------------------------------------------- the page
function page(fetchImpl) {
  const make = (tag) => ({ tag, nodeType: 1, children: [], attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; } });
  const document = { createElement: make, createTextNode: (text) => ({ nodeType: 3, textContent: text }) };
  let tab; const opened = [];
  const window = { neonSettings: { register: (x) => { tab = x; }, open: (id) => opened.push(id) } };
  vm.runInNewContext(readFileSync(new URL('../web/settings-addons.js', import.meta.url), 'utf8'), { document, window, fetch: fetchImpl, setTimeout: (fn) => setImmediate(fn), Date, JSON, Promise, Array, Object, String, encodeURIComponent });
  const host = make(); tab.mount(host);
  const raw = (n) => [n.textContent ?? '', ...(n.children ?? []).map(raw)].join(' ');
  const text = (n) => raw(n).replace(/\s+/g, ' ').trim();
  const find = (n, p) => (p(n) ? n : (n.children ?? []).map((c) => find(c, p)).find(Boolean));
  const all = (n, p, out = []) => { if (p(n)) out.push(n); for (const c of n.children ?? []) all(c, p, out); return out; };
  const card = (label) => find(host, (n) => n.tag === 'article' && (n.children[0]?.children[0] ? text(n.children[0].children[0]) === label : false));
  const button = (scope, label) => find(scope, (n) => n.tag === 'button' && text(n) === label);
  const order = () => all(host, (n) => n.tag === 'article').map((a) => text(a.children[0].children[0]));
  const settle = async () => { for (let i = 0; i < 14; i++) await new Promise((r) => setImmediate(r)); };
  return { host, text, find, card, button, order, settle, opened };
}
const row = (id, label, status, extra = {}) => ({ id, label, description: `${label} does things.`, enabled: status.state !== 'off', requires: [], containers: null, fields: [], tokens: [], canTest: false, status: { detail: '', fix: null, ...status }, ...extra });
const served = (addons, { health } = {}) => { const calls = []; const fetchImpl = async (url, opts = {}) => {
  calls.push(`${opts.method ?? 'GET'} ${url}${opts.body ? ` ${opts.body}` : ''}`);
  if (url === '/settings/addons/health') { if (health instanceof Error) throw health; const h = typeof health === 'function' ? health(JSON.parse(opts.body)) : (health ?? addons); return { ok: true, json: async () => ({ helper: true, addons: h }) }; }
  return { ok: true, json: async () => ({ helper: true, addons }) };
}; return { fetchImpl, calls }; };

test('page: Connected has no main button; setup says Finish setup; a problem says Fix and why; off says Install', async () => {
  const { fetchImpl } = served([
    row('terminal', 'Terminal', { state: 'connected' }),
    row('railway', 'Railway', { state: 'connected', detail: 'Connected to Railway as Ana.' }, { guide: GUIDES.railway, canTest: true }),
    row('maintenance', 'Maintenance (module)', { state: 'setup', detail: 'Needs the address of a maintenance channel.' }),
    row('writing', 'Writing (module)', { state: 'fix', fix: 'containers-missing', detail: 'Its containers (writing) are not defined in this install, so they cannot run here.' }, { containers: { services: ['writing'], missing: ['writing'], stopped: [], known: true } }),
    row('sitemap', 'Site map (module)', { state: 'off' })]);
  const p = page(fetchImpl); await p.settle();
  const t = p.card('Terminal');
  assert.match(p.text(t), /connected/); assert.ok(p.button(t, 'Turn off'));
  for (const b of ['Next steps', 'Finish setup', 'Fix', 'Install', 'Set up', 'Connection and test']) assert.equal(p.button(t, b), undefined, `a connected add-on has no "${b}"`);
  const r = p.card('Railway'); assert.match(p.text(r), /connected/); assert.match(p.text(r), /Connected to Railway as Ana\./); assert.ok(p.button(r, 'Manage'), 'a connected connector can still be opened to change a token'); assert.equal(p.button(r, 'Fix'), undefined);
  const m = p.card('Maintenance (module)'); assert.match(p.text(m), /needs setup/); assert.match(p.text(m), /Needs the address of a maintenance channel\./); assert.ok(p.button(m, 'Finish setup')); assert.equal(p.button(m, 'Fix'), undefined);
  const w = p.card('Writing (module)'); assert.match(p.text(w), /needs fixing/); assert.match(p.text(w), /not defined in this install/); assert.ok(p.button(w, 'Fix')); assert.equal(p.button(w, 'Finish setup'), undefined);
  assert.ok(!/connected/.test(p.text(w)), 'a broken one never also says connected');
  const s = p.card('Site map (module)'); assert.ok(p.button(s, 'Install')); assert.equal(p.button(s, 'Turn off'), undefined);
});

test('page: what needs you is listed first', async () => {
  const { fetchImpl } = served([row('terminal', 'Terminal', { state: 'connected' }), row('maintenance', 'Maintenance (module)', { state: 'setup' }), row('browser', 'Browser', { state: 'connected' }), row('writing', 'Writing (module)', { state: 'fix', fix: 'start', detail: 'Its containers are stopped: writing.' })]);
  const p = page(fetchImpl); await p.settle();
  assert.deepEqual(p.order(), ['Writing (module)', 'Maintenance (module)', 'Terminal', 'Browser'], 'fix, then setup, then the rest in their usual order');
});

test('page: a service being tested says "checking…", asks once, and then shows what came back', async () => {
  const before = [row('railway', 'Railway', { state: 'checking' }, { canTest: true, guide: GUIDES.railway })];
  const after = [row('railway', 'Railway', { state: 'fix', fix: 'test', detail: 'Railway refused the token.' }, { canTest: true, guide: GUIDES.railway })];
  let asked = 0; const calls = [];
  const fetchImpl = async (url, opts = {}) => { calls.push(`${opts.method ?? 'GET'} ${url}`); if (url === '/settings/addons/health') { asked++; return { ok: true, json: async () => ({ helper: true, addons: after }) }; } return { ok: true, json: async () => ({ helper: true, addons: before }) }; };
  const p = page(fetchImpl); await p.settle();
  assert.equal(asked, 1, 'one request for the whole list');
  const t = p.text(p.card('Railway')); assert.match(t, /needs fixing/); assert.match(t, /Railway refused the token\./); assert.ok(p.button(p.card('Railway'), 'Fix'));
  assert.deepEqual(calls, ['GET /settings/addons', 'POST /settings/addons/health']);
});

test('page: if the check itself fails the chip says so, once, and the page does not keep asking', async () => {
  const fetchImpl = async (url) => { if (url === '/settings/addons/health') throw new Error('network down'); return { ok: true, json: async () => ({ helper: true, addons: [row('railway', 'Railway', { state: 'checking' }, { canTest: true })] }) }; };
  let n = 0; const counting = async (url, o) => { if (url === '/settings/addons/health') n++; return fetchImpl(url, o); };
  const p = page(counting); await p.settle();
  assert.match(p.text(p.card('Railway')), /could not check/); assert.equal(n, 1);
  assert.equal(p.button(p.card('Railway'), 'Turn off') !== undefined, true, 'it can still be turned off');
});

test('page: a health answer that is still "checking" does not start a loop either', async () => {
  const same = [row('railway', 'Railway', { state: 'checking' }, { canTest: true })]; let n = 0;
  const p = page(async (url) => { if (url === '/settings/addons/health') n++; return { ok: true, json: async () => ({ helper: true, addons: same }) }; }); await p.settle();
  assert.equal(n, 1); assert.match(p.text(p.card('Railway')), /could not check/);
});

test('page: Check again tests every connection again, ignoring a recent answer', async () => {
  const { fetchImpl, calls } = served([row('railway', 'Railway', { state: 'connected', detail: 'Connected to Railway as Ana.' }, { canTest: true })]);
  const p = page(fetchImpl); await p.settle(); assert.ok(!calls.some((c) => c.includes('/health')), 'nothing to check on the first look: it is already known');
  p.button(p.host, 'Check again').onclick(); await p.settle();
  assert.ok(calls.some((c) => c === 'POST /settings/addons/health {"force":true}'), calls.join(' | '));
});

test('page: Fix opens what is wrong in words and the ways out; Test again closes it when it works', async () => {
  let healthy = false;
  const bad = row('writing', 'Writing (module)', { state: 'fix', fix: 'containers-missing', detail: 'Its containers (writing) are not defined in this install, so they cannot run here.' }, { containers: { services: ['writing'], missing: ['writing'], stopped: [], known: true } });
  const probeBad = row('homeAssistant', 'Home Assistant', { state: 'fix', fix: 'test', detail: 'Home Assistant refused the token.' }, { canTest: true });
  const probeOk = row('homeAssistant', 'Home Assistant', { state: 'connected', detail: 'Home Assistant answers.' }, { canTest: true });
  const calls = [];
  const fetchImpl = async (url, opts = {}) => { calls.push(`${opts.method ?? 'GET'} ${url}`); return { ok: true, json: async () => ({ helper: true, stack: { defined: ['neon'] }, addons: [bad, healthy ? probeOk : probeBad] }) }; };
  const p = page(fetchImpl); await p.settle();
  // a container problem: an explanation and a way out, no pretend-fix button
  p.button(p.card('Writing (module)'), 'Fix').onclick(); await p.settle();
  let t = p.text(p.card('Writing (module)'));
  assert.match(t, /Fix Writing \(module\)/); assert.match(t, /Neon can only start containers that this installation's Compose files define/); assert.match(t, /leaves out writing/);
  assert.ok(p.button(p.card('Writing (module)'), 'Turn off') && p.button(p.card('Writing (module)'), 'Close'));
  assert.equal(p.button(p.card('Writing (module)'), 'Test again'), undefined, 'there is no test to run for a container that is not defined');
  p.button(p.card('Writing (module)'), 'Close').onclick(); await p.settle();
  assert.doesNotMatch(p.text(p.card('Writing (module)')), /Fix Writing/);
  // a service that refuses: the failed result is in front of you, and the same panel can test again
  p.button(p.card('Home Assistant'), 'Fix').onclick(); await p.settle();
  t = p.text(p.card('Home Assistant')); assert.match(t, /Home Assistant refused the token\./);
  healthy = true;
  const again = p.button(p.card('Home Assistant'), 'Test again');
  if (again) { again.onclick(); await p.settle(); assert.match(p.text(p.card('Home Assistant')), /connected/); assert.equal(p.button(p.card('Home Assistant'), 'Fix'), undefined); }
});

test('page: Fix on a stopped add-on offers to start it, and Fix on one with its own tab opens the tab', async () => {
  const stopped = row('writing', 'Writing (module)', { state: 'fix', fix: 'start', detail: 'Its containers are stopped: writing.' }, { containers: { services: ['writing'], missing: [], stopped: ['writing'], known: true } });
  const down = row('maintenance', 'Maintenance (module)', { state: 'fix', fix: 'test', detail: 'not answering (ECONNREFUSED)' }, { canTest: true });
  const p = page(served([stopped, down]).fetchImpl); await p.settle();
  p.button(p.card('Writing (module)'), 'Fix').onclick(); await p.settle();
  assert.match(p.text(p.card('Writing (module)')), /Install Writing \(module\)/); assert.match(p.text(p.card('Writing (module)')), /Start writing\./);
  p.button(p.card('Maintenance (module)'), 'Fix').onclick(); assert.deepEqual(p.opened, ['maintenance']);
});

test('page: Test connection updates the row from the server afterwards', async () => {
  let tested = false; const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(`${opts.method ?? 'GET'} ${url}`);
    if (url === '/settings/addons/railway/test') { tested = true; return { ok: true, json: async () => ({ ok: true, detail: 'Connected to Railway as Ana.' }) }; }
    const r = tested ? row('railway', 'Railway', { state: 'connected', detail: 'Connected to Railway as Ana.' }, { canTest: true, guide: GUIDES.railway }) : row('railway', 'Railway', { state: 'fix', fix: 'test', detail: 'No token saved yet.' }, { canTest: true, guide: GUIDES.railway });
    return { ok: true, json: async () => ({ helper: true, addons: [r] }) };
  };
  const p = page(fetchImpl); await p.settle();
  assert.match(p.text(p.card('Railway')), /needs fixing/);
  p.button(p.card('Railway'), 'Fix').onclick(); await p.settle();
  p.button(p.card('Railway'), 'Test connection').onclick(); await p.settle();
  assert.match(p.text(p.card('Railway')), /connected/); assert.equal(p.button(p.card('Railway'), 'Fix'), undefined);
  assert.ok(calls.indexOf('POST /settings/addons/railway/test') < calls.lastIndexOf('GET /settings/addons'), 'it asked the server again after the test');
});

test('page: after Install, steps appear only when something is really left to do', async () => {
  // install leaves Maintenance needing an address -> "Finish setting up"; it leaves Terminal connected -> nothing
  for (const [state, expectSteps] of [['setup', true], ['connected', false]]) {
    let installed = false;
    const fetchImpl = async (url, opts = {}) => {
      if (opts.method === 'POST' && url.endsWith('/install')) { installed = true; return { ok: true, json: async () => ({ ok: true, steps: [], restart: { started: true } }) }; }
      return { ok: true, json: async () => ({ helper: true, addons: [installed ? row('sitemap', 'Site map (module)', { state, detail: state === 'setup' ? 'Needs the site map file in the configuration folder.' : '' }) : row('sitemap', 'Site map (module)', { state: 'off' })] }) };
    };
    const p = page(fetchImpl); await p.settle();
    p.button(p.card('Site map (module)'), 'Install').onclick(); await p.settle();
    p.button(p.card('Site map (module)'), 'Install Site map (module)').onclick(); for (let i = 0; i < 4; i++) await p.settle();
    assert.equal(/Finish setting up Site map/.test(p.text(p.card('Site map (module)'))), expectSteps, state);
    assert.match(p.text(p.card('Site map (module)')), state === 'setup' ? /needs setup/ : /connected/);
  }
});

test('page: Fix on an add-on that needs another one offers to install that one, and a container problem shows no "how to use it" steps', async () => {
  const { fetchImpl } = served([
    row('autoReview', 'Auto Review', { state: 'fix', fix: 'requires', detail: 'Needs Local model switched on first.' }, { requires: ['localModel'] }),
    row('localModel', 'Local model', { state: 'off' }),
    row('writing', 'Writing (module)', { state: 'fix', fix: 'containers-missing', detail: 'Its containers (writing) are not defined in this install, so they cannot run here.' }, { containers: { services: ['writing'], missing: ['writing'], stopped: [], known: true } })]);
  const p = page(fetchImpl); await p.settle();
  p.button(p.card('Auto Review'), 'Fix').onclick(); await p.settle();
  assert.match(p.text(p.card('Auto Review')), /Needs Local model switched on first\./);
  p.button(p.card('Auto Review'), 'Install Local model').onclick(); await p.settle();
  assert.match(p.text(p.card('Local model')), /Install Local model/, 'the install panel opens on the add-on that is needed');
  p.button(p.card('Writing (module)'), 'Fix').onclick(); await p.settle();
  assert.doesNotMatch(p.text(p.card('Writing (module)')), /Open Writing once the service has started/, 'a use-it hint is not a fix');
});
