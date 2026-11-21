import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatManager } from '../core/chat/manager.mjs';

// A fake engine whose every turn reports the same context size.
function setup({ context, maxContext, maxTurns = 40 }) {
  const log = []; let seq = 0;
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const runner = () => ({
    id: 'fake', klass: 'cloud', supportsSteer: true,
    start: () => ({ id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'fake', thread: 't1' } }; yield { v: 1, type: 'run.finished', data: { reason: 'done', usage: { contextTokens: context } } }; })() }),
  });
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { fake: runner }, defaultRunner: 'fake', persona: 'p', dir: mkdtempSync(join(tmpdir(), 'ctx-')), cwd: '/tmp', brief: async () => ({ text: 'brief', openQuestions: [] }), maxContext, maxTurns });
  const settle = async () => { for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 10)); };
  return { mgr, log, settle };
}
const ends = (log) => log.filter((e) => e.type === 'session.segment' && e.data.action === 'end');

test('a segment whose last turn read more than the limit is closed before the next message, with a brief, reason context_budget', async () => {
  const { mgr, log, settle } = setup({ context: 150000, maxContext: 120000 });
  await mgr.send('one'); await settle();
  assert.equal(mgr.status.contextTokens, 150000);
  const first = mgr.status.segment;
  await mgr.send('two'); await settle();
  assert.notEqual(mgr.status.segment, first, 'a new segment started');
  assert.equal(ends(log).length, 1); assert.equal(ends(log)[0].data.reason, 'context_budget'); assert.equal(ends(log)[0].data.brief.text, 'brief');
});

test('under the limit the segment carries on; a limit of 0 turns the check off', async () => {
  const under = setup({ context: 50000, maxContext: 120000 });
  await under.mgr.send('one'); await under.settle();
  const seg = under.mgr.status.segment;
  await under.mgr.send('two'); await under.settle();
  assert.equal(under.mgr.status.segment, seg); assert.equal(ends(under.log).length, 0);
  const off = setup({ context: 900000, maxContext: 0 });
  await off.mgr.send('one'); await off.settle();
  const s2 = off.mgr.status.segment;
  await off.mgr.send('two'); await off.settle();
  assert.equal(off.mgr.status.segment, s2);
});

test('the turn limit still closes a segment on its own', async () => {
  const { mgr, log, settle } = setup({ context: 1000, maxContext: 120000, maxTurns: 1 });
  await mgr.send('one'); await settle();
  await mgr.send('two'); await settle();
  assert.equal(ends(log)[0].data.reason, 'context_budget');
});
