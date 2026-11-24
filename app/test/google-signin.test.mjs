import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccounts, slug } from '../core/email/accounts.mjs';
import { createGoogleSignin, GOOGLE, SCOPE_MODIFY, SCOPE_SEND, grantFile } from '../core/email/google-signin.mjs';
import { createOAuthToken } from '../core/gateway/oauth-upstream.mjs';

const ORIGIN = 'https://neon.example.test';
const rig = ({ client = { id: 'cid.apps.example', secret: 'csecret' }, token = {}, profile = { emailAddress: 'me@gmail.test' }, tokenOk = true, clock = { t: 1_000_000 } } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'gs-')), calls = [];
  const accounts = createAccounts({ file: join(dir, 'email', 'accounts.json') });
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (String(url) === GOOGLE.token) return tokenOk ? ok({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3599, scope: `${SCOPE_MODIFY} ${SCOPE_SEND}`, ...token }) : ok({ error: 'invalid_grant' }, 400);
    if (String(url) === GOOGLE.profile) return ok(profile);
    if (String(url) === GOOGLE.revoke) return ok({});
    throw new Error(`unexpected ${url}`);
  };
  const signin = createGoogleSignin({ cfgDir: dir, client: () => client, accounts, fetchImpl, now: () => clock.t });
  return { dir, accounts, signin, calls, clock };
};
const answer = (url, extra = {}) => { const u = new URL(url); const state = u.searchParams.get('state'); const q = new URLSearchParams({ code: 'the-code', state, ...extra }); return `/oauth/callback/google?${q}`; };

test('begin: needs the saved client, an https origin and a sane label', async () => {
  const none = rig({ client: null }); await assert.rejects(none.signin.begin({ origin: ORIGIN }), { status: 409 });
  const r = rig();
  await assert.rejects(r.signin.begin({ origin: 'http://192.168.1.20:8898' }), { status: 400 }, 'Google refuses plain-http redirects');
  await assert.rejects(r.signin.begin({ origin: ORIGIN, label: 'x'.repeat(41) }), { status: 400 });
});

test('begin: the link asks for exactly the right things and a waiting sign-in is written owner-only', async () => {
  const r = rig(); const { url } = await r.signin.begin({ origin: ORIGIN, label: 'Personal' }); const u = new URL(url);
  assert.equal(u.origin + u.pathname, GOOGLE.auth);
  assert.equal(u.searchParams.get('client_id'), 'cid.apps.example');
  assert.equal(u.searchParams.get('redirect_uri'), `${ORIGIN}/oauth/callback/google`);
  assert.equal(u.searchParams.get('scope'), `${SCOPE_MODIFY} ${SCOPE_SEND}`, 'modify + send only: never the full-mailbox scope that can delete for good');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); assert.ok(u.searchParams.get('code_challenge').length >= 40);
  assert.equal(u.searchParams.get('access_type'), 'offline'); assert.match(u.searchParams.get('prompt'), /consent/);
  assert.equal(statSync(join(r.dir, 'oauth', 'google.pending.json')).mode & 0o777, 0o600);
  assert.equal(r.signin.status().pending, true);
  assert.ok(!url.includes('csecret'), 'the client secret is never in the link');
});

test('complete: exchanges the code, learns the address, saves a 600 grant the token refresher can read, keeps every switch off', async () => {
  const r = rig(); const { url } = await r.signin.begin({ origin: ORIGIN, label: 'Personal' });
  const { account } = await r.signin.complete(answer(url));
  assert.deepEqual({ key: account.key, email: account.email, label: account.label }, { key: 'personal', email: 'me@gmail.test', label: 'Personal' });
  assert.deepEqual(account.scopes, { organize: true, send: true }); assert.deepEqual(account.allow, { organize: false, send: false }, 'granted by Google is not the same as switched on in Neon');
  const f = grantFile(r.dir, 'personal'); assert.equal(statSync(f).mode & 0o777, 0o600);
  const sent = new URLSearchParams(r.calls.find((c) => c.url === GOOGLE.token).opts.body);
  assert.equal(sent.get('code_verifier').length >= 43, true); assert.equal(sent.get('client_secret'), 'csecret'); assert.equal(sent.get('grant_type'), 'authorization_code');
  assert.equal(existsSync(join(r.dir, 'oauth', 'google.pending.json')), false, 'the waiting sign-in is spent');
  assert.equal(await createOAuthToken({ file: f, now: () => r.clock.t, fetchImpl: async () => { throw new Error('no refresh should be needed'); } }).token(), 'at-1', 'the same refresher Money Matters uses can use this grant');
  assert.equal(r.accounts.can('personal', 'read'), true); assert.equal(r.accounts.can('personal', 'send'), false);
});

test('complete: a link someone else sends does nothing, and does not spoil the real sign-in', async () => {
  const r = rig(); const { url } = await r.signin.begin({ origin: ORIGIN });
  await assert.rejects(r.signin.complete('/oauth/callback/google?code=evil&state=wrong'), { status: 400 });
  await assert.rejects(r.signin.complete('/oauth/callback/elsewhere?code=x&state=y'), { status: 400 });
  assert.equal(r.calls.length, 0, 'nothing was sent to Google');
  assert.equal(r.accounts.list().length, 0);
  await r.signin.complete(answer(url)); assert.equal(r.accounts.list().length, 1, 'the real answer still works afterwards');
});

test('complete: Google saying no, or giving no lasting login, or a box left unticked, saves nothing', async () => {
  let r = rig(); let { url } = await r.signin.begin({ origin: ORIGIN });
  await assert.rejects(r.signin.complete(`/oauth/callback/google?error=access_denied&state=${new URL(url).searchParams.get('state')}`), /did not finish/);
  assert.equal(existsSync(join(r.dir, 'oauth', 'google.pending.json')), false);
  r = rig({ token: { refresh_token: undefined } }); ({ url } = await r.signin.begin({ origin: ORIGIN }));
  await assert.rejects(r.signin.complete(answer(url)), /lasting login/); assert.equal(r.accounts.list().length, 0); assert.equal(existsSync(grantFile(r.dir, 'mail')), false);
  r = rig({ token: { scope: SCOPE_SEND } }); ({ url } = await r.signin.begin({ origin: ORIGIN }));
  await assert.rejects(r.signin.complete(answer(url)), /unticked/); assert.equal(r.accounts.list().length, 0);
  r = rig({ tokenOk: false }); ({ url } = await r.signin.begin({ origin: ORIGIN }));
  await assert.rejects(r.signin.complete(answer(url)), { status: 502 });
});

test('complete: a sign-in left for over 30 minutes is refused and cleared', async () => {
  const r = rig(); const { url } = await r.signin.begin({ origin: ORIGIN });
  r.clock.t += 31 * 60 * 1000; await assert.rejects(r.signin.complete(answer(url)), { status: 409 });
  assert.equal(existsSync(join(r.dir, 'oauth', 'google.pending.json')), false);
});

test('send not granted: the account still connects for reading, and the send switch cannot be turned on', async () => {
  const r = rig({ token: { scope: SCOPE_MODIFY } }); const { url } = await r.signin.begin({ origin: ORIGIN, label: 'Reader' });
  const { account } = await r.signin.complete(answer(url)); assert.deepEqual(account.scopes, { organize: true, send: false });
  assert.throws(() => r.accounts.setAllow('reader', { send: true }), { status: 409 });
  assert.equal(r.accounts.setAllow('reader', { organize: true }).allow.organize, true);
  assert.equal(r.accounts.can('reader', 'organize'), true); assert.equal(r.accounts.can('reader', 'send'), false);
});

test('connecting the same address again keeps its key and its switches (a re-consent is not a second account)', async () => {
  const r = rig(); let { url } = await r.signin.begin({ origin: ORIGIN, label: 'Personal' }); await r.signin.complete(answer(url));
  r.accounts.setAllow('personal', { organize: true });
  ({ url } = await r.signin.begin({ origin: ORIGIN, label: 'Renamed' })); const { account } = await r.signin.complete(answer(url));
  assert.equal(r.accounts.list().length, 1); assert.equal(account.key, 'personal'); assert.equal(account.allow.organize, true);
});

test('two accounts with the same label get different keys, each with its own grant', async () => {
  const a = rig(); const { dir, accounts } = a;
  accounts.upsert({ label: 'Mail', email: 'one@gmail.test', scopes: { organize: true, send: true } });
  const two = accounts.upsert({ label: 'Mail', email: 'two@gmail.test', scopes: { organize: true, send: true } });
  assert.deepEqual(accounts.list().map((x) => x.key), ['mail', 'mail-2']); assert.equal(two.key, 'mail-2'); void dir;
  assert.equal(slug('  the owner — Work!! '), 'owner-work');
});

test('remove: tells Google, deletes the grant and the record; offline it still deletes locally', async () => {
  let r = rig(); let { url } = await r.signin.begin({ origin: ORIGIN, label: 'Personal' }); await r.signin.complete(answer(url));
  const out = await r.signin.remove('personal'); assert.deepEqual(out, { had: true, revoked: true });
  assert.equal(new URLSearchParams(r.calls.find((c) => c.url === GOOGLE.revoke).opts.body).get('token'), 'rt-1');
  assert.equal(existsSync(grantFile(r.dir, 'personal')), false); assert.equal(r.accounts.list().length, 0);
  r = rig(); ({ url } = await r.signin.begin({ origin: ORIGIN, label: 'Personal' })); await r.signin.complete(answer(url));
  const down = createGoogleSignin({ cfgDir: r.dir, client: () => ({ id: 'a', secret: 'b' }), accounts: r.accounts, fetchImpl: async () => { throw new Error('offline'); } });
  assert.deepEqual(await down.remove('personal'), { had: true, revoked: false }); assert.equal(existsSync(grantFile(r.dir, 'personal')), false);
});

test('the accounts file is owner-only and never holds a token', async () => {
  const r = rig(); const { url } = await r.signin.begin({ origin: ORIGIN, label: 'Personal' }); await r.signin.complete(answer(url));
  const f = join(r.dir, 'email', 'accounts.json'); assert.equal(statSync(f).mode & 0o777, 0o600);
  const text = readFileSync(f, 'utf8'); assert.ok(!/rt-1|at-1|csecret/.test(text), 'no secret in the accounts file');
  writeFileSync(f, '{broken'); assert.deepEqual(r.accounts.list(), [], 'an unreadable file is an empty list, not a crash'); rmSync(r.dir, { recursive: true, force: true });
});
