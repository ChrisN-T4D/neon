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
