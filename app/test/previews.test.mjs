// Previews that come up, and errors that say what is wrong: preview_media (core/gateway/tools/media.mjs), the wall check on pages Neon wrote
// (core/server/mockup-wall.mjs, mockups.mjs), pictures, videos and 3D models as mockups (routes/media.mjs, chat/open-tool.mjs) and the errors of
// attached servers (gateway/connections.mjs, tools/upstreams.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, get as httpGet } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { exec } from '../devices/agents/node/lib/base.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { CHUNK, looksLike, mediaName } from '../core/gateway/tools/media.mjs';
import { connectionList } from '../core/gateway/connections.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { buildOpen } from '../core/chat/open-tool.mjs';
import { setExtraRules } from '../core/policy/policy.mjs';
import { validateRules } from '../core/policy/rules-store.mjs';
import { createRegistry } from '../core/projects/registry.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { MAX_MADE_BYTES, MAX_MEDIA_BYTES, findMockup, glbProblemOf, reviewMockup } from '../core/server/mockups.mjs';
import { wallProblems } from '../core/server/mockup-wall.mjs';

const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };
const temp = (t, prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const gif = (n = 64) => Buffer.concat([Buffer.from('GIF89a'), randomBytes(n)]);
const mp4 = (n = 64) => Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), randomBytes(n)]);
const JSON_TYPE = 0x4e4f534a, BIN_TYPE = 0x004e4942;
const chunk = (type, data) => { const body = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, type === JSON_TYPE ? 0x20 : 0)]), head = Buffer.alloc(8); head.writeUInt32LE(body.length, 0); head.writeUInt32LE(type, 4); return Buffer.concat([head, body]); };
// A binary glTF 2.0 file around a description (an object, or text taken as it is), with any further chunks after it.
function glb(description = {}, ...more) {
  const text = typeof description === 'string' ? description : JSON.stringify({ asset: { version: '2.0' }, ...description });
  const body = Buffer.concat([chunk(JSON_TYPE, Buffer.from(text)), ...more]), head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([head, body]);
}

// A gateway with two "paired computers" whose node really runs the scripts, in the folder the files are in (so a file name that ran as code
// would leave a trace there). `box1` is a node, `here` is Neon's own machine, `box2` is neither.
function world(t, { permissions = {}, settingsError = null, noSettings = false, tamper = null, mockups = false } = {}) {
  const src = temp(t, 'pvsrc-'), media = join(temp(t, 'pvdata-'), 'mockup-media'), mdir = temp(t, 'pvmock-');
  const ops = [], audit = [];
  const devices = {
    known: () => ['box1', 'box2', 'here'],
    via: (d) => (d === 'box1' ? 'node' : d === 'here' ? 'local' : 'none'),
    pathInfo: (d, p) => (typeof p === 'string' && p.startsWith('/') ? { abs: posix.normalize(p), safeWrite: false } : { abs: null }),
    nodeOp: async (d, op, args) => {
      if (op === 'settings_get') {
        if (noSettings) throw Object.assign(new Error("unknown operation 'settings_get'"), { tool: true });
        return { settings: { permissions: { commands: true, readFiles: true, writeFiles: true, ...permissions } }, error: settingsError };
      }
      assert.equal(op, 'run_argv');
      ops.push({ d, args });
      const r = await exec(args.argv[0], args.argv.slice(1), { cwd: src, timeout: args.timeout, env: { PATH: process.env.PATH, ...args.env }, raw: true });
      tamper?.(args.env, ops.length);
      return r;
    },
  };
  let gw; const asks = new Asks({ dir: temp(t, 'pvasks-'), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: '/home/alex', mediaDir: media, mockupsDir: mockups ? mdir : null });
  const copy = (path, extra = {}, caller = cloud, device = 'box1') => gw.call('preview_media', { device, path, ...extra }, caller);
  const put = (name, bytes) => { const p = join(src, name); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, bytes); return p; };
  const copied = () => (existsSync(media) ? readdirSync(media).sort() : []);
  return { gw, asks, audit, ops, src, media, mdir, copy, put, copied };
}
const refused = (promise, pattern) => assert.rejects(() => promise, (e) => { assert.ok(e.tool, e.stack); assert.match(e.message, pattern); return true; });

test('preview_media copies a large file in pieces, byte for byte, and tells the assistant only its name', async (t) => {
  const w = world(t);
  const bytes = gif(2 * CHUNK + 1_000_000);
  const r = await w.copy(w.put('walk.gif', bytes));
  assert.match(r.text, /^Copied walk\.gif \(\d+ bytes\) from box1\..*open_workspace/);
  assert.ok(r.text.length < 300);
  assert.ok(readFileSync(join(w.media, 'walk.gif')).equals(bytes));
  assert.deepEqual(w.ops.map((o) => o.args.env.NEON_CHUNK), ['', '0', '1', '2']);
  assert.deepEqual(w.copied(), ['walk.gif'], 'no part file is left behind');
  const a = w.audit.at(-1); assert.equal(a.tool, 'preview_media'); assert.equal(a.tier, 'read'); assert.equal(a.outcome, 'ok'); assert.equal(a.bytes, bytes.length);
});

test('preview_media: a file name is never code, and the name it is shown under is made safe', async (t) => {
  const w = world(t);
  const odd = "My Walk $(touch pwned) `touch pwned2` it's \"ok\"; x.GIF";
  const r = await w.copy(w.put(odd, gif()));
  assert.match(r.text, /Copied my-walk-touch-pwned-touch-pwned2-it-s-ok-x\.gif /);
  assert.deepEqual(readdirSync(w.src), [odd], 'nothing in the name ran');
  assert.match((await w.copy(w.put('b.mp4', mp4()), { name: 'Turn Table.MP4' })).text, /Copied turn-table\.mp4 /);
  assert.match((await w.copy(join(w.src, 'b.mp4'), {}, cloud, 'here')).text, /Copied b\.mp4 .* from here/, 'an install without Docker reads its own disk');
});

test('preview_media refuses secrets, protected files, other kinds, renamed documents, large, empty and missing files and links that lead elsewhere', async (t) => {
  const w = world(t);
  for (const device of ['box1', 'here']) {
    await refused(w.copy(w.put('.ssh/walk.gif', gif()), {}, cloud, device), /holds secrets/);
    await refused(w.copy(w.put('.env.d/walk.gif', gif()), {}, cloud, device), /is protected and is not copied/);
  }
  assert.equal(w.ops.length, 0, 'refused before the computer was asked for anything');
  await refused(w.copy(w.put('notes.txt', 'x')), /only pictures, videos and \.glb models/);
  await refused(w.copy(w.put('logo.svg', '<svg/>')), /only pictures, videos and \.glb models/);
  for (const device of ['box1', 'here']) {
    await refused(w.copy(w.put('fake.gif', 'a private letter'), {}, cloud, device), /does not start like one/);
    const big = w.put('big.gif', gif()); truncateSync(big, MAX_MEDIA_BYTES + 1_000_000);
    await refused(w.copy(big, {}, cloud, device), /26 MB; the limit for a preview is 25 MB/);
    await refused(w.copy(w.put('empty.gif', ''), {}, cloud, device), /is empty/);
    await refused(w.copy(join(w.src, 'nothing.gif'), {}, cloud, device), device === 'box1' ? /there is no plain file/ : /could not read/);
    mkdirSync(join(w.src, 'folder.gif'), { recursive: true });
    await refused(w.copy(join(w.src, 'folder.gif'), {}, cloud, device), device === 'box1' ? /there is no plain file/ : /is not a file/);
  }
  w.put('letter.txt', 'GIF89a but still a letter'); symlinkSync(join(w.src, 'letter.txt'), join(w.src, 'sly.gif'));
  symlinkSync(join(w.src, '.ssh/walk.gif'), join(w.src, 'into-ssh.gif'));
  w.put('real.gif', gif()); symlinkSync(join(w.src, 'real.gif'), join(w.src, 'good.gif'));
  for (const device of ['box1', 'here']) {
    await refused(w.copy(join(w.src, 'sly.gif'), {}, cloud, device), /leads to .*letter\.txt, which is not a \.gif file/);
    await refused(w.copy(join(w.src, 'into-ssh.gif'), {}, cloud, device), /holds secrets/);
  }
  assert.deepEqual(w.copied(), []);
  assert.match((await w.copy(join(w.src, 'good.gif'))).text, /Copied good\.gif/);
});

test('preview_media: a path that looks like student data becomes an override card for a cloud engine, also when only the link target does', async (t) => {
  const w = world(t);
  const path = w.put('grading/walk.gif', gif());
  const r = await w.copy(path);
  assert.match(r.text, /override card/); assert.equal(r.ev.data.details.length > 0, true); assert.deepEqual(w.copied(), []); assert.equal(w.ops.length, 0);
  assert.equal(w.audit.at(-1).tier, 'student-override'); assert.equal(w.audit.at(-1).outcome, 'asked');
  await w.asks.answer(r.ev.id, { choice: 'Deny' }, 'alex');
  assert.deepEqual(w.copied(), []);
  const again = await w.copy(path);
  const done = await w.asks.answer(again.ev.id, { choice: 'Approve' }, 'alex');
  assert.match(done.followUp ?? '', /Copied walk\.gif/);
  assert.deepEqual(w.copied(), ['walk.gif']); assert.equal(w.audit.at(-1).tier, 'approved');
  assert.match((await w.copy(path, { name: 'mine' }, local)).text, /Copied mine\.gif/, 'the private model needs no card');
  symlinkSync(path, join(w.src, 'innocent.gif'));
  const linked = await w.copy(join(w.src, 'innocent.gif'));
  assert.match(linked.text, /override card/); assert.deepEqual(w.copied(), ['mine.gif', 'walk.gif']);
  await w.asks.answer(linked.ev.id, { choice: 'Deny' }, 'alex');
  assert.match((await w.copy(path, { name: 'sneak', studentOverride: true })).text, /override card/, 'an assistant cannot mark its own call approved');
});

test('preview_media marked "always ask": its walls come first, then a card; nothing is copied before the answer', async (t) => {
  const w = world(t);
  const v = validateRules({ lists: { toolAsk: ['preview_media'] } }, { home: '/home/alex' }); assert.ok(v.ok, JSON.stringify(v.errors));
  setExtraRules(v.compiled); t.after(() => setExtraRules(null));
  assert.equal(w.gw.needsApproval('preview_media'), true);
  await refused(w.copy(w.put('.ssh/walk.gif', gif())), /holds secrets/);
  const r = await w.copy(w.put('walk.gif', gif()));
  assert.match(r.text, /on a card/); assert.match(r.ev.data.question, /Copy box1:.*walk\.gif into Neon/);
  assert.match(JSON.stringify(r.ev.data), /told only its name, never what is in it/);
  assert.deepEqual(w.copied(), []); assert.equal(w.ops.length, 0);
  const done = await w.asks.answer(r.ev.id, { choice: 'Approve' }, 'alex');
  assert.match(done.followUp ?? '', /Copied walk\.gif/); assert.deepEqual(w.copied(), ['walk.gif']);
});

test('preview_media obeys a computer\'s own switches, before any card', async (t) => {
  for (const [permissions, pattern] of [[{ readFiles: false }, /turn off "Read files and list folders"/], [{ commands: false }, /turn off "Run commands"/]]) {
    const w = world(t, { permissions });
    await refused(w.copy(w.put('walk.gif', gif())), pattern);
    assert.equal(w.ops.length, 0); assert.deepEqual(w.copied(), []);
    const v = validateRules({ lists: { toolAsk: ['preview_media'] } }, { home: '/home/alex' }); setExtraRules(v.compiled);
    // had the first of these made a card, the second would be told it is waiting on one
    try { for (let i = 0; i < 2; i += 1) await refused(w.copy(join(w.src, 'walk.gif')), pattern); } finally { setExtraRules(null); }
  }
  const broken = world(t, { settingsError: 'unreadable' });
  await refused(broken.copy(broken.put('walk.gif', gif())), /settings file is broken/);
  const container = world(t, { noSettings: true });
  assert.match((await container.copy(container.put('walk.gif', gif()))).text, /Copied walk\.gif/, 'a container has no settings to ask about');
});

test('preview_media: a name already used by a mockup, an unknown device, and a file that changes underneath are refused', async (t) => {
  const w = world(t, { mockups: true });
  writeFileSync(join(w.mdir, 'walk.gif'), gif());
  await refused(w.copy(w.put('walk.gif', gif())), /there is already a walk\.gif among the mockups/);
  await refused(w.copy(join(w.src, 'walk.gif'), { name: 'other' }, cloud, 'box2'), /box2 is not a connected node/);
  await refused(w.copy(join(w.src, 'walk.gif'), { name: 'other' }, cloud, 'nosuch'), /unknown device 'nosuch'/);
  const grown = world(t, { tamper: (env) => { if (env.NEON_CHUNK === '') appendFileSync(env.NEON_MEDIA, 'more'); } });
  await refused(grown.copy(grown.put('a.gif', gif())), /did not arrive whole/);
  let secret;
  const swapped = world(t, { tamper: (env) => { if (env.NEON_CHUNK === '') { unlinkSync(env.NEON_MEDIA); symlinkSync(secret, env.NEON_MEDIA); } } });
  secret = swapped.put('elsewhere.bin', gif());
  await refused(swapped.copy(swapped.put('a.gif', gif())), /changed while it was being copied/);
  assert.deepEqual([...grown.copied(), ...swapped.copied()], []);
});

test('mediaName and looksLike', () => {
  assert.equal(mediaName('/a/Walk Cycle.GIF'), 'walk-cycle.gif');
  assert.equal(mediaName('C:\\renders\\Turn_1.mp4', '', true), 'turn-1.mp4');
  assert.equal(mediaName('/a/x.png', 'Front view.png'), 'front-view.png');
  assert.equal(mediaName('/a/x.png', '../../etc'), 'etc.png');
  assert.equal(mediaName(`/a/${'n'.repeat(90)}.webm`), `${'n'.repeat(60)}.webm`);
  for (const [p, n] of [['/a/x.html'], ['/a/x'], ['/a/.gif'], ['/a/x.gif', '***']]) assert.throws(() => mediaName(p, n), (e) => e.tool, `${p} ${n}`);
  const yes = { glb: 'glTF\x02\0\0\0', gif: 'GIF87a', png: '\x89PNG\r\n\x1a\n', jpg: '\xff\xd8\xff\xe0', jpeg: '\xff\xd8\xff\xe1', webp: 'RIFF\0\0\0\0WEBP', mp4: '\0\0\0\x20ftypmp42', webm: '\x1a\x45\xdf\xa3' };
  for (const [kind, head] of Object.entries(yes)) { assert.ok(looksLike(kind, Buffer.from(head, 'latin1')), kind); assert.ok(!looksLike(kind, Buffer.from('hello there, world')), kind); assert.ok(!looksLike(kind, Buffer.alloc(0)), kind); }
});

test('wallProblems finds what would leave a page blank', () => {
  const breaks = (html) => wallProblems(html).breaks;
  for (const [html, pattern] of [
    ['<script type="module" src="/viewer.js"></script>', /<script src="\/viewer\.js">/],
    ['<SCRIPT SRC=https://cdn.example/three.js></SCRIPT>', /<script src="https:\/\/cdn\.example\/three\.js">/],
    ['<script type="module">import * as THREE from "three";</script>', /import from "three"/],
    ["<script type=module>\n  export { a } from './a.js';</script>", /import from "\.\/a\.js"/],
    ['<script>const m = await import("./m.js")</script>', /import\("\.\/m\.js"\)/],
    ['<script>fetch("model.glb").then(go)</script>', /fetch\("model\.glb"\)/],
    ['<script>window.fetch(`/api/x`)</script>', /fetch\("\/api\/x"\)/],
    ['<script>new WebSocket("ws://box/x")</script>', /a worker or socket/],
    ['<script>x.open("GET", "data.json")</script>', /a request for "data\.json"/],
    ["<script>loader.load('robot.glb', add)</script>", /load\("robot\.glb"\)/],
    ["<script>img.src = 'tex.png'</script>", /\.src = "tex\.png"/],
    ['<img src="walk.gif">', /<img src="walk\.gif">/],
    ['<img alt=x srcset="a.png 1x">', /srcset/],
    ['<video src="data:video/mp4;base64,AAAA"></video>', /<video src="data:…">/],
    ['<video><source src="walk.mp4"></video>', /<source src="walk\.mp4">/],
    ['<iframe src="other.html"></iframe>', /<iframe/],
    ['<object data="x.swf"></object>', /<object/],
    ['<svg><use href="icons.svg#a"/></svg>', /<use href/],
  ]) assert.match(breaks(html).join(' | '), pattern, html);
});

test('wallProblems leaves a self-contained page alone', () => {
  const fine = `<!doctype html><title><img src="no.png"></title><!-- <script src="old.js"></script> -->
<style>/* url(https://example.com/a.png) */ body{background:url(data:image/png;base64,AAAA)} .a{fill:url(#g)}</style>
<script type="application/json">{"x":"<img src=a.png>"}</script><textarea><img src="a.png"></textarea>
<img src="data:image/gif;base64,R0lGOD"><img src=""><a href="https://example.com/">a link</a><iframe src="about:blank"></iframe>
<svg><use href="#a"/><image href="data:image/png;base64,AAAA"/></svg>
<script>
// fetch("commented.json")
/* loader.load('commented.glb') */
const accept = 'image/*'; const buf = atob(data); loader.parse(buf); cache.prefetch("x"); api.fetch2("y"); img.src = "data:image/png;base64,AA"; const s = "/* not a comment";
</script>`;
  assert.deepEqual(wallProblems(fine), { breaks: [], degrades: [] });
  const plainer = wallProblems('<link rel="stylesheet" href="https://fonts.example/css"><style>@import "x.css"; body{background:url(bg.jpg)}</style><div style="background:url(a.png)"></div>');
  assert.deepEqual(plainer.breaks, []);
  assert.equal(plainer.degrades.length, 4, plainer.degrades.join(' | '));
  assert.equal(wallProblems(Array.from({ length: 30 }, (_, i) => `<img src="${i}.png">`).join('')).breaks.length, 8);
});

test('wallProblems stays quick on large awkward pages', () => {
  const n = 2_000_000, fill = (s) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  for (const page of [fill('<'), fill('<a '), fill('<a b="'), `<a ${fill(' ')}`, `<script>${fill('/*')}`, `<script>${fill(' /*')}`, `<script type="module">${fill('\nimport ')}`, `<script type="module">import ${fill('a ')}`,
    `<script>${fill('.load("')}`, `<script>${fill('.src="')}`, `<style>${fill('url(')}`, `<style>${fill('@import ')}`, fill('<script>'), fill('<!--'), `<script>${fill('\n ')}`, `<script type="module">${fill(';')}`, `<script type="module">${fill('\n')}`]) {
    const started = Date.now(); wallProblems(page);
    assert.ok(Date.now() - started < 5000, `${JSON.stringify(page.slice(0, 40))} took ${Date.now() - started} ms`);
  }
});

function places(t) {
  const root = temp(t, 'pvfind-'), dirs = { webDir: join(root, 'web'), mockupsDir: join(root, 'made'), mediaDir: join(root, 'media') };
  mkdirSync(join(dirs.webDir, 'mockups'), { recursive: true }); mkdirSync(dirs.mockupsDir); mkdirSync(dirs.mediaDir);
  return { root, dirs, shipped: (f, b) => writeFileSync(join(dirs.webDir, 'mockups', f), b), made: (f, b) => writeFileSync(join(dirs.mockupsDir, f), b), media: (f, b) => writeFileSync(join(dirs.mediaDir, f), b) };
}

test('findMockup and reviewMockup: shipped wins, pictures come from either folder, and what cannot show says why', (t) => {
  const p = places(t), { dirs } = p;
  assert.match(reviewMockup(dirs, 'nope.html').why, /There is no mockup nope\.html yet.*mockups\/nope\.html/);
  assert.match(reviewMockup(dirs, 'nope.gif').why, /There is no nope\.gif yet\. Copy it from a computer with preview_media/);
  p.made('viewer.html', '<script type="module" src="/viewer.js"></script>');
  const blank = reviewMockup(dirs, 'viewer.html');
  assert.equal(blank.ok, false); assert.deepEqual(blank.breaks, ['<script src="/viewer.js">']); assert.match(blank.why, /would show up blank or broken.*preview_media/s);
  p.made('viewer.html', '<script>document.title = "ok"</script>'); utimesSync(join(dirs.mockupsDir, 'viewer.html'), new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(reviewMockup(dirs, 'viewer.html'), { ok: true, note: '' }, 'a page that was fixed is read again');
  p.shipped('tool.html', '<script src="/tool.js"></script>'); p.made('tool.html', 'stand-in');
  assert.deepEqual(reviewMockup(dirs, 'tool.html'), { ok: true, note: '' }, 'a shipped page has the wider wall');
  assert.equal(findMockup(dirs, 'tool.html').made, false);
  p.media('walk.gif', gif()); assert.equal(findMockup(dirs, 'walk.gif').path, join(dirs.mediaDir, 'walk.gif')); assert.equal(findMockup(dirs, 'walk.gif').type, 'image/gif');
  p.made('walk.gif', gif()); assert.equal(findMockup(dirs, 'walk.gif').path, join(dirs.mockupsDir, 'walk.gif'));
  p.media('page.html', 'x'); assert.equal(findMockup(dirs, 'page.html'), null, 'a page is never read from the media folder');
  p.made('huge.html', 'x'.repeat(MAX_MADE_BYTES + 1)); assert.match(reviewMockup(dirs, 'huge.html').why, /plain file under 2 MB/);
  p.made('empty.mp4', ''); assert.match(reviewMockup(dirs, 'empty.mp4').why, /not empty/);
  writeFileSync(join(p.root, 'outside.html'), 'x'); symlinkSync(join(p.root, 'outside.html'), join(dirs.mockupsDir, 'link.html'));
  assert.equal(findMockup(dirs, 'link.html'), null); assert.match(reviewMockup(dirs, 'link.html').why, /a link is refused/);
  for (const f of ['../x.html', 'a/b.gif', 'X.gif', 'x.svg', 'x.js']) assert.equal(findMockup(dirs, f), null, f);
});

async function boot(t, { webDir = null } = {}) {
  const p = places(t), dir = temp(t, 'pvsrv-');
  if (webDir) p.dirs.webDir = webDir; // the shipped web folder, for what is served out of it
  const projects = createRegistry({ file: join(dir, 'projects.json') });
  projects.importSeed({ v: 1, projects: [{ id: 'rental', name: 'Rental', home: { device: 'host', path: '/home/owner/mre-custom' } }] });
  const ENG = { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' };
  const srv = createSessionServer({ dir, projects, ...p.dirs, tokens: { ui: { user: 'owner', kind: 'ui' }, main: ENG, proj: { ...ENG, projectSession: 'proj-rental' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (tok, name, args) => (await fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.json())).result;
  const get = (path, { tok = 'ui', headers = {} } = {}) => fetch(`${base}${path}`, { redirect: 'manual', headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...headers } });
  const shown = async (session) => (await (await get(`/sessions/${session}/tail`)).json()).events?.filter((e) => e.type === 'workspace.open') ?? [];
  return { ...p, projects, call, get, shown };
}

test('open_workspace will not put up a page that would be blank, in a project or the main chat', async (t) => {
  const s = await boot(t);
  s.made('viewer.html', '<script type="module" src="/viewer.js"></script>');
  s.made('plain.html', '<link rel="stylesheet" href="x.css"><p>hi</p>');
  for (const tok of ['proj', 'main']) {
    const r = await s.call(tok, 'open_workspace', { workspace: 'mockup', name: 'viewer' });
    assert.equal(r.isError, true, tok); assert.match(r.content[0].text, /would show up blank or broken.*<script src="\/viewer\.js">/s);
    const missing = await s.call(tok, 'open_workspace', { workspace: 'mockup', name: 'walk.gif' });
    assert.equal(missing.isError, true); assert.match(missing.content[0].text, /preview_media/);
  }
  assert.equal((await s.shown('main')).length, 0); assert.equal((await s.shown('proj-rental')).length, 0); assert.deepEqual(s.projects.get('rental').mockups, []);
  const plain = await s.call('proj', 'open_workspace', { workspace: 'mockup', name: 'plain' });
  assert.equal(plain.isError, false, plain.content[0].text); assert.match(plain.content[0].text, /Note: it asks for <link rel="stylesheet" href="x\.css">/);
  s.media('walk.gif', gif());
  const ok = await s.call('proj', 'open_workspace', { workspace: 'mockup', name: 'walk.gif' });
  assert.equal(ok.isError, false, ok.content[0].text); assert.equal((await s.shown('proj-rental')).at(-1).data.link, '/mockups/walk.gif');
  assert.equal((await s.call('main', 'open_workspace', { workspace: 'mockup', name: '/mockups/walk.gif' })).isError, false);
  assert.equal((await s.shown('main')).at(-1).data.link, '/mockups/walk.gif');
  const pv = await (await s.get('/projects/rental/preview')).json();
  assert.deepEqual(pv.mockups.sort(), ['plain.html', 'walk.gif']);
});

test('a mockup listed on a project that has since become unshowable is reported as blocked in its Preview', async (t) => {
  const s = await boot(t);
  s.made('plan.html', '<p>ok</p>');
  assert.equal((await s.call('proj', 'open_workspace', { workspace: 'mockup', name: 'plan' })).isError, false);
  assert.equal((await (await s.get('/projects/rental/preview')).json()).blocked, undefined);
  s.made('plan.html', '<script src="/plan.js"></script>'); utimesSync(join(s.dirs.mockupsDir, 'plan.html'), new Date(), new Date(Date.now() + 5000));
  assert.deepEqual((await (await s.get('/projects/rental/preview')).json()).blocked, { 'plan.html': ['<script src="/plan.js">'] });
});

// fetch() will not send sec-fetch-* itself and always sends an accept header, so ask with node's own client
const askingAs = (url, headers) => new Promise((resolve, reject) => { httpGet(url, { headers: { authorization: 'Bearer ui', ...headers } }, (res) => { let body = ''; res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body })); }).on('error', reject); });

test('pictures and videos are served to the signed-in user only, with ranges, and fitted to the frame', async (t) => {
  const s = await boot(t);
  const bytes = gif(1000); s.media('walk.gif', bytes); s.media('turn.mp4', mp4(100));
  assert.equal((await s.get('/mockups/walk.gif', { tok: null })).status, 401);
  assert.equal((await s.get('/mockups/walk.gif', { tok: 'main' })).status, 403);
  const whole = await s.get('/mockups/walk.gif');
  assert.equal(whole.status, 200); assert.equal(whole.headers.get('content-type'), 'image/gif'); assert.equal(whole.headers.get('x-content-type-options'), 'nosniff');
  assert.match(whole.headers.get('content-security-policy'), /^default-src 'none'/);
  assert.ok(Buffer.from(await whole.arrayBuffer()).equals(bytes));
  for (const [range, from, to] of [['bytes=0-9', 0, 9], ['bytes=1000-', 1000, bytes.length - 1], ['bytes=-6', bytes.length - 6, bytes.length - 1], ['bytes=1000-999999', 1000, bytes.length - 1]]) {
    const r = await s.get('/mockups/walk.gif', { headers: { range } });
    assert.equal(r.status, 206, range); assert.equal(r.headers.get('content-range'), `bytes ${from}-${to}/${bytes.length}`);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(bytes.subarray(from, to + 1)), range);
  }
  const past = await s.get('/mockups/walk.gif', { headers: { range: 'bytes=5000-' } });
  assert.equal(past.status, 416); assert.equal(past.headers.get('content-range'), `bytes */${bytes.length}`); await past.arrayBuffer();
  const many = await s.get('/mockups/walk.gif', { headers: { range: 'bytes=0-1,4-5' } });
  assert.equal(many.status, 200); await many.arrayBuffer();
  const asFrame = (path) => askingAs(new URL(path, whole.url), { 'sec-fetch-dest': 'iframe' });
  const framed = await asFrame('/mockups/walk.gif');
  assert.equal(framed.status, 200); assert.match(framed.headers['content-type'], /^text\/html/); assert.match(framed.body, /<img src="walk\.gif" alt="walk\.gif">/); assert.equal(framed.headers['x-frame-options'], 'SAMEORIGIN');
  assert.match((await asFrame('/mockups/turn.mp4')).body, /<video src="turn\.mp4" controls autoplay muted loop playsinline>/);
  writeFileSync(join(s.root, 'secret.txt'), 'GIF89a secret'); symlinkSync(join(s.root, 'secret.txt'), join(s.dirs.mediaDir, 'link.gif'));
  s.media('huge.gif', gif()); truncateSync(join(s.dirs.mediaDir, 'huge.gif'), MAX_MEDIA_BYTES + 1);
  for (const f of ['link.gif', 'huge.gif', 'none.gif']) assert.equal((await s.get(`/mockups/${f}`)).status, 404, f);
});

test('open_workspace accepts picture and video names and nothing path-like', () => {
  const link = (name) => buildOpen({ workspace: 'mockup', name }, cloud, new Date());
  const text = (name) => JSON.stringify(link(name));
  assert.match(text('robot.glb'), /"\/mockups\/robot\.glb"/);
  assert.match(text('walk.gif'), /"\/mockups\/walk\.gif"/); assert.match(text('walk.mp4'), /"walk\.mp4"/);
  assert.match(text('/mockups/walk.gif'), /"\/mockups\/walk\.gif"/); assert.match(text('plan.html'), /"\/mockups\/plan\.html"/); assert.match(text('plan'), /the plan mockup/);
  for (const name of ['walk.svg', '../walk.gif', 'Walk.gif', 'a/walk.gif', 'walk.gif?x=1', '/mockups/../x', 'https://evil.example/walk.gif']) assert.throws(() => link(name), undefined, name);
});

test('connection hints are checked, and an attached server\'s error says it is not a Private-mode limit', async (t) => {
  const list = (hints) => connectionList({ servers: { shapes: { url: 'http://127.0.0.1:1/', tools: { go: {} }, hints } } });
  assert.equal(list(undefined).servers[0].cfg.hints, undefined);
  assert.match(list('x').problems.join(), /hints must be a list/);
  const some = list([{ when: 'Empty response', say: ' Open it. ' }, { when: '(', say: 'x' }, { when: '', say: 'x' }, { when: 'a', say: ' ' }, null, { when: 'b', say: 'y'.repeat(900) }]);
  assert.equal(some.servers.length, 1); assert.equal(some.problems.length, 4);
  assert.deepEqual(some.servers[0].cfg.hints.map((h) => h.say.length), [8, 600]);
  const srv = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(b).id, result: { isError: true, content: [{ type: 'text', text: 'Empty response from Blender' }] } })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const hints = [{ when: 'empty response|fetch failed', say: 'The program is probably not open on that computer.' }, { when: 'never-this', say: 'WRONG HINT' }];
  const gateway = (url) => createGateway({ devices: { known: () => [] }, ha: null, asks: null, home: '/home/alex', upstreams: { shapes: { url, hints, tools: [{ name: 'shapes_go', upstream: 'go', inputSchema: { type: 'object', properties: {} } }] } } });
  for (const [url, said] of [[`http://127.0.0.1:${srv.address().port}/`, /Empty response from Blender/], ['http://127.0.0.1:1/', /fetch failed/]]) {
    await assert.rejects(() => gateway(url).call('shapes_go', {}, cloud), (e) => {
      assert.equal(e.tool, true); assert.match(e.message, said); assert.match(e.message, /attached "shapes" server.*not a Private-mode limit/);
      assert.match(e.message, /probably not open/); assert.doesNotMatch(e.message, /WRONG HINT/); return true;
    });
  }
});

test('a .glb is shown only when everything it needs is inside the one file', () => {
  const why = (bytes) => glbProblemOf(bytes);
  assert.equal(why(glb()), null);
  assert.equal(why(glb({ buffers: [{ byteLength: 4 }], images: [{ uri: 'data:image/png;base64,AAAA' }] }, chunk(BIN_TYPE, randomBytes(4)))), null);
  assert.equal(why(glb({ nodes: [{ extras: { uri: 'https://example.com/notes' } }] })), null, 'free notes are never followed');
  assert.equal(why(glb({ extensionsUsed: ['EXT_meshopt_compression', 'KHR_texture_basisu'] })), null, 'optional, with a plain copy in the file');
  for (const uri of ['textures/skin.png', 'https://evil.example/x.png', '/sessions', '', 7]) {
    assert.match(why(glb({ images: [{ uri }] })), /points at another file or address/, String(uri));
    assert.match(why(glb({ buffers: [{ byteLength: 4, uri }] })), /self-contained \.glb/, String(uri));
  }
  assert.match(why(glb({ materials: [{ extensions: { X_any: { deep: [{ uri: 'a.bin' }] } } }] })), /points at another file/);
  for (const [ext, said] of [['KHR_draco_mesh_compression', /Draco/], ['EXT_meshopt_compression', /meshopt/], ['KHR_meshopt_compression', /meshopt/], ['KHR_texture_basisu', /KTX2/]]) assert.match(why(glb({ extensionsRequired: [ext] })), said, ext);
  assert.match(why(glb({ extensionsUsed: ['KHR_draco_mesh_compression'] })), /Draco/, 'the viewer gives up on it even when optional');
  // a loader takes the last description it finds, so a second one would be shown without having been checked
  assert.match(why(glb({}, chunk(JSON_TYPE, Buffer.from('{"images":[{"uri":"/sessions"}]}')))), /cut off or damaged/);
  assert.match(why(glb({}, chunk(BIN_TYPE, randomBytes(4)), chunk(JSON_TYPE, Buffer.from('{}')))), /cut off or damaged/);
  assert.match(why(glb({}, ...Array.from({ length: 20 }, () => chunk(BIN_TYPE, randomBytes(4))))), /cut off or damaged/);
  const whole = glb({}, chunk(BIN_TYPE, randomBytes(64)));
  assert.match(why(whole.subarray(0, whole.length - 8)), /cut off or damaged/);
  const old = Buffer.from(whole); old.writeUInt32LE(1, 4);
  const long = Buffer.from(whole); long.writeUInt32LE(0xfffffff0, 12);
  assert.match(why(old), /not a binary glTF 2\.0/); assert.match(why(long), /cut off or damaged/);
  for (const bytes of [Buffer.alloc(0), Buffer.from('glTF'), Buffer.from('a private letter, long enough to have a header')]) assert.match(why(bytes), /not a binary glTF 2\.0/);
  for (const text of ['{', '7', 'null']) assert.match(why(glb(text)), /description is damaged/, text);
});

test('preview_media copies a self-contained .glb and refuses one that is not', async (t) => {
  const w = world(t);
  for (const device of ['box1', 'here']) {
    await refused(w.copy(w.put('out.glb', glb({ images: [{ uri: 'skin.png' }] })), {}, cloud, device), /out\.glb was not copied: it points at another file/);
    await refused(w.copy(w.put('letter.glb', 'a private letter'), {}, cloud, device), /does not start like one/);
  }
  assert.deepEqual(w.copied(), []);
  const bytes = glb({}, chunk(BIN_TYPE, randomBytes(2 * CHUNK)));
  assert.match((await w.copy(w.put('Neon Robot.GLB', bytes))).text, /Copied neon-robot\.glb /);
  assert.ok(readFileSync(join(w.media, 'neon-robot.glb')).equals(bytes));
});

test('open_workspace puts up a good .glb by its name and says what is wrong with a bad one', async (t) => {
  const s = await boot(t);
  s.media('robot.glb', glb()); s.made('loose.glb', glb({ images: [{ uri: 'skin.png' }] }));
  const bad = await s.call('proj', 'open_workspace', { workspace: 'mockup', name: 'loose.glb' });
  assert.equal(bad.isError, true); assert.match(bad.content[0].text, /loose\.glb was not shown: it points at another file/);
  assert.equal((await s.shown('proj-rental')).length, 0);
  const ok = await s.call('proj', 'open_workspace', { workspace: 'mockup', name: 'robot.glb' });
  assert.equal(ok.isError, false, ok.content[0].text); assert.equal((await s.shown('proj-rental')).at(-1).data.link, '/mockups/robot.glb');
  assert.deepEqual((await (await s.get('/projects/rental/preview')).json()).mockups, ['robot.glb']);
});

test('a model opened in a frame gets Neon\'s viewer; asked for as a model it is the file, checked every time', async (t) => {
  const s = await boot(t);
  const bytes = glb({}, chunk(BIN_TYPE, randomBytes(100)));
  s.media('robot.glb', bytes); s.made('loose.glb', glb({ buffers: [{ byteLength: 4, uri: '/sessions' }] }));
  assert.equal((await s.get('/mockups/robot.glb', { tok: null })).status, 401);
  assert.equal((await s.get('/mockups/robot.glb', { tok: 'main' })).status, 403);
  const file = await s.get('/mockups/robot.glb', { headers: { accept: 'model/gltf-binary' } });
  assert.equal(file.status, 200); assert.equal(file.headers.get('content-type'), 'model/gltf-binary');
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(bytes));
  const url = new URL('/mockups/robot.glb', file.url);
  // over https or localhost the browser says where it is going; over plain http on the network it only says it takes a page
  for (const headers of [{ 'sec-fetch-dest': 'iframe' }, { 'sec-fetch-dest': 'document' }, { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }]) {
    const page = await askingAs(url, headers);
    assert.match(page.headers['content-type'], /^text\/html/, JSON.stringify(headers));
    assert.match(page.body, /<script type="module" src="\/model-viewer\.js"><\/script>/); assert.doesNotMatch(page.body, /<script(?![^>]*src=)/, 'no script is written into the page');
    const wall = page.headers['content-security-policy'];
    assert.match(wall, /^default-src 'none'; script-src 'self';/); assert.match(wall, /frame-ancestors 'self'/); assert.doesNotMatch(wall, /unsafe-eval|https?:|\*/);
  }
  assert.equal((await askingAs(url, { 'sec-fetch-dest': 'empty', accept: 'text/html' })).headers['content-type'], 'model/gltf-binary');
  const loose = await s.get('/mockups/loose.glb');
  assert.equal(loose.status, 422); assert.match((await loose.json()).error, /This model can't be shown: it points at another file/);
});

test('the model viewer\'s code is all there, to the signed-in user only', async (t) => {
  const s = await boot(t, { webDir: fileURLToPath(new URL('../web/', import.meta.url)) });
  assert.equal((await s.get('/model-viewer.js', { tok: null })).status, 401);
  assert.equal((await s.get('/model-viewer.js', { tok: 'main' })).status, 403);
  const seen = new Set(), wanted = ['/model-viewer.js'];
  while (wanted.length) { // everything the viewer imports, and what those import, can be fetched by a browser as written
    const path = wanted.pop(); if (seen.has(path)) continue; seen.add(path);
    const r = await s.get(path);
    assert.equal(r.status, 200, path); assert.match(r.headers.get('content-type'), /^text\/javascript/, path);
    for (const [, , from] of (await r.text()).matchAll(/^(?:(?:import|export)\b[^'"\n;]*?\bfrom\s*|\} from\s*|import\s*)(['"])([^'"\n]+)\1/gm)) {
      assert.match(from, /^(\/|\.\/)/, `${path} imports "${from}", which a browser cannot find`);
      wanted.push(new URL(from, `http://x${path}`).pathname);
    }
  }
  for (const path of ['/vendor/three.module.js', '/vendor/three.core.js', '/vendor/GLTFLoader.js', '/vendor/BufferGeometryUtils.js', '/vendor/SkeletonUtils.js', '/vendor/OrbitControls.js', '/vendor/RoomEnvironment.js']) assert.ok(seen.has(path), `${path} was never asked for`);
});
