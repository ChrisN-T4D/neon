import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatManager } from '../core/chat/manager.mjs';

function setup() {
  const log = []; let seq = 0;
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const runner = () => ({
    id: 'fake', klass: 'cloud', supportsSteer: true,
    start: () => ({ id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'fake', thread: 't1' } }; yield { v: 1, type: 'run.finished', data: { reason: 'done', usage: { contextTokens: 1000 } } }; })() }),
  });
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { fake: runner }, defaultRunner: 'fake', persona: 'p', dir: mkdtempSync(join(tmpdir(), 'new-')), cwd: '/tmp', brief: async () => ({ text: 'brief', openQuestions: [] }), maxContext: 120000, maxTurns: 40 });
  const settle = async () => { for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 10)); };
  return { mgr, log, settle };
}
const segs = (log, action) => log.filter((e) => e.type === 'session.segment' && e.data.action === action);

test('/new ends the segment (reason manual), starts a new one carrying the brief, and is not sent to a model', async () => {
  const { mgr, log, settle } = setup();
  await mgr.send('hello'); await settle();
  const first = mgr.status.segment, messagesBefore = log.filter((e) => e.type === 'message').length, runsBefore = log.filter((e) => e.type === 'run.started').length;
  const res = await mgr.send('/new');
  assert.equal(res.command, 'new');
  assert.notEqual(mgr.status.segment, first); assert.equal(res.segment, mgr.status.segment);
  const end = segs(log, 'end'); assert.equal(end.length, 1); assert.equal(end[0].data.reason, 'manual'); assert.equal(end[0].data.segmentId, first);
  const start = segs(log, 'start').at(-1); assert.equal(start.data.previous, first); assert.equal(start.data.brief.text, 'brief');
  assert.equal(log.filter((e) => e.type === 'message').length, messagesBefore, 'no user message recorded');
  assert.equal(log.filter((e) => e.type === 'run.started').length, runsBefore, 'no model run started');
});

test('/new with no segment open still gives a fresh segment; ordinary text that merely mentions /new is a normal message', async () => {
  const { mgr, log, settle } = setup();
  const res = await mgr.send('/new'); assert.equal(res.command, 'new'); assert.ok(mgr.status.segment);
  await mgr.send('what does /new do?'); await settle();
  assert.equal(log.filter((e) => e.type === 'run.started').length, 1);
});
