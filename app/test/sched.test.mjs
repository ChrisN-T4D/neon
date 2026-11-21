import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { Scheduler } from '../jobs/scheduler.mjs';
import { nextCron, parseCron } from '../jobs/cron.mjs';

test('cron: next firing in Chicago time, weekday ranges, steps, bad input', () => {
  assert.equal(nextCron('0 7 * * *', new Date('2026-11-06T22:00:00Z')).toISOString(), '2026-11-07T13:00:00.000Z');
  assert.equal(nextCron('*/15 7-9 * * 1-5', new Date('2026-11-06T22:00:00Z')).toISOString(), '2026-11-09T13:00:00.000Z');
  assert.throws(() => parseCron('61 * * * *')); assert.throws(() => parseCron('* * *'));
});

const mk = (extra = {}) => { const t = { now: new Date('2026-11-06T12:00:00Z'), sent: [], asked: [] };
  const s = new Scheduler({ dir: mkdtempSync(`${tmpdir()}/sch-`), now: () => t.now, notify: async (x, u) => t.sent.push([x, u]), ask: async (q) => { if (t.busy) return false; t.asked.push(q); return true; }, ...extra }); return { s, t }; };
const web = (code) => new Promise((ok) => { const srv = createServer((q, r) => { r.statusCode = srv.code; r.end('x'); }); srv.code = code; srv.listen(0, '127.0.0.1', () => ok(srv)); });

test('a check is silent while passing, alerts once after two misses, and says when it recovers', async () => {
  const srv = await web(200); const url = `http://127.0.0.1:${srv.address().port}/`;
  try {
    const { s, t } = mk(); const j = s.add({ name: 'Web', kind: 'http', target: url, everyMin: 5 });
    await s.tick(); assert.equal(s.list()[0].status, 'ok'); assert.equal(t.sent.length, 0);
    srv.code = 500; await s.runNow(j.id); assert.equal(s.list()[0].status, 'warn'); assert.equal(t.sent.length, 0);
    await s.runNow(j.id); assert.equal(s.list()[0].status, 'failing'); assert.equal(t.sent.length, 1);
    await s.runNow(j.id); assert.equal(t.sent.length, 1, 'no repeat alert');
    srv.code = 200; await s.runNow(j.id); assert.equal(s.list()[0].status, 'ok'); assert.match(t.sent[1][0], /back/);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('interval and cron jobs come due at the right time; ask jobs wait while Neon is busy', async () => {
  const { s, t } = mk(); s.add({ name: 'Brief', kind: 'ask', target: 'Give me the morning brief', cron: '0 7 * * *' });
  t.now = new Date('2026-11-06T12:59:00Z'); await s.tick(); assert.equal(t.asked.length, 0);
  t.now = new Date('2026-11-06T13:00:00Z'); t.busy = true; await s.tick(); assert.equal(t.asked.length, 0, 'busy: not marked run');
  t.busy = false; await s.tick(); assert.equal(t.asked.length, 1); await s.tick(); assert.equal(t.asked.length, 1, 'once per minute');
});

test('jobs persist, validate, pause and remove', () => {
  const dir = mkdtempSync(`${tmpdir()}/sch-`); const a = new Scheduler({ dir }); const j = a.add({ name: 'P', kind: 'tcp', target: 'localhost:80', everyMin: 10 });
  assert.equal(new Scheduler({ dir }).list().length, 1);
  assert.throws(() => a.add({ name: 'x', kind: 'http', target: 'ftp://x', everyMin: 1 })); assert.throws(() => a.add({ name: 'x', kind: 'tcp', target: 'a:1', cron: '* * * * *', everyMin: 1 }));
  assert.equal(a.pause(j.id, true).paused, true); assert.equal(a.list()[0].next, null); assert.ok(a.remove('p')); assert.equal(a.list().length, 0);
});

test('a one-time ask wakes Neon once, later: it waits while Neon is busy, fires after a restart, and is then removed', async () => {
  const { s, t } = mk(); const dir = mkdtempSync(`${tmpdir()}/sch-`);
  const j = s.add({ name: 'Check card', kind: 'ask', target: 'Has the uploader card reached Review? Tell the user.', inMin: 20 });
  assert.equal(j.runAt, '2026-11-06T12:20:00.000Z'); assert.equal(s.list()[0].next, j.runAt);
  t.now = new Date('2026-11-06T12:19:00Z'); await s.tick(); assert.equal(t.asked.length, 0, 'not yet');
  t.now = new Date('2026-11-06T12:21:00Z'); t.busy = true; await s.tick(); assert.equal(t.asked.length, 0); assert.equal(s.list().length, 1, 'busy: kept for the next tick');
  t.busy = false; await s.tick(); assert.deepEqual(t.asked, ['Has the uploader card reached Review? Tell the user.']); assert.equal(s.list().length, 0, 'removed once asked');
  await s.tick(); assert.equal(t.asked.length, 1, 'never twice');
  const a = new Scheduler({ dir, now: () => t.now }); a.add({ name: 'Later', kind: 'ask', target: 'look again', at: '2026-11-06T12:30:00Z' });
  const asked = []; t.now = new Date('2026-11-07T08:00:00Z'); // the shell was down past the due time
  const b = new Scheduler({ dir, now: () => t.now, ask: async (q) => { asked.push(q); return true; } }); await b.tick(); assert.deepEqual(asked, ['look again']); assert.equal(b.list().length, 0);
  assert.equal(new Scheduler({ dir }).list().length, 0, 'removal was saved');
});

test('one-time jobs are validated', () => {
  const { s } = mk(); const bad = (a, re) => assert.throws(() => s.add({ name: 'X', kind: 'ask', target: 'q', ...a }), re);
  bad({ inMin: 0 }, /inMin/); bad({ inMin: 1.5 }, /inMin/); bad({ inMin: 50000 }, /inMin/); bad({ inMin: 5, at: '2026-11-07T00:00:00Z' }, /ONE of/); bad({ inMin: 5, everyMin: 5 }, /ONE of/);
  bad({ at: 'tomorrow' }, /at is/); bad({ at: '2026-11-01T00:00:00Z' }, /future/); bad({ at: '2027-03-01T00:00:00Z' }, /30 days/);
  assert.throws(() => s.add({ name: 'X', kind: 'tcp', target: 'localhost:80', inMin: 5 }), /kind ask/);
  assert.throws(() => s.add({ name: 'X', kind: 'ask', target: 'q' }), /cron .* or everyMin/);
  const p = s.add({ name: 'Pause me', kind: 'ask', target: 'q', inMin: 5 }); s.pause(p.id, true); assert.equal(s.list().find((x) => x.id === p.id).next, null);
});
