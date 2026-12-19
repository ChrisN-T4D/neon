import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeedWindow, FEED_WINDOW, FEED_STEP } from '../web/ui/mockups/ui-schemes-feed.js';
import { shownText, SHOWN_CHARS } from '../web/ui/ambient/live-tools.js';

const chat = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));

test('a long chat draws only its newest messages and brings older ones back in batches', () => {
  const feed = createFeedWindow();
  const messages = chat(500);
  const first = feed.take('chat', 'a', messages);
  assert.equal(first.shown.length, FEED_WINDOW);
  assert.equal(first.hidden, 500 - FEED_WINDOW);
  assert.equal(first.shown.at(-1), messages.at(-1));
  feed.showEarlier('chat');
  assert.equal(feed.take('chat', 'a', messages).shown.length, FEED_WINDOW + FEED_STEP);
  assert.equal(feed.take('chat', 'b', messages).shown.length, FEED_WINDOW, 'another chat starts small again');
  assert.deepEqual(feed.take('chat', 'c', chat(3)), { hidden: 0, shown: chat(3) });
});

test('reading further up keeps the same first message, and a jump target is always drawn', () => {
  const feed = createFeedWindow();
  const messages = chat(200);
  const first = feed.take('chat', 'a', messages).shown[0];
  messages.push({ id: 'new-1' }, { id: 'new-2' });
  assert.equal(feed.take('chat', 'a', messages, { pinned: false }).shown[0], first);
  assert.equal(feed.take('chat', 'a', messages).shown.length, FEED_WINDOW, 'back at the bottom, the window is small again');
  assert.ok(feed.take('chat', 'a', messages, { mustShow: 'm10' }).shown.some((m) => m.id === 'm10'));
});

test('very long tool output is cut for the screen and says how much is missing', () => {
  assert.equal(shownText('short'), 'short');
  const cut = shownText('x'.repeat(SHOWN_CHARS + 5));
  assert.ok(cut.startsWith('x'.repeat(SHOWN_CHARS)));
  assert.match(cut, /5 more characters not shown/);
});
