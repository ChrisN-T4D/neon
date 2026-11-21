import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createRoomOrg, DEFAULT_DIR } from '../core/gateway/roomorg.mjs';

// The wrappers run the REAL roomorg.py against a temp store (ROOMORG_DB), never the live one.
const SEED = readFileSync(join(DEFAULT_DIR, 'tests', 'example-house.json'), 'utf8'); // a made-up three-room house
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fresh(extra = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'roomorg-'));
  const ro = createRoomOrg({ db: join(tmp, 'house.db'), ...extra });
  return { tmp, ro, tool: (n) => ro.tools.find((t) => t.name === n), call: async (n, a) => JSON.parse(await ro.tools.find((t) => t.name === n).run(a)) };
}
async function seeded() { const f = fresh(); await f.ro.run('rooms-import', { stdin: SEED }); return f; }

test('the example house imports with names, floors and sizes intact', async () => {
  const seed = JSON.parse(SEED), byId = Object.fromEntries(seed.map((r) => [r.slug, r]));
  assert.equal(Object.keys(byId).length, seed.length, 'slugs are unique');
  assert.equal(byId.playroom.floor, 2); assert.match(byId.playroom.notes, /approximate/i);
  assert.equal(byId['kitchen-dining-room'].name, 'kitchen/dining room');
});

test('status lists every room, all new, and rooms-import is idempotent', async () => {
  const { ro, call } = await seeded();
  const st = await call('roomorg_status', {});
  assert.equal(st.length, 3);
  assert.ok(st.every((r) => r.state === 'new' && r.items === 0 && r.plan_room_id));
  assert.equal(st.find((r) => r.room === 'playroom (floor 2)').floor, 2);
  const again = await ro.run('rooms-import', { stdin: SEED });
  assert.deepEqual([again.added, again.updated], [0, 3]);
  assert.equal((await call('roomorg_status', { room: 'garage' })).length, 1);
  assert.deepEqual(await call('roomorg_status', { room: 'nope' }), []);
  await assert.rejects(call('roomorg_room_state', { room: 'nope', state: 'new' }), /no room named/);
});

test('resume flow: ask a question, save an answer, the next question advances; skipping and bad choices behave', async () => {
  const { call } = await seeded();
  let q = await call('roomorg_next_question', {});
  assert.equal(q.next.key, 'who_lives'); assert.equal(q.done, false);
  await call('roomorg_profile_set', { key: 'who_lives', value: 'two adults, one kid, a dog' });
  await call('roomorg_profile_set', { key: 'matters_most', value: 'skipped' });
  q = await call('roomorg_next_question', {});
  assert.equal(q.next.key, 'time_energy'); assert.deepEqual(q.skipped, ['matters_most']); assert.equal(q.answered, 1);
  for (const k of ['time_energy', 'budget_cap', 'room_order']) await call('roomorg_profile_set', { key: k, value: 'x' });
  q = await call('roomorg_next_question', {});
  assert.equal(q.next.key, 'q1_energy'); assert.ok('daily10' in q.next.choices);
  await assert.rejects(call('roomorg_profile_set', { key: 'q1_energy', value: 'sometimes' }), /must be one of/);
  await call('roomorg_profile_set', { key: 'q1_energy', value: 'weekend_hour' });
  assert.equal((await call('roomorg_next_question', {})).next.key, 'q2_piles');
  // a value that starts with a dash is a value, not an option
  await call('roomorg_profile_set', { key: 'q2_piles', value: 'dive' });
  await call('roomorg_profile_set', { key: 'budget_cap', value: '-5 dollars is not a thing' });
  assert.ok((await call('roomorg_cmd', { command: 'profile-get' })).some((r) => r.key === 'budget_cap' && r.value.startsWith('-5')));
  // room-level questions
  const rq = await call('roomorg_next_question', { room: 'garage' });
  assert.equal(rq.next.key, 'room_permanent'); assert.equal(rq.scope, 'room');
  await call('roomorg_profile_set', { key: 'room_permanent', value: 'shelves are fixed', room: 'garage' });
  assert.equal((await call('roomorg_next_question', { room: 'garage' })).next.key, 'room_spots');
});

test('room state, item add / update / confirm, lists, and the generic command whitelist', async () => {
  const { call, ro } = await seeded();
  assert.equal((await call('roomorg_room_state', { room: 'garage', state: 'photographed' })).state, 'photographed');
  await assert.rejects(call('roomorg_room_state', { room: 'garage', state: 'messy' }), /state must be one of/);
  const added = await call('roomorg_item_add', { room: 'garage', name: 'flashlight', spot: 'shelf', qty: 3, kind: 'flashlight', note: '-needs batteries' });
  await call('roomorg_item_update', { id: added.id, spot: 'bench', disposition: 'keep', qty: 4 });
  await assert.rejects(call('roomorg_item_update', { id: added.id, mobility: 'floaty' }), /mobility must be/);
  await call('roomorg_item_confirm', { id: added.id });
  const items = await ro.run('item-list', { opts: { room: 'garage' } });
  assert.deepEqual([items[0].spot, items[0].qty, items[0].disposition, items[0].confidence, items[0].note], ['bench', 4, 'keep', 'confirmed', '-needs batteries']);
  const imported = await call('roomorg_items_import', { room: 'garage', photo: '/x/p.jpg', items: [{ name: 'paint', spot: 'floor' }] });
  assert.equal(imported.added, 1);
  assert.equal((await call('roomorg_status', { room: 'garage' }))[0].items, 2);
  await call('roomorg_cmd', { command: 'room-set', args: ['garage', '--goal', 'find the tools fast'] });
  await call('roomorg_cmd', { command: 'task-add', args: ['garage', 'sort the bench', '--effort-min', '8'] });
  assert.equal((await call('roomorg_cmd', { command: 'task-list', args: ['garage'] })).sessions['10'][0].title, 'sort the bench');
  await assert.rejects(call('roomorg_cmd', { command: 'item-list' }), /runs only/);
  await assert.rejects(call('roomorg_cmd', { command: 'export', args: ['garage'] }), /runs only/);
  await assert.rejects(call('roomorg_items_import', { room: 'garage', items: [] }), /1-300/);
});

function gw(ro, asks) {
  return createGateway({ devices: { known: () => ['workspace'] }, ha: null, upstreams: {}, home: '/home/neon', asks, roomorg: ro });
}
const fakeAsks = () => { const cards = []; return { cards, checkPaused: () => null, buildApproval: async (spec) => { const ev = { id: `A${cards.length + 1}`, ...spec }; cards.push(ev); return ev; } }; };

test('through the gateway: plain tools run for everyone; export and inventory reads show a cloud engine an approval card first', async () => {
  const { ro } = await seeded();
  const asks = fakeAsks(), g = gw(ro, asks);
  const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };
  for (const n of ['roomorg_status', 'roomorg_next_question', 'roomorg_profile_set', 'roomorg_room_state', 'roomorg_item_add', 'roomorg_item_update', 'roomorg_item_confirm', 'roomorg_export', 'roomorg_photo_start', 'roomorg_photo_result']) assert.ok(g.has(n), n);
  const st = await g.call('roomorg_status', {}, cloud);
  assert.equal(JSON.parse(st.text).length, 3);
  await g.call('roomorg_item_add', { room: 'garage', name: 'radio', spot: 'shelf' }, cloud);
  // cloud: a card, no text
  const r = await g.call('roomorg_export', { room: 'garage' }, cloud);
  assert.match(r.text, /approval/); assert.ok(!r.text.includes('radio')); assert.equal(asks.cards.length, 1);
  assert.equal(g.needsApproval('roomorg_export'), true); assert.equal(g.needsApproval('roomorg_item_list'), true); assert.equal(g.needsApproval('roomorg_status'), false);
  assert.match(g.describe('roomorg_export', { room: 'garage' }).say.join(' '), /inventory of "garage"/);
  // once the owner approves, the text comes back
  assert.match(await g.executeApproved('roomorg_export', { room: 'garage' }, cloud), /radio/);
  // inventory lists are gated the same way
  assert.match((await g.call('roomorg_item_list', { room: 'garage' }, cloud)).text, /approval/); assert.equal(asks.cards.length, 2);
  // the private model reads directly
  assert.match((await g.call('roomorg_export', { room: 'garage' }, local)).text, /1 x radio/);
  assert.match((await g.call('roomorg_item_list', { where: 'radio' }, local)).text, /garage/);
  assert.equal(asks.cards.length, 2);
});

function photoFixture({ stub }) {
  const tmp = mkdtempSync(join(tmpdir(), 'roomorg-photo-')), dir = join(tmp, 'ro'); mkdirSync(join(dir, 'photos'), { recursive: true });
  writeFileSync(join(dir, 'see_photo.py'), '# not used: the stub below stands in for python\n');
  const py = join(tmp, 'fakepython.sh'); writeFileSync(py, `#!/bin/sh\n${stub}\n`); chmodSync(py, 0o755);
  writeFileSync(join(dir, 'photos', 'back-door.jpg'), 'not really a jpeg');
  writeFileSync(join(tmp, 'outside.jpg'), 'x'); symlinkSync(join(tmp, 'outside.jpg'), join(dir, 'photos', 'sneaky.jpg'));
  writeFileSync(join(dir, 'photos', 'notes.txt'), 'x');
  return { tmp, dir, ro: createRoomOrg({ dir, python: py, db: join(tmp, 'house.db') }) };
}

test('photo run: starts in the background, polls as running, then returns the draft; the hint and path reach the script untouched', async () => {
  const { ro, tmp, dir } = photoFixture({ stub: 'echo "$@" > "$(dirname "$0")/args.txt"; sleep 1; echo \'{"ok":true,"model":"deep","seconds":1,"items":[{"name":"flashlight","qty":3}],"raw":null}\'' });
  const t0 = Date.now();
  const s = await ro.photoStart({ photo: join(dir, 'photos', 'back-door.jpg'), hint: 'back door "supply" pile; $(rm -rf /)' });
  assert.ok(Date.now() - t0 < 800, 'returns at once, does not wait for the model');
  assert.match(s.job, /^photo-[a-z0-9]+$/);
  const mid = await ro.photoResult({ job: s.job });
  assert.equal(mid.status, 'running');
  let done; for (let i = 0; i < 40 && (done = await ro.photoResult({ job: s.job })).status === 'running'; i++) await sleep(150);
  assert.equal(done.status, 'done'); assert.equal(done.result.items[0].name, 'flashlight');
  assert.equal(readFileSync(join(tmp, 'args.txt'), 'utf8').trim(), `${join(dir, 'see_photo.py')} ${join(dir, 'photos', 'back-door.jpg')} --hint=back door "supply" pile; $(rm -rf /)`);
  // through the tool wrapper too
  const viaTool = ro.tools.find((x) => x.name === 'roomorg_photo_result');
  assert.equal(JSON.parse(await viaTool.run({ job: s.job })).status, 'done');
});

test('photo run: a failing model is reported as failed, not as an empty draft; bad job ids and unknown jobs are refused', async () => {
  const { ro, dir } = photoFixture({ stub: 'echo \'{"ok":false,"error":"HTTP 500"}\'; echo boom >&2; exit 1' });
  const s = await ro.photoStart({ photo: join(dir, 'photos', 'back-door.jpg') });
  let r; for (let i = 0; i < 40 && (r = await ro.photoResult({ job: s.job })).status === 'running'; i++) await sleep(100);
  assert.equal(r.status, 'failed'); assert.equal(r.exit, 1); assert.equal(r.result.error, 'HTTP 500'); assert.match(r.stderr, /boom/);
  await assert.rejects(ro.photoResult({ job: '../../etc/passwd' }), /job must be/);
  await assert.rejects(ro.photoResult({ job: 'photo-zzzzzzzz' }), /unknown photo job/);
});

test('photo run: only images inside the organizer photos folder are read (no traversal, no symlink out, no non-images)', async () => {
  const { ro, tmp, dir } = photoFixture({ stub: 'echo "{}"' });
  await assert.rejects(ro.photoStart({ photo: join(tmp, 'outside.jpg') }), /only read from/);
  await assert.rejects(ro.photoStart({ photo: join(dir, 'photos', '..', '..', 'outside.jpg') }), /only read from/);
  await assert.rejects(ro.photoStart({ photo: join(dir, 'photos', 'sneaky.jpg') }), /only read from/);
  await assert.rejects(ro.photoStart({ photo: join(dir, 'photos', 'notes.txt') }), /image file/);
  await assert.rejects(ro.photoStart({ photo: join(dir, 'photos', 'missing.jpg') }), /no such photo/);
  await assert.rejects(ro.photoStart({ photo: 'photos/back-door.jpg' }), /absolute path/);
  await assert.rejects(ro.photoStart({ photo: '/etc/passwd' }), /only read from|image file/);
});

test('roomorg.py own unit tests still pass (the engine, including next-question and rooms-import)', () => {
  const out = execFileSync('python3', [join(DEFAULT_DIR, 'test_roomorg.py')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
  assert.equal(out, ''); // unittest writes its summary to stderr; a failure throws
});
