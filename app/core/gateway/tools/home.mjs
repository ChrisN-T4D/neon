import { bad } from '../util.mjs';

export function register({ ha, now, add, log }) {
  // ---- home (to-dos and calendar), native
  const todos = ha?.todos ?? [];
  if (ha) {
    const ent = { type: 'string', description: `One of ${todos.join(', ')}` }; const chk = (e) => todos.includes(e) || bad(`entity must be one of ${todos.join(', ')}`);
    add('todo_list', 'List open to-dos on one list (or all lists).', { entity: ent }, [], async (a) => { const ls = a.entity ? (chk(a.entity), [a.entity]) : todos; const out = []; for (const e of ls) for (const i of await ha.todoItems(e)) out.push(`${e} | ${i.uid} | ${i.summary}${i.due ? ` | due ${i.due}` : ''}`); return { text: out.join('\n') || 'No open items.' }; });
    add('todo_add', 'Add a to-do (runs directly, audited).', { entity: ent, text: { type: 'string' }, due: { type: 'string', description: 'YYYY-MM-DD' } }, ['entity', 'text'], async (a, caller) => { chk(a.entity); if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 200) bad('text must be 1-200 characters'); if (a.due != null && !/^\d{4}-\d{2}-\d{2}$/.test(a.due)) bad('due must be YYYY-MM-DD'); await ha.todoAdd(caller.user, a.entity, a.text.trim(), a.due ? { dueDate: a.due } : {}); log(caller, 'todo_add', 'safe', `${a.entity}: ${a.text}`, 'ok'); return { text: `Added "${a.text.trim()}" to ${a.entity}.` }; });
    add('todo_complete', 'Mark a to-do done by its uid (from todo_list).', { entity: ent, uid: { type: 'string' } }, ['entity', 'uid'], async (a, caller) => { chk(a.entity); if (!/^[A-Za-z0-9._:-]{1,120}$/.test(a.uid ?? '')) bad('bad uid'); await ha.todoComplete(caller.user, a.entity, a.uid); log(caller, 'todo_complete', 'safe', `${a.entity}:${a.uid}`, 'ok'); return { text: 'Marked done.' }; });
    if (ha.reminders) {
      const words = ha.reminders.profiles.length ? ` Start the text with a profile word when it fits so it gets the right icon and colour: ${ha.reminders.profiles.map((w) => `"${w}:"`).join(', ')}.` : '';
      add('remind_me', `Set a reminder: the phone pushes it at the time. Give the text and EITHER minutes_from_now (1 to 10080) OR when (local date and time, YYYY-MM-DD HH:MM:SS).${words} Runs directly (audited). Not a timer.`,
        { text: { type: 'string' }, minutes_from_now: { type: 'number' }, when: { type: 'string', description: 'YYYY-MM-DD HH:MM:SS, local time' } }, ['text'],
        async (a, caller) => {
          if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 200) bad('text must be 1-200 characters');
          const m = a.minutes_from_now != null ? Math.round(Number(a.minutes_from_now)) : null;
          if (m != null) { if (!(m >= 1 && m <= 10080)) bad('minutes_from_now must be 1 to 10080'); } else if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(a.when ?? '')) bad('give minutes_from_now, or when as YYYY-MM-DD HH:MM:SS');
          const when = m == null ? (a.when.length === 16 ? `${a.when}:00` : a.when) : null;
          if (when && new Date(when.replace(' ', 'T')).getTime() < now().getTime() - 60000) bad('that time is already past');
          await ha.remind(caller.user, a.text.trim(), m != null ? { minutes: m } : { when });
          log(caller, 'remind_me', 'safe', `${a.text}${m != null ? ` in ${m} min` : ` at ${when}`}`, 'ok');
          return { text: `Reminder set: "${a.text.trim()}" ${m != null ? `in ${m} minutes` : `at ${when}`}.` };
        });
    }
    add('calendar_events', 'List calendar events for the next N days (default 7).', { days: { type: 'number' } }, [], async (a) => { const days = Math.min(Math.max(Number(a.days) || 7, 1), 31), from = now(), to = new Date(from.getTime() + days * 864e5); const out = []; for (const c of ha.calendars) for (const ev of await ha.calendarEvents(c, from.toISOString(), to.toISOString())) out.push(`${ev.start?.dateTime ?? ev.start?.date} | ${ev.summary} (${c})`); return { text: out.sort().join('\n') || 'Nothing in that window.' }; });
  }

}
