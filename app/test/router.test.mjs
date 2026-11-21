import test from 'node:test';
import assert from 'node:assert/strict';
import { route, classify, spent, LOCAL, CLAUDE, CODEX } from '../core/engines/router.mjs';
import { defaultConfig } from '../core/engines/engine-roles.mjs';

const u = (s, w) => ({ session: s == null ? null : { pct: s }, weekly: w == null ? null : { pct: w }, stale: false });
const idle = { paused: false, lanes: [{ id: '27b', running: [], waiting: 0 }] };
const base = (o = {}) => ({ text: 'what is on my calendar tomorrow', usage: { [CLAUDE]: u(29, 40), [CODEX]: u(0, 4) }, queue: idle, available: {}, ...o });

test('classify: grunt, hard and general; hard words beat grunt words; long messages are never grunt', () => {
  assert.equal(classify('add unit tests for parseVram'), 'grunt');
  assert.equal(classify('rename these variables and reformat the file'), 'grunt');
  assert.equal(classify('summarize this thread'), 'grunt');
  assert.equal(classify('add tests for the auth middleware'), 'hard');
  assert.equal(classify('debug why the deploy fails'), 'hard');
  assert.equal(classify('what is on my calendar'), 'general');
  assert.equal(classify('draft ' + 'x'.repeat(2100)), 'hard');
});

test('manual pick always wins, even a cloud engine for grunt work or a spent plan', () => {
  const r = route(base({ want: CLAUDE, text: 'add tests', usage: { [CLAUDE]: u(99, 99) } }));
  assert.equal(r.runner, CLAUDE); assert.equal(r.auto, false);
  assert.equal(route(base({ want: 'auto' })).auto, true);
});

test('a run in progress keeps its engine', () => {
  assert.equal(route(base({ current: CODEX, text: 'add tests' })).runner, CODEX);
});

test('possibly-student files force the local model, and say so plainly when it is unavailable', () => {
  assert.equal(route(base({ heldStudent: true })).runner, LOCAL);
  assert.match(route(base({ heldStudent: true, available: { [LOCAL]: false } })).error, /private engine/);
});

test('grunt work is not given to the local model by keyword (it is a helper, not an owner); a chat default on it still falls back to the cloud when its queue is long or paused', () => {
  const g = route(base({ text: 'write unit tests for gpu.mjs' }));
  assert.equal(g.runner, CODEX); assert.match(g.reason, /no role takes this work/); // Codex has the headroom in this fixture
  assert.notEqual(route(base({ text: 'rename these', available: { [LOCAL]: false } })).runner, LOCAL);
  assert.equal(route(base({ text: 'write unit tests for gpu.mjs', want: LOCAL })).runner, LOCAL, 'naming the local model still works');
  // a saved table from before the change, where a role on the local model still lists grunt jobs: ignored
  const old = JSON.parse(JSON.stringify(defaultConfig())); Object.assign(old.roles.find((r) => r.name === 'local helper'), { name: 'coder', jobs: ['test scaffolding', 'renames'] });
  assert.notEqual(route(base({ text: 'write unit tests for gpu.mjs', roles: old })).runner, LOCAL);
  // The user made the local model their chat default: that is their choice and is kept, with the old busy-queue fallback
  const dflt = JSON.parse(JSON.stringify(defaultConfig())); dflt.defaults.chat = { engine: 'opencode', model: '' };
  assert.equal(route(base({ roles: dflt })).runner, LOCAL);
  const busy = route(base({ roles: dflt, queue: { paused: false, lanes: [{ id: '27b', running: [{}], waiting: 3 }] } }));
  assert.equal(busy.runner, CODEX); assert.match(busy.reason, /local model has 3 waiting/);
  const paused = route(base({ roles: dflt, queue: { paused: true, lanes: [] } }));
  assert.notEqual(paused.runner, LOCAL); assert.match(paused.reason, /paused/);
});

test('non-grunt goes to the cloud engine with more headroom, using the worse of session and week', () => {
  const r = route(base());
  assert.equal(r.runner, CODEX); assert.match(r.reason, /more headroom/); assert.match(r.reason, /Claude session 29%, week 40%/);
  assert.equal(route(base({ usage: { [CLAUDE]: u(5, 5), [CODEX]: u(60, 10) } })).runner, CLAUDE);
  assert.equal(spent(u(80, 20)), 80); assert.equal(spent(null), null); assert.equal(spent({ session: null, weekly: null }), null);
});

test('a plan at the hot line is skipped; both spent falls back to the local model', () => {
  const r = route(base({ usage: { [CLAUDE]: u(95, 40), [CODEX]: u(10, 10) } }));
  assert.equal(r.runner, CODEX); assert.match(r.reason, /nearly spent/);
  const both = route(base({ usage: { [CLAUDE]: u(95, 40), [CODEX]: u(10, 93) } }));
  assert.equal(both.runner, LOCAL); assert.match(both.reason, /both cloud plans are nearly spent/);
  assert.equal(route(base({ usage: { [CLAUDE]: u(95, 40), [CODEX]: u(10, 93) }, available: { [LOCAL]: false } })).runner, CODEX); // least spent cloud plan when nothing else exists
});

test('sticky: stays on the last engine when the other is only slightly better, switches when it is clearly better', () => {
  const near = route(base({ last: CLAUDE, usage: { [CLAUDE]: u(20, 30), [CODEX]: u(5, 10) } })); // 70 vs 90: gap 20 -> switch
  assert.equal(near.runner, CODEX);
  const close = route(base({ last: CLAUDE, usage: { [CLAUDE]: u(20, 30), [CODEX]: u(10, 20) } })); // 70 vs 80: gap 10 -> stay
  assert.equal(close.runner, CLAUDE); assert.match(close.reason, /staying put/);
});

test('task fit nudges a near tie, and unknown usage loses to a known healthy plan; a full tie goes to Claude', () => {
  assert.equal(route(base({ text: 'refactor across the repo', usage: { [CLAUDE]: u(30, 30), [CODEX]: u(25, 25) } })).runner, CLAUDE); // hard + fit: 70+8 vs 75
  assert.equal(route(base({ usage: { [CLAUDE]: null, [CODEX]: u(40, 40) } })).runner, CODEX);
  assert.equal(route(base({ usage: {} })).runner, CLAUDE);
  assert.equal(route(base({ available: { [CLAUDE]: false } })).runner, CODEX);
});

test('nothing available is an error, not a crash', () => {
  assert.ok(route(base({ available: { [CLAUDE]: false, [CODEX]: false, [LOCAL]: false } })).error);
});
