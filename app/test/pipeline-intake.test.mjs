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
