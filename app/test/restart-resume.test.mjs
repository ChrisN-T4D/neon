import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { BoardNotices, noticeRunner, restartNotices, starterFromAudit } from '../core/chat/board-notices.mjs';
import { EventQueue, makeEmitter } from '../core/engines/runners/types.mjs';

// A runner that records its starts. hold: the run stays open (as if the engine were mid-task) until cancelled; tool: it makes one tool call first.
function runner(log, rid, { hold = false, tool = false } = {}) {
  return () => ({ id: rid, klass: 'cloud', supportsSteer: true,
    start(opts) {
      log.push({ rid, ...opts }); const q = new EventQueue(), emit = makeEmitter({ runnerId: rid, klass: 'cloud', session: opts.session, workspace: 'chat' });
      q.push(emit('run.started', { runner: rid, thread: opts.resume ?? `${rid}-thread` }));
      if (tool) { q.push(emit('tool.call', { tool: 'mcp__shell__run_command', phase: 'start' })); q.push(emit('message', { role: 'assistant', text: 'Building the image now.' })); }
      let done = false; const finish = (reason) => { if (!done) { done = true; q.push(emit('run.finished', { reason })); q.end(); } };
      if (!hold) { q.push(emit('message', { role: 'assistant', text: `echo: ${opts.prompt.slice(0, 40)}` })); finish('done'); }
      return { events: q, steer: () => true, cancel: () => finish('cancelled') };
    } });
}
const info = [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', ok: true }, { id: 'opencode', label: 'OpenCode', klass: 'local', ok: false, reason: 'down' }];
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
function boot(dir, log, opts = {}, extra = {}) {
  const srv = createSessionServer({ dir, restartDelayMs: 0, tokens: { ui: { user: 'owner', kind: 'ui' }, hook: { user: 'board', kind: 'agent', class: 'cloud', scope: 'board-hook' } }, ...extra,
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': runner(log, 'claude-code', opts), codex: runner(log, 'codex', opts), opencode: runner(log, 'opencode', opts) }, runnerInfo: info, defaultRunner: 'auto', routing: () => ({}), persona: 'P', dir, cwd: dir }) });
  return srv;
}
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const stop = (srv) => { srv.closeAllConnections?.(); srv.close(); };
const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await settle(50); } return false; };

test('a turn cut off by a restart is resumed: the same engine is told it was restarted, where it was, and to continue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'restart-')); const log1 = [];
  const a = boot(dir, log1, { hold: true, tool: true }); await listen(a);
  await a.chat.send('Deploy the new image and check it', { runner: 'codex' }); await settle();
  assert.equal(JSON.parse(readFileSync(join(dir, 'chat-state.json'), 'utf8')).active?.runner, 'codex', 'the turn in progress is on disk');
  stop(a); // the process dies here: the run never reports an end

  const log2 = []; const b = boot(dir, log2); await listen(b);
  assert.equal(await waitFor(() => log2.length === 1), true, 'one new turn after the restart');
  assert.equal(log2[0].rid, 'codex', 'the engine that was working, not the default');
  assert.match(log2[0].prompt, /\[Neon restarted\]/);
  assert.match(log2[0].prompt, /answering: "Deploy the new image and check it"/);
  assert.match(log2[0].prompt, /1 tool call; the last was mcp__shell__run_command \(no result recorded\)/);
  assert.match(log2[0].prompt, /The last thing you said: "Building the image now\."/);
  assert.match(log2[0].prompt, /continue and finish the task/);
  assert.equal(log2[0].resume, 'codex-thread', 'its own session is resumed');
  await settle();
  const st = JSON.parse(readFileSync(join(dir, 'chat-state.json'), 'utf8'));
  assert.equal(st.active, undefined); assert.equal(st.interrupted, undefined);
  stop(b);
  const log3 = []; const c = boot(dir, log3); await listen(c); await settle(300);
  assert.equal(log3.length, 0, 'a restart while idle sends nothing'); stop(c);
});

test('a turn that ended normally is not resumed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'restart-')); const log1 = [];
  const a = boot(dir, log1); await listen(a);
  await a.chat.send('hello', { runner: 'claude-code' }); await settle(); stop(a);
  const log2 = []; const b = boot(dir, log2); await listen(b); await settle(300);
  assert.equal(log2.length, 0); stop(b);
});

test('the user speaking first after a restart replaces the resume note', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'restart-')); const log1 = [];
  const a = boot(dir, log1, { hold: true }); await listen(a);
  await a.chat.send('long job', { runner: 'claude-code' }); await settle(); stop(a);
  const log2 = []; const b = createSessionServer({ dir, restartDelayMs: 500, tokens: {},
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': runner(log2, 'claude-code') }, runnerInfo: info.slice(0, 1), defaultRunner: 'claude-code', persona: 'P', dir, cwd: dir }) });
  await listen(b);
  await b.chat.send('actually, stop that and tell me the time'); await settle(800);
  assert.equal(log2.length, 1, 'only the user\'s own message ran'); assert.doesNotMatch(log2[0].prompt, /Neon restarted/);
  stop(b);
});

test('an approved action cut off by the restart is reported to the engine that asked for it', () => {
  const [n] = restartNotices({ actions: [{ session: 'main', runner: 'claude-code', followUp: 'Neon went down while it was carrying out the action the user had approved ("Restart Neon")' }], now: 5e12, delayMs: 0 });
  assert.equal(n.runner, 'claude-code'); assert.equal(n.kind, 'restart');
  assert.match(n.text, /^\[Neon restarted\].*carrying out the action the user had approved \("Restart Neon"\)/);
  assert.deepEqual(restartNotices({ actions: [{ session: 'main', runner: 'codex', followUp: null }] }), [], 'an action nobody waits on needs no note');
  assert.equal(restartNotices({ interrupted: { runner: 'codex', at: 1, dataClass: 'private', userSeq: 7 } })[0].text.includes('answering:'), false, 'a private turn is pointed to, never quoted');
});

test('a Board notice goes to the engine that started the card, else the one the chat used last; never to one that is down', () => {
  const runners = info;
  assert.equal(noticeRunner({ starter: 'codex', lastRunner: 'claude-code', runners }), 'codex');
  assert.equal(noticeRunner({ starter: null, lastRunner: 'claude-code', runners }), 'claude-code');
  assert.equal(noticeRunner({ starter: 'opencode', lastRunner: 'codex', runners }), 'codex', 'the starter is down: the last used');
  assert.equal(noticeRunner({ runners }), undefined, 'nothing known: Neon\'s default');

  const dir = mkdtempSync(join(tmpdir(), 'audit-')), file = join(dir, 'audit.jsonl');
  writeFileSync(file, [
    { at: 'x', caller: 'codex/cloud', tool: 'board_start_card', summary: JSON.stringify({ card: '1f28efd1' }), outcome: 'routed:claude:orchestrator' },
    { at: 'x', tool: 'board_start_card', card: '1f28efd1-aaaa-bbbb-cccc-111122223333', runner: 'claude' }, // the gate's own record has no caller
    { at: 'x', caller: 'claude/cloud', tool: 'board_start_card', summary: JSON.stringify({ card: '99999999' }), outcome: 'refused' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  assert.equal(starterFromAudit(file, '1f28efd1-aaaa-bbbb-cccc-111122223333'), 'codex', 'the engine that called start, not the card\'s agent');
  assert.equal(starterFromAudit(file, '99999999-0000'), null, 'a refused start started nothing');
  assert.equal(starterFromAudit(join(dir, 'none.jsonl'), '1f28efd1'), null);
});

test('the Board hook reports to the engine that started the card', async (tt) => {
  const dir = mkdtempSync(join(tmpdir(), 'hook-')); const log = [];
  writeFileSync(join(dir, 'audit.jsonl'), JSON.stringify({ caller: 'codex/cloud', tool: 'board_start_card', summary: '{"card":"1f28efd1"}', outcome: 'routed:codex:explicit pick' }) + '\n');
  const srv = boot(dir, log); const base = await listen(srv); tt.after(() => stop(srv));
  await srv.chat.send('hi', { runner: 'claude-code' }); await settle(); // Claude answered last
  const r = await fetch(`${base}/hooks/board`, { method: 'POST', headers: { authorization: 'Bearer hook', 'content-type': 'application/json' }, body: JSON.stringify({ event: 'review', title: 'Fix it', project: 'p', url: 'https://b/projects/p/tasks/1f28efd1-aaaa-bbbb-cccc-111122223333' }) });
  assert.equal(r.status, 202);
  assert.equal(await waitFor(() => log.length === 2), true);
  assert.equal(log[1].rid, 'codex'); assert.match(log[1].prompt, /\[The user now says\]\n\[Board notification\] review: card "Fix it"/);
  const r2 = await fetch(`${base}/hooks/board`, { method: 'POST', headers: { authorization: 'Bearer hook', 'content-type': 'application/json' }, body: JSON.stringify({ event: 'review', title: 'Other', project: 'p', url: 'https://b/projects/p/tasks/abcdef12-0000' }) });
  assert.equal(r2.status, 202); assert.equal(await waitFor(() => log.length === 3), true);
  assert.equal(log[2].rid, 'codex', 'a card started on the Board itself goes to the engine the chat used last');
});

test('restart notes go first and wait for their start time; a stale one is dropped unsent', async () => {
  const t = { now: 1000, sent: [], drops: [] };
  const q = new BoardNotices({ file: null, now: () => t.now, send: async (x, n) => { t.sent.push(n.kind); }, stale: (n) => n.kind === 'restart' && t.spoke, onDrop: (n, why) => t.drops.push(why) });
  q.push({ event: 'review', title: 'A', url: 'https://b/projects/p/tasks/abcdef12-1111' });
  await q.drain(); assert.deepEqual(t.sent, ['board']);
  t.sent = []; q.pushFirst({ key: 'k', kind: 'restart', text: 'x', runner: 'codex', at: t.now, nextAt: t.now + 1000 }); q.push({ event: 'review', title: 'B', url: 'https://b/projects/p/tasks/abcdef12-2222' });
  await q.drain(); assert.deepEqual(t.sent, [], 'nothing jumps the restart note');
  t.now += 1000; await q.drain(); assert.deepEqual(t.sent, ['restart', 'board']);
  t.spoke = true; q.pushFirst({ key: 'k2', kind: 'restart', text: 'y', at: t.now }); await q.drain();
  assert.deepEqual(t.drops, ['no longer needed']);
});
