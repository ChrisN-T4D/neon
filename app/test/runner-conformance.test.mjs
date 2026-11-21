import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEmitter } from '../core/engines/runners/types.mjs';
import * as claude from '../core/engines/runners/claude.mjs';
import * as codex from '../core/engines/runners/codex.mjs';
import * as opencode from '../core/engines/runners/opencode.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const load = (f) => readFileSync(join(here, 'fixtures', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const run = (mod, id, klass, f, state) => load(f).flatMap((m) => mod.translate(m, makeEmitter({ runnerId: id, klass, session: 's' }), state));

// The same task ("call registry list_devices, answer with the count") recorded through each runner.
const runs = {
  claude: run(claude, 'claude-code', 'cloud', 'claude-registry-run.jsonl', { tools: new Map(), streamed: new Set() }),
  codex: run(codex, 'codex', 'cloud', 'codex-registry-run.jsonl', { tools: new Map() }),
  opencode: run(opencode, 'opencode', 'local', 'opencode-registry-run.jsonl', { started: false, model: 'local/deep' }),
};

// run.finished is excluded here: Claude and Codex emit it from their final stream message, OpenCode from process exit
// (covered in opencode-runner.test.mjs).
test('all three runners produce the same spine of events for the same task', () => {
  for (const [name, evs] of Object.entries(runs)) {
    const spine = evs.map((e) => e.type).filter((t) => ['run.started', 'tool.call', 'tool.result'].includes(t));
    assert.deepEqual(spine, ['run.started', 'tool.call', 'tool.result'], name);
    assert.ok(evs.some((e) => e.type === 'message' && e.data.role === 'assistant'), `${name} has an assistant message`);
  }
});

test('tool names, ok flag and actor class agree across runners', () => {
  for (const [name, evs] of Object.entries(runs)) {
    assert.equal(evs.find((e) => e.type === 'tool.call').data.tool, 'mcp__registry__list_devices', name);
    assert.equal(evs.find((e) => e.type === 'tool.result').data.ok, true, name);
  }
  assert.ok(runs.opencode.every((e) => e.actor.class === 'local'));
  assert.ok([...runs.claude, ...runs.codex].every((e) => e.actor.class === 'cloud'));
});
