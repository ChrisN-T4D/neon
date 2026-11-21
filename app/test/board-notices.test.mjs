import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { BoardNotices, noticeText, cardIdFrom } from '../core/chat/board-notices.mjs';

const card = { event: 'review', title: 'Add retry to uploader', project: '21f5e543', message: 'moved to Review', url: 'https://board.example.test/projects/21f5e543-5a8c/tasks/1f28efd1-aaaa-bbbb-cccc-111122223333' };
const mk = (over = {}) => { const t = { now: 1_000_000, busy: false, sent: [], drops: [], fail: null };
  const file = `${mkdtempSync(`${tmpdir()}/bn-`)}/board-notices.json`;
  const make = () => new BoardNotices({ file, now: () => t.now, busy: () => t.busy, send: async (x) => { if (t.fail) throw t.fail; t.sent.push(x); }, onDrop: (n, why) => t.drops.push([n.title, why]), ...over });
  return { t, file, make, q: make() }; };

test('the card id comes from the field or from the card link', () => {
  assert.equal(cardIdFrom(card), '1f28efd1-aaaa-bbbb-cccc-111122223333');
  assert.equal(cardIdFrom({ card: 'abc12345' }), 'abc12345');
  assert.equal(cardIdFrom({ url: 'https://x/y' }), null);
  assert.equal(cardIdFrom({ card: 'x; rm -rf /' }), null, 'only an id shape is passed on');
});

test('the notice asks Neon to read the card output and report, and not to touch the card', () => {
  const t = noticeText(card);
  assert.match(t, /^\[Board notification\] review: card "Add retry to uploader"/);
  assert.match(t, /board_card_events \(card: 1f28efd1-aaaa-bbbb-cccc-111122223333\)/);
  assert.match(t, /report to the user/); assert.match(t, /Do not move, restart or edit the card/);
  assert.match(noticeText({ ...card, event: 'failed', url: undefined }), /board_list_cards.*what went wrong/s);
  assert.doesNotMatch(noticeText({ ...card, title: 'a\nb\u0000c' }), /[\u0000-\u001f]/, 'control characters are stripped');
});

test('a notice is delivered at once when Neon is idle, and not twice', async () => {
  const { t, q } = mk(); assert.equal(q.push(card).queued, true); await q.drain();
  assert.equal(t.sent.length, 1); assert.equal(q.pending, 0);
  q.push(card); await q.drain(); assert.equal(t.sent.length, 2, 'a card that comes back to Review later is a new report');
});

test('a notice waits while Neon is answering, then goes in order, one at a time', async () => {
  const { t, q } = mk(); t.busy = true;
  q.push(card); q.push({ ...card, title: 'Second', url: undefined }); q.push(card); // third is the same card and state: one notice
  await q.drain(); assert.equal(t.sent.length, 0); assert.equal(q.pending, 2);
  t.busy = false; let n = 0; const q2 = new BoardNotices({ file: null, now: () => t.now, busy: () => n > 0, send: async (x) => { t.sent.push(x); n++; } });
  q2.push(card); q2.push({ ...card, title: 'Second', url: undefined }); await q2.drain();
  assert.equal(t.sent.length, 1, 'the delivery started a turn, so the next waits for it to end'); assert.equal(q2.pending, 1);
  n = 0; await q2.drain(); assert.equal(t.sent.length, 2); assert.match(t.sent[1], /Second/);
});

test('a refused delivery (409) is retried later; other errors back off and are dropped after repeated failure', async () => {
  const { t, q } = mk(); t.fail = Object.assign(new Error('Neon is still answering'), { status: 409 });
  q.push(card); await q.drain(); assert.equal(q.pending, 1); assert.equal(t.sent.length, 0);
  t.fail = null; await q.drain(); assert.equal(t.sent.length, 0, 'not before the retry time'); t.now += 16000; await q.drain(); assert.equal(t.sent.length, 1);
  t.fail = new Error('boom'); q.push({ ...card, title: 'Bad' });
  for (let i = 0; i < 8; i++) { t.now += 400000; await q.drain(); }
  assert.equal(q.pending, 0); assert.deepEqual(t.drops.map((d) => d[0]), ['Bad']);
});

test('a notice older than a day is dropped, and the queue survives a restart', async () => {
  const { t, file, make, q } = mk(); t.busy = true; q.push(card);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1); assert.equal((readFileSync(file).length > 0), true);
  const q2 = make(); assert.equal(q2.pending, 1); t.busy = false; await q2.drain(); assert.equal(t.sent.length, 1, 'delivered after the restart');
  t.busy = true; q2.push({ ...card, title: 'Old' }); t.now += 25 * 3600 * 1000; t.busy = false; await q2.drain();
  assert.equal(t.sent.length, 1); assert.deepEqual(t.drops, [['Old', 'too old']]);
});
