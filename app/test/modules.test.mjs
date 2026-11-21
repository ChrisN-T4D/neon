import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ADDONS, MODULES } from '../core/config/index.mjs';

// Every module has a well-formed manifest, and ./neon setup offers exactly the add-ons Neon knows (no drift between the two lists).
test('module manifests are well formed', () => {
  assert.ok(MODULES.length >= 4);
  const ids = new Set();
  for (const m of MODULES) {
    assert.match(m.id, /^[a-z][A-Za-z0-9]{1,30}$/, `id ${m.id}`); assert.ok(!ids.has(m.id), `duplicate ${m.id}`); ids.add(m.id);
    assert.equal(typeof m.label, 'string'); assert.equal(typeof m.summary, 'string');
    for (const r of m.requires ?? []) assert.ok(ADDONS[r] || ids.has(r) || MODULES.some((x) => x.id === r), `${m.id} requires unknown ${r}`);
    if (!m.core) assert.ok(ADDONS[m.id], `${m.id} is a switchable add-on`);
  }
  assert.ok(MODULES.find((m) => m.id === 'board')?.core, 'the Job Board is core');
});

test('./neon setup offers the same add-ons as the config table', () => {
  const setup = readFileSync(new URL('../../neon', import.meta.url), 'utf8');
  const ids = /^ADDON_IDS=\(([^)]*)\)/m.exec(setup)[1].trim().split(/\s+/);
  assert.deepEqual([...ids].sort(), Object.keys(ADDONS).sort());
});
