import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLayoutStore, DEFAULT_LAYOUT, PLACES, KNOWN_CARDS, fromLegacy, validPlaces } from '../core/home/layout-store.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'layout-'));
const layout = (places) => ({ v: 2, places: { need: null, today: null, done: null, run: null, lab: null, ...places } });

test('layout store: the default puts the five original cards in their own places; library cards start off Home', () => {
  assert.deepEqual(PLACES, ['need', 'today', 'done', 'run', 'lab']);
  assert.deepEqual(DEFAULT_LAYOUT, layout({ need: 'k-need', today: 'k-up', done: 'k-done', run: 'k-run', lab: 'k-dev' }));
  assert.ok(KNOWN_CARDS.includes('k-money') && KNOWN_CARDS.includes('k-goals'));
  assert.ok(!Object.values(DEFAULT_LAYOUT.places).includes('k-money'));
});

test('layout store: get returns a fresh default when nothing is saved, and callers cannot change the default', () => {
  const dir = tmp();
  try {
    const store = createLayoutStore({ dir });
    const got = store.get('owner', 'device-abc123');
    assert.deepEqual(got, DEFAULT_LAYOUT);
    got.places.need = null;
    assert.equal(store.get('owner', 'device-abc123').places.need, 'k-need');
  } finally { rmSync(dir, { recursive: true }); }
});

test('layout store: any card can go in any place; set and get roundtrip; missing places come back empty', () => {
  const dir = tmp();
  try {
    const store = createLayoutStore({ dir });
    const custom = layout({ need: 'k-goals', today: 'k-up', run: 'k-money', lab: 'k-dev' });
    assert.deepEqual(store.set('owner', 'dev', custom), custom);
    assert.deepEqual(store.get('owner', 'dev'), custom);
    assert.deepEqual(store.set('owner', 'dev', { v: 2, places: { lab: 'k-need' } }), layout({ lab: 'k-need' }));
  } finally { rmSync(dir, { recursive: true }); }
});

test('layout store: per-device isolation', () => {
  const dir = tmp();
  try {
    const store = createLayoutStore({ dir });
    const desk = layout({ need: 'k-need', today: 'k-money' }), phone = layout({ need: 'k-goals' });
    store.set('owner', 'device-desktop', desk); store.set('owner', 'device-phone', phone);
    assert.deepEqual(store.get('owner', 'device-desktop'), desk);
    assert.deepEqual(store.get('owner', 'device-phone'), phone);
  } finally { rmSync(dir, { recursive: true }); }
});

test('layout store: refuses unknown cards, unknown places, a card in two places and malformed input', () => {
  const dir = tmp();
  try {
    const store = createLayoutStore({ dir });
    for (const bad of [
      layout({ need: 'k-unknown' }), { v: 2, places: { middle: 'k-need' } }, layout({ need: 'k-up', today: 'k-up' }),
      { v: 3, places: {} }, { places: {} }, 'not a layout', null, [{ id: 'k-need' }], { v: 2, places: [] }, layout({ need: 7 }),
    ]) assert.throws(() => store.set('owner', 'dev', bad), /invalid layout/, JSON.stringify(bad));
    assert.ok(validPlaces(layout({})));
  } finally { rmSync(dir, { recursive: true }); }
});

test('layout store: old list layouts are read and saved as places; a hidden card leaves its place empty', () => {
  const dir = tmp();
  try {
    const store = createLayoutStore({ dir });
    const old = [{ id: 'k-run', show: true }, { id: 'k-need', show: true }, { id: 'k-up', show: false }, { id: 'k-done', show: true }];
    const want = layout({ need: 'k-need', today: null, done: 'k-done', run: 'k-run', lab: 'k-dev' });
    assert.deepEqual(fromLegacy(old), want);
    assert.deepEqual(store.set('owner', 'dev', old), want);
    mkdirSync(join(dir, 'home-layouts'), { recursive: true });
    writeFileSync(join(dir, 'home-layouts', 'olddev.json'), JSON.stringify([...old, { id: 'k-dev', show: false }]));
    assert.deepEqual(store.get('owner', 'olddev'), { ...want, places: { ...want.places, lab: null } });
  } finally { rmSync(dir, { recursive: true }); }
});

test('layout store: reset returns to default', () => {
  const dir = tmp();
  try {
    const store = createLayoutStore({ dir });
    store.set('owner', 'dev', layout({ need: 'k-money' }));
    assert.deepEqual(store.reset('owner', 'dev'), DEFAULT_LAYOUT);
    assert.deepEqual(store.get('owner', 'dev'), DEFAULT_LAYOUT);
  } finally { rmSync(dir, { recursive: true }); }
});
