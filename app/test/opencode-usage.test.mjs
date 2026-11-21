import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { translate, OpenCodeRunner } from '../core/engines/runners/opencode.mjs';
import { makeEmitter } from '../core/engines/runners/types.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(join(here, '../../contract/events.schema.json'), 'utf8')));
const fixture = readFileSync(join(here, 'fixtures/opencode-registry-run.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const mk = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });

test('step_finish emits no event and keeps the LAST step total (context size), not a sum', () => {
  const emit = makeEmitter({ runnerId: 'opencode', klass: 'local', session: 's' });
  const state = { started: false, tokens: null };
  const evs = fixture.flatMap((m) => translate(m, emit, state));
  assert.equal(state.tokens, 26221);
  assert.ok(!evs.some((e) => e.type === 'run.finished'));
});

test('without a total, step_finish falls back to input + output + cache read; junk is ignored', () => {
  const emit = makeEmitter({ runnerId: 'opencode', klass: 'local', session: 's' });
  const state = { started: true, tokens: null };
  translate({ type: 'step_finish', part: { tokens: { input: 10, output: 5, cache: { read: 100 } } } }, emit, state);
  assert.equal(state.tokens, 115);
  translate({ type: 'step_finish', part: {} }, emit, state);
  assert.equal(state.tokens, 115);
});

test('run.finished carries the final step total as usage.contextTokens (what the budget reads) and validates; no step_finish means no usage', async () => {
  let c = mk(); let run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c });
  for (const m of fixture) c.stdout.write(JSON.stringify(m) + '\n'); c.emit('close', 0);
  let evs = []; for await (const e of run.events) evs.push(e);
  const fin = evs.at(-1);
  assert.equal(fin.type, 'run.finished'); assert.equal(fin.data.usage.contextTokens, 26221);
  assert.ok(validate(fin), ajv.errorsText(validate.errors));
  c = mk(); run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c });
  c.stdout.write(JSON.stringify(fixture.find((m) => m.type === 'text')) + '\n'); c.emit('close', 0);
  evs = []; for await (const e of run.events) evs.push(e);
  assert.equal(evs.at(-1).type, 'run.finished'); assert.equal('usage' in evs.at(-1).data, false);
});
