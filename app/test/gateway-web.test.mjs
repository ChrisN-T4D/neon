import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertPublic, createWeb, isPrivateIp } from '../core/gateway/web.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createNextcloud } from '../core/gateway/nextcloud.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';

const pub = async () => [{ address: '93.184.216.34' }];
const resp = (status, headers, body) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, body: (async function* () { yield Buffer.from(body ?? ''); })(), json: async () => JSON.parse(body) });

test('private, local and lab addresses are never fetched; a public one is', async () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '192.168.1.194', '172.20.0.1', '169.254.169.254', '100.64.0.10', '::1', 'fd12::1']) assert.ok(isPrivateIp(ip), ip);
  assert.ok(!isPrivateIp('93.184.216.34') && !isPrivateIp('8.8.8.8') && !isPrivateIp('172.32.0.1'));
  for (const u of ['http://localhost:8080/x', 'http://192.168.1.112:8888/', 'http://remote1/x', 'https://nas.home/', 'http://[::1]/', 'file:///etc/passwd', 'ftp://x.com/a', 'https://user:pw@example.com/', 'not a url', 'http://100.64.0.10:8791/']) await assert.rejects(() => assertPublic(u, pub), Error, u);
  await assert.rejects(() => assertPublic('https://rebind.example.com/', async () => [{ address: '192.168.1.5' }]), /private or local/, 'a name that resolves to a private address is refused');
  assert.equal((await assertPublic('https://example.com/a', pub)).hostname, 'example.com');
});

test('fetchPage strips HTML, refuses non-text and re-checks every redirect hop', async () => {
  const pages = { 'https://example.com/a': resp(200, { 'content-type': 'text/html' }, '<html><head><title>x</title><script>evil()</script></head><body><h1>Hello</h1><p>World &amp; more</p></body></html>'),
    'https://example.com/pdf': resp(200, { 'content-type': 'application/pdf' }, '%PDF'),
    'https://example.com/hop': resp(302, { location: 'http://192.168.1.194:8791/home' }, ''), 'https://example.com/loop': resp(302, { location: '/loop' }, '') };
  const w = createWeb({ fetchImpl: async (u) => pages[String(u)] ?? resp(404, {}, ''), resolve: pub });
  const r = await w.fetchPage('https://example.com/a'); assert.match(r.body, /Hello\s+World & more/); assert.ok(!/evil|<h1>/.test(r.body));
  await assert.rejects(() => w.fetchPage('https://example.com/pdf'), /not a text page/);
  await assert.rejects(() => w.fetchPage('https://example.com/hop'), /private or local/, 'a redirect into the lab is refused');
  await assert.rejects(() => w.fetchPage('https://example.com/loop'), /too many redirects/);
});

test('web_search and web_fetch are labelled untrusted; Nextcloud is open except the folders marked student data', async () => {
  const web = createWeb({ fetchImpl: async (u) => (String(u).includes('/search?') ? resp(200, {}, JSON.stringify({ results: [{ title: 'T', url: 'https://t.example/', content: 'snippet' }] })) : resp(200, { 'content-type': 'text/plain' }, 'plain page')), resolve: pub });
  const nc = createNextcloud({ make: () => ({ list: async () => [{ name: 'a.txt', dir: false, size: 3, modified: 'now' }], get: async () => ({ bytes: new TextEncoder().encode('hello') }) }) });
  const gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks: null, home: '/home/neon', web, nextcloud: nc });
  const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };
  const s = await gw.call('web_search', { query: 'x' }, cloud); assert.match(s.text, /Untrusted/); assert.match(s.text, /1\. T\n\s+https:\/\/t\.example\//);
  assert.match((await gw.call('web_fetch', { url: 'https://example.com/p' }, cloud)).text, /Untrusted web text[\s\S]*plain page/);
  await assert.rejects(() => gw.call('web_fetch', { url: 'http://192.168.1.194/' }, cloud), /private or local/);
  // ordinary Nextcloud folders are open to cloud assistants; the marked student folders are not (they become an override card, nothing is read)
  assert.match((await gw.call('nc_ls', { path: '/Documents' }, cloud)).text, /a\.txt/); assert.equal((await gw.call('nc_cat', { path: '/Unlucky/ch1.txt' }, cloud)).text, 'hello');
  const gwA = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks: { buildApproval: async (x) => ({ id: 'c1', data: x }), checkPaused: () => null }, home: '/home/neon', nextcloud: nc });
  for (const p of ['/Private/hw1/a.txt', '/private', '/Private/x.csv', '/Documents/../Private/a.txt']) { const r = await gwA.call('nc_cat', { path: p }, cloud); assert.match(r.text, /student data.*override card/s, p); assert.equal(r.ev.data.args.args.studentOverride, true); }
  assert.match((await gw.call('nc_ls', { path: '/Documents' }, local)).text, /a\.txt/); assert.equal((await gw.call('nc_cat', { path: '/a.txt' }, local)).text, 'hello');
  await assert.rejects(() => gw.call('nc_cat', { path: '/../etc/passwd' }, local), /no \.\./);
});

test('an upstream tool with approveIf runs directly for a light and becomes an approval card for a garage door', async () => {
  const calls = [];
  const up = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { const m = JSON.parse(b); calls.push(m.params?.arguments); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'turned on' }] } })); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${up.address().port}/mcp`;
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwha-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!gw.needsApproval(a.tool)) throw Object.assign(new Error('no'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; }, say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, asks, home: '/home/neon', upstreams: { homeassistant: { url, token: 'T', tools: [{ name: 'ha_turn_on', upstream: 'intent__HassTurnOn', description: 'turn on', inputSchema: { type: 'object', properties: {} }, approveIf: 'garage|door|lock|cover' }] } } });
  const cloud = { user: 'claude', class: 'cloud' };
  assert.equal((await gw.call('ha_turn_on', { name: 'Hallway Light' }, cloud)).text, 'turned on'); assert.equal(calls.length, 1);
  const r = await gw.call('ha_turn_on', { name: 'Garage Door Controller' }, cloud); assert.ok(r.ev, 'a card was raised'); assert.match(r.text, /approval/i); assert.equal(calls.length, 1, 'nothing reached Home Assistant yet');
  assert.match(gw.describe('ha_turn_on', { name: 'Garage Door Controller' }).say[1], /door, garage or lock/);
  assert.equal(gw.needsApproval('ha_turn_on'), true); assert.equal(gw.needsApproval('run_command'), false);
  up.closeAllConnections(); up.close();
});

// 2026-11-18: the user asked for Neon to be able to delete Job Board cards. A delete cannot be undone, so every call is an approval card (approveIf '.' matches any arguments,
// like money_sync), the card names the title the assistant had to give, and nothing reaches the board until the user approves.

