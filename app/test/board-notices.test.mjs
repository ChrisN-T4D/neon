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

test('the notice passes the news on with the link, and names no Board tool (chats have none)', () => {
  const t = noticeText(card);
  assert.match(t, /^\[Board notification\] review: card "Add retry to uploader"/);
  assert.ok(t.includes(card.url));
  assert.match(t, /Tell the user in a sentence or two, with the link/); assert.match(t, /do not try to read or change the card/);
  assert.doesNotMatch(t, /board_/);
  const failed = noticeText({ ...card, event: 'failed', url: undefined });
  assert.match(failed, /its agent failed/); assert.doesNotMatch(failed, /board_|with the link/);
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

test('a Board card that is running again: its old "finished" is dropped unsent (the stale check may ask the Board)', async () => {
  let asked = null;
  const { t, q } = mk({ busy: () => true, stale: async (n) => { asked = n; return n.kind === 'board' && n.card === '1f28efd1-aaaa-bbbb-cccc-111122223333'; } });
  q.push(card);
  assert.equal(q.list()[0].project, '21f5e543');

  const { t: t2, q: q2 } = mk({ busy: () => false, stale: async (n) => { asked = n; return n.kind === 'board' && n.card === '1f28efd1-aaaa-bbbb-cccc-111122223333'; } });
  q2.push(card);
  await q2.drain();
  assert.equal(t2.sent.length, 0);
  assert.deepEqual(t2.drops, [['Add retry to uploader', 'no longer needed']]);
  assert.equal(q2.pending, 0);
  assert.equal(asked.card, '1f28efd1-aaaa-bbbb-cccc-111122223333');
});

test('a stale check that says no, or fails, delivers the notice as usual', async () => {
  const a = mk({ stale: async () => false });
  a.q.push(card);
  await a.q.drain();
  assert.equal(a.t.sent.length, 1);

  const b = mk({ stale: async () => { throw new Error('board down'); } });
  b.q.push(card);
  await b.q.drain();
  assert.equal(b.t.sent.length, 1);
  assert.equal(b.t.drops.length, 0);
});

test('a slow stale check does not let a second drain send the notice twice', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const c = mk({ stale: () => gate.then(() => false) });
  c.q.push(card);
  const d1 = c.q.drain();
  const d2 = c.q.drain();
  release();
  await d1;
  await d2;
  await c.q.drain();
  assert.equal(c.t.sent.length, 1);
});
