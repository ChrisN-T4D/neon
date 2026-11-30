import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const web = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
const DEFAULT = { v: 2, places: { need: 'k-need', today: 'k-up', done: 'k-done', run: 'k-run', lab: 'k-dev' } };
const copy = (x) => JSON.parse(JSON.stringify(x));

function setup({ save = async (l) => l, loadLayout = async () => copy(DEFAULT), devices = [], applyAll = async () => ({ written: 1 }), reset = async () => copy(DEFAULT), confirm = () => true } = {}) {
  const make = (tag, attrs = {}, ...children) => ({
    tag, attrs, children: children.flat().filter(Boolean),
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { assert.ok(items.every((item) => item != null), 'replaceChildren must not receive null'); this.children = items.flat(); },
    contains(node) { return this.children.includes(node); }
  });
  const host = make('host');
  const context = vm.createContext({ window: { neonDeviceLabel: () => 'Phone (Android app)', confirm }, console, el: make,
    homeLayout: null, loadLayout, saveLayout: save, resetLayout: reset, load: async () => {}, getDeviceId: () => 'phone',
    listLayoutDevices: async () => devices, applyLayoutToAll: applyAll, DEFAULT_LAYOUT: DEFAULT });
  vm.runInContext(web('home-cards.js'), context, { filename: 'home-cards.js' });
  vm.runInContext(web('layout-editor.js'), context, { filename: 'layout-editor.js' });
  const findAll = (root, predicate, out = []) => { if (predicate(root)) out.push(root); for (const child of root.children ?? []) findAll(child, predicate, out); return out; };
  const slot = (place) => findAll(host, (n) => n.attrs?.['data-area'] === place)[0];
  const action = (place) => findAll(slot(place), (n) => n.attrs?.class === 'layout-slot-action')[0];
  const options = () => findAll(host, (n) => typeof n.attrs?.class === 'string' && n.attrs.class.startsWith('layout-option'));
  return { host, context, findAll, slot, action, options, mount: () => context.window.neonHomeLayout.mount(host) };
}

test('layout editor: tap a place, pick a library card, and the place is saved with it', async () => {
  let saved = null;
  const t = setup({ save: async (l) => { saved = copy(l); return l; } });
  await t.mount();
  assert.equal(t.action('done').attrs.text, 'Change');
  t.action('done').attrs.onclick();
  const money = t.options().find((o) => o.children.some((c) => c.attrs?.text === 'Money'));
  assert.ok(money, 'the picker lists library cards');
  assert.ok(t.options().find((o) => o.attrs.class.includes('is-current')).attrs.disabled === '', 'the card already here is not offered');
  await money.attrs.onclick();
  assert.equal(saved.places.done, 'k-money');
  assert.equal(t.context.homeLayout.places.done, 'k-money');
});

test('layout editor: picking a card that is elsewhere swaps the two places', async () => {
  let saved = null;
  const t = setup({ save: async (l) => { saved = copy(l); return l; } });
  await t.mount();
  t.action('need').attrs.onclick();
  const lab = t.options().find((o) => o.children.some((c) => c.attrs?.text === 'Lab'));
  assert.match(lab.children.find((c) => c.tag === 'em').attrs.text, /swap/);
  await lab.attrs.onclick();
  assert.equal(saved.places.need, 'k-dev'); assert.equal(saved.places.lab, 'k-need');
});

test('layout editor: leave a place empty, then add a card back to it; saves are serialized', async () => {
  let release, calls = 0, saved;
  let gate = new Promise((r) => { release = r; });
  const t = setup({ save: async (l) => { calls++; saved = copy(l); await gate; return l; } });
  await t.mount();
  t.action('today').attrs.onclick();
  const empty = t.findAll(t.host, (n) => n.attrs?.text === 'Leave this place empty')[0];
  const pending = empty.attrs.onclick();
  assert.equal(t.action('today').attrs.disabled, '', 'the editor is busy while saving');
  release(); await pending;
  assert.equal(calls, 1); assert.equal(saved.places.today, null);
  assert.equal(t.action('today').attrs.text, '+ Add card');
  gate = Promise.resolve();
  t.action('today').attrs.onclick();
  await t.options().find((o) => o.children.some((c) => c.attrs?.text === 'Plans and goals')).attrs.onclick();
  assert.equal(calls, 2); assert.equal(saved.places.today, 'k-goals');
});

test('layout editor: a failed save puts the previous layout back and says so', async () => {
  const t = setup({ save: async () => { throw new Error('offline'); } });
  await t.mount();
  t.action('need').attrs.onclick();
  await t.options().find((o) => o.children.some((c) => c.attrs?.text === 'Money')).attrs.onclick();
  assert.equal(t.context.homeLayout.places.need, 'k-need');
  assert.ok(t.findAll(t.host, (n) => n.attrs?.text === 'Could not save the layout.').length);
});

test('layout editor does not replace a saved layout when loading fails', async () => {
  const t = setup({ loadLayout: async () => { throw new Error('offline'); } });
  await assert.rejects(() => t.mount(), /offline/);
});

test('layout editor saves the selected device and applies its cards to all', async () => {
  const desktop = copy(DEFAULT); desktop.places.need = 'k-money'; desktop.places.run = null;
  const devices = [{ id: 'desktop', label: 'Desktop (Chrome on Windows)', layout: desktop, savedAt: '2026-11-29T00:00:00.000Z' }];
  let savedDevice, savedLayout, applied;
  const t = setup({ devices, save: async (layout, device) => { savedDevice = device; savedLayout = copy(layout); return layout; },
    applyAll: async (layout) => { applied = copy(layout); return { written: 2 }; } });
  await t.mount();
  const remote = t.findAll(t.host, (n) => n.attrs?.class?.startsWith('layout-device') && n.children.some((c) => c.attrs?.text === 'Desktop (Chrome on Windows)'))[0];
  assert.ok(remote);
  remote.attrs.onclick();
  assert.equal(t.slot('need').children[0].attrs.text, 'Money');
  t.action('today').attrs.onclick();
  await t.options().find((o) => o.children.some((c) => c.attrs?.text === 'Plans and goals')).attrs.onclick();
  assert.equal(savedDevice, 'desktop');
  assert.equal(savedLayout.places.today, 'k-goals');
  assert.deepEqual(t.context.homeLayout, DEFAULT, 'editing desktop leaves phone Home unchanged');
  await t.findAll(t.host, (n) => n.attrs?.class === 'btn layout-apply-all')[0].attrs.onclick();
  assert.equal(applied.places.today, 'k-goals');
  assert.equal(t.context.homeLayout.places.today, 'k-goals');
});

test('layout editor asks before resetting every device', async () => {
  let calls = 0;
  const t = setup({ confirm: () => false, applyAll: async () => { calls++; return { written: 1 }; } });
  await t.mount();
  await t.findAll(t.host, (n) => n.attrs?.class === 'btn quiet layout-reset-all')[0].attrs.onclick();
  assert.equal(calls, 0);
});

test('layout editor resets only the selected device', async () => {
  const desktop = copy(DEFAULT); desktop.places.need = 'k-money'; desktop.places.run = null;
  const devices = [{ id: 'desktop', label: 'Desktop', layout: desktop }];
  let resetDevice;
  const t = setup({ devices, reset: async (device) => { resetDevice = device; devices.splice(0); return copy(DEFAULT); } });
  await t.mount();
  t.findAll(t.host, (n) => n.attrs?.class?.startsWith('layout-device') && n.children.some((c) => c.attrs?.text === 'Desktop'))[0].attrs.onclick();
  await t.findAll(t.host, (n) => n.attrs?.class === 'btn quiet layout-reset')[0].attrs.onclick();
  assert.equal(resetDevice, 'desktop');
  assert.deepEqual(t.context.homeLayout, DEFAULT);
  assert.equal(t.findAll(t.host, (n) => n.attrs?.class?.startsWith('layout-device ')).length, 1);
});
