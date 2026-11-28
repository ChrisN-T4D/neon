import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { joinGoalsCards, listLinkedBoardCards } from './plans-board.mjs';

// Plans and goals: Neon's own store, one JSON file in the data folder (<dir>/goals.json).
//   { items: [{ id, title, why, horizon, status, createdAt, updatedAt, objectives: [{ id, text, done, doneAt, todo, cards?: [{ projectId, cardId }] }] }] }
// horizon: week | month | term | year | null. status: active | done | dropped (only active goals show on Home).
// An objective can be sent to a to-do list; once linked, the to-do's state decides `done` (see syncTodos).
// Everything that comes in is checked here; a damaged file is never overwritten (reads throw, writes refuse).

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
export const HORIZONS = ['week', 'month', 'term', 'year'];
const STATUSES = ['active', 'done', 'dropped'];
const ID = /^[a-z0-9]{6,24}$/;
const BOARD_ID = /^[A-Za-z0-9_-]{6,128}$/;
const newId = () => randomBytes(5).toString('hex');
const text = (v, name, max) => { const t = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : ''; if (!t || t.length > max) throw bad(`${name} is 1-${max} characters`); return t; };
const optText = (v, name, max) => (v == null || v === '' ? null : text(v, name, max));
const horizon = (v) => { if (v == null || v === '') return null; if (!HORIZONS.includes(v)) throw bad(`horizon is one of ${HORIZONS.join(', ')}`); return v; };

export function createGoalsStore({ dir, now = () => new Date() }) {
  const file = `${dir}/goals.json`;

  function read() {
    if (!existsSync(file)) return { items: [] };
    let data;
    try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { data = null; }
    if (!data || !Array.isArray(data.items)) throw bad('could not read the goals file; it has not been changed', 500);
    return data;
  }
  function write(data) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, file);
  }
  // read, change, write; the change returns what the caller gets back
  function change(fn) { const data = read(); const out = fn(data); write(data); return out; }
  const findGoal = (data, id) => { const g = typeof id === 'string' && ID.test(id) ? data.items.find((x) => x.id === id) : null; if (!g) throw bad('no such goal', 404); return g; };
  const findObj = (g, id) => { const o = typeof id === 'string' && ID.test(id) ? g.objectives.find((x) => x.id === id) : null; if (!o) throw bad('no such objective', 404); return o; };
  const stamp = (g) => { g.updatedAt = now().toISOString(); };
  const cardRef = ({ projectId, cardId } = {}) => {
    if (!BOARD_ID.test(projectId ?? '') || !BOARD_ID.test(cardId ?? '')) throw bad('invalid Board project or card id');
    return { projectId, cardId };
  };

  return {
    file,
    list({ status = 'active' } = {}) { const items = read().items; return status === 'all' ? items : items.filter((g) => g.status === status); },
    get(id) { return findGoal(read(), id); },
    add({ title, why, horizon: h, objectives = [] } = {}) {
      if (!Array.isArray(objectives) || objectives.length > 30) throw bad('at most 30 objectives');
      const at = now().toISOString();
      const goal = { id: newId(), title: text(title, 'title', 120), why: optText(why, 'why', 300), horizon: horizon(h), status: 'active', createdAt: at, updatedAt: at,
        objectives: objectives.map((o) => ({ id: newId(), text: text(o, 'objective', 160), done: false, doneAt: null, todo: null })) };
      return change((data) => { if (data.items.length >= 100) throw bad('at most 100 goals'); data.items.push(goal); return goal; });
    },
    update(id, patch = {}) {
      return change((data) => {
        const g = findGoal(data, id);
        if ('title' in patch) g.title = text(patch.title, 'title', 120);
        if ('why' in patch) g.why = optText(patch.why, 'why', 300);
        if ('horizon' in patch) g.horizon = horizon(patch.horizon);
        if ('status' in patch) { if (!STATUSES.includes(patch.status)) throw bad(`status is one of ${STATUSES.join(', ')}`); g.status = patch.status; }
        stamp(g); return g;
      });
    },
    addObjective(id, objective) {
      return change((data) => {
        const g = findGoal(data, id);
        if (g.objectives.length >= 30) throw bad('at most 30 objectives');
        const o = { id: newId(), text: text(objective, 'objective', 160), done: false, doneAt: null, todo: null };
        g.objectives.push(o); stamp(g); return o;
      });
    },
    updateObjective(id, objId, patch = {}) {
      return change((data) => {
        const g = findGoal(data, id), o = findObj(g, objId);
        if ('text' in patch) o.text = text(patch.text, 'objective', 160);
        if ('done' in patch) { if (typeof patch.done !== 'boolean') throw bad('done is true or false'); o.done = patch.done; o.doneAt = patch.done ? now().toISOString() : null; }
        stamp(g); return o;
      });
    },
    removeObjective(id, objId) {
      return change((data) => { const g = findGoal(data, id); findObj(g, objId); g.objectives = g.objectives.filter((o) => o.id !== objId); stamp(g); return { ok: true }; });
    },
    linkTodo(id, objId, todo) {
      return change((data) => {
        const g = findGoal(data, id), o = findObj(g, objId);
        o.todo = todo ? { entity: String(todo.entity), uid: String(todo.uid) } : null; stamp(g); return o;
      });
    },
    linkCard(id, objId, ref) {
      const card = cardRef(ref);
      return change((data) => {
        const g = findGoal(data, id), o = findObj(g, objId);
        for (const other of data.items) for (const step of other.objectives) {
          if ((step.cards ?? []).some((c) => c.projectId === card.projectId && c.cardId === card.cardId)) {
            if (other.id === id && step.id === objId) return o; // idempotent
            throw bad('that Board card is already linked to another objective', 409);
          }
        }
        o.cards ??= []; o.cards.push(card); stamp(g); return o;
      });
    },
    unlinkCard(id, objId, ref) {
      const card = cardRef(ref);
      return change((data) => {
        const g = findGoal(data, id), o = findObj(g, objId);
        const before = o.cards?.length ?? 0;
        o.cards = (o.cards ?? []).filter((c) => c.projectId !== card.projectId || c.cardId !== card.cardId);
        if (o.cards.length === before) throw bad('that Board card is not linked to this objective', 404);
        stamp(g); return o;
      });
    },
    // Linked objectives follow their to-do: completed there -> done here; gone from the list -> unlinked (it was deleted).
    // states: Map "entity:uid" -> 'needs_action' | 'completed'; lists we could not read are left alone (`readable`).
    applyTodoStates(states, readable) {
      const data = read(); let changed = false;
      for (const g of data.items) for (const o of g.objectives) {
        if (!o.todo || !readable.has(o.todo.entity)) continue;
        const s = states.get(`${o.todo.entity}:${o.todo.uid}`);
        if (s === 'completed' && !o.done) { o.done = true; o.doneAt = now().toISOString(); changed = true; stamp(g); }
        else if (s === 'needs_action' && o.done) { o.done = false; o.doneAt = null; changed = true; stamp(g); }
        else if (!s) { o.todo = null; changed = true; stamp(g); }
      }
      if (changed) write(data);
      return changed;
    },
  };
}

// Home's Plans and goals card: active goals, after their linked to-dos are checked. Null-safe without Home Assistant.
export function goalsSource({ store, ha, board = null }) {
  return async () => {
    const problems = [];
    const linked = new Set(store.list().flatMap((g) => g.objectives.filter((o) => o.todo).map((o) => o.todo.entity)));
    if (ha && linked.size) {
      const states = new Map(), readable = new Set();
      await Promise.all([...linked].map(async (entity) => {
        try {
          const items = await ha.todoItems(entity, ['needs_action', 'completed']);
          for (const i of items) states.set(`${entity}:${i.uid}`, i.status);
          readable.add(entity);
        } catch (e) { problems.push(`${entity}: ${String(e.message || e).slice(0, 120)}`); }
      }));
      store.applyTodoStates(states, readable);
    }
    const active = store.list();
    let cards = [], boardAvailable = false;
    if (board) {
      try { cards = await listLinkedBoardCards(board, active); boardAvailable = true; }
      catch (e) { problems.push(`Board cards: ${String(e.message || e).slice(0, 120)}`); }
    }
    const joined = joinGoalsCards(active, cards, boardAvailable);
    return { items: joined.goals, problems };
  };
}

// Send one objective to a to-do list and link the new item. Home Assistant's add_item does not return the new uid,
// so it is found afterwards: the newest open item with exactly this text that no objective is linked to yet.
export async function sendObjective({ store, ha, actor, goal, objective, entity }) {
  if (!ha) throw bad('no to-do list is connected (Home Assistant add-on)');
  const list = entity ?? ha.todos[0];
  if (!list || !ha.todos.includes(list)) throw bad('that list is not one Neon manages');
  const g = store.get(goal);
  const o = g.objectives.find((x) => x.id === objective);
  if (!o) throw bad('no such objective', 404);
  if (o.done) throw bad('that objective is already done');
  if (o.todo) throw bad('that objective is already on your to-dos');
  await ha.todoAdd(actor, list, o.text, { description: `Goal: ${g.title}` });
  const taken = new Set(store.list({ status: 'all' }).flatMap((x) => x.objectives.filter((y) => y.todo).map((y) => `${y.todo.entity}:${y.todo.uid}`)));
  const items = await ha.todoItems(list, ['needs_action']);
  const match = [...items].reverse().find((i) => i.summary === o.text && !taken.has(`${list}:${i.uid}`));
  if (match) store.linkTodo(goal, objective, { entity: list, uid: match.uid });
  return { ok: true, note: match ? 'sent to your to-dos' : 'sent to your to-dos (not linked: could not find the new item)', linked: !!match };
}
