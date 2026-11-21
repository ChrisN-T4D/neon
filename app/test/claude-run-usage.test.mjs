import test from 'node:test';
import assert from 'node:assert/strict';
import { translate, tokenSummary } from '../core/engines/runners/claude.mjs';

const emit = (type, data) => ({ type, data });
const state = () => ({ tools: new Map(), streamed: new Set() });

test('tokenSummary: context from the last call, totals from the result, junk counts as 0, nothing in means nothing out', () => {
  assert.deepEqual(tokenSummary({ input_tokens: 10, cache_read_input_tokens: 5000, cache_creation_input_tokens: 200 }, { input_tokens: 30, cache_read_input_tokens: 15000, cache_creation_input_tokens: 200, output_tokens: 700 }),
    { contextTokens: 5210, inputTokens: 30, cacheReadTokens: 15000, cacheWriteTokens: 200, outputTokens: 700 });
  assert.deepEqual(tokenSummary({ input_tokens: 'x' }, null), { contextTokens: 0 });
  assert.deepEqual(tokenSummary(undefined, undefined), {});
});

test('run.finished carries usage from the last assistant message and the result totals', () => {
  const s = state();
  translate({ type: 'assistant', message: { content: [], usage: { input_tokens: 3, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: 5 } } }, emit, s);
  translate({ type: 'assistant', message: { content: [], usage: { input_tokens: 4, cache_read_input_tokens: 2000, cache_creation_input_tokens: 50, output_tokens: 9 } } }, emit, s);
  const [fin] = translate({ type: 'result', subtype: 'success', total_cost_usd: 0.12, usage: { input_tokens: 7, cache_read_input_tokens: 3000, cache_creation_input_tokens: 50, output_tokens: 14 } }, emit, s);
  assert.equal(fin.type, 'run.finished'); assert.equal(fin.data.costUsd, 0.12);
  assert.deepEqual(fin.data.usage, { contextTokens: 2054, inputTokens: 7, cacheReadTokens: 3000, cacheWriteTokens: 50, outputTokens: 14 });
});

test('a result with no usage anywhere still finishes cleanly with no usage field', () => {
  const [fin] = translate({ type: 'result', subtype: 'success' }, emit, state());
  assert.equal(fin.type, 'run.finished'); assert.equal('usage' in fin.data, false);
});
