import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { translate, OpenCodeRunner, toolName } from '../core/engines/runners/opencode.mjs';
import { makeEmitter, PolicyError } from '../core/engines/runners/types.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(join(here, '../../contract/events.schema.json'), 'utf8')));
const fixture = readFileSync(join(here, 'fixtures/opencode-registry-run.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('tool names normalize to the mcp__server__tool shape', () => {
  assert.equal(toolName('registry_list_devices'), 'mcp__registry__list_devices');
  assert.equal(toolName('lab-memory-propose_memory_propose'), 'mcp__lab-memory-propose__memory_propose');
  assert.equal(toolName('bash'), 'bash');
});

test('recorded OpenCode run translates to valid contract events', () => {
  const emit = makeEmitter({ runnerId: 'opencode', klass: 'local', session: 's' });
  const state = { started: false, model: 'local/deep' };
  const evs = fixture.flatMap((m) => translate(m, emit, state));
  for (const e of evs) assert.ok(validate(e), `${e.type}: ${ajv.errorsText(validate.errors)}`);
  const types = evs.map((e) => e.type);
  assert.equal(types[0], 'run.started');
  const call = evs.find((e) => e.type === 'tool.call'), res = evs.find((e) => e.type === 'tool.result');
  assert.equal(call.data.tool, 'mcp__registry__list_devices'); assert.equal(res.data.ok, true);
  assert.ok(types.includes('message'));
  assert.ok(evs.every((e) => e.actor.class === 'local'));
});

test('class follows the model: local is local, anything else is cloud and refused for student data', () => {
  assert.equal(new OpenCodeRunner().klass, 'local');
  const cloud = new OpenCodeRunner({ model: 'anthropic/claude-sonnet' });
  assert.equal(cloud.klass, 'cloud');
  assert.throws(() => cloud.start({ prompt: 'x', dataClass: 'student', spawnImpl: () => { throw new Error('no spawn'); } }), PolicyError);
  assert.doesNotThrow(() => new OpenCodeRunner().start({ prompt: 'x', dataClass: 'student', spawnImpl: () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} }) }));
});

test('process end yields run.finished; nonzero exit yields run.error; cancel yields cancelled', async () => {
  const mk = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() { setImmediate(() => this.emit('close', null)); } });
  let c = mk(); let run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c });
  for (const m of fixture) c.stdout.write(JSON.stringify(m) + '\n'); c.emit('close', 0);
  let evs = []; for await (const e of run.events) evs.push(e);
  assert.equal(evs.at(-1).type, 'run.finished');
  c = mk(); run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c }); c.stderr.write('bad model'); c.emit('close', 1);
  evs = []; for await (const e of run.events) evs.push(e); assert.match(evs.at(-1).data.message, /bad model/);
  c = mk(); run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c }); run.cancel();
  evs = []; for await (const e of run.events) evs.push(e); assert.equal(evs.at(-1).data.reason, 'cancelled');
});

test('the run says it has started before the model has produced anything, then again with the session id', async () => {
  const c = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  const run = new OpenCodeRunner({ model: 'local/deep' }).start({ prompt: 'x', spawnImpl: () => c });
  const it = run.events[Symbol.asyncIterator]();
  const first = await it.next(); // the child has written nothing yet: a model reading a big prompt looks exactly like this
  assert.equal(first.value.type, 'run.started'); assert.equal(first.value.data.runner, 'opencode'); assert.equal(first.value.data.model, 'local/deep'); assert.equal(first.value.data.thread, undefined);
  assert.ok(validate(first.value), `${ajv.errorsText(validate.errors)}`);
  for (const m of fixture) c.stdout.write(JSON.stringify(m) + '\n'); c.emit('close', 0);
  const rest = []; for (let r = await it.next(); !r.done; r = await it.next()) rest.push(r.value);
  const again = rest.filter((e) => e.type === 'run.started'); assert.equal(again.length, 1); assert.ok(again[0].data.thread, 'the second start carries the session id the manager saves for resuming');
  assert.equal(rest.at(-1).type, 'run.finished');
});

test('a plain-text startup error on stdout is kept in the error; a silent exit and a signal say so (audit F19)', async () => {
  const mk = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  const last = async (c, run) => { const evs = []; for await (const e of run.events) evs.push(e); return evs.at(-1); };
  let c = mk(), run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c });
  c.stdout.write('Error: model local/nope not found\n'); c.emit('close', 1);
  let ev = await last(c, run); assert.equal(ev.type, 'run.error'); assert.match(ev.data.message, /^exit 1: .*model local\/nope not found/);
  c = mk(); run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c });
  c.stdout.write('half a line with no newline'); c.stderr.write('boom'); c.emit('close', 2);
  ev = await last(c, run); assert.match(ev.data.message, /half a line with no newline/); assert.match(ev.data.message, /boom/);
  c = mk(); run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c }); c.emit('close', 1);
  ev = await last(c, run); assert.match(ev.data.message, /^exit 1: .*printed nothing/);
  c = mk(); run = new OpenCodeRunner().start({ prompt: 'x', spawnImpl: () => c }); c.emit('close', null, 'SIGKILL');
  ev = await last(c, run); assert.equal(ev.type, 'run.error'); assert.match(ev.data.message, /SIGKILL/);
});

test('LIVE: real OpenCode run on the local model (set RUN_LIVE=1; takes 20-60 s)', { skip: !process.env.RUN_LIVE, timeout: 300000 }, async () => {
  const run = new OpenCodeRunner().start({ prompt: 'Call the registry list_devices tool, then reply with just the number of devices.', cwd: process.env.TMPDIR || '/tmp', session: 'live', dataClass: 'student' });
  const evs = []; for await (const e of run.events) evs.push(e);
  for (const e of evs) assert.ok(validate(e), `${e.type}: ${ajv.errorsText(validate.errors)}`);
  assert.equal(evs.at(-1).type, 'run.finished'); assert.ok(evs.some((e) => e.type === 'tool.call'));
});
