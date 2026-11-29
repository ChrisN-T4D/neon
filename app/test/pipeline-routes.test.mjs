// /pipeline/jobs (core/server/routes/pipeline.mjs): the owner or the operator key starts jobs, reads them, answers their
// cards and cancels them. The operator key reaches nothing else; an engine's key can't drive the pipeline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';

const PLAN = { goal: 'Add greet', repo: '/home/owner/demo', ship: { profile: 'demo' }, steps: [{ id: 's1', kind: 'code1', title: 'Add greet', spec: 'greet(name)', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test' }] }] };

test('/pipeline/jobs: start from a hand-written plan, read it, answer its card, cancel; only the owner or the operator key', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-routes-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runs = [], keyring = createKeyring();
  const ports = { run: async ({ run }) => { runs.push(run); return { done: new Promise(() => {}) }; }, card: async ({ kind }) => `card-${kind}`, worktree: { create: async (j) => ({ device: 'mainhost', root: `/home/owner/neon-jobs/${j.id}`, branch: `job/${j.id}` }), commit: async () => {}, discard: async () => {} }, checks: async () => ({ results: [] }), diff: async () => [], ship: async () => ({ ok: true }) };
  const control = createPipeline({ dir: join(dir, 'jobs'), store: createPipelineStore({ file: join(dir, 'p.json') }), keyring, ports });
  const srv = createSessionServer({ dir, tokens: { op: { user: 'operator', kind: 'operator', scope: 'pipeline' }, eng: { user: 'codex', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } }, pipeline: { ...control.mcp, control } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json().catch(() => null) }; };

  const bad = await call('op', 'POST', '/pipeline/jobs', { lane: 'job', plan: { ...PLAN, steps: [{ ...PLAN.steps[0], files: ['a.js', 'b.js'] }] } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /The plan isn't valid: .*one-file code step lists exactly one file/);
  const made = await call('op', 'POST', '/pipeline/jobs', { lane: 'job', plan: PLAN });
  assert.equal(made.status, 201);
  const id = made.body.job.id;
  assert.equal(made.body.job.state, 'awaiting_plan_card');
  assert.deepEqual(made.body.job.card, { id: 'card-plan', kind: 'plan', choices: ['approve', 'approve_ask_ship', 'change', 'cancel'], data: made.body.job.card.data });
  assert.deepEqual(made.body.job.steps.map((s) => [s.id, s.role]), [['s1', 'coder']]);
  assert.equal(runs.length, 0, 'a hand-written plan needs no orchestrator run');
  const list = await call('op', 'GET', '/pipeline/jobs'); assert.deepEqual(list.body.jobs.map((j) => j.id), [id]);
  const one = await call('op', 'GET', `/pipeline/jobs/${id}`); assert.ok(one.body.events.some((e) => e.type === 'state' && e.to === 'awaiting_plan_card'));
  assert.match((await call('op', 'POST', `/pipeline/jobs/${id}/answer`, { card: 'card-plan', choice: 'ship it' })).body.error, /isn't a choice on a plan card/);
  assert.match((await call('op', 'POST', `/pipeline/jobs/${id}/answer`, { card: 'old', choice: 'approve' })).body.error, /no longer current/);
  const ok = await call('op', 'POST', `/pipeline/jobs/${id}/answer`, { card: 'card-plan', choice: 'approve' });
  assert.equal(ok.body.job.state, 'executing'); assert.equal(runs.at(-1).purpose, 'work');
  const cancelled = await call('op', 'POST', `/pipeline/jobs/${id}/cancel`);
  assert.equal(cancelled.body.job.state, 'cancelled'); assert.equal(cancelled.body.job.outcome.text, 'Cancelled by operator.');
  // The operator key reaches nothing but /pipeline/*, and an engine's key can't drive the pipeline.
  assert.equal((await call('op', 'GET', '/sessions')).status, 403);
  assert.equal((await call('op', 'POST', '/mcp/shell', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 403);
  assert.equal((await call('eng', 'GET', '/pipeline/jobs')).status, 403);
  assert.equal((await call('nobody', 'GET', '/pipeline/jobs')).status, 401);
});
