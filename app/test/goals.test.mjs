import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoalsStore, goalsSource, sendObjective } from '../core/home/goals-store.mjs';
import { register } from '../core/gateway/tools/goals.mjs';
import { createActions } from '../core/home/actions.mjs';
import { buildHome } from '../core/home/home.mjs';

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
