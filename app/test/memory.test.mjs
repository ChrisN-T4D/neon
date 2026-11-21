// The memory module on Neon's side: Settings > Memory routes (owner only) and the curator client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { createCurator } from '../memory/curator.mjs';

const fakeCurator = () => {
  const pending = [{ id: '20261120-101500-backups', scope: 'global', title: 'Backups run nightly', agent: 'codex', kind: 'fact' }];
  return { pending, status: async () => ({ pending: pending.length, notes: 3 }), list: async () => [...pending],
    show: async (id) => `# ${id}\n\nThey run at 2am.`, approve: async (id) => { pending.splice(0, 1); return `approved -> _global/${id}.md`; },
    reject: async (id, reason) => { pending.splice(0, 1); return `rejected (${reason})`; } };
};
async function serve(memory) {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'mem-')), tokens: { ui: { user: 'owner', kind: 'ui' }, ag: { user: 'codex', kind: 'agent', class: 'cloud' } }, memory });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (path, { method = 'GET', bearer = 'ui', body } = {}) => { const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json() }; };
  return { srv, call };
}

test('Settings > Memory: the owner reads, keeps and drops proposals and archives; agents cannot; off means 404', async () => {
  const audit = []; const cur = fakeCurator(); let archived = 0;
  const { srv, call } = await serve({ mode: 'bundled', curator: cur, lastArchive: () => null, archiveNow: async () => ({ written: ++archived }), audit: (who, op, id) => audit.push([who.user, op, id]) });
  try {
    assert.equal((await call('/settings/memory', { bearer: 'ag' })).status, 403);
    assert.equal((await call('/settings/memory/proposal/20261120-101500-backups/approve', { method: 'POST', bearer: 'ag' })).status, 403);
    const v = await call('/settings/memory'); assert.equal(v.status, 200); assert.equal(v.j.status.notes, 3); assert.equal(v.j.pending[0].title, 'Backups run nightly');
    assert.match((await call('/settings/memory/proposal/20261120-101500-backups')).j.text, /2am/);
    const k = await call('/settings/memory/proposal/20261120-101500-backups/approve', { method: 'POST' });
    assert.match(k.j.text, /approved/); assert.deepEqual(k.j.pending, []);
    assert.deepEqual(audit, [['owner', 'memory.approve', '20261120-101500-backups']]);
    assert.equal((await call('/settings/memory/archive', { method: 'POST' })).j.archive.written, 1);
  } finally { srv.close(); }
  const off = await serve(null);
  try { assert.equal((await off.call('/settings/memory')).status, 404); } finally { off.srv.close(); }
});

test('curator client: sends the curator token, refuses ids that are not proposal ids before calling, and maps errors', async () => {
  const calls = [];
  const fetchImpl = async (url, opt) => { calls.push([url, opt.headers.authorization, JSON.parse(opt.body)]); return { ok: !url.endsWith('/reject'), status: url.endsWith('/reject') ? 400 : 200, json: async () => (url.endsWith('/reject') ? { error: 'no such proposal' } : { pending: [{ id: 'x' }], text: 'ok' }) }; };
  const c = createCurator({ url: 'http://memq:8951/', token: 'cur-tok', fetchImpl });
  assert.deepEqual(await c.list(), [{ id: 'x' }]);
  assert.equal(calls[0][0], 'http://memq:8951/curator/list'); assert.equal(calls[0][1], 'Bearer cur-tok');
  for (const bad of ['../etc/passwd', 'x', '20261120-101500-Bad Name']) await assert.rejects(() => c.approve(bad), /not a proposal id/);
  assert.equal(calls.length, 1, 'bad ids never reach the vault');
  await assert.rejects(() => c.reject('20261120-101500-a', 'dup'), (e) => /no such proposal/.test(e.message) && e.status === 400);
});
