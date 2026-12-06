import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdminCode, checkNewCode, normalizeCode, parseAuthorize, MAX_FAILS, LOCK_MS } from '../core/policy/admin-code.mjs';
import { createElevation } from '../core/policy/elevation.mjs';
import { setElevationCheck, setExtraRules, isSecretPath } from '../core/policy/policy.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { applySecretMarks } from './user-marks.mjs';

// The admin authorization code: a passphrase the user chooses; once set, a timed elevation needs it. Synthetic folders and a fake clock; the real config is never touched.
const tmp = (p = 'admincode-') => mkdtempSync(join(tmpdir(), p));
const H = '/home/neon';
const CODE = 'Picard four seven alpha tango', min = (n) => n * 60000;
afterEach(() => { setElevationCheck(null); setExtraRules(null); });
const clock = (start = Date.UTC(2026, 10, 17, 15, 0, 0)) => { let t = start; const fn = () => t; fn.add = (ms) => { t += ms; }; return fn; };
function fixture({ code = CODE } = {}) {
  const now = clock(), audit = [], file = join(tmp(), 'admin-code.json');
  const ac = createAdminCode({ file, now, audit: (x) => audit.push(x) }); if (code) ac.set(code);
  const e = createElevation({ file: join(tmp(), 'elevation.json'), audit: (x) => audit.push(x), now }); setElevationCheck((s) => e.active(s));
  return { ac, e, now, audit, file };
}

test('a code is normalised (case, spaces) so a phrase is forgiving to type; weak or malformed ones are refused with the reason', () => {
  assert.equal(normalizeCode('  Picard   FOUR\tseven\nalpha tango '), 'picard four seven alpha tango');
  assert.deepEqual(checkNewCode(CODE), []);
  for (const [bad, re] of [['short one', /too short/], ['aaaaaaaaaaaaaaaa', /4 different/], ['x'.repeat(201), /too long/], ['/authorize my long phrase here', /without "\/authorize"/], ['has a \u0007 bell in it ok', /control/]]) assert.match(checkNewCode(bad).join(' '), re, bad);
});

test('/authorize: options are name=value and come first, so a code that begins with a number or the word "code" is never eaten; anything else is not a command', () => {
  assert.deepEqual(parseAuthorize('/authorize Picard four seven'), { minutes: null, scope: 'code', code: 'Picard four seven' });
  assert.deepEqual(parseAuthorize('  /AUTHORIZE minutes=45 scope=secrets blue  moon rising '), { minutes: 45, scope: 'secrets', code: 'blue  moon rising' });
  assert.deepEqual(parseAuthorize('/authorize 30 code words here'), { minutes: null, scope: 'code', code: '30 code words here' });
  assert.match(parseAuthorize('/authorize scope=root x y z').error, /could not read/); assert.match(parseAuthorize('/authorize minutes=x blue moon').error, /could not read/);
  assert.equal(parseAuthorize('/authorize').code, '');
  for (const no of ['hello', 'please /authorize me', '/authorized things', '/authorize-all', '', null, undefined]) assert.equal(parseAuthorize(no), null, String(no));
});

test('the store keeps only a salted hash (mode 600), accepts the right code however it is typed, refuses wrong ones, and never logs what was tried', () => {
  const f = fixture();
  assert.equal(f.ac.isSet(), true); const raw = readFileSync(f.file, 'utf8'); assert.ok(!/picard|alpha|tango/i.test(raw), 'no plaintext'); assert.equal(statSync(f.file).mode & 0o777, 0o600);
  const rec = JSON.parse(raw); assert.deepEqual([rec.kdf, rec.salt.length, rec.hash.length], ['scrypt', 32, 64]);
  assert.equal(f.ac.verify('picard FOUR seven alpha   tango').ok, true);
  const w = f.ac.verify('Picard four seven alpha WRONG'); assert.deepEqual([w.ok, w.reason, w.triesLeft], [false, 'wrong', MAX_FAILS - 1]); assert.match(f.ac.denyText(w), /not accepted\. 4 tries left/);
  for (const nope of ['', '   ', 'x'.repeat(5000)]) assert.equal(f.ac.verify(nope).ok, false);
  assert.ok(!JSON.stringify(f.audit).match(/picard|alpha|tango|WRONG|xxxx/i), 'the audit never holds the text tried');
  assert.ok(f.audit.some((a) => a.tool === 'admin-code' && a.op === 'accepted') && f.audit.some((a) => a.op === 'rejected'));
  const again = createAdminCode({ file: f.file, now: f.now }); assert.equal(again.verify(CODE).ok, true, 'a restart keeps the code');
  assert.throws(() => f.ac.set('too short'), /too short/);
});

test('five wrong tries lock it (the right code is refused while locked), the lock survives a restart and doubles, and a right code clears the count', () => {
  const f = fixture();
  for (let i = 1; i < MAX_FAILS; i++) assert.equal(f.ac.verify('wrong wrong wrong ' + i).reason, 'wrong');
  assert.equal(f.ac.verify('wrong wrong wrong x').reason, 'locked');
  const locked = f.ac.verify(CODE); assert.deepEqual([locked.ok, locked.reason], [false, 'locked'], 'even the right code waits out the lock'); assert.match(f.ac.denyText(locked), /Locked for 15 minutes/);
  assert.equal(createAdminCode({ file: f.file, now: f.now }).verify(CODE).reason, 'locked', 'a restart does not unlock it');
  f.now.add(LOCK_MS + 1000); assert.equal(f.ac.view().locked, false);
  for (let i = 0; i < MAX_FAILS; i++) f.ac.verify('wrong again ' + i);
  assert.equal(f.ac.view().retryInSec, 30 * 60, 'the second lock is twice as long');
  f.now.add(31 * 60000); assert.equal(f.ac.verify(CODE).ok, true);
  for (let i = 1; i < MAX_FAILS; i++) assert.equal(f.ac.verify('nope nope nope ' + i).triesLeft, MAX_FAILS - i, 'success reset the count');
});

test('fail closed: a damaged file still means a code is required and nothing matches; clear and set repair it; no file means no code is required', () => {
  const f = fixture(); writeFileSync(f.file, '{ not json');
  assert.equal(f.ac.isSet(), true); const v = f.ac.verify(CODE); assert.deepEqual([v.ok, v.reason], [false, 'corrupt']); assert.match(f.ac.denyText(v), /damaged/);
  f.ac.clear(); assert.deepEqual([f.ac.isSet(), existsSync(f.file), f.ac.verify(CODE).reason], [false, false, 'not-set']);
  f.ac.set(CODE); assert.equal(f.ac.verify(CODE).ok, true);
});

test('the code file sits in the shell\'s config folder: with opt-in secret rules configured, no assistant tool reaches it, even with the strongest elevation running', () => {
  applySecretMarks({ home: H });
  const f = fixture(); const p = `${H}/.config/neon/admin-code.json`;
  assert.equal(isSecretPath(p), true); f.e.grant({ scopes: ['secrets'], minutes: 30 }); assert.equal(isSecretPath(p), true, 'the floor is never lifted');
});

// ---- the gateway: with a code set, an assistant can only point the user to it; a card never starts a grant
function world(code) {
  const f = fixture({ code }); const opened = [], rows = [];
  const asks = { open: () => [], answer: async () => ({}), expireDue: () => [], recoverInterrupted: () => [] };
  const devices = { known: () => ['remote1', 'neon'], readFile: async () => 'x', listDir: async () => 'a', writeFile: async () => ({ bytes: 1 }), runCommand: async () => ({ ok: true, code: 0, output: 'ok' }), undoWrite: async () => ({}) };
  const gw = createGateway({ devices, ha: null, upstreams: {}, asks: { ...asks, create: () => { opened.push(1); } }, audit: (e) => rows.push(e), home: H, now: () => new Date(f.now()), elevation: f.e, adminCode: f.ac });
  return { ...f, gw, opened, rows };
}
const cloud = { user: 'claude', class: 'cloud' };

test('with a code set: request_elevation raises no card and tells the assistant to leave it to the user; the status says so; a stale card cannot grant', async () => {
  const w = world(CODE);
  const r = await w.gw.call('request_elevation', { scopes: ['code'], minutes: 15, reason: 'edit the Shop' }, cloud);
  assert.ok(!r.ev, 'no card'); assert.match(r.text, /needs the user's authorization code/); assert.match(r.text, /never see or handle the code/); assert.match(r.text, /Then stop/); assert.equal(w.e.status().active, false);
  assert.match((await w.gw.call('elevation_status', {}, cloud)).text, /OFF\..*admin code/s);
  await assert.rejects(() => w.gw.executeApproved('elevation_grant', { scopes: ['code'], minutes: 15, reason: 'x' }, cloud), /authorization code/); assert.equal(w.e.status().active, false, 'an old card did nothing');
  assert.ok(!/picard|alpha|tango/i.test(JSON.stringify(r) + JSON.stringify(w.rows)), 'the code never appears in anything an assistant sees or the audit holds');
});

test('without a code the gateway behaves exactly as before: the card still grants', async () => {
  const w = world(null);
  assert.match((await w.gw.call('elevation_status', {}, cloud)).text, /^Admin elevation is OFF\. The normal walls apply\.$/);
  const out = await w.gw.executeApproved('elevation_grant', { scopes: ['code'], minutes: 15, reason: 'x' }, cloud); assert.match(out, /ON until/); assert.equal(w.e.active('code'), true);
});

// ---- HTTP: the Admin dialog's route and the chat line
async function boot({ code = CODE } = {}) {
  const f = fixture({ code }), dir = tmp('admincode-srv-'), sent = [];
  const chat = () => ({ status: { running: false, runners: [] }, session: 'main', tick: async () => {}, send: async (text) => { sent.push(text); return { ok: true, id: sent.length }; } });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, ph: { user: 'owner', kind: 'phone', scope: 'phone' } },
    webDir: new URL('../web/', import.meta.url).pathname, elevation: f.e, adminCode: f.ac, chat });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  return { ...f, sent, call, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('the Admin dialog route: the status says a code is needed; no code or a wrong one grants nothing; the right one grants under "admin code"; a bad request costs no try; End needs no code', async () => {
  const t = await boot();
  const s = await t.call('ui-1', 'GET', '/elevation'); assert.deepEqual([s.body.codeRequired, s.body.code.locked], [true, false]); assert.ok(!JSON.stringify(s.body).match(/hash|salt|picard/i));
  for (const b of [{ scopes: ['code'], minutes: 15 }, { scopes: ['code'], minutes: 15, code: 'wrong wrong wrong' }]) { const r = await t.call('ui-1', 'POST', '/elevation', b); assert.equal(r.status, 403); assert.match(r.body.error, /not accepted/); }
  assert.equal(t.e.status().active, false);
  assert.equal((await t.call('ui-1', 'POST', '/elevation', { scopes: ['root'], code: CODE })).status, 400); assert.equal((await t.call('ui-1', 'POST', '/elevation', { scopes: ['code'], minutes: 999, code: 'zzz zzz zzz' })).status, 400);
  const ok = await t.call('ui-1', 'POST', '/elevation', { scopes: ['code'], minutes: 15, reason: 'Shop work', code: CODE.toUpperCase() });
  assert.equal(ok.status, 200); assert.deepEqual([ok.body.active, ok.body.scopes, ok.body.by, ok.body.via, ok.body.reason], [true, ['code'], 'owner', 'admin code', 'Shop work']);
  assert.ok(!JSON.stringify(ok.body).match(/picard|alpha/i));
  assert.equal(t.ac.view().locked, false, 'two wrong tries and a right one: not locked'); assert.equal((await t.call('ui-1', 'DELETE', '/elevation')).body.active, false);
  assert.ok(!JSON.stringify(t.audit).match(/picard|alpha|tango|wrong wrong/i), 'no text tried is ever logged');
  t.close();
});

test('the dialog route locks after five wrong codes (429) and no assistant, phone or anonymous token can try a code at all', async () => {
  const t = await boot();
  for (const tok of [null, 'ag', 'ph']) { const r = await t.call(tok, 'POST', '/elevation', { scopes: ['code'], code: CODE }); assert.ok([401, 403, 302].includes(r.status), `${tok} -> ${r.status}`); }
  assert.equal(t.ac.verify('probe').triesLeft, MAX_FAILS - 1, 'those tokens did not even reach the check, and only this probe cost a try');
  for (let i = 0; i < MAX_FAILS - 1; i++) await t.call('ui-1', 'POST', '/elevation', { scopes: ['code'], code: 'nope nope nope ' + i });
  const r = await t.call('ui-1', 'POST', '/elevation', { scopes: ['code'], code: CODE }); assert.equal(r.status, 429); assert.match(r.body.error, /Locked for 15 minutes/); assert.equal(t.e.status().active, false);
  t.close();
});

test('with NO code set the Admin button works as before and /authorize explains there is nothing to authorize with (and is still not forwarded)', async () => {
  const t = await boot({ code: null });
  assert.equal((await t.call('ui-1', 'GET', '/elevation')).body.codeRequired, false);
  const a = await t.call('ui-1', 'POST', '/chat/send', { text: '/authorize anything at all here' }); assert.equal(a.status, 400); assert.match(a.body.error, /No admin code is set/); assert.deepEqual(t.sent, []);
  const g = await t.call('ui-1', 'POST', '/elevation', { scopes: ['code'], minutes: 15 }); assert.deepEqual([g.status, g.body.via], [200, 'ui']);
  t.close();
});

test('/authorize in the main chat: right code grants (options honoured); wrong, locked, document-chat and malformed lines are refused; NOTHING is ever forwarded to an engine; other messages still are', async () => {
  const t = await boot();
  let r = await t.call('ui-1', 'POST', '/chat/send', { text: `/authorize minutes=45 scope=secrets ${CODE}` });
  assert.deepEqual([r.status, r.body.handled, r.body.elevation.scopes, r.body.elevation.via], [200, 'authorize', ['secrets'], 'admin code']); assert.match(r.body.text, /ON for 45 minutes/); assert.ok(!JSON.stringify(r.body).match(/picard|alpha|tango/i));
  assert.ok(t.e.status().remainingMs > min(44) && t.e.status().remainingMs <= min(45));
  await t.call('ui-1', 'DELETE', '/elevation');
  r = await t.call('ui-1', 'POST', '/chat/send', { text: `/authorize ${CODE}` }); assert.deepEqual([r.status, r.body.elevation.scopes, Math.round(r.body.elevation.remainingMs / 60000)], [200, ['code'], 30], 'defaults: code, 30 minutes');
  await t.call('ui-1', 'DELETE', '/elevation');
  r = await t.call('ui-1', 'POST', '/chat/send', { text: '/authorize totally wrong phrase' }); assert.deepEqual([r.status, r.body.handled], [403, 'authorize']); assert.match(r.body.error, /not accepted/); assert.equal(t.e.status().active, false);
  r = await t.call('ui-1', 'POST', '/chat/send', { text: `/authorize ${CODE}`, document: { path: '/Documents/x.docx' } }); assert.equal(r.status, 400); assert.match(r.body.error, /main Neon chat/);
  r = await t.call('ui-1', 'POST', '/chat/send', { text: '/authorize scope=root some phrase' }); assert.equal(r.status, 400);
  r = await t.call('ui-1', 'POST', '/chat/send', { text: '/authorize minutes=9999 ' + CODE }); assert.equal(r.status, 400, 'a bad request does not cost a try'); assert.equal(t.ac.view().locked, false);
  for (const tok of ['ag', 'ph', null]) { r = await t.call(tok, 'POST', '/chat/send', { text: `/authorize ${CODE}` }); assert.ok([401, 403, 302].includes(r.status), String(tok)); }
  for (let i = 0; i < MAX_FAILS; i++) r = await t.call('ui-1', 'POST', '/chat/send', { text: '/authorize nope nope nope ' + i });
  r = await t.call('ui-1', 'POST', '/chat/send', { text: `/authorize ${CODE}` }); assert.deepEqual([r.status, r.body.handled], [429, 'authorize']);
  assert.deepEqual(t.sent, [], 'no /authorize line, right or wrong, reached the chat manager');
  r = await t.call('ui-1', 'POST', '/chat/send', { text: 'what is on my calendar?' }); assert.deepEqual([r.status, t.sent], [202, ['what is on my calendar?']]);
  r = await t.call('ui-1', 'POST', '/chat/send', { text: 'please /authorize me' }); assert.equal(r.status, 202, 'only a line that STARTS with /authorize is the command');
  t.close();
});

test('the command line: set (from a pipe), status, a weak code refused, clear; the file it writes verifies', () => {
  const cfg = tmp('admincode-cli-'), run = (args, input) => spawnSync(process.execPath, [new URL('../bin/admin-code.mjs', import.meta.url).pathname, ...args], { env: { ...process.env, SHELL_CFG: cfg }, input, encoding: 'utf8' });
  assert.match(run(['status']).stdout, /No code is set/);
  const bad = run(['set'], 'short\n'); assert.equal(bad.status, 1); assert.match(bad.stdout, /Not set: .*too short/); assert.equal(existsSync(join(cfg, 'admin-code.json')), false);
  const ok = run(['set'], CODE + '\n'); assert.equal(ok.status, 0); assert.match(ok.stdout, /Admin code set/); assert.ok(!ok.stdout.includes(CODE) && !ok.stderr.includes(CODE), 'the code is never echoed');
  assert.equal(createAdminCode({ file: join(cfg, 'admin-code.json') }).verify(CODE).ok, true); assert.equal(statSync(join(cfg, 'admin-code.json')).mode & 0o777, 0o600); assert.match(run(['status']).stdout, /A code is set\./);
  assert.match(run(['clear']).stdout, /removed/); assert.match(run(['status']).stdout, /No code is set/); assert.equal(run(['bogus']).status, 1);
});

test('the pages and wiring: the dialog asks for the code with a password field and sends it only to /elevation; the chat box clears a /authorize line whatever the answer; serve.mjs builds the store in the config folder', () => {
  const el = readFileSync(new URL('../web/elevation.js', import.meta.url), 'utf8'), ov = readFileSync(new URL('../web/overlay.js', import.meta.url), 'utf8'), sv = readFileSync(new URL('../bin/serve.mjs', import.meta.url), 'utf8');
  assert.match(el, /type: 'password'[^}]*autocomplete: 'off'/); assert.match(el, /codeVal = ''; return act\('POST', b\)/); assert.ok(!/localStorage|sessionStorage/.test(el), 'the code is never kept in storage');
  assert.match(ov, /isAuth\)[^\n]*ta\.value = ''/); assert.match(ov, /const isAuth = \/\^\\\/authorize/);
  assert.match(sv, /createAdminCode\(\{ file: `\$\{CFG\}\/admin-code\.json`, audit \}\)/);
});
