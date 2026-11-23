// The Board resolves a project NAME loosely: "Neon" matches both "Neon" and "Neon workbench" and the Board answers "project 'neon' is ambiguous".
// Home's Board source and the card gate list every project's cards, so they must look projects up by id, or one overlapping name breaks Home
// ("board is not answering") and card routing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardSource } from '../core/home/sources.mjs';
import { createCardGate, createRoutingLog } from '../core/chat/card-gate.mjs';

const PROJECTS = [
  { id: 'id-neon', name: 'Neon', cards: { total: 2 } },
  { id: 'id-workbench', name: 'Neon workbench', cards: { total: 1 } },
  { id: 'default', name: 'Default', cards: { total: 0 } },
];
const CARDS = {
  'id-neon': [{ id: 'aaaaaaaa-0001', title: 'Wire the host node', columnId: 'in-progress' }, { id: 'aaaaaaaa-0002', title: '[Waiting on you] Pick an admin code', columnId: 'review' }],
  'id-workbench': [{ id: 'bbbbbbbb-0001', title: 'Old workbench card', columnId: 'backlog', agentType: 'claude' }],
};
// A Board that behaves like the real one: an id is exact, a name is matched loosely and is refused when it fits more than one project.
function fakeBoard() {
  const calls = [];
  const call = async (name, args = {}) => {
    calls.push([name, args]);
    if (name === 'board_projects') return JSON.stringify(PROJECTS);
    if (name === 'board_list_cards') {
      if (CARDS[args.project]) return JSON.stringify(CARDS[args.project]);
      const hits = PROJECTS.filter((p) => p.name.toLowerCase().startsWith(String(args.project).toLowerCase()));
      if (hits.length > 1) throw new Error(`board_list_cards: project '${String(args.project).toLowerCase()}' is ambiguous`);
      if (!hits.length) throw new Error(`board_list_cards: no project '${args.project}'`);
      return JSON.stringify(CARDS[hits[0].id] ?? []);
    }
    throw new Error(`unexpected ${name}`);
  };
  return { call, calls, lists: () => calls.filter(([n]) => n === 'board_list_cards').map(([, a]) => a.project) };
}

test('the fake Board really is ambiguous by name (so the tests below mean something)', async () => {
  const b = fakeBoard();
  await assert.rejects(() => b.call('board_list_cards', { project: 'Neon' }), /ambiguous/);
  assert.equal(JSON.parse(await b.call('board_list_cards', { project: 'id-neon' })).length, 2);
});

test('Home\'s Board source lists every project by id, so overlapping project names do not take Board off the page', async () => {
  const b = fakeBoard();
  const out = await boardSource({ call: b.call })();
  assert.deepEqual(b.lists().sort(), ['id-neon', 'id-workbench'], 'projects with no cards are not asked; the rest are asked by id');
  const titles = [...(out.needs ?? []), ...(out.working ?? []), ...(out.inProgress ?? [])].map((c) => c.title);
  assert.ok(titles.some((t) => /Pick an admin code/.test(t)), 'the card that waits on the user shows, from the project whose name is ambiguous');
  assert.ok(out.inProgress.some((c) => c.project === 'Neon'), 'cards still carry the project NAME for display');
});

test('the card gate finds a card in a later project even when an earlier project\'s name is ambiguous', async () => {
  const b = fakeBoard(), dir = mkdtempSync(join(tmpdir(), 'gate-')); 
  try {
    const gate = createCardGate({ board: b.call, probeBroker: async () => true, log: createRoutingLog(join(dir, 'r.jsonl')) });
    let err = null; try { await gate.start({ card: 'bbbbbbbb-0001' }); } catch (e) { err = e; }
    assert.ok(!err || !/ambiguous/.test(err.message), `the lookup must not fail on an ambiguous name: ${err?.message}`);
    assert.ok(b.lists().length >= 2 && b.lists().every((p) => p.startsWith('id-')), `listed by id: ${b.lists().join(', ')}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
