import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLayoutStore } from '../core/home/layout-store.mjs';

const layout = { v: 2, places: { need: 'k-run', today: null, done: null, run: 'k-need', lab: null } };

test('layout store: a device id with path characters never leaves the layouts folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'layout-safety-'));
  const dir = join(root, 'data');
  try {
    const store = createLayoutStore({ dir });
    for (const bad of ['../../escape', '..', 'a/b', 'a\\b', '.hidden', 'x'.repeat(65)]) {
      store.set('owner', bad, layout);
    }
    assert.equal(existsSync(join(root, 'escape.json')), false);
    assert.equal(existsSync(join(tmpdir(), 'escape.json')), false);
    const users = readdirSync(join(dir, 'home-layouts'));
    assert.equal(users.length, 1);
    const files = readdirSync(join(dir, 'home-layouts', users[0]));
    assert.ok(files.length > 0);
    for (const f of files) assert.match(f, /^[A-Za-z0-9_-]+\.json$/);
    assert.deepEqual(store.get('owner', '../../escape'), layout); // the same bad id maps to the same safe file
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('layout store: a normal device id is used as typed', () => {
  const root = mkdtempSync(join(tmpdir(), 'layout-safety-'));
  try {
    const store = createLayoutStore({ dir: root });
    store.set('owner', 'abc123_-X', layout);
    const users = readdirSync(join(root, 'home-layouts'));
    assert.equal(users.length, 1);
    assert.ok(existsSync(join(root, 'home-layouts', users[0], 'abc123_-X.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('layout store: lists only one user and validates before apply-all writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'layout-users-'));
  try {
    const store = createLayoutStore({ dir: root });
    const other = { v: 2, places: { ...layout.places, need: 'k-money' } };
    store.set('owner', 'phone', layout, 'Phone (Android app)');
    store.set('owner', 'desktop', other, 'Desktop (Chrome on Windows)');
    store.set('another', 'phone', other, 'Another phone');
    assert.deepEqual(store.list('owner').map((d) => d.id).sort(), ['desktop', 'phone']);
    assert.equal(store.list('owner').find((d) => d.id === 'phone').label, 'Phone (Android app)');
    assert.equal(store.list('another').length, 1);
    assert.throws(() => store.applyAll('owner', 'phone', { v: 2, places: { need: 'unknown' } }), /invalid layout/);
    assert.deepEqual(store.get('owner', 'desktop'), other);
    assert.deepEqual(store.applyAll('owner', 'phone', layout), { written: 2 });
    assert.equal(store.list('owner').length, 2);
    assert.deepEqual(store.get('owner', 'desktop'), layout);
    assert.deepEqual(store.get('another', 'phone'), other);
    assert.deepEqual(store.applyAll('owner', 'new-current', other), { written: 3 });
    assert.equal(store.list('owner').length, 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
