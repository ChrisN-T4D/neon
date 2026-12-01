// Tests for research excerpt chunking, scoring, and selection.
// Covers term normalization, page splitting, ranking, and budget caps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkPages, scoreChunks, pickChunks, terms, STOP } from '../core/research/excerpts.mjs';

test('terms normalizes words', () => {
  assert.deepStrictEqual(terms('What does the Structural Model say about BOUNDARIES?'), ['structural', 'model', 'say', 'boundarie']);
  assert.deepStrictEqual(terms('Models of class'), ['model', 'class']);
  assert.deepStrictEqual(terms('an ox by me'), []);
  assert.ok(STOP.has('the'));
});

test('chunkPages collapses whitespace and skips empty pages', () => {
  const chunks = chunkPages('/a.txt', ['  Hello   world  ', '', 'Page three']);
  assert.deepStrictEqual(chunks, [
    { file: '/a.txt', page: 1, text: 'Hello world' },
    { file: '/a.txt', page: 3, text: 'Page three' }
  ]);
});

test('chunkPages splits long pages with overlap', () => {
  const words = [];
  for (let i = 0; i < 600; i++) words.push(`w${i}`);
  const page = words.join(' ');
  const chunks = chunkPages('/long.txt', [page], { size: 1500, overlap: 200 });

  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.strictEqual(c.page, 1);
    assert.ok(c.text.length <= 1500);
    assert.ok(!c.text.startsWith(' '));
    assert.ok(!c.text.endsWith(' '));
  }

  const lastWord = words[words.length - 1];
  assert.ok(chunks[chunks.length - 1].text.endsWith(lastWord));

  for (let i = 0; i < chunks.length - 1; i++) {
    const lastChunkWords = chunks[i].text.split(' ');
    const lastWord = lastChunkWords[lastChunkWords.length - 1];
    assert.ok(chunks[i + 1].text.includes(lastWord));
  }
});

test('scoreChunks ranks matching passage first and returns new array', () => {
  const chunks = chunkPages('/book.pdf', [
    'Experiential models: Satir and Whitaker',
    'The structural model: Minuchin on boundaries and subsystems'
  ]);
  const scored = scoreChunks(chunks, 'What does the structural model say about boundaries?');

  assert.strictEqual(scored[0].page, 2);
  assert.ok(scored[0].score > scored[1].score);
  assert.ok(chunks[0].score === undefined);
});

test('pickChunks respects budget and per-file cap', () => {
  const chunks = [];
  for (let i = 0; i < 10; i++) chunks.push({ file: '/a', page: 1, text: 'x'.repeat(1000), score: 5 });
  for (let i = 0; i < 3; i++) chunks.push({ file: '/b', page: 1, text: 'y'.repeat(1000), score: 4 });

  const picked = pickChunks(chunks, { budget: 5000, maxPerFile: 3 });
  assert.ok(picked.length <= 5);
  let totalLen = 0;
  let aCount = 0;
  for (const c of picked) {
    totalLen += c.text.length;
    if (c.file === '/a') aCount++;
    assert.strictEqual(c.n, picked.indexOf(c) + 1);
  }
  assert.ok(totalLen <= 5000);
  assert.ok(aCount <= 3);

  const zeroScore = [{ file: '/z', page: 1, text: 'test', score: 0 }];
  assert.deepStrictEqual(pickChunks(zeroScore, { budget: 100 }), []);

  const bigChunk = [{ file: '/big', page: 1, text: 'z'.repeat(9000), score: 1 }];
  const pickedBig = pickChunks(bigChunk, { budget: 5000 });
  assert.strictEqual(pickedBig.length, 1);
  assert.strictEqual(pickedBig[0].text.length, 5000);
});
