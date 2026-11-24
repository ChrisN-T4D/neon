import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { DEFAULT_LAYOUT, PLACES, KNOWN_CARDS } from '../core/home/layout-store.mjs';

const web = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
function loadCards() {
  const win = {};
  vm.runInContext(web('home-cards.js'), vm.createContext({ window: win, console }), { filename: 'home-cards.js' });
  return win.NEON_CARDS;
}
const plain = (x) => JSON.parse(JSON.stringify(x));

test('the client registry and core/home/cards.json name the same cards, places and default layout', () => {
  const C = loadCards();
  assert.deepEqual(plain(C.CARDS.map((c) => c.id).sort()), [...KNOWN_CARDS].sort());
  assert.deepEqual(plain(C.PLACES), [...PLACES]);
  assert.deepEqual(plain(C.DEFAULT_LAYOUT), plain(DEFAULT_LAYOUT));
  for (const c of C.CARDS) assert.ok(c.title && c.about, `${c.id} needs a title and an about line for the editor`);
  for (const p of PLACES) assert.ok(C.PLACE_LABEL[p], `${p} needs a label`);
});

test('putCard: an empty place takes a library card; a placed card swaps; null empties a place; nothing is mutated', () => {
  const C = loadCards();
  const start = C.copyLayout(C.DEFAULT_LAYOUT);
  const a = C.putCard(start, 'done', 'k-money');
  assert.equal(a.places.done, 'k-money');
  assert.equal(start.places.done, 'k-done', 'the input layout is left alone');
  assert.ok(C.library(a).some((c) => c.id === 'k-done'), 'the card it replaced goes back to the library');
  const b = C.putCard(a, 'need', 'k-dev'); // Lab moves to the corner; Needs you takes the strip
  assert.equal(b.places.need, 'k-dev'); assert.equal(b.places.lab, 'k-need');
  const c = C.putCard(b, 'today', null);
  assert.equal(c.places.today, null);
  assert.ok(C.validateLayout(a) && C.validateLayout(b) && C.validateLayout(c));
  assert.deepEqual(plain(C.placed(c)).map((x) => x.place), ['need', 'done', 'run', 'lab']);
  assert.deepEqual(plain(C.getVisibleCards(c)), ['k-dev', 'k-money', 'k-run', 'k-need']);
});

test('client validateLayout accepts places only', () => {
  const C = loadCards();
  assert.ok(C.validateLayout({ v: 2, places: { need: 'k-goals', lab: null } }));
  assert.ok(!C.validateLayout([{ id: 'k-need', show: true }]));
  assert.ok(!C.validateLayout({ v: 2, places: { need: 'k-up', run: 'k-up' } }));
  assert.ok(!C.validateLayout({ v: 2, places: { side: 'k-up' } }));
});

const el = (tag, attrs = {}, ...kids) => ({ tag, attrs, children: kids.flat().filter((k) => k != null && k !== false), append(...x) { this.children.push(...x); } });
const textOf = (n) => (n == null ? '' : typeof n === 'string' ? n : `${n.attrs?.text ?? ''}${(n.children ?? []).map(textOf).join(' ')}`);
const item = (tone, body, action) => el('div', { class: `item ${tone}` }, ...body, action);
const ago = (s) => `${Math.round(s / 3600)} h ago`;

test('Money card: not connected, an error, and amounts hidden until shown', () => {
  const C = loadCards(); C.setHelpers({ el, item, ago });
  const card = C.getCard('k-money');
  assert.match(textOf(el('div', {}, ...card.render({ money: null }))), /not connected/);
  assert.match(textOf(el('div', {}, ...card.render({ money: { error: 'x' } }))), /did not answer/);
  const h = { generatedAt: '2026-11-22T21:00:00Z', money: { asOf: '2026-11-22T19:00:00Z', stale: false, fun: { left: 42.5, of: 100 }, pace: { spent: 1800, budget: 3000, dayOfMonth: 22, daysInMonth: 30 }, due: [{ name: 'Phone bill', amount: 85, date: 'Nov 25' }] } };
  const text = textOf(el('div', {}, ...card.render(h)));
  assert.match(text, /Fun money last updated 2 h ago/); assert.doesNotMatch(text, /Bank data/, 'the card does not speak for the bank feeds');
  assert.match(text, /Fun money left/); assert.match(text, /Phone bill/);
  assert.match(text, /60% spent, 73% of the month gone: on pace/);
  assert.doesNotMatch(text, /42\.50|1,800|\$85/, 'no amount is drawn while hidden');
  assert.equal(card.count(h), '1 due this week');
  // the age belongs to the fun-money figure: stale says so; with no fun-money line there is no age line to attach it to
  const stale = textOf(el('div', {}, ...card.render({ ...h, money: { ...h.money, asOf: '2026-11-22T16:00:00Z', stale: true } })));
  assert.match(stale, /Fun money last updated 5 h ago, may be out of date/);
  const noFun = textOf(el('div', {}, ...card.render({ ...h, money: { ...h.money, fun: null, stale: true } })));
  assert.doesNotMatch(noFun, /last updated|may be out of date|Bank data/); assert.match(noFun, /Phone bill/);
});

test('Plans and goals card: empty, progress, next objective, and Send to to-dos only on unlinked open objectives', () => {
  const C = loadCards(); const calls = [];
  C.setHelpers({ el, item, act: (...a) => calls.push(a) });
  const card = C.getCard('k-goals');
  assert.match(textOf(el('div', {}, ...card.render({ goals: null }))), /not available/);
  assert.match(textOf(el('div', {}, ...card.render({ goals: { items: [] } }))), /No goals yet/);
  const h = { goals: { items: [{ id: 'g1', title: 'Finish the methods chapter', why: 'committee in January', horizon: 'month', objectives: [
    { id: 'o1', text: 'Outline', done: true, todo: null }, { id: 'o2', text: 'Draft sampling section', done: false, todo: { entity: 'todo.owner_work', uid: 'u1' } }, { id: 'o3', text: 'Draft analysis section', done: false, todo: null }] }] } };
  const out = el('div', {}, ...card.render(h)), text = textOf(out);
  assert.match(text, /1 of 3/); assert.match(text, /Next: Draft sampling section/); assert.match(text, /this month · committee in January/);
  const buttons = []; (function walk(n) { if (n?.tag === 'button') buttons.push(n); for (const k of n?.children ?? []) walk(k); })(out);
  assert.equal(buttons.length, 1);
  buttons[0].attrs.onclick({ currentTarget: buttons[0] });
  assert.deepEqual(calls[0][2], '/actions/goals/send'); assert.deepEqual(plain(calls[0][3]), { goal: 'g1', objective: 'o3' });
  assert.equal(card.count(h), '1 active');
});
