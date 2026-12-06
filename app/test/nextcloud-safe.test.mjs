import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNcStudent, isNcSafe, ncSafeProblem, ncSafePaths, markNcSafe, unmarkNcSafe, ncStudentFolders } from '../core/gateway/nextcloud-policy.mjs';
import { createNextcloud } from '../core/gateway/nextcloud.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createConnectionPerms } from '../core/gateway/connection-perms.mjs';

// A real one-page PDF (correct offsets and cross-reference table) whose only text is `words`.
const makePdf = (words) => {
  const stream = `BT /F1 18 Tf 10 50 Td (${words}) Tj ET`;
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Root 1 0 R/Size ${objs.length + 1}>>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
};

test('what can be marked', () => {
  const F = ['/School Work', '/Grading'];
  assert.equal(ncSafeProblem('/School Work/Family Therapy.pdf', F), null);
  assert.equal(ncSafeProblem('/school work/Readings', F), null);
  assert.match(ncSafeProblem('/Documents/a.pdf', F), /isn't in a folder marked as private/);
  assert.match(ncSafeProblem('/School Work', F), /is a whole private folder/);
  assert.match(ncSafeProblem('/School Work/../Grading/x', F), /give the full Nextcloud path/);
  assert.match(ncSafeProblem('', F), /give the full Nextcloud path/);
});

test('marking persists, and folder-based Nextcloud privacy walls are removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nc-safe-'));
  try {
    const file = join(dir, 'safe.json');
    const F = ['/School Work', '/Grading'];
    markNcSafe('/School Work/Marriage and Family Textbook', { why: 'the textbook', by: 'owner' }, file, F);
    const safe = ncSafePaths(file);
    assert.equal(safe.length, 1);
    assert.equal(safe[0].path, '/School Work/Marriage and Family Textbook');
    assert.equal(safe[0].why, 'the textbook');
    assert.equal(safe[0].by, 'owner');

    assert.equal(isNcSafe('/School Work/Marriage and Family Textbook/Chapter 9.txt', safe), true);
    assert.equal(isNcSafe('/School Work/Readings/a.pdf', safe), false);
    assert.equal(isNcSafe('/School Work/Marriage and Family Textbook/../../Grading/x', safe), false);
    // Folder privacy walls are removed: isNcStudent always returns false
    assert.equal(isNcStudent('/School Work/Readings/a.pdf', F, safe), false);
    assert.equal(isNcStudent('/School Work', F, safe), false);

    markNcSafe('/School Work/Marriage and Family Textbook', { why: 'again', by: 'owner' }, file, F);
    assert.equal(ncSafePaths(file).length, 1);

    assert.equal(unmarkNcSafe('/School Work/Marriage and Family Textbook', file), true);
    assert.equal(isNcSafe('/School Work/Marriage and Family Textbook/Chapter 9.txt', ncSafePaths(file)), false);
    assert.equal(unmarkNcSafe('/School Work/Marriage and Family Textbook', file), false);

    assert.throws(() => markNcSafe('/Grading', { why: 'x', by: 'y' }, file, F), (e) => e.status === 400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a PDF is read as text, a page range at a time', async () => {
  const nc = createNextcloud({ make: () => ({ list: async () => [], get: async () => ({ bytes: makePdf('Chapter 9 Experiential Models') }) }) });
  const t = await nc.cat('/School Work/book.pdf');
  assert.ok(t.startsWith('[PDF, 1 pages; pages 1-1 below]'));
  assert.ok(t.includes('Chapter 9 Experiential Models'));
});

test('Nextcloud folders are open by default and restricted only via Settings > Connections', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nc-conn-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const P = '/Private/textbooks-test/book.pdf';
  const cards = [];
  const asks = { buildApproval: async (x) => { cards.push(x); return { id: `c${cards.length}`, data: x }; }, checkPaused: () => null };
  const nc = createNextcloud({ make: () => ({ list: async () => [], get: async () => ({ bytes: new TextEncoder().encode('chapter text') }) }) });
  const perms = createConnectionPerms({ file: join(dir, 'connections.json') });
  const gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks, audit: () => {}, home: '/home/neon', nextcloud: nc, perms });
  const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };

  assert.deepEqual(ncStudentFolders(), []);
  const res = await gw.call('nc_cat', { path: P }, cloud);
  assert.equal(res.text, 'chapter text');
  assert.ok(!res.ev);

  // With no private folders configured, mark_not_student_data explains the path is already open
  await assert.rejects(gw.call('mark_not_student_data', { path: P, why: 'the course textbook' }, cloud), /already open to every assistant/);
  await assert.rejects(gw.call('mark_not_student_data', { path: '/Documents/a.pdf', why: 'x' }, cloud), /already open to every assistant/);

  // Restricting Nextcloud read in Settings > Connections blocks cloud while allowing local
  gw.setConnections([{ conn: 'nextcloud', type: 'read', who: 'local' }], 'owner');
  await assert.rejects(gw.call('nc_cat', { path: P }, cloud), /Private mode only/);
  const localRes = await gw.call('nc_cat', { path: P }, local);
  assert.equal(localRes.text, 'chapter text');
});
