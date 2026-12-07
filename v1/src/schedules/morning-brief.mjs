// The morning brief. Code collects the facts and the local model only words them, with no tools: left to find the facts
// itself, the model hunted through the machine for minutes and never answered.
import { askLocal } from './local-model.mjs';

const PER_SECTION = 12;

const BRIEF_SYSTEM = `You write a short morning brief for one person from the facts given to you.
Use only those facts; never add, guess or advise. One short paragraph, or a few short lines.
Say what is on today first, then what is due or overdue, then what is waiting on the person, then what is failing.
A section that says "none" can be left out or covered in a few words. A section that says it could not be read must be
mentioned as unknown. Plain text, no headings.`;

const pad = (n) => String(n).padStart(2, '0');

// Date and clock time as the owner reads them, whatever zone the server runs in.
function local(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'long',
  }).formatToParts(date).map((x) => [x.type, x.value]));
  const h = Number(p.hour);
  return { day: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday, time: `${h % 12 || 12}:${p.minute} ${h < 12 ? 'AM' : 'PM'}` };
}

// "2026-12-06" plus n days, without time zones getting in the way.
function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const friendly = (entity) => String(entity).split('.').pop().replace(/_/g, ' ');
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 140);

async function ha(conf, token, path, body) {
  const res = await fetch(`${String(conf.url).replace(/\/$/, '')}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Home Assistant answered HTTP ${res.status}`);
  return res.json();
}

async function readEvents(conf, token, now, tz) {
  const today = local(now, tz).day;
  const start = new Date(now.getTime() - 26 * 3600_000).toISOString();
  const end = new Date(now.getTime() + 26 * 3600_000).toISOString();
  const out = [];
  for (const cal of conf.calendars || []) {
    const events = await ha(conf, token, `/api/calendars/${encodeURIComponent(cal)}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    for (const ev of events) {
      if (ev.start?.dateTime) {
        const at = new Date(ev.start.dateTime);
        if (local(at, tz).day !== today) continue;
        out.push({ sort: at.getTime(), line: `${local(at, tz).time} ${clean(ev.summary)} (${friendly(cal)})` });
      } else if (ev.start?.date && ev.start.date <= today && today < (ev.end?.date || addDays(ev.start.date, 1))) {
        out.push({ sort: 0, line: `all day: ${clean(ev.summary)} (${friendly(cal)})` });
      }
    }
  }
  return out.sort((a, b) => a.sort - b.sort).map((e) => e.line);
}

async function readTodos(conf, token, now, tz) {
  const lists = conf.todoLists || [];
  const groups = { overdue: [], today: [], week: [], other: {} };
  if (!lists.length) return groups;
  const data = await ha(conf, token, '/api/services/todo/get_items?return_response', { entity_id: lists, status: ['needs_action'] });
  const today = local(now, tz).day;
  const weekEnd = addDays(today, 7);
  for (const entity of lists) {
    for (const item of data.service_response?.[entity]?.items || []) {
      const due = item.due ? (item.due.length > 10 ? local(new Date(item.due), tz).day : item.due) : null;
      const line = `${clean(item.summary)} (${friendly(entity)}${due ? `, due ${due}` : ''})`;
      if (due && due < today) groups.overdue.push(line);
      else if (due === today) groups.today.push(line);
      else if (due && due <= weekEnd) groups.week.push(line);
      else groups.other[friendly(entity)] = (groups.other[friendly(entity)] || 0) + 1;
    }
  }
  return groups;
}

function section(title, lines) {
  if (lines === null) return `${title}: could not be read`;
  if (!lines.length) return `${title}: none`;
  const more = lines.length > PER_SECTION ? `\n- and ${lines.length - PER_SECTION} more` : '';
  return `${title}:\n${lines.slice(0, PER_SECTION).map((l) => `- ${l}`).join('\n')}${more}`;
}

/**
 * `waiting()` answers { approvals: [text], jobs: [text], notes: number|null }; the caller passes what is failing.
 * Returns { ok, detail, post }. `post` is the chat message; `detail` carries no calendar or to-do text.
 */
export function createMorningBrief({ cfg, tokenStore, waiting, tz, now = () => new Date() }) {
  return async function morningBrief({ failing = [] } = {}) {
    const at = now();
    const conf = cfg.neon.brief?.homeAssistant;
    const problems = [];
    let events = null;
    let todos = null;
    if (!conf?.url) {
      problems.push('no calendar or to-do source is set (brief.homeAssistant in neon.json)');
    } else {
      const token = tokenStore?.get(conf.tokenName || 'homeassistant');
      try {
        if (!token) throw new Error(`no saved token named ${conf.tokenName || 'homeassistant'}`);
        events = await readEvents(conf, token, at, tz);
        todos = await readTodos(conf, token, at, tz);
      } catch (err) {
        problems.push(`calendar and to-dos could not be read (${String(err.message).slice(0, 120)})`);
      }
    }

    const w = await waiting();
    const others = todos ? Object.entries(todos.other).map(([list, n]) => `${n} more open on ${list}`) : [];
    const stamp = local(at, tz);
    const facts = [
      `Today is ${stamp.weekday} ${stamp.day}.`,
      section("Today's calendar", events),
      section('Overdue to-dos', todos && todos.overdue),
      section('To-dos due today', todos && todos.today),
      section('To-dos due in the next 7 days', todos && todos.week),
      ...(others.length ? [`Other open to-dos: ${others.join(', ')}.`] : []),
      section('Waiting for your approval', w.approvals),
      section('Background jobs that failed in the last two days', w.jobs),
      ...(w.notes ? [`Memory notes waiting for review: ${w.notes}`] : []),
      section('Failing checks and schedules', failing),
    ].join('\n\n');

    let text;
    let worded = true;
    try {
      text = await askLocal(cfg.neon.localModel, BRIEF_SYSTEM, facts);
    } catch (err) {
      // The facts are still worth having when the model is down.
      worded = false;
      text = `(The local model could not word this: ${String(err.message).slice(0, 120)})\n\n${facts}`;
    }
    if (!worded) problems.push('the local model did not answer, so the plain list was posted');

    return {
      ok: !problems.length,
      detail: problems.length ? `Posted, but ${problems.join('; ')}.` : 'Posted in the main chat.',
      post: `**Morning brief, ${stamp.weekday}**\n\n${text}`,
    };
  };
}
