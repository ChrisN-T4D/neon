import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, statSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOAuthToken } from '../core/gateway/oauth-upstream.mjs';
import { start, finish, discover } from '../tools/oauth-login.mjs';

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const rec = (o = {}) => ({ token_endpoint: 'https://as.test/token', client_id: 'cid', refresh_token: 'R1', access_token: 'A1', expires_at: 10_000_000, scope: 'finance:read', ...o });
const fetchTokens = (replies, seen = []) => async (url, init) => { const body = Object.fromEntries(new URLSearchParams(init.body)); seen.push({ url, body }); const r = replies.shift() ?? { status: 400, json: { error: 'invalid_grant' } }; return { ok: r.status === 200, status: r.status, json: async () => r.json }; };

test('token: no grant means null; a live token needs no network; an expiring one is refreshed once, even for concurrent callers, and the rotated refresh token is saved 0600', async () => {
  const dir = tmp('oa-'), file = join(dir, 'oauth', 'mm.json'); let t = 1_000_000;
  const seen = [];
  const o = createOAuthToken({ file, now: () => t, fetchImpl: fetchTokens([{ status: 200, json: { access_token: 'A2', refresh_token: 'R2', expires_in: 600 } }], seen) });
  assert.equal(await o.token(), null); assert.equal(o.exists(), false);
  mkdirSyncP(join(dir, 'oauth')); writeFileSync(file, JSON.stringify(rec({ expires_at: t + 3_600_000 })), { mode: 0o600 });
  assert.equal(await o.token(), 'A1'); assert.equal(seen.length, 0, 'a token with time left is used as is');
  t += 3_600_000 - 30_000; // 30 s left: inside the one-minute margin
  const [a, b] = await Promise.all([o.token(), o.token()]);
  assert.deepEqual([a, b], ['A2', 'A2']); assert.equal(seen.length, 1, 'one refresh for two callers');
  assert.deepEqual(seen[0].body, { grant_type: 'refresh_token', refresh_token: 'R1', client_id: 'cid' }); assert.equal(seen[0].url, 'https://as.test/token');
  const saved = JSON.parse(readFileSync(file, 'utf8')); assert.equal(saved.refresh_token, 'R2'); assert.equal(saved.access_token, 'A2'); assert.equal(saved.client_id, 'cid');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(existsSync(`${file}.${process.pid}.tmp`), false, 'no temp file left behind');
});

test('token: a refused refresh (revoked grant) gives null and a reason, not an exception; a new login by the user is picked up without a restart', async () => {
  const dir = tmp('oa-'), file = join(dir, 'mm.json'); let t = 5_000_000;
  writeFileSync(file, JSON.stringify(rec({ expires_at: t - 1 })), { mode: 0o600 });
  const seen = [], o = createOAuthToken({ file, now: () => t, fetchImpl: fetchTokens([{ status: 400, json: { error: 'invalid_grant' } }], seen) });
  assert.equal(await o.token(), null); assert.match(o.lastError(), /refresh refused: HTTP 400 invalid_grant/);
  assert.equal(await o.token(), null); assert.equal(seen.length, 1, 'a refused grant is not retried on every call');
  t += 61_000; assert.equal(await o.token(), null); assert.equal(seen.length, 2, 'but it is tried again after a minute');
  t -= 61_000;
  writeFileSync(file, JSON.stringify(rec({ access_token: 'FRESH', refresh_token: 'R9', expires_at: t + 3_600_000 })), { mode: 0o600 }); utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(await o.token(), 'FRESH'); assert.equal(o.lastError(), null);
});

test('token: a file that is not a complete grant counts as not signed in', async () => {
  const file = join(tmp('oa-'), 'mm.json'); writeFileSync(file, JSON.stringify({ access_token: 'x' }));
  assert.equal(await createOAuthToken({ file }).token(), null);
  writeFileSync(file, 'not json'); assert.equal(await createOAuthToken({ file }).token(), null);
});

// ---- the one-time login helper against a stand-in authorization server
function authServer({ s256 = true, otherOrigin = false } = {}) {
  const seen = { reg: null, token: null };
  const srv = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    const base = `http://127.0.0.1:${srv.address().port}`, j = (o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/.well-known/oauth-protected-resource')) return j({ resource: `${base}/mcp`, authorization_servers: [`${base}/api/auth`], scopes_supported: ['finance:read', 'finance:write', 'finance:delete', 'offline_access', 'toolset:x'] });
    if (req.url.startsWith('/.well-known/oauth-authorization-server')) return j({ issuer: `${base}/api/auth`, authorization_endpoint: `${base}/api/auth/authorize`, token_endpoint: otherOrigin ? 'http://evil.test/token' : `${base}/api/auth/token`, registration_endpoint: `${base}/api/auth/register`, code_challenge_methods_supported: s256 ? ['S256'] : [] });
    if (req.url === '/api/auth/register') { seen.reg = JSON.parse(b); return j({ client_id: 'CID-1' }, 201); }
    if (req.url === '/api/auth/token') { seen.token = Object.fromEntries(new URLSearchParams(b)); return j({ access_token: 'AT', refresh_token: 'RT', expires_in: 900, scope: seen.token.code === 'good' ? 'finance:read finance:write' : '' }); }
    j({ error: 'not_found' }, 404); }); });
  return { srv, seen };
}

test('login helper: start registers a public client without finance:delete, finish checks state/redirect, exchanges the code with the PKCE verifier and saves a 0600 grant that is never printed', async () => {
  const { srv, seen } = authServer(); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const cfgDir = tmp('oacfg-'), service = { resource: `${base}/mcp`, clientName: 'Neon shell', withhold: ['finance:delete'] }, redirect = 'http://127.0.0.1:8799/callback';
  const s = await start({ name: 'mm', redirect, cfgDir, service });
  assert.ok(!s.scope.split(' ').includes('finance:delete') && s.scope.includes('finance:write') && s.scope.includes('offline_access'));
  assert.equal(seen.reg.token_endpoint_auth_method, 'none'); assert.deepEqual(seen.reg.redirect_uris, [redirect]);
  const u = new URL(s.url); assert.equal(u.searchParams.get('client_id'), 'CID-1'); assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); assert.equal(u.searchParams.get('redirect_uri'), redirect);
  const state = u.searchParams.get('state');
  await assert.rejects(() => finish({ name: 'mm', returned: `${redirect}?code=good&state=WRONG`, cfgDir }), /state does not match/);
  await assert.rejects(() => finish({ name: 'mm', returned: `http://evil.test/callback?code=good&state=${state}`, cfgDir }), /not the redirect/);
  await assert.rejects(() => finish({ name: 'mm', returned: `${redirect}?error=access_denied&state=${state}`, cfgDir }), /access_denied/);
  const r = await finish({ name: 'mm', returned: `${redirect}?code=good&state=${state}`, cfgDir });
  assert.match(r.scope, /finance:write/); assert.ok(!JSON.stringify(r).includes('RT') && !JSON.stringify(r).includes('"AT"'), 'tokens are not in what is printed');
  assert.equal(seen.token.grant_type, 'authorization_code'); assert.equal(seen.token.client_id, 'CID-1');
  const verifier = seen.token.code_verifier; assert.ok(verifier.length >= 43);
  const { createHash } = await import('node:crypto'); assert.equal(createHash('sha256').update(verifier).digest('base64url'), u.searchParams.get('code_challenge'), 'the verifier matches the challenge sent in the link');
  const f = join(cfgDir, 'oauth', 'mm.json'); const g = JSON.parse(readFileSync(f, 'utf8')); assert.equal(g.refresh_token, 'RT'); assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.equal(existsSync(join(cfgDir, 'oauth', 'mm.pending.json')), false, 'the pending file is removed');
  assert.equal(await createOAuthToken({ file: f, now: () => g.expires_at - 600_000 }).token(), 'AT', 'the shell side reads what the helper wrote');
  srv.closeAllConnections(); srv.close();
});

test('login helper: refuses a server without PKCE S256, an endpoint on another origin, and a response with no refresh token', async () => {
  for (const [opts, msg] of [[{ s256: false }, /PKCE S256/], [{ otherOrigin: true }, /different origin/]]) {
    const { srv } = authServer(opts); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    await assert.rejects(() => discover(`http://127.0.0.1:${srv.address().port}/mcp`), msg); srv.closeAllConnections(); srv.close();
  }
  const { srv } = authServer(); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const cfgDir = tmp('oacfg-'), redirect = 'http://127.0.0.1:8799/callback', service = { resource: `${base}/mcp`, clientName: 'x', withhold: [] };
  const s = await start({ name: 'mm', redirect, cfgDir, service }), state = new URL(s.url).searchParams.get('state');
  const fetchNoRefresh = async (url, init) => (String(url).endsWith('/token') ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'AT' }) } : fetch(url, init));
  await assert.rejects(() => finish({ name: 'mm', returned: `${redirect}?code=c&state=${state}`, cfgDir, fetchImpl: fetchNoRefresh }), /no refresh token/);
  assert.equal(existsSync(join(cfgDir, 'oauth', 'mm.json')), false, 'nothing saved');
  srv.closeAllConnections(); srv.close();
});

import { mkdirSync } from 'node:fs';
function mkdirSyncP(p) { mkdirSync(p, { recursive: true }); }
