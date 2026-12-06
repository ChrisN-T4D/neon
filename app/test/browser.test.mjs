import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, launchChromium } from '../core/gateway/browser.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { isPrivateSite, setPrivateSites } from '../core/policy/policy.mjs';

const have = existsSync(`${homedir()}/.cache/ms-playwright/chromium_headless_shell-1248`);
test('a real headless browser: snapshot, click, type, password refusal, blocked sub-requests, lab approval', { skip: !have, timeout: 90000 }, async (t) => {
  const hits = [];
  const secret = createServer((req, res) => { hits.push(req.url); res.end('SECRET-LAB-DATA'); });          // stands in for a lab service a public page tries to reach
  await new Promise((r) => secret.listen(0, '127.0.0.1', r)); const sp = secret.address().port;
  const site = createServer((req, res) => {
    if (req.url.startsWith('/two')) { res.setHeader('content-type', 'text/html'); return res.end('<title>Two</title><p>second page</p>'); }
    res.setHeader('content-type', 'text/html');
    res.end(`<title>Home</title><h1>Hello browser</h1><a href="/two">go two</a><input name="q" placeholder="search"><input type="password" name="pw"><button onclick="document.title='clicked'">press</button><img src="http://127.0.0.1:${sp}/steal.png"><script>fetch('http://127.0.0.1:${sp}/xhr').catch(()=>{})</script>`);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r)); const port = site.address().port, base = `http://127.0.0.1:${port}`;
  // the guard treats ONLY the test site's own origin as public; everything else on loopback is private, like the real lab
  const guard = async (u) => { const x = new URL(u); if (x.host === `127.0.0.1:${port}`) return x; throw new Error('that address is private or local, not a public site'); };
  const b = createBrowser({ launch: () => launchChromium({ home: homedir() }), guard }); t.after(async () => { await b.shutdown(); site.closeAllConnections(); site.close(); secret.closeAllConnections(); secret.close(); });
  const s1 = await b.open(`${base}/`, 's1'); assert.match(s1, /Hello browser/); assert.match(s1, /\[1\] link "go two" -> .*\/two/); assert.match(s1, /input\(password\)/);
  await new Promise((r) => setTimeout(r, 500)); assert.deepEqual(hits, [], 'the page could not reach the other local service with an image or fetch');
  assert.match(await b.click('s1', 1), /second page/); assert.match(await b.back('s1'), /Hello browser/);
  assert.match(await b.type('s1', 2, 'cats'), /input\(text\)/);
  await assert.rejects(() => b.type('s1', 3, 'hunter2'), /never types passwords/);
  assert.match(await b.click('s1', 4), /Title: clicked/);
  assert.ok((await b.screenshot('s1')).length > 1000, 'a screenshot comes back as base64');
  assert.equal(await b.classifyUrl(`http://127.0.0.1:${sp}/`, 's1'), 'lab'); assert.equal(await b.classifyUrl('http://127.0.0.1:8791/', 's1'), 'refused'); assert.equal(await b.classifyUrl('file:///etc/passwd', 's1'), 'bad');
  await assert.rejects(() => b.open('http://127.0.0.1:8791/', 's2', { allowLab: true }), /never browsed/);
  assert.match(await b.open(`http://127.0.0.1:${sp}/`, 's2', { allowLab: true }), /SECRET-LAB-DATA/, 'an approved origin opens');
  await b.open(`${base}/`, 's3'); await assert.rejects(() => b.open(`${base}/`, 's4'), /at most 3/);
  assert.equal(await b.close('s3'), true);
});

test('the gateway tool: public opens directly, a lab address raises a card, the own Nextcloud site is refused for cloud when restricted, a refused address is explained', async (t) => {
  t.after(() => setPrivateSites([]));
  const opened = [];
  const fake = {
    classifyUrl: async (u) => (u.includes('lab') ? 'lab' : u.includes('8791') ? 'refused' : 'public'),
    reach: async (u) => (isPrivateSite(u) ? 'own' : u.includes('lab') ? 'lab' : 'public'),
    open: async (u, s, o) => { opened.push({ u, s, o }); return `Title: T\nURL: ${u}\n\nbody\n\nControls (use these numbers):\n[1] link "x"`; },
    close: async () => true,
  };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwbr-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (a.tool !== 'browser_open') throw Object.assign(new Error('no'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; }, say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks, home: '/home/neon', browser: fake });
  const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };
  assert.match((await gw.call('browser', { action: 'open', url: 'https://example.com/' }, cloud)).text, /Untrusted[\s\S]*Title: T/); assert.equal(opened.length, 1);
  const card = await gw.call('browser', { action: 'open', url: 'http://lab.local/x' }, cloud); assert.ok(card.ev); assert.equal(opened.length, 1, 'nothing opened before approval'); assert.match(gw.describe('browser_open', { url: 'http://lab.local/x' }).say[0], /headless browser/); asks.release('claude-code');
  const done = await gw.executeApproved('browser_open', { url: 'http://lab.local/x', session: 'a' }, cloud); assert.match(done, /allowed for session "a"/); assert.equal(opened.at(-1).o.allowLab, true);
  await assert.rejects(() => gw.call('browser', { action: 'open', url: 'http://192.168.1.20:8791/' }, cloud), /not allowed/);
  // URL-word privacy walls are removed: public URLs open directly regardless of path/host words
  for (const url of ['https://example.com/private/class1', 'http://nextcloud.example.com/']) {
    const r = await gw.call('browser', { action: 'open', url }, cloud); assert.equal(r.ev, undefined, url); assert.match(r.text, /Title: T/);
  }
  assert.equal(opened.length, 4);
  // Setting the own Nextcloud site as private via Settings > Connections blocks cloud engines while allowing local
  setPrivateSites(['nextcloud.example.com']);
  await assert.rejects(() => gw.call('browser', { action: 'open', url: 'http://nextcloud.example.com/' }, cloud), /own Nextcloud/);
  assert.equal(opened.length, 4, 'own Nextcloud did not open for cloud');
  assert.match((await gw.call('browser', { action: 'open', url: 'http://nextcloud.example.com/' }, local)).text, /Title: T/);
  assert.equal(opened.length, 5);
  assert.match((await gw.call('browser', { action: 'close' }, local)).text, /Closed/);
});
