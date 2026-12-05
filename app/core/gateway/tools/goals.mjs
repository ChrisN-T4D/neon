import { OWNER } from '../../config/index.mjs';
import { sendObjective, HORIZONS } from '../../home/goals-store.mjs';
import { createPlansBoard } from '../../home/plans-board.mjs';
import { mcpCall } from '../../home/mcp.mjs';

// Plans and goals (core/home/goals-store.mjs): Neon's own store, shown on Home's Plans and goals card.
// Every tool runs directly and is audited; the store checks every input. Sending an objective to the to-dos needs Home Assistant.
export function register({ goals, ha, upstreams, upToken, add, log }) {
  if (!goals) return;
  const showObj = (o) => `  - ${o.id} | ${o.done ? '[done] ' : ''}${o.text}${o.todo ? ` (to-do ${o.todo.entity})` : ''}${o.cards?.length ? ` | Board cards: ${o.cards.map((c) => `${c.projectId}/${c.cardId}${c.children?.length ? ` (children: ${c.children.map((k) => `${k.projectId}/${k.cardId}`).join(', ')})` : ''}`).join(', ')}` : ''}`;
  const showGoal = (g) => [`${g.id} | ${g.title} | ${g.status}${g.horizon ? ` | ${g.horizon}` : ''}${g.why ? ` | why: ${g.why}` : ''} | ${g.objectives.filter((o) => o.done).length} of ${g.objectives.length} done`, ...g.objectives.map(showObj)].join('\n');
  const goal = { type: 'string', description: 'Goal id (from goals_list)' }, objective = { type: 'string', description: 'Objective id (from goals_list)' };

  add('goals_list', `List ${OWNER}'s plans and goals with their objectives (ids, progress, which are on the to-do list). status: active (default), done, dropped or all.`,
    { status: { type: 'string', enum: ['active', 'done', 'dropped', 'all'] } }, [],
    async (a) => { const l = goals.list({ status: a.status ?? 'active' }); return { text: l.length ? l.map(showGoal).join('\n\n') : 'No goals yet.' }; });

  add('goal_add', `Add a goal to the Plans and goals card. horizon: ${HORIZONS.join(', ')}. objectives: the steps toward it, short and concrete (up to 30). Runs directly (audited).`,
    { title: { type: 'string' }, why: { type: 'string', description: 'One line on why it matters (optional)' }, horizon: { type: 'string', enum: HORIZONS }, objectives: { type: 'array', items: { type: 'string' } } }, ['title'],
    async (a, caller) => { const g = goals.add(a); log(caller, 'goal_add', 'safe', g.title, 'ok'); return { text: `Added goal ${g.id}:\n${showGoal(g)}` }; });

  add('goal_update', 'Change a goal: title, why, horizon, or status (active, done, dropped; only active goals show on Home). Runs directly (audited).',
    { goal, title: { type: 'string' }, why: { type: 'string' }, horizon: { type: 'string', enum: HORIZONS }, status: { type: 'string', enum: ['active', 'done', 'dropped'] } }, ['goal'],
    async (a, caller) => { const { goal: id, ...patch } = a; const g = goals.update(id, patch); log(caller, 'goal_update', 'safe', `${g.title}: ${Object.keys(patch).join(', ')}`, 'ok'); return { text: showGoal(g) }; });

  add('objective_add', 'Add an objective (a step) to a goal. Runs directly (audited).', { goal, text: { type: 'string' } }, ['goal', 'text'],
    async (a, caller) => { const o = goals.addObjective(a.goal, a.text); log(caller, 'objective_add', 'safe', o.text, 'ok'); return { text: `Added objective ${o.id}: ${o.text}` }; });

  add('objective_update', 'Change an objective\'s text or mark it done / not done. A linked to-do decides done by itself on the next Home refresh. Runs directly (audited).',
    { goal, objective, text: { type: 'string' }, done: { type: 'boolean' } }, ['goal', 'objective'],
    async (a, caller) => { const { goal: g, objective: o, ...patch } = a; const r = goals.updateObjective(g, o, patch); log(caller, 'objective_update', 'safe', r.text, 'ok'); return { text: showObj(r).trim() }; });

  add('objective_remove', 'Remove an objective from a goal (its to-do, if any, stays on the list). Runs directly (audited).', { goal, objective }, ['goal', 'objective'],
    async (a, caller) => { goals.removeObjective(a.goal, a.objective); log(caller, 'objective_remove', 'safe', `${a.goal}/${a.objective}`, 'ok'); return { text: 'Removed.' }; });

  if (upstreams?.board?.tools?.length) {
    const cfg = upstreams.board;
    const plans = createPlansBoard({ store: goals, board: async (name, args) => mcpCall({ url: cfg.url, token: await upToken(cfg, name), name, args, timeoutMs: 20000 }) });
    const projectId = { type: 'string', description: 'Exact project ID from board_projects' };
    const cardId = { type: 'string', description: 'Exact card ID from board_list_cards' };
    const parentCardId = { type: 'string', description: 'Optional. Make this card a CHILD of that parent card, which must already be linked to the objective. Omit to link the card straight to the objective.' };
    const parentProjectId = { type: 'string', description: 'Project ID of the parent card (default: the same project as the card)' };
    add('objective_link_card', 'Link an existing Board card to one objective by exact project and card IDs, or (with parentCardId) as a child under a card already linked to that objective. The Board card remains the source of its status; the Plans view shows children nested under the parent with an x/y done roll-up. Runs directly (audited).',
      { goal, objective, projectId, cardId, parentCardId, parentProjectId }, ['goal', 'objective', 'projectId', 'cardId'],
      async (a, caller) => { const r = await plans.link(a, caller.user); log(caller, 'objective_link_card', 'safe', `${a.goal}/${a.objective}/${a.parentCardId ? `${a.parentCardId}/` : ''}${a.projectId}/${a.cardId}`, 'ok'); return { text: showObj(r.objective).trim() }; });
    add('objective_unlink_card', 'Unlink a Board card from an objective (or, with parentCardId, from its parent card); the Board card itself stays. Unlinking a parent also drops its child links. Runs directly (audited).',
      { goal, objective, projectId, cardId, parentCardId, parentProjectId }, ['goal', 'objective', 'projectId', 'cardId'],
      async (a, caller) => { const r = plans.unlink(a, caller.user); log(caller, 'objective_unlink_card', 'safe', `${a.goal}/${a.objective}/${a.parentCardId ? `${a.parentCardId}/` : ''}${a.projectId}/${a.cardId}`, 'ok'); return { text: showObj(r.objective).trim() }; });
    add('objective_card_children', 'List the child Board cards under one parent card of an objective, with each one\'s Board state and the x/y children done roll-up.',
      { goal, objective, projectId, cardId }, ['goal', 'objective', 'projectId', 'cardId'],
      async (a) => {
        const r = await plans.children(a);
        const rows = r.children.map((c) => `  - ${c.projectId}/${c.cardId} | ${c.title} | ${c.columnId ?? (c.missing ? 'missing' : 'unknown')}`);
        return { text: `${r.parent.title ?? `${a.projectId}/${a.cardId}`}: ${r.progress.done}/${r.progress.total} children done${rows.length ? `\n${rows.join('\n')}` : ''}` };
      });
  }

  if (ha?.todos?.length) {
    add('objective_send', `Put an objective on a to-do list and link it, so checking the to-do off marks the objective done. entity: one of ${ha.todos.join(', ')} (default ${ha.todos[0]}). Runs directly (audited).`,
      { goal, objective, entity: { type: 'string', description: `One of ${ha.todos.join(', ')}` } }, ['goal', 'objective'],
      async (a, caller) => { const r = await sendObjective({ store: goals, ha, actor: caller.user, goal: a.goal, objective: a.objective, entity: a.entity }); log(caller, 'objective_send', 'safe', `${a.goal}/${a.objective}`, r.linked ? 'ok' : 'ok:unlinked'); return { text: r.note }; });
  }
}
