import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';

// POST /hooks/board: the Board says a card reached Review or failed; Neon's main chat gets one report turn, when it is idle.
test('the Board hook queues a report turn, waits for an idle chat, and refuses anything but its own token', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'board-hook-')); const sent = []; let running = false;
  const chat = () => ({ send: async (text, opts) => { sent.push({ text, opts }); }, tick: async () => {}, get status() { return { running }; } });
  const srv = createSessionServer({ dir, chat, tokens: { hook: { user: 'board', kind: 'agent', class: 'cloud', scope: 'board-hook' }, other: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); rmSync(dir, { recursive: true, force: true }); });
  const post = (token, body) => fetch(`http://127.0.0.1:${srv.address().port}/hooks/board`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const card = { event: 'review', title: 'Add retry to uploader', project: 'p1', message: 'moved to Review', url: 'https://board.example.test/projects/p1/tasks/1f28efd1-aaaa-bbbb-cccc-111122223333' };

  assert.equal((await post('other', card)).status, 403, 'only the Board token');
  assert.equal((await post('hook', { ...card, event: 'rm -rf' })).status, 400, 'only review or failed');
  running = true; // Neon is answering the user: the report must not interrupt, and must not be lost
  const r = await post('hook', card); assert.equal(r.status, 202); assert.equal((await r.json()).queued, true);
  assert.equal(sent.length, 0); assert.equal(existsSync(join(dir, 'board-notices.json')), true, 'kept on disk while it waits');
  assert.equal((await (await post('hook', card)).json()).duplicate, true, 'the same card and state is one report');
  running = false; await new Promise((r2) => { const i = setInterval(() => { if (sent.length) { clearInterval(i); r2(); } }, 100); setTimeout(() => { clearInterval(i); r2(); }, 8000); });
  assert.equal(sent.length, 1, 'delivered once Neon was idle'); assert.equal(sent[0].opts.user, 'board');
  assert.match(sent[0].text, /^\[Board notification\] review: card "Add retry to uploader"/); assert.match(sent[0].text, /1f28efd1-aaaa-bbbb-cccc-111122223333/); assert.doesNotMatch(sent[0].text, /board_card_events/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'board-notices.json'), 'utf8')), [], 'cleared after delivery');
});
