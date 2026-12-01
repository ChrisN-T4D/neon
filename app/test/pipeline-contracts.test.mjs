// The submit_* contracts and the pipeline's own rules for plans, scopes and diffs (core/pipeline/contracts.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { SUBMIT_TOOLS, checkDiff, checkPlan, checkScope, cleanPath, parse, toolDefs } from '../core/pipeline/contracts.mjs';
import { defaultPipeline } from '../core/pipeline/config.mjs';

const step = (o = {}) => ({ id: 's1', kind: 'code1', title: 'Add greet()', spec: 'export function greet(name)', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test test/greet.test.js' }], ...o });
const plan = (steps = [step()], o = {}) => ({ goal: 'Add a greeting', repo: '/home/owner/demo', steps, ship: { profile: 'demo' }, ...o });

test('schemas: every submit tool has a definition; bad shapes come back as readable errors', () => {
  assert.deepEqual(toolDefs(SUBMIT_TOOLS).map((t) => t.name), SUBMIT_TOOLS);
  assert.equal(parse('submit_plan', plan()).ok, true);
  const bad = parse('submit_plan', { goal: '', repo: '/x', steps: [{ id: 'S 1', kind: 'magic', title: 't', spec: 's', checks: [] }], ship: {}, extra: 1 });
  assert.equal(bad.ok, false);
  const text = bad.errors.join('\n');
  for (const want of [/\/goal must NOT have fewer than 1 characters/, /\/steps\/0\/id must match pattern/, /\/steps\/0\/kind must be equal to one of the allowed values: code1/, /\/steps\/0\/checks must NOT have fewer than 1 items/, /\/ship must have required property 'profile'/, /must NOT have additional properties \(extra\)/]) assert.match(text, want);
  assert.equal(parse('submit_review', { verdict: 'fail', defects: [{ severity: 'major', what: 'off by one' }] }).ok, true);
  assert.equal(parse('submit_scope', { repo: '/r', files: ['a.js'], est_lines: 4, new_deps: false, migration: false, change: 'fix a typo' }).ok, true);
  assert.equal(parse('decider', { lane: 'fix', consult: null, build: false, confidence: 0.8, why: 'one small change' }).ok, true);
  assert.equal(parse('decider', { lane: 'deploy', consult: 'bard', build: 'yes', confidence: 2, why: '' }).ok, false);
});

test('checkPlan: Neon assigns roles from the routes table, sets review from the review kinds, and adds diff_scope', () => {
  const pipeline = defaultPipeline();
  const { errors, steps } = checkPlan(plan([step(), step({ id: 's2', kind: 'docs', files: ['README.md'], depends_on: ['s1'], checks: [{ type: 'nonempty' }] }), step({ id: 's3', kind: 'codeN', files: ['a.js', 'b.js'], depends_on: ['s2'] })]), { pipeline });
  assert.deepEqual(errors, []);
  assert.deepEqual(steps.map((s) => [s.id, s.role, s.review]), [['s1', 'coder', true], ['s2', 'coder', false], ['s3', 'stratahigh', true]]);
  assert.deepEqual(steps[0].checks, [{ type: 'command', run: 'node --test test/greet.test.js', expect_exit: 0 }, { type: 'diff_scope' }]);
});

test('checkPlan: the rules a schema cannot express', () => {
  const pipeline = defaultPipeline();
  const errs = (p, o) => checkPlan(p, { pipeline, ...o }).errors.join('\n');
  assert.match(errs(plan([step({ files: ['a.js', 'b.js'] })])), /one-file code step lists exactly one file/);
  assert.match(errs(plan([step({ files: [] })])), /must list the files it changes/);
  assert.match(errs(plan([step({ checks: [{ type: 'diff_scope' }] })])), /add a check that proves the step worked[\s\S]*code step needs at least one command check/);
  assert.match(errs(plan([step({ files: ['../etc/passwd'] })])), /must be a path inside the repo/);
  assert.match(errs(plan([step({ files: ['/etc/passwd'] })])), /must be a path inside the repo/);
  assert.match(errs(plan([step({ files: ['secrets/x.json'] })]), { isWalled: (p) => (p.startsWith('secrets/') ? 'secrets' : null) }), /secrets\/x.json is behind a wall \(secrets\)/);
  assert.match(errs(plan([step({ depends_on: ['s2'] }), step({ id: 's2' })])), /depends on s2, which isn't an earlier step/);
  assert.match(errs(plan([step(), step()])), /the id is used twice/);
  assert.match(errs(plan(Array.from({ length: 13 }, (_, i) => step({ id: `s${i}` })))), /13 steps; the limit for one job is 12/);
  assert.match(errs(plan([step({ kind: 'research', files: ['notes.md'], checks: [{ type: 'nonempty' }] })]), { local: true }), /must stay local, but research steps go to Researcher, a cloud role/);
  assert.match(errs(plan([step({ checks: [{ type: 'command' }] })])), /a command check needs "run"/);
  assert.match(errs(plan([step()], { replaces: 's1' })), /"replaces" is only for re-planning/);
});

test('checkPlan in a re-plan: it must name the step it replaces, keep to 5 steps, and not reuse other ids', () => {
  const pipeline = defaultPipeline(), replan = { stepId: 's2', existingIds: ['s1', 's2', 's3'] };
  assert.deepEqual(checkPlan(plan([step({ id: 's2b', depends_on: ['s1'] })], { replaces: 's2' }), { pipeline, replan }).errors, []);
  assert.match(checkPlan(plan([step({ id: 's3' })], { replaces: 's2' }), { pipeline, replan }).errors.join('\n'), /s3: the id is used twice/);
  assert.match(checkPlan(plan([step({ id: 'x' })]), { pipeline, replan }).errors.join('\n'), /must say which step it replaces: "replaces": "s2"/);
});

test('checkScope and checkDiff: a quick fix stays small, on its declared files', () => {
  const limits = { files: 3, lines: 60 };
  const scope = (o) => ({ repo: '/r', files: ['a.js'], est_lines: 10, new_deps: false, migration: false, change: 'fix', ...o });
  assert.deepEqual(checkScope(scope(), limits), { fits: true, reasons: [] });
  assert.deepEqual(checkScope(scope({ files: ['a', 'b', 'c', 'd'], est_lines: 90, new_deps: true, migration: true }), limits).reasons,
    ['it changes 4 files (a quick fix changes at most 3)', 'about 90 lines change (a quick fix changes at most 60)', 'it needs a new package', 'it changes a database schema']);
  assert.match(checkScope(scope({ files: ['../x'] }), limits).reasons.join(), /isn't a path inside the repo/);
  assert.deepEqual(checkDiff([{ path: 'a.js', added: 5, removed: 2 }], { files: ['a.js'], maxLines: 60 }), { ok: true, reasons: [], lines: 7 });
  const over = checkDiff([{ path: 'a.js', added: 50, removed: 20 }, { path: 'b.js', added: 1, removed: 0 }], { files: ['a.js'], maxLines: 60, maxFiles: 1 });
  assert.deepEqual(over.reasons, ['it changed files outside its scope: b.js', '71 lines changed (the limit is 60)', '2 files changed (the limit is 1)']);
  assert.equal(cleanPath('a/./b'), false); assert.equal(cleanPath('a//b'), false); assert.equal(cleanPath('a\\b'), false); assert.equal(cleanPath('src/a.js'), true);
});

test('plan lint: a check whose double quotes the shell expands can never match, so the plan goes back (job 5e88d8ad00\'s compose check)', async () => {
  const { checkPlan, shellExpansions } = await import('../core/pipeline/contracts.mjs');
  const { defaultPipeline } = await import('../core/pipeline/config.mjs');
  assert.deepEqual(shellExpansions(`sh -c 'grep -n "GRADER_LLM_MODEL: \${GRADER_LLM_MODEL:-flash}" docker-compose.yml'`), ['${GRADER_LLM_MODEL:-flash}']);
  assert.deepEqual(shellExpansions(`grep -nF 'GRADER_LLM_MODEL: \${GRADER_LLM_MODEL:-flash}' docker-compose.yml`), []);
  assert.deepEqual(shellExpansions('grep -n "MODEL: $MODEL" a.yml'), ['$MODEL']);
  assert.deepEqual(shellExpansions(`grep -n '"$X"' a.yml`), [], 'single quotes at the top: literal');
  assert.deepEqual(shellExpansions(`bash -lc 'test "$HOME" = x'`), ['$HOME'], 'a script for another shell is parsed again');
  assert.deepEqual(shellExpansions('test "$(node -v)" != ""'), [], 'command substitution is left alone');
  assert.deepEqual(shellExpansions('echo "cost \\$5"'), []);
  const step = (run) => ({ id: 's1', kind: 'code1', title: 't', spec: 's', files: ['docker-compose.yml'], checks: [{ type: 'command', run }] });
  const plan = (run, fin = []) => ({ goal: 'g', repo: '/home/owner/demo', ship: { profile: 'demo' }, steps: [step(run)], final_checks: fin });
  const bad = checkPlan(plan(`sh -c 'grep -n "KEY: \${KEY:-flash}" docker-compose.yml'`), { pipeline: defaultPipeline() });
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0], /^Step s1: in `sh -c .*` the shell replaces \$\{KEY:-flash\} inside double quotes .* can never pass\. To match text literally, put it in single quotes \(and use grep -F\), without an sh -c wrapper.*grep -nF 'KEY: \$\{KEY:-default\}' file$/);
  assert.deepEqual(checkPlan(plan(`grep -nF 'KEY: \${KEY:-flash}' docker-compose.yml`), { pipeline: defaultPipeline() }).errors, []);
  assert.match(checkPlan(plan('npm test', [{ type: 'command', run: 'grep -q "$X" a' }]), { pipeline: defaultPipeline() }).errors[0], /^A final check: in `grep -q "\$X" a`/);
});

test('plan lint: node --test with a folder path fails on Node 22 (MODULE_NOT_FOUND), so the plan goes back (job b37d458dc6)', async () => {
  const { checkPlan, nodeTestArgs, nodeTestDirArgs } = await import('../core/pipeline/contracts.mjs');
  const { defaultPipeline } = await import('../core/pipeline/config.mjs');
  assert.deepEqual(nodeTestArgs('node --test railway/strata/test/'), ['railway/strata/test/']);
  assert.deepEqual(nodeTestDirArgs('node --test railway/strata/test/'), ['railway/strata/test/']);
  assert.deepEqual(nodeTestDirArgs(`node --test 'railway/strata/test/*.test.mjs'`), []);
  assert.deepEqual(nodeTestDirArgs('node --import tsx --test services/common/test/notifier.test.ts'), []);
  assert.deepEqual(nodeTestDirArgs('node --test 2>&1'), []);
  const step = (run) => ({ id: 's1', kind: 'code1', title: 't', spec: 's', files: ['a.mjs'], checks: [{ type: 'command', run }] });
  const plan = (run, fin = []) => ({ goal: 'g', repo: '/home/owner/demo', ship: { profile: 'demo' }, steps: [step(run)], final_checks: fin });
  const bad = checkPlan(plan('node --test railway/strata/test/', [{ type: 'command', run: 'node --test railway/strata/test/' }]), { pipeline: defaultPipeline() });
  assert.equal(bad.errors.length, 2);
  assert.match(bad.errors[0], /^Step s1: .*cannot take a folder \(railway\/strata\/test\/\) on Node 22.*node --test 'railway\/strata\/test\/\*\.test\.mjs'$/);
  assert.match(bad.errors[1], /^A final check: .*cannot take a folder \(railway\/strata\/test\/\)/);
  assert.deepEqual(checkPlan(plan(`node --test 'railway/strata/test/*.test.mjs'`), { pipeline: defaultPipeline() }).errors, []);
});
