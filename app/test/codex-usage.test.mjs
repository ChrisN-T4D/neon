import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUsage, jwtClaims, codexUsageSource } from '../core/home/codex-usage.mjs';

const NOW = new Date('2026-11-08T17:00:00Z');
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const auth = (o = {}, claims = { exp: NOW.getTime() / 1000 + 3600, 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) =>
  JSON.stringify({ tokens: { access_token: 'SECRET-AT', refresh_token: 'SECRET-RT', id_token: jwt(claims), account_id: 'SECRET-ACC', ...o } });
const body = { plan_type: 'plus', rate_limit: { primary_window: { used_percent: 12.6, limit_window_seconds: 18000, reset_at: 1794000000 }, secondary_window: { used_percent: 40, limit_window_seconds: 604800, reset_at: 1794500000 } } };
const ok = (b = body) => async () => ({ ok: true, status: 200, json: async () => b });
const src = (o) => codexUsageSource({ readAuth: async () => auth(), ...o });
const staleIdToken = { exp: NOW.getTime() / 1000 - 10 };

test('parseUsage tells windows apart by length, not position', () => {
  const p = parseUsage(body);
  assert.equal(p.session.pct, 13); assert.equal(p.weekly.pct, 40); assert.equal(p.session.resetsAt, new Date(1794000000 * 1000).toISOString());
  const weeklyOnly = parseUsage({ rate_limit: { primary_window: { used_percent: 66, limit_window_seconds: 604800, reset_at: 1794500000 }, secondary_window: null } });
  assert.equal(weeklyOnly.session, null); assert.equal(weeklyOnly.weekly.pct, 66);
  assert.deepEqual(parseUsage(null), { session: null, weekly: null });
  assert.deepEqual(parseUsage({ rate_limit: { primary_window: { used_percent: 'x' } } }), { session: null, weekly: null });
});

test('jwtClaims reads the payload and shrugs off junk', () => {
  assert.equal(jwtClaims(jwt({ exp: 5 })).exp, 5);
  assert.equal(jwtClaims('nonsense'), null);
});

test('happy path: bearer + account id sent, plan from the response, nothing secret in the result, ttl caches', async () => {
  let calls = 0, seen;
  const get = src({ fetchImpl: async (u, o) => { calls++; seen = o; return ok()(); } });
  const r = await get({ now: NOW });
  assert.equal(seen.headers.Authorization, 'Bearer SECRET-AT'); assert.equal(seen.headers['ChatGPT-Account-Id'], 'SECRET-ACC'); assert.equal(seen.headers['User-Agent'], 'codex-cli');
  assert.equal(r.plan, 'Plus'); assert.equal(r.session.pct, 13); assert.equal(r.stale, false); assert.deepEqual(r.problems, []);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
  await get({ now: new Date(NOW.getTime() + 60_000) }); assert.equal(calls, 1);
  await get({ now: new Date(NOW.getTime() + 6 * 60_000) }); assert.equal(calls, 2);
});

test('an expired id_token is only a hint: the call is still made, and the server decides', async () => {
  let calls = 0;
  const live = await src({ readAuth: async () => auth({}, staleIdToken), fetchImpl: async () => { calls++; return ok()(); } })({ now: NOW });
  assert.equal(calls, 1); assert.equal(live.session.pct, 13); assert.deepEqual(live.problems, []);
  const dead = await src({ readAuth: async () => auth({}, staleIdToken), fetchImpl: async () => ({ ok: false, status: 401 }) })({ now: NOW });
  assert.match(dead.problems[0], /expired/); assert.equal(dead.session, null);
  const fallbackDate = await src({ readAuth: async () => JSON.stringify({ tokens: { access_token: 'AT', expires_at: '2026-11-08T16:00:00Z' } }), fetchImpl: async () => ({ ok: false, status: 401 }) })({ now: NOW });
  assert.match(fallbackDate.problems[0], /expired/);
  const fresh401 = await src({ fetchImpl: async () => ({ ok: false, status: 401 }) })({ now: NOW });
  assert.match(fresh401.problems[0], /rejected/);
});

test('only the auth file is read; 429 backs off and keeps last good data stale', async () => {
  const reads = []; let status = 200, calls = 0;
  const get = codexUsageSource({ authPath: '/x/auth.json', ttlMs: 1000, readAuth: async (p) => { reads.push(p); return auth(); }, fetchImpl: async () => { calls++; return status === 200 ? ok()() : { ok: false, status }; } });
  await get({ now: NOW });
  status = 429;
  const t2 = new Date(NOW.getTime() + 2000);
  const r = await get({ now: t2 });
  assert.equal(r.stale, true); assert.equal(r.session.pct, 13); assert.match(r.problems[0], /rate limited/);
  const before = calls;
  assert.match((await get({ now: new Date(t2.getTime() + 60_000) })).problems[0], /next try/); assert.equal(calls, before);
  assert.ok(reads.every((p) => p === '/x/auth.json'));
});

test('401, 500, network error, bad file, empty token and empty response each become a problem without leaking secrets', async () => {
  for (const [f, re] of [[async () => ({ ok: false, status: 401 }), /rejected/], [async () => ({ ok: false, status: 500 }), /answered 500/], [async () => { throw new Error('failed for Bearer SECRET-AT acct SECRET-ACC'); }, /failed for/]]) {
    const r = await src({ fetchImpl: f })({ now: NOW });
    assert.match(r.problems[0], re); assert.ok(!JSON.stringify(r).includes('SECRET'));
  }
  const bad = await codexUsageSource({ readAuth: async () => '{"tokens": SECRET-FILE-TEXT', fetchImpl: ok() })({ now: NOW });
  assert.match(bad.problems[0], /unreadable/); assert.ok(!JSON.stringify(bad).includes('SECRET'));
  assert.match((await codexUsageSource({ readAuth: async () => auth({ access_token: '' }), fetchImpl: ok() })({ now: NOW })).problems[0], /no access token/);
  assert.match((await src({ fetchImpl: ok({}) })({ now: NOW })).problems[0], /no usage windows/);
});

// ---- Docker: Codex is signed in inside the engines container, so the Neon container asks THERE (and never holds the token)
test('remote: with no sign-in here, the answer comes from the container that has one, and is passed through untouched', async () => {
  const theirs = { plan: 'Plus', session: { pct: 13 }, weekly: { pct: 40 }, windows: [], stale: false, ageSeconds: 3, problems: [] };
  let asked = 0;
  const get = codexUsageSource({ authPath: '/no/such/auth.json', remote: async () => { asked++; return theirs; } });
  assert.deepEqual(await get({ now: NOW }), theirs); assert.equal(asked, 1);
});

test('remote: not signed in there either (null) means no meter and no warning; a container that does not answer is a plain problem, never a crash', async () => {
  assert.equal(await codexUsageSource({ authPath: '/no/such/auth.json', remote: async () => null })({ now: NOW }), null);
  const down = await codexUsageSource({ authPath: '/no/such/auth.json', remote: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:8792 token=SECRET-AT'); } })({ now: NOW });
  assert.deepEqual(down.problems, ['Codex usage: the engines container did not answer']);
  assert.ok(!JSON.stringify(down).includes('SECRET') && !JSON.stringify(down).includes('ECONNREFUSED'), 'the error text is not passed on');
});

test('remote is a fallback only: a login in this container is used as before and the other container is never asked', async () => {
  let asked = 0, calls = 0;
  const get = codexUsageSource({ readAuth: async () => auth(), fetchImpl: async () => { calls++; return ok()(); }, remote: async () => { asked++; return null; } });
  const r = await get({ now: NOW }); assert.equal(r.plan, 'Plus'); assert.equal(calls, 1); assert.equal(asked, 0);
});
