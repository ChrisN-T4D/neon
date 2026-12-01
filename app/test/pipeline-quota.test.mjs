// Pipeline quota cooldowns, 5h/weekly pacing guardrails, plan card forecasts, and Strata effort profiles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuotaGuard, parseQuotaError, weeklyPace } from '../core/pipeline/quota.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore, defaultPipeline } from '../core/pipeline/config.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { runJobsTool } from '../core/pipeline/jobs-tool.mjs';
import { createTextWorker, parseFiles, parseVerdict } from '../core/pipeline/workers.mjs';

const NOW = Date.parse('2026-12-01T18:00:00Z');
const PLAN = { goal: 'Add greeting helper', repo: '/home/owner/demo', ship: { profile: 'demo' }, final_checks: [],
  steps: [{ id: 's1', kind: 'code1', title: 'Add greet', spec: 'export greet', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test test/greet.test.js' }] }] };

test('parseQuotaError identifies weekly vs 5h vs rate limits and extracts reset times', () => {
  const w = parseQuotaError("You've hit your weekly limit · resets Dec 7, 2pm", NOW);
  assert.equal(w.scope, 'weekly'); assert.ok(w.until > NOW + 5 * 86400_000);
  const rel = parseQuotaError('Rate limit exceeded, try again in 45 minutes', NOW);
  assert.equal(rel.scope, 'rate'); assert.equal(rel.until, NOW + 45 * 60_000);
  const iso = parseQuotaError('5-hour limit reached, resets at 2026-12-01T21:30:00Z', NOW);
  assert.equal(iso.scope, '5h'); assert.equal(iso.until, Date.parse('2026-12-01T21:30:00Z'));
});

test('weeklyPace computes pace ratio and safe daily allowance from percent and resetsAt', () => {
  // 3.5 days left = 50% of week elapsed; 80% used -> 1.6x pace, 20% left / 3.5d = 5.7%/day
  const p = weeklyPace({ percent: 80, resetsAt: new Date(NOW + 3.5 * 86400_000).toISOString() }, NOW);
  assert.equal(p.elapsedPct, 50); assert.equal(p.paceRatio, 1.6); assert.equal(p.daysLeft, 3.5); assert.equal(p.safePerDay, 5.7);
});

test('createQuotaGuard: live 5h/weekly meters, reserve ceilings, error cooldown persistence, downMap and planPacing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-guard-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'cooldowns.json');
  let clock = NOW;
  let claudeRes = { plan: 'Max', windows: [
    { kind: '5h', percent: 40, resetsAt: new Date(NOW + 2 * 3600_000).toISOString() },
    { kind: 'weekly', percent: 100, resetsAt: new Date(NOW + 4 * 86400_000).toISOString() },
  ] };
  let codexRes = { plan: 'Plus', windows: [
    { kind: '5h', percent: 76, resetsAt: new Date(NOW + 90 * 60_000).toISOString() },
    { kind: 'weekly', percent: 82, resetsAt: new Date(NOW + 3.5 * 86400_000).toISOString() },
  ] };
  const q = createQuotaGuard({ file, readUsage: { claude: async () => claudeRes, codex: async () => codexRes }, now: () => clock });
  // Claude is 100% weekly -> exhausted
  const c1 = await q.check('claude', { model: 'claude-sonnet-5-5', reserve: { fiveHour: 85, weekly: 90 } });
  assert.equal(c1.ok, false); assert.equal(c1.kind, 'exhausted'); assert.equal(c1.window, 'weekly');
  // Codex is 76% 5h / 82% weekly -> ok under 85/90 reserve
  const x1 = await q.check('codex', { model: 'gpt-6-sol', reserve: { fiveHour: 85, weekly: 90 } });
  assert.equal(x1.ok, true);
  // Push Codex to 88% 5h -> soft reserve triggered
  codexRes.windows[0].percent = 88;
  const x2 = await q.check('codex', { model: 'gpt-6-sol', reserve: { fiveHour: 85, weekly: 90 } });
  assert.equal(x2.ok, false); assert.equal(x2.kind, 'reserve'); assert.equal(x2.threshold, 85);
  // Antigravity hits an error cooldown -> persisted to disk and shown in downMap
  await q.recordError('agy', 'quota exceeded, try again in 30 minutes');
  const q2 = createQuotaGuard({ file, readUsage: { claude: async () => claudeRes, codex: async () => codexRes }, now: () => clock });
  assert.equal((await q2.check('agy')).kind, 'cooldown');
  const down = await q2.downMap({ fiveHour: 85, weekly: 90 });
  assert.match(down.claude, /out of weekly quota/); assert.match(down.agy, /out of rate quota/); assert.equal(down.codex, undefined, 'soft reserve is not marked down');
  assert.equal(q2.clearCooldown('agy'), true); assert.equal((await q2.check('agy')).ok, true);
  // Plan pacing forecast reflects Strata local steps, Claude fallback, and Codex tight-quota warnings
  codexRes.windows[0].percent = 76;
  const cfg = defaultPipeline();
  const pacing = await q2.planPacing({ steps: [{ role: 'coder', review: true }, { role: 'stratahigh', review: true }], cfg });
  assert.ok(pacing.lines.some((l) => /Local \(Strata\): 2 of 2 steps/.test(l)), pacing.lines.join('\n'));
  assert.ok(pacing.lines.some((l) => /Claude Code.*will use fallback Codex coder/.test(l)), pacing.lines.join('\n'));
  // Once Claude weekly resetsAt passes, it automatically clears
  clock = NOW + 5 * 86400_000;
  assert.equal((await q2.check('claude')).ok, true);
});

test('runner + quota guard: exhausted or over-reserve Claude skips straight to Codex without spawning Claude, plan card shows pacing, and pipeline_jobs quotas reports live state', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-qrun-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  let claudePct = { fiveHour: 20, weekly: 100 };
  let codexPct = { fiveHour: 30, weekly: 40 };
  const quota = createQuotaGuard({
    readUsage: {
      claude: async () => ({ plan: 'Max', windows: [{ kind: '5h', percent: claudePct.fiveHour, resetsAt: new Date(NOW + 2 * 3600_000).toISOString() }, { kind: 'weekly', percent: claudePct.weekly, resetsAt: new Date(NOW + 4 * 86400_000).toISOString() }] }),
      codex: async () => ({ plan: 'Plus', windows: [{ kind: '5h', percent: codexPct.fiveHour, resetsAt: new Date(NOW + 2 * 3600_000).toISOString() }, { kind: 'weekly', percent: codexPct.weekly, resetsAt: new Date(NOW + 4 * 86400_000).toISOString() }] }),
    },
    now: () => NOW,
  });
  const runs = [], cards = [], events = [], keyring = createKeyring(), store = createPipelineStore({ file: join(dir, 'p.json') });
  let chat;
  const ports = {
    quota,
    run: async ({ run, role, roleId, key, task }) => { let end; runs.push({ ...run, roleId, engine: role.engine, model: role.model, task, scope: keyring.resolve(key)?.pipeline, end: (r = { ok: true }) => end(r) }); return { done: new Promise((r) => { end = r; }) }; },
    checks: async ({ checks }) => ({ results: checks.map((c) => ({ run: c.run, exit: 0, output: 'ok' })) }),
    diff: async ({ step }) => step.files.map((path) => ({ path, added: 1, removed: 0 })),
    apply: async () => {},
    card: async (c) => { cards.push(c); chat.card(c); return `pcard-${cards.length}`; },
    worktree: { create: async (job) => ({ device: 'mainhost', root: `/home/owner/neon-jobs/${job.id}` }), commit: async () => {}, discard: async () => {} },
    ship: async () => ({ ok: true, text: 'shipped' }),
  };
  const control = createPipeline({ dir: join(dir, 'jobs'), store, keyring, ports });
  chat = createPipelineChat({ publish: (_s, ev) => events.push(ev), control, store });

  // 1. Claude weekly is 100% -> planning skips straight to Codex with ZERO Claude spawns!
  const id = await control.start({ lane: 'job', request: { text: 'add greet' } }); await control.settled(id);
  assert.equal(runs.length, 1); assert.deepEqual([runs[0].roleId, runs[0].engine], ['codexcoder', 'codex']);
  assert.ok(control.events(id).some((e) => e.type === 'quota-skip' && e.engine === 'claude' && e.to === 'codexcoder'));

  // Plan card includes Quota pacing lines!
  await control.submit(runs[0].scope, 'submit_plan', PLAN); runs[0].end(); await control.settled(id);
  const planCardEv = events.find((e) => e.type === 'ask.question');
  assert.ok(planCardEv.data.details.some((d) => /^Quota: Local \(Strata\): 1 of 1 step/.test(d)), planCardEv.data.details.join('\n'));
  assert.ok(planCardEv.data.details.some((d) => /^Quota: Claude Code.*will use fallback Codex coder/.test(d)), planCardEv.data.details.join('\n'));

  // pipeline_jobs quotas returns live meters + pace!
  const qOut = JSON.parse(await runJobsTool(control, { action: 'quotas' }));
  assert.equal(qOut.engines.claude.status, 'exhausted');
  assert.equal(qOut.engines.codex.status, 'ok');
  assert.deepEqual(qOut.reserve, { fiveHour: 85, weekly: 90 });

  // 2. Both Claude and Codex exhausted -> blocks immediately with transient:true (no Adjust the plan button) and zero spawns!
  codexPct = { fiveHour: 100, weekly: 100 };
  const runsBefore = runs.length;
  const id2 = await control.start({ lane: 'job', request: { text: 'second job' } }); await control.settled(id2);
  assert.equal(runs.length, runsBefore, 'no engine spawned when both are exhausted');
  assert.equal(control.get(id2).state, 'blocked');
  assert.deepEqual(control.get(id2).card.choices, ['retry', 'cancel']);

  // 3. Claude in soft reserve (88% 5h) while Codex is exhausted -> still runs on Claude instead of deadlocking!
  claudePct = { fiveHour: 88, weekly: 50 };
  const id3 = await control.start({ lane: 'job', request: { text: 'third job' } }); await control.settled(id3);
  assert.equal(runs.at(-1).engine, 'claude', 'uses remaining headroom when fallback is exhausted');
});

test('Strata effort profiles pass thinking/reasoning_effort and strip <think> blocks from files and verdicts', async () => {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '<think>plan it out {"verdict":"fail"}</think>\n=== FILE: a.js ===\nexport const x = 1;\n=== END FILE ===\nSUMMARY: added x' } }] }) };
  };
  const submitted = [];
  const tw = createTextWorker({ llm: () => ({ baseUrl: 'http://strata/v1', model: 'Qwen3' }), readFile: async () => null, submit: async (_s, _n, a) => submitted.push(a), fetchImpl });
  const task = { goal: 'g', device: 'mainhost', root: '/r', step: { id: 's1', title: 't', spec: 's', files: ['a.js'], checks: [] } };
  await tw.run({ job: { id: 'j1' }, run: { id: 'r1', purpose: 'work' }, role: { model: 'strata:high' }, task, scope: {} }).done;
  assert.deepEqual(seen[0].chat_template_kwargs, { enable_thinking: true });
  assert.equal(seen[0].reasoning_effort, 'high');
  assert.equal(seen[0].max_tokens, 48000);
  assert.equal(submitted[0].files[0].content, 'export const x = 1;\n');
  await tw.run({ job: { id: 'j1' }, run: { id: 'r2', purpose: 'work' }, role: { model: 'strata' }, task, scope: {} }).done;
  assert.deepEqual(seen[1].chat_template_kwargs, { enable_thinking: false });
  assert.equal(seen[1].reasoning_effort, undefined);
  assert.deepEqual(parseVerdict('<think>maybe {"verdict":"fail","defects":[{"what":"x"}]}</think>\n{"verdict":"pass","defects":[]}'), { verdict: 'pass', defects: [] });
  assert.equal(parseFiles('<think>=== FILE: fake.js ===\nbad\n=== END FILE ===</think>\n=== FILE: real.js ===\ngood\n=== END FILE ===').files[0].path, 'real.js');
});
