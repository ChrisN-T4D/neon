import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoalsStore, goalsSource, MAX_CHILDREN } from '../core/home/goals-store.mjs';
import { createPlansBoard } from '../core/home/plans-board.mjs';
import { register } from '../core/gateway/tools/goals.mjs';

// Objective task trees: Goal > Objective > parent Board card > child Board cards. Plans rendering is in plans-tree-render.test.mjs.
const tmp = () => mkdtempSync(join(tmpdir(), 'plans-tree-'));

test('child cards: link, unlink, children lookup and the x/y roll-up', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir });
    const g = s.add({ title: 'Improve Neon', objectives: ['Plans tree', 'Other'] });
    const [o1, o2] = g.objectives.map((o) => o.id);
    const P = 'neonboard', parent = { projectId: P, cardId: 'parent01' };
    const kid = (n) => ({ projectId: P, cardId: `child00${n}` });
    let cols = { child001: 'done', child002: 'review', child003: 'backlog' };
    const call = async (name) => JSON.stringify(name === 'board_projects' ? [{ id: P, name: 'Neon' }] : [
      { id: 'parent01', title: 'Parent', columnId: 'in-progress' }, { id: 'solo0001', title: 'Solo', columnId: 'backlog' },
      ...Object.entries(cols).map(([id, columnId]) => ({ id, title: `Kid ${id}`, columnId })),
    ]);
    const plans = createPlansBoard({ store: s, board: call });

    // a child needs a parent already linked to that objective
    await assert.rejects(() => plans.link({ goal: g.id, objective: o1, projectId: P, cardId: 'child001', parentCardId: 'parent01' }), (e) => e.status === 404);
    await plans.link({ goal: g.id, objective: o1, ...parent }, 'owner');
    await plans.link({ goal: g.id, objective: o1, projectId: P, cardId: 'child001', parentCardId: 'parent01' }, 'owner');
    await plans.link({ goal: g.id, objective: o1, projectId: P, cardId: 'child001', parentCardId: 'parent01' }, 'owner');
    await plans.link({ goal: g.id, objective: o1, projectId: P, cardId: 'child002', parentProjectId: P, parentCardId: 'parent01' }, 'owner');
    assert.deepEqual(s.children(g.id, o1, parent), [kid(1), kid(2)], 'link is idempotent; lookup returns the children in order');
    assert.deepEqual(s.locate(kid(1)), { goal: g.id, objective: o1, parent });
    assert.deepEqual(s.locate(parent), { goal: g.id, objective: o1, parent: null });
    assert.equal(s.locate({ projectId: P, cardId: 'nothere1' }), null);

    // a card has one place in the plans; a parent cannot be its own child; the child must exist on the Board
    await assert.rejects(() => plans.link({ goal: g.id, objective: o2, projectId: P, cardId: 'child001' }), (e) => e.status === 409, 'a child cannot also be linked to an objective');
    assert.throws(() => s.linkCard(g.id, o1, kid(2)), (e) => e.status === 409);
    await plans.link({ goal: g.id, objective: o2, projectId: P, cardId: 'solo0001' });
    await assert.rejects(() => plans.link({ goal: g.id, objective: o1, projectId: P, cardId: 'solo0001', parentCardId: 'parent01' }), (e) => e.status === 409, 'a linked card cannot become a child');
    await assert.rejects(() => plans.link({ goal: g.id, objective: o2, projectId: P, cardId: 'child002', parentCardId: 'solo0001' }), (e) => e.status === 409, 'a child has one parent');
    assert.throws(() => s.linkChild(g.id, o1, parent, parent), (e) => e.status === 400);
    await assert.rejects(() => plans.link({ goal: g.id, objective: o1, projectId: P, cardId: 'missing9', parentCardId: 'parent01' }), (e) => e.status === 404);
    assert.throws(() => s.linkChild(g.id, o1, kid(1), kid(3)), (e) => e.status === 404, 'children do not nest');

    // the view nests children under the parent and rolls up x/y done; the objective's own state is untouched
    let view = await plans.snapshot();
    const card = view.goals[0].objectives[0].cards[0];
    assert.deepEqual(card.children.map((k) => [k.cardId, k.columnId, k.title]), [['child001', 'done', 'Kid child001'], ['child002', 'review', 'Kid child002']]);
    assert.deepEqual(card.progress, { done: 1, total: 2 });
    assert.equal(view.goals[0].objectives[0].done, false);
    assert.equal(view.goals[0].objectives[1].cards[0].progress, undefined, 'a card without children has no roll-up');
    assert.equal(view.goals[0].objectives[1].cards[0].children, undefined);
    assert.deepEqual(view.unlinked.map((c) => c.cardId), ['child003'], 'linked children are not offered as unlinked cards');
    cols = { child001: 'done', child002: 'done', child003: 'backlog' }; view = await plans.snapshot();
    assert.deepEqual(view.goals[0].objectives[0].cards[0].progress, { done: 2, total: 2 });

    // children lookup with Board status
    const found = await plans.children({ goal: g.id, objective: o1, ...parent });
    assert.equal(found.parent.title, 'Parent');
    assert.deepEqual(found.progress, { done: 2, total: 2 });
    assert.deepEqual(found.children.map((k) => k.cardId), ['child001', 'child002']);
    await assert.rejects(() => plans.children({ goal: g.id, objective: o2, ...parent }), (e) => e.status === 404);

    // Home resolves the parent and its children
    const homeCalls = [];
    const home = await goalsSource({ store: s, ha: null, board: async (name, args) => { homeCalls.push([name, args]); return call(name); } })();
    assert.deepEqual(home.items[0].objectives[0].cards[0].progress, { done: 2, total: 2 });
    assert.deepEqual(homeCalls.filter(([n]) => n === 'board_list_cards').map(([, a]) => a.card).sort(), ['child001', 'child002', 'parent01', 'solo0001']);

    // saved child links stay visible when the Board is down
    const offline = await createPlansBoard({ store: s, board: async () => { throw new Error('offline'); } }).snapshot();
    assert.equal(offline.goals[0].objectives[0].cards[0].children[0].title, 'Card status unavailable');
    assert.deepEqual(offline.goals[0].objectives[0].cards[0].progress, { done: 0, total: 2 });

    // unlink a child: the card goes back to unlinked and can be linked again anywhere
    assert.throws(() => plans.unlink({ goal: g.id, objective: o1, projectId: P, cardId: 'child003', parentCardId: 'parent01' }), (e) => e.status === 404);
    plans.unlink({ goal: g.id, objective: o1, projectId: P, cardId: 'child001', parentCardId: 'parent01' }, 'owner');
    assert.deepEqual(s.children(g.id, o1, parent), [kid(2)]);
    assert.equal(s.locate(kid(1)), null);
    assert.ok((await plans.snapshot()).unlinked.some((c) => c.cardId === 'child001'));
    await plans.link({ goal: g.id, objective: o2, projectId: P, cardId: 'child001', parentCardId: 'solo0001' });
    assert.deepEqual(s.children(g.id, o2, { projectId: P, cardId: 'solo0001' }), [kid(1)]);
    plans.unlink({ goal: g.id, objective: o1, projectId: P, cardId: 'child002', parentCardId: 'parent01' });
    assert.equal('children' in s.get(g.id).objectives[0].cards[0], false, 'an emptied parent drops its children list');
    assert.deepEqual(s.children(g.id, o1, parent), []);

    // unlinking a parent takes its child links with it (the Board cards stay)
    await plans.link({ goal: g.id, objective: o1, projectId: P, cardId: 'child003', parentCardId: 'parent01' });
    plans.unlink({ goal: g.id, objective: o1, ...parent });
    assert.equal(s.locate(kid(3)), null);
    assert.throws(() => s.children(g.id, o1, parent), (e) => e.status === 404);
  } finally { rmSync(dir, { recursive: true }); }
});

test('children are capped per parent, and the objective tools list and unlink them', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir }), g = s.add({ title: 'Big', objectives: ['Many'] }), o = g.objectives[0].id;
    const parent = { projectId: 'proj1234', cardId: 'parent01' }, kid = (i) => ({ projectId: 'proj1234', cardId: `kid${String(i).padStart(4, '0')}` });
    s.linkCard(g.id, o, parent);
    for (let i = 0; i < MAX_CHILDREN; i++) s.linkChild(g.id, o, parent, kid(i));
    assert.throws(() => s.linkChild(g.id, o, parent, kid(9999)), /at most 50/);

    const tools = new Map(), logged = [];
    register({ goals: s, ha: null, upstreams: { board: { url: 'http://board.invalid', tools: [{}] } }, upToken: async () => 'token',
      add: (name, description, properties, required, handler) => tools.set(name, { description, properties, required, handler }), log: (...a) => logged.push(a) });
    assert.ok(tools.has('objective_card_children'));
    assert.ok('parentCardId' in tools.get('objective_link_card').properties && 'parentCardId' in tools.get('objective_unlink_card').properties);
    const caller = { user: 'owner', class: 'cloud' };
    assert.match((await tools.get('goals_list').handler({}, caller)).text, /proj1234\/parent01 \(children: proj1234\/kid0000, proj1234\/kid0001/);
    const out = await tools.get('objective_unlink_card').handler({ goal: g.id, objective: o, projectId: 'proj1234', cardId: 'kid0000', parentCardId: 'parent01' }, caller);
    assert.match(out.text, /\(children: proj1234\/kid0001/);
    assert.equal(s.children(g.id, o, parent).length, MAX_CHILDREN - 1);
  } finally { rmSync(dir, { recursive: true }); }
});
