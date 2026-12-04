// Tests nc_put (core/gateway/tools/web.mjs): nothing is written without an approval card, a changed file is never overwritten, and in a student folder a
// cloud assistant can only add a file (or replace one marked "not student data"), on a card that says so; grading folders stay shut.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NEON_DATA = mkdtempSync(join(tmpdir(), 'nc-put-')); // its own folder: the marks written here must not reach other tests
const { register } = await import('../core/gateway/tools/web.mjs');
const { markNcSafe, isNcStudent } = await import('../core/gateway/nextcloud-policy.mjs');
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

test('a cloud assistant adds to a student folder only on a card that says so, and never replaces a file it cannot read', async () => {
  const s = setup(), book = { ...note, path: '/Private/Textbook.txt' };
  await s.put.handler(book, cloud);
  assert.equal(s.asked[0].args.intoPrivate, true);
  assert.ok(s.put.say(s.asked[0].args).say.some((l) => /WRITES INTO A PRIVATE FOLDER/.test(l)));
  await assert.rejects(s.put.approved({ ...book, expectedEtag: null, create: true }, cloud), /did not say so/, 'a card that never warned cannot write there');
  assert.equal(s.written.length, 0);
  await s.put.approved(s.asked[0].args, cloud);
  assert.equal(s.written.length, 1);
  s.state.etag = '"v1"';
  await assert.rejects(s.put.handler(book, cloud), /may not replace it/);
  markNcSafe(book.path, { why: 'textbook' });
  assert.equal(isNcStudent(book.path), false);
  await s.put.handler(book, cloud);
  assert.equal(s.asked.at(-1).args.create, false);
});

test('grading folders take nothing from a cloud assistant; Private mode can ask', async () => {
  const s = setup(), marks = { ...note, path: '/Private/Grading/marks.txt' };
  await assert.rejects(s.put.handler(marks, cloud), /grading folder/);
  await assert.rejects(s.put.approved({ ...marks, expectedEtag: null, create: true, intoPrivate: true }, cloud), /grading folder/);
  assert.equal(s.asked.length, 0); assert.equal(s.written.length, 0);
  await s.put.handler(marks, local);
  assert.equal(s.asked.length, 1);
});

test('folders, dot segments, relative paths and oversize text are refused', async () => {
  const s = setup();
  for (const path of ['/Documents/', '/Documents/../Private/x.txt', 'Documents/x.txt', '/']) await assert.rejects(async () => s.put.handler({ ...note, path }, cloud), undefined, path);
  await assert.rejects(s.put.handler({ ...note, content: 'x'.repeat(200001) }, cloud), /200 KB/);
  assert.equal(s.asked.length, 0);
});
