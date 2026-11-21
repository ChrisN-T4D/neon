import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { translate, CodexRunner } from '../core/engines/runners/codex.mjs';
import { makeEmitter, PolicyError } from '../core/engines/runners/types.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(join(here, '../../contract/events.schema.json'), 'utf8')));
const fixture = readFileSync(join(here, 'fixtures/codex-registry-run.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('recorded Codex run translates to valid contract events', () => {
  const emit = makeEmitter({ runnerId: 'codex', klass: 'cloud', session: 's' });
  const state = { tools: new Map() };
  const evs = fixture.flatMap((m) => translate(m, emit, state));
  for (const e of evs) assert.ok(validate(e), `${e.type}: ${ajv.errorsText(validate.errors)}`);
  const types = evs.map((e) => e.type);
  assert.equal(types[0], 'run.started'); assert.equal(types.at(-1), 'run.finished');
  const call = evs.find((e) => e.type === 'tool.call'), res = evs.find((e) => e.type === 'tool.result');
  assert.equal(call.data.tool, 'mcp__registry__list_devices', 'same tool name shape as the Claude runner');
  assert.equal(res.data.tool, call.data.tool); assert.equal(res.data.ok, true);
  assert.ok(types.includes('message'));
});

test('policy: cloud class refused for student data', () => {
  assert.throws(() => new CodexRunner().start({ prompt: 'x', dataClass: 'student', spawnImpl: () => { throw new Error('no spawn'); } }), PolicyError);
});

test('steer is rejected; cancel ends with run.finished cancelled; prompt goes on stdin', async () => {
  const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let got = ''; child.stdin.on('data', (d) => { got += d; }); child.kill = () => setImmediate(() => child.emit('close', null));
  let argv; const run = new CodexRunner().start({ prompt: 'do it', spawnImpl: (b, a) => { argv = a; return child; } });
  assert.throws(() => run.steer('x'), /cannot be steered/);
  child.stdout.write(JSON.stringify(fixture[0]) + '\n'); run.cancel();
  const evs = []; for await (const e of run.events) evs.push(e);
  assert.deepEqual(evs.map((e) => e.type), ['run.started', 'run.finished']); assert.equal(got, 'do it');
  assert.ok(argv.includes('--json') && argv.includes('read-only'));
});

test('nonzero exit without a terminal event becomes run.error', async () => {
  const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const run = new CodexRunner().start({ prompt: 'x', spawnImpl: () => child });
  child.stderr.write('boom'); child.emit('close', 2);
  const evs = []; for await (const e of run.events) evs.push(e);
  assert.equal(evs.at(-1).type, 'run.error'); assert.match(evs.at(-1).data.message, /boom/);
});

test('a plain stdout error is kept in the message, and a quiet exit 0 is a run.error, not silence (audit F19, F17)', async () => {
  const mk = () => { const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); return c; };
  const last = async (run) => { const evs = []; for await (const e of run.events) evs.push(e); return evs.at(-1); };
  let child = mk(), run = new CodexRunner().start({ prompt: 'x', spawnImpl: () => child });
  child.stdout.write('ERROR: stream disconnected before completion\n'); child.emit('close', 1);
  let ev = await last(run); assert.equal(ev.type, 'run.error'); assert.match(ev.data.message, /^exit 1: .*stream disconnected before completion/);
  child = mk(); run = new CodexRunner().start({ prompt: 'x', spawnImpl: () => child }); child.emit('close', 0);
  ev = await last(run); assert.equal(ev.type, 'run.error'); assert.match(ev.data.message, /without finishing/);
  child = mk(); run = new CodexRunner().start({ prompt: 'x', spawnImpl: () => child });
  child.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }) + '\n'); child.emit('close', 0);
  ev = await last(run); assert.equal(ev.type, 'run.finished', 'a normal end adds no error');
});

test('LIVE: real Codex run (set RUN_LIVE=1)', { skip: !process.env.RUN_LIVE }, async () => {
  const run = new CodexRunner().start({ prompt: 'Use the registry MCP tool list_devices, then reply with just the number of devices.', cwd: process.env.TMPDIR || '/tmp', session: 'live' });
  const evs = []; for await (const e of run.events) evs.push(e);
  for (const e of evs) assert.ok(validate(e), `${e.type}: ${ajv.errorsText(validate.errors)}`);
  assert.equal(evs.at(-1).type, 'run.finished'); assert.ok(evs.some((e) => e.type === 'tool.call'));
});
