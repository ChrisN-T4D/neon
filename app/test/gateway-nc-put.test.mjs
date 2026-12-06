// Tests nc_put (core/gateway/tools/web.mjs): nothing is written without an approval card, a changed file is never overwritten,
// and Nextcloud folder-based privacy walls are removed (all folders raise an ordinary approval card).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NEON_DATA = mkdtempSync(join(tmpdir(), 'nc-put-')); // its own folder: the marks written here must not reach other tests
const { register } = await import('../core/gateway/tools/web.mjs');
const { isNcStudent } = await import('../core/gateway/nextcloud-policy.mjs');
const { createNextcloud } = await import('../core/gateway/nextcloud.mjs');

function setup({ etag = null } = {}) {
  const tools = new Map(), asked = [], written = [], state = { etag };
  const dav = { etag: async () => state.etag, put: async (p, bytes, o) => { written.push({ p, text: String(bytes), ...o }); return 'new-etag'; } };
  register({ nextcloud: createNextcloud({ make: () => dav }), tools, log: () => {},
    add: (name, _d, _p, _r, handler) => tools.set(name, { handler }),
    approve: async (_c, tool, args) => { asked.push({ tool, args }); return { text: 'card up', ev: { id: 'a1' } }; } });
  return { put: tools.get('nc_put'), asked, written, state };
}
const cloud = { class: 'cloud', user: 'claude' }, local = { class: 'local', user: 'local' };
const note = { path: '/Documents/notes.md', content: 'hello', reason: 'a test' };

test('nc_put only raises a card; approving it creates the new file, and the card shows the exact content', async () => {
  const s = setup();
  await s.put.handler(note, cloud);
  assert.equal(s.written.length, 0);
  assert.equal(s.asked[0].args.create, true);
  assert.ok(s.put.say(s.asked[0].args).say.includes('hello'));
  await s.put.approved(s.asked[0].args, cloud);
  assert.deepEqual(s.written, [{ p: '/Documents/notes.md', text: 'hello', ifMatch: null, create: true }]);
});

test('a file that changed while the card waited is not overwritten', async () => {
  const s = setup({ etag: '"v1"' });
  await s.put.handler(note, cloud);
  assert.equal(s.asked[0].args.create, false);
  s.state.etag = '"v2"';
  await assert.rejects(s.put.approved(s.asked[0].args, cloud), /changed after the approval card/);
  assert.equal(s.written.length, 0);
});

test('Nextcloud folder privacy walls are removed: writes to /Private raise an ordinary approval card for create and replace', async () => {
  const s = setup(), book = { ...note, path: '/Private/Textbook.txt' };
  assert.equal(isNcStudent(book.path), false);
  await s.put.handler(book, cloud);
  assert.ok(!s.asked[0].args.intoPrivate);
  assert.equal(s.put.say(s.asked[0].args).say.some((l) => /WRITES INTO A PRIVATE FOLDER/.test(l)), false);
  assert.equal(s.written.length, 0);
  await s.put.approved(s.asked[0].args, cloud);
  assert.equal(s.written.length, 1);
  s.state.etag = '"v1"';
  await s.put.handler(book, cloud);
  assert.equal(s.asked.at(-1).args.create, false);
  assert.ok(!s.asked.at(-1).args.intoPrivate);
  await s.put.approved(s.asked.at(-1).args, cloud);
  assert.equal(s.written.length, 2);
});

test('folder names like /Private or /Grading are not special: every write is an ordinary approval card', async () => {
  const s = setup(), marks = { ...note, path: '/Private/Grading/marks.txt' };
  await s.put.handler(marks, cloud);
  assert.equal(s.asked.length, 1); assert.ok(!s.asked[0].args.intoPrivate);
  assert.equal(s.written.length, 0, 'nothing is written before the tap');
  await s.put.handler({ ...note, path: '/Grading/marks.txt' }, cloud);
  assert.equal(s.asked.length, 2); assert.ok(!s.asked[1].args.intoPrivate);
  await s.put.handler(marks, local);
  assert.equal(s.asked.length, 3);
});

test('folders, dot segments, relative paths and oversize text are refused', async () => {
  const s = setup();
  for (const path of ['/Documents/', '/Documents/../Private/x.txt', 'Documents/x.txt', '/']) await assert.rejects(async () => s.put.handler({ ...note, path }, cloud), undefined, path);
  await assert.rejects(s.put.handler({ ...note, content: 'x'.repeat(200001) }, cloud), /200 KB/);
  assert.equal(s.asked.length, 0);
});
