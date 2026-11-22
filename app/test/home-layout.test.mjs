import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLayoutStore, DEFAULT_LAYOUT } from '../core/home/layout-store.mjs';

test('layout store: default layout is all five cards visible (the Lab card is a card now)', () => {
  assert.deepEqual(DEFAULT_LAYOUT, [
    { id: 'k-need', show: true },
    { id: 'k-run', show: true },
    { id: 'k-up', show: true },
    { id: 'k-done', show: true },
    { id: 'k-dev', show: true }
  ]);
});

test('layout store: get returns default when nothing saved', () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-'));
  try {
    const store = createLayoutStore({ dir });
    const layout = store.get('owner', 'device-abc123');
    assert.deepEqual(layout, DEFAULT_LAYOUT);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('layout store: set and get roundtrip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-'));
  try {
    const store = createLayoutStore({ dir });
    const custom = [
      { id: 'k-run', show: true },
      { id: 'k-need', show: true },
      { id: 'k-up', show: false },
      { id: 'k-done', show: true }
    ];
    store.set('owner', 'device-abc123', custom);
    const saved = store.get('owner', 'device-abc123');
    assert.deepEqual(saved, custom);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('layout store: per-device isolation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-'));
  try {
    const store = createLayoutStore({ dir });
    const desktopLayout = [{ id: 'k-need', show: true }, { id: 'k-run', show: true }, { id: 'k-up', show: true }, { id: 'k-done', show: true }];
    const phoneLayout = [{ id: 'k-need', show: true }, { id: 'k-run', show: false }, { id: 'k-up', show: true }, { id: 'k-done', show: false }];
    store.set('owner', 'device-desktop', desktopLayout);
    store.set('owner', 'device-phone', phoneLayout);
    assert.deepEqual(store.get('owner', 'device-desktop'), desktopLayout);
    assert.deepEqual(store.get('owner', 'device-phone'), phoneLayout);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('layout store: validates layout on set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-'));
  try {
    const store = createLayoutStore({ dir });
    assert.throws(() => store.set('owner', 'device-abc123', [{ id: 'k-unknown', show: true }]));
    assert.throws(() => store.set('owner', 'device-abc123', 'not an array'));
    assert.throws(() => store.set('owner', 'device-abc123', [{ id: 'k-need' }]));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('layout store: reset returns to default', () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-'));
  try {
    const store = createLayoutStore({ dir });
    store.set('owner', 'device-abc123', [{ id: 'k-need', show: true }, { id: 'k-run', show: false }, { id: 'k-up', show: true }, { id: 'k-done', show: true }]);
    store.reset('owner', 'device-abc123');
    assert.deepEqual(store.get('owner', 'device-abc123'), DEFAULT_LAYOUT);
  } finally {
    rmSync(dir, { recursive: true });
  }
});