// A project's own conversation can show things in that project's Preview pane (core/projects/previews.mjs, core/server/routes/mcp.mjs,
// web/projects.js): an outline (show_diagram) and design mockups (open_workspace, mockup only; the mockup joins the project). It never drives
// the main screens, the project comes from the engine's token, and a mockup must exist before it is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../core/projects/registry.mjs';
import { createProjectPreviews } from '../core/projects/previews.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { findMockup } from '../core/server/mockups.mjs';

const RENTAL = { id: 'rental', name: 'Rental', home: { device: 'mainhost', path: '/home/owner/mre-custom' }, mockups: ['old-plan.html'] };
const TEACH = { id: 'teaching', name: 'Teaching', home: { device: 'mainhost', path: '/home/owner/teaching' } };
const ENG = { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' };
const TREE = { title: 'Unit plan', nodes: [{ id: 'r', label: 'Stats SP27' }, { id: 'a', label: 'Week 1', parent: 'r' }, { id: 'b', label: 'Week 2', parent: 'r', note: 'quiz' }] };

async function boot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'projprev-')), mdir = mkdtempSync(join(tmpdir(), 'projprev-mock-'));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); rmSync(mdir, { recursive: true, force: true }); });
  writeFileSync(join(mdir, 'old-plan.html'), '<p>old</p>'); writeFileSync(join(mdir, 'sp27-outline.html'), '<p>outline</p>');
  const projects = createRegistry({ file: join(dir, 'projects.json') });
  projects.importSeed({ v: 1, projects: [RENTAL, TEACH] });
  const srv = createSessionServer({ dir, projects, mockupsDir: mdir, tokens: { ui: { user: 'owner', kind: 'ui' }, main: ENG, proj: { ...ENG, projectSession: 'proj-rental' }, teach: { ...ENG, projectSession: 'proj-teaching' }, doc: { ...ENG, docSession: 'doc:x' }, op: { user: 'pipeline', kind: 'agent', scope: 'pipeline' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const rpc = (tok, method, params) => fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json());
  const call = async (tok, name, args) => (await rpc(tok, 'tools/call', { name, arguments: args })).result;
  const get = async (tok, path) => { const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${tok}` } }); return { status: r.status, body: await r.json() }; };
  const shown = async (session) => (await get('ui', `/sessions/${session}/tail`)).body.events?.filter((e) => e.type === 'workspace.open' || e.type === 'diagram.set') ?? [];
  return { projects, mdir, rpc, call, get, shown };
}

test('a project conversation sees open_workspace scoped to mockup, project and chat; the main chat keeps the full tool', async (t) => {
  const s = await boot(t);
  const open = (tok) => s.rpc(tok, 'tools/list').then((r) => r.result.tools.find((x) => x.name === 'open_workspace'));
  const p = await open('proj'), m = await open('main');
  assert.deepEqual(p.inputSchema.properties.workspace.enum, ['mockup', 'project', 'chat']); assert.deepEqual(p.inputSchema.required, ['workspace']);
  assert.match(p.description, /Preview pane/); assert.match(p.description, /workspace:\/home\/neon\/workspace\/mockups\/<name>\.html/);
  assert.ok(m.inputSchema.properties.workspace.enum.includes('home')); assert.ok(m.inputSchema.properties.workspace.enum.includes('project')); assert.doesNotMatch(m.description, /Preview pane/);
  assert.ok((await s.rpc('proj', 'tools/list')).result.tools.some((x) => x.name === 'show_diagram'));
});

test('show_diagram from a project draws in its Preview: the event lands in its own session (not main), and the outline is kept for the pane', async (t) => {
  const s = await boot(t);
  const r = await s.call('proj', 'show_diagram', TREE);
  assert.equal(r.isError, false, r.content[0].text); assert.match(r.content[0].text, /3 boxes in Rental's Preview pane/);
  const ev = await s.shown('proj-rental'); assert.equal(ev.length, 1); assert.equal(ev[0].type, 'diagram.set'); assert.equal(ev[0].data.nodes.length, 3);
  assert.equal((await s.shown('main')).length, 0, 'the main chat\'s screens are not touched');
  const pv = await s.get('ui', '/projects/rental/preview');
  assert.equal(pv.status, 200); assert.equal(pv.body.diagram.title, 'Unit plan'); assert.equal(pv.body.diagram.nodes[2].note, 'quiz'); assert.equal(pv.body.show.kind, 'diagram');
  assert.equal((await s.get('ui', '/projects/teaching/preview')).body.diagram, null, 'one project\'s outline never shows in another');
  const bad = await s.call('proj', 'show_diagram', { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  assert.equal(bad.isError, true); assert.equal((await s.get('ui', '/projects/rental/preview')).body.diagram.title, 'Unit plan', 'a refused drawing keeps the last good one');
});

test('open_workspace from a project shows an existing mockup in its Preview and adds it to the project; a missing one says where to write it', async (t) => {
  const s = await boot(t);
  const missing = await s.call('teach', 'open_workspace', { workspace: 'mockup', name: 'not-written' });
  assert.equal(missing.isError, true); assert.match(missing.content[0].text, /no mockup not-written\.html yet/); assert.match(missing.content[0].text, /workspace:\/home\/neon\/workspace\/mockups\/not-written\.html/);
  assert.equal((await s.shown('proj-teaching')).length, 0); assert.deepEqual(s.projects.get('teaching').mockups, []);
  const ok = await s.call('teach', 'open_workspace', { workspace: 'mockup', name: 'sp27-outline.html' });
  assert.equal(ok.isError, false, ok.content[0].text); assert.match(ok.content[0].text, /Showing the sp27-outline mockup in Teaching's Preview pane.*added it/);
  assert.deepEqual(s.projects.get('teaching').mockups, ['sp27-outline.html']);
  const ev = await s.shown('proj-teaching'); assert.equal(ev.length, 1); assert.equal(ev[0].data.workspace, 'mockup'); assert.equal(ev[0].data.link, '/mockups/sp27-outline.html');
  assert.equal((await s.shown('main')).length, 0, 'no toast on the main screens');
  const again = await s.call('teach', 'open_workspace', { workspace: 'mockup', name: 'sp27-outline' });
  assert.doesNotMatch(again.content[0].text, /added/); assert.deepEqual(s.projects.get('teaching').mockups, ['sp27-outline.html'], 'listed once');
  const pv = (await s.get('ui', '/projects/teaching/preview')).body;
  assert.deepEqual(pv.show, { kind: 'mockup', name: 'sp27-outline.html', at: pv.show.at }); assert.deepEqual(pv.mockups, ['sp27-outline.html']);
});

test('from a project, open_workspace cannot switch the user\'s other screens; a document chat is still refused both tools; the preview is the owner\'s', async (t) => {
  const s = await boot(t);
  for (const args of [{ workspace: 'home' }, { workspace: 'web', url: 'https://example.com/' }, { workspace: 'code' }, { workspace: 'mockup', name: '../x' }, { workspace: 'mockup' }]) {
    const r = await s.call('proj', 'open_workspace', args); assert.equal(r.isError, true, JSON.stringify(args));
  }
  assert.match((await s.call('proj', 'open_workspace', { workspace: 'home' })).content[0].text, /cannot switch the user's other screens/);
  assert.equal((await s.shown('proj-rental')).length, 0); assert.equal((await s.shown('main')).length, 0);
  for (const name of ['open_workspace', 'show_diagram']) { const r = await s.call('doc', name, name === 'show_diagram' ? TREE : { workspace: 'mockup', name: 'old-plan' }); assert.equal(r.isError, true); assert.match(r.content[0].text, /document chat/); }
  assert.equal((await s.get('op', '/projects/rental/preview')).status, 403, 'the operator key can read projects, not their previews');
  assert.equal((await s.get('main', '/projects/rental/preview')).status, 403);
});

test('the main chat still opens mockups on the main screens (the toast), unchanged', async (t) => {
  const s = await boot(t);
  const r = await s.call('main', 'open_workspace', { workspace: 'mockup', name: 'old-plan' });
  assert.equal(r.isError, false); assert.equal((await s.shown('main')).length, 1); assert.equal((await s.shown('proj-rental')).length, 0);
  assert.equal((await s.get('ui', '/projects/rental/preview')).body.show, null, 'a main-chat open is not a project preview');
});

test('the preview leaves out a listed mockup whose file is gone, and a "show" that points at one', async (t) => {
  const s = await boot(t);
  writeFileSync(join(s.mdir, 'gone.html'), '<p>soon gone</p>');
  assert.equal((await s.call('proj', 'open_workspace', { workspace: 'mockup', name: 'gone' })).isError, false);
  assert.deepEqual((await s.get('ui', '/projects/rental/preview')).body.show.name, 'gone.html');
  rmSync(join(s.mdir, 'gone.html'));
  const pv = (await s.get('ui', '/projects/rental/preview')).body; assert.deepEqual(pv.mockups, ['old-plan.html']); assert.equal(pv.show, null);
  assert.deepEqual(s.projects.get('rental').mockups, ['old-plan.html', 'gone.html'], 'the list itself is not changed by reading it');
});

test('findMockup: shipped pages win, a written page must be a plain file under 2 MB, names are checked', () => {
  const web = mkdtempSync(join(tmpdir(), 'fm-web-')), m = mkdtempSync(join(tmpdir(), 'fm-mock-')), outside = join(mkdtempSync(join(tmpdir(), 'fm-out-')), 's.html');
  try {
    mkdirSync(join(web, 'mockups')); writeFileSync(join(web, 'mockups', 'a.html'), 'shipped');
    assert.deepEqual(findMockup({ webDir: web, mockupsDir: m }, 'a.html'), { path: join(web, 'mockups', 'a.html'), made: false }, 'shipped wins');
    writeFileSync(join(m, 'a.html'), 'x'); writeFileSync(outside, 'secret'); symlinkSync(outside, join(m, 'link.html')); writeFileSync(join(m, 'big.html'), 'x'.repeat(2_000_001));
    assert.deepEqual(findMockup({ mockupsDir: m }, 'a.html'), { path: join(m, 'a.html'), made: true });
    for (const no of ['link.html', 'big.html', 'nope.html', '../a.html', 'A.html', 'a.js', 'a']) assert.equal(findMockup({ mockupsDir: m }, no), null, no);
    assert.equal(findMockup({}, 'a.html'), null);
  } finally { for (const d of [web, m]) rmSync(d, { recursive: true, force: true }); }
});

test('the previews file keeps each project\'s outline and last shown thing across a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-file-')), file = join(dir, 'p.json');
  try {
    const a = createProjectPreviews({ file, now: () => 0 });
    a.setDiagram('rental', { title: 'T', nodes: [{ id: 'r', label: 'R', parent: null }] }); a.showMockup('teaching', 'x.html');
    const b = createProjectPreviews({ file });
    assert.equal(b.get('rental').diagram.title, 'T'); assert.equal(b.get('rental').show.kind, 'diagram');
    assert.deepEqual(b.get('teaching'), { diagram: null, show: { kind: 'mockup', name: 'x.html', at: '1970-01-01T00:00:00.000Z' } });
    assert.deepEqual(b.get('nope'), { diagram: null, show: null });
    a.showMockup('rental', 'y.html'); assert.equal(createProjectPreviews({ file }).get('rental').diagram.title, 'T', 'showing a mockup keeps the outline');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
