import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { NodeRegistry, NodeHub } from '../devices/hub.mjs';
import { createDevices } from '../devices/devices.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { secretMarksForFile } from './user-marks.mjs';

// Secret lists start empty by default; these tests apply the classic opt-in secret rules.
secretMarksForFile({ home: '/home/alex' });

const canNs = spawnSync('unshare', ['-Urm', 'true']).status === 0;
const AGENT = new URL('../devices/agents/node/agent.mjs', import.meta.url).pathname;
const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await tick(60); } return false; };

// A real shell server + a REAL agent process (Linux) talking to it. The agent's home is a scratch dir so nothing real is touched.
async function boot(cfgExtra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'na-')), agentHome = mkdtempSync(join(homedir(), '.na-home-'));
  const registry = new NodeRegistry({ file: join(dir, 'nodes.json') }), hub = new NodeHub({ registry });
  const srv = createSessionServer({ dir, tokens: {}, nodes: hub }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`, { token } = registry.add('lab-node', { platform: 'linux' });
  mkdirSync(join(agentHome, '.neon-node'), { recursive: true }); const cfg = join(agentHome, '.neon-node', 'config.json'); writeFileSync(cfg, JSON.stringify({ url, token, name: 'lab-node', ...cfgExtra }));
  const proc = spawn('node', [AGENT], { env: { ...process.env, HOME: agentHome, NEON_NODE_CONFIG: cfg }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; proc.stdout.on('data', (d) => (out += d)); proc.stderr.on('data', (d) => (out += d));
  assert.ok(await until(() => hub.online('lab-node')), `the agent connected (${out.slice(-200)})`);
  return { hub, registry, dir, agentHome, srv, out: () => out, stop: () => { proc.kill('SIGKILL'); srv.closeAllConnections(); srv.close(); rmSync(agentHome, { recursive: true, force: true }); } };
}

test('a real agent connects, reports itself, and runs, reads, lists and writes (with backup and undo) on request', async () => {
  const t = await boot(); try {
    const info = await t.hub.call('lab-node', 'info', {}); assert.equal(info.shell, 'posix'); assert.match(info.node, /^v\d+/); assert.ok(info.toolchain.node);
    assert.match(t.hub.status()[0].home, /\.na-home-/, 'hello carries the device\'s home folder'); assert.ok(t.hub.status()[0].caps.includes('control'));
    const r = await t.hub.call('lab-node', 'run', { cmd: 'echo hello from the node' }); assert.equal(r.code, 0); assert.equal(r.stdout.trim(), 'hello from the node');
    const bad = await t.hub.call('lab-node', 'run', { cmd: 'exit 3' }); assert.equal(bad.code, 3);
    const f = join(t.agentHome, 'docs', 'note.txt'); const w1 = await t.hub.call('lab-node', 'write_file', { path: f, content: 'one' }); assert.equal(w1.backedUp, false);
    const w2 = await t.hub.call('lab-node', 'write_file', { path: f, content: 'two' }); assert.equal(w2.backedUp, true); assert.equal((await t.hub.call('lab-node', 'read_file', { path: f })).text, 'two');
    assert.match((await t.hub.call('lab-node', 'list_dir', { path: join(t.agentHome, 'docs') })).text, /note\.txt/);
    await t.hub.call('lab-node', 'undo', { undoId: w2.undoId }); assert.equal(readFileSync(f, 'utf8'), 'one'); await t.hub.call('lab-node', 'undo', { undoId: w1.undoId }); assert.equal(existsSync(f), false);
    await assert.rejects(() => t.hub.call('lab-node', 'frobnicate', {}), /unknown operation/);
  } finally { t.stop(); }
});

test('the device does not block paths with a hard-coded secret wall, while still redacting secret values in output', async () => {
  const t = await boot(); try {
    const f = join(t.agentHome, 'staging-secrets.mjs');
    await t.hub.call('lab-node', 'write_file', { path: f, content: 'API_KEY=supersecretvalue123456\n' });
    assert.equal((await t.hub.call('lab-node', 'read_file', { path: f })).text, 'API_KEY=***\n');
    const r = await t.hub.call('lab-node', 'run', { cmd: `cat ${f}` });
    assert.equal(r.code, 0); assert.equal(r.stdout, 'API_KEY=***\n');
    assert.ok(!(await t.hub.call('lab-node', 'run', { cmd: 'env | grep NEON' }).catch(() => ({ stdout: '' }))).stdout.includes('token'), 'and its token is not in what it returns');
  } finally { t.stop(); }
});

test('file edits with backup/undo work on any file name; malformed job lifts are still refused', async () => {
  const t = await boot(); try {
    const root = join(t.agentHome, 'neon-jobs', 'job-abc123def0'), rel = 'webapps/src/ChangePasswordForm.js', file = join(root, rel);
    mkdirSync(join(root, 'webapps', 'src'), { recursive: true }); writeFileSync(file, 'export default 1;\n');
    const lift = { root, paths: [rel] };
    assert.equal((await t.hub.call('lab-node', 'read_file', { path: file })).text, 'export default 1;\n');
    assert.equal((await t.hub.call('lab-node', 'read_file', { path: file, lift })).text, 'export default 1;\n');
    assert.equal((await t.hub.call('lab-node', 'write_file', { path: file, content: 'export default 2;\n', lift })).bytes, 18);
    // Surgical edit_file keeps a backup and refuses missing/ambiguous targets.
    const ed = await t.hub.call('lab-node', 'edit_file', { path: file, old_text: 'default 2', new_text: 'default 3', lift });
    assert.equal(ed.replacements, 1); assert.equal((await t.hub.call('lab-node', 'read_file', { path: file })).text, 'export default 3;\n');
    await t.hub.call('lab-node', 'undo', { undoId: ed.undoId });
    assert.equal((await t.hub.call('lab-node', 'read_file', { path: file })).text, 'export default 2;\n', 'edit_file undo restores previous content');
    await assert.rejects(() => t.hub.call('lab-node', 'edit_file', { path: file, old_text: 'not-here', new_text: 'x', lift }), /old_text was not found/);
    const dup = join(root, 'dup.txt'); writeFileSync(dup, 'foo\nfoo\n');
    await assert.rejects(() => t.hub.call('lab-node', 'edit_file', { path: dup, old_text: 'foo', new_text: 'bar' }), /matched 2 places/);
    assert.equal((await t.hub.call('lab-node', 'edit_file', { path: dup, old_text: 'foo', new_text: 'bar', replace_all: true })).replacements, 2);
    assert.equal((await t.hub.call('lab-node', 'read_file', { path: dup })).text, 'bar\nbar\n');
    assert.equal((await t.hub.call('lab-node', 'run', { cmd: `cd '${root}' && cat '${rel}'` })).stdout, 'export default 2;\n');
    for (const bad of [{ root: '/tmp/neon-jobs/job-abc123def0', paths: [rel] }, { root, paths: ['../x/token'] }, { root, paths: [`${root}/${rel}`] }, { root, paths: [] }, { root: join(t.agentHome, 'neon-jobs', 'job-abc123def0', '..', '..'), paths: [rel] }, { root: join(t.agentHome, 'other'), paths: [rel] }]) {
      await assert.rejects(() => t.hub.call('lab-node', 'read_file', { path: file, lift: bad }), /permission lift must name a job copy/, JSON.stringify(bad));
    }
  } finally { t.stop(); }
});

test('an agent reconnects by itself after the shell drops it, and stops being served once its pairing is removed', async () => {
  const t = await boot(); try {
    t.hub.conns.get('lab-node').close(); assert.ok(await until(() => !t.hub.online('lab-node'), 3000), 'dropped'); assert.ok(await until(() => t.hub.online('lab-node'), 12000), 'reconnected on its own');
    assert.equal((await t.hub.call('lab-node', 'run', { cmd: 'echo back' })).stdout.trim(), 'back');
    t.registry.remove('lab-node'); t.hub.conns.get('lab-node').close(); assert.ok(await until(() => !t.hub.online('lab-node'), 3000)); await tick(2500); assert.equal(t.hub.online('lab-node'), false, 'a removed node is not let back in');
  } finally { t.stop(); }
});

test('the sandbox on a node: isolated, persistent per workspace, no network', { skip: !canNs, timeout: 90000 }, async () => {
  const t = await boot(); try {
    await t.hub.call('lab-node', 'sandbox_put', { workspace: 'n1', path: 'hello.py', content: 'print(6*7)\n' });
    const r = await t.hub.call('lab-node', 'sandbox_run', { workspace: 'n1', command: 'python3 hello.py && ls -A /home | wc -l' }, { timeoutMs: 40000 }); assert.equal(r.stdout.trim().split('\n').join(' '), '42 0', 'runs, and the home folder is empty');
    assert.match((await t.hub.call('lab-node', 'sandbox_list', { workspace: 'n1' })).text, /hello\.py/); assert.equal((await t.hub.call('lab-node', 'sandbox_get', { workspace: 'n1', path: 'hello.py' })).text, 'print(6*7)\n');
    const net = await t.hub.call('lab-node', 'sandbox_run', { workspace: 'n1', command: "python3 -c \"import socket; s=socket.socket(); s.settimeout(3); s.connect(('1.1.1.1',53))\" 2>&1 | tail -1" }, { timeoutMs: 40000 }); assert.match(net.stdout, /unreachable/i);
    await assert.rejects(() => t.hub.call('lab-node', 'sandbox_put', { workspace: 'n1', path: '../x', content: 'x' }), /relative to the workspace/); await assert.rejects(() => t.hub.call('lab-node', 'sandbox_list', { workspace: 'Bad Name' }), /workspace name/);
    await t.hub.call('lab-node', 'sandbox_clean', { workspace: 'n1' });
  } finally { t.stop(); }
});

test('through the gateway: a paired node is used instead of ssh, with its own home and (for Windows) its own command rules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gwn-')), registry = new NodeRegistry({ file: join(dir, 'nodes.json') }), hub = new NodeHub({ registry });
  registry.add('my-pc', { platform: 'windows' }); registry.update('my-pc', { home: 'C:\\Users\\alex', shell: 'powershell' });
  const srv = createSessionServer({ dir, tokens: {}, nodes: hub }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  // a fake Windows device attached directly to the hub
  const calls = []; hub.conns.set('my-pc', { res: { write: (chunk) => { const m = /^event: call\ndata: (.*)\n\n$/m.exec(chunk); if (m) { const c = JSON.parse(m[1]); calls.push(c); const data = c.op === 'run' ? { code: 0, stdout: `PS: ${c.args.cmd}`, stderr: '' } : c.op === 'write_file' ? { undoId: 'node-u1', backedUp: true, bytes: c.args.content.length } : c.op === 'info' ? { os: 'win32 10', sandbox: 'wsl', toolchain: { python: 'Python 3.12', node: 'v22', git: 'git 2.51', gcc: null } } : { text: 'ok' }; setImmediate(() => hub.result('my-pc', { id: c.id, ok: true, data })); } }, end() {} }, since: Date.now(), close() {} });
  const devices = createDevices({ home: '/home/alex', dataDir: dir, hub }); const audit = [];
  let gw; const asks = new Asks({ dir, executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true, check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: '/home/alex' }); const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };
  assert.ok(devices.known().includes('my-pc')); assert.equal(devices.via('my-pc'), 'node');
  const read = await gw.call('run_command', { device: 'my-pc', command: 'Get-Process | Sort-Object CPU -Descending | Select-Object -First 3' }, cloud); assert.equal(read.text, 'PS: Get-Process | Sort-Object CPU -Descending | Select-Object -First 3'); assert.ok(!read.ev, 'a PowerShell read runs directly');
  const risky = await gw.call('run_command', { device: 'my-pc', command: 'Remove-Item C:\\Temp\\x' }, cloud); assert.ok(risky.ev); assert.equal(risky.ev.data.question, 'Run on my-pc: Remove-Item C:\\Temp\\x'); assert.equal(calls.filter((c) => c.op === 'run').length, 1, 'the risky one did not run'); await asks.answer(Object.keys(asks.items).at(-1), { choice: 'Deny' }, 'alex');
  await assert.rejects(() => gw.call('read_file', { device: 'my-pc', path: 'C:\\Users\\alex\\.ssh\\config' }, cloud), /holds secrets/); const doc = await gw.call('read_file', { device: 'my-pc', path: 'C:\\Users\\alex\\Documents\\Grading\\c1\\a.docx' }, cloud); assert.ok(!doc.ev && /ok/.test(doc.text), 'no path-based privacy wall: ordinary files read directly without an override card');
  await assert.rejects(() => gw.call('read_file', { device: 'my-pc', path: '/etc/passwd' }, cloud), /absolute/);
  assert.match((await gw.call('read_file', { device: 'my-pc', path: 'C:\\Users\\alex\\Documents\\Grading\\c1\\a.docx' }, local)).text, /ok/, 'the private model may');
  const direct = await gw.call('write_file', { device: 'my-pc', path: 'C:\\Users\\alex\\Documents\\notes\\a.txt', content: 'hello' }, cloud); assert.ok(!direct.ev); assert.match(direct.text, /undo_change with id u-/);
  for (const p of ['C:\\Users\\alex\\AppData\\Roaming\\x.txt', 'C:\\Windows\\System32\\drivers\\etc\\hosts', 'C:\\Users\\alex\\.vscode\\settings.json', 'C:\\Users\\alex\\code\\.git\\hooks\\pre-commit']) { assert.ok((await gw.call('write_file', { device: 'my-pc', path: p, content: 'x' }, cloud)).ev, `needs a card: ${p}`); await asks.answer(Object.keys(asks.items).at(-1), { choice: 'Deny' }, 'alex'); }
  const wr = await gw.call('write_file', { device: 'my-pc', path: 'C:\\Users\\alex\\Documents\\n.txt', content: 'x' }, cloud); const uid = /id (u-[\w-]+)/.exec(wr.text)[1];
  await assert.rejects(() => gw.call('read_file', { device: 'my-pc', path: 'C:\\Users\\alex\\.neon-node\\config.json' }, cloud), /holds secrets/, 'the shell itself knows the node config folder is a secret');
  assert.match((await gw.call('undo_change', { undoId: uid }, cloud)).text, /backup on the device/);
  assert.match((await gw.call('list_nodes', {}, cloud)).text, /my-pc: control YES .* sandbox YES .* up \(node\) .*win32 10 \(sandbox via wsl\)/);
  srv.closeAllConnections(); srv.close();
});

test('the agent ships the same sandbox script as the shell (no drift between the two copies)', () => {
  assert.equal(readFileSync(new URL('../devices/agents/node/sandbox-iso.sh', import.meta.url), 'utf8'), readFileSync(new URL('../core/engines/runners/sandbox-iso.sh', import.meta.url), 'utf8'), 'copy shell/runner/sandbox-iso.sh to node-agent/ after changing it');
});

import { chmodSync } from 'node:fs';
test('desktop: the node runs agent-desktop itself (no bridge), logs each call, refuses physical-mouse, screenshot and sensitive-app commands, and reports failures', async () => {
  const home = mkdtempSync(join(homedir(), '.na-desk-')); const exe = join(home, 'fake-agent-desktop');
  writeFileSync(exe, '#!/bin/sh\nif [ "$1" = "snapshot" ] && [ "$2" = "--fail" ]; then echo "boom" >&2; exit 3; fi\nif [ "$1" = "type" ]; then exit 0; fi\nprintf \'{"ok":true,"apps":["Notes.exe"],"args":["%s"]}\' "$*"\n'); chmodSync(exe, 0o755);
  const guardSh = join(home, 'fake-guard'); writeFileSync(guardSh, '#!/bin/sh\necho READY\nsleep 30\n'); chmodSync(guardSh, 0o755);
  const t = await boot({ desktop: { exe, guardCmd: [guardSh] } });
  try {
    assert.ok(t.hub.status()[0].caps.includes('desktop'), 'a device with agent-desktop advertises desktop'); assert.equal((await t.hub.call('lab-node', 'info', {})).desktop, true);
    const r = await t.hub.call('lab-node', 'desktop', { argv: ['list-apps'] }); assert.match(r.text, /Notes\.exe/); assert.match(r.text, /"args":\["list-apps"\]/);
    await assert.rejects(() => t.hub.call('lab-node', 'desktop', { argv: ['click', '@s1:e8'] }), /safety guard/, 'acting needs the guard');
    assert.equal((await t.hub.call('lab-node', 'guard_start', { seconds: 30 })).guard, 'up'); await t.hub.call('lab-node', 'desktop', { argv: ['click', '@s1:e8'] });
    const w0 = Date.now(); assert.match((await t.hub.call('lab-node', 'desktop', { argv: ['wait', '0.3'] })).text, /"wait"/); assert.ok(Date.now() - w0 >= 280, 'wait really waits');
    for (const argv of [['wait'], ['wait', '11'], ['wait', 'x'], ['wait', '1', '2']]) await assert.rejects(() => t.hub.call('lab-node', 'desktop', { argv }), /wait takes one number/);
    const bad = await t.hub.call('lab-node', 'desktop', { argv: ['snapshot', '--fail'] }); assert.deepEqual(JSON.parse(bad.text), { ok: false, exit: 3, stderr: 'boom\n' }, 'a failing program is reported with its exit code and stderr');
    assert.deepEqual(JSON.parse((await t.hub.call('lab-node', 'desktop', { argv: ['type', '@s1:e9', 'x'] })).text), { ok: false, exit: 0, stderr: '' }, 'no output is reported, not hidden');
    const logFile = join(t.agentHome, '.neon-node', 'desktop.log'); const before = readFileSync(logFile, 'utf8').trim().split('\n').length;
    for (const argv of [['rm', '-rf'], ['mouse-hover'], [], ['click', 'x'.repeat(401)], ['snapshot', '--app', 'Bitwarden.exe'], ['launch', 'KeePassXC.exe'], ['launch', 'Windows Security']]) await assert.rejects(() => t.hub.call('lab-node', 'desktop', { argv }), /not allowed|refused|argv must be/, JSON.stringify(argv).slice(0, 50));
    const log = readFileSync(logFile, 'utf8').trim().split('\n'); assert.equal(log.length, before, 'refused commands are not run and not logged as run'); assert.match(log[0], /\["list-apps"\]/); assert.ok(log.every((l) => /^\d{4}-\d\d-\d\dT/.test(l)), 'each call is logged with a time');
  } finally { t.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('desktop: a device without agent-desktop says so and does not advertise it', async () => {
  const t = await boot(); try { assert.ok(!t.hub.status()[0].caps.includes('desktop')); await assert.rejects(() => t.hub.call('lab-node', 'desktop', { argv: ['list-apps'] }), /agent-desktop is not installed/); } finally { t.stop(); }
});

test('info reports which of the named CLIs the device has (version, or null), only when asked, and ignores names that are not plain program names', async () => {
  const t = await boot(); try {
    assert.equal((await t.hub.call('lab-node', 'info', {})).clis, undefined, 'a plain info call stays quick: no CLI probing');
    const { clis } = await t.hub.call('lab-node', 'info', { clis: ['node', 'no-such-cli-xyz', 'bad name; echo hi', 42] });
    assert.match(clis.node, /\d+\.\d+/); assert.equal(clis['no-such-cli-xyz'], null); assert.deepEqual(Object.keys(clis).sort(), ['no-such-cli-xyz', 'node']);
  } finally { t.stop(); }
});

test('read_file ranges/line_numbers, find_files, search_files, git_info and delete_file (with backup + undo) work without a hard-coded device wall', async () => {
  const t = await boot(); try {
    const repo = join(t.agentHome, 'demo-repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'src', 'app.mjs'), 'line1\nconst greet = "hello";\nconst answer = 42;\nline4\n');
    writeFileSync(join(repo, 'src', 'app.test.mjs'), 'import "./app.mjs";\n// test hello\n');
    writeFileSync(join(repo, 'node_modules', 'pkg', 'ignored.mjs'), 'hello from node_modules\n');
    writeFileSync(join(repo, '.env'), 'API_KEY=supersecretvalue123456\n');
    writeFileSync(join(repo, 'src', 'my-secret.txt'), 'hello secret\n');
    // read_file line range & line_numbers (and redaction on secret values)
    const slice = await t.hub.call('lab-node', 'read_file', { path: join(repo, 'src', 'app.mjs'), start_line: 2, end_line: 3 });
    assert.match(slice.text, /^2: const greet = "hello";\n3: const answer = 42;\n\[lines 2-3 of 5\]$/);
    const numbered = await t.hub.call('lab-node', 'read_file', { path: join(repo, 'src', 'app.test.mjs'), line_numbers: true });
    assert.match(numbered.text, /^1: import "\.\/app\.mjs";\n2: \/\/ test hello/);
    assert.equal((await t.hub.call('lab-node', 'read_file', { path: join(repo, '.env') })).text, 'API_KEY=***\n');
    // find_files: recursive, glob, skips node_modules
    const allFiles = (await t.hub.call('lab-node', 'find_files', { path: repo })).text;
    assert.match(allFiles, /src\/app\.mjs/); assert.match(allFiles, /src\/app\.test\.mjs/);
    assert.match(allFiles, /\.env/); assert.match(allFiles, /my-secret\.txt/);
    assert.doesNotMatch(allFiles, /node_modules/);
    const onlyTests = (await t.hub.call('lab-node', 'find_files', { path: repo, glob: '*.test.mjs' })).text;
    assert.equal(onlyTests.trim(), 'src/app.test.mjs');
    // search_files: regex, fixed, ignore_case, glob, skips node_modules
    const hits = (await t.hub.call('lab-node', 'search_files', { path: repo, pattern: 'HELLO', ignore_case: true })).text;
    assert.match(hits, /src\/app\.mjs:2:/); assert.match(hits, /src\/app\.test\.mjs:2:/);
    assert.match(hits, /my-secret\.txt:1:/);
    assert.doesNotMatch(hits, /node_modules/);
    const filtered = (await t.hub.call('lab-node', 'search_files', { path: repo, pattern: 'const greet = "hello"', fixed: true, glob: '*.mjs' })).text;
    assert.match(filtered, /src\/app\.mjs:2:/); assert.doesNotMatch(filtered, /app\.test\.mjs/);
    // delete_file: backs up and deletes, undo restores, refuses folders
    const delPath = join(repo, 'src', 'temp.txt'); writeFileSync(delPath, 'bye\n');
    const del = await t.hub.call('lab-node', 'delete_file', { path: delPath });
    assert.equal(del.deleted, delPath); assert.equal(del.backedUp, true); assert.equal(existsSync(delPath), false);
    await t.hub.call('lab-node', 'undo', { undoId: del.undoId });
    assert.equal(readFileSync(delPath, 'utf8'), 'bye\n');
    await assert.rejects(() => t.hub.call('lab-node', 'delete_file', { path: join(repo, 'src') }), /removes files only/);
    // git_info: status, log, show, diff, ls_files, rejects bad targets
    const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    git('init'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    git('add', 'src/app.mjs', 'src/app.test.mjs'); git('commit', '-m', 'initial commit');
    writeFileSync(join(repo, 'src', 'app.mjs'), 'line1\nconst greet = "hi";\nconst answer = 42;\nline4\n');
    assert.match((await t.hub.call('lab-node', 'git_info', { repo, action: 'status' })).text, /M src\/app\.mjs/);
    assert.match((await t.hub.call('lab-node', 'git_info', { repo, action: 'diff' })).text, /-const greet = "hello";\n\+const greet = "hi";/);
    assert.match((await t.hub.call('lab-node', 'git_info', { repo, action: 'log', limit: 5 })).text, /initial commit/);
    assert.match((await t.hub.call('lab-node', 'git_info', { repo, action: 'show', target: 'HEAD', stat: true })).text, /src\/app\.mjs/);
    assert.match((await t.hub.call('lab-node', 'git_info', { repo, action: 'ls_files' })).text, /src\/app\.mjs/);
    await assert.rejects(() => t.hub.call('lab-node', 'git_info', { repo, action: 'log', target: '--exec=id' }), /invalid git target/);
  } finally { t.stop(); }
});
