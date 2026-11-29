// The intake decider in shadow (core/pipeline/intake.mjs): Strata's forced choice is parsed and checked; the log keeps
// no message text; a burst beyond the queue is skipped; the summary for /pipeline/intake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIntake, deciderPrompt, parseDecision } from '../core/pipeline/intake.mjs';

test('the decider\'s answer: the first JSON object, checked against the contract; ChatGPT means Codex', () => {
  assert.deepEqual(parseDecision('Sure: {"lane":"fix","consult":null,"build":false,"confidence":0.8,"why":"one small css change"}'), { ok: true, value: { lane: 'fix', consult: null, build: false, confidence: 0.8, why: 'one small css change' }, errors: [] });
  assert.equal(parseDecision('{"lane":"chat","consult":"ChatGPT","build":false,"confidence":0.7,"why":"x"}').value.consult, 'codex');
  assert.equal(parseDecision('{"lane":"chat","consult":"none","build":false,"confidence":0.7,"why":"x"}').value.consult, null);
  assert.equal(parseDecision('{"lane":"deploy","consult":null,"build":false,"confidence":0.7,"why":"x"}').ok, false);
  assert.equal(parseDecision('I think this is a job.').ok, false);
  assert.match(deciderPrompt('fix the header'), /"""\nfix the header\n"""/);
});

test('shadow: decides in the background, one at a time, and logs the answer with a fingerprint, never the text', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'intake-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'intake-shadow.jsonl'), seen = [];
  let release; const gate = new Promise((r) => { release = r; });
  const fetchImpl = async (url, o) => { seen.push(JSON.parse(o.body)); await gate; return { ok: true, json: async () => ({ choices: [{ message: { content: '{"lane":"job","consult":null,"build":false,"confidence":0.9,"why":"several files to build"}' } }] }) }; };
  const intake = createIntake({ llm: () => ({ baseUrl: 'http://strata:8085/v1', model: 'strata' }), file, fetchImpl, maxQueue: 2 });
  assert.equal(intake.shadow('add a settings page with tests and ship it', { user: 'owner' }), true);
  assert.equal(intake.shadow('second', { user: 'owner' }), true);
  assert.equal(intake.shadow('third: over the queue', { user: 'owner' }), false, 'a burst beyond the queue is skipped, not delayed');
  release(); await new Promise((r) => setTimeout(r, 30));
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 2); assert.equal(seen[0].temperature, 0); assert.equal(seen[0].chat_template_kwargs.enable_thinking, false);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['at', 'build', 'confidence', 'consult', 'fingerprint', 'lane', 'len', 'ms', 'user', 'valid', 'why']);
  assert.ok(!readFileSync(file, 'utf8').includes('settings page'), 'no message text in the log');
  assert.deepEqual(intake.recent().lanes, { job: 2 });
  const broken = createIntake({ llm: () => ({ baseUrl: 'http://s/v1', model: 'm' }), file: join(dir, 'b.jsonl'), fetchImpl: async () => ({ ok: false, status: 503 }) });
  broken.shadow('x'); await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(broken.recent().lanes, { invalid: 1 }); assert.equal(broken.recent().recent[0].error, 'HTTP 503');
});

test('only a message that starts something is routed; the decider sees the exchange just before it', async () => {
  const { starterOf, deciderPrompt, QUIET_MIN } = await import('../core/pipeline/intake.mjs');
  const m = (min, text, seg = 's1', role = 'user') => ({ at: new Date(Date.UTC(2026, 10, 29, 12) + min * 60000).toISOString(), segment: seg, data: { role, text } });
  assert.equal(QUIET_MIN, 10);
  assert.deepEqual(starterOf(null, null, m(0, 'hi')), { starter: true, gapMin: null, context: null });
  const prev = m(0, 'deploy the editor'), reply = m(1, 'Deployed. Say "push" to push it.', 's1', 'assistant');
  const cont = starterOf(prev, reply, m(3, 'push'));
  assert.equal(cont.starter, false); assert.deepEqual(cont.context, { you: 'deploy the editor', neon: 'Deployed. Say "push" to push it.', gapMin: 3, newSegment: false });
  assert.equal(starterOf(prev, reply, m(12, 'new idea')).starter, true, 'after 10 quiet minutes');
  assert.equal(starterOf(prev, reply, m(2, 'new idea', 's2')).starter, true, 'first in a new segment (/new)');
  assert.equal(starterOf(prev, { ...reply, data: { text: 'x'.repeat(900) } }, m(20, 'y')).context.neon.length, 601, 'the end of a long reply');
  const p = deciderPrompt('push it', cont.context);
  assert.match(p, /What came just before \(3 minutes earlier\), for context only:\nThe user: """deploy the editor"""\nNeon: """Deployed\. Say "push" to push it\."""\nIf the new message carries on from that exchange.*answer "chat"/s);
  assert.ok(p.indexOf('What came just before') < p.indexOf('Message:\n"""\npush it'));
  assert.doesNotMatch(deciderPrompt('hello'), /What came just before/);
});
