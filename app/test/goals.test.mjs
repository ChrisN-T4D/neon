import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoalsStore, goalsSource, sendObjective } from '../core/home/goals-store.mjs';
import { register } from '../core/gateway/tools/goals.mjs';
import { createActions } from '../core/home/actions.mjs';
import { buildHome } from '../core/home/home.mjs';
import { createPlansBoard, listBoardCards } from '../core/home/plans-board.mjs';
import { plansRoutes } from '../core/server/routes/plans.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'goals-'));
// A to-do list that behaves like Home Assistant's: add_item returns nothing, get_items lists by status.
function fakeHa(todos = ['todo.owner', 'todo.owner_work']) {
  const lists = Object.fromEntries(todos.map((t) => [t, []])); let n = 0; const writes = [];
  return {
    todos, lists, writes,
    async todoAdd(actor, entity, summary, opts) { writes.push({ actor, entity, summary, opts }); lists[entity].push({ uid: `u${++n}`, summary, status: 'needs_action' }); },
    async todoItems(entity, status = ['needs_action']) { if (!lists[entity]) throw new Error('no such list'); return lists[entity].filter((i) => status.includes(i.status)); },
  };
}

test('goals store: add, list, update, objectives; input is checked; only active goals are listed by default', () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir });
    assert.deepEqual(s.list(), []);
    const g = s.add({ title: '  Finish   the methods chapter ', why: 'committee in January', horizon: 'month', objectives: ['Outline', 'Draft sampling'] });
    assert.equal(g.title, 'Finish the methods chapter');
    assert.equal(g.objectives.length, 2); assert.equal(g.status, 'active');
    const o = s.addObjective(g.id, 'Draft analysis');
    s.updateObjective(g.id, g.objectives[0].id, { done: true });
    assert.equal(s.get(g.id).objectives[0].done, true);
    assert.ok(s.get(g.id).objectives[0].doneAt);
    s.removeObjective(g.id, o.id);
    assert.equal(s.get(g.id).objectives.length, 2);
    s.update(g.id, { status: 'done' });
    assert.deepEqual(s.list(), []); assert.equal(s.list({ status: 'all' }).length, 1);
    for (const bad of [{}, { title: '' }, { title: 'x'.repeat(121) }, { title: 'ok', horizon: 'decade' }, { title: 'ok', objectives: 'not a list' }, { title: 'ok', objectives: [''] }])
      assert.throws(() => s.add(bad), (e) => e.status === 400, JSON.stringify(bad));
    assert.throws(() => s.update('../../etc', { title: 'x' }), (e) => e.status === 404);
    assert.throws(() => s.update(g.id, { status: 'paused' }), (e) => e.status === 400);
    assert.throws(() => s.updateObjective(g.id, g.objectives[0].id, { done: 'yes' }), (e) => e.status === 400);
  } finally { rmSync(dir, { recursive: true }); }
});

test('goals store: a damaged file is reported and never overwritten', () => {
  const dir = tmp();
  try {
    writeFileSync(join(dir, 'goals.json'), '{broken');
    const s = createGoalsStore({ dir });
    assert.throws(() => s.list(), /has not been changed/);
    assert.throws(() => s.add({ title: 'new' }), /has not been changed/);
    assert.equal(readFileSync(join(dir, 'goals.json'), 'utf8'), '{broken');
  } finally { rmSync(dir, { recursive: true }); }
});

test('send to to-dos: the item is added to the first list, found and linked; checking it off marks the objective done; deleting it unlinks', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir }), ha = fakeHa();
    const g = s.add({ title: 'Move the lab to Neon', objectives: ['Wire Money Matters', 'Wire the Board'] });
    const [o1, o2] = g.objectives;
    const r = await sendObjective({ store: s, ha, actor: 'owner', goal: g.id, objective: o1.id });
    assert.equal(r.linked, true); assert.equal(r.note, 'sent to your to-dos');
    assert.deepEqual(ha.writes[0], { actor: 'owner', entity: 'todo.owner', summary: 'Wire Money Matters', opts: { description: 'Goal: Move the lab to Neon' } });
    assert.deepEqual(s.get(g.id).objectives[0].todo, { entity: 'todo.owner', uid: 'u1' });
    await assert.rejects(() => sendObjective({ store: s, ha, actor: 'owner', goal: g.id, objective: o1.id }), /already on your to-dos/);
    await assert.rejects(() => sendObjective({ store: s, ha, actor: 'owner', goal: g.id, objective: o2.id, entity: 'todo.someone_else' }), /not one Neon manages/);
    await assert.rejects(() => sendObjective({ store: s, ha: null, actor: 'owner', goal: g.id, objective: o2.id }), /no to-do list is connected/);

    const source = goalsSource({ store: s, ha });
    assert.equal((await source()).items[0].objectives[0].done, false);
    ha.lists['todo.owner'][0].status = 'completed';
    assert.equal((await source()).items[0].objectives[0].done, true, 'completed on the list -> done here');
    ha.lists['todo.owner'][0].status = 'needs_action';
    assert.equal((await source()).items[0].objectives[0].done, false, 'reopened on the list -> open again');
    ha.lists['todo.owner'].length = 0;
    assert.equal((await source()).items[0].objectives[0].todo, null, 'deleted from the list -> unlinked');
  } finally { rmSync(dir, { recursive: true }); }
});

test('goals source: a list that cannot be read is reported and its links are left alone', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir }), ha = fakeHa();
    const g = s.add({ title: 'A goal', objectives: ['One'] });
    s.linkTodo(g.id, g.objectives[0].id, { entity: 'todo.owner', uid: 'u9' });
    ha.todoItems = async () => { throw new Error('Home Assistant is down'); };
    const out = await goalsSource({ store: s, ha })();
    assert.match(out.problems[0], /down/);
    assert.deepEqual(out.items[0].objectives[0].todo, { entity: 'todo.owner', uid: 'u9' });
  } finally { rmSync(dir, { recursive: true }); }
});

test('buildHome carries goals (and money) when wired, null when not', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir }); s.add({ title: 'A goal' });
    const wired = await buildHome({ sources: { goals: goalsSource({ store: s, ha: null }), money: async () => ({ asOf: null, fun: null, pace: null, due: [] }) } });
    assert.equal(wired.goals.items[0].title, 'A goal'); assert.deepEqual(wired.money.due, []);
    const bare = await buildHome({ sources: {} });
    assert.equal(bare.goals, null); assert.equal(bare.money, null);
  } finally { rmSync(dir, { recursive: true }); }
});

test('the Home action and the chat tools work on the same store, and every change is logged', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir }), ha = fakeHa();
    const tools = new Map(), logged = [];
    register({ goals: s, ha, add: (name, description, properties, required, handler) => tools.set(name, { description, properties, required, handler }), log: (...a) => logged.push(a) });
    assert.deepEqual([...tools.keys()], ['goals_list', 'goal_add', 'goal_update', 'objective_add', 'objective_update', 'objective_remove', 'objective_send']);
    const caller = { user: 'owner', class: 'cloud' };
    const added = await tools.get('goal_add').handler({ title: 'Plan the spring course', horizon: 'term', objectives: ['Pick readings'] }, caller);
    const id = s.list()[0].id, obj = s.list()[0].objectives[0].id;
    assert.match(added.text, new RegExp(id));
    assert.match((await tools.get('goals_list').handler({}, caller)).text, /Plan the spring course \| active \| term \| 0 of 1 done/);
    const actions = createActions({ ha, goals: s });
    assert.equal((await actions.goalSend({ goal: id, objective: obj }, 'owner')).note, 'sent to your to-dos');
    assert.match((await tools.get('goals_list').handler({}, caller)).text, /Pick readings \(to-do todo\.owner\)/);
    await tools.get('goal_update').handler({ goal: id, status: 'dropped' }, caller);
    assert.equal((await tools.get('goals_list').handler({}, caller)).text, 'No goals yet.');
    assert.deepEqual(logged.map((l) => l[1]), ['goal_add', 'goal_update']);
    // without Home Assistant there is no objective_send, and the Home action says why
    const bare = new Map(); register({ goals: s, ha: null, add: (n) => bare.set(n, 1), log: () => {} });
    assert.ok(!bare.has('objective_send'));
    await assert.rejects(() => createActions({ ha: { todos: [] }, goals: s }).goalSend({ goal: id, objective: obj }, 'owner'), /no to-do list is connected/);
  } finally { rmSync(dir, { recursive: true }); }
});

test('Board links use exact IDs, stay unique across objectives, and reflect Board state without completing an objective', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir });
    const g = s.add({ title: 'Improve Neon', objectives: ['Show agent activity', 'Improve mobile layout'] });
    const projectId = 'neonboard', cardId = 'card1234';
    let columnId = 'review';
    const call = async (name, args) => JSON.stringify(name === 'board_projects' ? [{ id: projectId, name: 'Neon', cards: { total: 2 } }] : [
      { id: cardId, title: 'Activity view', columnId, agentStatus: 'complete' },
      { id: 'card5678', title: 'Mobile layout', columnId: 'backlog', agentStatus: 'idle' },
    ]);
    const plans = createPlansBoard({ store: s, board: call });
    await plans.link({ goal: g.id, objective: g.objectives[0].id, projectId, cardId }, 'owner');
    await plans.link({ goal: g.id, objective: g.objectives[0].id, projectId, cardId }, 'owner');
    assert.equal(s.get(g.id).objectives[0].cards.length, 1, 'link is idempotent');
    await assert.rejects(() => plans.link({ goal: g.id, objective: g.objectives[1].id, projectId, cardId }), (e) => e.status === 409);
    await assert.rejects(() => plans.link({ goal: g.id, objective: g.objectives[1].id, projectId, cardId: 'missing9' }), (e) => e.status === 404);
    assert.throws(() => s.linkCard(g.id, g.objectives[0].id, { projectId: '../oops', cardId }), (e) => e.status === 400);
    let view = await plans.snapshot();
    assert.equal(view.boardAvailable, true);
    assert.equal(view.goals[0].objectives[0].cards[0].columnId, 'review');
    assert.equal(view.goals[0].objectives[0].done, false, 'a card in review does not complete its objective');
    assert.deepEqual(view.unlinked.map((c) => c.cardId), ['card5678']);
    columnId = 'done'; view = await plans.snapshot();
    assert.equal(view.goals[0].objectives[0].cards[0].columnId, 'done');
    assert.equal(view.goals[0].objectives[0].done, false, 'even a Done card does not decide the outcome');
    plans.unlink({ goal: g.id, objective: g.objectives[0].id, projectId, cardId }, 'owner');
    assert.equal((await plans.snapshot()).unlinked.length, 2);
  } finally { rmSync(dir, { recursive: true }); }
});

test('Board pagination is followed and saved card links remain visible when the Board goes down', async () => {
  const dir = tmp();
  try {
    const s = createGoalsStore({ dir }), g = s.add({ title: 'Ship', objectives: ['First'] });
    s.linkCard(g.id, g.objectives[0].id, { projectId: 'project1', cardId: 'card1234' });
    const calls = [];
    const call = async (name, args) => {
      calls.push([name, args]);
      if (name === 'board_projects') return JSON.stringify([{ id: 'project1', name: 'Project' }]);
      return JSON.stringify(args.offset === 0 ? [{ id: 'card1234', title: 'First', columnId: 'in-progress' }, { more: true, nextOffset: 1 }] : [{ id: 'card5678', title: 'Second', columnId: 'backlog' }]);
    };
    assert.equal((await listBoardCards(call)).length, 2);
    assert.deepEqual(calls.filter(([name]) => name === 'board_list_cards').map(([, args]) => args.offset), [0, 1]);
    const offline = createPlansBoard({ store: s, board: async () => { throw new Error('offline'); } });
    const view = await offline.snapshot();
    assert.equal(view.boardAvailable, false);
    assert.equal(view.goals[0].objectives[0].cards[0].cardId, 'card1234');
    assert.equal(view.goals[0].objectives[0].cards[0].title, 'Card status unavailable');
    await assert.rejects(() => offline.link({ goal: g.id, objective: g.objectives[0].id, projectId: 'project1', cardId: 'card1234' }));

    const homeCalls = [];
    const homeBoard = async (name, args) => {
      homeCalls.push([name, args]);
      if (name === 'board_projects') return JSON.stringify([{ id: 'project1', name: 'Project' }]);
      return JSON.stringify([{ id: 'card1234', title: 'First', columnId: 'review', agentStatus: 'complete' }]);
    };
    const home = await goalsSource({ store: s, ha: null, board: homeBoard })();
    assert.equal(home.items[0].objectives[0].cards[0].columnId, 'review');
    assert.equal(homeCalls.filter(([name]) => name === 'board_list_cards').length, 1);
    assert.equal(homeCalls[1][1].card, 'card1234', 'Home resolves only linked cards');
  } finally { rmSync(dir, { recursive: true }); }
});

test('Plans routes are UI-only and link edits invalidate Home', async () => {
  const cache = { home: {} }, calls = [];
  const plans = { snapshot: async () => ({ goals: [], unlinked: [], boardAvailable: true }), link: async (v, user) => { calls.push([v, user]); return { ok: true }; }, unlink: () => ({ ok: true }) };
  const ctx = { plans, cache, body: async () => ({ goal: 'goal123', objective: 'obj1234', projectId: 'proj123', cardId: 'card1234' }), json: (_res, code, value) => ({ code, value }) };
  const req = (method) => ({ method }), ui = { kind: 'ui', user: 'owner' };
  assert.equal((await plansRoutes(ctx, { req: req('GET'), res: {}, parts: ['plans'], who: { kind: 'agent' } })).code, 403);
  assert.equal((await plansRoutes(ctx, { req: req('GET'), res: {}, parts: ['plans'], who: ui })).value.boardAvailable, true);
  assert.equal((await plansRoutes(ctx, { req: req('POST'), res: {}, parts: ['plans', 'link'], who: ui })).code, 200);
  assert.equal(cache.home, null);
  assert.equal(calls[0][1], 'owner');
});
