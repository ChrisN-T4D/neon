import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElevation, validateGrant, MAX_MINUTES, SCOPES } from '../core/policy/elevation.mjs';
import { setElevationCheck, isSecretPath, isStudentPath, looksSecret, needsCardToWrite, hideList, explainPath, isCredentialRegistry, redact } from '../core/policy/policy.mjs';
import { secretMarksForFile } from './user-marks.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';

// Timed admin elevation: the store, what a grant lifts (and the floor it never lifts), the gateway's card flow, and the HTTP routes. Synthetic paths and temp folders.
const tmp = (p = 'elev-') => mkdtempSync(join(tmpdir(), p));
const H = '/home/neon';
secretMarksForFile({ home: H });
afterEach(() => { setElevationCheck(null); });
const clock = (start = Date.UTC(2026, 10, 16, 15, 0, 0)) => { let t = start; const fn = () => t; fn.add = (ms) => { t += ms; }; return fn; };
const min = (n) => n * 60000;
function fixture(opts = {}) { const now = clock(), audit = [], file = join(tmp(), 'elevation.json'); const e = createElevation({ file, audit: (x) => audit.push(x), now, ...opts }); setElevationCheck((s) => e.active(s)); return { e, now, audit, file }; }

// The paths used below, and what each wall decides with no grant at all.
const P = {
  tool: `${H}/.claude/projects/-home-neon-x/abc/tool-results/t.json`, tokenSrc: `/opt/neon/app/gateway/token-store.mjs`, credTest: `/opt/neon/app/test/credentials.test.mjs`,
  env: `${H}/app/.env`, envJs: `${H}/app/.env.js`, claudeSettings: `${H}/.claude/settings.json`, aws: `${H}/.aws/credentials`, ghHosts: `${H}/.config/gh/hosts.yml`, tokenJson: `${H}/stuff/token.json`,
  shellCfg: `${H}/.config/neon/tokens.json`, elevFile: `${H}/.config/neon/elevation.json`, wbCfg: `${H}/.config/neon/saved-tokens.json`, ssh: `${H}/.ssh/id_ed25519`,
  claudeCred: `${H}/.claude/.credentials.json`, claudeJson: `${H}/.claude.json`, codexAuth: `${H}/.codex/auth.json`, opencodeAuth: `${H}/.local/share/opencode/auth.json`, nodes: `${H}/.local/share/neon/document-runners/x.json`,
  codexHome: `${H}/.local/share/neon/codex-home/config.toml`, vault: `${H}/Documents/pw.kdbx`, labSecrets: `${H}/.config/neon/session.key`, student: `${H}/workspace/private/a.docx`,
};
const blocked = (...ps) => ps.filter((p) => isSecretPath(p));
const FLOOR = [P.shellCfg, P.elevFile, P.wbCfg, P.ssh, P.claudeCred, P.claudeJson, P.codexAuth, P.opencodeAuth, P.nodes, P.codexHome, P.vault, P.labSecrets];

test('with no grant every opt-in secret wall holds: each test path below is a secret, writes to the repo need a card, and path-based privacy walls are gone', () => {
  for (const p of [P.tool, P.tokenSrc, P.credTest, P.env, P.claudeSettings, P.aws, P.ghHosts, P.tokenJson, ...FLOOR]) assert.equal(isSecretPath(p), true, p);
  assert.equal(needsCardToWrite(`${H}/workspace/proj/package.json`), true); assert.equal(isStudentPath(P.student), false, 'path-based privacy rules are removed');
  assert.equal(hideList({ home: H, klass: 'cloud' }).includes(`${H}/.claude`), true);
});

test('the store: a grant has a scope, minutes, an actor and a reason; it ends by itself at its time; revoke ends it early; every step is audited', () => {
  const f = fixture();
  assert.deepEqual([f.e.status().active, f.e.active('code'), f.e.active('secrets')], [false, false, false]);
  const s = f.e.grant({ scopes: ['code'], minutes: 30, reason: ' edit the gateway ' }, { actor: 'owner', via: 'ui' });
  assert.deepEqual([s.active, s.scopes, s.by, s.via, s.reason, s.remainingMs], [true, ['code'], 'owner', 'ui', 'edit the gateway', min(30)]);
  assert.deepEqual([f.e.active('code'), f.e.active('secrets')], [true, false]);
  f.now.add(min(29)); assert.equal(f.e.active('code'), true); assert.equal(f.e.status().remainingMs, min(1));
  f.now.add(min(1)); assert.equal(f.e.active('code'), false, 'at its end time it is over, with no timer needed'); assert.equal(f.audit.at(-1).op, 'expire');
  f.e.grant({ scopes: ['secrets'], minutes: 15 }); assert.deepEqual([f.e.active('secrets'), f.e.active('code')], [true, true], 'secrets includes code');
  f.e.revoke({ actor: 'claude', via: 'assistant' }); assert.equal(f.e.active('code'), false); assert.deepEqual(f.audit.map((a) => a.op), ['grant', 'expire', 'grant', 'revoke']);
  assert.ok(f.audit.every((a) => a.tool === 'elevation' && a.at)); assert.deepEqual(f.audit.at(-1), { at: f.audit.at(-1).at, tool: 'elevation', op: 'revoke', actor: 'claude', via: 'assistant', scopes: ['secrets'] });
  assert.doesNotThrow(() => f.e.revoke({}), 'ending nothing is fine');
});

test('a new grant replaces the one running, and the listener hears every change', () => {
  const changes = []; const f = fixture({ onChange: () => changes.push(1) });
  f.e.grant({ scopes: ['code'], minutes: 15 }); f.now.add(min(5)); f.e.grant({ scopes: ['secrets'], minutes: 60 });
  assert.deepEqual([f.e.status().scopes, f.e.status().remainingMs], [['secrets'], min(60)]); f.e.revoke({}); assert.equal(changes.length, 3);
});

test('what is refused: no scope, unknown scope, bad or oversized minutes, non-text reason, no actor; the running grant is untouched', () => {
  const f = fixture(); f.e.grant({ scopes: ['code'], minutes: 15 });
  for (const bad of [{}, { scopes: [] }, { scopes: ['root'] }, { scopes: ['code'], minutes: 0 }, { scopes: ['code'], minutes: -5 }, { scopes: ['code'], minutes: 1.5 }, { scopes: ['code'], minutes: '30' }, { scopes: ['code'], minutes: MAX_MINUTES + 1 }, { scopes: ['code'], reason: 42 }, { scopes: ['__proto__'] }, { scopes: 'code' }])
    assert.throws(() => f.e.grant(bad), (e) => e.status === 400, JSON.stringify(bad));
  assert.throws(() => f.e.grant({ scopes: ['code'] }, { actor: ' ' }), (e) => e.status === 400);
  assert.deepEqual([f.e.status().scopes, f.e.status().remainingMs], [['code'], min(15)]);
  assert.deepEqual(validateGrant({ scopes: ['code'] }), { scopes: ['code'], minutes: 30, reason: '' }, 'the default is 30 minutes');
  assert.deepEqual(validateGrant({ scope: 'secrets', minutes: MAX_MINUTES, reason: 'x'.repeat(400) }).reason.length, 300); assert.deepEqual(Object.keys(SCOPES), ['unattended', 'code', 'secrets'], 'unattended work is a third scope (test/unattended.test.mjs)');
});

test('the grant survives a restart until its end time; an expired, malformed or tampered file is ignored', () => {
  const f = fixture(); f.e.grant({ scopes: ['code'], minutes: 30, reason: 'r' }, { actor: 'owner', via: 'ui' });
  assert.equal(statSync(f.file).mode & 0o777, 0o600);
  f.now.add(min(10)); const again = createElevation({ file: f.file, now: f.now, audit: () => {} });
  assert.deepEqual([again.active('code'), again.status().remainingMs, again.status().by], [true, min(20), 'owner']);
  f.now.add(min(21)); assert.equal(createElevation({ file: f.file, now: f.now }).active('code'), false, 'expired while the shell was down');
  for (const junk of ['not json', '{}', '{"scopes":["root"],"until":9999999999999}', '{"scopes":["code"],"until":"soon"}', '[]']) { writeFileSync(f.file, junk); assert.equal(createElevation({ file: f.file, now: f.now }).active('code'), false, junk); }
  const none = createElevation({ now: f.now }); none.grant({ scopes: ['code'] }); assert.equal(none.active('code'), true, 'with no file it still works in memory');
});

test('code grant: secret-NAMED source files open, ~/.claude/projects opens, the repo can be written; real secrets, other ~/.claude files and the floor stay closed', () => {
  const f = fixture(); f.e.grant({ scopes: ['code'], minutes: 30 });
  for (const p of [P.tool, P.tokenSrc, P.credTest]) assert.equal(isSecretPath(p), false, `open: ${p}`);
  assert.deepEqual(blocked(P.env, P.envJs, P.claudeSettings, P.aws, P.ghHosts, P.tokenJson, ...FLOOR), [P.env, P.envJs, P.claudeSettings, P.aws, P.ghHosts, P.tokenJson, ...FLOOR], 'everything else is still a secret');
  assert.equal(needsCardToWrite(`${H}/workspace/proj/package.json`), false); assert.equal(isStudentPath(P.student), false, 'no path-based privacy wall');
  assert.equal(looksSecret(P.tokenSrc), false); assert.equal(looksSecret(P.env), true);
  f.now.add(min(30)); assert.deepEqual(blocked(P.tool, P.tokenSrc, P.credTest), [P.tool, P.tokenSrc, P.credTest], 'walls are back at the end time'); assert.equal(needsCardToWrite(`${H}/workspace/proj/package.json`), true);
});

test('secrets grant: every secret file opens except the floor, which holds for every path in it (including the grant file and the shell\'s tokens)', () => {
  const f = fixture(); f.e.grant({ scopes: ['secrets'], minutes: 30 });
  for (const p of [P.tool, P.tokenSrc, P.env, P.envJs, P.claudeSettings, P.aws, P.ghHosts, P.tokenJson]) assert.equal(isSecretPath(p), false, `open: ${p}`);
  assert.deepEqual(blocked(...FLOOR), FLOOR, 'the floor is never lifted'); assert.equal(isStudentPath(P.student), false);
  assert.equal(looksSecret(P.env), false, 'the .env argument rule is lifted too'); assert.equal(looksSecret('~/.ssh/id_ed25519'), true); assert.equal(looksSecret('cat $HOME/.ssh/id_rsa'), true, 'text that names a key stays refused');
  for (const p of FLOOR) assert.equal(looksSecret(p), true, `floor as an argument: ${p}`);
});

// 2026-11-18: the user chose to let admin elevation lift the credentials folder so Neon can pin a new script itself. Only the registry opens, only under `secrets` (their admin code), and
// nothing else in that folder: the tokens, the grant, the admin code, the session key and the registry's own backups stay in the floor.
const REG = `${H}/.config/neon/credentials.json`;
const REG_SIBLINGS = [P.shellCfg, P.elevFile, `${H}/.config/neon/admin-code.json`, `${H}/.config/neon/session.key`, `${H}/.config/neon/saved-tokens.json`, `${H}/.config/neon/credentials.json.bak-before-x`, `${H}/.config/neon/credentials.json/../tokens.json`];
test('credentials.json is the one file in the shell config folder that a secrets grant opens: a code grant does not, every sibling stays in the floor, and it closes again when the grant ends', () => {
  assert.equal(isSecretPath(REG), true, 'no grant: refused');
  const f = fixture(); f.e.grant({ scopes: ['code'], minutes: 15 }); assert.equal(isSecretPath(REG), true, 'a code grant does not open it');
  f.e.grant({ scopes: ['secrets'], minutes: 15 });
  assert.equal(isSecretPath(REG), false, 'a secrets grant opens it'); assert.equal(looksSecret(REG), false, 'and as an argument'); assert.equal(explainPath(REG).secret.blocked, false);
  assert.deepEqual(blocked(...REG_SIBLINGS), REG_SIBLINGS.map((p) => p), 'nothing else in the folder opens'); for (const p of REG_SIBLINGS) assert.equal(looksSecret(p), true, `as an argument: ${p}`);
  assert.ok(hideList({ home: H, klass: 'cloud' }).includes(`${H}/.config/neon`), 'commands in the sandbox still cannot see the folder');
  assert.equal(isCredentialRegistry(REG), true); assert.equal(isCredentialRegistry(P.shellCfg), false); assert.equal(isCredentialRegistry(`${H}/.config/neon/credentials.json.bak-before-x`), false);
  f.e.revoke({ actor: 'owner', via: 'ui' }); assert.equal(isSecretPath(REG), true, 'ended: refused again');
});

test('the sandbox hide list follows the grant: code opens ~/.claude, secrets opens the rest, the floor (and the sign-in files inside opened folders) stay hidden', () => {
  const f = fixture(); const hid = () => hideList({ home: H, klass: 'cloud' });
  const base = hid(); assert.ok(base.includes(`${H}/.claude`) && base.includes(`${H}/.config/gh`) && base.includes(`${H}/.netrc`));
  f.e.grant({ scopes: ['code'], minutes: 15 }); let h = hid();
  assert.ok(!h.includes(`${H}/.claude`) && h.includes(`${H}/.claude/.credentials.json`) && h.includes(`${H}/.claude.json`), 'the sign-in file is hidden by name'); assert.ok(h.includes(`${H}/.config/gh`) && h.includes(`${H}/.ssh`) && h.includes(`${H}/.config/neon`));
  f.e.grant({ scopes: ['secrets'], minutes: 15 }); h = hid();
  assert.ok(!h.includes(`${H}/.config/gh`) && !h.includes(`${H}/.netrc`) && !h.includes(`${H}/.codex`));
  for (const keep of [`${H}/.ssh`, `${H}/.gnupg`, `${H}/.config/neon`, `${H}/.claude.json`, `${H}/.claude/.credentials.json`, `${H}/.codex/auth.json`, `${H}/.local/share/opencode/auth.json`, `${H}/.local/share/neon/document-runners`, `${H}/.local/share/neon/codex-home`]) assert.ok(h.includes(keep), `still hidden: ${keep}`);
  assert.ok(!h.includes(`${H}/workspace/private`), 'no path-based privacy hiding');
  f.e.revoke({}); assert.deepEqual(hid(), base, 'ending the grant restores the list exactly');
});

test('"Check a path" tells the truth while a grant runs', () => {
  const f = fixture(); assert.equal(explainPath(P.tool).secret.blocked, true);
  f.e.grant({ scopes: ['code'], minutes: 15 }); const x = explainPath(P.tool); assert.deepEqual([x.secret.blocked, x.secret.exemptedBy], [false, 'the admin elevation that is running now']); assert.equal(explainPath(P.shellCfg).secret.blocked, true);
  assert.equal(explainPath(`${H}/workspace/proj/package.json`).writeCard.needsCard, false);
  for (const p of [P.tool, P.tokenSrc, P.env, P.shellCfg, P.ssh, P.aws]) assert.equal(explainPath(p).secret.blocked, isSecretPath(p), `explain and decide agree: ${p}`);
});

// ---- the gateway
function world() {
  const f = fixture(), calls = { read: [], write: [] };
  const devices = { known: () => ['remote1', 'neon'], readFile: async (d, p) => { calls.read.push(p); return calls.text ? calls.text(p) : 'contents'; }, listDir: async () => 'a', writeFile: async (d, p) => { calls.write.push(p); return { bytes: 3, backedUp: true, undoId: 'u1' }; }, runCommand: async () => ({ ok: true, code: 0, output: 'ok' }), undoWrite: async () => ({}) };
  let gw; const asks = new Asks({ dir: tmp('elev-asks-'), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!(['run_command', 'write_file', 'read_file', 'list_dir'].includes(a.tool) || gw.needsApproval(a.tool))) throw Object.assign(new Error('not an action that can be approved'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; },
    say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  const rows = []; gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => { rows.push(e); f.audit.push(e); }, home: H, now: () => new Date(f.now()), elevation: f.e });
  return { ...f, gw, asks, rows, calls };
}
const cloud = { user: 'claude', class: 'cloud' };

test('under a secrets grant read_file shows credentials.json unmasked and write_file raises a card for it; no grant, a code grant and every sibling stay refused; other secret files are still masked', async () => {
  const w = world(), line = '"RAILWAY_TOKEN": "file:~/.config/railway/project-token-file"', arg = { device: 'remote1', path: REG };
  w.calls.text = () => line; assert.match(redact(line), /\*\*\*/, 'the mask would have turned this pointer into stars');
  await assert.rejects(() => w.gw.call('read_file', arg, cloud), /holds secrets/, 'no grant');
  w.e.grant({ scopes: ['code'], minutes: 15 }); await assert.rejects(() => w.gw.call('read_file', arg, cloud), /holds secrets/, 'a code grant');
  w.e.grant({ scopes: ['secrets'], minutes: 15 });
  assert.equal((await w.gw.call('read_file', arg, cloud)).text, line, 'unmasked, so an edit cannot save stars over a real pointer'); assert.deepEqual(w.rows.at(-1).elevated, ['secrets']);
  w.calls.text = () => 'RAILWAY_TOKEN=abcdefghijklmnop1234'; assert.match((await w.gw.call('read_file', { device: 'remote1', path: P.env }, cloud)).text, /\*\*\*/, 'any other file is still masked');
  const wr = await w.gw.call('write_file', { ...arg, content: '{}' }, cloud); assert.ok(wr.ev, 'a dot-folder write is a card for the user'); assert.equal(w.calls.write.length, 0, 'nothing written before they approve');
  await w.gw.executeApproved('write_file', { ...arg, content: '{}' }, cloud); assert.deepEqual(w.calls.write, [REG]); w.asks.release('claude-code');
  for (const p of REG_SIBLINGS.slice(0, 6)) { await assert.rejects(() => w.gw.call('read_file', { device: 'remote1', path: p }, cloud), /holds secrets/, `read ${p}`); await assert.rejects(() => w.gw.call('write_file', { device: 'remote1', path: p, content: 'x' }, cloud), /holds secrets/, `write ${p}`); }
  w.e.revoke({ actor: 'owner', via: 'ui' }); await assert.rejects(() => w.gw.call('read_file', arg, cloud), /holds secrets/, 'after: refused again');
});

test('an assistant can see and ask for elevation but there is no tool that grants it; a card does, once the user approves, and it tells them exactly what they are lifting', async () => {
  const w = world();
  assert.deepEqual(['elevation_status', 'request_elevation', 'end_elevation'].map((n) => w.gw.has(n)), [true, true, true]); assert.equal(w.gw.has('elevation_grant'), false);
  await assert.rejects(() => w.gw.call('elevation_grant', { scopes: ['secrets'], minutes: 120, reason: 'x' }, cloud), /unknown tool/);
  assert.match((await w.gw.call('elevation_status', {}, cloud)).text, /OFF/);
  await assert.rejects(() => w.gw.call('request_elevation', { scopes: ['root'], reason: 'x' }, cloud), /unknown scope/); await assert.rejects(() => w.gw.call('request_elevation', { scopes: ['code'] }, cloud), /reason/);
  const r = await w.gw.call('request_elevation', { scopes: ['code'], minutes: 15, reason: 'edit token-store.mjs' }, cloud);
  assert.ok(r.ev && /End your turn/.test(r.text)); assert.equal(w.e.active('code'), false, 'asking changes nothing');
  const card = r.ev.data.details.join('\n'); assert.match(r.ev.data.question, /15 minutes: Code and logs/); assert.equal(r.ev.data.mode, 'details', 'a phone notification cannot one-tap approve it: the card must be opened and read'); assert.match(card, /Never lifted/); assert.match(card, /Reason the assistant gave: edit token-store\.mjs/); assert.equal(w.rows.at(-1).tier, 'elevation');
  w.asks.release('claude-code'); const ok = await w.asks.answer(r.ev.id, { choice: 'Approve' }, 'owner');
  assert.equal(w.e.active('code'), true); assert.match(ok.followUp, /Done\. Admin elevation is ON until .* \(15 min left\): Code and logs\. Granted by owner \(approval card\)/);
  const g = w.audit.find((a) => a.tool === 'elevation' && a.op === 'grant'); assert.deepEqual([g.actor, g.via, g.scopes, g.minutes], ['owner', 'approval card', ['code'], 15]);
});

test('while a grant runs: a read of a tool result and a write to the repo go straight through (and the audit marks them); the floor still refuses; ending it puts the walls back', async () => {
  const w = world(); const toolPath = P.tool, code = `${H}/workspace/proj/package.json`;
  await assert.rejects(() => w.gw.call('read_file', { device: 'remote1', path: toolPath }, cloud), /holds secrets/, 'before: refused');
  const before = await w.gw.call('write_file', { device: 'remote1', path: code, content: 'abc' }, cloud); assert.ok(before.ev, 'before: a card'); assert.equal(w.calls.write.length, 0); w.asks.release('claude-code');
  w.e.grant({ scopes: ['code'], minutes: 30 });
  assert.equal((await w.gw.call('read_file', { device: 'remote1', path: toolPath }, cloud)).text, 'contents'); assert.deepEqual(w.rows.at(-1).elevated, ['code']);
  const wr = await w.gw.call('write_file', { device: 'remote1', path: code, content: 'abc' }, cloud); assert.ok(!wr.ev && /Wrote 3 bytes/.test(wr.text)); assert.deepEqual(w.calls.write, [code]); assert.deepEqual(w.rows.at(-1).elevated, ['code']);
  for (const p of [P.shellCfg, P.ssh, P.env]) await assert.rejects(() => w.gw.call('read_file', { device: 'remote1', path: p }, cloud), /holds secrets/, `still refused: ${p}`);
  await assert.rejects(() => w.gw.call('read_file', { device: 'remote1', path: `${H}/stuff/token.json` }, cloud), /holds secrets/);
  w.e.grant({ scopes: ['secrets'], minutes: 5 }); assert.equal((await w.gw.call('read_file', { device: 'remote1', path: P.env }, cloud)).text, 'contents');
  for (const p of FLOOR) await assert.rejects(() => w.gw.call('read_file', { device: 'remote1', path: p }, cloud), /holds secrets/, `floor under secrets: ${p}`);
  await assert.rejects(() => w.gw.call('write_file', { device: 'remote1', path: P.elevFile, content: '{"scopes":["secrets"],"until":9999999999999}' }, cloud), /holds secrets/, 'an assistant cannot write its own grant');
  const end = await w.gw.call('end_elevation', {}, cloud); assert.match(end.text, /OFF/); assert.equal(w.audit.find((a) => a.op === 'revoke').via, 'assistant');
  await assert.rejects(() => w.gw.call('read_file', { device: 'remote1', path: toolPath }, cloud), /holds secrets/, 'after: refused again');
  await w.gw.call('list_dir', { device: 'remote1', path: `${H}/projects` }, cloud); assert.equal(w.rows.at(-1).tool, 'list_dir'); assert.equal(w.rows.at(-1).elevated, undefined, 'rows after the end carry no mark');
});

test('request_elevation says "already on" instead of raising a second card', async () => {
  const w = world(); w.e.grant({ scopes: ['secrets'], minutes: 30 });
  const r = await w.gw.call('request_elevation', { scopes: ['code'], reason: 'x' }, cloud); assert.ok(!r.ev); assert.match(r.text, /Already on/); assert.equal(w.asks.open().length, 0);
});

// ---- HTTP
async function boot() {
  const f = fixture(), dir = tmp('elev-srv-');
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, loc: { user: 'opencode', kind: 'agent', class: 'local', scope: 'mcp-shell' }, ph: { user: 'owner', kind: 'phone', scope: 'phone' } },
    webDir: new URL('../web/', import.meta.url).pathname, elevation: f.e });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }).then(async (r) => ({ status: r.status, type: r.headers.get('content-type'), body: await r.json().catch(() => ({})) }));
  return { ...f, srv, call, base, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('the routes are for the signed-in person only: no assistant, phone or anonymous token can read, start or end a grant', async () => {
  const t = await boot();
  for (const tok of [null, 'ag', 'loc', 'ph', 'nope']) for (const [m, b] of [['GET'], ['POST', { scopes: ['secrets'], minutes: 120 }], ['DELETE']]) { const r = await t.call(tok, m, '/elevation', b); assert.ok([401, 403, 302].includes(r.status), `${tok} ${m} -> ${r.status}`); }
  assert.equal(t.e.status().active, false, 'nothing was granted');
  t.close();
});

test('the signed-in person: status, grant, replace, end; bad input is a 400 that changes nothing; the grant is audited under his name', async () => {
  const t = await boot();
  const s0 = await t.call('ui-1', 'GET', '/elevation'); assert.equal(s0.status, 200); assert.deepEqual([s0.body.active, s0.body.maxMinutes, s0.body.minuteChoices], [false, 120, [15, 30, 60, 120]]); assert.ok(s0.body.floor && s0.body.scopeInfo.length === 3 && s0.body.unattendedMaxMinutes === 1440 && typeof s0.body.timeZone === 'string');
  const g = await t.call('ui-1', 'POST', '/elevation', { scopes: ['code'], minutes: 15, reason: 'tool results' }); assert.equal(g.status, 200); assert.deepEqual([g.body.active, g.body.scopes, g.body.by, g.body.via], [true, ['code'], 'owner', 'ui']);
  assert.equal(isSecretPath(P.tool), false, 'the policy sees it at once');
  for (const bad of [{}, { scopes: ['root'] }, { scopes: ['code'], minutes: 999 }]) { const r = await t.call('ui-1', 'POST', '/elevation', bad); assert.equal(r.status, 400, JSON.stringify(bad)); assert.ok(r.body.error); }
  assert.deepEqual([t.e.status().scopes, t.e.status().remainingMs], [['code'], min(15)], 'a refused request leaves the grant alone');
  const d = await t.call('ui-1', 'DELETE', '/elevation'); assert.deepEqual([d.status, d.body.active], [200, false]); assert.equal(isSecretPath(P.tool), true);
  assert.equal((await t.call('ui-1', 'PUT', '/elevation', {})).status, 405); assert.deepEqual(t.audit.filter((a) => a.tool === 'elevation').map((a) => [a.op, a.actor, a.via]), [['grant', 'owner', 'ui'], ['revoke', 'owner', 'ui']]);
  t.close();
});

test('the page: elevation.js is served to the signed-in person and the index loads it after the app; it sets text only with textContent', async () => {
  const t = await boot();
  const r = await fetch(`${t.base}/elevation.js`, { headers: { authorization: 'Bearer ui-1' } }); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); const js = await r.text(); assert.match(js, /neonElevation/);
  assert.ok([401, 302].includes((await fetch(`${t.base}/elevation.js`, { redirect: 'manual' })).status), 'not served to nobody');
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(js), 'no HTML injection path');
  assert.ok(!/createElement\('style'\)|el\('style'/.test(js), 'no injected <style>: the page CSP is style-src self'); const c = await fetch(`${t.base}/elevation.css`, { headers: { authorization: 'Bearer ui-1' } }); assert.equal(c.status, 200); assert.match(c.headers.get('content-type'), /text\/css/); assert.match(await c.text(), /#elev-dialog/);
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'); assert.ok(html.indexOf('/shell.js') < html.indexOf('/elevation.js') && html.includes('id="who"') && html.includes('href="/elevation.css"'));
  t.close();
});

test('the shell wires it: serve.mjs builds the store in the config folder (never under data/), hands the policy its check, and passes it to the gateway and the server', () => {
  const src = readFileSync(new URL('../bin/serve.mjs', import.meta.url), 'utf8');
  assert.match(src, /createElevation\(\{ file: `\$\{CFG\}\/elevation\.json`/); assert.match(src, /setElevationCheck\(\(scope\) => elevation\.active\(scope\)\)/); assert.match(src, /nextcloud, browser, elevation, adminCode(, [\w, ]+)?(, slots: \(\) => slots\.list\(\))?(, perms: connectionPerms)? \}\)/); assert.match(src, /createSessionServer\(\{[^\n]*elevation, adminCode,\s*gatewayRules/);
});

// 2026-11-17: a Codex chat told the user "the workspace is read-only" and never raised the card, because the soul said nothing about elevation. The built-in soul must keep
// telling every engine (a) to ask with request_elevation when a wall blocks asked-for work or the user says they authorize admin access, (b) that typing it grants nothing, and
// (c) that the engine's own read-only sandbox is not a limit on his projects (real files change through write_file / run_command).
test('the built-in soul tells engines how to ask for elevation and that their own read-only sandbox is not a limit on their projects', () => {
  const soul = readFileSync(new URL('../core/chat/persona.md', import.meta.url), 'utf8');
  assert.match(soul, /request_elevation/); assert.match(soul, /I authorize admin access/); assert.match(soul, /typing the words in chat grants nothing/);
  assert.match(soul, /engine sandbox being "read-only" is NOT a limit on their projects/); assert.match(soul, /`write_file` and `run_command`/);
});
