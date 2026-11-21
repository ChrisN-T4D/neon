import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatManager } from '../core/chat/manager.mjs';

function setup(extra = {}) {
  const log = []; let seq = 0;
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const runner = () => ({
    id: 'fake', klass: 'cloud', supportsSteer: true,
    start: () => ({ id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'fake', thread: 't1' } }; yield { v: 1, type: 'run.finished', data: { reason: 'done', usage: { contextTokens: 1000 } } }; })() }),
  });
  const localRunner = () => ({
    id: 'priv', klass: 'local', supportsSteer: true,
    start: () => ({ id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'priv', thread: 't1' } }; yield { v: 1, type: 'run.finished', data: { reason: 'done', usage: { contextTokens: 1000 } } }; })() }),
  });
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { fake: runner, priv: localRunner }, defaultRunner: 'auto', runnerInfo: [{ id: 'fake', klass: 'cloud', ok: true, label: 'Fake' }, { id: 'priv', klass: 'local', ok: true, label: 'Private' }], persona: 'p', dir: mkdtempSync(join(tmpdir(), 'new-')), cwd: '/tmp', brief: async () => ({ text: 'brief', openQuestions: [] }), maxContext: 120000, maxTurns: 40, ...extra });
  const settle = async () => { for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 10)); };
  return { mgr, log, settle };
}
const segs = (log, action) => log.filter((e) => e.type === 'session.segment' && e.data.action === action);

test('/student toggles student mode on, emits segment event, starts no run', async () => {
  const { mgr, log, settle } = setup();
  const res = await mgr.send('/student');
  assert.equal(res.command, 'student');
  assert.equal(res.student, true);
  const studentSegs = segs(log, 'student');
  assert.equal(studentSegs.length, 1);
  assert.equal(studentSegs[0].data.student, true);
  assert.equal(log.filter((e) => e.type === 'run.started').length, 0);
});

test('student mode blocks cloud runner, allows local runner, marks messages as student', async () => {
  const { mgr, log, settle } = setup();
  await mgr.send('/student');
  let cloudErr = null;
  try {
    await mgr.send('hello', { runner: 'fake' });
  } catch (e) {
    cloudErr = e;
  }
  assert.ok(cloudErr);
  assert.equal(cloudErr.status, 409);
  assert.equal(cloudErr.code, 'student-data');
  await mgr.send('hello', { runner: 'priv' });
  await settle();
  const userMsg = log.filter((e) => e.type === 'message' && e.data.role === 'user').at(-1);
  assert.equal(userMsg.dataClass, 'student');
});

test('/student off disables student mode, cloud runner works again with normal dataClass', async () => {
  const { mgr, log, settle } = setup();
  await mgr.send('/student');
  const offRes = await mgr.send('/student off');
  assert.equal(offRes.command, 'student');
  assert.equal(offRes.student, false);
  await mgr.send('hello', { runner: 'fake' });
  await settle();
  const userMsg = log.filter((e) => e.type === 'message' && e.data.role === 'user').at(-1);
  assert.equal(userMsg.dataClass, 'normal');
});

test('ordinary text mentioning student data is not flagged as student', async () => {
  const { mgr, log, settle } = setup();
  await mgr.send('we should talk about student data and grades', { runner: 'fake' });
  await settle();
  const userMsg = log.filter((e) => e.type === 'message' && e.data.role === 'user').at(-1);
  assert.equal(userMsg.dataClass, 'normal');
});

test('/student while a run is active rejects with 409 and leaves the segment unflagged', async () => {
  const { mgr } = setup();
  const never = () => ({ id: 'slow', klass: 'cloud', supportsSteer: true, start: () => ({ id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'slow', thread: 't' } }; await new Promise(() => {}); })() }) });
  mgr.runnerFactories.slow = never;
  mgr.runnerInfo.push({ id: 'slow', klass: 'cloud', ok: true, label: 'Slow' });
  await mgr.send('hello', { runner: 'slow' });
  await assert.rejects(() => mgr.send('/student'), (e) => e.status === 409);
  assert.notEqual(mgr.seg?.student, true);
  mgr.cancel();
});

// Audit F06: a turn the private engine answers may have read student data through a tool (nc_cat, read_file), which no attachment flag shows. It is tagged private, and
// neither the published brief, the next segment's cloud prompt nor cloud catch-up may carry its text.
test('a private-engine turn is tagged private and never reaches a cloud prompt, catch-up or published brief', async () => {
  const brief = async (events) => ({ text: events.filter((e) => e.type === 'message').map((e) => e.data.text).join(' / '), openQuestions: [] });
  const { mgr, log, settle } = setup({ brief });
  const starts = []; const cloud = mgr.runnerFactories.fake;
  mgr.runnerFactories.fake = () => { const r = cloud(); const s = r.start; r.start = (o) => { starts.push(o); return s(o); }; return r; };
  await mgr.send('summarize the file SECRET-PRIVATE-TEXT', { runner: 'priv' }); await settle();
  const userMsg = log.find((e) => e.type === 'message' && e.data.role === 'user');
  assert.equal(userMsg.dataClass, 'private');
  assert.ok(log.filter((e) => e.type === 'run.started' || e.type === 'run.finished').every((e) => e.dataClass === 'private'), 'the whole turn is tagged');
  await mgr.send('plain cloud question', { runner: 'fake' }); await settle();
  assert.equal(starts[0].prompt, 'plain cloud question', 'catch-up for a cloud engine leaves the private turn out');
  assert.ok(!starts[0].systemPrompt.includes('SECRET-PRIVATE-TEXT'));
  assert.equal(log.filter((e) => e.type === 'message' && e.data.role === 'user').at(-1).dataClass, 'normal');
  await mgr.newSession();
  const published = JSON.stringify(log.filter((e) => e.type === 'session.segment'));
  assert.ok(!published.includes('SECRET-PRIVATE-TEXT'), 'no published segment event carries the private text');
  assert.ok(published.includes('plain cloud question'), 'the ordinary part of the segment is still briefed');
  assert.ok(!mgr.seg.brief.text.includes('SECRET-PRIVATE-TEXT'));
  assert.ok(!mgr.systemPrompt(undefined, 'cloud').includes('SECRET-PRIVATE-TEXT'), 'a cloud engine is not given it');
  assert.ok(mgr.systemPrompt(undefined, 'local').includes('SECRET-PRIVATE-TEXT'), 'the private engine is given the fuller brief');
  assert.ok(mgr.systemPrompt(undefined, 'local').includes('plain cloud question'));
});

test('a segment with no private turns keeps one brief for every engine', async () => {
  const { mgr, settle } = setup();
  await mgr.send('hello', { runner: 'fake' }); await settle(); await mgr.newSession();
  assert.equal(mgr.lastClosed.privateBrief, undefined); assert.equal(mgr.seg.privateBrief, undefined);
  assert.match(mgr.systemPrompt(undefined, 'local'), /Where the last conversation left off[^\n]*brief/);
});
