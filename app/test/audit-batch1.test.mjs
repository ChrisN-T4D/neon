// Audit 2026-11-08, batch 1 (shell/docs/audit-2026-11-08.md, section 7 "Do first"):
//   F01 prototype-key tokens   F02 + F28 crash guards   F04 command flag allow-lists   F07 forged caller
//   F05 + F41 shell/data walls and permissions   F03a + F16 self-modification gate and systemctl units
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { connect } from 'node:net';
import { mkdtempSync, statSync, chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { installCrashGuards, ensurePrivateDir } from '../core/server/safety.mjs';
import { createDevices } from '../devices/devices.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { classify, policyHits } from '../core/policy/classify.mjs';
import { hideList, isSecretPath, isStudentPath, needsCardToWrite, setExtraRules } from '../core/policy/policy.mjs';
import { applySecretMarks } from './user-marks.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { ClaudeRunner } from '../core/engines/runners/claude.mjs';
import { CodexRunner } from '../core/engines/runners/codex.mjs';

afterEach(() => setExtraRules(null));

const tier = (c) => classify(c).tier;
const scratch = (p) => mkdtempSync(join(tmpdir(), p));

// ---------------------------------------------------------------- F01
const TOK = { ui: { user: 'owner', kind: 'ui' }, tcloud: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, tlocal: { user: 'opencode', kind: 'agent', class: 'local', scope: 'mcp-shell' } };
async function boot(opts = {}) {
  const srv = createSessionServer({ dir: scratch('b1-'), tokens: TOK, ...opts });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port, base = `http://127.0.0.1:${port}`;
  const rpc = (tok, method, params, id = 1) => fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { srv, port, base, rpc, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('F01: a bearer that names an inherited Object.prototype key (constructor, __proto__, toString ...) is not a token', async () => {
  const t = await boot();
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf']) {
    const h = { authorization: `Bearer ${name}`, 'content-type': 'application/json' };
    assert.equal((await fetch(`${t.base}/sessions`, { headers: h })).status, 401, `${name}: list`);
    assert.equal((await fetch(`${t.base}/sessions/main/tail`, { headers: h })).status, 401, `${name}: tail`);
    assert.equal((await fetch(`${t.base}/sessions/main/events`, { method: 'POST', headers: h, body: '{}' })).status, 401, `${name}: post an event`);
    assert.equal((await t.rpc(name, 'tools/list')).status, 401, `${name}: gateway endpoint`);
  }
  assert.equal((await fetch(`${t.base}/sessions`, { headers: { authorization: 'Bearer ui' } })).status, 200, 'a real token still works');
  assert.equal((await t.rpc('tcloud', 'tools/list')).status, 200);
  t.close();
});

test('F01: the same lookup guards the WebSocket upgrade (an inherited key is refused 401, not treated as a person)', async () => {
  const proxies = [{ upgrade() { throw new Error('must not be reached'); }, matches: (p) => p.startsWith('/term/') }];
  const srv = createSessionServer({ dir: scratch('b1u-'), tokens: TOK, proxies }), up = srv.listeners('upgrade')[0];
  for (const name of ['constructor', '__proto__', 'toString']) {
    let out = ''; const socket = { on() {}, end: (s) => { out += s; }, destroy() {} };
    up({ url: '/term/ws', headers: { authorization: `Bearer ${name}`, origin: 'http://h', host: 'h' } }, socket, Buffer.alloc(0));
    assert.match(out, /^HTTP\/1\.1 401 /, name);
  }
  srv.close();
});

// ---------------------------------------------------------------- F02
test('F02: a request target that cannot be parsed gets 400 from the handler, the upgrade listener and a real socket; the service keeps answering', async (t) => {
  t.mock.method(console, 'error', () => {});
  const b = await boot(), handler = b.srv.listeners('request')[0], up = b.srv.listeners('upgrade')[0];
  for (const target of ['//[', 'http://[', '//[::1', 'http://']) {
    const res = { headersSent: false, code: null, body: '', writeHead(c) { this.code = c; }, end(x) { this.body = String(x ?? ''); } };
    handler({ url: target, method: 'GET', headers: {} }, res);
    assert.equal(res.code, 400, `handler: ${target}`);
    let out = ''; up({ url: target, headers: {} }, { on() {}, end: (s) => { out += s; }, destroy() {} }, Buffer.alloc(0));
    assert.match(out, /^HTTP\/1\.1 400 /, `upgrade: ${target}`);
  }
  const raw = (line) => new Promise((resolve, reject) => { let data = ''; const s = connect(b.port, '127.0.0.1', () => s.write(`${line}\r\nHost: x\r\nConnection: close\r\n\r\n`)); s.on('data', (d) => { data += d; }); s.on('close', () => resolve(data)); s.on('error', reject); });
  for (const line of ['GET //[ HTTP/1.1', 'GET http://[ HTTP/1.1']) assert.match(await raw(line), /^HTTP\/1\.1 4\d\d /, line); // 400 from us (or from Node's own parser); never a dropped connection with no answer
  assert.equal((await fetch(`${b.base}/sessions`, { headers: { authorization: 'Bearer ui' } })).status, 200, 'still serving');
  b.close();
});

test('F02: an exception anywhere in the request handler becomes a 500, not an unhandled rejection', async (t) => {
  t.mock.method(console, 'error', () => {});
  const b = await boot({ oidc: { handle: async () => { throw new Error('boom'); }, userFrom: () => null } });
  const r = await fetch(`${b.base}/sessions`, { headers: { authorization: 'Bearer ui' } });
  assert.equal(r.status, 500); assert.deepEqual(await r.json(), { error: 'internal error' });
  assert.equal((await fetch(`${b.base}/sessions`)).status, 500, 'and the next request is answered too');
  b.close();
});

test('F02/F28: installCrashGuards logs uncaught errors and rejections and keeps the process alive; a runaway loop of them exits', () => {
  const proc = new EventEmitter(); const logs = []; let exited = null; proc.exit = (c) => { exited = c; };
  let clock = 0; const off = installCrashGuards({ proc, log: (m) => logs.push(m), max: 3, windowMs: 1000, now: () => clock });
  assert.equal(proc.listenerCount('uncaughtException'), 1); assert.equal(proc.listenerCount('unhandledRejection'), 1);
  proc.emit('uncaughtException', new Error('bad url')); proc.emit('unhandledRejection', new Error('late'), Promise.resolve());
  assert.equal(exited, null, 'not fatal'); assert.match(logs[0], /uncaughtException: Error: bad url/); assert.match(logs[1], /unhandledRejection: Error: late/);
  clock = 5000; proc.emit('uncaughtException', new Error('a')); assert.equal(exited, null, 'old errors age out of the window');
  proc.emit('uncaughtException', new Error('b')); proc.emit('uncaughtException', new Error('c')); assert.equal(exited, null);
  proc.emit('uncaughtException', new Error('d')); assert.equal(exited, 1, 'more than max within the window: exit so systemd restarts it');
  off(); assert.equal(proc.listenerCount('uncaughtException'), 0);
});

// ---------------------------------------------------------------- F28
function fakeProc() { const p = new EventEmitter(); p.stdin = new PassThrough(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.kill = () => {}; return p; }

test('F28: every child in a local pipeline has stdin/stdout/stderr error listeners, so a consumer that exits early (EPIPE) cannot crash the process', async () => {
  const procs = []; const d = createDevices({ home: '/home/neon', dataDir: scratch('b1d-'), spawnImpl: () => { const p = fakeProc(); procs.push(p); return p; } });
  const running = d.runCommand('neon', 'cat big | head -1', { classified: classify('cat big | head -1') });
  await new Promise((r) => setImmediate(r));
  assert.equal(procs.length, 2);
  for (const p of procs) for (const s of ['stdin', 'stdout', 'stderr']) assert.ok(p[s].listenerCount('error') >= 1, `${s} has an error listener`);
  assert.doesNotThrow(() => procs[1].stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })), 'EPIPE on the consumer is swallowed');
  assert.doesNotThrow(() => procs[0].stdout.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })));
  procs[1].stdout.write('first line\n'); await new Promise((r) => setImmediate(r)); procs[1].emit('close', 0);
  const r = await running; assert.equal(r.ok, true); assert.match(r.output, /first line/);
});

test('F28: the Claude and Codex runners ignore an EPIPE on the child\'s stdin (a CLI that exits early cannot crash the shell)', async () => {
  const mk = () => { const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.kill = () => setImmediate(() => c.emit('close', null)); return c; };
  for (const [name, Runner] of [['claude', ClaudeRunner], ['codex', CodexRunner]]) {
    const child = mk(); const run = new Runner().start({ prompt: 'hi', session: 's', spawnImpl: () => child });
    assert.ok(child.stdin.listenerCount('error') >= 1, `${name}: stdin has an error listener`);
    assert.doesNotThrow(() => child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })), name);
    run.cancel(); const evs = []; for await (const e of run.events) evs.push(e);
    assert.equal(evs.at(-1).type, 'run.finished', `${name}: the run still ends normally`);
  }
});

// ---------------------------------------------------------------- F07
function proposalWorld() {
  const asks = new Asks({ dir: scratch('b1a-'), executor: createExecutor({ actions: {}, ha: { todos: ['todo.personal'] }, board: async () => 'x', extra: { gateway_call: { followUp: true, check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => [`Run ${o.tool}`], run: async () => 'ran' } } }) });
  return asks;
}

test('F07: an engine cannot raise a gateway_call card through propose_action (it could name any caller class); other proposals still work', async () => {
  const asks = proposalWorld(), b = await boot({ asks });
  const forged = await b.rpc('tcloud', 'tools/call', { name: 'propose_action', arguments: { type: 'gateway_call', args: { tool: 'run_command', args: { device: 'neon', command: 'cat /srv/Grading/x' }, caller: { user: 'claude', class: 'local' } } } });
  assert.equal(forged.body.result.isError, true); assert.match(forged.body.result.content[0].text, /gateway_call is not a proposal/);
  assert.equal(asks.open().length, 0, 'no card was raised, so nothing can be approved');
  const sessions = await (await fetch(`${b.base}/sessions/main/tail`, { headers: { authorization: 'Bearer ui' } })).json(); assert.equal(sessions.events.filter((e) => e.type === 'ask.question').length, 0, 'and nothing was published');
  const fine = await b.rpc('tcloud', 'tools/call', { name: 'propose_action', arguments: { type: 'todo_add', args: { entity: 'todo.personal', text: 'Email the dean' } } });
  assert.equal(fine.body.result.isError, false); assert.equal(asks.open().length, 1, 'an ordinary proposal is still raised');
  b.close();
});

test('F07: the gateway itself still raises gateway_call cards, with the class of the token that called it', async () => {
  const asks = proposalWorld(); let gw;
  const devices = { known: () => ['neon'], runCommand: async () => ({ ok: true, code: 0, output: 'ran' }) };
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, home: '/home/neon' });
  const r = await gw.call('run_command', { device: 'neon', command: 'rm -rf /tmp/x' }, { user: 'claude', class: 'cloud' });
  assert.ok(r.ev); assert.equal(asks.items[r.ev.id].args.caller.class, 'cloud');
});

// ---------------------------------------------------------------- F04
test('F04: sed is a read only as `-n Np [file]`; -e/-f/-i/-s/-E/--expression and scripts that run or write are not', () => {
  for (const c of ['sed -n 5,10p /etc/hosts', 'sed -n 1p f', "sed -n '$p' f", 'sed --quiet 2,3p f', 'cat f | sed -n 1p', "sed -n '1,$p' f"]) assert.equal(tier(c), 'read', c);
  for (const c of ["sed -n 1p -e 'e id' f", "sed -n -e '1e id' f", "sed -n 1p --expression='w out' f", "sed -n 1p --expression 'e id' f", 'sed -n 1p -E f', 'sed -n 1p -s f', 'sed -n 1p --in-place f', 'sed -ne 1p f', "sed -n '1p;e id' f", 'sed -n 1p -f x', 'sed -i s/a/b/ f', 'sed s/a/b/ f', 'sed -n -e 1p f', 'sed -n f', 'sed -n 1p -- f', 'sed 1p f'])
    assert.equal(tier(c), 'risky', c);
});

test('F04: rg --pre, sort --compress-program (and its abbreviations), git reflog expire/delete, git fetch/ls-remote --upload-pack, tree -o are risky; ordinary uses stay reads', () => {
  for (const c of ['rg foo src', 'rg -n -i foo', 'rg --no-heading foo', 'rg --glob x.mjs foo', 'sort a', 'sort -nr a', 'sort -u -k2,2 a', 'sort -t , -k2 a', 'sort --reverse --numeric-sort a', 'git reflog', 'git reflog show HEAD', 'git reflog -n 5', 'git fetch', 'git fetch origin', 'git ls-remote origin', 'tree -L 2', 'tree -a -I node_modules', 'tree --noreport'])
    assert.equal(tier(c), 'read', c);
  for (const c of ['rg --pre sh foo', 'rg --pre=./x foo .', 'rg --pre-glob=x foo', 'rg --hostname-bin=./x foo', 'rg --hostname-bin ./x foo',
    'sort --compress-program=sh a', 'sort --compress-program sh a', 'sort --compress=sh a', 'sort --comp=sh a', 'sort -o out a', 'sort -ro out a', 'sort --output=out a', 'sort --out=out a', 'sort -T /tmp a', 'sort --temporary-directory=/tmp a',
    'git reflog expire --expire=now --all', 'git reflog delete HEAD', 'git reflog exists refs/heads/x', 'git -C /x reflog expire --all',
    'git fetch --upload-pack=sh origin', 'git fetch --upload-pack sh origin', 'git fetch --upload-p=sh origin', 'git ls-remote --upload-pack=sh origin', 'git ls-remote --exec=sh origin', 'git fetch --receive-pack=sh origin', 'git fetch ext::sh origin',
    'tree -o out', 'tree -ao out', 'tree -L 2 -o out', 'tree --output=out']) assert.equal(tier(c), 'risky', c);
});

// ---------------------------------------------------------------- F03a / F16
test('F16/F03a: no user unit restarts without a card by default (the list starts empty); only daemon-reload is safe; looking is unchanged', () => {
  for (const c of ['systemctl --user daemon-reload']) assert.equal(tier(c), 'safe', c);
  for (const c of ['systemctl --user restart workbench', 'systemctl --user restart neon', 'systemctl --user restart neon.service', 'systemctl --user restart', 'systemctl --user reload x', 'systemctl restart workbench', 'systemctl --system restart workbench'])
    assert.equal(tier(c), 'risky', c);
  assert.equal(tier('systemctl --user status neon'), 'read', 'looking is unchanged');
});

test('F03a: a command that runs code is never safe inside ~/.neon (sandbox workspaces, backups), however the folder is reached', () => {
  for (const c of ['cd ~/workspace/app && npm test', 'cd ~/proj && node --test test/a.test.mjs', 'ls ~/.neonfoo && npm test']) assert.equal(tier(c), 'safe', c);
  for (const c of ['cd ~/.neon/sandboxes/ws && npm test', 'cd ~/.neon/sandboxes/ws && node --test a.test.mjs', 'cd ~/.neon/sandboxes/ws && pytest -q', 'cd /home/neon/.neon/sandboxes/ws; npm run build', 'cd ~ && cd .neon/sandboxes/ws && npm test', 'cd ~/x/../.neon/sandboxes/ws && npm test', "cd '~/.neon'/sandboxes/ws && npm test", 'npm test --prefix ~/.neon/sandboxes/ws', 'node --test ~/.neon/sandboxes/ws/a.test.mjs', 'pytest ~/.neon/sandboxes/ws', 'git add ~/.neon/x', 'cd ~/.neon && npm test'])
    assert.equal(tier(c), 'risky', c);
  assert.match(classify('cd ~/.neon/sandboxes/ws && npm test').why, /~\/\.neon/);
  assert.equal(tier('cd ~/.neon/sandboxes/ws && cat package.json'), 'read', 'only looking inside is still fine');
});

test('F03a: needsCardToWrite covers Neon\'s own code (/opt/neon) and files that run commands, and nothing ordinary', () => {
  for (const p of ['/opt/neon/app/gateway/gateway.mjs', '/opt/neon/app/web/app.js', '/opt/neon/package.json', '/opt/neon/app/test/x.test.mjs',
    '/home/neon/proj/package.json', '/home/neon/proj/Makefile', '/home/neon/proj/conftest.py', '/home/neon/proj/deploy.sh', '/home/neon/proj/tests/setup.py', '/home/neon/proj/PACKAGE.JSON', 'C:\\Users\\user\\code\\build.ps1']) assert.equal(needsCardToWrite(p), true, p);
  for (const p of ['/home/neon/proj/notes.md', '/home/neon/proj/src/index.js', '/home/neon/proj/test_a.py', '/home/neon/opt-neon-notes/a.md', '/home/neon/proj/package.json.txt', '/home/neon/proj/shell.txt']) assert.equal(needsCardToWrite(p), false, p);
});

test('F03a: through the gateway, write_file into the repo / package.json / scripts becomes a card and writes nothing; ordinary files are still direct; run_command in ~/.neon is a card', async () => {
  const wrote = [], ran = [], asks = proposalWorld(); asks.executor = createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true, check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => [`${o.tool}: ${o.args.path ?? o.args.command}`], run: async () => 'ran' } } });
  const devices = { known: () => ['neon'], writeFile: async (d, p, c) => { wrote.push(p); return { undoId: 'u-1', backedUp: false, bytes: c.length }; }, runCommand: async (d, c) => { ran.push(c); return { ok: true, code: 0, output: 'ok' }; } };
  const gw = createGateway({ devices, ha: null, upstreams: {}, asks, home: '/home/neon' }), cloud = { user: 'claude', class: 'cloud' };
  const write = (path) => gw.call('write_file', { device: 'neon', path, content: 'x' }, cloud);
  for (const path of ['/opt/neon/app/gateway/gateway.mjs', '/opt/neon/app/web/app.js', '/opt/neon/package.json', '/home/neon/projects/x/package.json', '/home/neon/projects/x/Makefile', '/home/neon/projects/x/conftest.py', '/home/neon/projects/x/run.sh']) {
    asks.release('claude-code'); const r = await write(path); assert.ok(r.ev, `card for ${path}`);
  }
  assert.deepEqual(wrote, [], 'none of those was written');
  asks.release('claude-code'); const ok = await write('/home/neon/projects/x/notes.md'); assert.ok(!ok.ev); assert.deepEqual(wrote, ['/home/neon/projects/x/notes.md']);
  asks.release('claude-code'); const c1 = await gw.call('run_command', { device: 'neon', command: 'cd ~/.neon/sandboxes/ws && npm test' }, cloud); assert.ok(c1.ev, 'running a sandbox workspace outside the sandbox needs a card');
  asks.release('claude-code'); const c2 = await gw.call('run_command', { device: 'neon', command: 'systemctl --user restart neon' }, cloud); assert.ok(c2.ev, 'restarting the shell needs a card');
  assert.deepEqual(ran, [], 'neither ran');
});

// ---------------------------------------------------------------- F05 / F41
test('F05: path-based privacy walls on the data folder are removed; opt-in secret rules still guard engine configs and hide them in the sandbox', () => {
  const d = '/home/neon/.local/share/neon';
  // By default (no opt-in secret rules), neither path-based privacy nor secret path walls are active
  for (const p of [`${d}/main.jsonl`, `${d}/uploads/main/a.png`, `${d}/asks.json`, `${d}/audit.jsonl`, `${d}/undo.json`, d]) assert.equal(isStudentPath(p), false, p);
  assert.equal(isSecretPath(`${d}/codex-home/config.toml`), false, 'secret lists start empty by default');
  // With opt-in secret rules configured, engine config/token folders are refused and hidden for every caller
  applySecretMarks({ home: '/home/neon' });
  for (const p of [`${d}/codex-home/config.toml`, `${d}/opencode-home/opencode.json`, `${d}/document-runners/x.json`, `${d}/codex-home`]) assert.equal(isSecretPath(p), true, p);
  assert.equal(isSecretPath(`${d}/main.jsonl`), false); assert.equal(isStudentPath('/opt/neon/app/gateway/policy.mjs'), false);
  assert.equal(policyHits(classify(`cat ${d}/main.jsonl`).segs, 'cloud'), null, 'no path-based privacy wall'); assert.equal(policyHits(classify(`cat ${d}/main.jsonl`).segs, 'local'), null);
  assert.equal(policyHits(classify(`cat ${d}/codex-home/config.toml`).segs, 'local')?.kind, 'secret'); assert.equal(policyHits(classify(`head ${d}/document-runners/x.json`).segs, 'local')?.kind, 'secret');
  const cloud = hideList({ home: '/home/neon', klass: 'cloud' }), local = hideList({ home: '/home/neon', klass: 'local' });
  assert.ok(!cloud.includes(d) && !local.includes(d), 'no path-based privacy hiding of the data folder');
  for (const x of [`${d}/codex-home`, `${d}/opencode-home`, `${d}/document-runners`]) assert.ok(cloud.includes(x) && local.includes(x), `${x} is hidden from everyone`);
});

test('F05: with opt-in secret rules configured, the gateway allows reading non-secret data files (no path-based privacy wall) and refuses any caller\'s read of engine configs', async () => {
  applySecretMarks({ home: '/home/neon' });
  const devices = { known: () => ['neon'], readFile: async () => 'contents', runCommand: async () => ({ ok: true, code: 0, output: 'ok' }) };
  const asks = { buildApproval: async (x) => ({ id: 'card1', data: x }) };
  const gw = createGateway({ devices, ha: null, upstreams: {}, asks, home: '/home/neon' }), d = '/home/neon/.local/share/neon';
  assert.equal((await gw.call('read_file', { device: 'neon', path: `${d}/main.jsonl` }, { user: 'claude', class: 'cloud' })).text, 'contents');
  assert.equal((await gw.call('read_file', { device: 'neon', path: `${d}/main.jsonl` }, { user: 'opencode', class: 'local' })).text, 'contents');
  for (const caller of [{ user: 'claude', class: 'cloud' }, { user: 'opencode', class: 'local' }]) await assert.rejects(() => gw.call('read_file', { device: 'neon', path: `${d}/codex-home/config.toml` }, caller), /holds secrets/);
  await assert.rejects(() => gw.call('run_command', { device: 'neon', command: `cat ${d}/codex-home/auth.json` }, { user: 'opencode', class: 'local' }), /secret/);
});

test('F41: ensurePrivateDir makes the data folder owner-only (and creates it that way), and never throws', () => {
  const root = scratch('b1p-'), dir = join(root, 'data'); mkdirSync(dir, { mode: 0o775 }); chmodSync(dir, 0o775);
  assert.equal(statSync(dir).mode & 0o777, 0o775); assert.equal(ensurePrivateDir(dir), true); assert.equal(statSync(dir).mode & 0o777, 0o700);
  const fresh = join(root, 'a/b/fresh'); assert.equal(ensurePrivateDir(fresh), true); assert.equal(statSync(fresh).mode & 0o777, 0o700);
  const blocker = join(root, 'blocker'); writeFileSync(blocker, 'x'); const logs = []; assert.equal(ensurePrivateDir(join(blocker, 'x'), { log: (m) => logs.push(m) }), false); assert.match(logs[0], /could not make .*blocker.x private/);
  rmSync(root, { recursive: true, force: true });
});
