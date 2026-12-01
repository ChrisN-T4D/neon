// Tests the project routes: owner reads and edits, operator key only reads, others refused.
// Covers listing, find, resolve, add, patch, and permission checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../core/projects/registry.mjs';
import { createSessionServer } from '../core/server/server.mjs';

test('project routes: owner reads and edits, the operator key only reads, others are refused', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-routes-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = createRegistry({ file: join(dir, 'projects.json'), devices: { runCommand: async () => ({ ok: true, code: 0, output: '/home/owner/mre-custom/.git' }) } });
  projects.importSeed({ v: 1, projects: [
    { id: 'rental', name: 'Rental', aliases: ['mre'], home: { device: 'mainhost', path: '/home/owner/mre-custom' }, board: ['b-rental'] },
    { id: 'class-tools', name: 'Class Tools', home: { device: 'mainhost', path: '/home/owner/class-tools' } },
    { id: 'old-shell', name: 'Old shell', status: 'archive', home: { device: 'mainhost', path: '/home/owner/old-shell' } } ] });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, op: { user: 'operator', kind: 'operator', scope: 'pipeline' }, other: { user: 'x', kind: 'engine' } }, projects });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json() }; };

  // 1. GET /projects as ui-1: status 200, body.projects has 2 items (archived left out); with ?all=1 it has 3.
  const list = await call('ui-1', 'GET', '/projects');
  assert.equal(list.status, 200);
  assert.equal(list.body.projects.length, 2);
  const listAll = await call('ui-1', 'GET', '/projects?all=1');
  assert.equal(listAll.status, 200);
  assert.equal(listAll.body.projects.length, 3);

  // 2. GET /projects/rental as ui-1: 200 and body.home.path is '/home/owner/mre-custom'. GET /projects/nope: 404.
  const rental = await call('ui-1', 'GET', '/projects/rental');
  assert.equal(rental.status, 200);
  assert.equal(rental.body.home.path, '/home/owner/mre-custom');
  const nope = await call('ui-1', 'GET', '/projects/nope');
  assert.equal(nope.status, 404);

  // 3. GET /projects/find?q=open%20the%20mre%20project as ui-1: body.best is 'rental'.
  const find = await call('ui-1', 'GET', '/projects/find?q=open%20the%20mre%20project');
  assert.equal(find.status, 200);
  assert.equal(find.body.best, 'rental');

  // 4. GET /projects/resolve?path=/home/owner/neon-jobs/job-1 as ui-1: body.project.id is 'rental' (the fake git answers with rental's .git).
  const resolve = await call('ui-1', 'GET', '/projects/resolve?path=/home/owner/neon-jobs/job-1');
  assert.equal(resolve.status, 200);
  assert.equal(resolve.body.project.id, 'rental');

  // 5. PATCH /projects/rental as ui-1 with { name: 'Rental house', id: 'hacked' }: 200, body.name is 'Rental house' and body.id is still 'rental'.
  const patch = await call('ui-1', 'PATCH', '/projects/rental', { name: 'Rental house', id: 'hacked' });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.name, 'Rental house');
  assert.equal(patch.body.id, 'rental');

  // 6. PATCH /projects/rental with { status: 'paused' }: 400.
  const badPatch = await call('ui-1', 'PATCH', '/projects/rental', { status: 'paused' });
  assert.equal(badPatch.status, 400);

  // 7. POST /projects as ui-1 with { id: 'teaching', name: 'Teaching', home: { device: 'mainhost', path: '/home/owner/teaching' } }: 201; posting it again: 400.
  const add = await call('ui-1', 'POST', '/projects', { id: 'teaching', name: 'Teaching', home: { device: 'mainhost', path: '/home/owner/teaching' } });
  assert.equal(add.status, 201);
  const dup = await call('ui-1', 'POST', '/projects', { id: 'teaching', name: 'Teaching', home: { device: 'mainhost', path: '/home/owner/teaching' } });
  assert.equal(dup.status, 400);

  // 8. The operator key 'op': GET /projects is 200; PATCH /projects/rental with { name: 'x' } is 403; POST /projects is 403.
  const opList = await call('op', 'GET', '/projects');
  assert.equal(opList.status, 200);
  const opPatch = await call('op', 'PATCH', '/projects/rental', { name: 'x' });
  assert.equal(opPatch.status, 403);
  const opPost = await call('op', 'POST', '/projects', { id: 'x', name: 'x' });
  assert.equal(opPost.status, 403);

  // 9. The 'other' token: GET /projects is 403.
  const otherList = await call('other', 'GET', '/projects');
  assert.equal(otherList.status, 403);
});

test('projects routing mode: shadow by default, the owner switches it, the operator key may only read it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-mode-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = createRegistry({ file: join(dir, 'projects.json') });
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, op: { user: 'operator', kind: 'operator', scope: 'pipeline' } }, projects, projectsModeFile: join(dir, 'projects-mode.json') });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json() }; };
  assert.equal((await call('ui-1', 'GET', '/projects/_mode')).body.mode, 'shadow');
  assert.equal((await call('op', 'GET', '/projects/_mode')).body.mode, 'shadow');
  assert.equal((await call('op', 'PUT', '/projects/_mode', { mode: 'on' })).status, 403);
  assert.equal((await call('ui-1', 'PUT', '/projects/_mode', { mode: 'sideways' })).status, 400);
  assert.equal((await call('ui-1', 'PUT', '/projects/_mode', { mode: 'off' })).body.mode, 'off');
  assert.equal((await call('ui-1', 'GET', '/projects/_mode')).body.mode, 'off');
});
