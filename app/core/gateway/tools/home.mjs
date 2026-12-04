import { bad } from '../util.mjs';
import { redact } from '../../policy/policy.mjs';
import { register as homeWrites } from './home-writes.mjs';

export function register(ctx) {
  const { ha, now, add, log, approve, tools } = ctx;
  // Putting an event on a calendar, on a card. Times are local; a date alone makes an all-day event.
  const calendarAdd = () => {
    const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;
    const later = (s, allDay) => { const d = new Date(`${allDay ? `${s}T00:00` : s}Z`); d.setUTCHours(d.getUTCHours() + (allDay ? 24 : 1)); return d.toISOString().slice(0, allDay ? 10 : 19); };
    const check = (a) => {
      const calendar = a.calendar ?? (ha.calendars.length === 1 ? ha.calendars[0] : null);
      if (!ha.calendars.includes(calendar)) bad(`calendar must be one of ${ha.calendars.join(', ')}`);
      const title = String(a.title ?? '').trim(); if (!title || title.length > 200) bad('title must be 1 to 200 characters');
      const start = String(a.start ?? '').trim().replace(' ', 'T'), allDay = DATE.test(start);
      if (!allDay && !TIME.test(start)) bad('start is YYYY-MM-DD (all day) or YYYY-MM-DD HH:MM, local time');
      if (Number.isNaN(Date.parse(allDay ? start : `${start}Z`))) bad('that start date does not exist');
      const end = a.end ? String(a.end).trim().replace(' ', 'T') : later(start, allDay);
      if ((allDay ? !DATE.test(end) : !TIME.test(end)) || !(Date.parse(allDay ? end : `${end}Z`) > Date.parse(allDay ? start : `${start}Z`))) bad('end must be after start, in the same form (for all-day events, the day after the last one)');
      const description = String(a.description ?? '').trim().slice(0, 1000);
      return { calendar, title, start, end, ...(description ? { description } : {}) };
    };
    add('calendar_add', `Put an event on a calendar (${ha.calendars.join(', ')}), shown on an approval card first. Events cannot be changed or deleted from here.`,
      { calendar: { type: 'string' }, title: { type: 'string' }, start: { type: 'string', description: 'YYYY-MM-DD HH:MM local time, or YYYY-MM-DD for all day' }, end: { type: 'string', description: 'Same form (default: one hour, or one day)' }, description: { type: 'string' } }, ['title', 'start'],
      async (a, caller) => { const clean = check(a); const r = await approve(caller, 'calendar_add', clean, null); log(caller, 'calendar_add', 'asked', `${clean.calendar} ${clean.start}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; });
    tools.get('calendar_add').say = (a) => ({ say: [`Add to ${a.calendar}: ${a.title}`, `${a.start.replace('T', ' ')} to ${a.end.replace('T', ' ')}`, ...(a.description ? [a.description] : [])] });
    tools.get('calendar_add').approved = async (a, caller) => { const c = check(a); await ha.calendarCreate(caller.user, c.calendar, { summary: c.title, start: c.start, end: c.end, description: c.description }); log(caller, 'calendar_add', 'approved', `${c.calendar} ${c.start}`, 'ok'); return `Added "${c.title}" to ${c.calendar}.`; };
  };
  homeWrites(ctx);
  // ---- home (to-dos and calendar), native
  const todos = ha?.todos ?? [];
  if (ha) {
    const read = (name, run) => async (a, caller) => {
      let result; try { result = await run(a); } catch (e) { bad(`${name}: ${String(e.message).slice(0, 200)}`); }
      log(caller, name, 'read', a.entity ?? a.query ?? '', 'ok');
      return { text: redact(JSON.stringify(result, (key, value) => /^(?:password|token|access_token|api_key|authorization|secret|webhook_id)$/i.test(key) ? '[redacted]' : value, 2)) };
    };
    add('ha_search', 'Search ALL Home Assistant entities directly, including unexposed sensors, switches, helpers, scripts and automations. No Assist exposure needed. Searches name and entity id; all query words must match. Omit query to list, optionally filter by domain. Returns current states and paginated results; use ha_entity for attributes and ha_automation for automation logic. Read-only.',
      { query: { type: 'string' }, domain: { type: 'string', description: 'Optional domain, e.g. automation, sensor, script' }, offset: { type: 'integer' }, limit: { type: 'integer', description: '1-100; default 50' } }, [], read('ha_search', (a) => ha.search(a)));
    add('ha_entity', 'Read one Home Assistant entity: current state, all attributes and timestamps, whether exposed to Assist or not. Find its full entity id with ha_search. Read-only.',
      { entity: { type: 'string' } }, ['entity'], read('ha_entity', (a) => ha.entity(a.entity)));
    add('ha_automation', 'Read a loaded automation definition (triggers, conditions, actions or blueprint inputs) directly from Home Assistant, including YAML packages. Use ha_search or ha_automations to find the automation.* entity id. No exposure needed. Does not run or change it.',
      { entity: { type: 'string' } }, ['entity'], read('ha_automation', (a) => ha.automationConfig(a.entity)));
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
    if (ha.calendars?.length) calendarAdd();
    add('calendar_events', 'List calendar events for the next N days (default 7).', { days: { type: 'number' } }, [], async (a) => { const days = Math.min(Math.max(Number(a.days) || 7, 1), 31), from = now(), to = new Date(from.getTime() + days * 864e5); const out = []; for (const c of ha.calendars) for (const ev of await ha.calendarEvents(c, from.toISOString(), to.toISOString())) out.push(`${ev.start?.dateTime ?? ev.start?.date} | ${ev.summary} (${c})`); return { text: out.sort().join('\n') || 'Nothing in that window.' }; });
    add('ha_automations', "List all Home Assistant automations: name, on/off, and when each last ran. Read-only; no Assist exposure needed. Use ha_automation to inspect triggers, conditions and actions. Optional filter: text the name or id must contain.",
      { filter: { type: 'string', description: 'Only automations whose name or id contains this text (case-insensitive)' } }, [],
      async (a, caller) => {
        const f = typeof a.filter === 'string' ? a.filter.trim().slice(0, 80).toLowerCase() : '';
        let list; try { list = await ha.automations(); } catch (e) { bad(`ha_automations: ${String(e.message).slice(0, 160)}`); }
        const hit = f ? list.filter((x) => x.name.toLowerCase().includes(f) || x.id.toLowerCase().includes(f)) : list;
        log(caller, 'ha_automations', 'read', f, 'ok');
        const ran = (iso) => { const m = iso ? Math.round((now().getTime() - Date.parse(iso)) / 60000) : NaN; return !Number.isFinite(m) ? 'never ran' : `last ran ${m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`}`; };
        if (!hit.length) return { text: f ? `No automation matches "${f}" (Home Assistant has ${list.length}).` : 'Home Assistant has no automations.' };
        const rows = hit.slice(0, 150).map((x) => `${x.state.padEnd(3)} ${x.name} (${x.id}; ${ran(x.lastTriggered)})`);
        return { text: `${hit.length} automation${hit.length === 1 ? '' : 's'}${f ? ` matching "${f}"` : ''} (${hit.filter((x) => x.state === 'on').length} on):\n${rows.join('\n')}${hit.length > 150 ? `\n... and ${hit.length - 150} more: narrow it with filter` : ''}` };
      });
  }

}
