import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, launchChromium } from '../core/gateway/browser.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { looksStudentUrl, setPrivateSites } from '../core/policy/policy.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createSessionServer } from '../core/server/server.mjs';

// The Stage's Website tab is one browser shared by the user and Neon: the shell streams the `browser` tool's own session to the Stage and forwards the user's
// mouse, keys and scroll to it (gateway/browser.mjs, the /stage/browser routes in session/server.mjs, web/stage.js).

const have = existsSync(`${homedir()}/.cache/ms-playwright/chromium_headless_shell-1248`);
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 100)); } };
const stageJs = readFileSync(new URL('../web/stage.js', import.meta.url), 'utf8');

// ---- the Stage page itself (no DOM here: the source is checked, and the address rule is run on its own)
test('the Website tab is an address bar on the shared browser: back, forward, reload, live view, mouse and keys forwarded; no framing of typed addresses', () => {
  assert.match(stageJs, /const BR = '\/stage\/browser'/); assert.match(stageJs, /\/stream\?session=/); assert.match(stageJs, /call\('go'/); assert.match(stageJs, /call\('nav'/); assert.match(stageJs, /call\('input'/);
  for (const label of ['Back', 'Forward', 'Reload']) assert.match(stageJs, new RegExp(`btn\\('[^']+', '${label}'`));
  for (const ev of ['mousedown', 'mousemove', 'wheel', 'keydown', 'keyup', 'paste']) assert.match(stageJs, new RegExp(`addEventListener\\('${ev}'`), ev);
  assert.doesNotMatch(stageJs, /frames\.web\.src = ok/, 'a typed address is no longer put in an iframe');
  assert.match(stageJs, /Allow/); assert.match(stageJs, /needsApproval/); // a lab address waits for the user's click
  assert.match(stageJs, /web\?\.setActive\(webVisible\(\)\)/); // the stream stops when the tab or the Stage is not showing
  assert.doesNotMatch(stageJs, /location\.origin/);
  // what the user types into the page is sent and forgotten: it is never kept in the saved Stage state or logged in the browser
  assert.doesNotMatch(stageJs, /console\.(log|info|debug|warn|error)/);
});

test('the address bar turns "example.com" into https, a lab host into http, and refuses what is not an address', () => {
  const src = stageJs.slice(stageJs.indexOf('  const LAN ='), stageJs.indexOf('  // a design mockup'));
  const addressOf = vm.runInNewContext(`${src}; addressOf`, {});
  assert.equal(addressOf('example.com'), 'https://example.com'); assert.equal(addressOf('  https://example.com/a?b=1 '), 'https://example.com/a?b=1'); assert.equal(addressOf('http://a.com'), 'http://a.com');
  assert.equal(addressOf('localhost:3000/x'), 'http://localhost:3000/x'); assert.equal(addressOf('192.168.1.20:8181/landlord'), 'http://192.168.1.20:8181/landlord'); assert.equal(addressOf('10.0.0.5:8080'), 'http://10.0.0.5:8080');
  for (const no of ['', 'cats', 'two words.com', 'javascript:alert(1)', null]) assert.equal(addressOf(no), null, String(no));
  assert.equal(addressOf('file:///etc/passwd'), 'file:///etc/passwd'); // passed on: the shell refuses any scheme but http(s)
});

// ---- the shell's /stage/browser routes, with a fake browser
const mkFake = (over = {}) => {
  const calls = [], vp = { width: 1280, height: 900 }, st = (url = 'https://example.com/') => ({ open: true, session: 'default', since: 1, url, title: 'T', lab: [], student: false, viewport: vp });
  return { calls, sessions: () => ['default'], state: async () => st(),
    classifyUrl: async (u) => (u.startsWith('file:') ? 'bad' : u.includes(':8791') ? 'refused' : u.includes('lab.local') ? 'lab' : 'public'),
    go: async (u, s, o) => { calls.push(['go', u, s, o]); return st(u); }, history: async (s, a) => { calls.push(['nav', s, a]); return st(); },
    input: async (s, e) => { calls.push(['input', s, e]); return { ok: true }; }, close: async (s) => { calls.push(['close', s]); return true; }, watch: async () => () => {}, ...over };
};
async function withShell(stageBrowser, fn) {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'stbr-')), tokens: { ui: { user: 'owner', kind: 'ui' }, tc: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, ag: { user: 'x', kind: 'agent', class: 'local' } }, stageBrowser });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn(base); } finally { srv.closeAllConnections(); srv.close(); }
}
const ui = { authorization: 'Bearer ui' }, post = (base, op, body, headers = ui) => fetch(`${base}/stage/browser/${op}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('/stage/browser is for the signed-in person only, and same-origin only', async () => {
  const fb = mkFake(); await withShell(fb, async (base) => {
    assert.equal((await fetch(`${base}/stage/browser/state`)).status, 401);
    assert.equal((await fetch(`${base}/stage/browser/state`, { headers: { authorization: 'Bearer tc' } })).status, 403); // an assistant's tool token reaches the gateway only
    assert.equal((await fetch(`${base}/stage/browser/state`, { headers: { authorization: 'Bearer ag' } })).status, 403);
    assert.equal((await post(base, 'input', { events: [] }, { authorization: 'Bearer ag' })).status, 403);
    assert.equal((await fetch(`${base}/stage/browser/state`, { headers: { ...ui, 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await fetch(`${base}/stage/browser/stream`, { headers: { ...ui, 'sec-fetch-site': 'cross-site' } })).status, 403);
    const ok = await fetch(`${base}/stage/browser/state`, { headers: { ...ui, 'sec-fetch-site': 'same-origin' } }); assert.equal(ok.status, 200); const j = await ok.json(); assert.equal(j.open, true); assert.deepEqual(j.sessions, ['default']);
    assert.equal(fb.calls.length, 0);
  });
  await withShell(null, async (base) => { assert.equal((await fetch(`${base}/stage/browser/state`, { headers: ui })).status, 503); });
});

test('typing an address: public opens, a lab address waits for the user to allow its origin, never-browsed services and bad addresses are refused', async () => {
  const fb = mkFake(); await withShell(fb, async (base) => {
    const j = await (await post(base, 'go', { url: 'https://example.com/x', session: 'default' })).json(); assert.equal(j.open, true); assert.deepEqual(fb.calls.at(-1), ['go', 'https://example.com/x', 'default', { allowLab: false }]);
    const n = fb.calls.length, lab = await post(base, 'go', { url: 'http://lab.local:5173/app' }); assert.equal(lab.status, 200); const lj = await lab.json();
    assert.equal(lj.needsApproval, true); assert.equal(lj.origin, 'http://lab.local:5173'); assert.equal(fb.calls.length, n, 'nothing opened before the user allows it');
    assert.equal((await post(base, 'go', { url: 'http://lab.local:5173/app', allowLab: 'yes' })).status, 200); assert.equal(fb.calls.length, n, 'only a real true allows it');
    await post(base, 'go', { url: 'http://lab.local:5173/app', allowLab: true }); assert.deepEqual(fb.calls.at(-1), ['go', 'http://lab.local:5173/app', undefined, { allowLab: true }]);
    for (const [url, re] of [['http://192.168.1.20:8791/', /never browsed/], ['file:///etc/passwd', /Only http/], ['not a url', /not a web address/], ['https://u:p@example.com/', /no logins/], ['', /not a web address/]]) {
      const r = await post(base, 'go', { url }); assert.equal(r.status, 400, url); assert.match((await r.json()).error, re, url);
    }
    assert.equal(fb.calls.filter((c) => c[0] === 'go').length, 2);
  });
});

test('back, forward, reload and close are routed; the user\'s keystrokes are handed to the page and never echoed back', async () => {
  const fb = mkFake(); await withShell(fb, async (base) => {
    for (const a of ['back', 'forward', 'reload']) assert.equal((await post(base, 'nav', { action: a })).status, 200);
    assert.deepEqual(fb.calls.map((c) => c[2]), ['back', 'forward', 'reload']);
    const secret = 'hunter2-correct-horse', events = [{ t: 'k', a: 'down', k: 'h' }, { t: 't', s: secret }];
    const r = await post(base, 'input', { session: 'default', events }); const text = await r.text(); assert.equal(r.status, 200); assert.doesNotMatch(text, /hunter2/); assert.deepEqual(fb.calls.at(-1), ['input', 'default', events]);
    assert.equal((await (await post(base, 'close', {})).json()).closed, true);
    assert.equal((await post(base, 'nope', {})).status, 404); assert.equal((await fetch(`${base}/stage/browser/nav`, { headers: ui })).status, 405);
  });
  const quiet = mkFake({ history: async () => { throw Object.assign(new Error('no page is open in that session'), { status: 404 }); } });
  await withShell(quiet, async (base) => { const r = await post(base, 'nav', { action: 'back' }); assert.equal(r.status, 404); assert.match((await r.json()).error, /no page is open/); });
});

test('the live view is a multipart JPEG stream that ends with the session and stops watching when the viewer leaves', async () => {
  let viewer = null, off = 0, open = true; const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const fb = mkFake({ state: async () => ({ open, session: 'default' }), watch: async (_n, v) => { viewer = v; v.frame(jpeg); return () => { off++; }; } });
  await withShell(fb, async (base) => {
    open = false; assert.equal((await fetch(`${base}/stage/browser/stream`, { headers: ui })).status, 404); open = true;
    const r = await fetch(`${base}/stage/browser/stream?session=default`, { headers: ui }); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'multipart/x-mixed-replace; boundary=frame'); assert.equal(r.headers.get('cache-control'), 'no-store');
    const reader = r.body.getReader(); let got = Buffer.alloc(0); while (!got.includes(Buffer.from([0xff, 0xd9]))) { const { value, done } = await reader.read(); if (done) break; got = Buffer.concat([got, value]); }
    assert.match(got.toString('latin1'), /^--frame\r\ncontent-type: image\/jpeg\r\ncontent-length: 9\r\n\r\n/); assert.ok(got.includes(jpeg));
    viewer.end(); for (;;) { const { done } = await reader.read(); if (done) break; } // the session closed: the stream ends
    const again = await fetch(`${base}/stage/browser/stream`, { headers: ui }); const r2 = again.body.getReader(); await r2.read(); await r2.cancel(); await until(() => off >= 2); // the viewer left: the shell stops watching
  });
});

// ---- the gateway: the shared page may be one the user opened
test('the browser tool follows the shared page: a cloud engine may not read or act on a page the user opened that matches the private-data list; the local model may; the tool says the page is shared', async () => {
  let student = false; const log = [];
  const fake = { classifyUrl: async () => 'public', studentPage: () => student, open: async (u) => { log.push(['open', u]); student = u.includes('hop'); return `Title: T\nURL: ${u}\n\nbody\n\nControls (use these numbers):\n[1] link "x"`; },
    read: async () => { log.push(['read']); return 'Title: T\nURL: u\n\nstudent roster'; }, click: async () => { log.push(['click']); student = true; return 'Title: S\nURL: http://g/grader\n\nroster'; }, screenshot: async () => 'AAAA', close: async () => true };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'stgw-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: {} }) });
  gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks, home: '/home/neon', browser: fake, vision: async () => 'a page' });
  const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };
  assert.match(gw.list().find((t) => t.name === 'browser').description, /Stage/);
  assert.match((await gw.call('browser', { action: 'read' }, cloud)).text, /student roster/, 'an ordinary shared page is readable'); log.length = 0;
  student = true; // The user navigated the shared page to an address on their private-data list
  for (const args of [{ action: 'read' }, { action: 'click', ref: 1 }, { action: 'look' }, { action: 'scroll' }, { action: 'back' }]) await assert.rejects(() => gw.call('browser', args, cloud), /private-data|Private mode/, args.action);
  assert.deepEqual(log, [], 'nothing was done to the page');
  assert.match((await gw.call('browser', { action: 'read' }, local)).text, /student roster/, 'the private model may');
  assert.match((await gw.call('browser', { action: 'close' }, cloud)).text, /Closed/, 'closing is always allowed');
  student = false; await assert.rejects(() => gw.call('browser', { action: 'click', ref: 1 }, cloud), /private-data|Private mode/, 'a click that lands on a student page does not hand its text to a cloud engine');
  student = false; await assert.rejects(() => gw.call('browser', { action: 'open', url: 'https://example.com/hop' }, cloud), /private-data|Private mode/, 'nor does an open that ends up on one (a redirect)');
});

test('only sites configured via Settings > Connections (setPrivateSites) are flagged for the shared page', (t) => {
  t.after(() => setPrivateSites([]));
  for (const u of ['http://192.168.1.20:8080/nextcloud/x', 'https://nextcloud.example.com/', 'https://host/private/class1', 'https://example.com/', 'https://en.wikipedia.org/wiki/Grade', 'http://192.168.1.20:8181/landlord']) assert.equal(looksStudentUrl(u), false, u);
  setPrivateSites(['nextcloud.example.com', '192.168.1.20:8080']);
  for (const u of ['http://192.168.1.20:8080/nextcloud/x', 'https://nextcloud.example.com/']) assert.equal(looksStudentUrl(u), true, u);
  for (const u of ['https://host/private/class1', 'https://example.com/', 'http://192.168.1.20:8181/landlord']) assert.equal(looksStudentUrl(u), false, u);
});

// ---- the real thing: headless Chromium, a local page that refuses framing
test('real browser: a site that refuses framing loads; the user sees frames, clicks and types; Neon works on the same page and never sees what the user typed', { skip: !have, timeout: 180000 }, async (t) => {
  const log = [];
  const page = `<title>Shared</title><body style="margin:0;background:#fff">
<input name="q" placeholder="search" style="position:absolute;left:10px;top:10px;width:300px;height:40px;font-size:28px;background:#fff;color:#000" oninput="fetch('/log?q='+encodeURIComponent(this.value))">
<input type="password" name="pw" style="position:absolute;left:10px;top:70px;width:300px;height:40px;font-size:28px" oninput="fetch('/log?pw='+encodeURIComponent(this.value))">
<button style="position:absolute;left:10px;top:200px;width:200px;height:60px" onclick="document.title='clicked'">press</button><a href="/two" style="position:absolute;left:10px;top:300px">go two</a>`;
  const site = createServer((req, res) => {
    if (req.url.startsWith('/log?')) { log.push(decodeURIComponent(req.url.slice(5))); return res.end('ok'); }
    res.setHeader('x-frame-options', 'deny'); res.setHeader('content-security-policy', "frame-ancestors 'none'"); res.setHeader('content-type', 'text/html');
    res.end(req.url.startsWith('/two') ? '<title>Two</title><p>second page</p>' : req.url.startsWith('/grader') ? '<title>Roster</title><p>names</p>' : page);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r)); const port = site.address().port, base = `http://127.0.0.1:${port}`;
  const guard = async (u) => { const x = new URL(u); if (x.host === `127.0.0.1:${port}`) return x; throw new Error('that address is private or local, not a public site'); };
  let clock = 1_000_000; const b = createBrowser({ launch: () => launchChromium({ home: homedir() }), guard, now: () => clock, frameWatchMs: 600 });
  const side = await launchChromium({ home: homedir() }); // a second browser, only to read pixels out of Neon's screenshot
  t.after(async () => { await b.shutdown(); await side.close(); site.closeAllConnections(); site.close(); });
  const px = async (b64, x, y) => { const pg = await side.newPage(); try { return await pg.evaluate(async ([d, X, Y]) => { const i = new Image(); i.src = `data:image/png;base64,${d}`; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return Array.from(g.getImageData(X, Y, 1, 1).data); }, [b64, x, y]); } finally { await pg.close(); } };
  const click = (x, y) => [{ t: 'm', a: 'down', x, y, b: 'left', c: 1 }, { t: 'm', a: 'up', x, y, b: 'left', c: 1 }];
  const type = (s) => [...s].flatMap((k) => [{ t: 'k', a: 'down', k }, { t: 'k', a: 'up', k }]);

  // (1) the address bar's request: a page that sends X-Frame-Options: deny and frame-ancestors 'none' loads, because it is not framed at all
  assert.equal((await b.state('default')).open, false); await assert.rejects(() => b.history('default', 'back'), /no page is open/);
  assert.equal(await b.classifyUrl(`${base}/`, 'default'), 'public'); const st = await b.go(`${base}/`, 'default'); assert.equal(st.open, true); assert.equal(st.title, 'Shared'); assert.equal(st.url, `${base}/`); assert.equal(st.student, false);
  // The user sees it: JPEG frames come out, to every viewer, and a quiet page is still refreshed
  const frames = []; let ended = 0; const unwatch = await b.watch('default', { frame: (f) => frames.push(f), end: () => { ended++; } });
  await until(() => frames.length >= 2); assert.deepEqual([...frames[0].subarray(0, 3)], [0xff, 0xd8, 0xff], 'a JPEG');
  // (2) the user clicks and types
  await b.input('default', click(50, 230)); assert.match(await b.read('default'), /Title: clicked/, 'The user\'s click reached the page, and Neon reads the result');
  const before = await b.screenshot('default'); assert.notDeepEqual((await px(before, 20, 30)).slice(0, 3), [255, 0, 255], 'an empty search box is not hidden');
  assert.deepEqual((await px(before, 20, 90)).slice(0, 3), [255, 0, 255], 'a password field always is');
  await b.input('default', click(50, 30)); await b.input('default', type('cats')); await b.input('default', click(50, 90)); await b.input('default', type('hunter2'));
  await until(() => log.includes('q=cats') && log.includes('pw=hunter2')); // what the user typed arrived at the page
  // Neon, on the same page: sees the title the user changed, but not one character they typed, in text or in a picture
  const snap = await b.read('default'); assert.match(snap, /Title: clicked/); assert.match(snap, /input\(text\) "search"/); assert.match(snap, /input\(password\)/); assert.doesNotMatch(snap, /cats|hunter2/);
  const after = await b.screenshot('default'); assert.deepEqual((await px(after, 20, 30)).slice(0, 3), [255, 0, 255], 'the box the user typed into is painted over'); assert.deepEqual((await px(after, 20, 90)).slice(0, 3), [255, 0, 255]);
  await assert.rejects(() => b.type('default', 2, 'x'), /never types passwords/); // and Neon still cannot type one
  // (3) Neon drives the same page with the tool's calls; the user's view (state and stream) follows
  const n = frames.length; assert.match(await b.click('default', 4), /second page/); assert.equal((await b.state('default')).title, 'Two'); await until(() => frames.length > n);
  assert.equal((await b.history('default', 'back')).url, `${base}/`); assert.equal((await b.history('default', 'forward')).url, `${base}/two`); assert.equal((await b.history('default', 'reload')).title, 'Two');
  await b.input('default', [{ t: 'r', w: 700, h: 500 }, { t: 'w', x: 10, y: 10, dy: 100 }, { t: 'k', a: 'down', k: 'Not A Key' }, { t: 'zz' }, null, { t: 'm', a: 'down', x: 'NaN', y: 1e9 }, { t: 'm', a: 'up', x: 'NaN', y: 1e9 }]);
  assert.deepEqual((await b.state('default')).viewport, { width: 700, height: 500 }); assert.equal((await b.state('default')).open, true, 'junk input is ignored, never fatal');
  // a private site (Settings > Connections): flagged for the gateway
  t.after(() => setPrivateSites([]));
  setPrivateSites([`127.0.0.1:${port}`]);
  await b.go(`${base}/nextcloud/roster`, 'default'); assert.equal(b.studentPage('default'), true); assert.equal((await b.state('default')).student, true);
  setPrivateSites([]);
  await b.go(`${base}/two`, 'default'); assert.equal(b.studentPage('default'), false);
  // lab addresses keep their rule: not reachable until the user allows the origin, never for the shell itself
  assert.equal(await b.classifyUrl('http://127.0.0.1:9/', 'default'), 'lab'); assert.equal(await b.classifyUrl('http://127.0.0.1:8791/', 'default'), 'refused'); await assert.rejects(() => b.go('http://127.0.0.1:8791/', 'default', { allowLab: true }), /never browsed/);
  // idle sessions close as before: looking and streaming do not keep one alive, an action does
  const since = (await b.state('default')).since; clock += 14 * 60 * 1000; await b.state('default'); await b.watch('default', { frame() {}, end() {} }).then((off) => off()); clock += 2 * 60 * 1000; await b.sweep();
  assert.deepEqual(b.sessions(), [], 'closed after 15 idle minutes'); assert.ok(ended >= 1, 'the viewer was told'); assert.equal((await b.state('default')).open, false); unwatch();
  clock += 1; await b.go(`${base}/`, 'default'); assert.notEqual((await b.state('default')).since, since, 'a new session is told apart from the old one');
  clock += 14 * 60 * 1000; await b.input('default', click(5, 5)); clock += 2 * 60 * 1000; await b.sweep(); assert.deepEqual(b.sessions(), ['default'], 'The user acting keeps it alive');
});
