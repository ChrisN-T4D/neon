import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { createChatPickStore, savedRunner } from '../core/chat/chat-pick.mjs';
import { EventQueue, makeEmitter } from '../core/engines/runners/types.mjs';

// The chat picker's value lives on the server, per user, so every device (desktop, phone app, PC) shows and sends the same one.

const runnerFactory = (log, rid) => () => ({ id: rid, klass: rid === 'opencode' ? 'local' : 'cloud', supportsSteer: true,
  start(opts) {
    log.push(rid); const q = new EventQueue(), emit = makeEmitter({ runnerId: rid, klass: 'cloud', session: opts.session, workspace: 'chat' });
    q.push(emit('run.started', { runner: rid, thread: `${rid}-t` })); q.push(emit('message', { role: 'assistant', text: `from ${rid}` })); q.push(emit('run.finished', { reason: 'done' })); q.end();
    return { events: q, steer: () => {}, cancel: () => {} };
  } });

async function boot() {
  const log = [], dir = mkdtempSync(join(tmpdir(), 'pick-'));
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, 'ui-2': { user: 'someone', kind: 'ui' }, 'ph-1': { user: 'owner', kind: 'phone', scope: 'phone' }, ag: { user: 'a', kind: 'agent', class: 'local' } },
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': runnerFactory(log, 'claude-code'), codex: runnerFactory(log, 'codex'), opencode: runnerFactory(log, 'opencode') },
      runnerInfo: [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', ok: true }, { id: 'opencode', label: 'OpenCode', klass: 'local', ok: false, reason: 'not installed' }], persona: 'PERSONA', dir, cwd: dir }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const ask = (text) => fetch(base + '/phone/ask', { method: 'POST', headers: { authorization: 'Bearer ph-1', 'content-type': 'application/json' }, body: JSON.stringify({ text }) }).then((r) => r.text());
  return { dir, log, call, ask, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('a pick saved from one device is what every other device reads, per user, and survives a restart', async () => {
  const t = await boot();
  assert.equal((await t.call('ui-1', 'GET', '/chat/pick')).body.pick, null, 'nothing shared yet');
  assert.equal((await t.call('ui-1', 'GET', '/chat/state')).body.pick, null);
  const put = await t.call('ui-1', 'PUT', '/chat/pick', { runner: 'claude-code', explicit: true });
  assert.equal(put.status, 200); assert.equal(put.body.pick.runner, 'claude-code'); assert.equal(put.body.pick.explicit, true);
  // "another device" is just another request from the same user: the state a chat loads with carries the pick
  const st = (await t.call('ui-1', 'GET', '/chat/state')).body; assert.equal(st.pick.runner, 'claude-code'); assert.equal(st.pick.explicit, true); assert.ok(st.runners, 'the usual state is still there');
  assert.equal((await t.call('ui-2', 'GET', '/chat/pick')).body.pick, null, 'another user has their own pick');
  // back to plain Neon: explicit cannot ride along with auto
  assert.deepEqual((({ runner, explicit }) => ({ runner, explicit }))((await t.call('ui-1', 'PUT', '/chat/pick', { runner: 'auto', explicit: true })).body.pick), { runner: 'auto', explicit: false });
  // "Neon · Private": the local engine id without explicit
  assert.equal((await t.call('ui-1', 'PUT', '/chat/pick', { runner: 'opencode', explicit: false })).body.pick.explicit, false);
  assert.equal(statSync(join(t.dir, 'chat-pick.json')).mode & 0o777, 0o600);
  assert.equal(createChatPickStore({ file: join(t.dir, 'chat-pick.json') }).get('owner').runner, 'opencode', 'a fresh store (a restart) reads the same pick');
  t.close();
});

test('a pick naming an engine this Neon does not have, or a malformed one, is refused and changes nothing', async () => {
  const t = await boot();
  await t.call('ui-1', 'PUT', '/chat/pick', { runner: 'codex', explicit: true });
  for (const body of [{ runner: 'banana', explicit: true }, { runner: '../x' }, { runner: 5 }, {}, { runner: 'A'.repeat(60) }]) assert.equal((await t.call('ui-1', 'PUT', '/chat/pick', body)).status, 400, JSON.stringify(body));
  assert.equal((await t.call('ui-1', 'GET', '/chat/pick')).body.pick.runner, 'codex');
  assert.equal((await t.call('ag', 'GET', '/chat/pick')).status, 403, 'an agent token cannot read or set it');
  assert.equal((await t.call('ag', 'PUT', '/chat/pick', { runner: 'auto' })).status, 403);
  assert.doesNotThrow(() => JSON.parse(readFileSync(join(t.dir, 'chat-pick.json'), 'utf8')));
  t.close();
});

test("the phone's talk sheet answers with the saved pick, and falls back to the default when that engine is down", async () => {
  const t = await boot();
  await t.ask('first'); assert.equal(t.log.at(-1), 'claude-code', 'nothing saved: the chat default');
  await t.call('ui-1', 'PUT', '/chat/pick', { runner: 'codex', explicit: true });
  const out = await t.ask('hello'); assert.match(out, /from codex/); assert.equal(t.log.at(-1), 'codex', 'Codex picked on the desktop answers the phone');
  await t.call('ui-1', 'PUT', '/chat/pick', { runner: 'opencode', explicit: true }); // saved, but not available right now
  await t.ask('again'); assert.equal(t.log.at(-1), 'claude-code', 'an unavailable pick never turns a spoken question into an error');
  t.close();
});

test('savedRunner: auto, a usable engine, or undefined', () => {
  const store = { get: (u) => ({ a: { runner: 'auto' }, b: { runner: 'codex' }, c: { runner: 'gone' }, d: { runner: 'opencode' } })[u] ?? null };
  const info = [{ id: 'codex', ok: true }, { id: 'opencode', ok: false }];
  assert.equal(savedRunner(store, 'a', info), 'auto'); assert.equal(savedRunner(store, 'b', info), 'codex');
  assert.equal(savedRunner(store, 'c', info), undefined); assert.equal(savedRunner(store, 'd', info), undefined); assert.equal(savedRunner(store, 'z', info), undefined); assert.equal(savedRunner(null, 'a', info), undefined);
});
