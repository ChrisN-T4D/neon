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
  assert.match((await call('op', 'POST', `/pipeline/jobs/${id}/answer`, { card: 'card-plan', choice: 'ship it' })).body.error, /isn't a choice on this plan card/);
  assert.match((await call('op', 'POST', `/pipeline/jobs/${id}/answer`, { card: 'old', choice: 'approve' })).body.error, /no longer current/);
  const planned = await call('op', 'POST', `/pipeline/jobs/${id}/answer`, { card: 'card-plan', choice: 'approve' });
  assert.deepEqual([planned.body.job.state, planned.body.job.card.kind, planned.body.job.card.choices], ['awaiting_permissions_card', 'permissions', ['approve', 'change', 'cancel']]);
  const ok = await call('op', 'POST', `/pipeline/jobs/${id}/answer`, { card: 'card-permissions', choice: 'approve' });
  assert.equal(ok.body.job.state, 'executing'); assert.equal(runs.at(-1).purpose, 'work');
  const cancelled = await call('op', 'POST', `/pipeline/jobs/${id}/cancel`);
  assert.equal(cancelled.body.job.state, 'cancelled'); assert.equal(cancelled.body.job.outcome.text, 'Cancelled by operator.');
  // The operator key reaches nothing but /pipeline/*, and an engine's key can't drive the pipeline.
  assert.equal((await call('op', 'GET', '/sessions')).status, 403);
  assert.equal((await call('op', 'POST', '/mcp/shell', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 403);
  assert.equal((await call('eng', 'GET', '/pipeline/jobs')).status, 403);
  assert.equal((await call('nobody', 'GET', '/pipeline/jobs')).status, 401);
});

test('/pipeline/config: Settings > Pipeline reads, checks with the runner\'s own validator, and saves versions; owner only', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-config-route-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createPipelineStore({ file: join(dir, 'p.json') });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, op: { user: 'operator', kind: 'operator', scope: 'pipeline' } }, pipeline: { keys: { resolve: () => undefined }, toolDefs: () => [], submit: async () => '', store, engineDown: () => ({ agy: 'not signed in yet' }) } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json() }; };
  const got = await call('ui-1', 'GET', '/pipeline/config');
  assert.equal(got.status, 200); assert.equal(got.body.version, 0);
  assert.deepEqual(got.body.engines.claude.models, ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5']);
  assert.equal(got.body.engines.agy.down, 'not signed in yet'); assert.equal(got.body.kinds.length, 9);
  assert.match(got.body.issues.map((i) => i.text).join(), /Antigravity \(Gemini\) is not signed in yet/);
  assert.deepEqual(got.body.defaults.roles.orchestrator.model, 'claude-sonnet-5-5');
  const cfg = structuredClone(got.body.config); cfg.roles.decider.engine = 'claude'; cfg.roles.decider.model = 'claude-haiku-5-5';
  const checked = await call('ui-1', 'POST', '/pipeline/config/check', { config: cfg });
  assert.match(checked.body.issues.filter((i) => i.level === 'error').map((i) => i.text).join(), /decider reads every message/);
  const refused = await call('ui-1', 'PUT', '/pipeline/config', { version: 0, config: cfg });
  assert.equal(refused.status, 400); assert.match(refused.body.error, /decider reads every message/);
  const good = structuredClone(got.body.config); good.roles.orchestrator.model = 'claude-fable-5-2';
  assert.match((await call('ui-1', 'PUT', '/pipeline/config', { version: 0, config: { ...good, roles: { ...good.roles, codexcoder: { ...good.roles.codexcoder, model: 'gpt-9' } } } })).body.error, /gpt-9 isn't a model of codex/);
  const saved = await call('ui-1', 'PUT', '/pipeline/config', { version: 0, config: good });
  assert.equal(saved.status, 200); assert.equal(saved.body.version, 1); assert.equal(store.get().config.roles.orchestrator.model, 'claude-fable-5-2');
  const stale = await call('ui-1', 'PUT', '/pipeline/config', { version: 0, config: good });
  assert.equal(stale.status, 409); assert.match(stale.body.error, /changed since you opened it \(now version 1\)/);
  assert.equal((await call('op', 'GET', '/pipeline/config')).status, 403, 'the operator key can run jobs but not change the pipeline');
});

test('/pipeline/jobs/status: the header chip\'s feed, for the owner (and the operator key), not for an engine', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-status-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keyring = createKeyring();
  const keys = [];
  const ports = { run: async ({ key }) => { keys.push(key); return { done: new Promise(() => {}) }; }, card: async ({ kind }) => `card-${kind}`, worktree: { create: async (j) => ({ device: 'mainhost', root: `/x/${j.id}` }), commit: async () => {}, discard: async () => {} } };
  const control = createPipeline({ dir: join(dir, 'jobs'), store: createPipelineStore({ file: join(dir, 'p.json') }), keyring, ports });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, eng: { user: 'codex', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } }, pipeline: { ...control.mcp, control } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (tok) => { const r = await fetch(`${base}/pipeline/jobs/status`, { headers: { authorization: `Bearer ${tok}` } }); return { status: r.status, body: await r.json() }; };
  const id = await control.start({ lane: 'job', request: { text: 'add greet' } }); await control.settled(id);
  const ok = await get('ui-1');
  assert.equal(ok.status, 200); assert.ok(Date.parse(ok.body.now));
  assert.deepEqual(ok.body.jobs.map((j) => [j.id, j.state, j.run.purpose]), [[id, 'planning', 'plan']]);
  assert.equal((await get('eng')).status, 403);
  // The run's own key calling a tool through /mcp/shell counts on its run, whatever the tool's answer.
  const r = await fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: `Bearer ${keys[0]}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_file', arguments: { device: 'mainhost', path: '/home/owner/demo/a.js' } } }) });
  assert.equal(r.status, 200);
  const after = (await get('ui-1')).body.jobs[0].run;
  assert.equal(after.calls, 1); assert.equal(after.lastTool, 'read_file');
});
