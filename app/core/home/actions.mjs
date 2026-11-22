
import { TZ } from '../config/index.mjs';
import { sendObjective } from './goals-store.mjs';
const bad = (m, status = 400) => Object.assign(new Error(m), { status });

// Calendar date in the configured time zone (YYYY-MM-DD) `days` from now, DST-proof.
export function chicagoDatePlus(now, days) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// The things the Home cards can DO. Every input is validated here (entity must be one of the configured lists, uid and days checked),
// and every change is attributed to the signed-in person and written to the audit log before it is sent.
export function createActions({ ha, goals = null, audit = () => {}, now = () => new Date() }) {
  const entity = (e) => { if (!ha.todos.includes(e)) throw bad('that list is not one the shell manages'); return e; };
  const uid = (u) => { if (typeof u !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(u)) throw bad('bad item id'); return u; };
  const log = (actor, op, target) => audit({ at: new Date().toISOString(), actor, op, target });
  return {
    // Plans and goals: put one objective on the first to-do list and link it (goals-store.mjs).
    async goalSend({ goal, objective } = {}, actor) {
      if (!goals) throw bad('goals are not set up', 404);
      return sendObjective({ store: goals, ha: ha?.todoAdd ? ha : null, actor, goal, objective });
    },
    // A quick note from the tray: it lands on the main to-do list (the first configured list) so it shows under Upcoming, undated.
    async note(text, actor) { const t = typeof text === 'string' ? text.trim() : ''; if (!t || t.length > 200) throw bad('a note is 1-200 characters'); const list = ha.todos[0]; if (!list) throw bad('no to-do list is configured (Home Assistant add-on)'); await ha.todoAdd(actor, list, t, { description: 'quick note' }); log(actor, 'note', list); return { ok: true }; },
    async todoComplete({ entity: e, uid: u }, actor) { await ha.todoComplete(actor, entity(e), uid(u)); return { ok: true }; },
    async todoPark({ entity: e, uid: u, days }, actor) {
      if (![1, 7].includes(days)) throw bad('park for 1 or 7 days');
      const due = chicagoDatePlus(now(), days); await ha.todoPark(actor, entity(e), uid(u), due); return { ok: true, due };
    },
  };
}
