
// Home Assistant client for the shell server (REST). Reads feed the Home "Upcoming" card; writes are explicit,
// need a named actor, and are reported to `audit` BEFORE the request is sent. Never logs the token.
// The Home Assistant add-on: the address comes from neon.json, the long-lived token from Settings > Tokens ("homeassistant"), read on every request
// so a token pasted later works without a restart. Returns null when the add-on is off or has no address.
export function loadHaConfig({ config, tokenStore }) {
  if (!config.addons?.homeAssistant || !config.homeAssistant?.url) return null;
  // modules.json "homeAssistant" (hand-written) adds: reminders { script, profiles } for remind_me, and extraTools (your own HA scripts and intents; see serve.mjs)
  const extra = config.modules?.homeAssistant ?? {};
  return { base: config.homeAssistant.url.replace(/\/$/, ''), token: () => tokenStore?.get?.('homeassistant') ?? '', todos: config.homeAssistant.todoLists ?? [], calendars: config.homeAssistant.calendars ?? [],
    reminders: extra.reminders?.script ? { script: String(extra.reminders.script), profiles: Array.isArray(extra.reminders.profiles) ? extra.reminders.profiles.map(String).slice(0, 12) : [] } : null,
    extraTools: extra.extraTools && typeof extra.extraTools === 'object' ? extra.extraTools : {} };
}

export const DEFAULTS = {
  todos: [],
  calendars: [],
};

const toMs = (v) => (v == null ? null : Date.parse(v.length === 10 ? `${v}T12:00:00` : v));

export class HomeAssistant {
  constructor({ base, token, fetchImpl = fetch, audit = () => {}, todos = DEFAULTS.todos, calendars = DEFAULTS.calendars, reminders = null }) {
    this.reminders = reminders && /^[a-z0-9_]{1,60}$/.test(reminders.script) ? reminders : null;
    Object.assign(this, { base, fetchImpl, audit, todos, calendars }); this.#token = token;
  }
  #token;
  async #req(method, path, body) {
    const r = await this.fetchImpl(this.base + path, { method, headers: { authorization: `Bearer ${typeof this.#token === 'function' ? this.#token() : this.#token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`Home Assistant ${method} ${path.split('?')[0]} failed: ${r.status}`);
    const t = await r.text(); return t ? JSON.parse(t) : null;
  }

  // ---- reads
  async todoItems(entity, status = ['needs_action']) {
    const out = await this.#req('POST', '/api/services/todo/get_items?return_response', { entity_id: entity, status });
    return out?.service_response?.[entity]?.items ?? [];
  }
  async calendarEvents(entity, startIso, endIso) {
    return this.#req('GET', `/api/calendars/${entity}?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}`);
  }
  // Everything the user has coming up, soonest first; undated todos come last. Failed sources are reported, not fatal.
  async upcoming({ now = new Date(), days = 7 } = {}) {
    const end = new Date(now.getTime() + days * 864e5), items = [], problems = [];
    await Promise.all([
      ...this.todos.map(async (e) => { try { for (const i of await this.todoItems(e)) items.push({ kind: 'todo', source: e, uid: i.uid, title: i.summary, dueMs: toMs(i.due), allDay: !!i.due && i.due.length === 10 }); } catch (x) { problems.push(`${e}: ${x.message}`); } }),
      ...this.calendars.map(async (e) => { try { for (const ev of await this.calendarEvents(e, now.toISOString(), end.toISOString())) { const s = ev.start?.dateTime ?? ev.start?.date; items.push({ kind: 'event', source: e, title: ev.summary, dueMs: toMs(s), allDay: !ev.start?.dateTime }); } } catch (x) { problems.push(`${e}: ${x.message}`); } }),
    ]);
    items.sort((a, b) => (a.dueMs ?? Infinity) - (b.dueMs ?? Infinity) || a.title.localeCompare(b.title));
    return { items, problems, overdue: items.filter((i) => i.dueMs != null && i.dueMs < now.getTime() && !i.allDay && i.kind === 'todo').length };
  }

  // ---- writes (explicit; actor required; audited first)
  async #write(op, actor, target, path, body) {
    if (!actor || typeof actor !== 'string') throw new Error('Home Assistant writes need a named actor');
    this.audit({ at: new Date().toISOString(), actor, op, target });
    return this.#req('POST', path, body);
  }
  todoAdd(actor, entity, summary, { dueDate, dueDatetime, description } = {}) {
    return this.#write('todo.add_item', actor, entity, '/api/services/todo/add_item', { entity_id: entity, item: summary, ...(dueDate ? { due_date: dueDate } : {}), ...(dueDatetime ? { due_datetime: dueDatetime } : {}), ...(description ? { description } : {}) });
  }
  // A reminder through your own Home Assistant script (modules.json homeAssistant.reminders.script): it gets message plus minutes_from_now or when.
  remind(actor, message, { minutes, when } = {}) {
    if (!this.reminders) throw new Error('reminders are not set up (modules.json: homeAssistant.reminders.script)');
    return this.#write(`script.${this.reminders.script}`, actor, message.slice(0, 80), `/api/services/script/${this.reminders.script}`, { message, ...(minutes ? { minutes_from_now: minutes } : { when }) });
  }
  todoComplete(actor, entity, item) {
    return this.#write('todo.complete', actor, `${entity}:${item}`, '/api/services/todo/update_item', { entity_id: entity, item, status: 'completed' });
  }
  todoPark(actor, entity, item, dueDate) { // postpone: move the due date (YYYY-MM-DD)
    return this.#write('todo.park', actor, `${entity}:${item}->${dueDate}`, '/api/services/todo/update_item', { entity_id: entity, item, due_date: dueDate });
  }
  calendarCreate(actor, entity, { summary, start, end, description }) {
    return this.#write('calendar.create_event', actor, entity, '/api/services/calendar/create_event', { entity_id: entity, summary, start_date_time: start, end_date_time: end, ...(description ? { description } : {}) });
  }
}
