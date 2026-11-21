import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopChild } from '../core/engines/runners/stop.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { isStudentPath, looksStudent } from '../core/policy/policy.mjs';

test('stopChild ends a process that ignores SIGTERM, and reports it', async () => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout.once('data', r));
  const closed = new Promise((r) => child.once('close', (code, sig) => r(sig)));
  let forced = false;
  stopChild(child, { graceMs: 100, forcedAfterMs: 2000, onForced: () => { forced = true; } });
  assert.equal(await closed, 'SIGKILL', 'SIGTERM was ignored, so it was escalated to SIGKILL');
  assert.equal(forced, false, 'a normal close within the window does not need the forced report');
});

// A fake engine whose run says nothing until it is cancelled.
function hanging(id, klass = 'cloud') {
  const stops = [];
  const factory = () => ({ id, klass, supportsSteer: true, start: () => {
    let end; const done = new Promise((r) => { end = r; });
    return { id: 'r', steer() {}, cancel() { stops.push(id); end(); },
      events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: id, thread: 't' } }; await done; yield { v: 1, type: 'run.finished', data: { reason: 'cancelled' } }; })() };
  } });
  return { factory, stops };
}
function mk(extra = {}) {
  const log = []; let seq = 0;
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const a = hanging('a'), b = hanging('b');
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { a: a.factory, b: b.factory }, defaultRunner: 'a', persona: 'p', dir: mkdtempSync(join(tmpdir(), 'stuck-')), cwd: '/tmp', brief: async () => ({ text: 'brief', openQuestions: [] }), ...extra });
  return { mgr, log, a, b };
}
const until = async (f, ms = 3000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 10)); };

test('picking another assistant while a run hangs stops that run and starts the new one (no 409 lock-out)', async () => {
  const { mgr, a, b } = mk();
  await mgr.send('first', { runner: 'a' }); assert.ok(mgr.run);
  await mgr.send('second', { runner: 'b' });
  assert.deepEqual(a.stops, ['a'], 'the old run was stopped');
  assert.equal(mgr.runner?.id, 'b', 'the new assistant is running');
  mgr.cancel(); await until(() => !mgr.run); assert.deepEqual(b.stops, ['b']);
});

test('a run that stays silent past the stall limit is stopped with a visible reason', async () => {
  const { mgr, log, a } = mk({ stallMs: 120 });
  await mgr.send('hello', { runner: 'a' });
  await until(() => !mgr.run);
  assert.equal(mgr.run, null, 'the chat is free again');
  assert.deepEqual(a.stops, ['a']);
  const err = log.find((e) => e.type === 'run.error');
  assert.ok(err && /No output for/.test(err.data.message), 'The user is told why');
});

test('a run whose events end with no finished or error event is reported, and the chat is free again (audit F17)', async () => {
  const { mgr, log } = mk();
  mgr.runnerFactories.q = () => ({ id: 'q', klass: 'cloud', supportsSteer: true, start: () => ({ id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'q', thread: 't' } }; })() }) });
  await mgr.send('hi', { runner: 'q' });
  await until(() => !mgr.run);
  assert.equal(mgr.run, null, 'the slot was freed');
  const err = log.find((e) => e.type === 'run.error');
  assert.ok(err && /stopped without an answer/.test(err.data.message), 'screens that saw run.started are told it ended');
  assert.equal(log.filter((e) => e.type === 'run.finished' || e.type === 'run.error').length, 1, 'reported once');
});

test('a message that reaches a run which has already ended is answered as a new turn, not lost (audit F27)', async () => {
  const { mgr, log } = mk(); let starts = 0;
  mgr.runnerFactories.e = () => ({ id: 'e', klass: 'cloud', supportsSteer: true, start: () => {
    const n = ++starts; let open; const gate = new Promise((r) => { open = r; });
    return { id: 'r', cancel() {}, steer() { setTimeout(open, 20); return false; }, // the runner says the text did not reach a finished run
      events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'e', thread: 't' } }; if (n === 1) await gate; yield { v: 1, type: 'run.finished', data: { reason: 'done' } }; })() };
  } });
  await mgr.send('first', { runner: 'e' }); assert.ok(mgr.run);
  const res = await mgr.send('second', { runner: 'e' });
  assert.equal(res.steered, false, 'not reported as steered');
  assert.equal(starts, 2, 'the message started a new run');
  assert.equal(log.filter((e) => e.type === 'message' && e.data.text === 'second').length, 1, 'saved once');
  await until(() => !mgr.run);
});

test('the bare word "student" in a file name no longer counts as student data; the real roots still do', () => {
  for (const p of ['/h/app/frontend/src/StudentNav.tsx', '/h/app/backend/app/student_progress.py', '/h/nextcloud-notes.txt', '/h/neon/app/gateway/policy.mjs']) {
    assert.equal(isStudentPath(p), false, p); assert.equal(looksStudent(p), false, p);
  }
  for (const p of ['/h/private/a/b.docx', '/h/Student Work/a.docx', '/h/student_submissions/x.pdf', '/h/.local/share/neon/main.jsonl', '/h/workspace/private/x.csv']) assert.equal(isStudentPath(p), true, p);
});
