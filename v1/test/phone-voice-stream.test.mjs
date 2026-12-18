import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneHandler } from '../src/phone/routes.mjs';

// One question through /phone/ask with a made-up session: `run` plays the engine's events and returns what send() would.
async function ask(run, voiceTiming, logged = []) {
  const lines = [];
  const res = {
    writableEnded: false,
    setHeader() {},
    write(chunk) { lines.push(JSON.parse(chunk)); },
    end() { this.writableEnded = true; },
  };
  const handler = createPhoneHandler({
    getWiredSession: () => ({ send: (_text, { onEvent }) => run(onEvent) }),
    voiceTiming,
    log: (line) => logged.push(line),
  });
  await handler.handleAsk({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }, res, { text: 'hello' });
  return { lines, said: lines.filter((l) => l.type === 'text').map((l) => l.text) };
}

const reply = (text, error = null) => ({ assistantEvent: { text, error } });
const deltas = (onEvent, parts) => { for (const text of parts) onEvent({ type: 'text', text }); };

test('markerless details stay in chat, including a code-first answer', async () => {
  const text = 'Ready.\n\n## Options\n- First\n- Second';
  const { said } = await ask(async (onEvent) => { deltas(onEvent, [...text]); return reply(text); });
  assert.deepEqual(said, ['Ready.']);
  const code = '```js\nconst x = 1;\n```';
  assert.deepEqual((await ask(async () => reply(code))).said, ['The reply is available in chat.']);
  assert.deepEqual((await ask(async (onEvent) => { deltas(onEvent, [...code]); return reply(code); })).said, ['The reply is available in chat.']);
});

test('word fragments reach the phone as whole sentences', async () => {
  const parts = ['The', ' front', ' door', ' is', ' lock', 'ed', '.', ' The', ' temper', 'ature', ' is', ' 70', '.5', ' degrees', ' in', 'side', '.'];
  const { lines, said } = await ask(async (onEvent) => {
    deltas(onEvent, parts);
    onEvent({ type: 'done' });
    return reply(parts.join(''));
  });
  assert.deepEqual(said, ['The front door is locked.', 'The temperature is 70.5 degrees inside.']);
  assert.equal(said.join(' '), parts.join(''));
  assert.equal(lines.filter((l) => l.type === 'done').length, 1);
  assert.equal(lines.at(-1).type, 'done');
});

test('text before a tool call goes out at once and what follows is a new paragraph', async () => {
  const { lines, said } = await ask(async (onEvent) => {
    deltas(onEvent, ['Checking']);
    onEvent({ type: 'tool', name: 'GetLiveContext' });
    deltas(onEvent, ['It is ', 'locked.']);
    return reply('Checking\n\nIt is locked.');
  });
  assert.deepEqual(said, ['Checking', '\n\nIt is locked.']);
  assert.deepEqual(lines.map((l) => l.type), ['text', 'tool', 'text', 'done']);
});

test('a long silent turn says it is working and keeps the line alive', async () => {
  const { lines, said } = await ask(
    async (onEvent) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      deltas(onEvent, ['All done now.']);
      return reply('All done now.');
    },
    { tickMs: 5, pingMs: 20, firstNoticeMs: 40, noticeMs: 100 },
  );
  assert.equal(said[0], 'Working on it.');
  assert.equal(said[1], 'Still working on it.');
  assert.equal(said.at(-1), 'All done now.');
  assert.ok(lines.some((l) => l.type === 'ping'));
});

test('a stall in the middle of a sentence does not split a word', async () => {
  const { said } = await ask(
    async (onEvent) => {
      deltas(onEvent, ['The front do']);
      await new Promise((resolve) => setTimeout(resolve, 120));
      deltas(onEvent, ['or is locked.']);
      return reply('The front door is locked.');
    },
    { tickMs: 5, pingMs: 1000, firstNoticeMs: 40, noticeMs: 1000 },
  );
  assert.deepEqual(said, ['The front', 'door is locked.']);
});

test('an engine failure is said out loud', async () => {
  const { said } = await ask(async () => reply('[Engine error (opencode)]: model crashed', 'model crashed\n  at stack'));
  assert.deepEqual(said, ['That did not work: model crashed']);
});

test('a reply that only arrives at the end, or not at all, is not silent', async () => {
  assert.deepEqual((await ask(async () => reply('Sent whole.'))).said, ['Sent whole.']);
  assert.deepEqual((await ask(async () => reply('(no output)'))).said, ['I finished, but I have nothing to report.']);
});

test('a steered message and a busy session answer in words', async () => {
  assert.deepEqual((await ask(async () => ({ steered: true }))).said, ['I added that to what I am already working on.']);
  const { lines, said } = await ask(async () => { throw Object.assign(new Error('Still starting. Send it again.'), { code: 'busy' }); });
  assert.deepEqual(said, ['Still starting. Send it again.']);
  assert.ok(!lines.some((l) => l.type === 'error'));
});

test('each turn logs where its time went on this side, from the first engine event to the first sentence out', async () => {
  const logged = [];
  await ask(async (onEvent) => {
    await new Promise((resolve) => setTimeout(resolve, 15));
    onEvent({ type: 'status' });
    await new Promise((resolve) => setTimeout(resolve, 15));
    onEvent({ type: 'tool', name: 'GetLiveContext' });
    deltas(onEvent, ['It is', ' locked', '.', ' Anything else?']);
    return reply('It is locked. Anything else?');
  }, undefined, logged);
  assert.equal(logged.length, 1);
  const fields = Object.fromEntries(logged[0].replace('phone-timing ', '').split(' ').map((kv) => kv.split('=')));
  assert.ok(logged[0].startsWith('phone-timing '));
  assert.ok(Number(fields.first_event_ms) >= 10, 'the engine took a moment to start');
  assert.ok(Number(fields.first_tool_ms) >= Number(fields.first_event_ms));
  assert.equal(fields.tools, '1');
  assert.ok(Number(fields.first_text_ms) >= Number(fields.first_tool_ms));
  assert.ok(Number(fields.first_piece_ms) >= Number(fields.first_text_ms), 'a sentence cannot leave before its first words arrive');
  assert.ok(Number(fields.done_ms) >= Number(fields.first_piece_ms));
});

test('a filler sent before the engine spoke is not counted as its first spoken sentence', async () => {
  const logged = [];
  const { said } = await ask(
    async (onEvent) => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      deltas(onEvent, ['Finished the job.']);
      return reply('Finished the job.');
    },
    { tickMs: 5, pingMs: 20, firstNoticeMs: 40, noticeMs: 100 },
    logged,
  );
  assert.equal(said[0], 'Working on it.');
  const fields = Object.fromEntries(logged[0].replace('phone-timing ', '').split(' ').map((kv) => kv.split('=')));
  assert.ok(Number(fields.first_text_ms) >= 100, 'the engine spoke after the filler');
  assert.ok(Number(fields.first_piece_ms) >= Number(fields.first_text_ms), 'the filler did not set first_piece_ms');
});

test('a turn that fails before the engine says anything still logs, without the hops it never reached', async () => {
  const logged = [];
  await ask(async () => { throw new Error('engine would not start'); }, undefined, logged);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^phone-timing done_ms=\d+$/);
});
