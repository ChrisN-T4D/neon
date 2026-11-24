import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { el, textOf, findAll, bySection } from './lab-dom.mjs';
import { Scheduler } from '../jobs/scheduler.mjs';
import { jobsRoutes } from '../core/server/routes/jobs.mjs';
import { register as registerClock } from '../core/gateway/tools/clock.mjs';
import { buildHome } from '../core/home/home.mjs';
import { createLabDevices, enginesOf } from '../core/home/lab-devices.mjs';
import { createLayoutStore, DEFAULT_LAYOUT } from '../core/home/layout-store.mjs';

const web = join(dirname(fileURLToPath(import.meta.url)), '../web');
// The web files are classic scripts that hang their API on `window`; run them in a context that has only that.
function loadWeb(files, win = {}) {
  const ctx = vm.createContext({ window: win, console });
  for (const f of files) vm.runInContext(readFileSync(join(web, f), 'utf8'), ctx, { filename: f });
  return win;
}
const LAB = loadWeb(['lab-card.js']).NEON_LAB;

const NOW = Date.parse('2026-11-22T12:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const ago = (s) => `${Math.round(s)}s ago`;

// What the home feed carries, as observed live: a paired Windows PC with caps control/sandbox/desktop/presence and an llama.cpp slot.
const full = () => ({
  generatedAt: iso(0), problems: [],
  devices: [
    { id: 'neon', via: 'local', paired: false, status: 'up', platform: 'neon', lastSeen: iso(60e3), offers: ['control', 'sandbox'] },
    { id: 'owner-pc', via: 'node', paired: true, status: 'up', connection: 'connected', platform: 'windows', lastSeen: iso(120e3), offers: ['control', 'sandbox', 'desktop', 'presence'],
      engines: [{ engine: 'llamacpp', state: 'available', models: [{ id: 'iq3_s', running: 0, capacity: 1 }] }] },
    { id: 'old-laptop', via: 'node', paired: true, status: 'down', connection: 'disconnected', platform: 'linux', lastSeen: iso(2 * 86400e3), offers: ['control'], engines: null },
  ],
  watches: [
    { id: 'w1', name: 'Blog', kind: 'http', target: 'https://example.com', status: 'ok', paused: false, detail: 'HTTP 200', lastRun: iso(300e3) },
    { id: 'w2', name: 'DB port', kind: 'tcp', target: '10.0.0.5:5432', status: 'failing', paused: false, detail: 'refused', lastRun: iso(60e3) },
    { id: 'w3', name: 'PC up', kind: 'device', target: 'owner-pc', status: 'paused', paused: true, detail: null, lastRun: null },
    { id: 'w4', name: 'Morning brief', kind: 'ask', target: 'brief me', status: 'ok' },
  ],
  slots: [
    { id: 'local:qwen', label: 'qwen', host: 'gpuhost', node: null, kind: 'local', model: 'qwen', capacity: 2, running: 1, waiting: 3, phase: 'running', state: 'running', vram: { usedMiB: 9000, totalMiB: 12288, name: 'RTX 3060' }, source: 'broker-queue', checkedAt: iso(5e3) },
    { id: 'node:owner-pc:llamacpp:iq3_s', label: 'iq3_s @ owner-pc', node: 'owner-pc', kind: 'node', model: 'iq3_s', capacity: 1, running: 0, waiting: 0, phase: 'idle', state: 'idle', source: 'node-report', checkedAt: iso(5e3) },
    { id: 'node:old-laptop:ollama:llama3', label: 'llama3 @ old-laptop', node: 'old-laptop', kind: 'node', model: 'llama3', capacity: 1, running: 0, waiting: 0, phase: 'engine unavailable', state: 'unknown', source: 'node-report', checkedAt: iso(5e3) },
    { id: 'local:ghost', label: 'ghost', host: 'gpuhost', node: null, kind: 'local', model: 'ghost', capacity: 1, running: 0, waiting: 0, phase: 'no queue information', state: 'unknown', source: 'broker-models', checkedAt: iso(5e3) },
  ],
  quotas: { clis: [
    { id: 'claude', label: 'Claude', plan: 'Max', windows: [{ label: '5h', percent: 42, status: 'ok' }, { label: 'week', percent: 91, status: 'ok' }], installs: [{ where: 'neon', version: '2.1' }] },
    { id: 'codex', label: 'Codex', plan: null, windows: [], note: 'not signed in', installs: [] },
  ] },
  addons: [{ id: 'grading', label: 'Grading', on: true, note: '' }],
});

const mkctx = (over = {}) => {
  const st = { calls: [], reloads: 0 };
  const ctx = { el, ago, nowMs: () => NOW, api: async (...a) => { st.calls.push(a); return {}; }, reload: () => { st.reloads++; }, meter: (l, p, v) => el('div', { class: 'meter' }, `${l}=${v}`), quotaSub: () => '', ...over };
  return { ctx, st };
};
const draw = (h, over) => { const { ctx, st } = mkctx(over); return { root: el('div', {}, ...LAB.render(h, ctx)), st }; };
const line = (root) => textOf(findAll(root, (n) => n.className === 'labline')[0]);
const sec = (root, key) => textOf(bySection(root, key));
const button = (root, label) => findAll(root, (n) => n.tag === 'button' && n.attrs['aria-label'] === label)[0];
const field = (root, tag, name) => findAll(root, (n) => n.tag === tag && n.attrs.name === name)[0];

// ---- the card with everything present

test('Lab card, collapsed: one line with devices, watches, slots and quota meters', () => {
  const { root } = draw(full());
  const l = line(root);
  assert.match(l, /Devices 2 up, 1 down/);
  assert.match(l, /Watches 1 fine, 1 failing, 1 paused/); // the ask job is not a watch
  assert.match(l, /Slots 1 busy, 1 idle, 1 unavailable, 1 unknown, 3 queued/);
  assert.match(l, /Claude 5h 42%/); assert.match(l, /Claude week 91%/);
  assert.equal(findAll(root, (n) => n.tag === 'details' && n.className === 'labdetails')[0].attrs.open, undefined, 'collapsed by default');
});

test('Lab card, opened: devices show status, last seen, offers, connection and local engines; unknown when disconnected', () => {
  const t = sec(draw(full()).root, 'devices');
  assert.match(t, /neon[\s\S]*up/);
  assert.match(t, /owner-pc[\s\S]*Offers: control, sandbox, desktop, presence/);
  assert.match(t, /Connection: connected/);
  assert.match(t, /Local AI: llamacpp \[iq3_s\]/);
  assert.match(t, /old-laptop[\s\S]*down/);
  assert.match(t, /Connection: disconnected/);
  assert.match(t, /Local AI: unknown \(not connected\)/);
  assert.match(t, /Last seen: 172800s ago/);
  assert.doesNotMatch(t, /Local AI: none/);
});

test('Tray state is shown only when the node reported it, never inferred from online status', () => {
  assert.doesNotMatch(sec(draw(full()).root, 'devices'), /Tray/, 'online PCs with no reported tray state show no tray line');
  const h = full(); h.devices[1].tray = 'stopped'; h.devices[2].tray = null;
  assert.match(sec(draw(h).root, 'devices'), /Tray: not running/);
  h.devices[1].tray = 'running';
  assert.match(sec(draw(h).root, 'devices'), /Tray: running/);
  h.devices[1].tray = 'banana';
  assert.doesNotMatch(sec(draw(h).root, 'devices'), /Tray/);
});

test('Model slots: one light per slot of capacity, lit while a job runs in it, dim when free, dashed when unknown', () => {
  const lights = (h) => findAll(draw(h).root, (n) => /(^| )slot-light( |$)/.test(n.className ?? '')).map((n) => (/running/.test(n.className) ? 'lit' : /unknown/.test(n.className) ? 'unknown' : 'free'));
  const slot = (o) => ({ id: 'local:x', label: 'x', host: 'mainhost', node: null, kind: 'local', model: 'x', capacity: 1, running: 0, waiting: 0, phase: 'idle', state: 'idle', source: 'broker-queue', checkedAt: '2026-11-23T21:30:00.000Z', ...o });
  const h = (...rows) => { const base = full(); base.slots = rows; return base; };
  assert.deepEqual(lights(h(slot({ capacity: 1 }))), ['free'], 'the 27B has one light, and it is dim while free');
  assert.deepEqual(lights(h(slot({ capacity: 1, running: 1, state: 'running' }))), ['lit']);
  assert.deepEqual(lights(h(slot({ capacity: 2, running: 1, state: 'running' }))), ['lit', 'free'], 'the 4B has two lights; one job lights one');
  assert.deepEqual(lights(h(slot({ capacity: 2, running: 2, state: 'running' }))), ['lit', 'lit']);
  assert.deepEqual(lights(h(slot({ capacity: 2, running: 0, state: 'unknown', phase: 'broker not answering' }))), ['unknown', 'unknown'], 'when Neon cannot tell, no light claims free or busy');
  assert.deepEqual(lights(h(slot({ capacity: 40, running: 99, state: 'running' }))).length, 8, 'a silly capacity is capped');
  assert.deepEqual(lights(h(slot({ capacity: null, running: null, state: 'idle' }))), ['free'], 'a slot with no capacity still has its one light');
  // the status dot is gone for plain rows and the light carries the signal; a row Neon cannot read keeps its amber dot
  const idle = draw(h(slot({}))).root, gone = draw(h(slot({ state: 'unknown', phase: 'broker not answering' }))).root;
  assert.ok(findAll(idle, (n) => /(^| )item( |$)/.test(n.className ?? '') && /plain/.test(n.className)).length >= 1);
  assert.ok(findAll(gone, (n) => /(^| )item( |$)/.test(n.className ?? '') && /amber/.test(n.className)).length >= 1);
});

test('Model slots: a GPU the broker watches is its own row, with its memory and the machine it is in', () => {
  const h = full();
  // exactly what core/engines/slots.mjs produces for localModel.gpu: { url, name: 'RTX 3060', host: 'gpuhost' }
  h.slots.push({ id: 'gpu:rtx-3060', label: 'RTX 3060 (gpuhost)', host: 'gpuhost', node: null, kind: 'gpu', model: 'RTX 3060', capacity: 1, running: 0, waiting: 0, phase: 'idle, 25% load, 50 C', state: 'idle', vram: { name: 'RTX 3060', usedMiB: 2920, totalMiB: 12288 }, source: 'broker-gpu', checkedAt: '2026-11-23T21:30:00.000Z' });
  const t = sec(draw(h).root, 'slots');
  assert.match(t, /RTX 3060 \(gpuhost\)[\s\S]*gpuhost, 0 of 1 busy, queue empty, VRAM 2\.9 GB of 12 GB \(RTX 3060\)[\s\S]*idle/);
  const busy = full(); busy.slots.push({ id: 'gpu:rtx-3060', label: 'RTX 3060 (gpuhost)', host: 'gpuhost', node: null, kind: 'gpu', model: 'RTX 3060', capacity: 1, running: 1, waiting: 0, phase: 'imagegen', state: 'running', vram: { name: 'RTX 3060', usedMiB: 11000, totalMiB: 12288 }, source: 'broker-gpu', checkedAt: '2026-11-23T21:30:00.000Z' });
  assert.match(sec(draw(busy).root, 'slots'), /RTX 3060 \(gpuhost\)[\s\S]*gpuhost, 1 of 1 busy[\s\S]*VRAM 11 GB of 12 GB[\s\S]*in use/);
  const lost = full(); lost.slots.push({ id: 'gpu:rtx-3060', label: 'RTX 3060 (gpuhost)', host: 'gpuhost', node: null, kind: 'gpu', model: 'RTX 3060', capacity: 1, running: 0, waiting: 0, phase: 'GPU agent not answering', state: 'unknown', source: 'broker-gpu', checkedAt: '2026-11-23T21:30:00.000Z' });
  const u = sec(draw(lost).root, 'slots'); assert.match(u, /RTX 3060 \(gpuhost\)[\s\S]*GPU agent not answering/); assert.doesNotMatch(u, /RTX 3060 \(gpuhost\)[^\n]*queue empty/, 'an unknown GPU does not read as idle with an empty queue');
});

test('Model slots: in use / idle / unavailable / unknown, queue depth and VRAM only where reported', () => {
  const root = draw(full()).root, t = sec(root, 'slots');
  assert.match(t, /qwen[\s\S]*gpuhost, 1 of 2 busy, 3 waiting, VRAM 8\.8 GB of 12 GB \(RTX 3060\)[\s\S]*in use/);
  assert.match(t, /iq3_s @ owner-pc[\s\S]*owner-pc, 0 of 1 busy, queue empty[\s\S]*idle/);
  const isRow = (n) => typeof n.className === 'string' && n.className.startsWith('item');
  const rows = findAll(root, (n) => isRow(n) && /llama3 @ old-laptop/.test(textOf(n)));
  assert.equal(rows.length, 1);
  const state = textOf(findAll(rows[0], (n) => n.className === 'state')[0]);
  assert.equal(state, 'unavailable', 'an engine that went away is unavailable: not idle, not missing');
  assert.doesNotMatch(textOf(rows[0]), /queue empty|0 of 1 busy/, 'an unknown slot does not invent counts');
  const ghost = findAll(root, (n) => isRow(n) && /ghost/.test(textOf(n)))[0];
  assert.equal(textOf(findAll(ghost, (n) => n.className === 'state')[0]), 'unknown');
  assert.doesNotMatch(t, /VRAM[\s\S]*VRAM/, 'VRAM appears only for the slot that reported it');
});

test('CLI quota meters render each window, and a CLI with none says not reported', () => {
  const calls = [];
  const { root } = draw(full(), { meter: (label, pct, value, sub) => { calls.push([label, pct, value]); return el('div', { class: 'meter' }, `${label}=${value}`); } });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['Claude 5h', 42, '42%'], ['Claude week', 91, '91%'], ['Codex quota', null, 'not reported']]);
  assert.match(sec(root, 'quotas'), /Claude · Max[\s\S]*neon 2\.1/);
});

// ---- sections that are missing or broken fail on their own

test('missing sections say "not reported" and the card still draws, add-watch form included', () => {
  const { root } = draw({ generatedAt: iso(0), problems: [] });
  assert.match(line(root), /Devices not reported/); assert.match(line(root), /Watches not reported/); assert.match(line(root), /Slots not reported/); assert.match(line(root), /Quota not reported/);
  assert.match(sec(root, 'devices'), /Devices not reported/);
  assert.match(sec(root, 'watches'), /Watches not reported/);
  assert.match(sec(root, 'slots'), /Model slots not reported/);
  assert.match(sec(root, 'quotas'), /CLI quotas not reported/);
  assert.match(sec(root, 'addons'), /Add-ons not reported/);
  assert.equal(findAll(root, (n) => n.tag === 'form').length, 1, 'you can still add a watch');
});

test('a failed source, a wrong shape or a throwing field is "unavailable" for that section only', () => {
  const h = full();
  h.slots = []; h.problems = [{ source: 'slots', error: 'slots timed out after 10000 ms' }];
  h.devices = 'nope';
  h.quotas = { clis: 'x' };
  const { root } = draw(h);
  assert.match(sec(root, 'slots'), /Model slots unavailable: slots timed out/);
  assert.match(sec(root, 'devices'), /Devices unavailable: unexpected data/);
  assert.match(sec(root, 'quotas'), /CLI quotas unavailable/);
  assert.match(sec(root, 'watches'), /Blog[\s\S]*DB port/, 'watches are untouched');
  assert.match(line(root), /Slots unavailable/); assert.match(line(root), /Devices unavailable/); assert.match(line(root), /Watches 1 fine/);

  const g = full(); Object.defineProperty(g, 'devices', { get() { throw new Error('boom'); } });
  const r = draw(g).root;
  assert.match(sec(r, 'devices'), /Devices unavailable/);
  assert.match(sec(r, 'slots'), /qwen/);
});

test('a section that throws while drawing does not take the others down', () => {
  const { root } = draw(full(), { meter: () => { throw new Error('meter broke'); } });
  assert.match(sec(root, 'quotas'), /CLI quotas unavailable/);
  assert.match(sec(root, 'devices'), /owner-pc/); assert.match(sec(root, 'watches'), /Blog/); assert.match(sec(root, 'slots'), /qwen/);
});

test('quota problems with CLIs still present keep the meters; with nothing usable they are unavailable', () => {
  const h = full(); h.problems = [{ source: 'quotas', error: 'codex: not signed in' }];
  assert.match(sec(draw(h).root, 'quotas'), /Claude · Max/);
  h.quotas = { clis: [] };
  assert.match(sec(draw(h).root, 'quotas'), /CLI quotas unavailable: codex: not signed in/);
});

test('odd and empty data never throws', () => {
  for (const h of [null, undefined, {}, { devices: [null, 5, {}], watches: [null, { kind: 'http' }], slots: [{}, null, { id: 'x' }], quotas: { clis: [null, {}] }, addons: [null] }, { devices: [], watches: [], slots: [], quotas: { clis: [] }, addons: [] }]) {
    const { root } = draw(h);
    assert.ok(findAll(root, (n) => n.tag === 'form').length === 1);
    assert.ok(line(root).length > 0);
  }
  const empty = draw({ devices: [], watches: [], slots: [], quotas: { clis: [] }, addons: [] }).root;
  assert.match(line(empty), /Devices none/); assert.match(sec(empty, 'watches'), /Nothing is being watched yet/); assert.match(sec(empty, 'slots'), /No model slots found/);
});

// ---- add, pause, remove a watch from the card

test('Add watch: posts what schedule_add takes, reloads, and clears the form', async () => {
  const { root, st } = draw(full());
  const form = findAll(root, (n) => n.tag === 'form')[0];
  field(root, 'select', 'kind').value = 'tcp'; field(root, 'input', 'target').value = ' localhost:8080 '; field(root, 'input', 'name').value = 'Web app'; field(root, 'input', 'every').value = '15';
  assert.equal(await form.onsubmit({ preventDefault() {} }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(st.calls)), [['/settings/jobs', 'POST', { name: 'Web app', kind: 'tcp', target: 'localhost:8080', everyMin: 15 }]]);
  assert.equal(st.reloads, 1); assert.equal(field(root, 'input', 'target').value, '');
  field(root, 'input', 'target').value = 'https://example.com'; field(root, 'select', 'kind').value = 'http'; field(root, 'input', 'name').value = ''; field(root, 'input', 'every').value = '5';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(st.calls[1][2].name, 'http https://example.com', 'a missing name is made from the kind and target');
});

test('Add watch: bad input and server errors are shown, nothing is reloaded', async () => {
  const { root, st } = draw(full(), { api: async () => { throw new Error('a check needs a real host:port'); } });
  const form = findAll(root, (n) => n.tag === 'form')[0], box = () => textOf(findAll(form, (n) => n.className === 'rowerr')[0]);
  assert.equal(await form.onsubmit({ preventDefault() {} }), false); assert.match(box(), /Give the address/);
  field(root, 'input', 'target').value = 'nonsense'; field(root, 'input', 'every').value = '0';
  assert.equal(await form.onsubmit({ preventDefault() {} }), false); assert.match(box(), /whole number of minutes/);
  field(root, 'input', 'every').value = '5';
  assert.equal(await form.onsubmit({ preventDefault() {} }), false); assert.match(box(), /Could not do that: a check needs a real host:port/);
  assert.equal(st.reloads, 0);
});

test('Pause, resume and remove (two steps) call the schedule API', async () => {
  const { root, st } = draw(full());
  await button(root, 'Pause watch Blog').onclick();
  await button(root, 'Resume watch PC up').onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(st.calls)), [['/settings/jobs/w1/pause', 'POST', { paused: true }], ['/settings/jobs/w3/pause', 'POST', { paused: false }]]);
  const rm = button(root, 'Remove watch Blog');
  await rm.onclick(); assert.equal(st.calls.length, 2, 'the first click only asks "Really remove?"'); assert.equal(textOf(rm), 'Really remove?');
  await rm.onclick(); assert.deepEqual(st.calls[2].slice(0, 2), ['/settings/jobs/w1', 'DELETE']); assert.equal(st.calls[2][2], undefined);
  assert.equal(st.reloads, 3);
});

test('a watch added, listed and removed from the card is the same one schedule_list sees', async () => {
  const jobs = new Scheduler({ dir: mkdtempSync(join(tmpdir(), 'lab-')), now: () => new Date(NOW) });
  const out = [], json = (res, code, body) => { out.push([code, body]); return code; };
  const api = async (path, method, body) => {
    await jobsRoutes({ jobs, json, body: async () => body }, { req: { method }, res: {}, parts: path.split('/').filter(Boolean), who: { kind: 'ui', user: 'alex' } });
    const [code, b] = out.at(-1); if (code >= 400) throw new Error(b.error); return b;
  };
  const tools = {}; registerClock({ now: () => new Date(NOW), scheduler: jobs, add: (name, d, p, r, h) => { tools[name] = h; }, log: () => {} });
  const feed = async () => buildHome({ now: new Date(NOW), sources: { watches: async () => jobs.list() } });

  let h = await feed(); assert.equal((await tools.schedule_list({}, {})).text, 'Nothing is scheduled.');
  let { root } = draw(h, { api });
  field(root, 'select', 'kind').value = 'tcp'; field(root, 'input', 'target').value = '127.0.0.1:9'; field(root, 'input', 'name').value = 'Dead port';
  assert.equal(await findAll(root, (n) => n.tag === 'form')[0].onsubmit({ preventDefault() {} }), true);
  assert.match((await tools.schedule_list({}, {})).text, /Dead port \| tcp 127\.0\.0\.1:9 \| every 5 min/);

  h = await feed(); ({ root } = draw(h, { api }));
  assert.match(sec(root, 'watches'), /Dead port[\s\S]*tcp 127\.0\.0\.1:9[\s\S]*not run yet/);
  assert.match(line(root), /Watches 0 fine, 1 not run yet/);
  const rm = button(root, 'Remove watch Dead port'); await rm.onclick(); await rm.onclick();
  assert.equal((await tools.schedule_list({}, {})).text, 'Nothing is scheduled.');
});

// ---- the card registry

test('the registry has the Lab card in the wide strip by default; one failing card render is contained', () => {
  const win = loadWeb(['home-cards.js']), C = win.NEON_CARDS;
  const lab = C.getCard('k-dev');
  assert.equal(lab.title, 'Lab');
  assert.equal(C.DEFAULT_LAYOUT.places.lab, 'k-dev'); assert.equal(C.DEFAULT_LAYOUT.places.today, 'k-up');
  // without lab-card.js the card says unavailable instead of throwing
  C.setHelpers({ el });
  assert.match(textOf(el('div', {}, ...lab.render({}))), /unavailable/);
  assert.equal(lab.count({}), '');
  // with it, the registry card draws the Lab and counts what needs a look
  const both = loadWeb(['lab-card.js', 'home-cards.js']); both.NEON_CARDS.setHelpers({ el, ago, keepOpen: () => {}, labApi: async () => ({}), reload: () => {} });
  const lc = both.NEON_CARDS.getCard('k-dev');
  assert.match(textOf(el('div', {}, ...lc.render(full()))), /Devices 2 up, 1 down/);
  assert.equal(lc.count(full()), '3 to look at'); // 1 device down + 1 watch failing + 1 slot unavailable
});

test('layout store knows the Lab card, and old four- and five-card list layouts are still accepted as places', () => {
  assert.equal(DEFAULT_LAYOUT.places.lab, 'k-dev');
  const store = createLayoutStore({ dir: mkdtempSync(join(tmpdir(), 'lab-layout-')) });
  const four = ['k-need', 'k-run', 'k-up', 'k-done'].map((id) => ({ id, show: true }));
  assert.equal(store.set('owner', 'dev1', four).places.lab, 'k-dev'); // a list from before the Lab card gets it, shown
  assert.equal(store.set('owner', 'dev2', [...four, { id: 'k-dev', show: false }]).places.lab, null);
  assert.equal(store.get('owner', 'dev2').places.need, 'k-need');
});

// ---- the devices source behind the card

const mkLab = ({ known, via, nodes = {}, probes = {}, caps = {}, reports = [], online = [] , probeMs = 30 }) => {
  const probeCount = {};
  const devices = { known: () => known, via: (d) => via[d] ?? 'none', nodeOf: (d) => { if (nodes[d] === 'throw') throw new Error('registry broke'); return nodes[d] ?? null; },
    nodeProbe: (d) => { probeCount[d] = (probeCount[d] ?? 0) + 1; return probes[d](); }, hasCap: (d, c) => (caps[d] ?? []).includes(c) };
  const hub = { online: (id) => online.includes(id), reports: () => reports };
  return { run: createLabDevices({ devices, hub, now: () => NOW, probeMs, ttlMs: 45000 }), probeCount };
};

test('devices source: a paired PC is up while connected, with its caps, last seen and reported engines', async () => {
  const { run } = mkLab({ known: ['owner-pc'], via: { 'owner-pc': 'node' }, online: ['owner-pc'],
    nodes: { 'owner-pc': { id: 'owner-pc', platform: 'windows', hostname: 'OWNER-PC', lastSeen: iso(5e3), caps: ['control', 'sandbox', 'desktop', 'presence'] } },
    reports: [{ id: 'owner-pc', online: true, at: NOW - 1000, available: true, unavailableEngines: [], models: [{ engine: 'llamacpp', id: 'iq3_s', concurrency: 1, running: 0 }] }] });
  const [d] = await run();
  assert.equal(d.status, 'up'); assert.equal(d.connection, 'connected'); assert.equal(d.paired, true);
  assert.deepEqual(d.offers, ['control', 'sandbox', 'desktop', 'presence']);
  assert.equal(d.lastSeen, iso(5e3));
  assert.deepEqual(JSON.parse(JSON.stringify(d.engines)), [{ engine: 'llamacpp', state: 'available', models: [{ id: 'iq3_s', running: 0, capacity: 1 }] }]);
  assert.equal('tray' in d, false, 'no tray key unless the node reported one');
});

test('devices source: a disconnected PC is down, its engines are unknown (null) and a remembered tray state is not passed on', async () => {
  const { run } = mkLab({ known: ['p'], via: { p: 'node' }, online: [], nodes: { p: { id: 'p', platform: 'windows', lastSeen: iso(86400e3), caps: ['control'], tray: 'running' } },
    reports: [{ id: 'p', online: false, at: NOW - 86400e3, available: true, unavailableEngines: [], models: [{ engine: 'llamacpp', id: 'm', concurrency: 1, running: 0 }] }] });
  const [d] = await run();
  assert.equal(d.status, 'down'); assert.equal(d.connection, 'disconnected'); assert.equal(d.engines, null); assert.equal('tray' in d, false); assert.equal(d.lastSeen, iso(86400e3));
});

test('devices source: tray state only when the node exposes one; a stale or never-sent engine report is not claimed', async () => {
  const base = { id: 'p', platform: 'windows', lastSeen: iso(1e3), caps: [] };
  let r = await mkLab({ known: ['p'], via: { p: 'node' }, online: ['p'], nodes: { p: { ...base, tray: 'stopped' } } }).run();
  assert.equal(r[0].tray, 'stopped'); assert.equal(r[0].engines, null, 'no report yet'); assert.equal(r[0].offers, null, 'no caps reported');
  r = await mkLab({ known: ['p'], via: { p: 'node' }, online: ['p'], nodes: { p: { ...base, tray: 'whatever' } },
    reports: [{ id: 'p', online: true, at: NOW - 600e3, available: true, models: [{ engine: 'x', id: 'm', concurrency: 1, running: 0 }] }] }).run();
  assert.equal('tray' in r[0], false); assert.equal(r[0].engines, null, 'a report older than a minute is stale');
});

test('devices source: an engine that went away stays listed as unavailable', () => {
  const e = enginesOf({ available: false, unavailableEngines: ['llamacpp'], models: [{ engine: 'llamacpp', id: 'iq3_s', concurrency: 1, running: 0 }] });
  assert.equal(e[0].state, 'unavailable'); assert.equal(e[0].models[0].id, 'iq3_s');
  assert.equal(enginesOf(null), null);
});

test('devices source: local and ssh devices use the shared probe, cached, with a bounded wait', async () => {
  const { run, probeCount } = mkLab({ known: ['neon', 'box', 'dead', 'slow'], via: { neon: 'local', box: 'ssh', dead: 'ssh', slow: 'ssh' }, caps: { neon: ['desktop'] },
    probes: { neon: async () => 'Linux 6.8\npython=3', box: async () => 'Linux 5 (no sandbox)\npython=3', dead: async () => { throw new Error('ssh exit 255'); }, slow: () => new Promise(() => {}) } });
  const rows = Object.fromEntries((await run()).map((d) => [d.id, d]));
  assert.equal(rows.neon.status, 'up'); assert.deepEqual(rows.neon.offers, ['control', 'sandbox', 'desktop']); assert.equal(rows.neon.lastSeen, iso(0));
  assert.equal(rows.box.status, 'up'); assert.deepEqual(rows.box.offers, ['control']);
  assert.equal(rows.dead.status, 'down'); assert.match(rows.dead.detail, /ssh exit 255/); assert.equal(rows.dead.lastSeen, null);
  assert.equal(rows.slow.status, 'down'); assert.match(rows.slow.detail, /not answering/);
  await run(); assert.equal(probeCount.neon, 1, 'a fresh answer is reused');
});

test('devices source: one device that cannot be read is listed unknown, the others are unaffected', async () => {
  const { run } = mkLab({ known: ['a', 'b'], via: { a: 'node', b: 'local' }, nodes: { a: 'throw' }, probes: { b: async () => 'Linux' } });
  const rows = await run();
  assert.equal(rows[0].status, 'unknown'); assert.equal(rows[1].status, 'up');
});

test('Home feed: the watches section carries id, target and paused for the card; a failing devices source becomes a problem and the Lab says unavailable', async () => {
  const jobs = new Scheduler({ dir: mkdtempSync(join(tmpdir(), 'lab-')), now: () => new Date(NOW) });
  const j = jobs.add({ name: 'Blog', kind: 'http', target: 'https://example.com', everyMin: 5 }); jobs.pause(j.id, true);
  const h = await buildHome({ now: new Date(NOW), sources: { watches: async () => jobs.list(), devices: async () => { throw new Error('probe exploded'); } } });
  const w = h.watches[0];
  assert.equal(w.id, j.id); assert.equal(w.target, 'https://example.com'); assert.equal(w.paused, true); assert.equal(w.status, 'paused');
  assert.ok(h.problems.some((p) => p.source === 'devices'));
  const { root } = draw(h);
  assert.match(sec(root, 'devices'), /Devices unavailable: probe exploded/);
  assert.match(sec(root, 'watches'), /Blog[\s\S]*paused/);
  assert.match(sec(root, 'slots'), /Model slots unavailable|Model slots not reported|No model slots found/);
});

test('Add-ons section points at Settings > Add-ons, not at a command on the server', () => {
  const t = sec(draw(full()).root, 'addons');
  assert.match(t, /Settings > Add-ons/); assert.doesNotMatch(t, /\.\/neon setup/);
});
