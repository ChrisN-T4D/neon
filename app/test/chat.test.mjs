import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { makeBrief, fallbackBrief } from '../core/chat/brief.mjs';
import { EventQueue, makeEmitter } from '../core/engines/runners/types.mjs';

// A scripted runner: replies "echo: <prompt>" with the thread id, records what it was started with.
function fakeRunnerFactory(log, { steerable = true, hold = false, lateEnd = false, threadless = false } = {}, rid = 'claude-code') {
  return () => ({ id: rid, klass: 'cloud', supportsSteer: steerable,
    start(opts) {
      log.push(opts); const q = new EventQueue(), emit = makeEmitter({ runnerId: rid, klass: 'cloud', session: opts.session, workspace: 'chat' });
      q.push(emit('run.started', { runner: rid, ...(!threadless ? { thread: opts.resume ?? `${rid}-thread-${log.length}` } : {}) }));
      q.push(emit('message', { role: 'assistant', text: `echo: ${opts.prompt}` }));
      let done = false; const finish = (reason) => { if (!done) { done = true; q.push(emit('run.finished', { reason })); q.end(); } };
      if (!hold) { if (lateEnd) { q.push(emit('run.finished', { reason: 'done' })); done = true; setTimeout(() => q.end(), 300); } else finish('done'); }
      return { events: q, steer: (t) => log.push({ steered: t }), cancel: () => finish('cancelled') };
    } });
}
async function boot({ now, brief, runner = {}, extra = {} } = {}) {
  const log = []; let t = now ?? Date.parse('2026-11-05T15:00:00Z');
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const dir = mkdtempSync(join(tmpdir(), 'chat-'));
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, 'ph-1': { user: 'owner', kind: 'phone', scope: 'phone' }, ag: { user: 'a', kind: 'agent', class: 'local' } },
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': fakeRunnerFactory(log, runner, 'claude-code'), codex: fakeRunnerFactory(log, runner, 'codex'), opencode: fakeRunnerFactory(log, runner, 'opencode') }, runnerInfo: [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', ok: true }, { id: 'opencode', label: 'OpenCode', klass: 'local', ok: false, reason: 'not installed' }], persona: 'PERSONA', dir, brief, now: clock.now, cwd: dir, allowedTools: ['mcp__registry'], ...extra }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const settle = () => new Promise((r) => setTimeout(r, 40));
  return { srv, call, log, clock, settle, mgr: srv.chat, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('send stores the user message and the model reply in one session, tagged with a segment', async () => {
  const t = await boot();
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'hello' })).status, 202); await t.settle();
  const tail = (await t.call('ui-1', 'GET', '/sessions/main/tail')).body;
  const types = tail.events.map((e) => e.type);
  assert.deepEqual(types, ['session.segment', 'message', 'run.started', 'message', 'run.finished']);
  assert.ok(tail.events.every((e) => e.segment === tail.events[0].segment));
  assert.equal(tail.events[3].data.text, 'echo: hello'); assert.equal(tail.lastSeq, 5);
  t.close();
});

test('the model gets persona, a time line and the read-only tool list; a second message resumes the same thread', async () => {
  const t = await boot();
  await t.call('ui-1', 'POST', '/chat/send', { text: 'one' }); await t.settle();
  t.clock.advance(5 * 60e3);
  await t.call('ui-1', 'POST', '/chat/send', { text: 'two' }); await t.settle();
  assert.match(t.log[0].systemPrompt, /^PERSONA/); assert.match(t.log[0].systemPrompt, /Thursday, November 5, 2026 at 9:00 AM/); assert.match(t.log[0].systemPrompt, /first conversation/);
  assert.deepEqual(t.log[0].allowedTools, ['mcp__registry']); assert.equal(t.log[0].persist, true); assert.equal(t.log[0].resume, undefined);
  assert.equal(t.log[1].resume, 'claude-code-thread-1'); assert.match(t.log[1].systemPrompt, /last spoke to you 5 minutes ago/);
  assert.match(t.log[1].prompt, /^\[Time: it is .*last spoke to you 5 minutes ago.*\]\n\ntwo$/s, 'resumed runs carry the fresh time line in the message');
  assert.equal(t.log[0].prompt, 'one', 'a fresh run sends the message as typed');
  t.close();
});

test('after a long idle gap a new segment starts with a brief of the last one, not its transcript', async () => {
  const brief = async (events) => ({ text: `we talked: ${events.filter((e) => e.type === 'message').length} messages`, openQuestions: ['persona name?'] });
  const t = await boot({ brief });
  await t.call('ui-1', 'POST', '/chat/send', { text: 'first' }); await t.settle();
  t.clock.advance(14 * 3600e3);
  await t.call('ui-1', 'POST', '/chat/send', { text: 'good morning' }); await t.settle();
  const evs = (await t.call('ui-1', 'GET', '/sessions/main/tail')).body.events;
  const segs = evs.filter((e) => e.type === 'session.segment').map((e) => [e.data.action, e.data.reason ?? '']);
  assert.deepEqual(segs, [['start', 'manual'], ['end', 'idle'], ['start', 'idle']]);
  const start2 = evs.filter((e) => e.type === 'session.segment').at(-1);
  assert.equal(start2.data.brief.text, 'we talked: 2 messages'); assert.equal(start2.data.gapSeconds, 14 * 3600); assert.ok(start2.data.previous);
  assert.equal(t.log[1].resume, undefined, 'fresh model session, not a resume'); assert.match(t.log[1].systemPrompt, /we talked: 2 messages/); assert.match(t.log[1].systemPrompt, /persona name\?/); assert.match(t.log[1].systemPrompt, /14 hours ago/);
  assert.notEqual(evs.at(-1).segment, evs[0].segment);
  t.close();
});

test('too many turns also ends a segment (context budget); tick() closes an idle one in the background', async () => {
  const t = await boot({ extra: { maxTurns: 2 }, brief: async () => ({ text: 'b' }) });
  for (const m of ['a', 'b', 'c']) { await t.call('ui-1', 'POST', '/chat/send', { text: m }); await t.settle(); }
  const reasons = (await t.call('ui-1', 'GET', '/sessions/main/tail')).body.events.filter((e) => e.type === 'session.segment' && e.data.action === 'end').map((e) => e.data.reason);
  assert.deepEqual(reasons, ['context_budget']);
  t.clock.advance(3 * 3600e3); await t.mgr.tick(); assert.equal(t.mgr.status.segment, null);
  t.close();
});

test('a failing brief falls back to a plain one instead of blocking the chat', async () => {
  const t = await boot({ brief: async () => { throw new Error('local model down'); } });
  await t.call('ui-1', 'POST', '/chat/send', { text: 'x' }); await t.settle(); t.clock.advance(3 * 3600e3);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'y' })).status, 202);
  t.close();
});

test('while a run is active, a new message steers it; a non-steerable runner restarts; cancel stops it', async () => {
  const t = await boot({ runner: { hold: true } });
  await t.call('ui-1', 'POST', '/chat/send', { text: 'long job' }); await t.settle();
  assert.equal(t.mgr.status.running, true);
  const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'actually do X' }); assert.equal(r.body.steered, true); assert.ok(t.log.some((l) => l.steered === 'actually do X'));
  assert.equal((await t.call('ui-1', 'POST', '/chat/cancel')).body.cancelled, true); await t.settle();
  assert.equal(t.mgr.status.running, false); t.close();
  const t2 = await boot({ runner: { hold: true, steerable: false } });
  await t2.call('ui-1', 'POST', '/chat/send', { text: 'job' }); await t2.settle();
  const restarted = await t2.call('ui-1', 'POST', '/chat/send', { text: 'more' });
  assert.equal(restarted.status, 202); assert.equal(t2.log.length, 2);
  assert.equal(t2.log[1].resume, 'claude-code-thread-1');
  t2.mgr.cancel(); await t2.settle(); t2.close();
});

test('chat is for the signed-in user only; empty and oversized messages are rejected', async () => {
  const t = await boot();
  assert.equal((await t.call('ag', 'POST', '/chat/send', { text: 'hi' })).status, 403);
  assert.equal((await t.call('nope', 'POST', '/chat/send', { text: 'hi' })).status, 401);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: '   ' })).status, 400);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'x'.repeat(8001) })).status, 413);
  t.close();
});

test('brief maker: uses the model when it answers, falls back when it does not, and records its source range', async () => {
  const events = [{ seq: 4, type: 'message', data: { role: 'user', text: 'plan the syllabus' } }, { seq: 5, type: 'message', data: { role: 'assistant', text: 'ok, three parts' } }];
  const ok = await makeBrief(events, { fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"text":"Planned the syllabus in three parts.","openQuestions":["which weeks?"]}' } }] }) }) });
  assert.equal(ok.text, 'Planned the syllabus in three parts.'); assert.deepEqual(ok.sourceRange, { from: 4, to: 5 }); assert.deepEqual(ok.openQuestions, ['which weeks?']);
  const bad = await makeBrief(events, { fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(bad.auto, true); assert.match(bad.text, /plan the syllabus/); assert.deepEqual(bad.sourceRange, { from: 4, to: 5 });
  assert.match(fallbackBrief([]).text, /No messages/);
});

test('choose the assistant per message: each CLI keeps its own thread, a CLI that missed turns is caught up, errors are clear', async () => {
  const t = await boot();
  await t.call('ui-1', 'POST', '/chat/send', { text: 'plan the week', runner: 'claude-code' }); await t.settle();
  t.clock.advance(60e3);
  await t.call('ui-1', 'POST', '/chat/send', { text: 'now check the PC', runner: 'codex' }); await t.settle();
  assert.equal(t.log[1].resume, undefined, 'codex starts its own thread'); assert.match(t.log[1].prompt, /Earlier in this conversation/); assert.match(t.log[1].prompt, /The user: plan the week/); assert.match(t.log[1].prompt, /Neon \(Claude\): echo: plan the week/); assert.match(t.log[1].prompt, /The user now says\]\nnow check the PC$/);
  t.clock.advance(60e3);
  await t.call('ui-1', 'POST', '/chat/send', { text: 'back to you', runner: 'claude-code' }); await t.settle();
  assert.equal(t.log[2].resume, 'claude-code-thread-1', 'claude resumes its own thread'); assert.match(t.log[2].prompt, /Messages you did not see/); assert.match(t.log[2].prompt, /The user: now check the PC/); assert.match(t.log[2].prompt, /Neon \(Codex\): echo:/); assert.ok(t.log[2].prompt.split('[Messages you did not see, from this conversation]\n')[1].match(/^\[event \d+\] The user: now check the PC/), 'the catch-up starts at the first message Claude missed');
  const evs = (await t.call('ui-1', 'GET', '/sessions/main/tail')).body.events;
  assert.deepEqual([...new Set(evs.filter((e) => e.type === 'message' && e.data.role === 'assistant').map((e) => e.actor.id))], ['claude-code', 'codex']);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'x', runner: 'banana' })).status, 400);
  const na = await t.call('ui-1', 'POST', '/chat/send', { text: 'x', runner: 'opencode' }); assert.equal(na.status, 409); assert.match(na.body.error, /OpenCode is not available: not installed/);
  const st = (await t.call('ui-1', 'GET', '/chat/state')).body; assert.equal(st.runners.length, 3); assert.equal(st.defaultRunner, 'claude-code');
  t.close();
});

test('while one assistant is answering, picking another stops the first and starts the second (no lock-out)', async () => {
  const t = await boot({ runner: { hold: true } });
  await t.call('ui-1', 'POST', '/chat/send', { text: 'long', runner: 'claude-code' }); await t.settle();
  const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'hey', runner: 'codex' }); assert.equal(r.status, 202, 'the switch is accepted');
  assert.equal(t.mgr.runner?.id, 'codex', 'the second assistant is the one running now');
  t.mgr.cancel(); await t.settle(); t.close();
});

test('a reply to a non-steerable engine interrupts and resumes its thread', async () => {
  const t = await boot({ runner: { hold: true, steerable: false } });
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'work on this', runner: 'codex' })).status, 202);
  await t.settle();
  const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'change direction', runner: 'codex' });
  assert.equal(r.status, 202, 'the reply is accepted while the engine is running');
  assert.equal(t.log.length, 2, 'the engine restarts for the new turn');
  assert.equal(t.log[1].resume, 'codex-thread-1', 'the new turn resumes the same engine thread');
  assert.match(t.log[1].prompt, /change direction/);
  const events = (await t.call('ui-1', 'GET', '/sessions/main/tail')).body.events;
  assert.deepEqual(events.filter((e) => e.type === 'message' && e.data.role === 'user').map((e) => e.data.text), ['work on this', 'change direction']);
  assert.ok(events.some((e) => e.type === 'run.finished' && e.data.reason === 'cancelled'));
  t.mgr.cancel(); await t.settle(); t.close();
});

test('an early correction keeps the interrupted request when no thread exists yet', async () => {
  const t = await boot({ runner: { hold: true, steerable: false, threadless: true } });
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'original task', runner: 'codex' })).status, 202);
  await t.settle();
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'new direction', runner: 'codex' })).status, 202);
  assert.equal(t.log[1].resume, undefined);
  assert.match(t.log[1].prompt, /original task/);
  assert.match(t.log[1].prompt, /new direction/);
  t.mgr.cancel(); await t.settle(); t.close();
});

test('the slot frees as soon as the run reports finished, even if the process takes a moment to exit', async () => {
  const t = await boot({ runner: { lateEnd: true } });
  await t.call('ui-1', 'POST', '/chat/send', { text: 'first' }); await t.settle();
  assert.equal(t.mgr.status.running, false, 'not running once run.finished was published');
  const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'second, right away', runner: 'codex' });
  assert.equal(r.status, 202, 'next message is accepted while the old process is still shutting down');
  await new Promise((x) => setTimeout(x, 400)); t.close();
});




test('the time line carries what the other CLIs are doing; a failing provider adds nothing and does not break the chat', async () => {
  const t = await boot({ extra: { sessions: () => 'Other coding sessions: Codex: 1 working.' } });
  await t.call('ui-1', 'POST', '/chat/send', { text: 'one' }); await t.settle();
  assert.match(t.log[0].systemPrompt, /Other coding sessions: Codex: 1 working\./); t.close();
  const u = await boot({ extra: { sessions: () => { throw new Error('boom'); } } });
  await u.call('ui-1', 'POST', '/chat/send', { text: 'one' }); await u.settle();
  assert.doesNotMatch(u.log[0].systemPrompt, /Other coding sessions/); assert.equal(u.log.length, 1); u.close();
});

test('a brief is carried into the next conversation for 30 days and dropped after that', async () => {
  const brief = async () => ({ text: 'we talked about the OLD-TOPIC', openQuestions: [] });
  for (const [days, carried] of [[29, true], [31, false]]) {
    const t = await boot({ brief });
    await t.call('ui-1', 'POST', '/chat/send', { text: 'one' }); await t.settle();
    t.clock.advance(3 * 3600e3); await t.call('ui-1', 'POST', '/chat/send', { text: 'two' }); await t.settle(); // idle close: brief written
    t.clock.advance(days * 86400e3); await t.call('ui-1', 'POST', '/chat/send', { text: 'three' }); await t.settle();
    const last = t.log.at(-1); const seen = JSON.stringify(last); t.close();
    assert.equal(/OLD-TOPIC/.test(seen), carried, `${days} days`);
  }
});

test('Neon auto routes by headroom, honors explicit engines and routes default sends', async () => {
  const t = await boot({ extra: { defaultRunner: 'auto', routing: () => ({ usage: { 'claude-code': { session: { pct: 80 } }, codex: { session: { pct: 5 } } } }) } });
  try {
    assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'hello', runner: 'auto' })).status, 202); await t.settle();
    assert.ok(t.mgr.seg.threads.codex);
    assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'hello', runner: 'claude-code' })).status, 202); await t.settle();
    assert.equal(t.mgr.seg.lastRunner, 'claude-code');
    assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'hello' })).status, 202); await t.settle();
    assert.equal(t.mgr.seg.lastRunner, 'codex');
  } finally { t.close(); }
});
test('auto keeps the active engine even when a new task would choose local', async () => {
  const t = await boot({ runner: { hold: true }, extra: { defaultRunner: 'auto', routing: () => ({ usage: { 'claude-code': { session: { pct: 80 } }, codex: { session: { pct: 5 } } } }) } });
  try {
    await t.call('ui-1', 'POST', '/chat/send', { text: 'hello' }); await t.settle();
    assert.equal(t.mgr.status.runner, 'codex');
    const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'rename these variables' });
    assert.equal(r.body.steered, true);
    assert.equal(t.mgr.status.runner, 'codex');
    t.mgr.cancel(); await t.settle();
  } finally { t.close(); }
});

test('auto routes private uploads locally and refuses cloud overrides', async () => {
  const atts = { resolve: () => [{ id: 'a', name: 'a.png', mime: 'image/png', kind: 'image', size: 1, student: true }], markSent() {}, hold: (m) => m };
  const info = [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', ok: true }, { id: 'opencode', label: 'Private', klass: 'local', ok: true }];
  const t = await boot({ extra: { defaultRunner: 'auto', attachments: atts, runnerInfo: info } });
  try {
    await t.mgr.send('describe', { attachments: ['a'] }); await t.settle();
    assert.equal(t.mgr.seg.lastRunner, 'opencode');
    await assert.rejects(t.mgr.send('describe', { runner: 'codex', attachments: ['a'] }), /only.*private/i);
  } finally { t.close(); }
  const down = await boot({ extra: { defaultRunner: 'auto', attachments: atts } });
  try {
    await assert.rejects(down.mgr.send('describe', { attachments: ['a'] }), /private engine/);
    assert.equal(down.log.length, 0);
  } finally { down.close(); }
});
