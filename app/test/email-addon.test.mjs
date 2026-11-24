import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProbes } from '../core/addons/probes.mjs';
import { createAddonControl } from '../core/addons/control.mjs';
import { ADDONS } from '../core/config/index.mjs';
import { createAccounts } from '../core/email/accounts.mjs';
import { createGoogleSignin, GOOGLE, SCOPE_MODIFY, SCOPE_SEND, grantFile } from '../core/email/google-signin.mjs';
import { settingsRoutes } from '../core/server/routes/settings.mjs';
import { pagesRoutes } from '../core/server/routes/pages.mjs';

const ORIGIN = 'https://neon.example.test';
const rig = ({ client = { id: 'cid', secret: 'sec' }, scope = `${SCOPE_MODIFY} ${SCOPE_SEND}` } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ea-')), accounts = createAccounts({ file: join(dir, 'email', 'accounts.json') });
  const fetchImpl = async (url) => { const ok = (b) => ({ ok: true, status: 200, json: async () => b }); if (String(url) === GOOGLE.token) return ok({ access_token: 'a', refresh_token: 'r', expires_in: 3000, scope }); if (String(url) === GOOGLE.profile) return ok({ emailAddress: 'me@gmail.test' }); return ok({}); };
  const signin = createGoogleSignin({ cfgDir: dir, client: () => client, accounts, fetchImpl, origin: () => ORIGIN });
  return { dir, accounts, signin };
};

test('probe: says what is missing in order (client, account), names a failing account, and reports success plainly', async () => {
  const make = (gmail) => createProbes({ effective: () => ({}), tokenGet: () => '', gmail }).gmail;
  const acct = (k) => ({ key: k, email: `${k}@gmail.test` });
  assert.match((await make({ configured: () => false, accounts: () => [] })()).detail, /client id and secret are not saved/);
  assert.match((await make({ configured: () => true, accounts: () => [] })()).detail, /No Gmail account is connected/);
  const half = await make({ configured: () => true, accounts: () => [acct('a'), acct('b')], profile: async (k) => { if (k === 'b') throw new Error('Neon is not signed in to b@gmail.test any more'); return {}; } })();
  assert.equal(half.ok, false); assert.match(half.detail, /b@gmail\.test: Neon is not signed in/); assert.doesNotMatch(half.detail, /a@gmail\.test:/);
  const good = await make({ configured: () => true, accounts: () => [acct('a'), acct('b')], profile: async () => ({}) })();
  assert.deepEqual(good, { ok: true, detail: 'Connected to 2 Gmail accounts (a@gmail.test, b@gmail.test).' });
  assert.match((await make({ configured: () => true, accounts: () => [acct('a')], profile: async () => ({}) })()).detail, /^Connected to 1 Gmail account \(/);
});

test('the add-on list: Email carries its guide, its two token slots (saved or not, never a value), and the account status; other add-ons carry no account block', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ea-')), r = rig();
  r.accounts.upsert({ label: 'Personal', email: 'me@gmail.test', scopes: { organize: true, send: true } });
  const control = createAddonControl({ catalog: ADDONS, modules: [], config: { addons: { gmail: true }, modules: {} }, file: join(dir, 'addons.json'), email: r.signin, tokenHas: (n) => n === 'google-client-id', probes: { gmail: async () => ({ ok: true, detail: 'x' }) } });
  const list = (await control.list()).addons, g = list.find((a) => a.id === 'gmail');
  assert.equal(g.label, 'Email (Gmail)'); assert.equal(g.guide.connect.email, true);
  assert.deepEqual(g.tokens.map((t) => [t.name, t.saved]), [['google-client-id', true], ['google-client-secret', false]]);
  assert.equal(g.email.configured, true); assert.equal(g.email.redirect, `${ORIGIN}/oauth/callback/google`); assert.equal(g.email.accounts[0].email, 'me@gmail.test');
  assert.equal(list.find((a) => a.id === 'nextcloud').email, undefined);
  assert.doesNotMatch(JSON.stringify(g), /"sec"|refresh_token|access_token/, 'no secret anywhere in the list');
});

const call = (r, method, path, { who = { kind: 'ui', user: 'owner' }, body = {} } = {}) => {
  const audit = [], json = (_res, status, value) => ({ status, value });
  const run = settingsRoutes({ json, body: async () => body, googleSignin: r.signin, emailAccounts: r.accounts, audit: (e) => audit.push(e) },
    { req: { method, headers: { 'x-forwarded-proto': 'https', host: 'neon.example.test' } }, res: {}, parts: path.split('/').filter(Boolean), url: new URL(`https://neon.example.test${path}`), who });
  return run.then((out) => ({ out, audit }));
};

test('routes: the accounts list and every change are for the signed-in person only', async () => {
  const r = rig();
  for (const [m, p] of [['GET', '/settings/addons/gmail/accounts'], ['POST', '/settings/addons/gmail/accounts'], ['PATCH', '/settings/addons/gmail/accounts/x'], ['DELETE', '/settings/addons/gmail/accounts/x']])
    assert.equal((await call(r, m, p, { who: { kind: 'agent', user: 'claude' } })).out.status, 403, `${m} ${p}`);
});

test('routes: connecting starts a Google sign-in (audited), and refuses until the client is saved', async () => {
  const none = rig({ client: null }); assert.equal((await call(none, 'POST', '/settings/addons/gmail/accounts', { body: { label: 'Personal' } })).out.status, 409);
  const r = rig(); const { out, audit } = await call(r, 'POST', '/settings/addons/gmail/accounts', { body: { label: 'Personal' } });
  assert.equal(out.status, 200); const u = new URL(out.value.url); assert.equal(u.origin + u.pathname, GOOGLE.auth); assert.equal(u.searchParams.get('redirect_uri'), `${ORIGIN}/oauth/callback/google`);
  assert.equal(audit.at(-1).op, 'gmail-connect-start'); assert.equal((await call(r, 'GET', '/settings/addons/gmail/accounts')).out.value.pending, true);
});

test('routes: switching organizing or sending is audited, refused where Google did not grant it, and removing forgets the account and its grant', async () => {
  const r = rig(); const a = r.accounts.upsert({ label: 'Personal', email: 'me@gmail.test', scopes: { organize: true, send: false } });
  const on = await call(r, 'PATCH', `/settings/addons/gmail/accounts/${a.key}`, { body: { allow: { organize: true } } });
  assert.equal(on.out.status, 200); assert.equal(on.out.value.account.allow.organize, true); assert.equal(on.audit.at(-1).op, 'gmail-organize-on'); assert.equal(on.audit.at(-1).summary, 'personal');
  const same = await call(r, 'PATCH', `/settings/addons/gmail/accounts/${a.key}`, { body: { allow: { organize: true } } }); assert.equal(same.audit.length, 0, 'no change, no audit record');
  const send = await call(r, 'PATCH', `/settings/addons/gmail/accounts/${a.key}`, { body: { allow: { send: true } } }); assert.equal(send.out.status, 409); assert.match(send.out.value.error, /did not grant sending/);
  const off = await call(r, 'PATCH', `/settings/addons/gmail/accounts/${a.key}`, { body: { allow: { organize: false } } }); assert.equal(off.audit.at(-1).op, 'gmail-organize-off');
  assert.equal((await call(r, 'PATCH', '/settings/addons/gmail/accounts/nobody', { body: { allow: { organize: true } } })).out.status, 404);
  assert.equal((await call(r, 'PATCH', '/settings/addons/gmail/accounts/Bad%20Key!', { body: {} })).out.status, 400);
  const ren = await call(r, 'PATCH', `/settings/addons/gmail/accounts/${a.key}`, { body: { label: 'Home' } }); assert.equal(ren.out.value.account.label, 'Home');
  const gone = await call(r, 'DELETE', `/settings/addons/gmail/accounts/${a.key}`); assert.equal(gone.out.status, 200); assert.equal(gone.audit.at(-1).op, 'gmail-remove'); assert.deepEqual(r.accounts.list(), []);
});

// ---- the page Google sends the browser back to
const landing = async (r, search, who = { kind: 'ui', user: 'owner' }) => {
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = String(b); } };
  await pagesRoutes({ googleSignin: r.signin, json: () => {}, body: async () => ({}), tokens: {}, webDir: '/nonexistent', uiConfig: {}, store: {}, cache: {} }, { req: { method: 'GET', headers: {} }, res, url: new URL(`${ORIGIN}/oauth/callback/google${search}`), who, px: null });
  return res;
};

test('the callback page: finishes a real sign-in, names the account, and refuses a stranger, a bad answer and a browser that is not signed in to Neon', async () => {
  const r = rig(); const { url } = await r.signin.begin({ origin: ORIGIN, label: 'Personal' }); const state = new URL(url).searchParams.get('state');
  const anon = await landing(r, `?code=c&state=${state}`, null); assert.equal(anon.status, 401); assert.equal(r.accounts.list().length, 0, 'nothing happens for a browser that is not signed in to Neon');
  const bad = await landing(r, '?code=c&state=wrong'); assert.equal(bad.status, 400); assert.match(bad.body, /not the answer to the sign-in Neon started/); assert.equal(r.accounts.list().length, 0);
  const ok = await landing(r, `?code=c&state=${state}`); assert.equal(ok.status, 200); assert.match(ok.body, /me@gmail\.test is connected to Neon/); assert.equal(r.accounts.list().length, 1);
  assert.ok(existsSync(grantFile(r.dir, 'personal')));
  const again = await landing(r, `?code=c&state=${state}`); assert.equal(again.status, 409, 'the answer works once');
  const esc = await landing(r, '?error=%3Cscript%3Ex%3C%2Fscript%3E&state=zzz'); assert.doesNotMatch(esc.body, /<script>/, 'text from the address is escaped');
});
