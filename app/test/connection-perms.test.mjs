import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createConnectionPerms, isGuardCard, isDeploy, isMapped, variantsOf } from '../core/gateway/connection-perms.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { setExtraRules, setPrivateSites, isPrivateSite } from '../core/policy/policy.mjs';
import { validateRules } from '../core/policy/rules-store.mjs';
import { applyMarks } from './user-marks.mjs';

// Settings > Connections: connection-perms.mjs store, gateway enforcement (who/ask/guards/pipeline/executeApproved),
// corrupt-file fail-closed lock, and the /settings/connections HTTP routes. Synthetic names & temp dirs only.
const tmp = (p = 'conn-perms-') => mkdtempSync(join(tmpdir(), p));
const cloud = { user: 'claude', class: 'cloud' };
const local = { user: 'opencode', class: 'local' };
afterEach(() => { setExtraRules(null); setPrivateSites([]); });

function world({ file = null, perms = null, devices: devOverrides = {}, browser = null, nextcloud = null, upstreams = {}, catalogs = null, onChange = () => {}, noAsks = false } = {}) {
  const dir = tmp();
  const permsFile = file ?? join(dir, 'connection-perms.json');
  const permsAudit = [], audit = [], ran = [], sbx = [], desktopCalls = [], wrote = [], edited = [], deleted = [];
  const p = perms ?? createConnectionPerms({ file: permsFile, audit: (e) => permsAudit.push(e), onChange });
  const devices = {
    known: () => ['neon'],
    hasCap: () => true,
    runCommand: async (d, c, o) => { ran.push({ d, c, o }); return { ok: true, code: 0, output: `ran: ${c}` }; },
    readFile: async (d, path) => `contents of ${path}`,
    listDir: async () => 'a\nb',
    writeFile: async (d, path, content) => { wrote.push({ d, path, content }); return { undoId: 'u-1', backedUp: true, bytes: content.length }; },
    editFile: async (d, path, oldText, newText) => { edited.push({ d, path, oldText, newText }); return { undoId: 'u-2', replacements: 1, bytes: newText.length }; },
    deleteFile: async (d, path) => { deleted.push({ d, path }); return { undoId: 'u-3' }; },
    undoWrite: async () => ({ restored: '/x', from: '/b' }),
    sandboxRun: async (d, ws, c, o) => { sbx.push({ d, ws, c, o }); return { ok: true, code: 0, output: `sbx: ${c}` }; },
    sandboxPut: async (d, ws, path, content) => ({ bytes: content.length }),
    sandboxGet: async () => 'sbx-data',
    sandboxList: async () => 'a.txt',
    sandboxClean: async () => {},
    desktop: async (d, argv) => { desktopCalls.push({ d, argv }); return `tree:${argv.join(' ')}`; },
    ...devOverrides,
  };
  let gw;
  const asks = noAsks ? null : new Asks({
    dir: tmp('conn-asks-'),
    executor: createExecutor({
      actions: {}, ha: { todos: [] }, board: async () => 'x',
      extra: {
        gateway_call: {
          followUp: true,
          check: (a) => {
            if (!(gw?.has?.(a.tool) || gw?.needsApproval?.(a.tool, a.args) || ['browser_open'].includes(a.tool))) throw Object.assign(new Error('not approvable'), { tool: true });
            return { tool: a.tool, args: a.args, caller: a.caller };
          },
          say: (o) => gw.describe(o.tool, o.args).say,
          alt: (o) => gw.describe(o.tool, o.args).alt,
          run: (o, _who, opts) => gw.executeApproved(o.tool, o.args, o.caller, opts),
        },
      },
    }),
  });
  gw = createGateway({ devices, ha: null, upstreams, catalogs, browser, nextcloud, asks, audit: (e) => audit.push(e), home: '/home/neon', perms: p });
  return { dir, permsFile, perms: p, permsAudit, gw, asks, audit, ran, sbx, desktopCalls, wrote, edited, deleted };
}

test('connection-perms store: saves only diffs at mode 600 with .prev backup, validates inputs, audits, and resets', () => {
  const w = world();
  assert.equal(existsSync(w.permsFile), false, 'no file until the user saves');
  const v0 = w.gw.connections();
  assert.equal(v0.problem, null);
  const files = v0.connections.find((c) => c.id === 'files');
  assert.ok(files);
  assert.deepEqual(files.types.map((t) => [t.id, t.who, t.ask, t.defaultWho]), [
    ['read', 'all', 'normal', 'all'],
    ['change', 'all', 'normal', 'all'],
  ]);

  w.gw.setConnections([{ conn: 'files', type: 'change', who: 'local', ask: 'always' }], 'owner');
  assert.equal(statSync(w.permsFile).mode & 0o777, 0o600, 'saved file is mode 600');
  assert.deepEqual(JSON.parse(readFileSync(w.permsFile, 'utf8')), { version: 1, choices: { 'files.change': { who: 'local', ask: 'always' } } });
  assert.equal(existsSync(`${w.permsFile}.prev`), false);

  // Returning one field to default drops only that field; returning both drops the key.
  w.gw.setConnections([{ conn: 'files', type: 'change', who: 'all' }], 'owner');
  assert.equal(existsSync(`${w.permsFile}.prev`), true, 'second save keeps .prev backup');
  assert.deepEqual(JSON.parse(readFileSync(w.permsFile, 'utf8')).choices, { 'files.change': { ask: 'always' } });
  w.gw.setConnections([{ conn: 'files', type: 'change', ask: 'normal' }], 'owner');
  assert.deepEqual(JSON.parse(readFileSync(w.permsFile, 'utf8')).choices, {});

  // Bad inputs are rejected with status 400 and leave the file untouched.
  for (const bad of [[], null, 'nope', [{ conn: 'nope', type: 'read', who: 'off' }], [{ conn: 'files', type: 'read', who: 'admin' }], [{ conn: 'files', type: 'read', ask: 'sometimes' }]]) {
    assert.throws(() => w.gw.setConnections(bad, 'owner'), (e) => e.status === 400, JSON.stringify(bad));
  }
  assert.equal(w.permsAudit.filter((e) => e.op === 'save').length, 3);
  assert.equal(w.permsAudit[0].caller, 'owner');

  w.gw.setConnections([{ conn: 'sandbox', type: 'network', who: 'off' }], 'owner');
  const reset = w.gw.resetConnections('owner');
  assert.equal(existsSync(w.permsFile), false);
  assert.equal(reset.connections.find((c) => c.id === 'sandbox').types.find((t) => t.id === 'network').who, 'all');
  assert.equal(w.permsAudit.at(-1).op, 'reset');
});

test('corrupt saved file: fails closed to local-only on startup, keeps last good settings on live reload, and unlocks on save or reset', async () => {
  const dir = tmp();
  const file = join(dir, 'connection-perms.json');
  writeFileSync(file, '{not valid json', { mode: 0o600 });
  const w = world({ file });
  assert.match(w.perms.problem(), /could not be read.*only the local model/i);
  // Startup lock clamps 'all' -> 'local': cloud is refused, local still works.
  await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, cloud), /Private mode only/);
  const okLocal = await w.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, local);
  assert.match(okLocal.text, /contents of/);

  // Saving a valid setting unlocks the file and restores cloud access on unchanged connections.
  w.gw.setConnections([{ conn: 'sandbox', type: 'network', who: 'off' }], 'owner');
  assert.equal(w.perms.problem(), null);
  const okCloud = await w.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, cloud);
  assert.match(okCloud.text, /contents of/);

  // Corrupting the file later keeps the last good settings in force on refresh() instead of widening.
  writeFileSync(file, JSON.stringify({ version: 99, choices: {} }));
  const later = new Date(Date.now() + 5000);
  utimesSync(file, later, later);
  assert.equal(w.perms.refresh(), true);
  assert.match(w.perms.problem(), /last good settings stay in force/i);
  await assert.rejects(() => w.gw.call('sandbox_run', { device: 'neon', workspace: 'w1', command: 'curl x', network: true }, local), /turned off/);

  // Valid external edit on disk is picked up by refresh() and fires onChange.
  let changes = 0;
  const file2 = join(dir, 'p2.json');
  const w2 = world({ file: file2, onChange: () => { changes += 1; } });
  writeFileSync(file2, JSON.stringify({ version: 1, choices: { 'files.read': { who: 'local' } } }));
  assert.equal(w2.perms.refresh(), true);
  assert.equal(changes, 1);
  await assert.rejects(() => w2.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, cloud), /Private mode only/);
});

test('who gating: local-only and off enforce on call(), hide off tools from list(), update describeTools(), and re-check on executeApproved()', async () => {
  const w = world();
  // Restrict files.change to local: cloud refused, local allowed.
  w.gw.setConnections([{ conn: 'files', type: 'change', who: 'local' }], 'owner');
  await assert.rejects(() => w.gw.call('write_file', { device: 'neon', path: '/home/neon/a.txt', content: 'hi' }, cloud), /Private mode only/);
  assert.equal(w.audit.at(-1).outcome, 'refused:connection');
  const locW = await w.gw.call('write_file', { device: 'neon', path: '/home/neon/a.txt', content: 'hi' }, local);
  assert.match(locW.text, /Wrote/);

  // Restricting files.change leaves files.read open for cloud, and run_command remains in list().
  assert.match((await w.gw.call('run_command', { device: 'neon', command: 'ls /home/neon' }, cloud)).text, /ran: ls/);
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'docker stop webcam' }, cloud), /Private mode only/);
  assert.ok(w.gw.list().some((t) => t.name === 'run_command'));

  // Turning off files.read also blocks files.change commands (every run_command needs files.read) and hides run_command & read_file.
  w.gw.setConnections([{ conn: 'files', type: 'read', who: 'off' }], 'owner');
  await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, local), /turned off/);
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'docker stop webcam' }, local), /turned off/);
  assert.ok(!w.gw.list().some((t) => t.name === 'read_file' || t.name === 'run_command'));
  assert.equal(w.gw.describeTools().find((t) => t.name === 'read_file').off, true);

  // Turning off sandbox.run also blocks sandbox_run with network:true, while turning off sandbox.network alone leaves offline sandbox_run working.
  w.gw.resetConnections('owner');
  w.gw.setConnections([{ conn: 'sandbox', type: 'network', who: 'off' }], 'owner');
  assert.match((await w.gw.call('sandbox_run', { device: 'neon', workspace: 'w1', command: 'echo ok' }, cloud)).text, /sbx: echo ok/);
  await assert.rejects(() => w.gw.call('sandbox_run', { device: 'neon', workspace: 'w1', command: 'curl x', network: true }, local), /turned off/);
  w.gw.setConnections([{ conn: 'sandbox', type: 'run', who: 'off' }], 'owner');
  assert.ok(!w.gw.list().some((t) => t.name === 'sandbox_run'));

  // Re-checked on executeApproved(): a card raised before restricting to 'local' cannot run after the user restricts it.
  w.gw.resetConnections('owner');
  const card = await w.gw.call('run_command', { device: 'neon', command: 'docker stop webcam' }, cloud);
  assert.ok(card.ev);
  w.gw.setConnections([{ conn: 'files', type: 'change', who: 'local' }], 'owner');
  const afterDeny = await w.asks.answer(card.ev.id, { choice: 'Approve' }, 'owner');
  assert.equal(w.ran.filter((r) => r.c === 'docker stop webcam').length, 0, 'approved card did not run after connection was restricted');
  assert.match(afterDeny.followUp ?? afterDeny.error ?? JSON.stringify(afterDeny), /Private mode only/i);
});

test('ask=always: asks with permAsk on routine reads, defaults device for sandbox/desktop, refuses walls before asking, and stops pipeline runs', async () => {
  const w = world();
  w.gw.setConnections([
    { conn: 'files', type: 'read', ask: 'always' },
    { conn: 'files', type: 'change', ask: 'always' },
    { conn: 'sandbox', type: 'run', ask: 'always' },
    { conn: 'desktop', type: 'look', ask: 'always' },
  ], 'owner');

  // Opted-in secret path is STILL refused up front without raising a card.
  applyMarks({ home: '/home/neon' });
  await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: '/home/neon/.ssh/id_ed25519' }, cloud), /holds secrets/);
  assert.equal(w.asks.open().length, 0);
  setExtraRules(null);

  // Routine read_file raises a card with the Connections note, and approval executes it.
  const r1 = await w.gw.call('read_file', { device: 'neon', path: '/home/neon/notes.txt' }, cloud);
  assert.ok(r1.ev);
  assert.match(r1.ev.data.details.join('\n'), /Settings > Connections is set to "always ask"/);
  const ok1 = await w.asks.answer(r1.ev.id, { choice: 'Approve' }, 'owner');
  assert.match(ok1.followUp, /contents of \/home\/neon\/notes\.txt/);

  // sandbox_run with omitted device (single-device default) resolves device before raising the card and runs cleanly on approval.
  const r2 = await w.gw.call('sandbox_run', { workspace: 'w1', command: 'echo hi' }, cloud);
  assert.ok(r2.ev);
  assert.match(r2.ev.data.question, /on neon: echo hi/);
  await w.asks.answer(r2.ev.id, { choice: 'Approve' }, 'owner');
  assert.equal(w.sbx.length, 1);
  assert.equal(w.sbx[0].d, 'neon');

  // desktop_look for local caller: denied app (bitwarden) is refused up front; ordinary call defaults device & asks.
  await assert.rejects(() => w.gw.call('desktop_look', { args: ['find', '--app', 'Bitwarden.exe'] }, local), /never touches/);
  const r3 = await w.gw.call('desktop_look', { args: ['list-apps'] }, local);
  assert.ok(r3.ev);
  assert.doesNotMatch(r3.ev.data.details.join('\n'), /cloud assistant/i, 'local always-ask card does not say cloud assistant');
  await w.asks.answer(r3.ev.id, { choice: 'Approve' }, 'owner');
  assert.equal(w.desktopCalls.length, 1);
  assert.equal(w.desktopCalls[0].d, 'neon');

  // Scheduler caller is exempt from ask=always.
  const sched = await w.gw.call('read_file', { device: 'neon', path: '/home/neon/notes.txt' }, { user: 'scheduler', class: 'local' });
  assert.ok(!sched.ev);
  assert.match(sched.text, /contents of/);

  // Pipeline jobs cannot answer cards, so ask=always stops them on every files tool (read, run_command, write, edit, delete).
  const pipe = { user: 'pipeline', class: 'cloud', pipeline: { job: 'j1', cls: 'cloud', tools: ['read_file', 'run_command', 'write_file', 'edit_file', 'delete_file'], worktree: { root: '/home/neon/wt', repo: '/home/neon/repo' }, fence: { device: 'neon', root: '/home/neon/wt', files: ['a.txt'], commands: ['echo ok'] } } };
  await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: '/home/neon/wt/a.txt' }, pipe), /pipeline run can't ask/);
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'echo ok' }, pipe), /pipeline run can't ask/);
  await assert.rejects(() => w.gw.call('write_file', { device: 'neon', path: '/home/neon/wt/a.txt', content: 'x' }, pipe), /pipeline run can't ask/);
  await assert.rejects(() => w.gw.call('edit_file', { device: 'neon', path: '/home/neon/wt/a.txt', old_text: 'a', new_text: 'b' }, pipe), /pipeline run can't ask/);
  await assert.rejects(() => w.gw.call('delete_file', { device: 'neon', path: '/home/neon/wt/a.txt' }, pipe), /pipeline run can't ask/);
  assert.equal(w.ran.length, 0);
  assert.equal(w.wrote.length, 0);
  assert.equal(w.edited.length, 0);
  assert.equal(w.deleted.length, 0);

  // Without asks configured, ask=always refuses cleanly instead of crashing.
  const noAskW = world({ noAsks: true });
  noAskW.gw.setConnections([{ conn: 'files', type: 'read', ask: 'always' }], 'owner');
  await assert.rejects(() => noAskW.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, cloud), /cannot show an approval card/);
});

test('ask=never skips routine cards and logs auto-allowed, but NEVER skips guard cards, deploys, secrets, private overrides, or browser LAN', async () => {
  const opened = [];
  const fakeBrowser = {
    classifyUrl: async (u) => (u.includes('192.168.') ? 'lab' : 'public'),
    open: async (u) => { opened.push(u); return `page:${u}`; },
    studentPage: () => false,
    cleared: () => false,
  };
  const w = world({ browser: fakeBrowser });
  w.gw.setConnections([
    { conn: 'files', type: 'change', ask: 'never' },
    { conn: 'files', type: 'read', ask: 'never' },
    { conn: 'sandbox', type: 'network', ask: 'never' },
    { conn: 'desktop', type: 'look', ask: 'never' },
    { conn: 'browser', type: 'use', ask: 'never' },
  ], 'owner');

  // Routine risky command & non-safe write auto-run with no card and audit as 'auto-allowed'.
  const c1 = await w.gw.call('run_command', { device: 'neon', command: 'docker stop webcam' }, cloud);
  assert.ok(!c1.ev, 'routine risky command runs without a card');
  assert.match(c1.text, /ran: docker stop webcam/);
  assert.ok(w.audit.some((e) => e.tool === 'run_command' && e.tier === 'connection' && e.outcome === 'auto-allowed'));

  const w1 = await w.gw.call('write_file', { device: 'neon', path: '/etc/hosts', content: '127.0.0.1 x' }, cloud);
  assert.ok(!w1.ev);
  assert.equal(w.wrote.length, 1);

  // sandbox network:true runs without a card under sandbox.network ask=never.
  const s1 = await w.gw.call('sandbox_run', { device: 'neon', workspace: 'w1', command: 'pip install x', network: true }, cloud);
  assert.ok(!s1.ev);
  assert.equal(w.sbx[0].o.network, true);

  // desktop_look for cloud runs without a card under desktop.look ask=never, but still refuses raw screenshot and bitwarden.
  const d1 = await w.gw.call('desktop_look', { device: 'neon', args: ['list-apps'] }, cloud);
  assert.ok(!d1.ev);
  assert.match(d1.text, /tree:list-apps/);
  await assert.rejects(() => w.gw.call('desktop_look', { device: 'neon', args: ['screenshot'] }, cloud), /use desktop_see/);
  await assert.rejects(() => w.gw.call('desktop_look', { device: 'neon', args: ['find', '--app', 'Bitwarden.exe'] }, cloud), /never touches/);

  // GUARD CARDS THAT NEVER SKIP:
  // 1. Deploys & git push
  const push = await w.gw.call('run_command', { device: 'neon', command: 'git push origin main' }, cloud);
  assert.ok(push.ev, 'git push STILL shows an approval card');
  await w.asks.answer(push.ev.id, { choice: 'Deny' }, 'owner');
  const dep = await w.gw.call('run_command', { device: 'neon', command: 'railway up' }, cloud);
  assert.ok(dep.ev, 'railway deploy STILL shows an approval card');
  await w.asks.answer(dep.ev.id, { choice: 'Deny' }, 'owner');

  // 2. Opted-in secrets wall (empty by default, enforced when user adds rules)
  assert.match((await w.gw.call('read_file', { device: 'neon', path: '/home/neon/.ssh/id_ed25519' }, cloud)).text, /contents of/, 'by default secret lists are empty');
  applyMarks({ home: '/home/neon' });
  await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: '/home/neon/.ssh/id_ed25519' }, cloud), /holds secrets/);
  await assert.rejects(() => w.gw.call('write_file', { device: 'neon', path: '/home/neon/.env', content: 'X=1' }, cloud), /holds secrets/);
  setExtraRules(null);

  // 3. Browser LAN/lab address ({ guard: true })
  const lan = await w.gw.call('browser', { action: 'open', url: 'http://192.168.1.20:8080/' }, cloud);
  assert.ok(lan.ev, 'LAN page STILL shows a card under browser.use ask=never');
  assert.equal(opened.length, 0);
  await w.asks.answer(lan.ev.id, { choice: 'Deny' }, 'owner');

  // 4. Gateway rules toolAsk beats ask=never.
  setExtraRules(validateRules({ delta: { toolAsk: { add: ['write_file'], remove: [] } } }, { home: '/home/neon' }).compiled);
  const ruled = await w.gw.call('write_file', { device: 'neon', path: '/etc/hosts', content: 'y' }, cloud);
  assert.ok(ruled.ev, 'Gateway rules toolAsk overrides ask=never');
  await w.asks.answer(ruled.ev.id, { choice: 'Deny' }, 'owner');
  setExtraRules(null);

  // 5. Spoofed internal flags (permAsk, publicOnly, studentOverride) from a caller are stripped on call().
  w.gw.setConnections([{ conn: 'files', type: 'read', ask: 'always' }], 'owner');
  const spoof = await w.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt', studentOverride: true, permAsk: true, publicOnly: true }, cloud);
  assert.ok(spoof.ev);
  assert.equal(spoof.ev.data.action?.args?.studentOverride, undefined, 'spoofed studentOverride was stripped');
  assert.equal(spoof.ev.data.action?.args?.publicOnly, undefined, 'spoofed publicOnly was stripped');
  await w.asks.answer(spoof.ev.id, { choice: 'Deny' }, 'owner');

  // Unit assertions for the remaining isGuardCard / isDeploy cases.
  assert.equal(isDeploy('git -C /repo push origin main'), true);
  assert.equal(isDeploy('fly deploy'), true);
  assert.equal(isDeploy('git status'), false);
  assert.equal(isGuardCard('elevation_grant', {}), true);
  assert.equal(isGuardCard('mark_not_student_data', {}), true);
  assert.equal(isGuardCard('project_update', { changes: { local: false } }), true);
  assert.equal(isGuardCard('project_update', { changes: { local: true } }), false);
  for (const key of ['studentOverride', 'fromPrivate', 'intoPrivate', 'leaves', 'reviewSha']) {
    assert.equal(isGuardCard('any_tool', { [key]: true }), true, key);
  }
});

test('upstream & catalog mapping: known servers keep friendly labels, custom servers get srv- prefix, localOnly defaults stay split and can be opened', async () => {
  const catCalled = [];
  const w = world({
    upstreams: {
      phone: { url: 'http://127.0.0.1:1', token: 't', tools: [
        { name: 'phone_notify', tier: 'change', description: 'Notify' },
        { name: 'phone_read_notifications', tier: 'read', localOnly: true, description: 'Read notifs' },
      ] },
      files: { url: 'http://127.0.0.1:1', token: 't', tools: [
        { name: 'ext_ping', tier: 'read', description: 'Custom server named files must not collide with built-in files' },
        { name: 'ext_secret_read', tier: 'read', localOnly: true, description: 'Local-only custom read' },
      ] },
    },
    catalogs: {
      money: {
        prefix: 'mm', label: 'Money Matters', localOnly: true, askNote: 'Money change.',
        tools: [
          { name: 'accounts_list', description: 'List accounts', annotations: { readOnlyHint: true } },
          { name: 'tx_add', description: 'Add transaction', annotations: { readOnlyHint: false } },
        ],
        call: async (name, args) => { catCalled.push({ name, args }); return `ok:${name}`; },
      },
    },
  });
  const conns = w.gw.connections().connections;
  // Every built-in tool on the default gateway is mapped in connection-perms.mjs.
  for (const t of w.gw.describeTools()) {
    if (t.server === 'built-in') assert.equal(isMapped(t.name), true, `built-in tool ${t.name} is mapped`);
  }
  const phone = conns.find((c) => c.id === 'phone');
  assert.equal(phone.label, 'Phone');
  assert.equal(phone.types.find((t) => t.id === 'private').defaultWho, 'local');

  // Custom server named 'files' is prefixed 'srv-files' so it cannot merge with built-in 'files', and its localOnly tool splits into 'private-read'.
  const srvFiles = conns.find((c) => c.id === 'srv-files');
  assert.ok(srvFiles, 'custom upstream gets srv- prefix');
  assert.equal(srvFiles.types.find((t) => t.id === 'read').defaultWho, 'all');
  assert.equal(srvFiles.types.find((t) => t.id === 'private-read').defaultWho, 'local');

  // Local-only catalog defaults to local: cloud refused until user opens mm.read to 'all'.
  await assert.rejects(() => w.gw.call('mm_call', { tool: 'accounts_list', args: {} }, cloud), /Private mode only/);
  const locCat = await w.gw.call('mm_call', { tool: 'accounts_list', args: {} }, local);
  assert.match(locCat.text, /ok:accounts_list/);
  w.gw.setConnections([{ conn: 'mm', type: 'read', who: 'all' }], 'owner');
  const cloudCat = await w.gw.call('mm_call', { tool: 'accounts_list', args: {} }, cloud);
  assert.match(cloudCat.text, /ok:accounts_list/);

  // Catalog change row still local-only until opened; once opened with ask=never, tx_add runs without a card.
  await assert.rejects(() => w.gw.call('mm_call', { tool: 'tx_add', args: { amount: 5 } }, cloud), /Private mode only/);
  w.gw.setConnections([{ conn: 'mm', type: 'change', who: 'all', ask: 'never' }], 'owner');
  const autoCat = await w.gw.call('mm_call', { tool: 'tx_add', args: { amount: 5 } }, cloud);
  assert.ok(!autoCat.ev);
  assert.match(autoCat.text, /ok:tx_add/);

  // Exempt elevation tools produce no variants.
  assert.deepEqual(variantsOf('elevation_status', {}), []);
  assert.deepEqual(variantsOf('request_elevation', {}), []);
});

test('HTTP routes: /settings/connections is signed-in UI only, persists changes onto the gateway, and serves /settings-connections.js after /settings.js', async () => {
  const dir = tmp('conn-http-');
  const ownSites = ['cloud.example.test'];
  let w;
  const syncSites = () => setPrivateSites(w.perms.whoOf({ key: 'nextcloud.read', defaultWho: 'all' }) === 'all' ? [] : ownSites);
  const fakeNc = { ls: async () => 'dir', cat: async () => 'txt', exists: async () => true, organize: async () => {}, etag: async () => null, put: async () => ({ bytes: 1 }), normalizePath: (p) => (p.startsWith('/') ? p : `/${p}`) };
  w = world({ file: join(dir, 'connection-perms.json'), nextcloud: fakeNc, onChange: syncSites });
  syncSites();
  assert.equal(isPrivateSite('https://cloud.example.test/apps/files'), false, 'default nextcloud.read=all leaves own site open');

  const fake = () => ({ id: 'claude-code', klass: 'cloud', supportsSteer: true, start() { return { events: (async function* () { yield { v: 1, type: 'run.finished', data: { reason: 'done' } }; })(), steer() {}, cancel() {} }; } });
  const srv = createSessionServer({
    dir: join(dir, 'srv'),
    tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, ph: { user: 'owner', kind: 'phone', scope: 'phone' } },
    webDir: new URL('../web/', import.meta.url).pathname,
    gateway: w.gw,
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': fake }, runnerInfo: [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }], defaultRunner: 'claude-code', dir: join(dir, 'srv'), cwd: dir }),
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const req = (tok, method, path, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
  try {
    // Auth checks: anon -> 401, agent & phone -> 403.
    assert.equal((await req(null, 'GET', '/settings/connections')).status, 401);
    assert.equal((await req('ag', 'GET', '/settings/connections')).status, 403);
    assert.equal((await req('ag', 'PUT', '/settings/connections', { changes: [{ conn: 'files', type: 'change', ask: 'never' }] })).status, 403);
    assert.equal((await req('ph', 'POST', '/settings/connections/reset', {})).status, 403);

    // Signed-in UI: GET, PUT, 400 on bad input, POST reset.
    const g0 = await req('ui-1', 'GET', '/settings/connections');
    assert.equal(g0.status, 200);
    const j0 = await g0.json();
    assert.equal(j0.problem, null);
    assert.ok(j0.connections.some((c) => c.id === 'files'));

    const p1 = await req('ui-1', 'PUT', '/settings/connections', { changes: [{ conn: 'files', type: 'read', who: 'local' }, { conn: 'nextcloud', type: 'read', who: 'local' }] });
    assert.equal(p1.status, 200);
    const j1 = await p1.json();
    assert.equal(j1.connections.find((c) => c.id === 'files').types.find((t) => t.id === 'read').who, 'local');
    assert.equal(isPrivateSite('https://cloud.example.test/apps/files'), true, 'restricting nextcloud.read marks own Nextcloud site private');
    await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, cloud), /Private mode only/, 'PUT takes effect on the next tool call');

    const bad = await req('ui-1', 'PUT', '/settings/connections', { changes: [{ conn: 'nope', type: 'nope', who: 'off' }] });
    assert.equal(bad.status, 400);

    const r1 = await req('ui-1', 'POST', '/settings/connections/reset', {});
    assert.equal(r1.status, 200);
    const j2 = await r1.json();
    assert.equal(j2.connections.find((c) => c.id === 'files').types.find((t) => t.id === 'read').who, 'all');
    assert.equal(isPrivateSite('https://cloud.example.test/apps/files'), false, 'reset opens own Nextcloud site again');
    assert.match((await w.gw.call('read_file', { device: 'neon', path: '/home/neon/a.txt' }, cloud)).text, /contents of/);

    // Page serving: /settings-connections.js is served only to signed-in UI, and index.html loads it after settings.js.
    const js = await req('ui-1', 'GET', '/settings-connections.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.match(await js.text(), /neonSettings/);
    assert.ok([401, 302].includes((await req(null, 'GET', '/settings-connections.js')).status));
    assert.equal((await req('ag', 'GET', '/settings-connections.js')).status, 403);
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    assert.ok(html.indexOf('/settings.js') > 0 && html.indexOf('/settings.js') < html.indexOf('/settings-connections.js'));
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
