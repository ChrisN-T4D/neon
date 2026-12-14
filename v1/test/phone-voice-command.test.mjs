import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneHandler } from '../src/phone/routes.mjs';
import { createVoiceControl } from '../src/voice/voice-control.mjs';

async function ask(text, { voiceControl, uiCommand } = {}) {
  const lines = [];
  const sent = [];
  const res = {
    writableEnded: false,
    setHeader() {},
    write(chunk) { lines.push(JSON.parse(chunk)); },
    end() { this.writableEnded = true; },
  };
  const handler = createPhoneHandler({
    getWiredSession: () => ({ send: async (t) => { sent.push(t); return { assistantEvent: { text: 'Ok.' } }; } }),
    voiceControl,
    uiCommand,
    log: () => {},
  });
  await handler.handleAsk({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }, res, { text });
  return { lines, sent, said: lines.filter((l) => l.type === 'text').map((l) => l.text), ended: res.writableEnded };
}

test('a spoken command is answered by code: no model turn, page action broadcast, phone hears the reply', async () => {
  const pushed = [];
  const out = await ask('open chat', {
    voiceControl: { handle: async (t, o) => (t === 'open chat' ? { handled: true, reply: 'Opening Chat.', ui: { action: 'nav', view: 'chat' } } : { handled: false }) },
    uiCommand: (c) => pushed.push(c),
  });
  assert.deepEqual(out.sent, []);
  assert.deepEqual(out.said, ['Opening Chat.']);
  assert.deepEqual(pushed, [{ action: 'nav', view: 'chat', scopeId: 'voice' }]);
  assert.equal(out.lines.at(-1).type, 'done');
  assert.equal(out.ended, true);
});

test('a command with no page action still answers, and a failing command is spoken, never a crash', async () => {
  let out = await ask('stop', { voiceControl: { handle: async () => ({ handled: true, reply: 'Stopped.' }) }, uiCommand: () => { throw new Error('no pages'); } });
  assert.deepEqual(out.said, ['Stopped.']);
  out = await ask('approve', { voiceControl: { handle: async () => { throw new Error('store is down'); } } });
  assert.deepEqual(out.sent, []);
  assert.match(out.said.join(' '), /That command failed: store is down/);
});

test('anything else goes to the engine, with punctuation and capitals fixed by rules', async () => {
  const out = await ask('i think the bird feeder is stuck comma can you check', { voiceControl: { handle: async () => ({ handled: false }) } });
  assert.deepEqual(out.sent, ['I think the bird feeder is stuck, can you check.']);
});

test('without voice control the phone path still works', async () => {
  const out = await ask('hello there');
  assert.equal(out.sent.length, 1);
  assert.equal(out.lines.at(-1).type, 'done');
});

test('a clear command attempt in the wrong form is answered with the right form, and no model turn starts', async () => {
  const voiceControl = createVoiceControl({ projects: { list: () => [{ id: 'neon', name: 'Neon' }] }, runners: () => [], approvals: { list: () => [] }, jobs: {}, getSession: () => null });
  let out = await ask('start a job fix the tab bar', { voiceControl });
  assert.deepEqual(out.sent, []);
  assert.match(out.said.join(' '), /That did not match a command\. To start a job, say: start a job in Neon to fix the tab bar\./);
  assert.equal(out.lines.at(-1).type, 'done');
  // A line that only might be one goes to the engine as usual.
  out = await ask('open the file', { voiceControl });
  assert.deepEqual(out.sent, ['Open the file.']);
});
