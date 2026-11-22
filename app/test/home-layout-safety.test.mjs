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
    const files = readdirSync(join(dir, 'home-layouts'));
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
    assert.ok(existsSync(join(root, 'home-layouts', 'abc123_-X.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
