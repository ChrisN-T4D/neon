import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { connect } from 'node:net';
import vm from 'node:vm';
import { createAddonControl } from '../core/addons/control.mjs';
import { loadConfig, ADDONS, MODULES } from '../core/config/index.mjs';
import { createHostHelper, moduleActions, validateHelperRequest, ACTIONS } from '../core/engines/host-helper.mjs';
import { settingsRoutes } from '../core/server/routes/settings.mjs';

const tmp = (name) => mkdtempSync(join(tmpdir(), `neon-${name}-`));
// A helper that knows which services the compose files define and which are running, and records what it was asked to do.
function fakeHelper({ defined = [], running = [], failInstall = false, failPrepare = null, down = false } = {}) {
  const calls = [];
  const helper = async ({ action }) => {
    calls.push(action);
    if (down) return null;
    if (action === 'services') return { ok: true, output: `${defined.join('\n')}\n` };
    if (action === 'running') return { ok: true, output: `${running.join('\n')}\n` };
    if (action.startsWith('prepare-addon-')) return failPrepare ? { ok: false, error: failPrepare } : { ok: true, code: 0, output: 'made mcp_token, curator_token, ocr_token' };
    if (action.startsWith('install-addon-')) return failInstall ? { ok: false, code: 1, output: 'pull access denied for qmd' } : { ok: true, output: '' };
    if (action === 'restart-neon') return { ok: true, started: true };
    return { ok: false, error: 'action is not allowed' };
  };
  return { helper, calls };
}
const setup = (opts = {}, config = {}) => {
  const dir = tmp('addons'), file = join(dir, 'addons.json');
  const cfg = { addons: { terminal: true, ...(config.addons ?? {}) }, modules: config.modules ?? {}, homeAssistant: { url: '' }, nextcloud: { url: '', user: '' }, ...config.rest };
  const h = fakeHelper(opts);
  const control = createAddonControl({ catalog: ADDONS, modules: MODULES, config: cfg, file, helper: opts.noHelper ? null : h.helper });
  return { dir, file, cfg, control, ...h, saved: () => JSON.parse(readFileSync(file, 'utf8')), done: () => rmSync(dir, { recursive: true, force: true }) };
};
const rejects = async (promise, status, pattern) => { try { await promise; } catch (e) { assert.equal(e.status, status, e.message); if (pattern) assert.match(e.message, pattern); return e; } assert.fail('expected a rejection'); };

test('an add-on with no containers installs by writing the switch, and nothing else is started', async () => {
  const t = setup();
  try {
    const r = await t.control.install('sitemap');
    assert.equal(r.ok, true);
    assert.deepEqual(t.saved(), { addons: { sitemap: true } });
    assert.equal(statSync(t.file).mode & 0o777, 0o600);
    assert.ok(!t.calls.some((c) => c.startsWith('install-addon-')), 'no container action');
  } finally { t.done(); }
});

test('a container add-on starts its containers first and saves only after they started', async () => {
  const t = setup({ defined: ['neon', 'writing'], running: ['neon'] });
  try {
    const r = await t.control.install('writing');
    assert.deepEqual(t.calls.filter((c) => c.startsWith('install-addon-')), ['install-addon-writing']);
    assert.equal(t.saved().addons.writing, true);
    assert.match(r.steps.join(' '), /Started writing/);
  } finally { t.done(); }
});

test('an add-on whose containers this installation does not define says so and changes nothing', async () => {
  const t = setup({ defined: ['neon', 'engines'] });
  try {
    const e = await rejects(t.control.install('memory'), 409, /do not define/);
    assert.equal(e.code, 'no-containers'); assert.deepEqual(e.missing, ['memq', 'qmd', 'ocr']);
    assert.ok(!existsSync(t.file), 'nothing saved');
    assert.ok(!t.calls.some((c) => c.startsWith('install-addon-')));
  } finally { t.done(); }
});

test('a module pointed at services you already have needs no containers', async () => {
  const t = setup({ defined: ['neon'] });
  try {
    await t.control.connect('memory', { memqUrl: 'http://192.168.1.10:8951', qmdUrl: 'http://192.168.1.10:8995/mcp' });
    assert.deepEqual(t.saved().modules.memory, { memqUrl: 'http://192.168.1.10:8951', qmdUrl: 'http://192.168.1.10:8995/mcp', mode: 'external' });
    assert.ok(!t.calls.some((c) => c.startsWith('install-addon-') || c.startsWith('prepare-addon-')), 'nothing of ours is started');
    assert.equal((await t.control.list()).addons.find((a) => a.id === 'memory').containers, null);
  } finally { t.done(); }
});

test('when the containers fail to start nothing is switched on and the reason is passed on', async () => {
  const t = setup({ defined: ['neon', 'writing'], failInstall: true });
  try {
    const e = await rejects(t.control.install('writing'), 502, /pull access denied/);
    assert.equal(e.code, 'start-failed'); assert.ok(!existsSync(t.file));
  } finally { t.done(); }
});

test('without the host helper a container add-on cannot start, but a plain one still installs', async () => {
  const t = setup({ noHelper: true });
  try {
    const e = await rejects(t.control.install('writing'), 503, /host helper/); assert.equal(e.code, 'no-helper');
    await t.control.install('sitemap'); assert.equal(t.saved().addons.sitemap, true);
    assert.deepEqual(await t.control.restart(), { started: false, reason: 'no helper' });
  } finally { t.done(); }
});

test('an add-on cannot be installed before what it requires', async () => {
  const t = setup();
  try {
    const e = await rejects(t.control.install('autoReview'), 409, /Local model/); assert.deepEqual(e.needs, ['localModel']);
    await t.control.install('localModel'); t.cfg.addons.localModel = true;
    await t.control.install('autoReview'); assert.equal(t.saved().addons.autoReview, true);
  } finally { t.done(); }
});

test('values an add-on needs are checked and saved where the loader reads them', async () => {
  const t = setup();
  try {
    await rejects(t.control.install('homeAssistant', {}), 400, /address is needed/);
    await rejects(t.control.install('homeAssistant', { url: 'javascript:alert(1)' }), 400, /web address/);
    await rejects(t.control.install('homeAssistant', { url: 'http://user:pw@ha.local:8123' }), 400, /must not have a user name/);
    await rejects(t.control.install('nextcloud', { url: 'https://cloud.example.com/dav' }), 400, /user name is needed/);
    assert.ok(!existsSync(t.file), 'bad input saves nothing');
    await t.control.install('homeAssistant', { url: ' http://ha.local:8123/ ' });
    await t.control.install('nextcloud', { url: 'https://cloud.example.com/remote.php/dav/files/me', user: 'me' });
    await t.control.install('rental', { url: 'http://192.168.1.20:8181/landlord' });
    const s = t.saved();
    assert.equal(s.homeAssistant.url, 'http://ha.local:8123');
    assert.deepEqual(s.nextcloud, { url: 'https://cloud.example.com/remote.php/dav/files/me', user: 'me' });
    assert.equal(s.modules.rental.url, 'http://192.168.1.20:8181/landlord');
    assert.deepEqual([s.addons.homeAssistant, s.addons.nextcloud, s.addons.rental], [true, true, true]);
    // The next time, the saved address is the default: leaving a field empty keeps it.
    await t.control.install('homeAssistant', {}); assert.equal(t.saved().homeAssistant.url, 'http://ha.local:8123');
  } finally { t.done(); }
});

test('turning an add-on off turns off what needs it, and keeps the rest of the file', async () => {
  const t = setup({}, { addons: { localModel: true, autoReview: true } });
  try {
    await t.control.install('sitemap');
    const r = await t.control.disable('localModel');
    assert.deepEqual(r.off.sort(), ['autoReview', 'grading', 'localModel', 'roomOrganizer'], 'everything that needs the local model goes with it');
    const s = t.saved(); assert.equal(s.addons.sitemap, true); assert.equal(s.addons.localModel, false); assert.equal(s.addons.autoReview, false);
    await rejects(t.control.disable('nope'), 404);
  } finally { t.done(); }
});

test('the list says what is real: pending restart, containers missing or stopped, saved values', async () => {
  const t = setup({ defined: ['neon', 'writing'], running: ['neon'] }, { addons: { writing: true } });
  try {
    await t.control.install('sitemap'); await t.control.install('rental', { url: 'http://r.local/app' });
    const view = await t.control.list(), by = (id) => view.addons.find((a) => a.id === id);
    assert.equal(view.helper, true);
    assert.equal(by('sitemap').enabled, false); assert.equal(by('sitemap').pendingRestart, true, 'saved but Neon has not restarted yet');
    assert.deepEqual(by('writing').containers, { services: ['writing'], missing: [], stopped: ['writing'], known: true });
    assert.deepEqual(by('memory').containers.missing, ['memq', 'qmd', 'ocr']);
    assert.equal(by('rental').fields[0].value, 'http://r.local/app');
    assert.equal(by('terminal').containers, null);
    const down = setup({ down: true }); try { const v = await down.control.list(); assert.equal(v.helper, false); assert.equal(v.addons.find((a) => a.id === 'memory').containers.known, false); } finally { down.done(); }
  } finally { t.done(); }
});

test('addons.json is read at start, wins over neon.json, and a broken one is refused with a way out', () => {
  const dir = tmp('overlay'), neon = join(dir, 'neon.json');
  try {
    writeFileSync(neon, JSON.stringify({ addons: { terminal: true, sitemap: false }, modules: { rental: { url: 'http://old.local/' } } }));
    writeFileSync(join(dir, 'addons.json'), JSON.stringify({ addons: { sitemap: true, terminal: false }, homeAssistant: { url: 'http://ha.local:8123' }, modules: { rental: { url: 'http://new.local/' } } }));
    const c = loadConfig(neon);
    assert.equal(c.addons.sitemap, true); assert.equal(c.addons.terminal, false); assert.equal(c.homeAssistant.url, 'http://ha.local:8123'); assert.equal(c.modules.rental.url, 'http://new.local/');
    writeFileSync(join(dir, 'addons.json'), JSON.stringify({ addons: { notAnAddon: true } }));
    assert.throws(() => loadConfig(neon), /do(es)? not understand|notAnAddon/);
    writeFileSync(join(dir, 'addons.json'), '{ nope');
    assert.throws(() => loadConfig(neon), /Delete it/);
    rmSync(join(dir, 'addons.json'));
    assert.equal(loadConfig(neon).addons.sitemap, false, 'without the overlay the host file stands');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('routes: signed-in person only, install and turn off save then restart, errors are plain', async () => {
  const t = setup({ defined: ['neon', 'writing'] }), audit = []; const json = (_res, status, value) => ({ status, value });
  const ctx = (extra = {}) => ({ json, body: async () => extra.body ?? {}, addonControl: t.control, audit: (e) => audit.push(e) });
  const call = (method, path, who = { kind: 'ui', user: 'owner' }, body) => settingsRoutes(ctx({ body }), { req: { method }, res: {}, parts: path.split('/').filter(Boolean), url: new URL(`http://x${path}`), who });
  try {
    assert.equal((await call('GET', '/settings/addons', { kind: 'agent' })).status, 403);
    assert.equal((await call('POST', '/settings/addons/sitemap/install', { kind: 'agent' })).status, 403);
    assert.ok(!existsSync(t.file));
    const ok = await call('POST', '/settings/addons/sitemap/install');
    assert.equal(ok.status, 200); assert.deepEqual(ok.value.restart, { started: true }); assert.equal(t.calls.at(-1), 'restart-neon');
    assert.equal(audit.at(-1).op, 'install'); assert.equal(audit.at(-1).summary, 'sitemap');
    const miss = await call('POST', '/settings/addons/memory/install');
    assert.equal(miss.status, 409); assert.equal(miss.value.code, 'no-containers'); assert.ok(!t.calls.slice(t.calls.lastIndexOf('restart-neon') + 1).some((c) => c === 'restart-neon' || c.startsWith('install-addon-')), 'no restart and no start after a refusal');
    const bad = await call('POST', '/settings/addons/rental/install', undefined, { values: { url: 'ftp://x' } });
    assert.equal(bad.status, 400); assert.equal(bad.value.field, 'url');
    assert.equal((await call('POST', '/settings/addons/nope/install')).status, 404);
    assert.equal((await call('POST', '/settings/addons/terminal/disable')).status, 200);
    assert.equal(t.saved().addons.terminal, false);
    const listed = (await call('GET', '/settings/addons')).value.addons;
    assert.equal(listed.find((a) => a.id === 'terminal').pendingRestart, true, 'terminal is still running until Neon restarts');
    assert.equal(listed.find((a) => a.id === 'terminal').enabled, true);
    assert.equal((await call('DELETE', '/settings/addons/sitemap/install')).status, 404);
  } finally { t.done(); }
});

test('routes without an add-on control keep the old read-only listing', async () => {
  const json = (_res, status, value) => ({ status, value });
  const r = await settingsRoutes({ json }, { req: { method: 'GET' }, res: {}, parts: ['settings', 'addons'], url: new URL('http://x/settings/addons'), who: { kind: 'ui' } });
  assert.equal(r.status, 200); assert.ok(r.value.addons.length > 5);
});

test('helper: every container module gets one fixed install action; nothing else can be asked', () => {
  const actions = moduleActions();
  assert.deepEqual(actions['install-addon-memory'], ['--profile', 'memory', 'up', '-d', 'memq', 'qmd', 'ocr']);
  assert.deepEqual(actions['install-addon-writing'], ['--profile', 'writing', 'up', '-d', 'writing']);
  assert.ok(!('install-addon-board' in actions) && !('install-addon-sitemap' in actions), 'core modules and modules without containers get none');
  for (const argv of Object.values(actions)) assert.ok(argv.every((w) => /^[A-Za-z0-9_-]+$/.test(w)), argv.join(' '));
  assert.deepEqual(validateHelperRequest({ action: 'install-addon-memory' }, { ...actions, ...ACTIONS }), { action: 'install-addon-memory' });
  assert.throws(() => validateHelperRequest({ action: 'install-addon-memory' }), /not allowed/, 'the fixed list alone does not know module actions');
  assert.throws(() => validateHelperRequest({ action: 'install-addon-memory; rm -rf /' }, { ...actions, ...ACTIONS }));
});

test('helper: a manifest cannot smuggle a flag or a path into a compose command', () => {
  const dir = tmp('manifests');
  try {
    const put = (name, m) => { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, 'module.json'), JSON.stringify(m)); };
    put('ok', { id: 'fine', compose: { profile: 'fine', services: ['a', 'b-1'] } });
    put('flag', { id: 'flag', compose: { profile: 'x', services: ['--privileged'] } });
    put('path', { id: 'path', compose: { profile: '../etc', services: ['a'] } });
    put('id', { id: 'a b', compose: { profile: 'p', services: ['a'] } });
    put('core', { id: 'core1', core: true, compose: { profile: 'p', services: ['a'] } });
    assert.deepEqual(Object.keys(moduleActions(dir)), ['install-addon-fine']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('helper: restart-neon answers first and runs after; other actions answer when done', async () => {
  const dir = tmp('helper'), socketPath = join(dir, 'compose.sock'), argvs = [];
  const run = (_bin, argv) => { argvs.push(argv); const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); setTimeout(() => c.emit('close', 0), 400).unref(); return c; };
  const helper = createHostHelper({ socketPath, composeFiles: ['a.yaml', 'b.yaml'], run });
  const ask = (action) => new Promise((resolve, reject) => { const s = connect(socketPath, () => s.write(`${JSON.stringify({ action })}\n`)); let d = ''; const t0 = Date.now(); s.setEncoding('utf8'); s.on('data', (x) => { d += x; if (d.includes('\n')) { s.destroy(); resolve({ reply: JSON.parse(d), ms: Date.now() - t0 }); } }); s.on('error', reject); });
  try {
    await helper.listen();
    const first = await ask('restart-neon'); assert.deepEqual(first.reply, { ok: true, started: true }); assert.ok(first.ms < 300, `replied in ${first.ms} ms`);
    assert.deepEqual(argvs[0], ['compose', '-f', 'a.yaml', '-f', 'b.yaml', 'restart', 'neon']);
    const svc = await ask('services'); assert.equal(svc.reply.ok, true); assert.ok(svc.ms >= 350, 'a normal action answers after compose finishes');
    assert.deepEqual(argvs[1].slice(-4), ['--profile', '*', 'config', '--services']);
    const inst = await ask('install-addon-memory'); assert.equal(inst.reply.ok, true);
    assert.deepEqual(argvs[2].slice(-7), ['--profile', 'memory', 'up', '-d', 'memq', 'qmd', 'ocr']);
    assert.equal((await ask('install-addon-nope')).reply.ok, false);
  } finally { helper.server.close(); rmSync(dir, { recursive: true, force: true }); }
});

// ---- the page ----
function page(fetchImpl) {
  const make = (tag) => ({ tag, nodeType: 1, children: [], attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; } });
  const document = { createElement: make, createTextNode: (text) => ({ nodeType: 3, textContent: text }) };
  let tab; const opened = [];
  const window = { neonSettings: { register: (x) => { tab = x; }, open: (id) => opened.push(id) } };
  const timers = [];
  const setTimeoutFast = (fn) => { timers.push(fn); return setImmediate(fn); };
  vm.runInNewContext(readFileSync(new URL('../web/settings-addons.js', import.meta.url), 'utf8'), { document, window, fetch: fetchImpl, setTimeout: setTimeoutFast, Date, JSON, Promise, Array, Object, String, encodeURIComponent });
  const host = make(); tab.mount(host);
  const raw = (n) => [n.textContent ?? '', ...(n.children ?? []).map(raw)].join(' ');
  const text = (n) => raw(n).replace(/\s+/g, ' ').trim();
  const find = (n, p) => (p(n) ? n : (n.children ?? []).map((c) => find(c, p)).find(Boolean));
  const card = (label) => find(host, (n) => n.tag === 'article' && (n.children[0]?.children[0] ? text(n.children[0].children[0]) === label : false));
  const button = (scope, label) => find(scope, (n) => n.tag === 'button' && text(n) === label);
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  return { host, text, find, card, button, settle, opened };
}
const listOf = (over = {}) => ({ helper: true, addons: [
  { id: 'sitemap', label: 'Site map (module)', description: 'A site map.', enabled: false, requires: [], containers: null, fields: [] },
  { id: 'rental', label: 'Rental (module)', description: 'Rental app.', enabled: false, requires: [], containers: null, fields: [{ key: 'url', label: 'Rental app address', kind: 'url', placeholder: 'http://x', value: '' }] },
  { id: 'memory', label: 'Memory (module)', description: 'A vault.', enabled: false, requires: [], containers: { services: ['memq', 'qmd'], missing: ['memq', 'qmd'], stopped: [], known: true }, fields: [] },
  { id: 'writing', label: 'Writing (module)', description: 'Docs.', enabled: false, requires: [], containers: { services: ['writing'], missing: [], stopped: ['writing'], known: true }, fields: [] },
  { id: 'autoReview', label: 'Auto Review', description: 'Rates cards.', enabled: false, requires: ['localModel'], containers: null, fields: [] },
  { id: 'localModel', label: 'Local model', description: 'A model.', enabled: false, requires: [], containers: null, fields: [] },
  { id: 'terminal', label: 'Terminal', description: 'A shell.', enabled: true, requires: [], containers: null, fields: [] },
  ...(over.extra ?? []) ] });

test('page: Install shows the plan, installs, waits for Neon to come back, then shows next steps', async () => {
  const posts = []; let phase = 'before';
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST') { posts.push({ url, body: JSON.parse(opts.body) }); phase = 'restarting'; return { ok: true, json: async () => ({ ok: true, steps: ['Started writing.', 'Switched Writing (module) on.'], restart: { started: true } }) }; }
    if (phase === 'restarting') { phase = 'down'; throw new Error('connection refused'); }
    const l = listOf(); if (phase === 'down') { phase = 'up'; l.addons.find((a) => a.id === 'writing').enabled = true; l.addons.find((a) => a.id === 'writing').containers.stopped = []; l.addons.find((a) => a.id === 'writing').status = { state: 'connected', detail: '', fix: null }; }
    return { ok: true, json: async () => l };
  };
  const p = page(fetchImpl); await p.settle();
  assert.ok(p.text(p.host).includes('Available to install') && p.text(p.host).includes('Terminal'));
  const w = p.card('Writing (module)');
  assert.equal(p.button(w, 'Install').className, 'btn pri', 'a real button, not a guide link');
  p.button(w, 'Install').onclick(); await p.settle();
  const planned = p.text(p.card('Writing (module)'));
  assert.match(planned, /Start writing\./); assert.match(planned, /restart Neon\. Running chats stop/);
  assert.equal(posts.length, 0, 'nothing happens until the second click');
  p.button(p.card('Writing (module)'), 'Install Writing (module)').onclick();
  await p.settle(); await p.settle(); await p.settle();
  assert.deepEqual(posts, [{ url: '/settings/addons/writing/install', body: { values: {} } }]);
  const after = p.text(p.card('Writing (module)'));
  assert.match(after, /installed and on/); assert.match(after, /Started writing\./); assert.match(after, /connected/);
  assert.doesNotMatch(after, /Next steps|Finish setting up/, 'nothing is left to do, so no steps are shown');
  assert.ok(p.text(p.host).indexOf('On') >= 0 && p.button(p.card('Writing (module)'), 'Turn off'));
});

test('page: fields are sent, a refusal is shown in plain words, a blocked add-on cannot be started', async () => {
  const posts = [];
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST') { posts.push({ url, body: JSON.parse(opts.body) }); return { ok: false, status: 400, json: async () => ({ error: 'Rental app address must be a web address like http://x.' }) }; }
    return { ok: true, json: async () => listOf() };
  };
  const p = page(fetchImpl); await p.settle();
  p.button(p.card('Rental (module)'), 'Install').onclick(); await p.settle();
  const input = p.find(p.card('Rental (module)'), (n) => n.tag === 'input'); assert.ok(input, 'the address field is there');
  input.oninput({ target: { value: 'ftp://nope' } });
  p.button(p.card('Rental (module)'), 'Install Rental (module)').onclick(); await p.settle();
  assert.deepEqual(posts, [{ url: '/settings/addons/rental/install', body: { values: { url: 'ftp://nope' } } }]);
  assert.match(p.text(p.card('Rental (module)')), /must be a web address/);
  // Memory's containers are not defined in this installation: say why, offer no Install button for it.
  p.button(p.card('Memory (module)'), 'Install').onclick(); await p.settle();
  const mem = p.card('Memory (module)'); assert.match(p.text(mem), /leaves out memq, qmd/); assert.equal(p.button(mem, 'Install Memory (module)'), undefined);
  assert.match(p.text(mem), /containers not defined here/);
  // Auto Review needs the local model first.
  p.button(p.card('Auto Review'), 'Install').onclick(); await p.settle();
  assert.match(p.text(p.card('Auto Review')), /Needs Local model first/);
});

test('page: Turn off asks first, and when Neon cannot restart itself the page says what to do', async () => {
  const posts = [];
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST') { posts.push(url); return { ok: true, json: async () => ({ ok: true, steps: ['Switched Terminal off.'], restart: { started: false, reason: 'no helper' } }) }; }
    return { ok: true, json: async () => listOf() };
  };
  const p = page(fetchImpl); await p.settle();
  p.button(p.card('Terminal'), 'Turn off').onclick(); await p.settle();
  assert.equal(posts.length, 0); assert.match(p.text(p.card('Terminal')), /restart Neon/);
  p.button(p.card('Terminal'), 'Turn off Terminal').onclick(); await p.settle();
  assert.deepEqual(posts, ['/settings/addons/terminal/disable']);
  assert.match(p.text(p.card('Terminal')), /could not restart itself \(no helper\)/); assert.match(p.text(p.card('Terminal')), /\.\/neon restart/);
});

test('page: a list that will not load shows the reason and a way to try again', async () => {
  let n = 0; const p = page(async () => { n++; if (n === 1) return { ok: false, status: 403, json: async () => ({}) }; return { ok: true, json: async () => listOf() }; });
  await p.settle(); assert.match(p.text(p.host), /Could not load add-ons: HTTP 403/);
  p.button(p.host, 'Try again').onclick(); await p.settle(); assert.match(p.text(p.host), /Available to install/);
});

// ---- "on" is not "connected": Maintenance and Memory must say what is missing, never send the person round in a circle ----
const setupOn = { maintenance: { enabled: true, mode: 'bundled', missing: ['the address of a maintenance channel'] }, memory: { enabled: true, mode: 'external', missing: ['the curator token file (/run/secrets/memory/curator_token)'] } };

test('routes: Maintenance and Memory switched on with nothing behind them say what is missing; switched off is still off', async () => {
  const { maintenanceRoutes } = await import('../core/server/routes/maintenance.mjs'), { memoryRoutes } = await import('../core/server/routes/memory.mjs');
  const json = (_res, status, value) => ({ status, value });
  const m = (ctx, method = 'GET', parts = ['settings', 'maintenance'], who = { kind: 'ui' }) => maintenanceRoutes({ json, body: async () => ctx.body ?? {}, ...ctx }, { req: { method }, res: {}, parts, who });
  const mem = (ctx, method = 'GET', parts = ['settings', 'memory']) => memoryRoutes({ json, ...ctx }, { req: { method }, res: {}, parts, who: { kind: 'ui' } });
  const on = await m({ maintenance: null, moduleSetup: setupOn });
  assert.equal(on.status, 200); assert.equal(on.value.configured, false); assert.deepEqual(on.value.missing, ['the address of a maintenance channel']);
  assert.equal((await m({ maintenance: null, moduleSetup: { maintenance: { ...setupOn.maintenance, enabled: false } } })).status, 404, 'off is off');
  assert.equal((await m({ maintenance: null })).status, 404, 'no setup facts: the old behaviour');
  assert.equal((await m({ maintenance: null, moduleSetup: setupOn }, 'GET', ['settings', 'maintenance'], { kind: 'agent' })).status, 403);
  const memOn = await mem({ memory: null, moduleSetup: setupOn });
  assert.equal(memOn.status, 200); assert.equal(memOn.value.configured, false); assert.equal(memOn.value.mode, 'external'); assert.match(memOn.value.missing[0], /curator_token/);
  assert.equal((await mem({ memory: null, moduleSetup: { memory: { ...setupOn.memory, enabled: false } } })).status, 404);
  assert.equal((await mem({ memory: null, moduleSetup: setupOn }, 'POST', ['settings', 'memory', 'archive'])).status, 404, 'nothing else works until it is connected');
});

test('routes: Maintenance can be pointed at a channel you already run, saved as external, then Neon restarts', async () => {
  const { maintenanceRoutes } = await import('../core/server/routes/maintenance.mjs');
  const t = setup({ defined: ['neon'] }), json = (_res, status, value) => ({ status, value });
  const post = (url, who = { kind: 'ui' }) => maintenanceRoutes({ json, body: async () => ({ url }), addonControl: t.control, moduleSetup: setupOn, maintenance: null }, { req: { method: 'POST' }, res: {}, parts: ['settings', 'maintenance', 'address'], who });
  try {
    assert.equal((await post('http://m.lab:6767', { kind: 'agent' })).status, 403);
    assert.equal((await post('javascript:alert(1)')).status, 400);
    assert.equal((await post('')).status, 400);
    assert.ok(!existsSync(t.file));
    const ok = await post('https://maint.example.com/');
    assert.equal(ok.status, 200); assert.deepEqual(ok.value.restart, { started: true }); assert.equal(t.calls.at(-1), 'restart-neon');
    assert.deepEqual(t.saved(), { addons: { maintenance: true }, modules: { maintenance: { url: 'https://maint.example.com', mode: 'external' } } });
    assert.ok(!t.calls.some((c) => c.startsWith('install-addon-')), 'no containers: it is an existing service');
    // and Neon reads it back that way at its next start
    const dir = tmp('connect'); try { writeFileSync(join(dir, 'addons.json'), readFileSync(t.file)); const c = loadConfig(join(dir, 'neon.json')); assert.equal(c.modules.maintenance.mode, 'external'); assert.equal(c.modules.maintenance.url, 'https://maint.example.com'); } finally { rmSync(dir, { recursive: true, force: true }); }
    await rejects(t.control.connect('sitemap', { url: 'http://x' }), 404); // an add-on with nothing to point at a service
  } finally { t.done(); }
});

test('the add-on list carries what is missing behind a switched-on module', async () => {
  const dir = tmp('setupof'), cfg = { addons: { maintenance: true, memory: true, terminal: true }, modules: { memory: { mode: 'external' } }, homeAssistant: {}, nextcloud: {} };
  const control = createAddonControl({ catalog: ADDONS, modules: MODULES, config: cfg, file: join(dir, 'addons.json'), helper: fakeHelper({ defined: ['neon'] }).helper, setupOf: (id) => setupOn[id]?.missing ?? [] });
  try {
    const by = (v, id) => v.addons.find((a) => a.id === id), v = await control.list();
    assert.deepEqual(by(v, 'maintenance').setup.missing, ['the address of a maintenance channel']);
    assert.match(by(v, 'memory').setup.missing[0], /curator_token/);
    assert.deepEqual(by(v, 'terminal').setup.missing, []);
    assert.deepEqual(by(v, 'memory').containers, null, 'external memory needs no containers');
    cfg.addons.maintenance = false; assert.deepEqual(by(await control.list(), 'maintenance').setup.missing, [], 'off: nothing is missing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- the three pages, as the person sees them
function tabPage(file, fetchImpl) {
  const make = (tag) => ({ tag, nodeType: 1, children: [], attrs: {}, isConnected: true, setAttribute(k, v) { this.attrs[k] = v; }, append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; } });
  const document = { createElement: make, createTextNode: (text) => ({ nodeType: 3, textContent: text }) };
  let tab; const opened = [];
  const window = { neonSettings: { register: (x) => { tab = x; }, open: (id) => opened.push(id) } };
  vm.runInNewContext(readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8'), { document, window, fetch: fetchImpl, setTimeout, Date, JSON, Promise, Array, Object, String, encodeURIComponent, console });
  const host = make(); tab.mount(host);
  const raw = (n) => [n.textContent ?? '', ...(n.children ?? []).map(raw)].join(' ');
  const text = (n) => raw(n).replace(/\s+/g, ' ').trim();
  const find = (n, p) => (p(n) ? n : (n.children ?? []).map((c) => find(c, p)).find(Boolean));
  const button = (label, scope = host) => find(scope, (n) => n.tag === 'button' && text(n) === label);
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  return { host, text, find, button, settle, opened };
}

test('page: Maintenance on but not connected asks for the address right there and never offers a trip to Add-ons', async () => {
  const posts = [];
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST') { posts.push({ url, body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ ok: true, restart: { started: false, reason: 'no helper' } }) }; }
    return { ok: true, json: async () => ({ configured: false, mode: 'bundled', missing: ['the address of a maintenance channel'] }) };
  };
  const p = tabPage('settings-maintenance.js', fetchImpl); await p.settle();
  const t = p.text(p.host);
  assert.match(t, /on, but Neon has no address/); assert.match(t, /Not connected/); assert.match(t, /Missing: the address of a maintenance channel/);
  assert.ok(!/Add-ons setup/.test(t) && !p.button('Open Add-ons setup'), 'no button back to Add-ons: that was the loop');
  const input = p.find(p.host, (n) => n.tag === 'input'); assert.ok(input);
  input.oninput({ target: { value: 'https://maint.example.com' } });
  p.button('Connect').onclick(); await p.settle();
  assert.deepEqual(posts, [{ url: '/settings/maintenance/address', body: { url: 'https://maint.example.com' } }]);
  assert.match(p.text(p.host), /could not restart itself \(no helper\)/);
});

test('page: Maintenance switched off says so and offers Install; a refusal from the server is shown', async () => {
  const off = tabPage('settings-maintenance.js', async () => ({ ok: false, status: 404, json: async () => ({ error: 'the Maintenance channel is off' }) })); await off.settle();
  assert.match(off.text(off.host), /switched off/); assert.ok(off.button('Install it in Add-ons'));
  off.button('Install it in Add-ons').onclick(); assert.deepEqual(off.opened, ['addons']);
  const bad = tabPage('settings-maintenance.js', async (url, opts = {}) => (opts.method === 'POST'
    ? { ok: false, status: 400, json: async () => ({ error: 'Maintenance channel address must be a web address (http or https) like https://x.' }) }
    : { ok: true, json: async () => ({ configured: false, missing: ['an address'] }) })); await bad.settle();
  bad.button('Connect').onclick(); await bad.settle(); assert.match(bad.text(bad.host), /must be a web address/);
});

test('page: Memory on but not connected names what is missing and points at the card that builds or connects it, with no way back from there', async () => {
  const p = tabPage('settings-memory.js', async () => ({ ok: true, json: async () => ({ configured: false, mode: 'external', missing: ['the curator token (the file /run/secrets/memory/curator_token, or "memory-curator" in Settings > Tokens)'] }) })); await p.settle();
  const t = p.text(p.host);
  assert.match(t, /on, but Neon is not connected to its vault/); assert.match(t, /memory-curator/); assert.match(t, /Memory card in Settings > Add-ons takes its two addresses and tokens, or can build a new vault/);
  assert.ok(!p.button('Open Add-ons setup') && !p.button('Install it in Add-ons'));
  p.button('Set up the vault').onclick(); assert.deepEqual(p.opened, ['addons']);
  assert.ok(p.button('Check again'));
  const bundled = tabPage('settings-memory.js', async () => ({ ok: true, json: async () => ({ configured: false, mode: 'bundled', missing: ['the memory MCP token'] }) })); await bundled.settle();
  assert.match(bundled.text(bundled.host), /builds the vault for you \(the memq and qmd containers and the tokens they share\)/);
  const off = tabPage('settings-memory.js', async () => ({ ok: false, status: 404, json: async () => ({ error: 'the Memory module is off' }) })); await off.settle();
  assert.ok(off.button('Install it in Add-ons'), 'off: Install is offered');
});

test('page: an add-on that is on but not connected says so and has Finish setup, which opens its own tab', async () => {
  const l = listOf({ extra: [
    { id: 'maintenance', label: 'Maintenance (module)', description: 'Repairs.', enabled: true, requires: [], containers: null, setup: { missing: ['the address of a maintenance channel'] }, status: { state: 'setup', detail: 'Needs the address of a maintenance channel.', fix: null }, fields: [] },
    { id: 'localModel', label: 'Local model2', description: 'A model.', enabled: true, requires: [], containers: null, setup: { missing: ['a model name'] }, status: { state: 'setup', detail: 'Needs a model name.', fix: null }, fields: [] }] });
  const p = page(async () => ({ ok: true, json: async () => l })); await p.settle();
  const m = p.card('Maintenance (module)'), t = p.text(m);
  assert.match(t, /needs setup/); assert.match(t, /Needs the address of a maintenance channel\./); assert.doesNotMatch(t, /connected/);
  assert.equal(p.button(m, 'Next steps'), undefined, 'not "Next steps" while the thing is not connected');
  p.button(m, 'Finish setup').onclick(); assert.deepEqual(p.opened, ['maintenance']);
  assert.ok(p.button(m, 'Turn off'));
  p.button(p.card('Local model2'), 'Finish setup').onclick(); assert.deepEqual(p.opened, ['maintenance', 'engines']);
  const term = p.text(p.card('Terminal'));
  assert.match(term, /connected/); assert.equal(p.button(p.card('Terminal'), 'Next steps'), undefined, 'a connected add-on has no Next steps'); assert.equal(p.button(p.card('Terminal'), 'Finish setup'), undefined); assert.equal(p.button(p.card('Terminal'), 'Fix'), undefined); assert.ok(p.button(p.card('Terminal'), 'Turn off'));
});

// ================= connector guides: what to get, how to connect, and a test that tells the truth =================
import { GUIDES, SIDELOAD } from '../core/addons/guides.mjs';
import { createProbes, why } from '../core/addons/probes.mjs';
import { createRailwayCredential, RAILWAY_API } from '../core/addons/railway-credential.mjs';
import { createApkStore } from '../core/addons/apk.mjs';
import { createCredentials } from '../core/gateway/credentials.mjs';
import { TOKEN_NAME } from '../core/gateway/token-store.mjs';
import { createHash } from 'node:crypto';

test('guides: every connector has a way to get it, steps to connect it, valid token names and only https links', () => {
  assert.deepEqual(Object.keys(GUIDES).sort(), ['cad', 'gmail', 'homeAssistant', 'memory', 'moneyMatters', 'nextcloud', 'phone', 'railway', 'writing']);
  for (const [id, g] of Object.entries(GUIDES)) {
    assert.ok(ADDONS[id], `${id} is a real add-on`);
    assert.ok(g.what.length > 40 && g.get.need.steps.length && g.get.have.steps.length && g.connect.steps.length, id);
    const all = [...g.get.need.links, ...g.get.have.links ?? [], ...g.connect.links];
    for (const l of all) assert.match(l.url, /^https:\/\/[a-z0-9.-]+(\/|$)/, `${id}: ${l.url}`);
    for (const t of g.tokens ?? []) assert.match(t.name, TOKEN_NAME, `${id}: ${t.name}`);
    for (const st of [...g.get.need.steps, ...g.connect.steps]) assert.ok(typeof st === 'string' || (st.text && st.code), id);
  }
  assert.equal(GUIDES.phone.apk, true); assert.equal(GUIDES.phone.runs, 'container'); assert.equal(GUIDES.moneyMatters.runs, 'container');
  assert.ok(SIDELOAD.length >= 4 && SIDELOAD.some((s) => /unknown|other apps/i.test(s)));
  assert.ok(GUIDES.homeAssistant.tokens[0].name === 'homeassistant' && GUIDES.nextcloud.tokens[0].name === 'nextcloud' && GUIDES.railway.tokens[0].name === 'railway', 'the token names the add-ons read');
});

const res = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const probes = (over = {}) => {
  const seen = [], eff = { homeAssistant: { url: 'http://ha.lab:8123/' }, nextcloud: { url: 'https://cloud.lab/remote.php/dav/files/me/', user: 'me' }, modules: { cad: { device: 'pc', dir: 'C:\\cad' }, moneyMatters: { url: 'https://money.lab' }, phone: { url: 'https://phone.lab' } } };
  const tok = { homeassistant: 'HA-SECRET-TOKEN', nextcloud: 'NC-SECRET-PASS', railway: 'RW-SECRET-TOKEN', ...(over.tokens ?? {}) };
  const p = createProbes({ effective: () => ({ ...eff, ...(over.eff ?? {}) }), tokenGet: (n) => tok[n] ?? '', fetchImpl: async (url, init) => { seen.push({ url, init }); return over.fetch ? over.fetch(url, init) : res(200); }, devices: over.devices, railwayCredential: over.railwayCredential, phone: over.phone, moneyMatters: over.moneyMatters, memory: over.memory });
  return { p, seen };
};
const noSecrets = (r) => assert.ok(!/SECRET/.test(JSON.stringify(r)), 'a token never appears in a test result');

test('probe: Home Assistant says what is wrong in words, and never shows the token', async () => {
  let t = probes({ eff: { homeAssistant: { url: '' } } }); assert.match((await t.p.homeAssistant()).detail, /No address/);
  t = probes({ tokens: { homeassistant: '' } }); assert.match((await t.p.homeAssistant()).detail, /No token/);
  t = probes({ fetch: () => res(401) }); let r = await t.p.homeAssistant(); assert.equal(r.ok, false); assert.match(r.detail, /refused the token/); noSecrets(r);
  t = probes({ fetch: () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } }); r = await t.p.homeAssistant(); assert.match(r.detail, /ha\.lab:8123: nothing is listening/);
  t = probes({ fetch: () => res(404) }); assert.match((await t.p.homeAssistant()).detail, /does not look like Home Assistant/);
  t = probes({ fetch: () => res(302) }); assert.match((await t.p.homeAssistant()).detail, /somewhere else/);
  t = probes({ fetch: () => res(200, { location_name: 'Home', version: '2025.1.0' }) }); r = await t.p.homeAssistant();
  assert.deepEqual(r, { ok: true, detail: 'Connected to "Home" (Home Assistant 2025.1.0).' });
  assert.equal(t.seen[0].url, 'http://ha.lab:8123/api/config'); assert.equal(t.seen[0].init.headers.authorization, 'Bearer HA-SECRET-TOKEN'); assert.equal(t.seen[0].init.redirect, 'manual');
});

test('probe: Nextcloud signs in with the app password and explains 401, 404 and unreachable', async () => {
  let t = probes({ fetch: () => res(207) }); let r = await t.p.nextcloud();
  assert.deepEqual(r, { ok: true, detail: 'Signed in to cloud.lab as me.' });
  assert.equal(t.seen[0].init.method, 'PROPFIND'); assert.equal(t.seen[0].init.headers.authorization, `Basic ${Buffer.from('me:NC-SECRET-PASS').toString('base64')}`);
  t = probes({ fetch: () => res(401) }); r = await t.p.nextcloud(); assert.match(r.detail, /app password/); noSecrets(r);
  t = probes({ fetch: () => res(404) }); assert.match((await t.p.nextcloud()).detail, /remote\.php\/dav\/files/);
  t = probes({ tokens: { nextcloud: '' } }); assert.match((await t.p.nextcloud()).detail, /No app password/);
  t = probes({ eff: { nextcloud: { url: 'https://c', user: '' } } }); assert.match((await t.p.nextcloud()).detail, /No address or user/);
});

test('probe: Railway tries an account token, then a project token, and checks the credential entry exists', async () => {
  let t = probes({ fetch: () => res(200, { data: { me: { name: 'the owner' } } }), railwayCredential: { exists: () => true } });
  assert.deepEqual(await t.p.railway(), { ok: true, detail: 'Connected to Railway as the owner.' }); assert.equal(t.seen[0].url, 'https://backboard.railway.com/graphql/v2');
  let n = 0; t = probes({ fetch: () => res(200, ++n === 1 ? { errors: [{ message: 'Not Authorized' }] } : { data: { projectToken: { projectId: 'p' } } }), railwayCredential: { exists: () => true } });
  assert.match((await t.p.railway()).detail, /project token/);
  t = probes({ fetch: () => res(200, { data: { me: { name: 'C' } } }), railwayCredential: { exists: () => false } }); const r = await t.p.railway();
  assert.equal(r.ok, false); assert.match(r.detail, /press Connect/);
  // a workspace token: "me" and "projectToken" are both refused, but listing projects works (the lab's own token is this kind)
  let k = 0; t = probes({ fetch: () => res(200, ++k <= 2 ? { errors: [{ message: 'Not Authorized' }] } : { data: { projects: { edges: [{ node: { id: 'a' } }, { node: { id: 'b' } }] } } }), railwayCredential: { exists: () => true } });
  const ws = await t.p.railway(); assert.deepEqual(ws, { ok: true, detail: 'Connected to Railway with a workspace token (it can see 2 projects).' }); assert.equal(k, 3, 'three questions, in that order'); noSecrets(ws);
  k = 0; t = probes({ fetch: () => res(200, ++k <= 2 ? { errors: [{ message: 'Not Authorized' }] } : { data: { projects: { edges: [{ node: { id: 'a' } }] } } }), railwayCredential: { exists: () => false } });
  assert.match((await t.p.railway()).detail, /workspace token.*1 project\)\..*railway-api credential is not set up yet/s, 'a workspace token still needs the credential entry');
  t = probes({ fetch: () => res(200, { errors: [{ message: 'Not Authorized' }] }) }); const bad = await t.p.railway(); assert.match(bad.detail, /refused the token/); noSecrets(bad);
  t = probes({ tokens: { railway: '' } }); assert.match((await t.p.railway()).detail, /No token/);
});

test('probe: CAD checks the PC is paired, online and that CadQuery really imports', async () => {
  const dev = (o = {}) => ({ known: () => ['pc'], online: () => true, nodeOp: async () => ({ code: 0, stdout: '2.5.2\n' }), ...o });
  assert.match((await probes({ devices: dev({ known: () => [] }) }).p.cad()).detail, /pc is not paired/);
  assert.match((await probes({ devices: dev({ online: () => false }) }).p.cad()).detail, /not online/);
  assert.deepEqual(await probes({ devices: dev() }).p.cad(), { ok: true, detail: 'pc is online and CadQuery 2.5.2 works in C:\\cad.' });
  assert.match((await probes({ devices: dev({ nodeOp: async () => ({ code: 1, stdout: '', stderr: 'No module named cadquery' }) }) }).p.cad()).detail, /CadQuery did not start/);
  assert.match((await probes({ devices: dev({ nodeOp: async () => { throw new Error('timed out'); } }) }).p.cad()).detail, /did not answer: timed out/);
  assert.match((await probes({ eff: { modules: { cad: {} } }, devices: dev() }).p.cad()).detail, /No PC or folder/);
  let ran; await probes({ devices: dev({ nodeOp: async (d, op, a) => { ran = a; return { code: 0, stdout: '1' }; } }) }).p.cad();
  assert.match(ran.cmd, /^& 'C:\\cad\\\.venv\\Scripts\\python\.exe' -c 'import cadquery; print\(cadquery\.__version__\)'$/);
});

test('probe: Money Matters and the phone gateway say whether Neon is signed in or connected', async () => {
  let t = probes({ moneyMatters: { signedIn: () => false, tools: () => 0 } }); assert.match((await t.p.moneyMatters()).detail, /not signed in to it yet.*neon login moneymatters/);
  t = probes({ moneyMatters: { signedIn: () => true, tools: () => 0 } }); assert.match((await t.p.moneyMatters()).detail, /Restart Neon/);
  t = probes({ moneyMatters: { signedIn: () => true, tools: () => 31 } }); assert.deepEqual(await t.p.moneyMatters(), { ok: true, detail: 'money.lab answers and Neon is signed in (31 tools available).' });
  t = probes({ eff: { modules: {} }, moneyMatters: { signedIn: () => true, tools: () => 1, defaultUrl: () => '' } }); assert.match((await t.p.moneyMatters()).detail, /No address yet/);
  t = probes({ fetch: () => res(502), moneyMatters: { signedIn: () => true } }); assert.match((await t.p.moneyMatters()).detail, /HTTP 502/);
  t = probes({ phone: { tools: () => 0 } }); assert.match((await t.p.phone()).detail, /not connected to it yet.*three tokens/);
  t = probes({ phone: { tools: () => 9 } }); assert.match((await t.p.phone()).detail, /connected to it \(9 phone tools\)/);
  t = probes({ eff: { modules: {} }, phone: { tools: () => 0, defaultUrl: () => '' } }); assert.match((await t.p.phone()).detail, /No gateway address/);
  assert.match(why({ cause: { code: 'ENOTFOUND' } }), /name was not found/); assert.match(why({ name: 'TimeoutError' }), /in time/); assert.match(why({ cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } }), /certificate/);
});

test('railway: Connect writes the railway-api entry once, keeps yours, never overwrites a broken file, and the broker accepts it', async () => {
  const dir = tmp('rw'), file = join(dir, 'credentials.json'), c = createRailwayCredential({ file });
  try {
    assert.equal(c.exists(), false); assert.equal(c.ensure(), true); assert.equal(c.exists(), true);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))['railway-api'], RAILWAY_API); assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(c.ensure(), false, 'already there: untouched');
    writeFileSync(file, JSON.stringify({ shop: { description: 'x', env: { T: 'store:shop' }, commands: [] } }), { mode: 0o600 });
    assert.equal(c.ensure(), true); const both = JSON.parse(readFileSync(file, 'utf8')); assert.ok(both.shop && both['railway-api'], 'another credential is kept');
    const mine = { 'railway-api': { description: 'mine', env: { TOKEN: 'store:railway' }, api: { kind: 'graphql', url: 'https://example.test/gql', tokenEnv: 'TOKEN' } } };
    writeFileSync(file, JSON.stringify(mine), { mode: 0o600 }); assert.equal(c.ensure(), false); assert.equal(JSON.parse(readFileSync(file, 'utf8'))['railway-api'].description, 'mine', 'your own entry is left exactly as it is');
    writeFileSync(file, '{ not json', { mode: 0o600 }); assert.throws(() => c.ensure(), /not valid JSON/); assert.equal(readFileSync(file, 'utf8'), '{ not json', 'a broken file is not overwritten');
    rmSync(file); c.ensure();
    const broker = createCredentials({ file, home: dir, tokenStore: { get: () => 'tok' } });
    const prepared = broker.prepareGraphql({ query: 'query { me { name } }', klass: 'cloud' });
    assert.equal(prepared.tier, 'read'); // the entry is one the broker accepts and uses
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('apk: described by size and checksum, found in the first folder that has it, never a path', async () => {
  const a = tmp('apk-a'), b = tmp('apk-b');
  try {
    const none = createApkStore({ dirs: [a, b] }).info(); assert.equal(none.available, false); assert.ok(!JSON.stringify(none).includes(a));
    writeFileSync(join(b, 'neon-phone.apk'), 'PK-first'); const store = createApkStore({ dirs: [a, b] });
    let i = store.info(); assert.equal(i.available, true); assert.equal(i.size, 8); assert.equal(i.sha256, createHash('sha256').update('PK-first').digest('hex')); assert.equal(i.url, '/downloads/neon-phone.apk'); assert.ok(!JSON.stringify(i).includes(b));
    writeFileSync(join(a, 'neon-phone.apk'), 'PK-second-longer'); i = store.info(); assert.equal(i.size, 16, 'the first folder wins, and a changed file is re-hashed');
    assert.equal(i.sha256, createHash('sha256').update('PK-second-longer').digest('hex'));
    const f = store.open(); assert.equal(f.size, 16); const chunks = []; for await (const c of f.stream) chunks.push(c); assert.equal(Buffer.concat(chunks).toString(), 'PK-second-longer');
  } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
});

test('route: phone and PC downloads are for the signed-in person only, with the right headers, and nothing else is served', async () => {
  const dir = tmp('apkroute'); writeFileSync(join(dir, 'neon-phone.apk'), 'APKBYTES'); writeFileSync(join(dir, 'neon-pc-setup.exe'), 'MZEXEBYTES');
  const apkStore = createApkStore({ dirs: [dir] }), pcInstallerStore = createApkStore({ dirs: [dir], name: 'neon-pc-setup.exe' }), json = (_res, status, value) => ({ status, value });
  const call = (parts, who = { kind: 'ui' }, phone = apkStore, pc = pcInstallerStore) => { const out = new PassThrough(); const head = {}; out.writeHead = (s, h) => { head.status = s; head.h = h; }; const chunks = []; out.on('data', (c) => chunks.push(c)); return settingsRoutes({ json, apkStore: phone, pcInstallerStore: pc }, { req: { method: 'GET' }, res: out, parts, url: new URL('http://x'), who }).then(async (r) => { await new Promise((x) => setImmediate(x)); return { r, head, body: Buffer.concat(chunks).toString() }; }); };
  try {
    assert.equal((await call(['downloads', 'neon-phone.apk'], { kind: 'agent' })).r.status, 403);
    assert.equal((await call(['downloads', 'secret.txt'])).r.status, 404);
    assert.equal((await call(['downloads', 'neon-phone.apk'], { kind: 'ui' }, null)).r.status, 404);
    const ok = await call(['downloads', 'neon-phone.apk']);
    assert.equal(ok.head.status, 200); assert.equal(ok.head.h['content-type'], 'application/vnd.android.package-archive'); assert.equal(ok.head.h['content-length'], 8);
    assert.match(ok.head.h['content-disposition'], /attachment; filename="neon-phone\.apk"/); assert.equal(ok.head.h['cache-control'], 'no-store'); assert.equal(ok.body, 'APKBYTES');
    assert.equal((await call(['downloads', 'neon-pc-setup.exe'], { kind: 'agent' })).r.status, 403);
    const pc = await call(['downloads', 'neon-pc-setup.exe']);
    assert.equal(pc.head.status, 200); assert.equal(pc.head.h['content-type'], 'application/octet-stream');
    assert.match(pc.head.h['content-disposition'], /attachment; filename="neon-pc-setup\.exe"/); assert.equal(pc.body, 'MZEXEBYTES');
    rmSync(join(dir, 'neon-phone.apk')); assert.equal((await call(['downloads', 'neon-phone.apk'])).r.status, 404, 'no file yet: a plain 404');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- the control, with guides
const guided = (opts = {}, config = {}) => {
  const dir = tmp('guided'), file = join(dir, 'addons.json'), h = fakeHelper(opts.helper ?? { defined: ['neon', 'engines'] });
  const cfg = { addons: { terminal: true, ...(config.addons ?? {}) }, modules: config.modules ?? {}, homeAssistant: { url: '' }, nextcloud: { url: '', user: '' } };
  const hookCalls = [];
  const control = createAddonControl({ catalog: ADDONS, modules: MODULES, config: cfg, file, helper: h.helper, tokenHas: (n) => !!(opts.tokens ?? {})[n], devices: () => opts.devices ?? [{ id: 'pc', online: true }],
    apk: () => opts.apk ?? { available: true, name: 'neon-phone.apk', size: 10, sha256: 'ab', builtAt: '2026-11-23T00:00:00Z', url: '/downloads/neon-phone.apk' }, hooks: { railway: { ensure: async () => { hookCalls.push('ensure'); if (opts.hookFails) throw Object.assign(new Error('credentials.json is not valid JSON'), { status: 409 }); return true; } } },
    probes: { homeAssistant: async () => ({ ok: true, detail: 'fine' }), phone: async () => { throw new Error('boom'); } } });
  return { dir, file, cfg, control, hookCalls, saved: () => JSON.parse(readFileSync(file, 'utf8')), done: () => rmSync(dir, { recursive: true, force: true }), ...h };
};

test('the list carries each connector\'s guide, token status (never a value), devices, the app file and what this stack defines', async () => {
  const t = guided({ tokens: { homeassistant: true } });
  try {
    const v = await t.control.list(), by = (id) => v.addons.find((a) => a.id === id);
    assert.deepEqual(v.stack.defined.sort(), ['engines', 'neon']);
    assert.ok(by('homeAssistant').guide.get.need.steps.length); assert.deepEqual(by('homeAssistant').tokens, [{ name: 'homeassistant', label: 'Long-lived access token', existingOnly: false, saved: true }]);
    assert.equal(by('nextcloud').tokens[0].saved, false); assert.equal(by('homeAssistant').canTest, true); assert.equal(by('railway').canTest, false, 'no probe given here');
    assert.deepEqual(by('cad').devices, [{ id: 'pc', online: true }]); assert.deepEqual(by('cad').fields.map((f) => f.key), ['device', 'dir']);
    assert.equal(by('phone').apk.available, true); assert.equal(by('phone').guide.sideload.length, SIDELOAD.length); assert.equal(by('homeAssistant').apk, undefined);
    assert.deepEqual(by('phone').existing.map((f) => f.key), ['url']); assert.deepEqual(by('phone').tokens.map((x) => x.name), ['phone-neon', 'phone-ask', 'phone-admin']);
    assert.equal(by('sitemap').guide, null); assert.ok(!JSON.stringify(v).includes('SECRET'));
  } finally { t.done(); }
});

test('connect to one you already run: saved as external with its address, no containers touched, and Install goes back to bundled', async () => {
  const t = guided({ helper: { defined: ['neon', 'engines'] } });
  try {
    await rejects(t.control.connect('moneyMatters', {}), 400, /address is needed/);
    await rejects(t.control.connect('moneyMatters', { url: 'file:///etc/passwd' }), 400, /web address/);
    const r = await t.control.connect('moneyMatters', { url: 'https://money.lab.example/' }); assert.equal(r.ok, true);
    assert.deepEqual(t.saved(), { addons: { moneyMatters: true }, modules: { moneyMatters: { url: 'https://money.lab.example', mode: 'external' } } });
    await t.control.connect('phone', { url: 'http://phone.lab:11410' }); assert.equal(t.saved().modules.phone.mode, 'external');
    assert.ok(!t.calls.some((c) => c.startsWith('install-addon-')));
    assert.equal((await t.control.list()).addons.find((a) => a.id === 'phone').containers, null, 'external: no containers expected');
    assert.equal((await t.control.list()).addons.find((a) => a.id === 'phone').mode, 'external');
    // Choosing "run it with Neon" again: containers are required again, and refused here because this stack does not define them
    const e = await rejects(t.control.install('phone'), 409, /do not define/); assert.deepEqual(e.missing, ['phone-gateway']); assert.equal(t.saved().modules.phone.mode, 'external', 'a refusal changes nothing');
  } finally { t.done(); }
  const u = guided({ helper: { defined: ['neon', 'phone-gateway'] } }, { modules: { phone: { mode: 'external', url: 'http://old' } } });
  try { await u.control.install('phone'); assert.ok(u.calls.includes('install-addon-phone')); assert.equal(u.saved().modules.phone.mode, 'bundled'); } finally { u.done(); }
});

test('CAD: the PC must be one of your paired devices and the folder a Windows path; both are saved where CAD reads them', async () => {
  const t = guided();
  try {
    await rejects(t.control.install('cad', { device: 'laptop', dir: 'C:\\cad' }), 400, /not a paired device/);
    await rejects(t.control.install('cad', { device: 'pc', dir: '/home/me/cad' }), 400, /Windows folder/);
    await rejects(t.control.install('cad', { device: 'pc', dir: "C:\\cad'; rm" }), 400, /Windows folder/);
    await rejects(t.control.install('cad', { dir: 'C:\\cad' }), 400, /The PC that runs CadQuery is needed/);
    assert.ok(!existsSync(t.file));
    await t.control.install('cad', { device: 'pc', dir: 'C:\\Users\\me\\cad' });
    assert.deepEqual(t.saved(), { addons: { cad: true }, modules: { cad: { device: 'pc', dir: 'C:\\Users\\me\\cad' } } });
  } finally { t.done(); }
});

test('Railway: Connect sets up its credential first, and a broken credentials file stops it without saving anything', async () => {
  const t = guided(); try { const r = await t.control.install('railway'); assert.deepEqual(t.hookCalls, ['ensure']); assert.match(r.steps.join(' '), /railway-api credential/); assert.equal(t.saved().addons.railway, true); } finally { t.done(); }
  const bad = guided({ hookFails: true }); try { await rejects(bad.control.install('railway'), 409, /not valid JSON/); assert.ok(!existsSync(bad.file)); } finally { bad.done(); }
});

test('test(): returns the probe\'s words, 404s without a probe, and a crashing probe never hangs the page', async () => {
  const t = guided();
  try {
    assert.deepEqual(await t.control.test('homeAssistant'), { ok: true, detail: 'fine' });
    const crashed = await t.control.test('phone'); assert.equal(crashed.ok, false); assert.match(crashed.detail, /could not run: boom/);
    await rejects(t.control.test('railway'), 404, /no connection test/); await rejects(t.control.test('nope'), 404);
  } finally { t.done(); }
});

test('routes: test and connect are for the signed-in person; connect saves then restarts, test changes nothing', async () => {
  const t = guided(), json = (_res, status, value) => ({ status, value }), audit = [];
  const call = (path, who = { kind: 'ui', user: 'owner' }, body = {}) => settingsRoutes({ json, body: async () => body, addonControl: t.control, audit: (e) => audit.push(e) }, { req: { method: 'POST' }, res: {}, parts: path.split('/').filter(Boolean), url: new URL(`http://x${path}`), who });
  try {
    assert.equal((await call('/settings/addons/homeAssistant/test', { kind: 'agent' })).status, 403);
    const tested = await call('/settings/addons/homeAssistant/test'); assert.deepEqual(tested.value, { ok: true, detail: 'fine' }); assert.ok(!t.calls.includes('restart-neon') && !existsSync(t.file));
    assert.equal((await call('/settings/addons/railway/test')).status, 404);
    const c = await call('/settings/addons/phone/connect', undefined, { values: { url: 'http://phone.lab:11410' } });
    assert.equal(c.status, 200); assert.deepEqual(c.value.restart, { started: true }); assert.equal(audit.at(-1).op, 'connect'); assert.equal(t.saved().modules.phone.url, 'http://phone.lab:11410');
    assert.equal((await call('/settings/addons/phone/connect', undefined, { values: { url: 'nope' } })).status, 400);
    assert.equal((await call('/settings/addons/sitemap/connect', undefined, { values: {} })).status, 404, 'only modules that can be pointed at an existing service');
  } finally { t.done(); }
});

// ---- the guided card, as the person sees it
const connectorList = (extra = {}) => ({ helper: true, stack: { defined: ['neon', 'engines'], running: ['neon'] }, addons: [
  { id: 'homeAssistant', label: 'Home Assistant', description: 'Lights.', enabled: false, requires: [], containers: null, canTest: true, setup: { missing: [] },
    guide: GUIDES.homeAssistant, tokens: [{ name: 'homeassistant', label: 'Long-lived access token', saved: false }], fields: [{ key: 'url', label: 'Home Assistant address', kind: 'url', placeholder: 'http://homeassistant.local:8123', value: '' }] },
  { id: 'cad', label: 'CAD', description: 'Parts.', enabled: false, requires: [], containers: null, canTest: false, setup: { missing: [] }, guide: GUIDES.cad, tokens: [], devices: [{ id: 'pc', online: true }, { id: 'old-pc', online: false }],
    fields: [{ key: 'device', label: 'The PC that runs CadQuery', kind: 'device', value: '' }, { key: 'dir', label: 'CAD folder on that PC', kind: 'winpath', placeholder: 'C:\\Users\\you\\cad', value: '' }] },
  { id: 'phone', label: 'Phone (module)', description: 'Android.', enabled: false, requires: [], mode: 'bundled', canTest: true, setup: { missing: [] }, fields: [], tokens: GUIDES.phone.tokens.map((t) => ({ name: t.name, label: t.label, existingOnly: true, saved: false })),
    containers: { services: ['phone-gateway'], missing: ['phone-gateway'], stopped: [], known: true }, guide: { ...GUIDES.phone, sideload: SIDELOAD }, existing: [{ key: 'url', label: 'Phone gateway address', kind: 'url', placeholder: 'https://phone.example.com', value: '' }],
    apk: extra.apk ?? { available: true, name: 'neon-phone.apk', size: 30939799, sha256: 'abc123', builtAt: '2026-11-23T09:40:00Z', url: '/downloads/neon-phone.apk' } },
] });
const wizard = (fetchImpl) => { const p = page(fetchImpl); return p; };

test('card: Home Assistant walks you through getting it, connecting it and testing it', async () => {
  const calls = []; let saved = false;
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method) calls.push({ url, method: opts.method, body: JSON.parse(opts.body) });
    if (url === '/settings/addons/homeAssistant/test') return { ok: true, json: async () => ({ ok: false, detail: 'Home Assistant answered but refused the token.' }) };
    if (url === '/settings/tokens/homeassistant') { saved = true; return { ok: true, json: async () => ({}) }; }
    if (url === '/settings/addons/homeAssistant/install') return { ok: true, json: async () => ({ ok: true, steps: ['Switched Home Assistant on.'], restart: { started: false, reason: 'no helper' } }) };
    const l = connectorList(); if (saved) l.addons[0].tokens[0].saved = true; return { ok: true, json: async () => l };
  };
  const p = wizard(fetchImpl); await p.settle();
  const ha = p.card('Home Assistant');
  assert.equal(p.button(ha, 'Set up').className, 'btn pri'); assert.equal(p.button(ha, 'Install'), undefined, 'a guided add-on says Set up, not Install');
  p.button(ha, 'Set up').onclick(); await p.settle();
  const t = p.text(p.card('Home Assistant'));
  for (const s of ['1. Get it', 'I do not have Home Assistant yet', 'I already have it', 'Install Home Assistant ↗', '2. Connect it to Neon', 'Long-lived access token', '3. Test the connection']) assert.ok(t.includes(s), s);
  const link = p.find(p.card('Home Assistant'), (n) => n.tag === 'a' && /installation/.test(n.attrs.href)); assert.equal(link.attrs.target, '_blank'); assert.match(link.attrs.rel, /noopener/);
  // "I already have it" shows that path
  const radios = []; (function walk(n) { if (n.tag === 'input' && n.attrs.type === 'radio') radios.push(n); (n.children ?? []).forEach(walk); })(p.card('Home Assistant')); assert.equal(radios.length, 2);
  radios[1].onchange(); await p.settle(); assert.match(p.text(p.card('Home Assistant')), /Use the address you open it at/);
  // the token box is a password field and the value is sent once, to the token store
  const pw = p.find(p.card('Home Assistant'), (n) => n.tag === 'input' && n.attrs.type === 'password'); assert.ok(pw); pw.oninput({ target: { value: 'abc-123' } });
  p.button(p.card('Home Assistant'), 'Save token').onclick(); await p.settle();
  assert.deepEqual(calls.at(-1), { url: '/settings/tokens/homeassistant', method: 'PUT', body: { value: 'abc-123', description: 'Long-lived access token' } });
  assert.match(p.text(p.card('Home Assistant')), /Saved\. Neon keeps it locked away/); assert.ok(p.button(p.card('Home Assistant'), 'Replace token')); assert.ok(!p.text(p.card('Home Assistant')).includes('abc-123'), 'the token is not shown again');
  // the address is sent with Save and switch on
  const url = p.find(p.card('Home Assistant'), (n) => n.tag === 'input' && n.attrs.type === 'text'); url.oninput({ target: { value: 'http://ha.lab:8123' } });
  p.button(p.card('Home Assistant'), 'Save and switch on').onclick(); await p.settle();
  assert.deepEqual(calls.at(-1), { url: '/settings/addons/homeAssistant/install', method: 'POST', body: { values: { url: 'http://ha.lab:8123' } } });
  // the test result is shown in plain words
  p.button(p.card('Home Assistant'), 'Test connection').onclick(); await p.settle();
  assert.match(p.text(p.card('Home Assistant')), /refused the token/);
});

test('card: CAD offers your paired PCs in a list, and a blank list says to pair one first', async () => {
  const calls = [];
  const p = wizard(async (url, opts = {}) => { if (opts.method) calls.push({ url, body: JSON.parse(opts.body) }); return opts.method ? { ok: true, json: async () => ({ ok: true, restart: { started: false, reason: 'x' } }) } : { ok: true, json: async () => connectorList() }; }); await p.settle();
  p.button(p.card('CAD'), 'Set up').onclick(); await p.settle();
  const sel = p.find(p.card('CAD'), (n) => n.tag === 'select'); assert.ok(sel);
  const opts = []; (function walk(n) { if (n.tag === 'option') opts.push(p.text(n)); (n.children ?? []).forEach(walk); })(sel); assert.deepEqual(opts, ['Choose a paired PC…', 'pc', 'old-pc (offline)']);
  const t = p.text(p.card('CAD')); assert.ok(t.includes('py -3.12 -m venv .venv') && t.includes('cadquery ocp_vscode') && t.includes('Open Settings > Devices'));
  sel.onchange({ target: { value: 'pc' } }); p.find(p.card('CAD'), (n) => n.tag === 'input' && n.attrs.type === 'text').oninput({ target: { value: 'C:\\Users\\me\\cad' } });
  p.button(p.card('CAD'), 'Save and switch on').onclick(); await p.settle();
  assert.deepEqual(calls.at(-1), { url: '/settings/addons/cad/install', body: { values: { device: 'pc', dir: 'C:\\Users\\me\\cad' } } });
  const none = wizard(async () => ({ ok: true, json: async () => { const l = connectorList(); l.addons[1].devices = []; return l; } })); await none.settle();
  none.button(none.card('CAD'), 'Set up').onclick(); await none.settle(); assert.match(none.text(none.card('CAD')), /No PC is paired yet/);
});

test('card: the Phone shows the app download, a link to copy, the side-loading steps and why its container cannot start here', async () => {
  const calls = []; const clip = [];
  const p = wizard(async (url, opts = {}) => { if (opts.method) calls.push({ url, body: JSON.parse(opts.body) }); return opts.method ? { ok: true, json: async () => ({ ok: true, restart: { started: false, reason: 'x' } }) } : { ok: true, json: async () => connectorList() }; }); await p.settle();
  p.button(p.card('Phone (module)'), 'Set up').onclick(); await p.settle();
  const card = () => p.card('Phone (module)'), t = p.text(card());
  assert.ok(t.includes('neon-phone.apk · 29.5 MB') && t.includes('SHA-256: abc123')); assert.ok(t.includes('How to install it on the phone (side-loading)') && t.includes('Play Protect'));
  const dl = p.find(card(), (n) => n.tag === 'a' && n.attrs.href === '/downloads/neon-phone.apk'); assert.ok(dl && 'download' in dl.attrs && p.text(dl) === 'Download the app');
  assert.ok(p.button(card(), 'Copy link'));
  // "Run it with Neon" is greyed out, and the reason is in words
  const run = p.button(card(), 'Run Phone (module) with Neon'); assert.ok(run && 'disabled' in run.attrs);
  assert.match(t, /Compose files define, and it never builds new ones/); assert.match(t, /define neon, engines/); assert.match(t, /leaves out phone-gateway/); assert.match(t, /choose "I already run it"/);
  // "I already run it": its address and its three tokens, and Connect sends only the address
  const radios = []; (function walk(n) { if (n.tag === 'input' && n.attrs.type === 'radio') radios.push(n); (n.children ?? []).forEach(walk); })(card()); radios[1].onchange(); await p.settle();
  const t2 = p.text(card()); for (const s of ['Phone gateway address', 'Gateway tool token', 'Phone question token', 'Gateway admin token', 'Connect to my Phone (module)', 'Open device pairing']) assert.ok(t2.includes(s), s);
  p.find(card(), (n) => n.tag === 'input' && n.attrs.type === 'text').oninput({ target: { value: 'http://phone.lab:11410' } });
  p.button(card(), 'Connect to my Phone (module)').onclick(); await p.settle();
  assert.deepEqual(calls.at(-1), { url: '/settings/addons/phone/connect', body: { values: { url: 'http://phone.lab:11410' } } });
  p.button(card(), 'Open device pairing').onclick(); assert.deepEqual(p.opened, ['devices']);
});

test('card: with no app file the Phone says so and what to do, instead of a dead download button', async () => {
  const p = wizard(async () => ({ ok: true, json: async () => connectorList({ apk: { available: false, name: 'neon-phone.apk' } }) })); await p.settle();
  p.button(p.card('Phone (module)'), 'Set up').onclick(); await p.settle();
  const t = p.text(p.card('Phone (module)')); assert.match(t, /has not been added to this install yet/); assert.match(t, /build\.sh/); assert.match(t, /downloads\/neon-phone\.apk/);
  assert.equal(p.find(p.card('Phone (module)'), (n) => n.tag === 'a' && /downloads/.test(n.attrs.href ?? '')), undefined);
});

// ================= Neon's sign-in to Money Matters, by click =================
import { createServer as createHttp } from 'node:http';
import { createMoneyMattersSignin } from '../core/addons/mm-signin.mjs';
import { pagesRoutes } from '../core/server/routes/pages.mjs';

// A stand-in Money Matters + authorization server: discovery, client registration, and the token exchange (a code of "good" is accepted).
function stand() {
  const seen = { reg: null, token: null };
  const srv = createHttp((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    const base = `http://127.0.0.1:${srv.address().port}`, j = (o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/.well-known/oauth-protected-resource')) return j({ resource: `${base}/mcp`, authorization_servers: [`${base}/api/auth`], scopes_supported: ['finance:read', 'finance:write', 'finance:delete', 'offline_access'] });
    if (req.url.startsWith('/.well-known/oauth-authorization-server')) return j({ issuer: `${base}/api/auth`, authorization_endpoint: `${base}/api/auth/authorize`, token_endpoint: `${base}/api/auth/token`, registration_endpoint: `${base}/api/auth/register`, code_challenge_methods_supported: ['S256'] });
    if (req.url === '/api/auth/register') { seen.reg = JSON.parse(b); return j({ client_id: 'CID-1' }, 201); }
    if (req.url === '/api/auth/token') { seen.token = Object.fromEntries(new URLSearchParams(b)); return seen.token.code === 'good' ? j({ access_token: 'AT-SECRET', refresh_token: 'RT-SECRET', expires_in: 900, scope: 'finance:read finance:write' }) : j({ error: 'invalid_grant' }, 400); }
    j({ error: 'not_found' }, 404); }); });
  return { srv, seen, listen: () => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`))), close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('sign-in: begin registers Neon without finance:delete, the callback finishes it, and the grant is 0600 and never in a reply', async () => {
  const mm = stand(), base = await mm.listen(), cfgDir = tmp('mmsign'); let addr = base;
  const sign = createMoneyMattersSignin({ cfgDir, address: () => addr });
  try {
    assert.deepEqual(sign.status(), { signedIn: false, pending: false, address: true });
    const { url } = await sign.begin({ origin: 'https://neon.example.com' });
    const u = new URL(url), state = u.searchParams.get('state');
    assert.equal(u.searchParams.get('redirect_uri'), 'https://neon.example.com/oauth/callback/moneymatter'); assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(!mm.seen.reg.scope.split(' ').includes('finance:delete') && mm.seen.reg.scope.includes('finance:write'), 'Neon never asks to delete');
    assert.deepEqual(mm.seen.reg.redirect_uris, ['https://neon.example.com/oauth/callback/moneymatter']);
    assert.deepEqual(sign.status(), { signedIn: false, pending: true, address: true });
    // a callback that did not come from the link Neon made is refused, and changes nothing
    await assert.rejects(() => sign.complete(`/oauth/callback/moneymatter?code=good&state=WRONG`), /state does not match/);
    await assert.rejects(() => sign.complete(`/oauth/callback/other?code=good&state=${state}`), /not the redirect/);
    assert.equal(sign.status().signedIn, false);
    const done = await sign.complete(`/oauth/callback/moneymatter?code=good&state=${state}`);
    assert.match(done.scope, /finance:write/); assert.ok(!JSON.stringify(done).includes('SECRET'), 'no token in the reply');
    const f = join(cfgDir, 'oauth', 'moneymatter.json'); assert.equal(statSync(f).mode & 0o777, 0o600); assert.equal(JSON.parse(readFileSync(f, 'utf8')).refresh_token, 'RT-SECRET');
    assert.deepEqual(sign.status(), { signedIn: true, pending: false, address: true });
    await assert.rejects(() => sign.complete(`/oauth/callback/moneymatter?code=good&state=${state}`), /No sign-in is waiting/); // single use
    // sign out forgets it
    assert.equal(sign.signOut(), true); assert.equal(sign.status().signedIn, false); assert.equal(sign.signOut(), false);
    // plain refusals
    addr = ''; await assert.rejects(() => sign.begin({ origin: 'https://n.example' }), (e) => e.status === 409 && /no address yet/.test(e.message));
    addr = base; await assert.rejects(() => sign.begin({ origin: 'javascript:alert(1)' }), (e) => e.status === 400 && /NEON_PUBLIC_URL/.test(e.message));
    addr = 'http://127.0.0.1:1'; await assert.rejects(() => sign.begin({ origin: 'https://n.example' }), (e) => e.status === 502 && /did not start the sign-in/.test(e.message));
  } finally { mm.close(); rmSync(cfgDir, { recursive: true, force: true }); }
});

test('sign-in: an old or refused sign-in says so in words', async () => {
  const mm = stand(), base = await mm.listen(), cfgDir = tmp('mmsign2'); let t = Date.now();
  const sign = createMoneyMattersSignin({ cfgDir, address: () => base, now: () => t });
  try {
    await assert.rejects(() => sign.complete('/oauth/callback/moneymatter?code=x&state=y'), (e) => e.status === 409 && /Start it again/.test(e.message));
    const { url } = await sign.begin({ origin: 'https://n.example' }), state = new URL(url).searchParams.get('state');
    await assert.rejects(() => sign.complete(`/oauth/callback/moneymatter?error=access_denied&state=${state}`), (e) => e.status === 400 && /access_denied/.test(e.message));
    t += 31 * 60 * 1000; assert.equal(sign.status().pending, false, 'a sign-in older than 30 minutes no longer counts as waiting');
  } finally { mm.close(); rmSync(cfgDir, { recursive: true, force: true }); }
});

test('routes: the sign-in is for the signed-in person; start returns the link, sign out restarts Neon', async () => {
  const calls = [], audit = [], json = (_res, status, value) => ({ status, value });
  const sign = { status: () => ({ signedIn: true, pending: false, address: true }), begin: async ({ origin }) => { calls.push(['begin', origin]); return { url: 'https://money.example/authorize?x=1' }; }, signOut: () => { calls.push(['out']); return true; } };
  const control = { restart: async () => { calls.push(['restart']); return { started: true }; } };
  const call = (method, headers = { host: 'neon.lab:8791' }, who = { kind: 'ui', user: 'owner' }, ctx = {}) => settingsRoutes({ json, moneyMattersSignin: sign, addonControl: control, audit: (e) => audit.push(e), ...ctx }, { req: { method, headers }, res: {}, parts: ['settings', 'addons', 'moneyMatters', 'signin'], url: new URL('http://x'), who });
  assert.equal((await call('GET', undefined, { kind: 'agent' })).status, 403);
  assert.deepEqual((await call('GET')).value, { signedIn: true, pending: false, address: true });
  const started = await call('POST', { host: 'internal:8791', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'neon.example.com' });
  assert.deepEqual(started.value, { url: 'https://money.example/authorize?x=1' }); assert.deepEqual(calls[0], ['begin', 'https://neon.example.com']); assert.equal(audit.at(-1).op, 'moneymatters-signin-start');
  const out = await call('DELETE'); assert.equal(out.status, 200); assert.deepEqual(out.value.restart, { started: true }); assert.deepEqual(calls.slice(-2), [['out'], ['restart']]);
  assert.equal((await call('PUT')).status, 404);
  assert.equal((await call('GET', undefined, undefined, { moneyMattersSignin: null })).status, 404);
});

test('callback page: finishes the sign-in for a signed-in person and restarts Neon; anyone else changes nothing', async () => {
  const events = []; const json = () => {};
  const sign = { complete: async (p) => { events.push(['complete', p]); if (/state=BAD/.test(p)) throw Object.assign(new Error('state does not match: <script>alert(1)</script>'), { status: 400 }); return { scope: 'x' }; } };
  const control = { restart: async () => { events.push(['restart']); return { started: true }; } };
  const hit = (path, who, ctx = {}) => { const out = new PassThrough(), head = {}; out.writeHead = (s, h) => { head.status = s; head.h = h; }; let html = ''; out.on('data', (c) => { html += c; });
    const u = new URL(`http://neon.test${path}`);
    return pagesRoutes({ moneyMattersSignin: sign, addonControl: control, json, ...ctx }, { req: { method: 'GET', headers: {} }, res: out, url: u, who, px: null }).then(async () => { await new Promise((r) => setImmediate(r)); return { head, html }; }); };
  const anon = await hit('/oauth/callback/moneymatter?code=good&state=S', null);
  assert.equal(anon.head.status, 401); assert.match(anon.html, /Sign in to Neon first/); assert.deepEqual(events, [], 'not signed in: nothing is finished, no code is spent');
  const agent = await hit('/oauth/callback/moneymatter?code=good&state=S', { kind: 'agent' }); assert.equal(agent.head.status, 401); assert.deepEqual(events, []);
  const ok = await hit('/oauth/callback/moneymatter?code=good&state=S', { kind: 'ui' });
  assert.equal(ok.head.status, 200); assert.match(ok.html, /Neon is signed in to Money Matters/); assert.match(ok.html, /restarting/); assert.deepEqual(events, [['complete', '/oauth/callback/moneymatter?code=good&state=S'], ['restart']]);
  assert.equal(ok.head.h['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'"); assert.equal(ok.head.h['cache-control'], 'no-store');
  events.length = 0;
  const bad = await hit('/oauth/callback/moneymatter?code=x&state=BAD', { kind: 'ui' });
  assert.equal(bad.head.status, 400); assert.match(bad.html, /did not finish/); assert.ok(!bad.html.includes('<script>'), 'the message is escaped'); assert.match(bad.html, /&lt;script&gt;/); assert.ok(!events.some((e) => e[0] === 'restart'));
  const norestart = await hit('/oauth/callback/moneymatter?code=good&state=S', { kind: 'ui' }, { addonControl: { restart: async () => ({ started: false }) } }); assert.match(norestart.html, /\.\/neon restart/);
  const cli = await hit('/oauth/callback/other-service', { kind: 'ui' }); assert.equal(cli.head.status, 200); assert.match(cli.html, /paste it into the terminal/);
  const cli2 = await hit('/oauth/callback/moneymatter?code=1', { kind: 'ui' }, { moneyMattersSignin: null }); assert.match(cli2.html, /paste it into the terminal/, 'without the click flow, the terminal page is what you get');
});

test('the Money Matters list entry carries the sign-in status, and only that card', async () => {
  const dir = tmp('mmlist'), control = createAddonControl({ catalog: ADDONS, modules: MODULES, config: { addons: {}, modules: {}, homeAssistant: {}, nextcloud: {} }, file: join(dir, 'a.json'), helper: null, signin: { status: () => ({ signedIn: true, pending: false, address: true }) } });
  try { const v = await control.list(); assert.deepEqual(v.addons.find((a) => a.id === 'moneyMatters').signin, { signedIn: true, pending: false, address: true }); assert.equal(v.addons.find((a) => a.id === 'phone').signin, undefined); } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(GUIDES.moneyMatters.connect.signin, true); assert.ok(GUIDES.moneyMatters.connect.steps.join(' ').includes('Sign Neon in to Money Matters'));
});

const mmEntry = (signin = { signedIn: false, pending: false, address: true }) => ({ id: 'moneyMatters', label: 'Money Matters (module)', description: 'Finance.', enabled: true, requires: [], mode: 'external', canTest: true, setup: { missing: [] }, status: { state: 'fix', fix: 'test', detail: 'Neon is not signed in to Money Matters yet.' }, fields: [], tokens: [], containers: null, guide: GUIDES.moneyMatters, existing: [{ key: 'url', label: 'Money Matters address', kind: 'url', placeholder: 'https://money.example.com', value: 'https://money.lab' }], signin });

test('card: Sign Neon in to Money Matters gives a link to open, notices when it is finished, and then offers the test', async () => {
  const calls = []; let phase = 'idle', polls = 0;
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST' && url === '/settings/addons/moneyMatters/signin') { calls.push('start'); phase = 'waiting'; return { ok: true, json: async () => ({ url: 'https://money.lab/api/auth/authorize?state=abc' }) }; }
    if (url === '/settings/addons/moneyMatters/signin') { polls++; if (polls >= 2) phase = 'done'; return { ok: true, json: async () => ({ signedIn: phase === 'done', pending: phase === 'waiting', address: true }) }; }
    const l = { helper: true, stack: { defined: ['neon'] }, addons: [mmEntry({ signedIn: phase === 'done', pending: false, address: true })] }; return { ok: true, json: async () => l };
  };
  const p = wizard(fetchImpl); await p.settle();
  p.button(p.card('Money Matters (module)'), 'Fix').onclick(); await p.settle();
  let t = p.text(p.card('Money Matters (module)'));
  assert.match(t, /Neon's sign-in to Money Matters/); assert.match(t, /Not signed in yet/); assert.match(t, /press "Sign Neon in to Money Matters" below/); assert.ok(t.includes('./neon login moneymatters'), 'the terminal way is still offered');
  p.button(p.card('Money Matters (module)'), 'Sign Neon in to Money Matters').onclick();
  for (let i = 0; i < 4; i++) await p.settle();
  assert.deepEqual(calls, ['start']);
  t = p.text(p.card('Money Matters (module)')); assert.match(t, /Neon is signed in to Money Matters\. Test it below\./); assert.match(t, /Neon is signed in/);
  assert.ok(p.button(p.card('Money Matters (module)'), 'Sign in again') && p.button(p.card('Money Matters (module)'), 'Sign Neon out') && p.button(p.card('Money Matters (module)'), 'Test connection'));
});

test('card: while a sign-in waits the link is a real new-tab link, and a sign-in that fails says why', async () => {
  let fail = false;
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST' && url === '/settings/addons/moneyMatters/signin') return fail ? { ok: false, status: 502, json: async () => ({ error: 'Money Matters did not start the sign-in: no authorization server metadata (HTTP 404)' }) } : { ok: true, json: async () => ({ url: 'https://money.lab/authorize?s=1' }) };
    if (url === '/settings/addons/moneyMatters/signin') return { ok: true, json: async () => ({ signedIn: false, pending: true, address: true }) };
    return { ok: true, json: async () => ({ helper: true, addons: [mmEntry()] }) };
  };
  const p = wizard(fetchImpl); await p.settle();
  p.button(p.card('Money Matters (module)'), 'Fix').onclick(); await p.settle();
  fail = true; p.button(p.card('Money Matters (module)'), 'Sign Neon in to Money Matters').onclick(); await p.settle();
  assert.match(p.text(p.card('Money Matters (module)')), /did not start the sign-in: no authorization server metadata/);
  fail = false; p.button(p.card('Money Matters (module)'), 'Sign Neon in to Money Matters').onclick(); await p.settle();
  const link = p.find(p.card('Money Matters (module)'), (n) => n.tag === 'a' && n.attrs.href === 'https://money.lab/authorize?s=1');
  assert.ok(link && link.attrs.target === '_blank' && /noopener/.test(link.attrs.rel)); assert.match(p.text(p.card('Money Matters (module)')), /A sign-in is waiting/);
  p.button(p.card('Money Matters (module)'), 'Cancel').onclick(); await p.settle(); assert.ok(p.button(p.card('Money Matters (module)'), 'Sign Neon in to Money Matters'), 'Cancel goes back to the button');
});

test('card: signing out asks first, then signs out; with no address the button is off and says why', async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => { if (opts.method === 'DELETE') { calls.push('delete'); return { ok: true, json: async () => ({ ok: true, restart: { started: true } }) }; } return { ok: true, json: async () => ({ helper: true, addons: [mmEntry({ signedIn: true, pending: false, address: true })] }) }; };
  const p = wizard(fetchImpl); await p.settle();
  p.button(p.card('Money Matters (module)'), 'Fix').onclick(); await p.settle();
  p.button(p.card('Money Matters (module)'), 'Sign Neon out').onclick(); await p.settle();
  assert.deepEqual(calls, [], 'asks first'); assert.match(p.text(p.card('Money Matters (module)')), /loses its Money Matters tools/);
  p.button(p.card('Money Matters (module)'), 'Sign Neon out').onclick(); for (let i = 0; i < 3; i++) await p.settle();
  assert.deepEqual(calls, ['delete']); assert.match(p.text(p.card('Money Matters (module)')), /Neon is signed out of Money Matters/);
  const none = wizard(async () => ({ ok: true, json: async () => ({ helper: true, addons: [mmEntry({ signedIn: false, pending: false, address: false })] }) })); await none.settle();
  none.button(none.card('Money Matters (module)'), 'Fix').onclick(); await none.settle();
  assert.ok('disabled' in none.button(none.card('Money Matters (module)'), 'Sign Neon in to Money Matters').attrs); assert.match(none.text(none.card('Money Matters (module)')), /has no address yet/);
});

// ================= Memory: build the vault with Neon and connect it =================
import { moduleSecrets, ensureSecrets } from '../core/engines/host-helper.mjs';
import { symlinkSync } from 'node:fs';

test('helper: modules with container tokens get a native prepare action; it makes missing tokens once, owner-only, and never replaces or follows anything', () => {
  const m = moduleSecrets();
  assert.deepEqual(m['prepare-addon-memory'], { dir: 'memory', files: ['mcp_token', 'curator_token', 'ocr_token'] });
  assert.deepEqual(m['prepare-addon-phone'].files, ['neon_token', 'ask_token', 'admin_token']); assert.ok(!('prepare-addon-sitemap' in m));
  const root = tmp('secrets');
  try {
    let n = 0; const rand = () => `value-${++n}`;
    const first = ensureSecrets({ root, dir: 'memory', files: ['mcp_token', 'curator_token'], rand });
    assert.deepEqual(first, { created: ['mcp_token', 'curator_token'], kept: [] });
    assert.equal(statSync(join(root, 'secrets', 'memory')).mode & 0o777, 0o700); assert.equal(statSync(join(root, 'secrets', 'memory', 'mcp_token')).mode & 0o777, 0o600);
    assert.equal(readFileSync(join(root, 'secrets', 'memory', 'mcp_token'), 'utf8'), 'value-1\n');
    const second = ensureSecrets({ root, dir: 'memory', files: ['mcp_token', 'curator_token'], rand });
    assert.deepEqual(second, { created: [], kept: ['mcp_token', 'curator_token'] }); assert.equal(readFileSync(join(root, 'secrets', 'memory', 'mcp_token'), 'utf8'), 'value-1\n', 'an existing token is never replaced');
    writeFileSync(join(root, 'secrets', 'memory', 'curator_token'), ''); assert.deepEqual(ensureSecrets({ root, dir: 'memory', files: ['curator_token'], rand }).created, ['curator_token'], 'an empty file is filled');
    rmSync(join(root, 'secrets', 'memory', 'mcp_token')); symlinkSync('/etc/passwd', join(root, 'secrets', 'memory', 'mcp_token'));
    assert.throws(() => ensureSecrets({ root, dir: 'memory', files: ['mcp_token'], rand }), /not a plain file/, 'a link is refused, not followed');
    assert.ok(readFileSync('/etc/passwd', 'utf8').includes('root'), 'and the file it pointed at is untouched');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('helper: the prepare action answers over the socket, writes where the manifest says, and unknown prepare actions are refused', async () => {
  const dir = tmp('prep'), socketPath = join(dir, 'compose.sock'), root = join(dir, 'install'); mkdirSync(root);
  const server = createHostHelper({ socketPath, composeFiles: ['a.yaml'], root, run: () => { throw new Error('no compose command may run for a prepare action'); } });
  const ask = (action) => new Promise((resolve, reject) => { const c = connect(socketPath, () => c.write(`${JSON.stringify({ action })}\n`)); let d = ''; c.setEncoding('utf8'); c.on('data', (x) => { d += x; if (d.includes('\n')) { c.destroy(); resolve(JSON.parse(d)); } }); c.on('error', reject); });
  try {
    await server.listen();
    const r = await ask('prepare-addon-memory'); assert.equal(r.ok, true); assert.match(r.output, /made mcp_token, curator_token, ocr_token/);
    assert.ok(existsSync(join(root, 'secrets', 'memory', 'curator_token')));
    const again = await ask('prepare-addon-memory'); assert.match(again.output, /nothing to make; kept mcp_token, curator_token/);
    assert.equal((await ask('prepare-addon-nope')).ok, false); assert.equal((await ask('prepare-addon-../x')).ok, false);
  } finally { server.server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Memory: "Run with Neon" makes the tokens, then starts the containers, then saves bundled addresses over any external ones', async () => {
  const t = setup({ defined: ['neon', 'memq', 'qmd', 'ocr'], running: ['neon'] }, { modules: { memory: { mode: 'external', memqUrl: 'http://lab:8951', qmdUrl: 'http://lab:8995/mcp', curatorUrl: 'http://lab:8951' } } });
  try {
    const r = await t.control.install('memory');
    assert.deepEqual(t.calls.filter((c) => /^(prepare|install)-addon-/.test(c)), ['prepare-addon-memory', 'install-addon-memory'], 'tokens first, then the containers');
    assert.match(r.steps.join(' '), /Tokens ready/); assert.match(r.steps.join(' '), /Started memq, qmd, ocr/);
    assert.deepEqual(t.saved().modules.memory, { mode: 'bundled', memqUrl: 'http://memq:8951', qmdUrl: 'http://qmd:8995/mcp', curatorUrl: null });
    // read back the way Neon will: the saved bundled addresses beat the host file's external ones
    const dir = tmp('bundled'); try { writeFileSync(join(dir, 'neon.json'), JSON.stringify({ modules: { memory: { mode: 'external', memqUrl: 'http://lab:8951', qmdUrl: 'http://lab:8995/mcp', curatorUrl: 'http://lab:8951' } } })); writeFileSync(join(dir, 'addons.json'), readFileSync(t.file)); const c = loadConfig(join(dir, 'neon.json')).modules.memory;
      assert.equal(c.mode, 'bundled'); assert.equal(c.memqUrl, 'http://memq:8951'); assert.equal(c.curatorUrl ?? c.memqUrl, 'http://memq:8951', 'the curator goes to memq, not to the old external address'); } finally { rmSync(dir, { recursive: true, force: true }); }
  } finally { t.done(); }
});

test('Memory: if the tokens cannot be made, nothing starts and nothing is saved, and an old helper is named as the cause', async () => {
  const t = setup({ defined: ['neon', 'memq', 'qmd', 'ocr'], failPrepare: 'secrets/memory/mcp_token is not a plain file' });
  try {
    await rejects(t.control.install('memory'), 502, /not a plain file/);
    assert.ok(!t.calls.some((c) => c.startsWith('install-addon-')) && !existsSync(t.file));
  } finally { t.done(); }
  const old = setup({ defined: ['neon', 'memq', 'qmd', 'ocr'], failPrepare: 'action is not allowed' });
  try { const e = await rejects(old.control.install('memory'), 502, /host helper is out of date/); assert.equal(e.code, 'prepare-failed'); } finally { old.done(); }
});

test('Memory: the list offers both ways (build it, or my own with two addresses) and an existing vault keeps its addresses', async () => {
  const t = setup({ defined: ['neon'] }, { modules: { memory: { mode: 'external', memqUrl: 'http://lab:8951', qmdUrl: 'http://lab:8995/mcp' } } });
  try {
    const a = (await t.control.list()).addons.find((x) => x.id === 'memory');
    assert.equal(a.mode, 'external'); assert.deepEqual(a.existing.map((f) => [f.key, f.value]), [['memqUrl', 'http://lab:8951'], ['qmdUrl', 'http://lab:8995/mcp']]);
    assert.deepEqual(a.tokens.map((x) => [x.name, x.existingOnly]), [['memory-mcp', true], ['memory-curator', true]]); assert.ok(a.guide.what.includes('vault')); assert.equal(a.containers, null, 'external: no containers');
    await rejects(t.control.connect('memory', { memqUrl: 'ftp://x', qmdUrl: 'http://y:1' }), 400, /web address/);
    await t.control.connect('memory', { memqUrl: 'http://new:8951' }); assert.equal(t.saved().modules.memory.qmdUrl, 'http://lab:8995/mcp', 'a value you leave empty keeps the one already there');
  } finally { t.done(); }
});

test('probe: Memory says whether the vault answers and whether search is connected', async () => {
  const mem = (o = {}) => ({ configured: () => true, status: async () => ({ notes: 12, pending: 3 }), tools: () => 3, ...o });
  assert.match((await probes({ memory: mem({ configured: () => false }) }).p.memory()).detail, /not connected to a vault yet/);
  assert.deepEqual(await probes({ memory: mem() }).p.memory(), { ok: true, detail: 'The vault answers: 12 notes, 3 waiting for review. Search is connected.' });
  const noSearch = await probes({ memory: mem({ tools: () => 0 }) }).p.memory(); assert.equal(noSearch.ok, false); assert.match(noSearch.detail, /Search \(qmd\) is not connected yet/);
  assert.match((await probes({ memory: mem({ status: async () => { throw new Error('the memory vault answered 401'); } }) }).p.memory()).detail, /vault did not answer: the memory vault answered 401/);
  assert.match((await probes({ memory: mem({ status: async () => ({ notes: 1, pending: 0 }) }) }).p.memory()).detail, /1 note, 0 waiting/);
});

test('card: Memory offers to build the vault, explains when it cannot here, and links to Settings > Memory only once it is connected', async () => {
  const entry = (o = {}) => ({ id: 'memory', label: 'Memory (module)', description: 'A vault.', enabled: false, requires: [], mode: 'bundled', canTest: true, setup: { missing: [] }, fields: [], guide: GUIDES.memory,
    tokens: GUIDES.memory.tokens.map((t) => ({ name: t.name, label: t.label, existingOnly: true, saved: false })), existing: [{ key: 'memqUrl', label: 'memq address (takes proposals, keeps the notes)', kind: 'url', placeholder: 'http://x:8951', value: '' }, { key: 'qmdUrl', label: 'qmd address (search)', kind: 'url', placeholder: 'http://x:8995/mcp', value: '' }],
    containers: { services: ['memq', 'qmd'], missing: ['memq', 'qmd'], stopped: [], known: true }, ...o });
  const p = wizard(async () => ({ ok: true, json: async () => ({ helper: true, stack: { defined: ['neon', 'engines'] }, addons: [entry()] }) })); await p.settle();
  p.button(p.card('Memory (module)'), 'Set up').onclick(); await p.settle();
  let t = p.text(p.card('Memory (module)'));
  for (const s of ['Build a new vault with Neon', 'I already have a vault', 'memq, which keeps the notes in a git repository', 'Run Memory (module) with Neon', 'leaves out memq, qmd']) assert.ok(t.includes(s), s);
  assert.ok('disabled' in p.button(p.card('Memory (module)'), 'Run Memory (module) with Neon').attrs);
  assert.ok(!p.button(p.card('Memory (module)'), 'Open Settings > Memory'), 'switched off: no link into the tab');
  const built = wizard(async () => ({ ok: true, json: async () => ({ helper: true, stack: { defined: ['neon', 'memq', 'qmd', 'ocr'] }, addons: [entry({ enabled: true, status: { state: 'connected', detail: 'The vault answers: 3 notes.', fix: null }, containers: { services: ['memq', 'qmd'], missing: [], stopped: [], known: true } })] }) })); await built.settle();
  built.button(built.card('Memory (module)'), 'Manage').onclick(); await built.settle();
  assert.ok(!('disabled' in built.button(built.card('Memory (module)'), 'Run Memory (module) with Neon').attrs), 'defined here: the button works');
  built.button(built.card('Memory (module)'), 'Open Settings > Memory').onclick(); assert.deepEqual(built.opened, ['memory'], 'connected: it opens the tab');
  const broken = wizard(async () => ({ ok: true, json: async () => ({ helper: true, addons: [entry({ enabled: true, setup: { missing: ['the curator token'] }, status: { state: 'setup', detail: 'Needs the curator token.', fix: null }, containers: null })] }) })); await broken.settle();
  broken.button(broken.card('Memory (module)'), 'Finish setup').onclick(); await broken.settle();
  assert.ok(!broken.button(broken.card('Memory (module)'), 'Open Settings > Memory'), 'on but not connected: no link into a tab that would send you back here');
});

test('helper: starting it makes the token folders (owner-only) before Docker can make them as root', async () => {
  const dir = tmp('prepdirs'), root = join(dir, 'install'); mkdirSync(root);
  const server = createHostHelper({ socketPath: join(dir, 'compose.sock'), composeFiles: [], root });
  try {
    await server.listen();
    for (const d of ['memory', 'phone']) { assert.ok(statSync(join(root, 'secrets', d)).isDirectory()); assert.equal(statSync(join(root, 'secrets', d)).mode & 0o777, 0o700); }
  } finally { server.server.close(); rmSync(dir, { recursive: true, force: true }); }
});


// ================= Writing: a workbench you already run =================
test('probe: Writing asks the workbench for its document tools, and says in words what is wrong', async () => {
  const p = (writing) => createProbes({ effective: () => ({ modules: {} }), tokenGet: () => '', writing });
  assert.match((await p(null).writing()).detail, /not connected to a workbench yet/);
  assert.match((await p({ connected: () => false }).writing()).detail, /writing-workbench/);
  assert.deepEqual(await p({ connected: () => true, listTools: async () => [{ name: 'doc_read' }, { name: 'doc_outline' }] }).writing(), { ok: true, detail: 'The workbench answers and its document tools are available (2).' });
  const none = await p({ connected: () => true, listTools: async () => [] }).writing(); assert.equal(none.ok, false); assert.match(none.detail, /assistant bridge update/);
  const refused = await p({ connected: () => true, listTools: async () => { throw Object.assign(new Error('Shell document delegation required.'), { status: 403 }); } }).writing();
  assert.equal(refused.ok, false); assert.match(refused.detail, /did not accept Neon's request: Shell document delegation required\./);
  const long = await p({ connected: () => true, listTools: async () => { throw new Error('x'.repeat(900)); } }).writing(); assert.ok(long.detail.length < 260, 'an error is shortened');
});

test('Writing can be pointed at a workbench you run: saved as external with its address, and the card offers its token and a test', async () => {
  const t = setup({ defined: ['neon'], running: ['neon'] }, { addons: {} });
  try {
    const r = await t.control.connect('writing', { url: 'http://127.0.0.1:18790' });
    assert.equal(r.ok, true);
    assert.deepEqual(t.saved(), { addons: { writing: true }, modules: { writing: { mode: 'external', url: 'http://127.0.0.1:18790' } } });
    const row = (await t.control.list()).addons.find((a) => a.id === 'writing');
    assert.deepEqual(row.tokens.map((x) => [x.name, x.existingOnly]), [['writing-workbench', true]]);
    assert.deepEqual(row.existing.map((f) => [f.key, f.value]), [['url', 'http://127.0.0.1:18790']]);
    assert.equal(row.mode, 'external'); assert.equal(row.containers, null, 'a workbench you run needs no containers of ours');
    await rejects(t.control.connect('writing', { url: 'not a url' }), 400);
    await t.control.connect('writing', {});   // an empty field keeps the address that is saved; it does not blank it
    assert.equal(t.saved().modules.writing.url, 'http://127.0.0.1:18790');
  } finally { t.done(); }
});

test('Grading is the workbench\'s own: on its own it needs Writing, and set to external it is not asked for containers', async () => {
  const t = setup({ defined: ['neon'], running: ['neon'] }, { addons: { writing: true, grading: true }, modules: { writing: { mode: 'external', url: 'http://127.0.0.1:18790' }, grading: { mode: 'external' } } });
  try {
    const row = (await t.control.list()).addons.find((a) => a.id === 'grading');
    assert.equal(row.containers, null, 'no grader container is expected'); assert.deepEqual(row.requires, ['writing', 'localModel']);
    assert.notEqual(row.status.fix, 'containers-missing');
  } finally { t.done(); }
});
