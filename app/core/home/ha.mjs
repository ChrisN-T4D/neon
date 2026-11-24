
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
  constructor({ base, token, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket, audit = () => {}, todos = DEFAULTS.todos, calendars = DEFAULTS.calendars, reminders = null }) {
    this.reminders = reminders && /^[a-z0-9_]{1,60}$/.test(reminders.script) ? reminders : null;
    Object.assign(this, { base, fetchImpl, WebSocketImpl, audit, todos, calendars }); this.#token = token;
  }
  #token;
  async #req(method, path, body) {
    const r = await this.fetchImpl(this.base + path, { method, headers: { authorization: `Bearer ${typeof this.#token === 'function' ? this.#token() : this.#token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`Home Assistant ${method} ${path.split('?')[0]} failed: ${r.status}`);
    const t = await r.text(); return t ? JSON.parse(t) : null;
  }

  // ---- reads
  async search({ query = '', domain = '', offset = 0, limit = 50 } = {}) {
    if (typeof query !== 'string' || query.length > 200) throw new Error('query must be text up to 200 characters');
    if (typeof domain !== 'string' || (domain && !/^[a-z_]+$/.test(domain))) throw new Error('domain must be an entity domain such as automation or sensor');
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('offset must be nonnegative and limit must be 1-100');
    const all = await this.#req('GET', '/api/states');
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (Array.isArray(all) ? all : []).filter((x) => typeof x?.entity_id === 'string' && (!domain || x.entity_id.startsWith(`${domain}.`)))
      .filter((x) => { const text = `${x.entity_id} ${x.attributes?.friendly_name ?? ''}`.toLowerCase(); return words.every((w) => text.includes(w)); })
      .map((x) => ({ id: x.entity_id, name: String(x.attributes?.friendly_name ?? x.entity_id), state: x.state, unit: x.attributes?.unit_of_measurement ?? null }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { total: matches.length, offset, entities: matches.slice(offset, offset + limit), nextOffset: offset + limit < matches.length ? offset + limit : null };
  }
  async entity(entity) {
    if (typeof entity !== 'string' || !/^[a-z_]+\.[a-z0-9_]+$/.test(entity)) throw new Error('entity must be a full entity id such as sensor.kitchen_temperature');
    return this.#req('GET', `/api/states/${encodeURIComponent(entity)}`);
  }
  async automationConfig(entity) {
    if (typeof entity !== 'string' || !/^automation\.[a-z0-9_]+$/.test(entity)) throw new Error('entity must be an automation.* entity id');
    // The editor's REST endpoint only reads automations.yaml. The runtime command also
    // covers packages, includes and automations without an editor id; it never executes one.
    const url = new URL(`${this.base}/api/websocket`); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return new Promise((resolve, reject) => {
      const ws = new this.WebSocketImpl(url.href); let done = false;
      const finish = (error, value) => {
        if (done) return; done = true; clearTimeout(timer);
        try { ws.close(); } catch { /* a failed handshake may already be closed */ }
        if (error) reject(new Error(error)); else resolve(value);
      };
      const timer = setTimeout(() => finish('Home Assistant automation lookup timed out'), 10000);
      ws.addEventListener('error', () => finish('Home Assistant WebSocket connection failed'));
      ws.addEventListener('close', () => finish('Home Assistant WebSocket closed before replying'));
      ws.addEventListener('message', (event) => {
        if (done) return;
        try {
          const message = JSON.parse(String(event.data));
          if (message.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: typeof this.#token === 'function' ? this.#token() : this.#token }));
          else if (message.type === 'auth_invalid') finish('Home Assistant refused the token');
          else if (message.type === 'auth_ok') ws.send(JSON.stringify({ id: 1, type: 'automation/config', entity_id: entity }));
          else if (message.type === 'result' && message.id === 1) {
            if (!message.success) finish(`Home Assistant automation lookup failed (${message.error?.code ?? 'unknown error'})`);
            else if (!message.result?.config) finish('Home Assistant has no runtime definition for this automation');
            else finish(null, message.result.config);
          }
        } catch { finish('Home Assistant automation lookup received an invalid reply'); }
      });
    });
  }
  async todoItems(entity, status = ['needs_action']) {
    const out = await this.#req('POST', '/api/services/todo/get_items?return_response', { entity_id: entity, status });
    return out?.service_response?.[entity]?.items ?? [];
  }
  async calendarEvents(entity, startIso, endIso) {
    return this.#req('GET', `/api/calendars/${entity}?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}`);
  }
  // Every automation Home Assistant has: its name, whether it is on, and when it last ran. Read-only, from the states. Home Assistant's own Assist list (the
  // entities the owner exposed to assistants) is a separate wall that hides automations unless they were exposed; this reads past it and cannot change anything.
  async automations() {
    const all = await this.#req('GET', '/api/states');
    return (Array.isArray(all) ? all : []).filter((x) => typeof x?.entity_id === 'string' && x.entity_id.startsWith('automation.'))
      .map((x) => ({ id: x.entity_id, name: String(x.attributes?.friendly_name ?? x.entity_id).replace(/\p{Cc}/gu, ' ').slice(0, 120), state: String(x.state ?? 'unknown'), lastTriggered: x.attributes?.last_triggered ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name));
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
