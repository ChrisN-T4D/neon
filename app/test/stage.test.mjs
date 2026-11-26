import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { buildDiagram, MAX_NODES } from '../core/chat/diagram-tool.mjs';
import { buildOpen, parseWebUrl, parseMockupName } from '../core/chat/open-tool.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const ajv = new Ajv2020({ allErrors: true, strict: false }); addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(new URL('../../contract/events.schema.json', import.meta.url), 'utf8')));
const claude = { user: 'claude', class: 'cloud' };
const tree = [{ id: 'r', label: 'Home page' }, { id: 'a', label: 'Layout', parent: 'r' }, { id: 'b', label: 'Color', parent: 'r', note: 'mood glow' }, { id: 'a1', label: 'Zones', parent: 'a' }];

test('a diagram becomes a valid diagram.set event with a tidy tree', () => {
  const ev = buildDiagram({ title: ' Ideas ', nodes: tree }, claude);
  assert.ok(validate(ev), JSON.stringify(validate.errors)); assert.equal(ev.type, 'diagram.set'); assert.equal(ev.data.title, 'Ideas');
  assert.deepEqual(ev.data.nodes.map((n) => [n.id, n.parent]), [['r', null], ['a', 'r'], ['b', 'r'], ['a1', 'a']]); assert.equal(ev.data.nodes[2].note, 'mood glow');
});

test('diagram input is checked: one root, known parents, no loops, no duplicates, size and depth limits, clean labels', () => {
  const bad = (nodes, re) => assert.throws(() => buildDiagram({ nodes }, claude), re);
  bad([], /non-empty/); bad(undefined, /non-empty/);
  bad([{ id: 'a', label: 'x' }, { id: 'b', label: 'y' }], /exactly one root/); bad([{ id: 'a', label: 'x', parent: 'b' }, { id: 'b', label: 'y', parent: 'a' }], /exactly one root/);
  bad([{ id: 'r', label: 'x' }, { id: 'a', label: 'y', parent: 'zzz' }], /unknown parent/);
  bad([{ id: 'r', label: 'x' }, { id: 'r', label: 'y', parent: 'r' }], /duplicate/);
  bad([{ id: 'r', label: 'x' }, { id: 'a b', label: 'y', parent: 'r' }], /bad node id/); bad([{ id: 'r', label: '  ' }], /needs a label/);
  bad([{ id: 'r', label: 'x' }, { id: 'a', label: 'y', parent: 'b' }, { id: 'b', label: 'z', parent: 'a' }], /loop|unknown|too deep/);
  const deep = Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, label: 'x', ...(i ? { parent: `n${i - 1}` } : {}) })); bad(deep, /too deep/);
  const many = Array.from({ length: MAX_NODES + 1 }, (_, i) => ({ id: `n${i}`, label: 'x', ...(i ? { parent: 'n0' } : {}) })); bad(many, /at most/);
  const ev = buildDiagram({ nodes: [{ id: 'r', label: `a\u0000b\n${'z'.repeat(200)}` }] }, claude); assert.ok(ev.data.nodes[0].label.length <= 80); assert.doesNotMatch(ev.data.nodes[0].label, /[\u0000-\u001f]/);
});

test('open_workspace can show a web page beside the chat: https anywhere, http only on the local network, never with credentials', () => {
  const ev = buildOpen({ workspace: 'web', url: 'https://example.com/docs?q=1' }, claude);
  assert.ok(validate(ev), JSON.stringify(validate.errors)); assert.equal(ev.data.workspace, 'web'); assert.equal(ev.data.label, 'example.com'); assert.equal(ev.data.link, 'https://example.com/docs?q=1');
  for (const ok of ['http://192.168.1.20:8181/app', 'http://localhost:3000/', 'http://10.0.0.5/', 'https://board.example.com/']) assert.ok(parseWebUrl(ok), ok);
  for (const no of ['http://example.com/', 'ftp://192.168.1.1/', 'javascript:alert(1)', 'https://user:pw@example.com/', 'not a url', 'https://a.com/' + 'x'.repeat(600), 'file:///etc/passwd', 'https://exa mple.com'])
    assert.throws(() => parseWebUrl(no), /valid URL|only https|user name/, no);
  assert.throws(() => buildOpen({ workspace: 'web' }, claude), /needs a url/); assert.throws(() => buildOpen({ workspace: 'home', url: 'https://a.com' }, claude), /only applies to web/);
});




test('end to end: show_diagram over MCP publishes to the chat stream; a bad tree is an error the model can read; the page and CSP allow the Stage', async () => {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'stage-')), webDir: new URL('../web', import.meta.url).pathname, tokens: { ui: { user: 'owner', kind: 'ui' }, tc: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const rpc = (name, args) => fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: 'Bearer tc', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.json());
    const ok = await rpc('show_diagram', { title: 'T', nodes: tree }); assert.equal(ok.result.isError, false); assert.match(ok.result.content[0].text, /4 nodes/);
    const bad = await rpc('show_diagram', { nodes: [{ id: 'a', label: 'x' }, { id: 'b', label: 'y' }] }); assert.equal(bad.result.isError, true); assert.match(bad.result.content[0].text, /exactly one root/);
    const web = await rpc('open_workspace', { workspace: 'web', url: 'https://example.com/' }); assert.equal(web.result.isError, false);
    const ev = (await fetch(`${base}/sessions/main/tail`, { headers: { authorization: 'Bearer ui' } }).then((r) => r.json())).events;
    assert.deepEqual(ev.map((e) => e.type), ['diagram.set', 'workspace.open']);
    const page = await fetch(`${base}/stage.js`, { headers: { authorization: 'Bearer ui' } }); assert.equal(page.status, 200); assert.match(page.headers.get('content-type'), /javascript/);
    assert.match(page.headers.get('content-security-policy'), /frame-src [^;]*https:/); assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await fetch(`${base}/stage.js`)).status, 401);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('open_workspace can show a design mockup in the Stage: a relative /mockups/ link, validated name, event matches the schema', () => {
  for (const name of ['avatar', 'avatar.html', '/mockups/avatar.html', 'mockups/avatar']) {
    const ev = buildOpen({ workspace: 'mockup', name, reason: 'new look' }, claude);
    assert.ok(validate(ev), JSON.stringify(validate.errors)); assert.deepEqual(ev.data, { workspace: 'mockup', link: '/mockups/avatar.html', label: 'the avatar mockup', reason: 'new look' });
  }
  assert.equal(parseMockupName('two-words-1'), 'two-words-1');
  for (const no of ['', '../secret', 'a/b', 'Avatar', 'a b', 'x.js', 'avatar.html?x=1', 'https://evil.example/avatar', 'x'.repeat(61)])
    assert.throws(() => buildOpen({ workspace: 'mockup', name: no }, claude), /mockup name/, JSON.stringify(no));
  assert.throws(() => buildOpen({ workspace: 'mockup' }, claude), /needs a name/);
  assert.throws(() => buildOpen({ workspace: 'mockup', name: 'avatar', url: 'https://a.com' }, claude), /only applies to web/);
  assert.throws(() => buildOpen({ workspace: 'web', url: 'https://a.com', name: 'avatar' }, claude), /only applies to mockup/);
  assert.equal(buildOpen({ workspace: 'web', url: 'https://example.com/' }, claude).data.workspace, 'web'); // the generic web workspace is unchanged
});

test('the shell serves /mockups/<name>.html to the signed-in user only, framable by itself; the Stage, toast and router know the mockup tab', async () => {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'mock-')), webDir: new URL('../web', import.meta.url).pathname, tokens: { ui: { user: 'owner', kind: 'ui' }, tc: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`, ui = { headers: { authorization: 'Bearer ui' } };
  try {
    const r = await fetch(`${base}/mockups/avatar.html`, ui); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/);
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN'); const csp = r.headers.get('content-security-policy');
    assert.match(csp, /style-src 'self' 'unsafe-inline'/); assert.match(csp, /frame-ancestors 'self'/); assert.match(csp, /script-src 'self'/);
    assert.match(await r.text(), /<style>/);
    assert.equal((await fetch(`${base}/mockups/avatar.html`)).status, 401); // not signed in
    assert.equal((await fetch(`${base}/mockups/avatar.html`, { headers: { authorization: 'Bearer tc' } })).status, 403); // assistants cannot read it
    assert.equal((await fetch(`${base}/mockups/nope.html`, ui)).status, 404);
    for (const p of ['/mockups/avatar.html/x', '/mockups/Avatar.html', '/mockups/a.js']) assert.notEqual((await fetch(`${base}${p}`, ui)).status, 200, p);
    const idx = await fetch(`${base}/index.html`, ui); assert.equal(idx.headers.get('x-frame-options'), 'DENY'); assert.doesNotMatch(idx.headers.get('content-security-policy'), /unsafe-inline/); // inline styles only on mockups
    assert.match(await idx.text(), /id="view-mockup"/);
    const stage = await fetch(`${base}/stage.js`, ui).then((x) => x.text()); assert.match(stage, /\['mockup', 'Mockups'\]/); assert.match(stage, /UI\.cad \? \[\['cad', 'CAD'\]\]/, 'the CAD tab shows only when the CAD module is on'); assert.doesNotMatch(stage, /location\.origin/);
    const toast = await fetch(`${base}/toast.js`, ui).then((x) => x.text()); assert.match(toast, /tab: 'mockup'/); assert.match(toast, /#\/mockup\?name=/);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('a mockup Neon wrote into the workspace is served to the signed-in user only, behind a stricter wall; shipped mockups win, symlinks and big files are refused', async () => {
  const mdir = mkdtempSync(join(tmpdir(), 'mockups-')), outside = join(mkdtempSync(join(tmpdir(), 'outside-')), 'secret.html');
  writeFileSync(join(mdir, 'rm-timeline.html'), '<!doctype html><title>t</title><style>td{color:red}</style><table><tr><td>Week 1</td></tr></table>');
  writeFileSync(join(mdir, 'avatar.html'), '<p>IMPOSTOR</p>'); writeFileSync(outside, 'SECRET'); symlinkSync(outside, join(mdir, 'link.html')); writeFileSync(join(mdir, 'big.html'), 'x'.repeat(2_000_001));
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'mock-')), webDir: new URL('../web', import.meta.url).pathname, mockupsDir: mdir, tokens: { ui: { user: 'owner', kind: 'ui' }, tc: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`, ui = { headers: { authorization: 'Bearer ui' } };
  try {
    const r = await fetch(`${base}/mockups/rm-timeline.html`, ui); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/); assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
    const csp = r.headers.get('content-security-policy'); assert.match(csp, /^default-src 'none'/); assert.match(csp, /style-src 'unsafe-inline'/); assert.match(csp, /script-src 'unsafe-inline'/); assert.match(csp, /sandbox allow-scripts;/); assert.match(csp, /form-action 'none'/); assert.match(csp, /frame-ancestors 'self'/);
    assert.doesNotMatch(csp, /allow-same-origin|allow-forms|allow-popups|allow-top-navigation|connect-src|frame-src|script-src 'self'|'self' blob:/, "its own scripts run in an empty origin: no network, no forms, no frames, no popups, never Neon's origin"); assert.match(await r.text(), /Week 1/);
    assert.equal((await fetch(`${base}/mockups/rm-timeline.html`)).status, 401); assert.equal((await fetch(`${base}/mockups/rm-timeline.html`, { headers: { authorization: 'Bearer tc' } })).status, 403);
    const av = await fetch(`${base}/mockups/avatar.html`, ui); assert.doesNotMatch(await av.text(), /IMPOSTOR/); assert.match(av.headers.get('content-security-policy'), /script-src 'self'/, 'the shipped avatar keeps its own policy');
    assert.equal((await fetch(`${base}/mockups/link.html`, ui)).status, 404, 'a symlink is not followed'); assert.equal((await fetch(`${base}/mockups/big.html`, ui)).status, 404);
    for (const p of ['/mockups/Rm-Timeline.html', '/mockups/rm-timeline.js', '/mockups/..%2Fsecret.html', '/mockups/rm-timeline.html/x']) assert.notEqual((await fetch(`${base}${p}`, ui)).status, 200, p);
  } finally { srv.closeAllConnections(); srv.close(); }
});
