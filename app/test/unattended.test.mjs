import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElevation, validateGrant, MAX_UNATTENDED_MINUTES, SCOPES } from '../core/policy/elevation.mjs';
import { setElevationCheck } from '../core/policy/policy.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createDevices } from '../devices/devices.mjs';
import { zonedUntil, zonedInput, nextMorning, zonedClock } from '../web/elevation-time.js';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { secretMarksForFile } from './user-marks.mjs';

// Unattended work: an Admin grant with a DEADLINE (up to 24 h) under which risky commands in the workspace container and file writes need no card, and nothing else changes.
// Ported from the old shell (2026-11-21). Synthetic paths and temp folders only.
const tmp = (p = 'unatt-') => mkdtempSync(join(tmpdir(), p));
const H = '/home/neon';
const CHI = 'America/Chicago';
secretMarksForFile({ home: H });
afterEach(() => setElevationCheck(null));
const clock = (start = Date.UTC(2026, 10, 22, 4, 0, 0)) => { let t = start; const fn = () => t; fn.add = (ms) => { t += ms; }; return fn; };
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
function fixture(opts = {}) {
  const now = clock(), audit = [], file = join(tmp(), 'elevation.json');
  const e = createElevation({ file, audit: (x) => audit.push(x), now, ...opts });
  setElevationCheck((s) => e.active(s));
  return { e, now, audit, file };
}

// ---- the deadline picker's time helpers (browser side; pure functions)
test('a deadline typed in the server zone converts to the right instant in winter and summer, whatever the browser zone is; the default is the next 6:30 a.m.', () => {
  assert.equal(zonedUntil('2026-11-22T06:30', CHI), '2026-11-22T12:30:00.000Z');
  assert.equal(zonedUntil('2026-07-22T06:30', CHI), '2026-07-22T11:30:00.000Z');
  assert.equal(zonedUntil('2026-11-22T06:30', 'UTC'), '2026-11-22T06:30:00.000Z');
  assert.equal(zonedUntil('2026-11-22T06:30', 'Asia/Kolkata'), '2026-11-22T01:00:00.000Z', 'a half-hour zone');
  assert.equal(nextMorning(Date.parse('2026-11-22T04:30:00Z'), CHI), '2026-11-22T06:30', '10:30 pm Central: the coming morning');
  assert.equal(nextMorning(Date.parse('2026-11-22T12:30:00Z'), CHI), '2026-11-23T06:30', 'exactly 6:30 has passed: tomorrow');
  assert.equal(nextMorning(Date.parse('2026-12-31T23:30:00-06:00'), CHI), '2027-01-01T06:30');
  assert.equal(zonedInput(Date.parse('2026-11-22T12:30:00Z'), CHI), '2026-11-22T06:30');
  assert.match(zonedClock('2026-11-22T12:30:00Z', CHI), /Nov 22, 2026.*6:30 AM CST/);
});
test('a wall-clock time that does not exist, happens twice, or is not a date cannot silently choose a deadline', () => {
  for (const v of ['2026-03-08T02:30', '2026-11-01T01:30', '2026-02-30T06:30', '', '6:30']) assert.throws(() => zonedUntil(v, CHI), `${v} must be refused`);
});

// ---- the grant rules
test('unattended must stand alone, have a deadline within 24 hours, and say what it is for; the other scopes still take minutes', () => {
  const now = Date.UTC(2026, 10, 22, 4, 0, 0), ok = { scopes: ['unattended'], until: iso(now + 6 * HOUR), reason: 'run the grader tests overnight' };
  assert.deepEqual(validateGrant(ok, { now }), { until: iso(now + 6 * HOUR), scopes: ['unattended'], reason: 'run the grader tests overnight' });
  assert.throws(() => validateGrant({ ...ok, scopes: ['unattended', 'code'] }, { now }), /on its own/);
  assert.throws(() => validateGrant({ scopes: ['unattended'], minutes: 30, reason: 'x' }, { now }), /explicit until/);
  assert.throws(() => validateGrant({ ...ok, minutes: 30 }, { now }), /until or minutes, not both/);
  assert.throws(() => validateGrant({ ...ok, reason: '  ' }, { now }), /reason is required/);
  assert.throws(() => validateGrant({ ...ok, until: iso(now - 1000) }, { now }), /future and within 1440 minutes/);
  assert.throws(() => validateGrant({ ...ok, until: iso(now + 24 * HOUR + 60000) }, { now }), /future and within 1440 minutes/);
  assert.doesNotThrow(() => validateGrant({ ...ok, until: iso(now + 24 * HOUR) }, { now }));
  for (const bad of ['tomorrow', '2026-11-22T10:00', '2026-02-30T10:00:00Z', 12345]) assert.throws(() => validateGrant({ ...ok, until: bad }, { now }), /until must/, String(bad));
  assert.deepEqual(validateGrant({ scopes: ['code'], minutes: 15 }, { now }), { minutes: 15, scopes: ['code'], reason: '' }, 'code is unchanged');
  assert.throws(() => validateGrant({ scopes: ['code'], until: iso(now + 3 * HOUR), reason: 'x' }, { now }), /future and within 120 minutes/, 'a code grant may not use the long deadline');
  assert.equal(MAX_UNATTENDED_MINUTES, 1440); assert.ok(SCOPES.unattended.say.length > 50);
});

test('the store: an unattended grant runs to its deadline, implies code but never secrets, and is audited with its deadline', () => {
  const { e, now, audit } = fixture(), until = iso(now() + 8 * HOUR);
  const v = e.grant({ scopes: ['unattended'], until, reason: 'overnight build' }, { actor: 'owner', via: 'ui' });
  assert.deepEqual([v.active, v.scopes, v.until, v.via, v.timeZone.length > 0], [true, ['unattended'], until, 'ui', true]);
  assert.deepEqual([e.active('unattended'), e.active('code'), e.active('secrets')], [true, true, false]);
  const g = audit.find((a) => a.op === 'grant'); assert.deepEqual([g.scopes, g.until, g.minutes], [['unattended'], until, 480]);
  now.add(8 * HOUR - 1); assert.equal(e.active('unattended'), true); now.add(1); assert.equal(e.active('unattended'), false, 'ends at the deadline by itself');
  assert.ok(audit.some((a) => a.op === 'expire'));
});

test('only the signed-in owner can start it: a card, an assistant or any other door is refused, and a failed save starts nothing', () => {
  const { e, now } = fixture(), a = { scopes: ['unattended'], until: iso(now() + HOUR), reason: 'x' };
  for (const via of ['approval card', 'assistant', 'phone', '']) assert.throws(() => e.grant(a, { actor: 'owner', via }), /yourself in Admin/, `via ${via}`);
  assert.equal(e.active('unattended'), false);
  assert.equal(e.grant(a, { actor: 'owner', via: 'admin code' }).active, true, 'the admin-code door works too');
  // A grant file that cannot be written (the folder is read-only) means no grant: nothing runs on an authorization that would not survive a restart.
  const dir = tmp('unatt-ro-'), file = join(dir, 'sub', 'elevation.json'); mkdirSync(join(dir, 'sub')); chmodSync(join(dir, 'sub'), 0o500);
  const r = createElevation({ file, now });
  try { assert.throws(() => r.grant(a, { actor: 'owner', via: 'ui' }), /Could not save authorization/); assert.equal(r.active('unattended'), false); }
  finally { chmodSync(join(dir, 'sub'), 0o700); }
});

test('the grant survives a restart until its deadline; a copy made by anything but the owner doors, or tampered with, is ignored', () => {
  const { e, now, file } = fixture(), until = iso(now() + 6 * HOUR);
  e.grant({ scopes: ['unattended'], until, reason: 'overnight' }, { actor: 'owner', via: 'ui' });
  const again = createElevation({ file, now }); assert.equal(again.active('unattended'), true, 'resumed');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  for (const bad of [{ ...saved, via: 'approval card' }, { ...saved, via: 'assistant' }, { ...saved, grantedAt: undefined }, { ...saved, reason: '' }, { ...saved, until: saved.until + 30 * HOUR }, { ...saved, scopes: ['unattended', 'secrets'] }]) {
    writeFileSync(file, JSON.stringify(bad)); assert.equal(createElevation({ file, now }).active('unattended'), false, `ignored: ${JSON.stringify(bad).slice(0, 80)}`);
    writeFileSync(file, JSON.stringify(saved));
  }
  now.add(7 * HOUR); assert.equal(createElevation({ file, now }).active('unattended'), false, 'past its deadline');
});

// ---- the gateway
function world({ nodes = ['workspace', 'remote1'] } = {}) {
  const f = fixture(), calls = { run: [], write: [] };
  const devices = {
    known: () => nodes, canRunUnattended: (d) => d === 'workspace', readFile: async () => 'contents', listDir: async () => 'a',
    writeFile: async (d, p) => { calls.write.push([d, p]); return { bytes: 3, backedUp: true, undoId: 'u1' }; },
    runCommand: async (d, cmd, opts) => { calls.run.push({ d, cmd, ...opts }); return { ok: true, code: 0, output: `ran ${cmd}` }; }, undoWrite: async () => ({}),
  };
  let gw; const asks = new Asks({ dir: tmp('unatt-asks-'), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!(['run_command', 'write_file', 'read_file', 'list_dir'].includes(a.tool) || gw.needsApproval(a.tool))) throw Object.assign(new Error('not an action that can be approved'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; },
    say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  const rows = []; gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => { rows.push(e); f.audit.push(e); }, home: H, now: () => new Date(f.now()), elevation: f.e });
  const start = (scopes = ['unattended'], hours = 6) => f.e.grant({ scopes, until: iso(f.now() + hours * HOUR), reason: 'overnight work' }, { actor: 'owner', via: 'ui' });
  return { ...f, gw, asks, rows, calls, start, devices };
}
const cloud = { user: 'claude', class: 'cloud' };
const RISKY = 'rm -rf build/old'; // a command that needs a card

test('an assistant cannot ask for it: the request tool does not offer it, refuses it, and no card can describe or run it', async () => {
  const w = world();
  await assert.rejects(() => w.gw.call('request_elevation', { scopes: ['unattended'], reason: 'overnight' }, cloud), /yourself with the Admin button/);
  assert.equal(w.asks.open().length, 0, 'no card was raised');
  assert.throws(() => w.gw.describe('elevation_grant', { scopes: ['unattended'], until: iso(Date.now() + HOUR), reason: 'x' }), /assistants cannot request/); // describe validates against the real clock
  await assert.rejects(() => w.gw.executeApproved('elevation_grant', { scopes: ['unattended'], until: iso(w.now() + HOUR), reason: 'x' }, cloud), /yourself in Admin|until|minutes/);
  assert.equal(w.e.active('unattended'), false);
  const tool = w.gw.list().find((t) => t.name === 'request_elevation'); assert.ok(tool);
  assert.deepEqual(tool.inputSchema.properties.scopes.items.enum, ['code', 'secrets'], 'unattended is not offered to assistants');
});

test('run_command: with no grant a risky command is a card; unattended runs it without one in the workspace container only, with the deadline attached and the audit marking it', async () => {
  const w = world();
  const before = await w.gw.call('run_command', { device: 'workspace', command: RISKY }, cloud); assert.ok(before.ev, 'before: a card'); assert.equal(w.calls.run.length, 0); w.asks.release('claude-code');
  const g = w.start(); const r = await w.gw.call('run_command', { device: 'workspace', command: RISKY }, cloud);
  assert.ok(!r.ev); assert.match(r.text, /ran rm -rf build\/old/); assert.equal(w.calls.run.length, 1);
  assert.equal(w.calls.run[0].unattendedUntil, Date.parse(g.until)); assert.ok(w.calls.run[0].timeout <= 60000);
  const row = w.rows.at(-1); assert.deepEqual([row.tool, row.tier, row.authorizedUntil, row.elevated], ['run_command', 'unattended', g.until, ['unattended']]);
});

test('run_command: every other rule still holds under it', async () => {
  const w = world(); w.start();
  const other = await w.gw.call('run_command', { device: 'remote1', command: RISKY }, cloud); assert.ok(other.ev, 'another device keeps its card'); w.asks.release('claude-code');
  for (const deploy of ['git push origin main', 'railway up', 'vercel deploy --prod']) { const r = await w.gw.call('run_command', { device: 'workspace', command: deploy }, cloud); assert.ok(r.ev, `${deploy} keeps its card`); w.asks.release('claude-code'); }
  const ask = await w.gw.call('run_command', { device: 'workspace', command: RISKY }, { ...cloud, forceAsk: true }); assert.ok(ask.ev, 'a tool marked always-ask keeps its card'); w.asks.release('claude-code');
  await assert.rejects(() => w.gw.call('run_command', { device: 'workspace', command: `cat ${H}/.ssh/id_ed25519` }, cloud), /secret|holds secrets|refused/, 'secrets stay refused');
  assert.equal(w.calls.run.length, 0, 'none of these ran');
});

test('run_command: the walls come back at the deadline and when it is ended early', async () => {
  const w = world(); w.start(['unattended'], 2);
  assert.ok(!(await w.gw.call('run_command', { device: 'workspace', command: RISKY }, cloud)).ev);
  w.e.revoke({ actor: 'owner', via: 'ui' }); const after = await w.gw.call('run_command', { device: 'workspace', command: RISKY }, cloud); assert.ok(after.ev, 'ended: a card'); w.asks.release('claude-code');
  w.start(['unattended'], 1); w.now.add(HOUR); const late = await w.gw.call('run_command', { device: 'workspace', command: RISKY }, cloud); assert.ok(late.ev, 'past the deadline: a card'); assert.equal(w.calls.run.length, 1);
  w.asks.release('claude-code'); // a plain code grant does not unlock unattended commands
  w.e.grant({ scopes: ['code'], minutes: 30 }); const code = await w.gw.call('run_command', { device: 'workspace', command: RISKY }, cloud); assert.ok(code.ev, 'a code grant is not unattended'); assert.equal(w.calls.run.length, 1);
});

test('write_file: a write outside the safe folders needs no card under unattended work (with its backup and undo id); opt-in secrets still refuse', async () => {
  const w = world(), dot = `${H}/.config/tool/settings.toml`;
  const before = await w.gw.call('write_file', { device: 'workspace', path: dot, content: 'abc' }, cloud); assert.ok(before.ev, 'before: a card'); assert.equal(w.calls.write.length, 0); w.asks.release('claude-code');
  w.start(); const r = await w.gw.call('write_file', { device: 'workspace', path: dot, content: 'abc' }, cloud);
  assert.ok(!r.ev && /Wrote 3 bytes/.test(r.text) && /undo_change with id u1/.test(r.text)); assert.deepEqual(w.calls.write, [['workspace', dot]]); assert.deepEqual(w.rows.at(-1).elevated, ['unattended']);
  const ask = await w.gw.call('write_file', { device: 'workspace', path: dot, content: 'abc' }, { ...cloud, forceAsk: true }); assert.ok(ask.ev, 'always-ask keeps its card'); w.asks.release('claude-code');
  for (const p of [`${H}/.ssh/id_ed25519`, `${H}/.config/neon/tokens.json`, `${H}/.config/neon/elevation.json`]) await assert.rejects(() => w.gw.call('write_file', { device: 'workspace', path: p, content: 'x' }, cloud), /holds secrets/, `still refused: ${p}`);
  assert.equal(w.calls.write.length, 1);
});

// ---- the device runner
function nodeWorld() {
  const sent = [], reg = [{ id: 'workspace', shell: 'posix', home: '/home/neon' }, { id: 'host', shell: 'posix', home: '/home/owner' }, { id: 'owner-pc', shell: 'powershell', home: 'C:\\Users\\x' }];
  const hub = { registry: { list: () => reg }, online: () => true, call: async (id, op, args, o) => { sent.push({ id, op, args, o }); return { code: 0, stdout: 'done', stderr: '' }; } };
  const d = createDevices({ home: '/home/neon', dataDir: tmp('unatt-dev-'), local: null, hub });
  return { d, sent };
}
test('the device runner: only the workspace container runs an unattended command, as typed, with its timeout cut to the time left; an expired or foreign request is refused before anything is sent', async () => {
  const { d, sent } = nodeWorld(); const cmd = 'printf x > out.txt';
  assert.equal(d.canRunUnattended('workspace'), true); for (const other of ['host', 'owner-pc', 'neon', 'nope']) assert.equal(d.canRunUnattended(other), false, other);
  const r = await d.runCommand('workspace', cmd, { klass: 'cloud', unattendedUntil: Date.now() + 25000, timeout: 60000 });
  assert.equal(r.ok, true); assert.equal(sent.length, 1); assert.equal(sent[0].op, 'run'); assert.equal(sent[0].args.cmd, cmd, 'exactly as typed');
  assert.ok(sent[0].args.timeout <= 25 && sent[0].args.timeout >= 1, `timeout ${sent[0].args.timeout}s is capped by the 25 s left`);
  await assert.rejects(() => d.runCommand('workspace', 'echo x', { unattendedUntil: Date.now() - 1 }), /expired/);
  await assert.rejects(() => d.runCommand('workspace', 'echo x', { unattendedUntil: Date.now() + 500 }), /expired before execution/);
  await assert.rejects(() => d.runCommand('workspace', 'echo x', { unattendedUntil: Number.NaN }), /expired or unavailable/);
  await assert.rejects(() => d.runCommand('host', 'echo x', { unattendedUntil: Date.now() + 60000 }), /unavailable/);
  await assert.rejects(() => d.runCommand('workspace', cmd, {}), /needs approval/, 'without the deadline a risky command still needs approval here');
  assert.equal(sent.length, 1, 'nothing else was sent');
});
test('a non-Docker install (a local device) has no unattended commands at all: there is no container wall', () => {
  const sent = []; const d = createDevices({ home: tmp('unatt-home-'), dataDir: tmp('unatt-dev-'), local: 'neon', hub: null, run: async (...a) => { sent.push(a); return { stdout: '' }; } });
  assert.equal(d.canRunUnattended('neon'), false); assert.equal(d.canRunUnattended('workspace'), false);
});

// ---- the page
test('the Admin page offers a deadline picker in the server zone for unattended work, and the new script is served', async () => {
  const web = new URL('../web/', import.meta.url).pathname, js = readFileSync(`${web}elevation.js`, 'utf8'), css = readFileSync(`${web}elevation.css`, 'utf8');
  assert.match(js, /datetime-local/); assert.match(js, /zonedUntil\(deadline, tz\(\)\)/); assert.match(js, /nextMorning/); assert.match(css, /datetime-local/);
  assert.equal((js.match(/innerHTML/g) ?? []).length, 0, 'text is still set with textContent only');
  const pages = readFileSync(new URL('../core/server/routes/pages.mjs', import.meta.url), 'utf8'); assert.match(pages, /\/elevation-time\.js/);
});

// ---- the HTTP door (the signed-in person only), on the real clock because the route validates the deadline against it
async function boot() {
  const audit = [], file = join(tmp('unatt-srv-'), 'elevation.json'), e = createElevation({ file, audit: (x) => audit.push(x) }); setElevationCheck((s) => e.active(s));
  const srv = createSessionServer({ dir: tmp('unatt-srv-dir-'), tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, loc: { user: 'opencode', kind: 'agent', class: 'local', scope: 'mcp-shell' }, ph: { user: 'owner', kind: 'phone', scope: 'phone' } },
    webDir: new URL('../web/', import.meta.url).pathname, elevation: e });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }).then(async (r) => ({ status: r.status, type: r.headers.get('content-type'), body: await r.json().catch(() => ({})) }));
  return { e, audit, srv, call, base, close: () => { srv.closeAllConnections(); srv.close(); } };
}
test('over HTTP the signed-in person starts unattended work with a deadline and a reason; bad input and every other token change nothing', async () => {
  const t = await boot(), until = iso(Date.now() + 6 * HOUR);
  for (const b of [{ scopes: ['unattended'], reason: 'x' }, { scopes: ['unattended'], until }, { scopes: ['unattended'], minutes: 30, reason: 'x' }, { scopes: ['unattended', 'code'], until, reason: 'x' }, { scopes: ['unattended'], until: iso(Date.now() + 25 * HOUR), reason: 'x' }, { scopes: ['code'], until, reason: 'x' }]) {
    const r = await t.call('ui-1', 'POST', '/elevation', b); assert.equal(r.status, 400, JSON.stringify(b)); assert.ok(r.body.error);
  }
  for (const tok of ['ag', 'loc', 'ph', null]) { const r = await t.call(tok, 'POST', '/elevation', { scopes: ['unattended'], until, reason: 'x' }); assert.ok([401, 403].includes(r.status), `token ${tok}: ${r.status}`); }
  assert.equal(t.e.active('unattended'), false, 'nothing started');
  const ok = await t.call('ui-1', 'POST', '/elevation', { scopes: ['unattended'], until, reason: 'overnight tests' });
  assert.deepEqual([ok.status, ok.body.active, ok.body.scopes, ok.body.via, ok.body.until, ok.body.reason], [200, true, ['unattended'], 'ui', until, 'overnight tests']);
  assert.equal(t.e.active('unattended'), true); const g = t.audit.find((a) => a.op === 'grant'); assert.deepEqual([g.actor, g.via, g.scopes, g.until], ['owner', 'ui', ['unattended'], until]);
  const view = await t.call('ui-1', 'GET', '/elevation'); assert.deepEqual([view.body.active, view.body.scopes, view.body.unattendedMaxMinutes], [true, ['unattended'], 1440]); assert.ok(view.body.scopeInfo.some((s) => s.id === 'unattended' && /Unattended work/.test(s.title)));
  assert.equal((await t.call('ag', 'DELETE', '/elevation')).status, 403, 'an assistant token cannot end it through the route either');
  const end = await t.call('ui-1', 'DELETE', '/elevation'); assert.deepEqual([end.status, end.body.active], [200, false]);
  t.close();
});
test('the deadline helper script is served to the signed-in person only, and the Admin page imports it', async () => {
  const t = await boot();
  const r = await fetch(`${t.base}/elevation-time.js`, { headers: { authorization: 'Bearer ui-1' } }); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); assert.match(await r.text(), /export function zonedUntil/);
  assert.ok([401, 302].includes((await fetch(`${t.base}/elevation-time.js`, { redirect: 'manual' })).status), 'not served to nobody');
  assert.match(readFileSync(new URL('../web/elevation.js', import.meta.url), 'utf8'), /import\('\/elevation-time\.js'\)/);
  t.close();
});
