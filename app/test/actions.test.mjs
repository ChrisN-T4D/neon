import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { createActions, chicagoDatePlus } from '../core/home/actions.mjs';
import { HomeAssistant } from '../core/home/ha.mjs';
import { buildHome } from '../core/home/home.mjs';

function fakeHa() {
  const calls = [], audit = [];
  const fetchImpl = async (url, init = {}) => { calls.push({ url, body: init.body ? JSON.parse(init.body) : undefined }); return { ok: true, status: 200, text: async () => '[]' }; };
  return { ha: new HomeAssistant({ base: 'http://ha', token: 'T', fetchImpl, todos: ['todo.personal', 'todo.work'], calendars: [], audit: (e) => audit.push(e) }), calls, audit };
}

test('park dates are Chicago calendar days, DST-proof', () => {
  assert.equal(chicagoDatePlus(new Date('2026-11-05T15:00:00Z'), 1), '2026-11-06');
  assert.equal(chicagoDatePlus(new Date('2026-11-05T15:00:00Z'), 7), '2026-11-12');
  assert.equal(chicagoDatePlus(new Date('2026-11-05T03:30:00Z'), 1), '2026-11-05', 'it is still Nov 4 evening in Chicago');
  assert.equal(chicagoDatePlus(new Date('2026-11-01T12:00:00Z'), 1), '2026-11-02', 'across the DST change');
});

test('todo actions: only managed lists, validated ids, attributed to the person, audited, token never logged', async () => {
  const { ha, calls, audit } = fakeHa(); const a = createActions({ ha, now: () => new Date('2026-11-05T15:00:00Z') });
  await a.todoComplete({ entity: 'todo.personal', uid: 'abc-123' }, 'owner');
  assert.deepEqual(calls[0].body, { entity_id: 'todo.personal', item: 'abc-123', status: 'completed' });
  const p = await a.todoPark({ entity: 'todo.work', uid: 'abc-123', days: 7 }, 'owner');
  assert.equal(p.due, '2026-11-12'); assert.deepEqual(calls[1].body, { entity_id: 'todo.work', item: 'abc-123', due_date: '2026-11-12' });
  assert.deepEqual(audit.map((x) => [x.actor, x.op]), [['owner', 'todo.complete'], ['owner', 'todo.park']]); assert.ok(!JSON.stringify(audit).includes('"T"'));
  await assert.rejects(() => a.todoComplete({ entity: 'todo.shopping_list', uid: 'x' }, 'owner'), /not one the shell manages/);
  await assert.rejects(() => a.todoComplete({ entity: 'todo.personal', uid: 'x; rm -rf /' }, 'owner'), /bad item id/);
  await assert.rejects(() => a.todoPark({ entity: 'todo.personal', uid: 'x', days: 30 }, 'owner'), /1 or 7 days/);
  assert.equal(calls.length, 2, 'nothing was sent for the rejected requests');
});






async function boot(extra = {}) {
  const { ha } = fakeHa(), done = [];
  const actions = createActions({ ha: Object.assign(ha, {}), audit: (e) => done.push(e) });
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'act-')), tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'a', kind: 'agent', class: 'local' } }, home: async () => ({ n: Math.random() }), actions, ...extra });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  return { call, done, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('routes: only the signed-in person; errors are clear; an action drops the cached Home', async () => {
  const t = await boot();
  assert.equal((await t.call('ag', 'POST', '/actions/todo/complete', { entity: 'todo.personal', uid: 'a' })).status, 403);
  assert.equal((await t.call('nope', 'POST', '/actions/todo/complete', { entity: 'todo.personal', uid: 'a' })).status, 401);
  const h1 = (await t.call('ui-1', 'GET', '/home')).body.n; assert.equal((await t.call('ui-1', 'GET', '/home')).body.n, h1, 'cached');
  assert.equal((await t.call('ui-1', 'POST', '/actions/todo/complete', { entity: 'todo.personal', uid: 'a' })).status, 200);
  assert.notEqual((await t.call('ui-1', 'GET', '/home')).body.n, h1, 'cache dropped after the change');
  assert.equal((await t.call('ui-1', 'POST', '/actions/todo/complete', { entity: 'todo.other', uid: 'a' })).status, 400);
  t.close();
});
