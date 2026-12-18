import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { buildSystemPrompt } from '../src/sessions/budget.mjs';

const box = {};
for (const name of ['pacer', 'reply-parts']) vm.runInNewContext(fs.readFileSync(new URL(`../web/ui/${name}.js`, import.meta.url), 'utf8'), box);
const { splitReply, createDetailSplitter, HEAD_LIMIT } = box.NeonPacer;
const parse = (text) => JSON.parse(JSON.stringify(box.NeonReplyParts.parse(text)));

test('ordinary replies choose a short head and keep code, options and requests in detail', () => {
  const reply = 'Ready.\n\n## Options\n- One\n- Two\n\n## What I need from you\n- Which do you prefer?';
  assert.equal(splitReply(reply).head, 'Ready.');
  assert.match(splitReply(reply).detail, /^## Options/);
  assert.equal(splitReply('```js\nconst x = 1;\n```').head, '');
  assert.ok(splitReply('A long paragraph. '.repeat(100)).head.length <= HEAD_LIMIT);
  assert.equal(splitReply('Ready.\n<<<DETAIL>>>\nOld history.').detail, 'Old history.');
});

test('arbitrary stream chunk boundaries agree with the completed reply', () => {
  const replies = [
    'Ready.\n\n## Options\n- One\n- Two',
    'Hello.\n**Options**\n- First\n- Second',
    '```js\nconst x = "Can you send it?";\n```',
    'Ready.\n<<<DETAIL>>>\nLegacy detail.',
    'Ready.\n\n<<<DETAIL>>>\nLegacy detail after a blank line.',
    'An ordinary paragraph with no special format.',
    'A long paragraph. '.repeat(100),
    'Ready.\n\n~~~text\nExample\n~~~',
  ];
  for (const reply of replies) for (const size of [1, 2, 3, 7, 19, 601]) {
    let head = '', detail = '';
    const splitter = createDetailSplitter({ onHead: (s) => { head += s; }, onDetail: (s) => { detail += s; } });
    for (let i = 0; i < reply.length; i += size) splitter.push(reply.slice(i, i + size));
    splitter.flush();
    const expected = splitReply(reply);
    assert.equal(head.trimEnd(), expected.head, `head, chunk ${size}: ${reply.slice(0, 40)}`);
    assert.equal(detail.trimStart(), expected.detail, `detail, chunk ${size}: ${reply.slice(0, 40)}`);
  }
});

test('requests retain their source position and caveats remain visible', () => {
  const p = parse('## What I need from you\n- Which route?\n\n## Caveat\nThis still needs a manual check.');
  assert.equal(p.layout[0].kind, 'request');
  assert.match(p.layout[1].text, /manual check/);
  assert.equal(p.rest, '');
});

test('questions inside examples, quotations, options and code are never promoted', () => {
  for (const text of [
    '## Example questions\n- Can you send it?\n- Do you agree?',
    '## Options\n- Should I use one?\n- Should I use two?',
    '> Can you send the file?\n> Please confirm the account.',
    '~~~text\nCan you send the file?\n~~~',
    '```text\nCan you send the file?',
    'Why use a cache?',
    'The example asks: Can you send it?',
  ]) assert.deepEqual(parse(text).questions, [], text);
});

test('all scopes omit presentation instructions and keep substantive operating policies', () => {
  for (const page of ['chat', 'projects', 'lab']) {
    const prompt = buildSystemPrompt({ page });
    assert.doesNotMatch(prompt, /<<<DETAIL>>>|SPOKEN REPLY SHAPE|first line of every reply|block quote|What I need from you/);
    assert.match(prompt, /OPERATING MODE/);
  }
});
