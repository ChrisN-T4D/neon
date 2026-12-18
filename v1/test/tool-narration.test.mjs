import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyTool, createNarrationReplies, createToolNarrator } from '../src/voice/narration.mjs';
import { createPhoneHandler } from '../src/phone/routes.mjs';

test('classifyTool groups memory, write, command, lookup, and other tools accurately', () => {
  assert.equal(classifyTool('mcp__memory_read__query'), 'memory');
  assert.equal(classifyTool('mcp__memory_write__memory_propose'), 'memory');
  assert.equal(classifyTool('Edit'), 'write');
  assert.equal(classifyTool('write_file'), 'write');
  assert.equal(classifyTool('subagent · edit_file'), 'write');
  assert.equal(classifyTool('Bash'), 'command');
  assert.equal(classifyTool('mcp__ops__run_command'), 'command');
  assert.equal(classifyTool('Read'), 'lookup');
  assert.equal(classifyTool('Grep'), 'lookup');
  assert.equal(classifyTool('WebSearch'), 'lookup');
  assert.equal(classifyTool('GetLiveContext'), 'lookup');
  assert.equal(classifyTool('mystery_widget'), 'other');
});

test('narration rotates lines without immediate repeats and hot-reloads data override file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-narr-'));
  const overrideFile = path.join(dir, 'tool-narration.json');
  try {
    const replies = createNarrationReplies({ overrideFile, rand: () => 0 });
    const first = replies.say('lookup');
    const second = replies.say('lookup');
    assert.ok(first && second);
    assert.notEqual(first, second, 'does not repeat the same line back to back');

    fs.writeFileSync(overrideFile, JSON.stringify({ lookup: ['Custom lookup line.'] }));
    // Bump mtime slightly to ensure stamp changes
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(overrideFile, future, future);
    assert.equal(replies.say('lookup'), 'Custom lookup line.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('narrator skips when engine just spoke, throttles rapid tools, and speaks pause line after 5s silence', () => {
  let t = 10_000;
  const replies = createNarrationReplies({ rand: () => 0 });
  const narrator = createToolNarrator({
    replies,
    now: () => t,
    recentSpeechMs: 4000,
    minGapMs: 3500,
    pauseMs: 5000,
  });

  // Tool with no prior speech -> narrated
  const a1 = narrator.onTool('Read');
  assert.ok(a1);
  assert.equal(a1.category, 'lookup');

  // Rapid second tool 1s later -> skipped by minGapMs
  t += 1000;
  assert.equal(narrator.onTool('Bash'), null);

  // After minGapMs passes -> narrated
  t += 3000;
  const a2 = narrator.onTool('Bash');
  assert.ok(a2);
  assert.equal(a2.category, 'command');

  // Engine says something itself -> next tool within recentSpeechMs is skipped
  t += 5000;
  narrator.noteText('Let me check the logs now.');
  t += 1500;
  assert.equal(narrator.onTool('Edit'), null);

  // After recentSpeechMs passes -> narrated again
  t += 3000;
  const a3 = narrator.onTool('Edit');
  assert.ok(a3);
  assert.equal(a3.category, 'write');

  // Pause check: too early -> null; after 5s -> pause line
  t += 2000;
  assert.equal(narrator.onPause(), null);
  t += 3500;
  const p = narrator.onPause();
  assert.ok(p);
  assert.equal(p.category, 'pause');
  assert.match(p.text, /second|moment/i);
});

test('/phone/ask emits tool narration as an aside line, strips <<<DETAIL>>> from speech, and keeps phone-timing clean', async () => {
  const lines = [];
  const logged = [];
  const res = {
    writableEnded: false,
    setHeader() {},
    write(chunk) { lines.push(JSON.parse(chunk)); },
    end() { this.writableEnded = true; },
  };
  const handler = createPhoneHandler({
    getWiredSession: () => ({
      send: async (_text, { onEvent }) => {
        onEvent({ type: 'tool', name: 'mcp__memory_read__query' });
        onEvent({ type: 'text', text: 'Your meeting is at three today. ' });
        onEvent({ type: 'text', text: 'No conflicts before then.\n<<<DET' });
        onEvent({ type: 'text', text: 'AIL>>>\n- 15:00 Design review\n- Room 4B' });
        onEvent({ type: 'done' });
        return { assistantEvent: { text: 'Your meeting is at three today.' } };
      },
    }),
    log: (line) => logged.push(line),
  });

  await handler.handleAsk({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }, res, { text: 'when is my meeting' });

  const asides = lines.filter((l) => l.type === 'aside').map((l) => l.text);
  const said = lines.filter((l) => l.type === 'text').map((l) => l.text);

  assert.equal(asides.length, 1);
  assert.match(asides[0], /notes|remember/i);
  assert.deepEqual(said, ['Your meeting is at three today.', 'No conflicts before then.']);
  assert.ok(!said.join(' ').includes('DETAIL'));
  assert.ok(!said.join(' ').includes('Room 4B'));
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^phone-timing /);
});
