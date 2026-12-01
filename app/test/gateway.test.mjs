import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDevices } from '../devices/devices.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { classify } from '../core/policy/classify.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';

const canNs = spawnSync('unshare', ['-Urm', 'true']).status === 0;
// A scratch "home" under the real home (the sandbox hides /tmp, so a scratch home must live elsewhere)
const home = mkdtempSync(join(homedir(), '.gw-test-'));
mkdirSync(join(home, '.ssh')); writeFileSync(join(home, '.ssh/id_ed25519'), 'PRIVATE-KEY-MATERIAL');
mkdirSync(join(home, 'workspace/private'), { recursive: true }); writeFileSync(join(home, 'workspace/private/grades.json'), 'STUDENT-GRADES');
mkdirSync(join(home, 'projects/demo'), { recursive: true }); writeFileSync(join(home, 'projects/demo/a.txt'), 'hello\nworld\n');
test.after(() => rmSync(home, { recursive: true, force: true }));
const dataDir = mkdtempSync(join(tmpdir(), 'gwdata-'));

test('on neon the sandbox really hides secrets from everyone, and student data from cloud callers only', { skip: !canNs }, async () => {
  const d = createDevices({ remotes: { remote1: 'remote1' }, home, dataDir });
  const run = (cmd, klass) => d.runCommand('neon', cmd, { classified: classify(cmd), klass });
  const cloudSecret = await run(`cat ${home}/.ssh/id_ed25519`, 'cloud'), localSecret = await run(`cat ${home}/.ssh/id_ed25519`, 'local');
  assert.ok(!cloudSecret.output.includes('PRIVATE-KEY') && !localSecret.output.includes('PRIVATE-KEY'), 'secrets are invisible to every caller');
  assert.ok(!(await run(`cat ${home}/workspace/private/grades.json`, 'cloud')).output.includes('STUDENT-GRADES'), 'student data is invisible to a cloud caller');
  assert.ok((await run(`cat ${home}/workspace/private/grades.json`, 'local')).output.includes('STUDENT-GRADES'), 'but visible to the local (private) model');
  const ok = await run(`cat ${home}/projects/demo/a.txt`, 'cloud'); assert.equal(ok.ok, true); assert.ok(ok.output.includes('hello'), 'ordinary files are readable');
  const pipe = await run(`ls ${home}/projects/demo | grep a.txt`, 'cloud'); assert.equal(pipe.output.trim(), 'a.txt', 'pipelines work without a shell');
  const rm = await d.runCommand('neon', 'rm -rf /nonexistent', { classified: classify('rm -rf /nonexistent') }).catch((e) => e); assert.match(rm.message, /needs approval/, 'a risky command never runs without approval');
});

test('write_file keeps a backup, undo restores it (or removes a file that was new); remote devices use ssh with quoted arguments', async () => {
  const d = createDevices({ remotes: { remote1: 'remote1' }, home, dataDir }), p = `${home}/projects/demo/note.txt`;
  const w1 = await d.writeFile('neon', p, 'first'); assert.equal(w1.backedUp, false); assert.equal(readFileSync(p, 'utf8'), 'first');
  const w2 = await d.writeFile('neon', p, 'second'); assert.equal(w2.backedUp, true); assert.equal(readFileSync(p, 'utf8'), 'second');
  await d.undoWrite(w2.undoId); assert.equal(readFileSync(p, 'utf8'), 'first'); await d.undoWrite(w1.undoId); assert.equal(existsSync(p), false);
  await assert.rejects(() => d.undoWrite(w1.undoId), /already undone/);
  const calls = []; const r = createDevices({ remotes: { remote1: 'remote1' }, home: '/home/neon', dataDir, run: async (cmd, args, o) => { calls.push({ cmd, args, o }); return { stdout: 'ok', stderr: '' }; } });
  await r.runCommand('remote1', "grep -rn 'a b' /home/neon/stacks", { classified: classify("grep -rn 'a b' /home/neon/stacks") });
  assert.deepEqual(calls[0].args.slice(0, 4), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6']); assert.equal(calls[0].args.at(-1), "'grep' '-rn' 'a b' '/home/neon/stacks'", 'every argument is quoted for the remote shell');
  await r.writeFile('remote1', '/home/neon/x/y.txt', 'DATA'); const wc = calls.at(-1); assert.equal(wc.o.input, 'DATA'); assert.match(wc.args.at(-1), /BACKUP/);
  await assert.rejects(() => r.runCommand('pc', 'ls', { classified: classify('ls') }), /unknown device 'pc'/);
});

function world({ ranWith = [], nodeOp, more = [] } = {}) {
  const audit = [];
  const devices = { known: () => ['remote1', 'neon', ...more], runCommand: async (d, c, o) => { ranWith.push({ d, c, o }); return { ok: true, code: 0, output: `ran: ${c}\nHA_TOKEN=abcdefghijklmnopqrstuv` }; }, readFile: async (d, p) => `contents of ${p}`, listDir: async () => 'a\nb', writeFile: async (d, p, c) => ({ undoId: 'u-1', backedUp: true, bytes: c.length }), undoWrite: async () => ({ restored: '/x', from: '/b' }), ...(nodeOp ? { nodeOp } : {}) };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwasks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!['run_command', 'write_file', 'read_file', 'list_dir'].includes(a.tool)) throw Object.assign(new Error('no'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; }, say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: '/home/neon' });
  return { gw, asks, audit, ranWith };
}
const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };

test('every assistant sees the same tools', () => { const w = world(); assert.deepEqual(w.gw.list().map((t) => t.name), ['run_command', 'read_file', 'list_dir', 'find_files', 'search_files', 'git_info', 'write_file', 'edit_file', 'delete_file', 'undo_change', 'sandbox_run', 'sandbox_put', 'sandbox_get', 'sandbox_list', 'sandbox_clean', 'desktop_look', 'desktop_see', 'desktop_act', 'list_nodes']); });


test('read and safe commands run directly and are audited; output is redacted', async () => {
  const w = world(); const r = await w.gw.call('run_command', { device: 'remote1', command: 'ls /home/neon/stacks' }, cloud);
  assert.match(r.text, /ran: ls/); assert.ok(!r.text.includes('abcdefghijklmnopqrstuv'), 'a secret in output is redacted'); assert.ok(!r.ev);
  assert.deepEqual(w.audit.map((a) => [a.tool, a.tier, a.outcome, a.caller]), [['run_command', 'read', 'ok', 'claude/cloud']]);
  const s = await w.gw.call('run_command', { device: 'neon', command: 'systemctl --user daemon-reload' }, cloud); assert.equal(w.audit.at(-1).tier, 'safe'); assert.ok(!s.ev);
});

test('a risky command becomes an approval card showing the exact command, and does NOT run', async () => {
  const w = world(); const r = await w.gw.call('run_command', { device: 'remote1', command: 'docker stop webcam', reason: 'it stalled' }, cloud);
  assert.ok(r.ev, 'a card was created'); assert.equal(r.ev.data.kind, 'approval'); assert.equal(r.ev.data.question, 'Run on remote1: docker stop webcam'); assert.match(r.ev.data.details[0], /Needs approval because docker is not on the safe list/); assert.equal(r.ev.data.reason, 'it stalled');
  assert.equal(w.ranWith.length, 0, 'nothing ran'); assert.match(r.text, /End your turn/); assert.equal(w.audit.at(-1).tier, 'risky');
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'ls' }, cloud), /^Error: Paused: waiting for the user/, 'while the card waits, the same engine gets nothing else');
  assert.equal(w.ranWith.length, 0); w.asks.release('claude-code'); // (a new turn starts)
  const tricky = await w.gw.call('run_command', { device: 'neon', command: 'ls; rm -rf ~/x' }, cloud); assert.match(tricky.ev.data.details[0], /not on the safe list/i); assert.equal(w.ranWith.length, 0);
});

test('approve runs it and the OUTPUT goes back to the assistant; deny tells it not to', async () => {
  const w = world(); const r = await w.gw.call('run_command', { device: 'remote1', command: 'docker stop webcam' }, cloud);
  const ok = await w.asks.answer(r.ev.id, { choice: 'Approve' }, 'owner');
  assert.equal(w.ranWith.length, 1); assert.equal(w.ranWith[0].o.approved, true); assert.equal(ok.event.data.outcome, 'done'); assert.equal(ok.runner, 'claude-code'); assert.match(ok.followUp, /^\[Result of the action the user approved \("Run on remote1: docker stop webcam"\)\]\nDone\.\nran: docker stop webcam/); assert.ok(!ok.followUp.includes('abcdefghij'), 'and the result is redacted too');
  const w2 = world(); const r2 = await w.gw.call('run_command', { device: 'remote1', command: 'docker stop x' }, cloud); const no = await w.asks.answer(r2.ev.id, { choice: 'Deny' }, 'owner');
  assert.equal(w.ranWith.length, 1); assert.match(no.followUp, /The user denied your proposal/);
});

test('secrets: refused for everyone, with no card; student data: refused for cloud, allowed for the local model', async () => {
  const w = world();
  for (const caller of [cloud, local]) {
    await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: '/home/neon/.ssh/id_ed25519' }, caller), /holds secrets/);
    await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'cat /home/neon/old-app/.env' }, caller), /secret/);
    await assert.rejects(() => w.gw.call('write_file', { device: 'neon', path: '/home/neon/.config/neon/oidc.json', content: 'x' }, caller), /holds secrets/);
  }
  // student rule is overridable: the cloud call becomes a card (the user's tap is the override), nothing runs until then
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: "find / -name 'x'" }, cloud), /Name the folder/);
  assert.match((await w.gw.call('read_file', { device: 'neon', path: '/home/neon/workspace/private/grades/a.json' }, local)).text, /contents of/);
  const r1 = await w.gw.call('read_file', { device: 'neon', path: '/home/neon/workspace/private/grades/a.json' }, cloud); assert.match(r1.text, /student-data rule.*card/s); assert.ok(r1.ev);
  const w2 = world(); const r2 = await w2.gw.call('run_command', { device: 'neon', command: 'docker logs nextcloud' }, cloud); assert.match(r2.text, /override card/); assert.ok(r2.ev);
  assert.equal(w.ranWith.length, 0); assert.ok(w.audit.some((a) => a.outcome === 'refused:secret') && w.audit.some((a) => a.tier === 'student-override'));
});

test('approval never lifts the rules: a tampered approval for a secret or student path is refused at execution', async () => {
  const w = world();
  await assert.rejects(() => w.gw.executeApproved('run_command', { device: 'neon', command: 'cat /home/neon/.ssh/id_ed25519' }, cloud), /refused even with approval/);
  await assert.rejects(() => w.gw.executeApproved('run_command', { device: 'neon', command: 'cat /home/neon/workspace/private/grades/x' }, cloud), /refused even with approval/);
  await assert.rejects(() => w.gw.executeApproved('write_file', { device: 'neon', path: '/home/neon/.ssh/authorized_keys', content: 'x' }, cloud), /holds secrets/);
  await assert.rejects(() => w.gw.executeApproved('delete_everything', {}, cloud), /cannot execute/); assert.equal(w.ranWith.length, 0);
});

test('write_file: direct (with backup and an undo id) inside non-hidden home folders; a card anywhere else; bad paths refused', async () => {
  const w = world();
  const ok = await w.gw.call('write_file', { device: 'neon', path: '/home/neon/projects/x/notes.md', content: 'hi' }, cloud); assert.match(ok.text, /Wrote 2 bytes.*undo_change with id u-1/); assert.ok(!ok.ev);
  for (const path of ['/home/neon/.bashrc', '/home/neon/.config/systemd/user/x.service', '/etc/hosts', '/home/neon/proj/.git/hooks/pre-commit', '/home/neon/.neon/backups/x']) { w.asks.release('claude-code'); const r = await w.gw.call('write_file', { device: 'neon', path, content: 'x' }, cloud); assert.ok(r.ev, `needs a card: ${path}`); }
  w.asks.release('claude-code');
  await assert.rejects(() => w.gw.call('write_file', { device: 'neon', path: 'relative.txt', content: 'x' }, cloud), /absolute/);
  await assert.rejects(() => w.gw.call('write_file', { device: 'neon', path: '/home/neon/a', content: 'x'.repeat(1_000_001) }, cloud), /under 1 MB/);
  const card = (await w.gw.call('write_file', { device: 'neon', path: '/etc/hosts', content: 'line1\nline2' }, cloud)).ev; assert.equal(card.data.question, 'Write 11 bytes to neon:/etc/hosts'); assert.match(card.data.details[0], /line1 ⏎ line2/);
  w.asks.release('claude-code');
  const undo = await w.gw.call('undo_change', { undoId: 'u-1' }, cloud); assert.match(undo.text, /Restored/);
});

test('write_file: a PC whose own settings turn file writing off is refused up front, with no approval card, and the message points at the workspace', async () => {
  const asked = []; const nodeOp = async (d, op) => { asked.push([d, op]); if (d === 'pc') return { settings: { permissions: { readFiles: true, writeFiles: false } }, error: null }; if (d === 'broken') return { settings: { permissions: {} }, error: 'bad json' }; if (d === 'open') return { settings: { permissions: { writeFiles: true } }, error: null }; throw new Error(`unknown operation '${op}'`); };
  const w = world({ nodeOp, more: ['pc', 'broken', 'open', 'workspace'] }); w.audit.length = 0;
  const mock = '/home/owner/shell/web/mockups/x.html';
  await assert.rejects(() => w.gw.call('write_file', { device: 'pc', path: mock, content: '<p>x</p>' }, cloud), (e) => /turn off "Write files"/.test(e.message) && /No approval card can change that/.test(e.message) && /workspace:\/home\/neon\/workspace\/mockups\//.test(e.message));
  await assert.rejects(() => w.gw.call('write_file', { device: 'broken', path: mock, content: 'x' }, cloud), /settings file is broken/);
  assert.equal(w.asks.open().length, 0, 'no card was raised'); assert.ok(!w.audit.some((e) => e.tool === 'write_file' && e.outcome === 'asked'), 'nothing was logged as asked');
  // a PC that allows writing, a device with no settings (a container), and one that does not answer all go on to the normal card
  for (const d of ['open', 'workspace']) { w.asks.release('claude-code'); const r = await w.gw.call('write_file', { device: d, path: '/etc/hosts', content: 'x' }, cloud); assert.ok(r.ev, `${d}: the normal card`); }
  // a safe write is not asked about at all (the node itself would report the refusal)
  asked.length = 0; w.asks.release('claude-code'); await w.gw.call('write_file', { device: 'neon', path: '/home/neon/projects/x/notes.md', content: 'hi' }, cloud); assert.deepEqual(asked, []);
});

test('upstream tools are re-exported under one name for every assistant, with the credential held by the gateway and output redacted', async () => {
  const seen = [];
  const up = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { seen.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`event: message\ndata: ${JSON.stringify({ result: { content: [{ type: 'text', text: 'devices: remote1 token=abcdefghijklmnop12' }], isError: false } })}\n\n`); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${up.address().port}/mcp`;
  const gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, asks: null, home: '/home/neon', upstreams: { registry: { url, token: 'UPSTREAM-SECRET', tools: [{ name: 'list_devices', upstream: 'list_devices', description: 'List devices', inputSchema: { type: 'object', properties: {} } }, { name: 'vault_query', upstream: 'query', description: 'Search the vault', inputSchema: { type: 'object', properties: {} } }] } } });
  assert.deepEqual(gw.list().map((t) => t.name).slice(-2), ['list_devices', 'vault_query']);
  const r = await gw.call('vault_query', { q: 'x' }, cloud); assert.equal(seen[0].auth, 'Bearer UPSTREAM-SECRET'); assert.equal(seen[0].body.params.name, 'query', 'the upstream name is used on the wire'); assert.ok(!r.text.includes('abcdefghijklmnop12')); assert.match(r.text, /devices: remote1/);
  up.closeAllConnections(); up.close();
});

test('the phone: a session-aware MCP call (initialize, session id, initialized, call), and personal-data tools are private-model-only', async (t) => {
  const seen = [];
  const up = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { const m = JSON.parse(b); seen.push({ method: m.method, sid: req.headers['mcp-session-id'] ?? null, auth: req.headers.authorization });
    if (m.method === 'initialize') { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'S-1' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'phone' } } })); }
    if (m.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (!req.headers['mcp-session-id']) { res.writeHead(400); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, tool: m.params?.name, level: 82 }) }], isError: false } })}\n\n`); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${up.address().port}/mcp`; t.after(() => { up.closeAllConnections(); up.close(); });
  const audit = [];
  const gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, asks: null, home: '/home/neon', audit: (e) => audit.push(e), upstreams: { phone: { url, token: 'PHONE-TOKEN', session: true, timeoutMs: 5000, tools: [
    { name: 'phone_battery', upstream: 'phone_battery', description: 'Battery', inputSchema: { type: 'object', properties: {} }, tier: 'read' },
    { name: 'phone_read_notifications', upstream: 'phone_read_notifications', description: 'Read notifications', inputSchema: { type: 'object', properties: {} }, tier: 'confirm', localOnly: true }] } } });
  const r = await gw.call('phone_battery', {}, cloud); assert.match(r.text, /"level":82/);
  assert.deepEqual(seen.map((s) => [s.method, s.sid]), [['initialize', null], ['notifications/initialized', 'S-1'], ['tools/call', 'S-1']], 'the session handshake happens, then the call carries the session id'); assert.ok(seen.every((s) => s.auth === 'Bearer PHONE-TOKEN'));
  await assert.rejects(() => gw.call('phone_read_notifications', {}, cloud), /only the private \(local\) model/); assert.equal(seen.length, 3, 'a refused call never reaches the phone'); assert.equal(audit.at(-1).outcome, 'refused:personal');
  assert.match((await gw.call('phone_read_notifications', {}, local)).text, /"ok":true/); assert.match(gw.list().find((t) => t.name === 'phone_read_notifications').description, /Private mode only/);
});

// ---------------------------------------------------------------- sandbox
test('sandbox on neon: runs anything, keeps files per workspace, and is really isolated (no home, no network, hard limits)', { skip: !canNs, timeout: 120000 }, async () => {
  const d = createDevices({ remotes: { remote1: 'remote1' }, home, dataDir }), ws = 'test-iso';
  const run = (cmd, o) => d.sandboxRun('neon', ws, cmd, o);
  assert.equal((await run('python3 -c "print(6*7)"')).output.trim(), '42', 'python runs');
  await run('mkdir -p out && echo kept > out/a.txt && printf "x%s" 1 2 3 > out/b.txt'); assert.equal((await run('cat out/a.txt')).output.trim(), 'kept', 'files persist between calls');
  assert.equal(await d.sandboxGet('neon', ws, 'out/a.txt'), 'kept\n'); assert.match(await d.sandboxList('neon', ws), /out\/b\.txt/);
  await d.sandboxPut('neon', ws, 'src/hello.py', 'print("from put")'); assert.equal((await run('python3 src/hello.py')).output.trim(), 'from put');
  // what it can see
  assert.equal((await run('ls -A /home | wc -l')).output.trim(), '0', 'the home folder is empty');
  assert.ok(!(await run(`cat ${home}/.ssh/id_ed25519`)).output.includes('PRIVATE-KEY'), 'secrets are not visible'); assert.ok(!(await run(`ls ${home}/old-workbench/data`)).output.includes('grades.json'), 'student data is not visible');
  assert.equal((await run('pwd && echo $HOME')).output.trim().split('\n').join(' '), '/mnt /mnt');
  // what it can change
  assert.equal((await run('echo x > /usr/x 2>&1; echo rc=$?')).output.includes('rc=0'), false, 'system folders are not writable');
  await run('echo scratch > /tmp/t.txt'); assert.ok(!(await run('cat /tmp/t.txt 2>&1')).output.includes('scratch'), '/tmp is private to each run');
  // network: none (scripts are written into the workspace so the test has no nested quoting)
  await d.sandboxPut('neon', ws, 'net.py', "import socket\ns = socket.socket(); s.settimeout(3)\ntry:\n    s.connect(('1.1.1.1', 53)); print('CONNECTED')\nexcept Exception as e:\n    print('blocked:', e)\n");
  const net = await run('python3 net.py'); assert.match(net.output, /blocked: .*unreachable/i, 'no network'); assert.ok(!net.output.includes('CONNECTED'));
  assert.equal((await run('tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d " "')).output.trim(), 'lo', 'only the loopback exists');
  // limits
  const slow = await run('sleep 30; echo done', { timeout: 2 }); assert.ok(slow.ms < 8000 && !slow.output.includes('done'), `a runaway command is stopped (${slow.ms} ms)`);
  await d.sandboxPut('neon', ws, 'mem.py', "x = bytearray(6 * 1024**3)\nprint('ALLOCATED')\n"); const mem = await run('python3 mem.py 2>&1'); assert.ok(!mem.output.includes('ALLOCATED'), 'memory is capped at 4 GB');
  await d.sandboxPut('neon', ws, 'big.py', "print('a' * 200000)\n"); assert.ok((await run('python3 big.py')).output.length < 61000, 'output is capped');
  // names and paths
  for (const bad of ['../x', 'UPPER', '', 'a b', 'x'.repeat(41)]) await assert.rejects(() => d.sandboxList('neon', bad), /workspace name/, bad);
  for (const p of ['../x', '/etc/passwd', 'a/../../x', '']) await assert.rejects(() => d.sandboxPut('neon', ws, p, 'x'), /relative to the workspace/, p);
  await d.sandboxClean('neon', ws); assert.match(await d.sandboxList('neon', ws), /empty/);
});

test('sandbox sweep removes workspaces nobody has touched for a day', { skip: !canNs }, async () => {
  const d = createDevices({ remotes: { remote1: 'remote1' }, home, dataDir }); await d.sandboxPut('neon', 'old-one', 'f.txt', 'x'); await d.sandboxPut('neon', 'fresh-one', 'f.txt', 'x');
  const { utimesSync } = await import('node:fs'); const old = (Date.now() - 30 * 3600e3) / 1000; utimesSync(`${home}/.neon/sandboxes/old-one`, old, old);
  const removed = await d.sandboxSweep(24); assert.ok(removed.includes('neon:old-one') && !removed.includes('neon:fresh-one'));
  await d.sandboxClean('neon', 'fresh-one');
});

test('on a remote node the sandbox script is shipped once and the command is passed quoted', async () => {
  const calls = []; const d = createDevices({ remotes: { remote1: 'remote1' }, home: '/home/neon', dataDir, run: async (cmd, args, o) => { calls.push({ cmd, args, o }); return { stdout: 'ok', stderr: '' }; } });
  await d.sandboxRun('remote1', 'w1', "echo 'hi there'; ls /"); await d.sandboxRun('remote1', 'w1', 'pwd');
  const shipping = calls.filter((c) => c.o?.input?.startsWith('#!/bin/sh')); assert.equal(shipping.length, 1, 'shipped once');
  const runCall = calls.find((c) => /sandbox-iso-[0-9a-f]{12}\.sh '\/home\/neon\/\.neon\/sandboxes\/w1' 0 120 -- /.test(c.args.at(-1))); assert.ok(runCall, 'network off by default, workspace path quoted');
  assert.ok(runCall.args.at(-1).endsWith(`-- 'echo '\\''hi there'\\''; ls /'`), 'the model\'s command is a single quoted argument');
  await d.sandboxRun('remote1', 'w1', 'curl x', { network: true }); assert.match(calls.at(-1).args.at(-1), / 1 120 -- /, 'network only when approved');
});

test('through the gateway: sandbox runs directly; network access becomes an approval card, and approval runs it with the network on', async () => {
  const ranWith = []; const w = world({ ranWith });
  // world() has a fake devices object; extend it with the sandbox surface
  const sbx = []; w.gw = null;
  const audit = []; const devices = { known: () => ['remote1', 'neon'], sandboxRun: async (d, ws, c, o) => { sbx.push({ d, ws, c, o }); return { ok: true, code: 0, output: `ran ${c} token=abcdefghijklmnopqrst` }; }, nodeProbe: async (d) => `Linux 6.1\npython3=Python 3.13\nnode=v22\ngit=2\ngcc=14\n200G` };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'sbx-asks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true, check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: '/home/neon' });
  const direct = await gw.call('sandbox_run', { device: 'remote1', workspace: 'try1', command: 'python3 t.py' }, cloud); assert.ok(!direct.ev); assert.ok(!direct.text.includes('abcdefghijklmnopqrst'), 'redacted'); assert.equal(audit.at(-1).tier, 'sandbox'); assert.equal(sbx[0].o.network, undefined);
  const net = await gw.call('sandbox_run', { device: 'remote1', workspace: 'try1', command: 'pip install requests', network: true }, cloud);
  assert.ok(net.ev); assert.equal(net.ev.data.question, 'Run in a sandbox on remote1 WITH network access: pip install requests'); assert.equal(sbx.length, 1, 'not run yet');
  const ok = await asks.answer(net.ev.id, { choice: 'Approve' }, 'owner'); assert.equal(sbx.length, 2); assert.equal(sbx[1].o.network, true); assert.match(ok.followUp, /Result of the action the user approved/);
  assert.match((await gw.call('list_nodes', {}, cloud)).text, /remote1: control YES .* sandbox YES .*python3=Python 3\.13/);
});

// ---------------------------------------------------------------- real remote1 (set RUN_LIVE=1)
test('LIVE remote1: file contents and the sandbox script really arrive (stdin over ssh), and the sandbox is isolated there too', { skip: !process.env.RUN_LIVE, timeout: 120000 }, async () => {
  const d = createDevices({ remotes: { remote1: 'remote1' }, home: homedir(), dataDir }), ws = 'live-test-remote1';
  try {
    await d.sandboxPut('remote1', ws, 'primes.py', 'print([p for p in range(2, 40) if all(p % q for q in range(2, p))])\n');
    assert.match(await d.sandboxGet('remote1', ws, 'primes.py'), /range\(2, 40\)/, 'the content arrived, not an empty file');
    const r = await d.sandboxRun('remote1', ws, 'python3 primes.py'); assert.match(r.output, /\[2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37\]/);
    await d.sandboxPut('remote1', ws, 'net.py', "import socket\ns = socket.socket(); s.settimeout(3)\ntry:\n    s.connect(('1.1.1.1', 53)); print('CONNECTED')\nexcept Exception as e:\n    print('blocked:', e)\n");
    assert.match((await d.sandboxRun('remote1', ws, 'python3 net.py')).output, /blocked/); assert.equal((await d.sandboxRun('remote1', ws, 'ls -A /home | wc -l')).output.trim(), '0');
    assert.match(await d.sandboxList('remote1', ws), /primes\.py/);
    const w = await d.writeFile('remote1', '/home/neon/.neon/live-test-write.txt', 'written over ssh stdin'); assert.equal((await d.runCommand('remote1', 'cat /home/neon/.neon/live-test-write.txt', { classified: classify('cat /home/neon/.neon/live-test-write.txt') })).output.trim(), 'written over ssh stdin');
    await d.undoWrite(w.undoId);
  } finally { await d.sandboxClean('remote1', ws); }
});



test('neon runs chains, cd and 2>&1 without a shell, and stops an && chain at the first failure', async (t) => {
  const { createDevices } = await import('../devices/devices.mjs'); const { classify } = await import('../core/policy/classify.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs'); const { homedir } = await import('node:os'); const { join } = await import('node:path');
  const home = mkdtempSync(join(homedir(), 'chain-test-')); t.after(() => rmSync(home, { recursive: true, force: true })); // under the real home: the sandbox hides /tmp
   mkdirSync(join(home, 'sub')); writeFileSync(join(home, 'sub', 'a.txt'), 'hello\n');
  const d = createDevices({ remotes: { remote1: 'remote1' }, home, dataDir: home, local: 'neon', remotes: {} });
  const run = (cmd) => d.runCommand('neon', cmd, { classified: classify(cmd), klass: 'local' });
  assert.equal((await run('cd sub && cat a.txt')).output.trim(), 'hello');
  assert.equal((await run('cd ~/sub && ls | head -1')).output.trim(), 'a.txt');
  assert.match((await run('cd nope && echo no')).output, /no such directory/); assert.ok(!(await run('cd nope && echo no')).output.includes('\nno\n'));
  assert.equal((await run('cd nope || echo fallback')).output.includes('fallback'), true);
  assert.equal((await run('ls sub/missing 2>&1 | head -1')).output.includes('No such file'), true, '2>&1 reaches the pipe');
  assert.equal((await run('ls sub/missing 2>/dev/null; echo after')).output.trim(), 'after');
});
