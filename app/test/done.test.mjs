import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doneSource, summarizeDone } from '../core/home/done.mjs';
import { buildHome } from '../core/home/home.mjs';

const NOW = new Date('2026-11-16T20:00:00Z'); // 2 pm in Chicago
const h = (hoursAgo) => new Date(NOW.getTime() - hoursAgo * 3600e3).toISOString();
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const STUDENT = 'private/report.docx'; // grading records are no longer read in this build

function fixture() {
  const d = mkdtempSync(join(tmpdir(), 'done-'));
  writeFileSync(join(d, 'audit.jsonl'), jl([
    { at: h(60 * 24), actor: 'owner', op: 'todo.complete', target: 'todo.personal:old' }, // outside the 7-day window
    { at: h(30), actor: 'owner', op: 'todo.complete', target: 'todo.personal:a' }, // yesterday: in the week, not in the 24 hours
    { at: h(2), actor: 'owner', op: 'todo.complete', target: 'todo.personal:b' },
    { at: h(3), actor: 'owner', op: 'memory.approve', target: '20261116-1-x' },
    { at: h(3), actor: 'owner', op: 'memory.reject', target: '20261116-2-y' },
    { at: h(5), caller: 'claude/cloud', tool: 'board_move_card', outcome: 'ok', summary: JSON.stringify({ card: 'aaaaaa11-0000', column: 'done' }) },
    { at: h(4), caller: 'claude/cloud', tool: 'board_move_card', outcome: 'ok', summary: JSON.stringify({ card: 'aaaaaa11-0000', column: 'done' }) }, // same card twice is one card
    { at: h(6), caller: 'claude/cloud', tool: 'board_move_card', outcome: 'ok', summary: JSON.stringify({ card: 'bbbbbb22-0000', column: 'review' }) },
    { at: h(7), caller: 'claude/cloud', tool: 'board_move_card', outcome: 'ok', summary: JSON.stringify({ card: 'cccccc33-0000', column: 'done' }) }, // moved to Done, then back out: not done
    { at: h(1), caller: 'claude/cloud', tool: 'board_move_card', outcome: 'denied', summary: JSON.stringify({ card: 'aaaaaa11-0000', column: 'done' }) },
  ]));
  writeFileSync(join(d, 'main.jsonl'), jl([
    { at: h(9), type: 'message.delta', data: { text: 'noise' } },
    { at: h(8), type: 'ask.answer', actor: { kind: 'user', id: 'owner' }, data: {} },
    { at: h(8), type: 'ask.answer', actor: { kind: 'agent', id: 'x' }, data: {} },
    { at: h(2), type: 'run.finished', actor: { kind: 'agent', id: 'claude' }, data: { reason: 'done' } },
    { at: h(2), type: 'run.finished', actor: { kind: 'agent', id: 'claude' }, data: { reason: 'error' } },
  ]));
  writeFileSync(join(d, 'events.jsonl'), jl([
    { at: h(5), path: STUDENT, type: 'grade_done' },
    { at: h(4), path: STUDENT, type: 'grade_done' }, // a re-grade the same day is the same paper
    { at: h(4), path: 'Grading/_wb-synthetic-x/p.docx', type: 'grade_done' },
    { at: h(3), path: STUDENT, type: 'feedback_exported' },
    { at: h(3), path: 'Documents/a.docx', type: 'note_created' },
  ]));
  return d;
}
const board = [{ id: 'aaaaaa11-0000-1111', title: 'Ship the thing', project: 'Neon workbench' }];

test('done: counts only dated records inside the window; cards must still be in Done', async () => {
  const d = fixture();
  const raw = await doneSource({ auditFile: join(d, 'audit.jsonl'), chatFile: join(d, 'main.jsonl'), eventsFile: join(d, 'events.jsonl') })({ now: NOW });
  assert.deepEqual(raw.problems, []);
  const s = summarizeDone({ items: raw.items, boardDone: board, now: NOW });
  assert.deepEqual(s.counts, { card: 1, todo: 1, paper: 0, feedback: 0, memory: 2, answer: 1, run: 1 });
  assert.equal(s.total, 5);
  assert.equal(s.window.label, 'Last 24 hours');
  assert.deepEqual(s.cards.map((c) => c.title), ['Ship the thing']);
  assert.equal(s.strip.length, 7);
  assert.equal(s.strip.at(-1).date, '2026-11-16');
  assert.equal(s.weekTotal, 6, 'the todo from 30 hours ago is in the week but not in the 24 hours');
});

test('done: student paths never leave the source', async () => {
  const d = fixture();
  const raw = await doneSource({ auditFile: join(d, 'audit.jsonl'), chatFile: join(d, 'main.jsonl'), eventsFile: join(d, 'events.jsonl') })({ now: NOW });
  assert.ok(!/example-paper|report\.docx/i.test(JSON.stringify(raw) + JSON.stringify(summarizeDone({ items: raw.items, boardDone: board, now: NOW }))));
});

test('done: a missing log (a fresh install) is simply empty, not a problem; reading backwards finds records across chunk edges', async () => {
  const d = fixture();
  const raw = await doneSource({ auditFile: join(d, 'nope.jsonl'), chatFile: join(d, 'main.jsonl'), eventsFile: join(d, 'events.jsonl') })({ now: NOW });
  assert.equal(raw.problems.length, 0);
  assert.ok(raw.items.some((i) => i.kind === 'answer'));
  // a large file whose records straddle the 4 MB read boundary
  const pad = jl(Array.from({ length: 30000 }, (_, i) => ({ at: h(1), type: 'message.delta', data: { text: 'x'.repeat(100), i } })));
  writeFileSync(join(d, 'big.jsonl'), jl([{ at: h(9), type: 'ask.answer', actor: { kind: 'user' } }]) + pad + pad + jl([{ at: h(1), type: 'ask.answer', actor: { kind: 'user' } }]));
  const big = await doneSource({ auditFile: join(d, 'audit.jsonl'), chatFile: join(d, 'big.jsonl'), eventsFile: join(d, 'events.jsonl') })({ now: new Date(NOW.getTime() + 1) });
  assert.equal(big.items.filter((i) => i.kind === 'answer').length, 2);
});

test('home: done is null when its source is missing, and a failing source is a problem', async () => {
  const ok = { workbench: async () => ({ whereWasI: [], questions: [], running: [], lastSpokeAt: null }), board: async () => ({ needs: [], working: [], inProgress: [], done: board }) };
  const a = await buildHome({ now: NOW, sources: ok });
  assert.equal(a.done, null);
  const b = await buildHome({ now: NOW, sources: { ...ok, done: async () => ({ items: [{ kind: 'card', at: NOW.getTime() - 1000, ref: 'aaaaaa11' }], problems: ['audit log not found'] }) } });
  assert.equal(b.done.counts.card, 1);
  assert.deepEqual(b.problems, [{ source: 'done', error: 'audit log not found' }]);
});
