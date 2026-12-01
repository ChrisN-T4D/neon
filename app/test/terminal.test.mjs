import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { createSessionServer } from '../core/server/server.mjs';
import { createProxy, TERMINAL_CSP } from '../core/proxy/proxy.mjs';
import { startTerminal } from '../core/proxy/terminal.mjs';

// A stand-in for ttyd on a unix socket: serves a page and accepts an "upgrade", then echoes what it receives with a prefix.
async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'term-')), sock = join(dir, 'term.sock'), seen = [];
  const ttyd = createServer((req, res) => { seen.push({ url: req.url, headers: req.headers }); res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': 'default-src none', 'set-cookie': 'x=1' }); res.end('<script>inline()</script>'); });
  ttyd.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers, upgrade: true });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: tty\r\n\r\n');
    socket.on('data', (d) => socket.write(`echo:${d}`)); socket.on('error', () => {}); socket.on('end', () => socket.end());
  });
  await new Promise((r) => ttyd.listen(sock, r));
  const proxy = createProxy({ prefix: '/term', socketPath: sock, name: 'the terminal', csp: TERMINAL_CSP });
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'tm-')), tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'a', kind: 'agent', class: 'local' } }, proxies: [proxy] });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
  return { port, seen, close: () => { srv.closeAllConnections(); srv.close(); ttyd.closeAllConnections(); ttyd.close(); } };
}
// Open a WebSocket handshake by hand; resolves with the status (and the socket when it upgrades).
const ws = (t, path, headers) => new Promise((ok) => {
  const req = request({ host: '127.0.0.1', port: t.port, path, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-protocol': 'tty', host: `127.0.0.1:${t.port}`, ...headers } });
  req.on('upgrade', (res, socket) => ok({ status: res.statusCode, socket })); req.on('response', (res) => { res.resume(); ok({ status: res.statusCode }); }); req.on('error', () => ok({ status: 0 })); req.end();
});

test('/term/ serves the terminal page with its own CSP, for the signed-in person only', async () => {
  const t = await boot();
  const r = await fetch(`http://127.0.0.1:${t.port}/term/`, { headers: { authorization: 'Bearer ui-1', cookie: 'shell_session=SECRET' } });
  assert.equal(r.status, 200); assert.equal(await r.text(), '<script>inline()</script>'); assert.equal(r.headers.get('content-security-policy'), TERMINAL_CSP); assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(t.seen[0].url, '/'); assert.equal(t.seen[0].headers.cookie, undefined, 'the shell cookie never reaches the terminal');
  assert.equal((await fetch(`http://127.0.0.1:${t.port}/term/`)).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${t.port}/term/`, { headers: { authorization: 'Bearer ag' } })).status, 403);
  assert.equal(t.seen.length, 1, 'only the signed-in request reached ttyd');
  t.close();
});

test('WebSocket: upgrades and carries data both ways for the signed-in person from our own origin', async () => {
  const t = await boot();
  const r = await ws(t, '/term/ws', { authorization: 'Bearer ui-1', origin: `http://127.0.0.1:${t.port}`, cookie: 'shell_session=SECRET' });
  assert.equal(r.status, 101);
  const got = await new Promise((ok) => { r.socket.once('data', (d) => ok(String(d))); r.socket.write('ping'); });
  assert.equal(got, 'echo:ping');
  const h = t.seen.find((s) => s.upgrade); assert.equal(h.url, '/ws', 'prefix stripped'); assert.equal(h.headers.cookie, undefined); assert.equal(h.headers.authorization, undefined); assert.equal(h.headers.origin, undefined);
  assert.equal(h.headers['sec-websocket-protocol'], 'tty', 'the handshake headers ttyd needs are kept');
  r.socket.destroy(); t.close();
});

test('WebSocket is refused for nobody, agents, other websites, and paths that are not an app', async () => {
  const t = await boot(), own = `http://127.0.0.1:${t.port}`;
  assert.equal((await ws(t, '/term/ws', { origin: own })).status, 401, 'no sign-in');
  assert.equal((await ws(t, '/term/ws', { authorization: 'Bearer ag', origin: own })).status, 403, 'an agent');
  assert.equal((await ws(t, '/term/ws', { authorization: 'Bearer ui-1', origin: 'https://evil.example' })).status, 403, 'another website (cross-site WebSocket hijacking)');
  assert.equal((await ws(t, '/term/ws', { authorization: 'Bearer ui-1' })).status, 403, 'no Origin header');
  assert.equal((await ws(t, '/home', { authorization: 'Bearer ui-1', origin: own })).status, 404, 'not an embedded app');
  assert.equal(t.seen.length, 0, 'nothing reached ttyd');
  t.close();
});

test('a stopped terminal answers 502 (HTTP and WebSocket) instead of hanging', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'term-')), proxy = createProxy({ prefix: '/term', socketPath: join(dir, 'none.sock'), name: 'the terminal' });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' } }, proxies: [proxy] });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const t = { port: srv.address().port };
  const r = await fetch(`http://127.0.0.1:${t.port}/term/`, { headers: { authorization: 'Bearer ui-1' } }); assert.equal(r.status, 502); assert.match((await r.json()).error, /terminal is not answering/);
  assert.equal((await ws(t, '/term/ws', { authorization: 'Bearer ui-1', origin: `http://127.0.0.1:${t.port}` })).status, 502);
  srv.closeAllConnections(); srv.close();
});

test('startTerminal: a private socket directory, ttyd runs tmux attach-or-create, a crash restarts it, stop ends it', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'term-')), 'term'), runs = [], logs = [];
  const spawnFn = (bin, args) => { const c = new EventEmitter(); c.kill = () => c.emit('exit', null, 'SIGTERM'); runs.push({ bin, args, c }); return c; };
  const term = startTerminal({ dir, cwd: '/home/x', spawnFn, log: (m) => logs.push(m) });
  assert.equal(statSync(dir).mode & 0o777, 0o700, 'only this user can reach the socket');
  assert.equal(term.socketPath, join(dir, 'term.sock'));
  const a = runs[0].args; assert.equal(runs[0].bin, 'ttyd'); assert.ok(a.includes('-W'), 'writable'); assert.equal(a[a.indexOf('-i') + 1], term.socketPath, 'a unix socket, not a TCP port');
  assert.deepEqual(a.slice(-5), ['tmux', 'new-session', '-A', '-s', 'coding'], 'tmux attach-or-create');
  assert.ok(!a.includes('-p') && !a.includes('-c'), 'no TCP port and no password on the command line');
  runs[0].c.emit('exit', 1, null);
  await new Promise((r) => setTimeout(r, 2200)); assert.equal(runs.length, 2, 'restarted after a crash'); assert.match(logs.join('\n'), /restarting/);
  term.stop(); assert.equal(runs.length, 2, 'stop does not restart');
});

test('Projects replaces Job Board and Coding in the menu; their pages and routes stay, and the lab-only tabs are gone', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /Finances/); assert.match(html, /data-view="write" href="#\/write">Writing</, "the Writing module tab (hidden by shell.js when the module is off)");
  assert.match(html, /data-view="projects" href="#\/projects">Projects</); assert.match(html, /id="view-projects"/); assert.match(html, /src="\/projects\.js"/);
  assert.doesNotMatch(html, /class="tab" data-view="code"/, 'the Job Board lives in each project (Notes) and behind the + menu, not in the top menu');
  assert.doesNotMatch(html, /class="tab" data-view="coding"/, 'the terminal lives in each project (Terminal pane)');
  assert.match(html, /id="view-coding"/); assert.match(html, /src="\/coding\.js"/); assert.match(html, /id="view-code"/); // old links (#/code, #/coding, the phone menu) still work
  assert.doesNotMatch(html, /Coding: the Board/);
});
