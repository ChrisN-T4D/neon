// Jobs belong to projects (docs/NEON-PROJECTS-PLAN.md, phase 1 step 5): the runner stamps job.projectId from the plan's repo, and the
// pipeline's chat layer sends a job's cards, answers, checklist and lines to the session routing picks (main until projects routing is on).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';

const PLAN = { goal: 'Add greet(name)', repo: '/home/owner/demo', ship: { profile: 'demo' }, final_checks: [{ type: 'command', run: 'npm test' }],
  steps: [{ id: 's1', kind: 'code1', title: 'Add greet', spec: 'greet(name)', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test test/greet.test.js' }] }] };

function world(t, { projectOf, sessionFor } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'projects-pipeline-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], runs = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  let chat; let n = 0;
  const ports = {
    run: async ({ run, key }) => { let end; runs.push({ ...run, key, scope: keyring.resolve(key)?.pipeline, end: () => end({ ok: true }) }); return { done: new Promise((r) => { end = r; }) }; },
    card: async (c) => { const id = `pcard-${++n}`; chat.card({ ...c, id }); return id; },
    progress: (job, change) => chat.progress(job, change),
    worktree: { create: async (j) => ({ device: 'mainhost', root: `/home/owner/neon-jobs/${j.id}`, branch: `job/${j.id}` }), commit: async () => {}, discard: async () => {} },
    checks: async ({ checks }) => ({ results: checks.map((c) => ({ run: c.run, exit: 0, output: 'ok' })) }), diff: async ({ step }) => step.files.map((path) => ({ path, added: 1, removed: 0 })),
    ship: async () => ({ ok: true, text: 'Committed on branch job/x.' }),
    ...(projectOf ? { projectOf } : {}),
  };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  chat = createPipelineChat({ publish: (session, ev) => { events.push({ session, ...ev }); return ev; }, control, store, ...(sessionFor ? { sessionFor } : {}) });
  return { events, control, chat, last: (p) => runs.filter((r) => r.purpose === p).at(-1) };
}

test('a planned job carries its project, and its card, answer and checklist go to that project\'s session', async (t) => {
  const w = world(t, { projectOf: (repo) => (repo === '/home/owner/demo' ? 'demo' : null), sessionFor: (job) => (job.projectId ? `proj-${job.projectId}` : 'main') });
  const id = await w.chat.command('job', 'add greet(name)', 'owner'); await w.control.settled(id);
  // Before the plan names a repo the job has no project: the /job line and the planning note are in the main chat.
  assert.ok(w.events.filter((e) => e.type === 'message').every((e) => e.session === 'main'));
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  assert.equal(w.control.get(id).projectId, 'demo');
  const card = w.events.find((e) => e.type === 'ask.question');
  assert.equal(card.session, 'proj-demo');
  await w.chat.answer(card.data.askId, { choice: 'Approve' }, 'owner'); await w.control.settled(id);
  const answer = w.events.find((e) => e.type === 'ask.answer' && e.data.askId === card.data.askId);
  assert.equal(answer.session, 'proj-demo');
  const perm = w.events.filter((e) => e.type === 'ask.question').at(-1);
  assert.notEqual(perm.data.askId, card.data.askId); assert.equal(perm.session, 'proj-demo', 'its permissions card goes to the project too');
  await w.chat.answer(perm.data.askId, { choice: 'Approve and start' }, 'owner'); await w.control.settled(id);
  const rows = w.events.filter((e) => e.type === 'plan.set');
  assert.ok(rows.length > 0); assert.ok(rows.every((e) => e.session === 'proj-demo'));
});

test('without a project (or with routing in main) everything stays in the main chat, as before', async (t) => {
  const w = world(t, { projectOf: () => null });
  const id = await w.chat.command('job', 'add greet(name)', 'owner'); await w.control.settled(id);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  assert.equal(w.control.get(id).projectId, null);
  assert.ok(w.events.every((e) => e.session === 'main'));
});

test('a runner without the projectOf port still works (older wiring): projectId is null', async (t) => {
  const w = world(t);
  const id = await w.chat.command('job', 'add greet(name)', 'owner'); await w.control.settled(id);
  await w.control.submit(w.last('plan').scope, 'submit_plan', PLAN); w.last('plan').end(); await w.control.settled(id);
  assert.equal(w.control.get(id).projectId, null);
});
