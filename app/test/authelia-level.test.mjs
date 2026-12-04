import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutheliaLevel } from '../core/auth/authelia-level.mjs';
import { pagesRoutes } from '../core/server/routes/pages.mjs';

const state = (n, extra = {}) => async (url, init) => ({ ok: true, status: 200, json: async () => ({ status: 'OK', data: { username: 'x', authentication_level: n, ...extra } }), _seen: { url, init } });
const COOKIE = 'other=1; authelia_session=abc123.DEF_456~xyz; theme=dark';

test('level: 0 with no Authelia cookie (and Authelia is not asked), 1 and 2 as Authelia says', async () => {
  let asked = 0; const fetchImpl = async (u, i) => { asked += 1; return state(2)(u, i); };
  const a = createAutheliaLevel({ issuer: 'https://auth.example.test', fetchImpl });
  assert.equal(await a.level('theme=dark'), 0); assert.equal(await a.level(undefined), 0); assert.equal(asked, 0, 'nothing to ask');
  assert.equal(await createAutheliaLevel({ issuer: 'https://auth.example.test', fetchImpl: state(1) }).level(COOKIE), 1);
  assert.equal(await createAutheliaLevel({ issuer: 'https://auth.example.test', fetchImpl: state(2) }).level(COOKIE), 2);
});

test('the cookie goes only to Authelia\'s /api/state, alone, without redirects followed', async () => {
  let seen; const a = createAutheliaLevel({ issuer: 'https://auth.example.test/some/path', fetchImpl: async (u, i) => { seen = { u, i }; return state(2)(u, i); } });
  await a.level(COOKIE);
  assert.equal(seen.u, 'https://auth.example.test/api/state'); assert.equal(seen.i.headers.cookie, 'authelia_session=abc123.DEF_456~xyz', 'only the Authelia cookie, not the others');
  assert.equal(seen.i.redirect, 'manual');
});

test('covers: true at or above the level asked for, false below it, null when it cannot be told', async () => {
  const mk = (f) => createAutheliaLevel({ issuer: 'https://auth.example.test', fetchImpl: f });
  assert.equal(await mk(state(2)).covers(COOKIE, 2), true); assert.equal(await mk(state(1)).covers(COOKIE, 2), false); assert.equal(await mk(state(1)).covers(COOKIE, 1), true);
  assert.equal(await mk(state(0)).covers(COOKIE), false, 'the default is the second factor'); assert.equal(await mk(state(2)).covers('x=1'), false, 'no cookie: not signed in');
  assert.equal(await mk(async () => { throw new Error('down'); }).covers(COOKIE), null); assert.equal(await mk(async () => ({ ok: false, status: 502 })).covers(COOKIE), null);
  assert.equal(await mk(async () => ({ ok: true, json: async () => ({ data: { authentication_level: 'high' } }) })).covers(COOKIE), null, 'an odd answer is not a yes or a no');
  assert.equal(await mk(async () => ({ ok: true, json: async () => { throw new Error('not json'); } })).covers(COOKIE), null);
  assert.equal(await createAutheliaLevel({ issuer: '', fetchImpl: state(2) }).covers(COOKIE), null, 'no Authelia address: unknown');
  assert.equal(await createAutheliaLevel({ issuer: 'ftp://nope', fetchImpl: state(2) }).covers(COOKIE), null);
});

test('a cookie value that is not a plain token is ignored, so nothing odd is forwarded', async () => {
  let asked = 0; const a = createAutheliaLevel({ issuer: 'https://auth.example.test', fetchImpl: async (u, i) => { asked += 1; return state(2)(u, i); } });
  assert.equal(await a.level('authelia_session=a b; x=1'), 0); assert.equal(await a.level('authelia_session=a"b'), 0); assert.equal(asked, 0);
});

test('/sso-status passes the app name to the check and gives the answer back; for the signed-in person only', async () => {
  const run = (who, app, check) => { const out = {}; const res = { writeHead(s) { out.status = s; }, end(b) { out.body = b ? JSON.parse(b) : null; } };
    return pagesRoutes({ ssoCheck: check, json: (_r, s, v) => { out.status = s; out.body = v; }, body: async () => ({}), tokens: {}, webDir: '/none', uiConfig: {}, store: {}, cache: {} },
      { req: { method: 'GET', headers: { cookie: COOKIE } }, res, url: new URL(`http://x/sso-status?app=${app}`), who, px: null }).then(() => out); };
  const calls = []; const check = async (req, app) => { calls.push([app, req.headers.cookie]); return false; };
  assert.deepEqual(await run({ kind: 'ui', user: 'owner' }, 'money', check), { status: 200, body: { signedIn: false } }); assert.deepEqual(calls, [['money', COOKIE]]);
  assert.equal((await run({ kind: 'agent', user: 'claude' }, 'money', check)).status, 403); assert.equal((await run(null, 'money', check)).status, 401);
  assert.deepEqual((await run({ kind: 'ui', user: 'owner' }, 'money', async () => { throw new Error('boom'); })).body, { signedIn: null }, 'a check that fails is "unknown", never an error page');
});

test('/sso-status for Money Matters also says whether it answers, when Neon can ask', async () => {
  const run = async (app, moneyUp) => { const out = {};
    await pagesRoutes({ ssoCheck: async () => false, moneyUp, json: (_r, s, v) => { out.status = s; out.body = v; }, body: async () => ({}), tokens: {}, webDir: '/none', uiConfig: {}, store: {}, cache: {} },
      { req: { method: 'GET', headers: {} }, res: {}, url: new URL(`http://x/sso-status?app=${app}`), who: { kind: 'ui', user: 'owner' }, px: null });
    return out.body; };
  assert.deepEqual(await run('money', async () => true), { signedIn: false, up: true });
  assert.deepEqual(await run('money', async () => { throw new Error('timed out'); }), { signedIn: false, up: false });
  assert.deepEqual(await run('board', async () => true), { signedIn: false });
});
