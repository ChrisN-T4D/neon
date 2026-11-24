// The little numbers under Neon on Home ("3 need you", "1 running", ...) open their card: one of the four expandable cards to its full view (what its own expand
// button does), and anywhere else they bring the card into view. The decision is openHomeCard() in app.js, run here against a fake page.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../web/app.js'), 'utf8');
const fn = /function openHomeCard\(target\) \{[\s\S]*?\n\}\n/.exec(src)?.[0];

function press(target, { cards, opener }) {
  const calls = [];
  const ctx = vm.createContext({ document: { querySelector: (sel) => cards[sel.replace(/^\./, '')] ?? null }, homeOpenCard: opener ? (k) => calls.push(['open', k]) : null, calls });
  for (const c of Object.values(cards)) c.scrollIntoView = (o) => calls.push(['scroll', o.block]);
  vm.runInContext(`${fn}\nopenHomeCard(${JSON.stringify(target)});`, ctx);
  return calls;
}
const cards = () => ({ 'k-need': { dataset: { area: 'need' } }, 'k-up': { dataset: { area: 'today' } }, 'k-done': { dataset: { area: 'done' } }, 'k-run': { dataset: { area: 'run' } }, 'k-dev': { dataset: { area: 'lab' } } });

test('openHomeCard exists and the numbers call it', () => {
  assert.ok(fn, 'openHomeCard is defined in app.js');
  const stat = /const stat = \(n, label, hue, target, title\) =>[^\n]*/.exec(src)?.[0] ?? '';
  assert.match(stat, /openHomeCard\(target\)/, 'a number opens its card');
  assert.doesNotMatch(stat, /scrollIntoView/, 'it no longer just scrolls');
});

test('in the centred layout each number opens the card in ITS place (need you, today, done, running)', () => {
  for (const [target, area] of [['k-need', 'need'], ['k-up', 'today'], ['k-done', 'done'], ['k-run', 'run']]) assert.deepEqual(press(target, { cards: cards(), opener: true }), [['open', area]], target);
});

test('a card that is not one of the four, a stacked layout and a card that is not on Home never throw and never open anything', () => {
  assert.deepEqual(press('k-dev', { cards: cards(), opener: true }), [['scroll', 'start']], 'the Lab card is brought into view');
  assert.deepEqual(press('k-need', { cards: cards(), opener: false }), [['scroll', 'start']], 'stacked: scrolled to');
  assert.deepEqual(press('k-gone', { cards: cards(), opener: true }), [], 'a card the layout left out: nothing happens');
});

test('the centred desk gives the numbers their opener (the toggle of the card\'s own expand button), and the stacked layout takes it away', () => {
  assert.match(src, /homeOpenCard = \(k\) => setFull\(homeFull === k \? null : k\);/);
  assert.match(src, /homeOpenCard = null;\n  if \(wide\) centerDesk\(/, 'every render starts with no opener, so a narrow screen never keeps a stale one');
  assert.match(src, /el\('button', \{ class: 'expand'[^\n]*setFull\(homeFull === k \? null : k\)/, 'the expand button uses the same call');
});

test('the Money card links to a page that exists: the Money Matters tab (#/money), not a route nothing handles', () => {
  const cards = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../web/home-cards.js'), 'utf8');
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../web/index.html'), 'utf8');
  const link = /el\('p', \{ class: 'foot' \}, el\('a', \{ href: '([^']+)'/.exec(cards.slice(cards.indexOf("id: 'k-money'")))?.[1];
  assert.equal(link, '#/money');
  assert.ok(html.includes(`href="${link}"`) && html.includes('data-view="money"'), 'the nav has that tab');
  assert.doesNotMatch(cards, /#\/finance/, 'the old name is gone');
});
