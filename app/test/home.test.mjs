import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHome, partOfDay } from '../core/home/home.mjs';
import { isStudentPath } from '../core/home/sources.mjs';

const NOW = new Date('2026-11-05T15:40:00Z'); // 9:40 am in Chicago
const ev = (type, path, at, extra = {}) => ({ id: Math.random().toString(36), at, path, type, author: 'x', ...extra });
const STUDENT_FILE = 'private/example-paper.docx';

function fixtureDir() {
  const d = mkdtempSync(join(tmpdir(), 'home-'));
  const lines = [
    ev('human_message', 'Documents/syllabus.docx', '2026-11-04T23:52:00Z', { text: 'hi' }),
    ev('note_created', 'Documents/syllabus.docx', '2026-11-04T23:55:00Z'),
    ev('question', 'Documents/syllabus.docx', '2026-11-05T01:00:00Z', { question: 'Should attendance count?' }),
    ev('grade_stage', STUDENT_FILE, '2026-11-05T02:00:00Z', { stage: 'evidence' }),
    ev('question', STUDENT_FILE, '2026-11-05T02:05:00Z', { question: 'Quote from the student: "I felt enmeshed"' }),
    ev('batch_started', 'Grading/Lens case', '2026-11-05T14:00:00Z', { batch: 'b1', of: 24 }),
    ev('batch_item_done', 'Grading/Lens case', '2026-11-05T14:10:00Z', { batch: 'b1' }),
    ev('batch_item_done', 'Grading/Lens case', '2026-11-05T14:20:00Z', { batch: 'b1' }),
    ev('tool_call', 'Documents/other.docx', '2026-11-05T14:30:00Z'),
    ev('grade_stage', 'Grading/_wb-synthetic-exp/paper.docx', '2026-11-05T14:40:00Z', { stage: 'evidence' }),
  ];
  writeFileSync(join(d, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  writeFileSync(join(d, 'folder-config.json'), JSON.stringify({ 'Grading/Lens case': { rubric_source: { name: 'Monday lens case rubric' } } }));
  return d;
}



const rpc = (routes) => async (url, init) => {
  const body = JSON.parse(init.body); const name = body.params.name; const key = name + ':' + JSON.stringify(body.params.arguments);
  const v = routes[key] ?? routes[name];
  return { ok: true, status: 200, json: async () => ({ result: { content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }], isError: false } }) };
};



test('buildHome: a failing or slow source becomes a problem, the rest still arrive; needsYou merges all kinds', async () => {
  const home = await buildHome({ now: NOW, timeoutMs: 80, sources: {
    workbench: async () => ({ whereWasI: [], questions: [{ kind: 'question', title: 'q' }], running: [], lastSpokeAt: '2026-11-04T23:52:00Z' }),
    board: async () => { throw new Error('board unreachable'); },
    memory: async () => ({ count: 5, titles: [] }),
    upcoming: () => new Promise(() => {}),
    devices: async () => [{ id: 'remote1', status: 'up' }],
  } });
  assert.deepEqual(home.problems.map((p) => p.source).sort(), ['board', 'upcoming']);
  assert.match(home.problems.find((p) => p.source === 'upcoming').error, /timed out/);
  assert.deepEqual(home.needsYou.map((n) => n.kind), ['question', 'memory']);
  assert.equal(home.greeting.partOfDay, 'morning'); assert.equal(home.greeting.gapSeconds, 56880);
  assert.equal(home.devices[0].id, 'remote1');
});

test('part of day uses Chicago time; student path rule matches the workbench', () => {
  assert.equal(partOfDay(new Date('2026-11-05T03:00:00Z')), 'evening'); // 9 pm CST the day before
  assert.equal(partOfDay(new Date('2026-11-05T19:00:00Z')), 'afternoon');
  assert.ok(isStudentPath('Grading/x/y.docx') && isStudentPath('student work/a.docx') && !isStudentPath('Documents/a.docx'));
});





test('Neon sprites are served to the signed-in user only, as cacheable PNGs; the page lists no other file', async () => {
  const { createSessionServer } = await import('../core/server/server.mjs');
  const { mkdtempSync, readFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'spr-')), webDir: new URL('../web', import.meta.url).pathname, tokens: { ui: { user: 'owner', kind: 'ui' }, ag: { user: 'a', kind: 'agent', class: 'local' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (p, tok) => fetch(base + p, { headers: tok ? { authorization: `Bearer ${tok}` } : {} });
  for (const n of ['idle', 'thinking', 'working', 'writing', 'speaking', 'listening', 'greet', 'done']) {
    const r = await get(`/neon/${n}.png`, 'ui'); assert.equal(r.status, 200, n); assert.equal(r.headers.get('content-type'), 'image/png');
    assert.match(r.headers.get('cache-control'), /max-age/); const b = Buffer.from(await r.arrayBuffer()); assert.equal(b.subarray(1, 4).toString(), 'PNG');
  }
  assert.equal((await get('/neon/idle.png')).status, 401); assert.equal((await get('/neon/idle.png', 'ag')).status, 403); assert.equal((await get('/neon/other.png', 'ui')).status, 404); // only the eight strips are listed
  assert.equal((await get('/app.js', 'ui')).headers.get('cache-control'), 'no-store');
  srv.closeAllConnections(); srv.close();
});

test('every source runs at once: slow ones add up to one wait, not a queue; each is timed and a failing one is still timed', async () => {
  const slow = (ms, v) => () => new Promise((r) => setTimeout(() => r(v), ms));
  let seen = null;
  const t0 = Date.now();
  const home = await buildHome({ now: NOW, timeoutMs: 1000, sources: { board: slow(120, { needs: [], working: [], inProgress: [] }), slots: slow(120, []), addons: slow(120, []), goals: slow(120, null), money: slow(120, null), upcoming: () => Promise.reject(new Error('boom')) }, onTimings: (ms, total) => { seen = { ms, total }; } });
  assert.ok(Date.now() - t0 < 400, `five 120 ms sources took ${Date.now() - t0} ms: they must overlap`);
  assert.ok(seen && seen.total >= 100 && seen.total < 400);
  for (const k of ['board', 'slots', 'addons', 'goals', 'money']) assert.ok(seen.ms[k] >= 100, `${k} timed`);
  assert.ok(Number.isFinite(seen.ms.upcoming), 'a failing source is timed too');
  assert.deepEqual(home.problems.map((p) => p.source), ['upcoming']);
  assert.equal(home.money, null); assert.deepEqual(home.slots, []);
});

test('a logger that throws never breaks Home', async () => {
  const home = await buildHome({ now: NOW, sources: {}, onTimings: () => { throw new Error('logger down'); } });
  assert.ok(home.generatedAt);
});
