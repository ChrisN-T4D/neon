import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeAssistant, loadHaConfig } from '../core/home/ha.mjs';

const NOW = new Date('2026-11-05T15:00:00Z');
function fake(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.authorization });
    const key = Object.keys(routes).find((k) => url.includes(k));
    const v = key ? routes[key] : { status: 404 };
    return { ok: (v.status ?? 200) < 400, status: v.status ?? 200, text: async () => (v.body === undefined ? '' : JSON.stringify(v.body)) };
  };
  return { fetchImpl, calls };
}
const mk = (routes, extra = {}) => { const f = fake(routes); return { ha: new HomeAssistant({ base: 'http://ha', token: 'SECRET', fetchImpl: f.fetchImpl, todos: ['todo.a'], calendars: ['calendar.c'], ...extra }), calls: f.calls }; };

test('upcoming merges todos and events, soonest first, undated last, flags overdue', async () => {
  const { ha } = mk({
    'todo/get_items': { body: { service_response: { 'todo.a': { items: [
      { summary: 'Undated thing', uid: '1' }, { summary: 'Overdue', uid: '2', due: '2026-11-05T09:00:00Z' }, { summary: 'Friday', uid: '3', due: '2026-11-06' }] } } } },
    'calendars/calendar.c': { body: [{ summary: 'Committee mtg', start: { dateTime: '2026-11-05T20:00:00Z' } }, { summary: 'Birthday', start: { date: '2026-11-07' } }] },
  });
  const r = await ha.upcoming({ now: NOW });
  assert.deepEqual(r.items.map((i) => i.title), ['Overdue', 'Committee mtg', 'Friday', 'Birthday', 'Undated thing']);
  assert.equal(r.overdue, 1); assert.deepEqual(r.problems, []);
  assert.equal(r.items.find((i) => i.title === 'Friday').allDay, true);
});

test('a failing source is reported, others still return', async () => {
  const { ha } = mk({ 'todo/get_items': { status: 500 }, 'calendars/calendar.c': { body: [{ summary: 'X', start: { date: '2026-11-06' } }] } });
  const r = await ha.upcoming({ now: NOW });
  assert.equal(r.items.length, 1); assert.match(r.problems[0], /todo\.a.*500/);
});

test('writes need an actor, are audited before sending, and never leak the token', async () => {
  const audit = []; const { ha, calls } = mk({ 'todo/add_item': { body: [] }, 'todo/update_item': { body: [] }, 'calendar/create_event': { body: [] } }, { audit: (e) => audit.push({ ...e, sentSoFar: calls.length }) });
  await assert.rejects(() => ha.todoAdd('', 'todo.a', 'x'), /named actor/);
  assert.equal(calls.length, 0);
  await ha.todoAdd('claude-code', 'todo.a', 'Write syllabus', { dueDate: '2026-11-10' });
  await ha.todoComplete('owner', 'todo.a', 'Write syllabus');
  await ha.calendarCreate('neon', 'calendar.c', { summary: 'Grade batch', start: '2026-11-06T10:00:00', end: '2026-11-06T11:00:00' });
  assert.deepEqual(audit.map((a) => a.op), ['todo.add_item', 'todo.complete', 'calendar.create_event']);
  assert.ok(audit.every((a, i) => a.sentSoFar === i), 'audit happens before each request is sent');
  assert.equal(calls[0].body.due_date, '2026-11-10'); assert.equal(calls[1].body.status, 'completed');
  assert.ok(!JSON.stringify(audit).includes('SECRET')); assert.equal(calls[0].auth, 'Bearer SECRET');
});

test('loadHaConfig: null when the add-on is off or has no address; the token is read from the store on every request', () => {
  const store = { get: (n) => (n === 'homeassistant' ? 'abc' : null) };
  assert.equal(loadHaConfig({ config: { addons: { homeAssistant: false }, homeAssistant: { url: 'http://x:8123' } }, tokenStore: store }), null);
  assert.equal(loadHaConfig({ config: { addons: { homeAssistant: true }, homeAssistant: { url: '' } }, tokenStore: store }), null);
  const c = loadHaConfig({ config: { addons: { homeAssistant: true }, homeAssistant: { url: 'http://x:8123/', todoLists: ['todo.a'], calendars: [] } }, tokenStore: store });
  assert.equal(c.base, 'http://x:8123'); assert.equal(c.token(), 'abc'); assert.deepEqual(c.todos, ['todo.a']);
});

test('LIVE read-only smoke (set RUN_LIVE=1): counts only, no writes', { skip: !process.env.RUN_LIVE }, async () => {
  const ha = new HomeAssistant({ base: process.env.HA_BASE, token: process.env.HA_TOKEN }); // RUN_LIVE=1 HA_BASE=... HA_TOKEN=...
  const r = await ha.upcoming({ days: 7 });
  assert.deepEqual(r.problems, []);
  console.log(`# live: ${r.items.length} upcoming (${r.items.filter((i) => i.kind === 'todo').length} todos, ${r.items.filter((i) => i.kind === 'event').length} events), ${r.overdue} overdue`);
});
