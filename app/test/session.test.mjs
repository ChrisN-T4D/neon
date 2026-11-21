import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';

const TOK = { 'ui-desktop': { user: 'owner', kind: 'ui' }, 'ui-phone': { user: 'owner', kind: 'ui' }, 'ag-cloud': { user: 'claude', kind: 'agent', class: 'cloud' }, 'ag-local': { user: 'opencode', kind: 'agent', class: 'local' } };
async function boot() {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'sess-')), tokens: TOK });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  return { srv, base, call, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const ev = (over = {}) => ({ v: 1, id: `e${Math.random()}`, at: new Date().toISOString(), type: 'message', actor: { kind: 'agent', id: 'claude', class: 'cloud' }, dataClass: 'normal', data: { role: 'assistant', text: 'hi' }, ...over });
// minimal SSE reader
async function sse(base, tok, path, headers = {}) {
  const ac = new AbortController(); const got = [];
  const r = await fetch(base + path, { headers: { authorization: `Bearer ${tok}`, ...headers }, signal: ac.signal });
  (async () => { try { let buf = ''; for await (const c of r.body) { buf += new TextDecoder().decode(c); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const d = blk.split('\n').find((l) => l.startsWith('data: ')); if (d) got.push(JSON.parse(d.slice(6))); } } } catch {} })();
  return { got, stop: () => ac.abort() };
}
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test('two devices of one user agree on unread after reading on one (the the other client failure test)', async () => {
  const t = await boot();
  const desk = await sse(t.base, 'ui-desktop', '/sessions/s1/stream'), phone = await sse(t.base, 'ui-phone', '/sessions/s1/stream');
  for (let i = 0; i < 3; i++) await t.call('ag-cloud', 'POST', '/sessions/s1/events', ev());
  await tick();
  assert.equal(desk.got.length, 3); assert.equal(phone.got.length, 3);
  const before = (tok) => t.call(tok, 'GET', '/sessions').then((r) => r.body[0].unread);
  assert.equal(await before('ui-desktop'), 3); assert.equal(await before('ui-phone'), 3);
  const r = await t.call('ui-desktop', 'POST', '/sessions/s1/read', { upTo: 3 });
  assert.equal(r.body.unread, 0);
  await tick();
  assert.equal(await before('ui-phone'), 0, 'phone sees 0 without doing anything');
  assert.ok(phone.got.some((e) => e.type === 'read.cursor'), 'phone is told live');
  await t.call('ag-cloud', 'POST', '/sessions/s1/events', ev());
  assert.equal(await before('ui-phone'), 1); assert.equal(await before('ui-desktop'), 1);
  desk.stop(); phone.stop(); t.close();
});

test('a reconnecting client replays only what it missed (Last-Event-ID)', async () => {
  const t = await boot();
  for (let i = 0; i < 4; i++) await t.call('ag-cloud', 'POST', '/sessions/s2/events', ev());
  const c = await sse(t.base, 'ui-phone', '/sessions/s2/stream', { 'last-event-id': '2' });
  await tick(); assert.deepEqual(c.got.map((e) => e.seq), [3, 4]);
  c.stop(); t.close();
});

test('thought.delta is a valid event, streams live to every screen, and is left out of the replay tail (the finished thought.summary stays)', async () => {
  const t = await boot();
  const live = await sse(t.base, 'ui-desktop', '/sessions/s-think/stream');
  const post = (type, data) => t.call('ag-cloud', 'POST', '/sessions/s-think/events', ev({ type, data }));
  assert.equal((await post('thought.delta', { thoughtId: 'm1:0', text: 'Checking ' })).status, 201);
  assert.equal((await post('thought.delta', { thoughtId: 'm1:0', text: 'the registry.' })).status, 201);
  assert.equal((await post('thought.summary', { summary: 'Checking the registry.' })).status, 201);
  assert.equal((await post('thought.delta', { thoughtId: 'm1:0' })).status, 400, 'a delta needs text');
  await tick();
  assert.deepEqual(live.got.map((e) => e.type), ['thought.delta', 'thought.delta', 'thought.summary'], 'delivered as it happens');
  const tail = (await t.call('ui-desktop', 'GET', '/sessions/s-think/tail?n=50')).body.events;
  assert.deepEqual(tail.map((e) => e.type), ['thought.summary'], 'replay draws only the finished thought');
  live.stop(); t.close();
});

test('student-data wall: cloud agents cannot post or see student events; local agents and the user can', async () => {
  const t = await boot();
  const stu = ev({ dataClass: 'student', actor: { kind: 'agent', id: 'opencode', class: 'local' } });
  assert.equal((await t.call('ag-cloud', 'POST', '/sessions/s3/events', ev({ dataClass: 'student' }))).status, 403);
  assert.equal((await t.call('ag-local', 'POST', '/sessions/s3/events', stu)).status, 201);
  const cloudView = await sse(t.base, 'ag-cloud', '/sessions/s3/stream'), ownerView = await sse(t.base, 'ui-desktop', '/sessions/s3/stream');
  await tick(); assert.equal(cloudView.got.length, 0); assert.equal(ownerView.got.length, 1);
  assert.equal((await t.call('ag-cloud', 'GET', '/sessions')).body[0].unread, 0);
  assert.equal((await t.call('ui-desktop', 'GET', '/sessions')).body[0].unread, 1);
  cloudView.stop(); ownerView.stop(); t.close();
});

test('auth and validation', async () => {
  const t = await boot();
  assert.equal((await t.call('nope', 'GET', '/sessions')).status, 401);
  assert.equal((await t.call('ag-cloud', 'POST', '/sessions/s4/events', { v: 1, type: 'message' })).status, 400);
  assert.equal((await t.call('ag-cloud', 'POST', '/sessions/s4/events', ev({ actor: { kind: 'agent', id: 'x', class: 'local' } }))).status, 403, 'actor class must match the token');
  assert.equal((await t.call('ui-desktop', 'POST', '/sessions/s4/events', ev())).status, 403, 'ui tokens post user events only');
  t.close();
});

test('read cursor never moves backwards or past the end', async () => {
  const t = await boot();
  await t.call('ag-cloud', 'POST', '/sessions/s5/events', ev()); await t.call('ag-cloud', 'POST', '/sessions/s5/events', ev());
  assert.equal((await t.call('ui-desktop', 'POST', '/sessions/s5/read', { upTo: 99 })).body.cursor, 2);
  assert.equal((await t.call('ui-desktop', 'POST', '/sessions/s5/read', { upTo: 1 })).body.cursor, 2);
  t.close();
});

// ---- M2 + M3 together: runner -> pipe -> session service -> two devices
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { ClaudeRunner } from '../core/engines/runners/claude.mjs';
import { pipeRun } from '../core/server/pipe.mjs';

test('a Claude Code run flows through the session service to two devices with matching unread', async () => {
  const t = await boot();
  const lines = readFileSync(new URL('./fixtures/claude-registry-run.jsonl', import.meta.url), 'utf8').trim().split('\n');
  const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
  const phone = await sse(t.base, 'ui-phone', '/sessions/run1/stream');
  const run = new ClaudeRunner().start({ prompt: 'x', session: 'run1', workspace: 'chat', spawnImpl: () => child });
  const done = pipeRun(run, { base: t.base, token: 'ag-cloud', session: 'run1' });
  for (const l of lines) child.stdout.write(l + '\n');
  const n = await done; await tick();
  assert.ok(n >= 4);
  assert.equal(phone.got[0].type, 'run.started'); assert.equal(phone.got.at(-1).type, 'run.finished');
  const u = (tok) => t.call(tok, 'GET', '/sessions').then((r) => r.body[0].unread);
  assert.equal(await u('ui-desktop'), await u('ui-phone'));
  assert.ok((await u('ui-desktop')) >= 1);
  phone.stop(); t.close();
});

test('/home: signed-in user only, cached, fresh=1 bypasses the cache', async () => {
  let n = 0;
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'sess-')), tokens: TOK, home: async () => ({ n: ++n }), homeTtlMs: 60000 });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (tok, path = '/home') => fetch(base + path, { headers: { authorization: `Bearer ${tok}` } }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await get('ui-desktop')).body.n, 1); assert.equal((await get('ui-phone')).body.n, 1, 'cached');
  assert.equal((await get('ui-desktop', '/home?fresh=1')).body.n, 2);
  assert.equal((await get('ag-local')).status, 403, 'even local agents cannot read Home');
  assert.equal((await get('nope')).status, 401);
  srv.closeAllConnections(); srv.close();
});
