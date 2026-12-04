// Tests the "Where was I" notes a project's Work pane shows (core/projects/wherewasi.mjs): parsing, which file wins, errors, and the route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../core/projects/registry.mjs';
import { createWherewasi, parseNotes, repoNameFrom, notesDirFrom } from '../core/projects/wherewasi.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const NOTES = `# class-tools

## Now
Fixing the join screen.

## Plan
<!-- wherewasi:plan -->
- [x] Read the code
- [ ] Fix the layout
  - [ ] Check it on a phone
<!-- /wherewasi:plan -->

## Log
- committed: first step

\`\`\`
## not a heading
\`\`\`
`;

test('parseNotes reads sections, tasks and nesting; the title, comments and fenced headings are not sections', () => {
  const s = parseNotes(NOTES);
  assert.deepEqual(s.map((x) => x.title), ['Now', 'Plan', 'Log']);
  assert.deepEqual(s[0].items, [{ kind: 'text', text: 'Fixing the join screen.', depth: 0 }]);
  assert.deepEqual(s[1].items.map((i) => [i.kind, i.done, i.depth, i.text]), [['task', true, 0, 'Read the code'], ['task', false, 0, 'Fix the layout'], ['task', false, 1, 'Check it on a phone']]);
  assert.deepEqual(s[2].items.map((i) => i.text), ['committed: first step', '## not a heading']);
});

test('the repo name comes from the origin remote, else the folder; the notes folder from the plugin setting', () => {
  assert.equal(repoNameFrom('git@github.com:someone/mre.git', '/home/owner/mre-custom'), 'mre');
  assert.equal(repoNameFrom('https://example.org/a/neon/', '/x/y'), 'neon');
  assert.equal(repoNameFrom('', '/home/owner/teaching'), 'teaching');
  assert.equal(repoNameFrom('https://example.org/..', '/home/owner/teaching'), 'teaching');
  assert.equal(notesDirFrom('update_check = false\nnotes_dir = "~/notes"\n'), '~/notes');
  assert.equal(notesDirFrom('# notes_dir = "~/old"\n'), null);
});

const fakes = (files, { origin = '', fail = null } = {}) => ({
  homeOf: () => '/home/owner',
  runCommand: async () => (origin ? { ok: true, output: `${origin}\n` } : { ok: false, output: 'error: No such remote' }),
  readFile: async (_d, path) => { if (fail) throw new Error(fail); if (Object.hasOwn(files, path)) return files[path]; throw new Error(`ENOENT: no such file or directory, stat '${path}'`); },
});
const registry = { get: (id) => (id === 'ct' ? { id: 'ct', home: { device: 'mainhost', path: '/home/owner/class-tools' } } : null) };

test('the first file that exists wins: .herdr, WHEREWASI.md, then the notes folder', async () => {
  const shared = '/home/owner/checklists/class-tools.md', own = '/home/owner/class-tools/.herdr/wherewasi.md';
  const read = (files, opts) => createWherewasi({ registry, devices: fakes(files, opts) })('ct');
  const none = await read({});
  assert.equal(none.file, null); assert.equal(none.notesFile, '~/checklists/class-tools.md'); assert.equal(none.error, undefined);
  assert.equal((await read({ [shared]: NOTES })).file, shared);
  assert.equal((await read({ [shared]: NOTES, [own]: NOTES })).file, own);
  const configured = await read({ '/home/owner/.config/herdr/plugins/config/trolz.wherewasi/config.toml': 'notes_dir = "~/notes"\n', '/home/owner/notes/ct-remote.md': NOTES }, { origin: 'git@example.org:x/ct-remote.git' });
  assert.equal(configured.file, '/home/owner/notes/ct-remote.md');
  assert.equal(await createWherewasi({ registry, devices: fakes({}) })('nope'), null);
});

test('a device or wall error is reported, not shown as "no notes"; secrets in the notes are masked', async () => {
  const broken = await createWherewasi({ registry, devices: fakes({}, { fail: 'mainhost is offline' }) })('ct');
  assert.equal(broken.file, null); assert.match(broken.error, /offline/);
  const masked = await createWherewasi({ registry, devices: fakes({ '/home/owner/class-tools/WHEREWASI.md': '## Notes\n- API_TOKEN=abcdefgh12345678\n' }) })('ct');
  assert.doesNotMatch(masked.sections[0].items[0].text, /abcdefgh12345678/);
});

test('the route is for the signed-in owner only', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-wherewasi-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const devices = fakes({ '/home/owner/class-tools/WHEREWASI.md': NOTES });
  const projects = createRegistry({ file: join(dir, 'projects.json'), devices });
  projects.importSeed({ v: 1, projects: [{ id: 'ct', name: 'Class Tools', home: { device: 'mainhost', path: '/home/owner/class-tools' } }] });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, op: { user: 'operator', kind: 'operator', scope: 'pipeline' } }, projects, projectNotes: createWherewasi({ registry: projects, devices }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const call = async (token) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/projects/ct/wherewasi`, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, body: await r.json() }; };
  const mine = await call('ui-1');
  assert.equal(mine.status, 200); assert.equal(mine.body.sections[1].title, 'Plan');
  assert.equal((await call('op')).status, 403);
});
