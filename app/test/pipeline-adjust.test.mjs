// One plan that adapts (the owner, 2026-11-30): the envelope a plan card approves (core/pipeline/envelope.mjs), the rules for an
// adjustment (adjust.mjs), the plan's scope (contracts.mjs), the orchestrator's prompt, and the change card in the chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAdjust, describeOps } from '../core/pipeline/adjust.mjs';
import { commandInEnvelope, programsOf, programsOfAll, scopeOf, inScope } from '../core/pipeline/envelope.mjs';
import { checkPlan, parse } from '../core/pipeline/contracts.mjs';
import { defaultPipeline } from '../core/pipeline/config.mjs';
import { promptFor } from '../core/pipeline/prompts.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';

const step = (o) => ({ id: 's1', kind: 'code1', title: 'Add greet', spec: 'greet(name)', files: ['src/greet.js'], depends_on: [], state: 'pending', role: 'coder', currentRole: 'coder', checks: [{ type: 'command', run: 'node --test test/greet.test.js', expect_exit: 0 }, { type: 'diff_scope' }], ...o });
const job = (o = {}) => ({ id: 'job-a', lane: 'job', local: false, steps: [step(), step({ id: 's2', kind: 'docs', title: 'Docs', files: ['README.md'], depends_on: ['s1'], checks: [{ type: 'nonempty' }, { type: 'diff_scope' }] })],
  grant: { scope: ['README.md', 'src/'], programs: ['node', 'npm'] }, plan: { final_checks: [{ type: 'command', run: 'npm test' }] }, ...o });
const ctx = (j = job()) => ({ job: j, pipeline: defaultPipeline(), approved: new Set(j.grant.programs), isWalled: (p) => (p.startsWith('secrets/') ? 'secrets' : null) });

test('envelope: the programs a check runs, read through sh -c; the scope a plan works in', () => {
  assert.deepEqual([...programsOf(`sh -c "! grep -niE 'a|b' x.py"`)], ['grep']);
  assert.deepEqual([...programsOf(`sh -c "if python3 -c 'import pytest' 2>/dev/null; then python3 -m pytest -q; fi"`)], ['python3']);
  assert.deepEqual([...programsOf('cd sso && FOO=1 node x.js 2>&1 | tail -5')].sort(), ['node', 'tail']);
  assert.deepEqual([...programsOf('test -f a.sh && test -x b.sh && [ -d c ]')], [], 'test/[ flags are not treated as program names');
  assert.equal(programsOf(`sh -c 'unterminated`), null);
  assert.deepEqual([...programsOfAll(['npm test', `sh -c 'grep -q x a'`])].sort(), ['grep', 'npm']);
  assert.equal(commandInEnvelope(`sh -c 'grep -c x a'`, new Set(['grep'])), null);
  assert.match(commandInEnvelope(`sh -c 'rm -rf build'`, new Set(['grep'])), /runs rm, which this job's plan never ran/);
  assert.equal(commandInEnvelope('npm test', new Set()), null, 'what Neon always lets an assistant run is inside');
  assert.deepEqual(scopeOf({ steps: [{ files: ['grader_engine/config.py', 'docker-compose.yml'] }, { files: ['grader_engine/routes/grade.py', 'deploy/README.md'] }] }), ['deploy/', 'docker-compose.yml', 'grader_engine/']);
  assert.deepEqual(scopeOf({ scope: { paths: ['app/', '.'] }, steps: [] }), ['app/', '.']);
  assert.ok(inScope('src/a/b.js', ['src/'])); assert.ok(!inScope('srcx/a.js', ['src/'])); assert.ok(inScope('x.js', ['.'])); assert.ok(!inScope('../x', ['.']));
});

test('a plan may say where it works; its steps must stay inside', () => {
  const plan = { goal: 'g', repo: '/r', ship: { profile: 'r' }, steps: [{ id: 's1', kind: 'code1', title: 't', spec: 's', files: ['lib/a.js'], checks: [{ type: 'command', run: 'npm test' }] }] };
  assert.ok(parse('submit_plan', { ...plan, scope: { paths: ['src/'] } }).ok);
  assert.match(checkPlan({ ...plan, scope: { paths: ['src/'] } }, { pipeline: defaultPipeline() }).errors.join(' '), /lib\/a\.js is outside the plan's scope \(src\/\)/);
  assert.match(checkPlan({ ...plan, scope: { paths: ['../up/'] } }, { pipeline: defaultPipeline() }).errors.join(' '), /Scope: "\.\.\/up\/" must be a folder/);
  assert.deepEqual(checkPlan({ ...plan, scope: { paths: ['lib/'] } }, { pipeline: defaultPipeline() }).errors, []);
});

test('adjustments: inside the envelope they just apply; outside it, or a weaker check, they wait; stops go alone', () => {
  const ok = (actions) => checkAdjust({ reason: 'r', actions }, ctx());
  let r = ok([{ type: 'retry', step: 's1', guidance: 'g' }, { type: 'add_step', after: 's1', new_step: { id: 's3', kind: 'code1', title: 'Helper', spec: 'x', files: ['src/helper.js'], checks: [{ type: 'command', run: 'node --test test/helper.test.js' }] } }]);
  assert.deepEqual([r.errors, r.card, r.checkChanges], [[], null, []]);
  assert.equal(describeOps(r.ops), 'retry s1, add step s3 after s1');
  r = ok([{ type: 'add_step', new_step: { id: 's3', kind: 'code1', title: 'x', spec: 'x', files: ['lib/x.js'], checks: [{ type: 'command', run: 'ruby t.rb' }] } }]);
  assert.deepEqual([r.card.paths, r.card.commands], [['lib/x.js'], ['ruby t.rb']]);
  r = ok([{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: 'node --test test/other.test.js' }] }]);
  assert.deepEqual(r.checkChanges.map((c) => [c.step, c.before, c.after]), [['s1', ['node --test test/greet.test.js'], ['node --test test/other.test.js']]]);
  r = ok([{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: 'node --test test/greet.test.js' }, { type: 'command', run: 'node --check src/greet.js' }] }]);
  assert.deepEqual(r.checkChanges, [], 'a check added, none removed: stricter, so no review');
  r = ok([{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: `sh -c 'grep -n "K: \${K:-x}" a'` }] }]);
  assert.match(r.errors.join(' '), /the shell replaces \$\{K:-x\}/, 'the plan lint holds for adjustments too');
  r = ok([{ type: 'edit_step', step: 's1', checks: [{ type: 'command', run: 'node --test test/' }] }]);
  assert.match(r.errors.join(' '), /cannot take a folder \(test\/\)/, 'node --test folder lint holds for adjustments too');
  r = ok([{ type: 'change_done', final_checks: [{ type: 'command', run: 'node --test' }], why: 'w' }]);
  assert.deepEqual(r.card.finalChecks.map((c) => c.run), ['node --test']);
  assert.match(ok([{ type: 'give_up', why: 'w' }, { type: 'retry', step: 's1' }]).errors.join(' '), /go alone/);
  assert.deepEqual(ok([{ type: 'ask_user', question: 'q?' }]).stop, { kind: 'ask', text: 'q?' });
  const passed = checkAdjust({ reason: 'r', actions: [{ type: 'skip_step', step: 's1', why: 'w' }] }, ctx(job({ steps: [step({ state: 'passed' })] })));
  assert.match(passed.errors.join(' '), /step s1 is passed; to change its work, add a step after it/);
  assert.match(ok([{ type: 'add_step', new_step: { id: 's1', kind: 'docs', title: 'x', spec: 'x', files: ['README.md'], checks: [{ type: 'nonempty' }] } }]).errors.join(' '), /s1 is already used/);
  assert.match(ok([{ type: 'add_step', new_step: { id: 's9', kind: 'docs', title: 'x', spec: 'x', files: ['secrets/k'], checks: [{ type: 'nonempty' }] } }]).errors.join(' '), /behind a wall \(secrets\)/);
  assert.match(ok([{ type: 'retry', step: 's1' }, { type: 'skip_step', step: 's1', why: 'w' }]).errors.join(' '), /one action only/);
  const local = checkAdjust({ reason: 'r', actions: [{ type: 'add_step', new_step: { id: 's3', kind: 'ui', title: 'x', spec: 'x', files: ['src/a.css'], checks: [{ type: 'command', run: 'npm test' }] } }] }, ctx(job({ local: true })));
  assert.match(local.errors.join(' '), /must stay local/);
});

test('the orchestrator\'s adjust prompt has the evidence, the plan with its states, the envelope and the history', () => {
  const { system, prompt } = promptFor('adapt', { job: {}, role: {}, task: { goal: 'Point the grader at flash', version: 2, scope: ['app/'], programs: ['python3'], finalChecks: ['python3 -m pytest -q'],
    steps: [{ id: 'compose', kind: 'code1', title: 'Compose default', state: 'pending', files: ['docker-compose.yml'], checks: [`sh -c 'grep -n "M: \${M:-flash}" docker-compose.yml'`], spec: 's', lastProblem: 'exited 1' }],
    trigger: { kind: 'step_failed', text: 'step compose kept failing', defects: [{ what: 'grep exited 1' }] }, history: [{ version: 2, ops: 'retry compose', reason: 'flaky' }], budget: { adjustmentsLeft: 4, stepsLeft: 9 }, root: '/w', device: 'mainhost', branch: 'job/x' } });
  assert.match(system, /keeping one plan on track/);
  for (const re of [/What just happened: step compose kept failing/, /- grep exited 1/, /compose \[pending\] Compose default/, /last problem: exited 1/, /definition of done.*python3 -m pytest -q/, /scope\): app\//, /v2: retry compose \(because flaky\)/, /A check can be wrong too/, /4 adjustments/]) assert.match(prompt, re);
});

test('the chat: a change card with its reasons; No (or typed words) sends it back; each new version is a line', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-adjust-chat-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], answers = [];
  const control = { get: () => ({ id: 'job-a', card: { id: 'pcard-1' }, local: false }), answer: async (j, c, pick, o) => { answers.push([pick, o.note]); } };
  const chat = createPipelineChat({ publish: (s, ev) => { events.push(ev); return ev; }, control, store: createPipelineStore({ file: join(dir, 'p.json') }) });
  const j = { id: 'job-a', lane: 'job', local: false, steps: [], request: { text: 'x' } };
  chat.card({ id: 'pcard-1', job: j, kind: 'adjust', choices: ['approve', 'decline', 'cancel'], data: { reason: 'Needs a locale table.', ops: 'add step loc after s1', why: ['Action 1 (add_step): lib/locale.js is outside where the job may work (src/)'], paths: ['lib/locale.js'], commands: [] } });
  const q = events.at(-1).data;
  assert.equal(q.question, 'Job a wants to change its plan: Needs a locale table.');
  assert.deepEqual(q.options, ['Approve the change', 'No, find another way', 'Cancel the job']);
  assert.ok(q.details.includes('Would also work in: lib/locale.js')); assert.ok(q.details.includes('Then: add step loc after s1'));
  await chat.answer('pcard-1', { text: 'Put it in src/ instead.' }, 'owner');
  assert.deepEqual(answers.at(-1), ['decline', 'Put it in src/ instead.']); assert.equal(events.at(-1).data.text, 'Instead: Put it in src/ instead.');
  chat.progress({ ...j, steps: [{ id: 's1', title: 'Add greet', state: 'skipped', currentRole: 'coder' }] }, { type: 'amended', version: 3, ops: 'skip s1', reason: 'greet() is already there' });
  assert.equal(events.filter((e) => e.type === 'message').at(-1).data.text, 'Job a, plan v3: skip s1, because greet() is already there');
  assert.deepEqual(events.filter((e) => e.type === 'plan.set').at(-1).data.steps.slice(1, 2), [{ text: 'Add greet · skipped', status: 'done' }]);
});
