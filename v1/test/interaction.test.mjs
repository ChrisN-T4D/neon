import test from 'node:test';
import assert from 'node:assert/strict';
import { createInteraction } from '../src/engines/interaction.mjs';
import { createOpenCodeTools } from '../src/engines/opencode-tools.mjs';
import { engineDriver, engineCapabilities } from '../src/engines/capabilities.mjs';

test('native call IDs distinguish repeated tools, out-of-order results and replay', () => {
  const normalize = createInteraction('turn');
  const text = normalize({ type: 'text_delta', text: 'Before' });
  assert.equal(normalize({ type: 'text_delta', text: '.' }).blockId, text.blockId);
  normalize({ type: 'tool_use', id: 'a', name: 'read' });
  normalize({ type: 'tool_use', id: 'b', name: 'read', parentId: 'a' });
  assert.equal(normalize({ type: 'tool_use', id: 'a', name: 'read' }), null);
  assert.equal(normalize({ type: 'tool_result', id: 'b', isError: true }).name, 'read');
  assert.equal(normalize({ type: 'tool_result', id: 'b' }), null);
  assert.equal(normalize({ type: 'tool_result', name: 'read' }).id, 'a');
  assert.equal(normalize({ type: 'tool_result', id: 'unknown' }), null);
  assert.notEqual(normalize({ type: 'text_delta', text: 'After' }).blockId, text.blockId);
});

test('thinking, text and explicit native message boundaries remain separate', () => {
  const normalize = createInteraction('turn');
  const events = [
    { type: 'thinking_delta', text: 'Thinking', blockId: 'thought' },
    { type: 'text_delta', text: 'One', blockId: 'one' },
    { type: 'text_delta', text: 'Two', blockId: 'two' },
  ].map(normalize);
  assert.equal(new Set(events.map((e) => e.blockId)).size, 3);
  assert.ok(events.every((e) => e.runId === 'turn'));
});

test('OpenCode execute snapshots show nested repeated calls once and preserve failures', () => {
  const events = [], tools = createOpenCodeTools((ev) => events.push(ev));
  tools('session.tool.input.started', { id: 'wrapper', name: 'execute' });
  tools('session.tool.called', { id: 'wrapper' });
  const snapshot = { id: 'wrapper', metadata: { toolCalls: [
    { tool: 'shell.read', status: 'completed' },
    { tool: 'shell.read', status: 'failed', error: { message: 'missing' } },
    { tool: 'shell.write', status: 'running' },
  ] } };
  tools('session.tool.progress', snapshot);
  tools('session.tool.progress', snapshot);
  tools('session.tool.success', { id: 'wrapper', content: [] });
  assert.equal(events.filter((e) => e.type === 'tool_use').length, 4);
  const children = events.filter((e) => e.parentId === 'wrapper');
  assert.deepEqual(children.map((e) => e.name), ['mcp__shell__read', 'mcp__shell__read', 'mcp__shell__write']);
  const results = events.filter((e) => e.type === 'tool_result');
  assert.equal(results.find((e) => e.id === children[1].id).isError, true);
  assert.equal(results.find((e) => e.id === children[2].id).status, 'incomplete');
});

test('built-in legacy drivers upgrade while custom CLI commands stay text-only', () => {
  for (const id of ['codex', 'gemini', 'qwen']) {
    const spec = { id, driver: 'generic', argsTemplate: id === 'codex' ? ['exec', '{prompt}'] : ['-p', '{prompt}'] };
    assert.equal(engineDriver(spec), id);
    assert.equal(engineCapabilities(spec).structuredTools, true);
    assert.equal(engineCapabilities(spec).steering, false);
    assert.equal(engineDriver({ ...spec, structuredOutput: false }), 'generic');
    assert.equal(engineDriver({ ...spec, argsTemplate: ['custom', '{prompt}'] }), 'generic');
  }
  assert.equal(engineCapabilities({ driver: 'generic' }).structuredTools, false);
});
