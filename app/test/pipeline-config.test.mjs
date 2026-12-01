// The pipeline's settings and their validator (core/pipeline/config.mjs): the same rules Settings > Pipeline will show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PIPELINE, STEP_KINDS, createPipelineStore, defaultPipeline, validatePipeline } from '../core/pipeline/config.mjs';

const levels = (issues, level) => issues.filter((i) => i.level === level).map((i) => i.text);

test('the default pipeline is valid, every step kind has a worker, and the notes are the expected ones', () => {
  const issues = validatePipeline(defaultPipeline(), { down: { agy: 'not signed in yet' } });
  assert.deepEqual(levels(issues, 'error'), []);
  assert.deepEqual(levels(issues, 'warn'), []);
  assert.match(levels(issues, 'info').join('\n'), /Antigravity \(Gemini\) is not signed in yet, so Researcher steps go to its fallback \(Codex coder\)/);
  for (const k of STEP_KINDS) assert.ok(DEFAULT_PIPELINE.roles[DEFAULT_PIPELINE.routes[k]].worker, `${k} goes to a worker`);
  assert.equal(Object.isFrozen(DEFAULT_PIPELINE), true);
});

test('errors: a cloud decider, a missing route, a self-fallback, a fallback loop, a missing core role, bad limits', () => {
  const c = defaultPipeline();
  c.roles.decider.engine = 'claude';
  delete c.routes.tables;
  c.roles.designer.fallback = 'designer';
  c.roles.coder.fallback = 'codexcoder'; c.roles.codexcoder.fallback = 'coder';
  c.fix.files = 0; c.replans = 5;
  const errors = levels(validatePipeline(c), 'error').join('\n');
  assert.match(errors, /decider reads every message.*local model/);
  assert.match(errors, /No role does “Tables and data” steps/);
  assert.match(errors, /Designer and writer falls back to itself/);
  assert.match(errors, /Fallback loop: Coder → Codex coder → Coder/);
  assert.match(errors, /Quick-fix limits/);
  assert.match(errors, /Re-plans must be 0, 1 or 2/);
  const d = defaultPipeline(); delete d.roles.fixer;
  assert.match(levels(validatePipeline(d), 'error').join('\n'), /The fixer role is missing/);
  const r = defaultPipeline(); r.routes.code1 = 'reviewer';
  assert.match(levels(validatePipeline(r), 'error').join('\n'), /steps go to Reviewer, which isn't a worker role/);
});

test('warnings: a text fixer, loose fix limits, a panel that repeats the thinker, a same-model fallback, multi-file code on a text worker', () => {
  const c = defaultPipeline();
  c.roles.fixer.engine = 'local'; c.roles.fixer.model = 'strata';
  c.fix.files = 8;
  c.panel.push('codex:gpt-6-sol');
  c.roles.designer.engine = 'codex'; c.roles.designer.model = 'gpt-6-sol'; c.roles.designer.fallback = 'codexcoder';
  c.routes.codeN = 'coder';
  const warns = levels(validatePipeline(c), 'warn').join('\n');
  assert.match(warns, /fixer has to search the repo/);
  assert.match(warns, /loose for a quick fix/);
  assert.match(warns, /panel includes the thinker’s own model/);
  assert.match(warns, /Designer and writer falls back to the same model/);
  assert.match(warns, /Coder is a text worker that returns one patch/);
});

test('the store: version 0 is the default; a save validates, bumps the version, keeps history, and old versions stay readable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-store-')); const file = join(dir, 'pipeline.json');
  try {
    const s = createPipelineStore({ file, now: () => new Date('2026-11-29T12:00:00Z') });
    assert.equal(s.get().version, 0);
    const c = s.get().config; c.roles.orchestrator.model = 'claude-fable-5-2';
    assert.equal(s.save(c, { by: 'owner' }), 1);
    assert.equal((statSync(file).mode & 0o777).toString(8), '600');
    assert.equal(s.get().config.roles.orchestrator.model, 'claude-fable-5-2');
    assert.equal(s.at(0).roles.orchestrator.model, 'claude-sonnet-5-5', 'a job that started on version 0 keeps it');
    const bad = s.get().config; bad.roles.decider.engine = 'codex';
    assert.throws(() => s.save(bad), /decider reads every message/);
    assert.equal(createPipelineStore({ file }).get().version, 1, 'reloads from disk');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
