import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoutingSnapshot } from '../core/engines/routing-snapshot.mjs';
test('stale readings are unknown, failed queue is null, and snapshots expire', async () => {
  let now = 0;
  const s = createRoutingSnapshot({ now: () => now, maxAgeMs: 100,
    claude: async () => ({ stale: true, session: { pct: 99 } }),
    codex: async () => ({ stale: false, session: { pct: 12 } }),
    queue: async () => { throw new Error('offline'); } });
  assert.deepEqual(s.read(), {});
  await s.refresh();
  assert.equal(s.read().usage['claude-code'], null);
  assert.equal(s.read().usage.codex.session.pct, 12);
  assert.equal(s.read().queue, null);
  now = 101; assert.deepEqual(s.read(), {});
});
