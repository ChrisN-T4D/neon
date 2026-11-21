import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, checkConfig } from '../core/config/index.mjs';

const dir = mkdtempSync(join(tmpdir(), 'cfg-'));

test('missing file returns defaults', () => {
  const cfg = loadConfig(join(dir, 'nope.json'));
  assert.equal(cfg.owner.name, 'Owner');
  assert.equal(cfg.addons.terminal, true);
  assert.deepEqual(cfg.remotes, {});
  assert.deepEqual(cfg.modules, {});
});

test('valid file merges over defaults', () => {
  const f = join(dir, 'good.json');
  writeFileSync(f, JSON.stringify({
    owner: { name: 'Alex', user: 'alex' },
    addons: { writing: true },
    remotes: { pc: 'alex@pc.lan' }
  }));
  const cfg = loadConfig(f);
  assert.equal(cfg.owner.name, 'Alex');
  assert.equal(cfg.addons.writing, true);
  assert.equal(cfg.addons.terminal, true);
  assert.equal(cfg.remotes.pc, 'alex@pc.lan');
});

test('invalid JSON throws', () => {
  const f = join(dir, 'bad.json');
  writeFileSync(f, '{oops');
  assert.throws(() => loadConfig(f), /not valid JSON/);
});

test('unknown top-level key throws', () => {
  const f = join(dir, 'unknown.json');
  writeFileSync(f, JSON.stringify({ ownr: {} }));
  assert.throws(() => loadConfig(f), (e) => /does not understand/.test(e.message) && /ownr/.test(e.message));
});

test('checkConfig rejects invalid objects', () => {
  const bad = [
    { addons: { telepathy: true } },
    { addons: { terminal: 'yes' } },
    { owner: { user: 'Bad User' } },
    { websearch: { url: 'ftp://x' } },
    { remotes: { pc: '-oProxyCommand=evil' } },
    { remotes: { PC: 'a@b' } }
  ];
  for (const obj of bad) {
    assert.throws(() => checkConfig(obj), /does not understand/, JSON.stringify(obj));
  }
});

test('checkConfig accepts valid objects', () => {
  const empty = {};
  assert.equal(checkConfig(empty), empty);
  const mods = { modules: { rental: { property: 'x' } } };
  assert.equal(checkConfig(mods), mods);
});

test('dependent add-ons are disabled when prerequisites are off', () => {
  const f1 = join(dir, 'auto.json');
  writeFileSync(f1, JSON.stringify({ addons: { autoReview: true, localModel: false } }));
  assert.equal(loadConfig(f1).addons.autoReview, false);

  const f2 = join(dir, 'grade.json');
  writeFileSync(f2, JSON.stringify({ addons: { grading: true, writing: true, localModel: false } }));
  assert.equal(loadConfig(f2).addons.grading, false);
});

test('module add-ons from the manifests are accepted; an unknown name is still refused', () => {
  assert.equal(checkConfig({ addons: { phone: true, cad: false, writing: true } }).addons.phone, true);
  assert.throws(() => checkConfig({ addons: { phnoe: true } }), /does not understand[\s\S]*phnoe/);
});

test('modules.json next to neon.json adds hand-written module settings and wins over neon.json', () => {
  const d = mkdtempSync(join(tmpdir(), 'cfg-mod-'));
  writeFileSync(join(d, 'neon.json'), JSON.stringify({ modules: { memory: { mode: 'bundled' }, cad: { device: 'old' } } }));
  writeFileSync(join(d, 'modules.json'), JSON.stringify({ cad: { device: 'pc', dir: 'C:\\cad' } }));
  const c = loadConfig(join(d, 'neon.json'));
  assert.deepEqual(c.modules, { memory: { mode: 'bundled' }, cad: { device: 'pc', dir: 'C:\\cad' } });
  writeFileSync(join(d, 'modules.json'), '[1]'); assert.throws(() => loadConfig(join(d, 'neon.json')), /must be/);
});
