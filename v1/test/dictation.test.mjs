import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clean, polish, acceptPolish, wordChange, looksLikeQuestion, createDictationSettings } from '../src/voice/dictation.mjs';

const settings = (replacements = {}, fillers) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-dict-'));
  const file = path.join(dir, 'd.json');
  fs.writeFileSync(file, JSON.stringify({ replacements, ...(fillers ? { fillers } : {}) }));
  return createDictationSettings({ defaultFile: file, overrideFile: path.join(dir, 'none.json') });
};
const S = settings({ neon: 'Neon', 'open code': 'OpenCode' }, ['um', 'uh']);

test('spoken punctuation becomes punctuation with the right spacing', () => {
  assert.equal(clean('hello comma how are you question mark', { settings: S }), 'Hello, how are you?');
  assert.equal(clean('this is done period next we test colon one two', { settings: S }), 'This is done. Next we test: one two.');
  assert.equal(clean('wait dash what exclamation point', { settings: S, terminal: false }), 'Wait — what!');
  assert.equal(clean('well ellipsis maybe', { settings: S, terminal: false }), 'Well… maybe');
  assert.equal(clean('red semicolon blue', { settings: S, terminal: false }), 'Red; blue');
  assert.equal(clean('twenty hyphen five', { settings: S, terminal: false }), 'Twenty-five');
});

test('new line and new paragraph make breaks with no stray spaces', () => {
  assert.equal(clean('first point period new paragraph second point period', { settings: S }), 'First point.\n\nSecond point.');
  assert.equal(clean('line one new line line two', { settings: S, terminal: false }), 'Line one\nLine two');
});

test('quotes and parentheses hug their words', () => {
  assert.equal(clean('he said open quote hello there close quote and left', { settings: S, terminal: false }), 'He said "hello there" and left');
  assert.equal(clean('the file open paren the big one close paren is here', { settings: S, terminal: false }), 'The file (the big one) is here');
});

test('a punctuation word used as a noun stays a word, and "literal" forces it', () => {
  assert.equal(clean('the period of time was long', { settings: S, terminal: false }), 'The period of time was long');
  assert.equal(clean('this period ended', { settings: S, terminal: false }), 'This period ended');
  assert.equal(clean('use the word literal period here', { settings: S, terminal: false }), 'Use the word period here');
});

test('fillers and safe stutters go, real repeats stay', () => {
  assert.equal(clean('um so the the plan is uh ready', { settings: S }), 'So the plan is ready.');
  assert.equal(clean('he had had enough', { settings: S, terminal: false }), 'He had had enough');
  assert.equal(clean('that that works', { settings: S, terminal: false }), 'That that works');
});

test('capitals: sentence starts, i, contractions, and not after e.g.', () => {
  assert.equal(clean('i think i am right. i will check. i\'m sure i\'ll win', { settings: S }), 'I think I am right. I will check. I\'m sure I\'ll win.');
  assert.equal(clean('use a tool e.g. a hammer for this', { settings: S, terminal: false }), 'Use a tool e.g. a hammer for this');
  assert.equal(clean('it is i.e. the same thing', { settings: S, terminal: false }), 'It is i.e. the same thing');
  assert.equal(clean('so did i.', { settings: S, terminal: false }), 'So did I.');
});

test('your word list is applied, longest phrase first', () => {
  assert.equal(clean('ask neon to use open code today', { settings: S }), 'Ask Neon to use OpenCode today.');
});

test('addresses and files are not capitalised after a full stop', () => {
  assert.equal(clean('go to example.com now', { settings: S, terminal: false }), 'Go to example.com now');
  assert.equal(clean('done. node.js is fine', { settings: S, terminal: false }), 'Done. node.js is fine');
});

test('recogniser punctuation is tidied, not doubled', () => {
  assert.equal(clean('Hello , world .  How are you ?', { settings: S }), 'Hello, world. How are you?');
  assert.equal(clean('We paid 3,000 at 10:30', { settings: S, terminal: false }), 'We paid 3,000 at 10:30');
  assert.equal(clean('yes,sure', { settings: S, terminal: false }), 'Yes, sure');
});

test('an ending is added once, a question when it is worded as one', () => {
  assert.equal(clean('what time is the meeting', { settings: S }), 'What time is the meeting?');
  assert.equal(clean('can you open the projects tab', { settings: S }), 'Can you open the projects tab?');
  assert.equal(clean('open the projects tab', { settings: S }), 'Open the projects tab.');
  assert.equal(clean('do the dishes tonight please', { settings: S }), 'Do the dishes tonight please.');
  assert.equal(clean('stop', { settings: S }), 'Stop');
  assert.equal(clean('Already done.', { settings: S }), 'Already done.');
  assert.equal(looksLikeQuestion('Fine. Is it ready'), true);
  assert.equal(looksLikeQuestion('Fine. Is it'), false); // too short to call
  assert.equal(looksLikeQuestion('Fine. Open the door'), false);
});

test('empty and odd input does not throw', () => {
  assert.equal(clean('', { settings: S }), '');
  assert.equal(clean(null, { settings: S }), '');
  assert.equal(clean('   um   ', { settings: S }), '');
});

test('the word list file is re-read when it changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-dict-'));
  const defaults = path.join(dir, 'default.json');
  const mine = path.join(dir, 'mine.json');
  fs.writeFileSync(defaults, JSON.stringify({ replacements: { strata: 'Strata' } }));
  const st = createDictationSettings({ defaultFile: defaults, overrideFile: mine });
  assert.equal(clean('ask strata', { settings: st, terminal: false }), 'Ask Strata');
  fs.writeFileSync(mine, JSON.stringify({ replacements: { strata: 'STRATA' } }));
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(mine, future, future);
  assert.equal(clean('ask strata', { settings: st, terminal: false }), 'Ask STRATA');
});

// ---------- the model stage ----------

test('wordChange and acceptPolish let punctuation and small fixes through', () => {
  assert.equal(wordChange('hello world', 'Hello, world.'), 0);
  assert.equal(acceptPolish('i think we should go there tomorrow morning', 'I think we should go there tomorrow morning.'), true);
  assert.equal(acceptPolish('their going to the store tomorrow', "They're going to the store tomorrow."), true);
});

test('acceptPolish refuses chatter, answers, quoting, and big rewrites', () => {
  const src = 'what is the capital of france and how big is it';
  assert.equal(acceptPolish(src, 'The capital of France is Paris, and it is about forty square miles.'), false);
  assert.equal(acceptPolish(src, 'Here is the corrected text: What is the capital of France, and how big is it?'), false);
  assert.equal(acceptPolish(src, '"What is the capital of France and how big is it?"'), false);
  assert.equal(acceptPolish(src, 'Paris.'), false);
  assert.equal(acceptPolish(src, ''), false);
});

const fakeModel = (answer, { status = 200 } = {}) => async () => {
  const body = `data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
  return new Response(status === 200 ? body : 'nope', { status, headers: { 'content-type': 'text/event-stream' } });
};

test('polish uses the model text only when it passes the check', async () => {
  const lm = { baseUrl: 'http://local.invalid/v1', model: 'strata' };
  const ok = await polish('their going to the store tomorrow morning', { localModel: lm, fetchFn: fakeModel("They're going to the store tomorrow morning.") });
  assert.deepEqual(ok, { text: "They're going to the store tomorrow morning.", polished: true });
  const bad = await polish('their going to the store tomorrow morning', { localModel: lm, fetchFn: fakeModel('Sure! Here is a poem about stores.') });
  assert.deepEqual(bad, { text: 'their going to the store tomorrow morning', polished: false });
});

test('polish falls back on errors, no local model, and very short or very long text', async () => {
  const lm = { baseUrl: 'http://local.invalid/v1' };
  assert.equal((await polish('one two three four', { localModel: lm, fetchFn: fakeModel('x', { status: 500 }) })).polished, false);
  assert.equal((await polish('one two three four', { localModel: {} })).polished, false);
  assert.equal((await polish('two words', { localModel: lm, fetchFn: fakeModel('Two words.') })).polished, false);
  assert.equal((await polish('word '.repeat(1300), { localModel: lm, fetchFn: fakeModel('x') })).polished, false);
});

test('polish gives up at its time limit', async () => {
  const lm = { baseUrl: 'http://local.invalid/v1' };
  const never = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const started = Date.now();
  const r = await polish('one two three four five', { localModel: lm, fetchFn: never, timeoutMs: 80 });
  assert.equal(r.polished, false);
  assert.ok(Date.now() - started < 1500);
});

test('filler words and phrases come out, real words stay', () => {
  const s = settings();
  assert.equal(clean('Um, so, you know, I think we should go.', { settings: s }), 'So I think we should go.');
  assert.equal(clean('I went, like, to the store.', { settings: s }), 'I went to the store.');
  assert.equal(clean('so um yeah hmm okay send it', { settings: s }), 'So yeah okay send it.');
  assert.equal(clean('It was good, you know.', { settings: s }), 'It was good.');
  assert.equal(clean('I went there, you know?', { settings: s }), 'I went there.');
  assert.equal(clean('Like, I went to the store.', { settings: s }), 'I went to the store.');
  // Not set off by commas, so they are real words.
  assert.equal(clean('I like it', { settings: s }), 'I like it.');
  assert.equal(clean('I mean it.', { settings: s }), 'I mean it.');
  assert.equal(clean('you know what I like about it', { settings: s }), 'You know what I like about it.');
  assert.equal(clean('it is kind of a big deal', { settings: s }), 'It is kind of a big deal.');
});

test('a restart keeps the finished copy, real repeats stay', () => {
  const s = settings();
  assert.equal(clean('I think we, I think we should go to the store', { settings: s }), 'I think we should go to the store.');
  assert.equal(clean('I want it to the to the point', { settings: s }), 'I want it to the point.');
  assert.equal(clean('Uh, I i think that that is fine', { settings: s }), 'I think that that is fine.');
  assert.equal(clean('I had had enough and um the the plan was good', { settings: s }), 'I had had enough and the plan was good.');
  assert.equal(clean('bye bye now', { settings: s }), 'Bye bye now.');
  assert.equal(clean('it is very very good', { settings: s }), 'It is very very good.');
  // Spoken punctuation between the copies means two sentences, not a restart.
  assert.equal(clean('go home period go home now', { settings: s }), 'Go home. Go home now.');
});

test('the filler phrase list can be changed in the settings file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-dict-'));
  const file = path.join(dir, 'd.json');
  fs.writeFileSync(file, JSON.stringify({ fillerPhrases: ['right'], replacements: {} }));
  const s = createDictationSettings({ defaultFile: file, overrideFile: path.join(dir, 'none.json') });
  assert.equal(clean('It is fine, right, and we go.', { settings: s }), 'It is fine and we go.');
  assert.equal(clean('It is fine, you know, and we go.', { settings: s }), 'It is fine, you know, and we go.');
});
