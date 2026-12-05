import { OWNER_ID, TZ } from '../config/index.mjs';
import { basename, dirname } from 'node:path';

const STUDENT = /(^|\/)(grading|student[^/]*)\//i;
export const isStudentPath = (p) => STUDENT.test(p ?? '');
// A document can be stored as a folder named after its own file (Nextcloud copy quirk); never treat a file-like name as a folder label.
const FILEISH = /\.(docx?|pdf|txt|md|odt|rtf|html?)$/i;
export const folderOf = (path, isFolder = false) => { let f = isFolder ? path : dirname(path); while (FILEISH.test(basename(f)) && dirname(f) !== f) f = dirname(f); return f; };

// ---- board: review cards and "[Waiting on the user]" cards need them; in-progress cards are running.
// call(name, args) -> the board MCP tool's text (bin/serve.mjs gives it the bridge and its token).
export function boardSource({ call }) {
  return async () => {
    const projects = JSON.parse(await call('board_projects', {}));
    const all = (await Promise.all(projects.filter((p) => p.cards?.total).map(async (p) => {
      const cards = JSON.parse(await call('board_list_cards', { project: p.id ?? p.name })); // by id: a project name that is part of another's ("Neon" / "Neon workbench") is ambiguous to the Board
      return (Array.isArray(cards) ? cards : cards.cards ?? []).map((c) => ({ ...c, project: p.name, projectId: p.id }));
    }))).flat();
    const TEST = /\b(test|try|verify|check|confirm)\b/i;
    const needs = all.filter((c) => c.columnId === 'review' || /\[waiting on (the user|you)\]/i.test(c.title)).map((c) => ({
      kind: TEST.test(c.title) ? 'testing' : c.columnId === 'review' ? 'review' : 'waiting', title: c.title.replace(/^\[Waiting on (the user|you)\]\s*/i, ''), project: c.project, id: c.id, card: { projectId: c.projectId, id: c.id },
    }));
    // An agent is ACTUALLY working only when the card's agent status says so. 'In progress' is just a column: most of those cards are idle.
    const IDLE = new Set(['idle', 'complete', 'failed']);
    const card = (c) => ({ kind: 'card', title: c.title, project: c.project, agent: c.agentType ?? null, status: c.agentStatus ?? null, id: c.id, card: { projectId: c.projectId, id: c.id } });
    const working = all.filter((c) => c.agentStatus && !IDLE.has(c.agentStatus)).map(card);
    const inProgress = all.filter((c) => c.columnId === 'in-progress' && (!c.agentStatus || IDLE.has(c.agentStatus))).map(card);
    const done = all.filter((c) => c.columnId === 'done').map((c) => ({ id: c.id, title: c.title, project: c.project })); // for the Done card: titles of cards the audit log says were moved there
    return { needs, working, inProgress, done };
  };
}

export function chatSource(status) { // the shell's own chat run: { running, runner, label }
  return async () => { const s = status(); return s.running ? [{ kind: 'chat', title: `${s.label ?? 'Neon'} is answering you`, agent: s.runner }] : []; };
}

// To-dos and calendar for Home's Today card, from the Home Assistant add-on (null when it is off).
export function upcomingSource(ha) {
  return async ({ now }) => (ha ? ha.upcoming({ now, days: 7 }) : { items: [], problems: [], overdue: 0 });
}

// The Money card, read-only. Two services, either may be missing:
//   glance(name, args)  a finance service that answers money_freshness ({ as_of, stale }) and money_fun ({ remaining_cents, funded_cents }), such as the lab's moneyvault;
//   bills()             Money Matters' get_upcoming_subscription_payments (the signed-in OAuth call), for what is due in the next 7 days.
// null when neither is configured (the card says it is not connected), { error } when something is configured and nothing answered, otherwise what could be read.
// There is no spending pace on purpose: neither service holds a monthly budget number to measure against, and one is not invented. Amounts leave here as numbers only:
// the card draws them hidden until the person presses Show, and nothing in this function logs.
export function moneySource({ glance = null, bills = null, person = OWNER_ID, days = 7, tz = TZ } = {}) {
  const dayOf = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const json = async (call) => { const t = await Promise.resolve().then(call); try { return JSON.parse(t); } catch { throw new Error('unreadable answer'); } };
  const off = () => Promise.reject(new Error('not configured'));
  return async ({ now = new Date() } = {}) => {
    if (!glance && !bills) return null;
    const [fresh, fun, due] = await Promise.allSettled([glance ? json(() => glance('money_freshness', {})) : off(), glance ? json(() => glance('money_fun', { person })) : off(), bills ? json(() => bills()) : off()]);
    if ([fresh, fun, due].every((r) => r.status === 'rejected')) return { error: 'no money service answered' };
    const f = fresh.status === 'fulfilled' ? fresh.value : null, t = Date.parse(f?.as_of);
    const left = fun.status === 'fulfilled' ? fun.value?.remaining_cents : null, of = fun.status === 'fulfilled' ? fun.value?.funded_cents : null;
    const today = dayOf(now), last = dayOf(new Date(now.getTime() + days * 86400e3));
    const list = due.status === 'fulfilled' ? (Array.isArray(due.value) ? due.value : due.value?.payments ?? []) : [];
    return {
      asOf: Number.isFinite(t) ? new Date(t).toISOString() : null,
      stale: f?.stale === true || f?.hard_stale === true,
      fun: Number.isFinite(left) ? { left: left / 100, of: Number.isFinite(of) ? of / 100 : null } : null,
      pace: null,
      due: list.filter((p) => p && p.transactionType !== 'income' && /^\d{4}-\d{2}-\d{2}/.test(String(p.nextPaymentDate)) && Number.isFinite(Number(p.expectedAmount)))
        .map((p) => ({ name: String(p.subscriptionName ?? 'Bill').replace(/\p{Cc}/gu, ' ').slice(0, 60), amount: Number(p.expectedAmount), date: String(p.nextPaymentDate).slice(0, 10) }))
        .filter((p) => p.date >= today && p.date <= last).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)).slice(0, 8),
    };
  };
}

