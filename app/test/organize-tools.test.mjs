// nc_organize (Nextcloud folders, moves, copies, deletes) and calendar_add: both wait for the owner's card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';

const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };

function boot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'organize-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const did = [], events = [];
  const nextcloud = { normalizePath: (p) => { if (!p.startsWith('/') || p.split('/').includes('..') || p === '/') throw new Error('bad path'); return p; }, exists: async () => true, organize: async (...a) => { did.push(a); }, ls: async () => '', cat: async () => '' };
  const ha = { todos: [], calendars: ['calendar.work'], reminders: null, calendarCreate: async (...a) => { events.push(a); } };
  let gw;
  const asks = new Asks({ dir, executor: createExecutor({ actions: {}, ha: { todos: [] }, extra: { gateway_call: { followUp: true, check: (a) => a, say: (o) => gw.describe(o.tool, o.args).say, alt: (o) => gw.describe(o.tool, o.args).alt, run: (o, _w, opts) => gw.executeApproved(o.tool, o.args, o.caller, opts) } } }) });
  gw = createGateway({ devices: { known: () => ['host'] }, ha, upstreams: {}, asks, home: '/home/owner', nextcloud });
  const approve = async (r) => { const done = await asks.answer(r.ev.data.askId, { choice: 'Approve' }, 'owner'); asks.release('claude'); asks.release('opencode'); return done.event.data; };
  return { gw, asks, did, events, approve };
}

test('a move waits for the card, without the removed private-folder warning', async (t) => {
  const s = boot(t);
  const r = await s.gw.call('nc_organize', { action: 'move', path: '/Private/textbook.pdf', to: '/Documents/textbook.pdf' }, cloud);
  assert.equal(r.ev.data.details.some((d) => /OUT OF A PRIVATE FOLDER/.test(d)), false, JSON.stringify(r.ev.data.details));
  assert.deepEqual(r.ev.data.options, ['Approve', 'Deny']);
  assert.equal(s.did.length, 0);
  assert.equal((await s.approve(r)).outcome, 'done');
  assert.deepEqual(s.did, [['move', '/Private/textbook.pdf', '/Documents/textbook.pdf']]);
});

test('a delete inside a private folder is a card for a cloud assistant too (there is no separate grading wall)', async (t) => {
  const s = boot(t);
  const r = await s.gw.call('nc_organize', { action: 'delete', path: '/Private/Grading/marks.csv' }, cloud);
  assert.ok(r.ev, 'the user decides on a card; nothing is deleted before the tap'); assert.equal(s.did.length, 0);
  const l = await s.gw.call('nc_organize', { action: 'delete', path: '/Private/Grading/marks.csv' }, local);
  assert.ok(l.ev);
});

test('paths with dot segments are refused', async (t) => {
  const s = boot(t);
  await assert.rejects(s.gw.call('nc_organize', { action: 'copy', path: '/Documents/a', to: '/Documents/../Private/a' }, cloud), /to:/);
});

test('calendar_add puts the event on the card, then on the calendar', async (t) => {
  const s = boot(t);
  const r = await s.gw.call('calendar_add', { title: 'IRB submission', start: '2027-01-15 09:30' }, cloud);
  assert.equal(s.events.length, 0);
  assert.equal((await s.approve(r)).outcome, 'done');
  assert.deepEqual(s.events[0].slice(1), ['calendar.work', { summary: 'IRB submission', start: '2027-01-15T09:30', end: '2027-01-15T10:30:00', description: undefined }]);
  const d = await s.gw.call('calendar_add', { title: 'Holiday', start: '2027-01-31' }, cloud);
  await s.approve(d);
  assert.equal(s.events[1][2].end, '2027-02-01');
  await assert.rejects(s.gw.call('calendar_add', { title: 'x', start: '2027-01-15 09:30', end: '2027-01-15 09:00' }, cloud), /after start/);
});
