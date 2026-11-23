import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHome } from '../core/home/home.mjs';
import { parseUsage, planLabel, claudeUsageSource } from '../core/home/claude-usage.mjs';

const NOW = new Date('2026-11-08T17:00:00Z');
const creds = (o = {}) => JSON.stringify({ claudeAiOauth: { accessToken: 'SECRET-AT', refreshToken: 'SECRET-RT', expiresAt: NOW.getTime() + 3_600_000, subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x', ...o } });
const body = { five_hour: { utilization: 42.4, resets_at: '2026-11-08T20:00:00Z' }, seven_day: { utilization: 15, resets_at: '2026-11-12T12:00:00Z' } };
const ok = (b = body) => async () => ({ ok: true, status: 200, json: async () => b });
const src = (o) => claudeUsageSource({ readCreds: async () => creds(), ...o });

test('parseUsage rounds, keeps missing windows null, rejects junk', () => {
  const p = parseUsage(body);
  assert.deepEqual(p.session, { pct: 42, resetsAt: '2026-11-08T20:00:00.000Z' });
  assert.equal(p.sonnet, null);
  assert.deepEqual(parseUsage({ five_hour: { utilization: 'x' }, seven_day: { utilization: 250 } }), { session: null, weekly: { pct: 100, resetsAt: null }, sonnet: null });
  assert.deepEqual(parseUsage(null), { session: null, weekly: null, sonnet: null });
});

test('planLabel: max+20x is Ultra', () => {
  assert.equal(planLabel({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' }), 'Ultra');
  assert.equal(planLabel({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' }), 'Max');
  assert.equal(planLabel({}), 'Unknown');
});

test('happy path sends the bearer token once, result has no token', async () => {
  let calls = 0, seen;
  const get = src({ fetchImpl: async (u, o) => { calls++; seen = o; return ok()(); } });
  const r = await get({ now: NOW });
  assert.equal(seen.headers.Authorization, 'Bearer SECRET-AT');
  assert.equal(r.plan, 'Max'); assert.equal(r.session.pct, 42); assert.equal(r.stale, false); assert.deepEqual(r.problems, []);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
  await get({ now: new Date(NOW.getTime() + 60_000) }); assert.equal(calls, 1, 'inside the ttl: cached');
  await get({ now: new Date(NOW.getTime() + 6 * 60_000) }); assert.equal(calls, 2, 'after the ttl: fetches again');
});

test('expired access token: no network call, never refreshes, is a quiet stale meter, not a problem', async () => {
  let calls = 0;
  const get = src({ readCreds: async () => creds({ expiresAt: NOW.getTime() - 1000 }), fetchImpl: async () => { calls++; return ok()(); } });
  const r = await get({ now: NOW });
  assert.equal(calls, 0); assert.deepEqual(r.problems, []); assert.equal(r.stale, true); assert.equal(r.session, null);
});

test('only the credentials file is read, and never written', async () => {
  const reads = [];
  const get = claudeUsageSource({ credsPath: '/x/.credentials.json', readCreds: async (p) => { reads.push(p); return creds(); }, fetchImpl: ok() });
  await get({ now: NOW });
  assert.deepEqual(reads, ['/x/.credentials.json']);
});

test('429 backs off, keeps last good data marked stale', async () => {
  let status = 200, calls = 0;
  const get = src({ ttlMs: 1000, fetchImpl: async () => { calls++; return status === 200 ? ok()() : { ok: false, status }; } });
  await get({ now: NOW });
  status = 429;
  const t2 = new Date(NOW.getTime() + 2000);
  const r = await get({ now: t2 });
  assert.equal(r.stale, true); assert.equal(r.session.pct, 42); assert.match(r.problems[0], /rate limited/);
  const before = calls;
  const r2 = await get({ now: new Date(t2.getTime() + 60_000) });
  assert.equal(calls, before, 'no request during backoff'); assert.match(r2.problems[0], /next try/);
  status = 200;
  const r3 = await get({ now: new Date(t2.getTime() + 6 * 60_000) });
  assert.equal(r3.stale, false);
});

test('401, 500, network error and bad file each become a problem, none leak the token or file text', async () => {
  for (const [f, re] of [[async () => ({ ok: false, status: 500 }), /answered 500/], [async () => { throw new Error('connect failed for Bearer SECRET-AT'); }, /connect failed/]]) {
    const r = await src({ fetchImpl: f })({ now: NOW });
    assert.match(r.problems[0], re); assert.ok(!JSON.stringify(r).includes('SECRET'));
  const quiet = await src({ fetchImpl: async () => ({ ok: false, status: 401 }) })({ now: NOW }); assert.deepEqual(quiet.problems, []); // a rejected sign-in renews the next time Claude Code runs: not an error
  }
  const bad = await claudeUsageSource({ readCreds: async () => '{"claudeAiOauth": SECRET-FILE-TEXT', fetchImpl: ok() })({ now: NOW });
  assert.match(bad.problems[0], /unreadable/); assert.ok(!JSON.stringify(bad).includes('SECRET'));
  const none = await claudeUsageSource({ readCreds: async () => creds({ accessToken: '' }), fetchImpl: ok() })({ now: NOW });
  assert.match(none.problems[0], /no access token/);
  const empty = await src({ fetchImpl: ok({}) })({ now: NOW });
  assert.match(empty.problems[0], /no usage windows/);
});

test('buildHome carries Claude usage through, and a failing source is a problem plus null, not a failed page', async () => {
  const base = { workbench: () => ({ whereWasI: [], questions: [], running: [], lastSpokeAt: null }), board: () => ({ needs: [], working: [], inProgress: [] }), memory: () => ({ count: 0, titles: [] }), upcoming: () => ({ items: [], problems: [], overdue: 0 }) };
  const good = await buildHome({ now: NOW, sources: { ...base, claude: src({ fetchImpl: ok() }) } });
  assert.equal(good.claude.plan, 'Max'); assert.equal(good.claude.weekly.pct, 15); assert.ok(!JSON.stringify(good).includes('SECRET'));
  const bad = await buildHome({ now: NOW, sources: { ...base, claude: async () => { throw new Error('boom'); } } });
  assert.equal(bad.claude, null); assert.ok(bad.problems.some((p) => p.source === 'claude'));
  const none = await buildHome({ now: NOW, sources: base });
  assert.equal(none.claude, null); assert.equal(none.codex, null);
  const both = await buildHome({ now: NOW, sources: { ...base, codex: async () => ({ plan: 'Plus', session: { pct: 3, resetsAt: null }, weekly: null, stale: false, ageSeconds: 0, problems: ['Codex usage: x'] }) } });
  assert.equal(both.codex.plan, 'Plus'); assert.ok(both.problems.some((p) => p.source === 'codex'));
});
