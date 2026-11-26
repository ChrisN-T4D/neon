import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { CodexAppRunner } from '../core/engines/runners/codex-app.mjs';

function mockServer() {
  const child = new EventEmitter();
  const calls = [];
  let started;
  const turnStarted = new Promise((resolve) => { started = resolve; });
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const send = (message) => child.stdout.write(`${JSON.stringify(message)}\n`);
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    for (const line of String(chunk).trim().split('\n')) {
      if (!line) continue;
      const message = JSON.parse(line); calls.push(message);
      let result;
      if (message.method === 'initialize') result = { userAgent: 'test' };
      else if (message.method === 'thread/start' || message.method === 'thread/resume') result = { thread: { id: message.params.threadId ?? 'thread-1' } };
      else if (message.method === 'turn/start') { result = { turn: { id: 'turn-1' } }; started(); }
      else if (message.method === 'turn/steer') result = { turnId: 'turn-1' };
      else if (message.method === 'turn/interrupt') result = {};
      if (message.id != null) setImmediate(() => send({ id: message.id, result }));
    }
    done();
  } });
  child.kill = () => { setImmediate(() => child.emit('close', 0, null)); return true; };
  return { child, calls, send, turnStarted };
}

test('Codex app-server accepts a live steer on the active turn', async () => {
  const mock = mockServer();
  const runner = new CodexAppRunner();
  assert.equal(runner.supportsSteer, true);
  const run = runner.start({ prompt: 'original task', cwd: '/home/neon', session: 'main', workspace: 'chat', systemPrompt: 'rules', persist: true, spawnImpl: () => mock.child });
  await mock.turnStarted;
  assert.equal(await run.steer('change direction'), true);
  const steer = mock.calls.find((call) => call.method === 'turn/steer');
  assert.deepEqual(steer.params, { threadId: 'thread-1', expectedTurnId: 'turn-1', input: [{ type: 'text', text: 'change direction', text_elements: [] }] });
  mock.send({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'msg-1', delta: 'Done' } });
  mock.send({ method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', id: 'msg-1', text: 'Done' } } });
  mock.send({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
  const events = [];
  for await (const event of run.events) events.push(event);
  assert.deepEqual(events.map((event) => event.type), ['run.started', 'message.delta', 'message', 'run.finished']);
  assert.equal(events[0].data.thread, 'thread-1');
  assert.equal(events.at(-1).data.reason, 'done');
});

test('Codex app-server resumes an existing thread and passes image input', async () => {
  const mock = mockServer();
  const run = new CodexAppRunner().start({ prompt: 'look at this', cwd: '/home/neon', session: 'main', workspace: 'chat', resume: 'saved-thread', attachments: [{ kind: 'image', path: '/home/neon/picture.png' }], spawnImpl: () => mock.child });
  await mock.turnStarted;
  assert.equal(mock.calls.some((call) => call.method === 'thread/resume' && call.params.threadId === 'saved-thread'), true);
  const turn = mock.calls.find((call) => call.method === 'turn/start');
  assert.deepEqual(turn.params.input, [{ type: 'text', text: 'look at this', text_elements: [] }, { type: 'localImage', path: '/home/neon/picture.png' }]);
  await new Promise((resolve) => setImmediate(resolve));
  mock.send({ method: 'turn/completed', params: { threadId: 'saved-thread', turn: { id: 'turn-1', status: 'completed' } } });
  for await (const _event of run.events) {}
});
