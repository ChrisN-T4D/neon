import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { createDismissals, parseItem } from '../core/home/dismissed.mjs';
import { buildHome } from '../core/home/home.mjs';

const NOW = new Date('2026-11-06T15:00:00Z');
const tmp = () => mkdtempSync(join(tmpdir(), 'dis-'));
const sources = (since = '2026-11-06T10:00:00Z') => ({
  workbench: async () => ({ whereWasI: [{ workspace: 'write', label: 'Syllabus.docx', at: '2026-11-06T14:00:00Z', link: '#doc=a' }, { workspace: 'grade', label: 'Lens case', at: '2026-11-06T13:00:00Z', link: '#doc=b' }], questions: [{ kind: 'question', title: 'Which rubric?', at: '2026-11-06T12:00:00Z' }], running: [], lastSpokeAt: null }),
  memory: async () => ({ count: 2, titles: [] }),
  sessions: async () => ({ items: [{ engine: 'claude', activity: 'needs-you', label: 'proj', at: '2026-11-06T14:30:00Z' }], counts: {}, problems: [] }),
  watches: async () => [{ id: 'w1', name: 'remote1 http', status: 'failing', lastDetail: 'HTTP 502', since }],
});

test('buildHome skips dismissed rows in needsYou and whereWasI; every dismissable row carries its dismiss key; memory never does', async () => {
  const d = createDismissals();
  const before = await buildHome({ now: NOW, sources: sources(), dismissed: d });
  assert.deepEqual(before.needsYou.map((n) => n.kind), ['session', 'watch', 'question', 'memory']);
  assert.deepEqual(before.needsYou.find((n) => n.kind === 'watch').dismiss, { kind: 'watch', title: 'remote1 http is failing', at: '2026-11-06T10:00:00Z' });
  assert.equal(before.needsYou.find((n) => n.kind === 'memory').dismiss, undefined, 'a pending memory review has no dismiss');
  assert.deepEqual(before.whereWasI.map((w) => w.dismiss), [{ kind: 'where', title: 'Syllabus.docx', at: '2026-11-06T14:00:00Z' }, { kind: 'where', title: 'Lens case', at: '2026-11-06T13:00:00Z' }]);

  for (const x of [before.needsYou[0], before.needsYou[1], before.whereWasI[0]]) d.add(x.dismiss);
  const after = await buildHome({ now: NOW, sources: sources(), dismissed: d });
  assert.deepEqual(after.needsYou.map((n) => n.kind), ['question', 'memory']);
  assert.deepEqual(after.whereWasI.map((w) => w.label), ['Lens case']);
});

test('a dismissed row comes back when it changes (a watch fails again with a new time); undo brings it back too', async () => {
  const d = createDismissals();
  const first = await buildHome({ now: NOW, sources: sources(), dismissed: d });
  const watch = first.needsYou.find((n) => n.kind === 'watch'); d.add(watch.dismiss);
  assert.ok(!(await buildHome({ now: NOW, sources: sources(), dismissed: d })).needsYou.some((n) => n.kind === 'watch'));
  assert.ok((await buildHome({ now: NOW, sources: sources('2026-11-06T14:59:00Z'), dismissed: d })).needsYou.some((n) => n.kind === 'watch'), 'new `since`: shown again');
  assert.equal(d.remove(watch.dismiss).restored, true);
  assert.ok((await buildHome({ now: NOW, sources: sources(), dismissed: d })).needsYou.some((n) => n.kind === 'watch'), 'undo');
  assert.equal(d.remove(watch.dismiss).restored, false);
});

test('dismissing is validated, and a memory review cannot be dismissed even by hand', () => {
  assert.throws(() => parseItem({ kind: 'memory', title: '2 memory notes waiting for approval' }), /pending review/);
  assert.throws(() => parseItem({ kind: 'watch' }), /bad title/); assert.throws(() => parseItem({ kind: 'Bad Kind', title: 'x' }), /bad kind/);
  assert.throws(() => parseItem({ kind: 'watch', title: 'x', at: 5 }), /bad time/); assert.throws(() => parseItem(null), /which item/);
  const d = createDismissals(); assert.equal(d.has('memory', 'x', null), false);
});

test('dismissals persist to a file (so phone and desktop share them across restarts); old ones are pruned; a bad file is ignored', () => {
  const file = join(tmp(), 'home-dismissed.json'); let t = Date.parse('2026-11-06T12:00:00Z');
  const a = createDismissals({ file, now: () => t });
  a.add({ kind: 'watch', title: 'w is failing', at: '2026-11-06T10:00:00Z' }); a.add({ kind: 'where', title: 'Old doc', at: null });
  const b = createDismissals({ file, now: () => t });
  assert.ok(b.has('watch', 'w is failing', '2026-11-06T10:00:00Z') && b.has('where', 'Old doc', null) && !b.has('watch', 'w is failing', 'other'));
  t += 31 * 86400e3; assert.equal(createDismissals({ file, now: () => t }).size, 0, 'older than 30 days is dropped');
  writeFileSync(file, '{not json'); assert.equal(createDismissals({ file }).size, 0);
});

async function boot() {
  const file = join(tmp(), 'd.json'), dismissals = createDismissals({ file });
  const srv = createSessionServer({ dir: tmp(), tokens: { ui: { user: 'owner', kind: 'ui' }, ag: { user: 'a', kind: 'agent', class: 'local' } }, dismissals, home: () => buildHome({ now: NOW, sources: sources(), dismissed: dismissals }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { call, file, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('routes: POST /home/dismiss hides the row for the next /home (cache dropped), /home/undismiss restores it, only the signed-in person may', async () => {
  const t = await boot();
  try {
    const home1 = (await t.call('ui', 'GET', '/home')).body; const watch = home1.needsYou.find((n) => n.kind === 'watch');
    assert.equal((await t.call('ag', 'POST', '/home/dismiss', watch.dismiss)).status, 403); assert.equal((await t.call('nope', 'POST', '/home/dismiss', watch.dismiss)).status, 401);
    assert.equal((await t.call('ui', 'GET', '/home/dismiss')).status, 405);
    assert.equal((await t.call('ui', 'POST', '/home/dismiss', { kind: 'memory', title: 'x' })).status, 400);
    assert.equal((await t.call('ui', 'POST', '/home/dismiss', { kind: 'watch' })).status, 400);
    assert.equal((await t.call('ui', 'POST', '/home/dismiss', watch.dismiss)).status, 200);
    assert.ok(!(await t.call('ui', 'GET', '/home')).body.needsYou.some((n) => n.kind === 'watch'), 'gone right away, not after the 15 s cache');
    assert.match(readFileSync(t.file, 'utf8'), /remote1 http is failing/, 'written to disk');
    assert.equal((await t.call('ui', 'POST', '/home/undismiss', watch.dismiss)).body.restored, true);
    assert.ok((await t.call('ui', 'GET', '/home')).body.needsYou.some((n) => n.kind === 'watch'));
    // a "where was I" row dismisses the same way, and a second device (same server state) sees it
    const where = home1.whereWasI[0]; assert.equal((await t.call('ui', 'POST', '/home/dismiss', where.dismiss)).status, 200);
    assert.ok(!(await t.call('ui', 'GET', '/home')).body.whereWasI.some((w) => w.label === where.label));
  } finally { t.close(); }
});
