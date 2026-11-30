// Jobs that read the Job Board: what is due soon, and a weekly look at every board. Both only read cards and write one report card.
import { allCards, projects, ensureCard, PROJECT_FIELD } from '../card.mjs';
import { TZ } from '../../core/config/index.mjs';

const DUE = /Due:\s*(\d{4}-\d{2}-\d{2})/;
const localDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d); // YYYY-MM-DD in the owner's time zone
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);

export const dueScan = {
  id: 'due-scan', builtin: true, label: 'Due soon', schedule: { cron: '30 7 * * *' }, needs: 'the Job Board',
  about: 'Every morning: Board cards with "Due: YYYY-MM-DD" in the description that are due soon or overdue, on one report card. Anything due within the urgent window is also sent to you, once a day.',
  settings: [{ key: 'days', label: 'Look ahead (days)', type: 'number', default: 14, min: 1, max: 90 }, { key: 'urgentDays', label: 'Tell me when due within (days)', type: 'number', default: 3, min: 0, max: 30 }, PROJECT_FIELD],
  available: (ctx) => !!ctx.board,
  async run({ settings, state, ctx, now }) {
    const today = localDay(now()), due = [];
    for (const p of await projects(ctx.board)) {
      if (p.name === settings.project) continue; // the report card itself says "Due" in its text
      for (const c of await allCards(ctx.board, p.id ?? p.name, { descriptionChars: 4000 })) {
        if (c.columnId === 'done') continue; const m = DUE.exec(c.description ?? ''); if (!m) continue;
        const left = daysBetween(today, m[1]); if (left <= settings.days) due.push({ board: p.name, title: c.title, due: m[1], left });
      }
    }
    due.sort((a, b) => a.left - b.left);
    const when = (d) => (d.left < 0 ? `OVERDUE by ${-d.left} day${d.left === -1 ? '' : 's'}` : d.left === 0 ? 'due today' : `due in ${d.left} day${d.left === 1 ? '' : 's'}`);
    const urgent = due.filter((d) => d.left <= settings.urgentDays);
    await ensureCard(ctx.board, settings.project, 'Due soon', due.length ? due.map((d) => `- **${d.board}**: ${d.title} - ${when(d)} (${d.due})`).join('\n') : `Nothing is due within ${settings.days} days.`, urgent.length ? 'high' : due.length ? 'medium' : 'low', { now: now() });
    const alert = urgent.length && state.notified !== today ? { text: `${urgent.length} card${urgent.length === 1 ? '' : 's'} overdue or due soon: ${urgent.slice(0, 3).map((d) => `${d.title.slice(0, 45)} (${d.left < 0 ? 'overdue' : `${d.left}d`})`).join('; ')}`, urgency: 'high' } : undefined;
    return { ok: true, detail: due.length ? `${due.length} due, ${urgent.length} urgent` : 'nothing due', alert, state: alert ? { notified: today } : state };
  },
};

export const boardReview = {
  id: 'board-review', builtin: true, label: 'Weekly board review', schedule: { cron: '0 8 * * 1' }, needs: 'the Job Board',
  about: 'Every Monday: card counts on every board, and cards in progress that nobody has touched for a while, on one report card.',
  settings: [{ key: 'staleDays', label: 'Idle after (days)', type: 'number', default: 7, min: 1, max: 60 }, PROJECT_FIELD],
  available: (ctx) => !!ctx.board,
  async run({ settings, ctx, now }) {
    const t = now().getTime(), rows = [], stale = [];
    for (const p of await projects(ctx.board)) {
      const cards = await allCards(ctx.board, p.id ?? p.name, { descriptionChars: 1 });
      const n = (col) => cards.filter((c) => c.columnId === col).length;
      if (cards.length) rows.push(`- ${p.name}: ${n('backlog')} backlog, ${n('in-progress')} in progress, ${n('review')} review, ${n('done')} done`);
      for (const c of cards) {
        if (c.columnId !== 'in-progress' || c.agentStatus === 'running') continue;
        const last = Math.max(...['createdAt', 'startedAt', 'completedAt'].map((k) => Number(c[k]) || Date.parse(c[k]) || 0));
        if (last && t - last > settings.staleDays * 86400e3) stale.push(`- **${p.name}**: ${c.title} (idle ${Math.floor((t - last) / 86400e3)} days)`);
      }
    }
    await ensureCard(ctx.board, settings.project, 'Weekly board review', `Cards per board:\n${rows.join('\n') || 'no cards'}\n\nIn progress and idle ${settings.staleDays}+ days:\n${stale.join('\n') || 'none'}`, 'low', { now: now() });
    return { ok: true, detail: `${rows.length} boards, ${stale.length} idle` };
  },
};
