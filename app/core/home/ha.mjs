import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const configVersion = (config) => createHash('sha256').update(JSON.stringify(config)).digest('hex');
const validateAutomationId = (id) => { if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(id)) throw new Error('id must be a configuration id (letters, digits, underscore or hyphen), not an entity id'); };
export function validateAutomationSave({ id, config, expected_version }) {
  validateAutomationId(id);
  if (!config || typeof config !== 'object' || Array.isArray(config) || JSON.stringify(config).length > 60000) throw new Error('config must be a complete automation object up to 60000 characters');
  if (typeof config.alias !== 'string' || !config.alias.trim()) throw new Error('config.alias is required');
  if (config.id != null && config.id !== id) throw new Error('config.id must match id');
  if (!config.use_blueprint && (!Array.isArray(config.triggers ?? config.trigger) || !Array.isArray(config.actions ?? config.action))) throw new Error('config needs triggers and actions arrays, or use_blueprint');
  if (expected_version !== null && (typeof expected_version !== 'string' || !/^[a-f0-9]{64}$/.test(expected_version))) throw new Error('expected_version must come from ha_automation_editor; null only creates a new automation');
}
export function validateClimate({ entity, hvac_mode, temperature, target_temp_low, target_temp_high }) {
  if (typeof entity !== 'string' || !/^climate\.[a-z0-9_]+$/.test(entity)) throw new Error('Give one climate.* entity');
  if (hvac_mode != null && !['off', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only'].includes(hvac_mode)) throw new Error('Invalid HVAC mode');
  if (temperature == null && target_temp_low == null && target_temp_high == null && hvac_mode == null) throw new Error('Give hvac_mode or a temperature');
  for (const v of [temperature, target_temp_low, target_temp_high]) if (v != null && (typeof v !== 'number' || !Number.isFinite(v))) throw new Error('Temperatures must be finite numbers in Home Assistant configured units');
  if ((target_temp_low == null) !== (target_temp_high == null) || (target_temp_low != null && (temperature != null || target_temp_low > target_temp_high))) throw new Error('Give either temperature or an ordered target_temp_low/high pair');
}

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
  constructor({ base, token, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket, audit = () => {}, todos = DEFAULTS.todos, calendars = DEFAULTS.calendars, reminders = null, backupDir = null }) {
    this.reminders = reminders && /^[a-z0-9_]{1,60}$/.test(reminders.script) ? reminders : null;
    Object.assign(this, { base, fetchImpl, WebSocketImpl, audit, todos, calendars, backupDir }); this.#token = token;
  }
  #token;
  #saving = new Set();
  async #req(method, path, body) {
    const r = await this.fetchImpl(this.base + path, { method, headers: { authorization: `Bearer ${typeof this.#token === 'function' ? this.#token() : this.#token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw Object.assign(new Error(`Home Assistant ${method} ${path.split('?')[0]} failed: ${r.status}`), { status: r.status });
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

  // One command over the WebSocket API, for what Home Assistant has no REST call for.
  #command(message, what) {
    const url = new URL(`${this.base}/api/websocket`); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return new Promise((resolve, reject) => {
      const ws = new this.WebSocketImpl(url.href); let done = false;
      const finish = (error, value) => {
        if (done) return; done = true; clearTimeout(timer);
        try { ws.close(); } catch { /* a failed handshake may already be closed */ }
        if (error) reject(new Error(error)); else resolve(value);
      };
      const timer = setTimeout(() => finish(`Home Assistant ${what} timed out; check whether it happened before trying again`), 15000);
      ws.addEventListener('error', () => finish('Home Assistant WebSocket connection failed'));
      ws.addEventListener('close', () => finish('Home Assistant WebSocket closed before replying'));
      ws.addEventListener('message', (event) => {
        if (done) return;
        try {
          const m = JSON.parse(String(event.data));
          if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: typeof this.#token === 'function' ? this.#token() : this.#token }));
          else if (m.type === 'auth_invalid') finish('Home Assistant refused the token');
          else if (m.type === 'auth_ok') ws.send(JSON.stringify({ id: 1, ...message }));
          else if (m.type === 'result' && m.id === 1) { if (m.success) finish(null, m.result ?? null); else finish(`Home Assistant ${what} failed: ${String(m.error?.message ?? m.error?.code ?? 'unknown error').slice(0, 200)}`); }
        } catch { finish(`Home Assistant ${what} received an invalid reply`); }
      });
    });
  }

  // ---- writes (explicit; actor required; audited first)
  async editorAutomation(id) {
    validateAutomationId(id);
    try {
      const config = await this.#req('GET', `/api/config/automation/config/${encodeURIComponent(id)}`);
      return { id, editable: true, version: configVersion(config), config };
    } catch (e) {
      if (e.status !== 404) throw e;
      const all = await this.#req('GET', '/api/states');
      const existing = all.find((x) => x.entity_id?.startsWith('automation.') && x.attributes?.id === id);
      return { id, editable: !existing, version: null, config: null, source: existing ? 'package_or_include' : 'new', entity: existing?.entity_id ?? null };
    }
  }
  async saveAutomation(actor, { id, config, expected_version }) {
    if (this.#saving.has(id)) throw new Error('Another save of this automation is in progress; read it again before retrying');
    this.#saving.add(id);
    try { return await this.#saveAutomation(actor, { id, config, expected_version }); }
    finally { this.#saving.delete(id); }
  }
  async #saveAutomation(actor, { id, config, expected_version }) {
    validateAutomationSave({ id, config, expected_version });
    if (!actor) throw new Error('Home Assistant writes need a named actor');
    if (!this.backupDir) throw new Error('Automation backup directory is not configured');
    const before = await this.editorAutomation(id);
    if (!before.editable) throw new Error('This automation is defined in a package/include. Create a replacement under a NEW id and disable the old automation with ha_automation_enabled; do not shadow its id.');
    if (before.version !== expected_version) throw new Error('Automation changed or id already exists. Read ha_automation_editor again and review before retrying.');
    mkdirSync(this.backupDir, { recursive: true, mode: 0o700 });
    const backup = `${Date.now()}-${randomUUID()}.json`;
    writeFileSync(join(this.backupDir, backup), JSON.stringify({ id, before: before.config, after: config, at: new Date().toISOString() }, null, 2), { mode: 0o600, flag: 'wx' });
    await this.#write('automation.save', actor, id, `/api/config/automation/config/${encodeURIComponent(id)}`, { ...config, id });
    const saved = await this.editorAutomation(id);
    if (!saved.config) throw new Error('Home Assistant accepted the write but read-back found no saved configuration; inspect before retrying');
    return { id, saved: true, version: saved.version, backup, note: 'Saved through Home Assistant and read back. Check ha_automations for loaded state; enabled does not mean actions have run.' };
  }
  async setAutomationEnabled(actor, entity, enabled) {
    if (typeof entity !== 'string' || !/^automation\.[a-z0-9_]+$/.test(entity) || typeof enabled !== 'boolean') throw new Error('Give one automation.* entity and enabled boolean');
    await this.entity(entity);
    await this.#write('automation.enabled', actor, entity, `/api/services/automation/turn_${enabled ? 'on' : 'off'}`, { entity_id: entity, ...(!enabled ? { stop_actions: true } : {}) });
    return this.entity(entity);
  }
  async setClimate(actor, { entity, hvac_mode, temperature, target_temp_low, target_temp_high }) {
    validateClimate({ entity, hvac_mode, temperature, target_temp_low, target_temp_high });
    const before = await this.entity(entity), attr = before.attributes ?? {};
    if (hvac_mode != null && !attr.hvac_modes?.includes(hvac_mode)) throw new Error('That HVAC mode is not supported by this thermostat');
    for (const value of [temperature, target_temp_low, target_temp_high].filter((x) => x != null)) {
      if ((Number.isFinite(attr.min_temp) && value < attr.min_temp) || (Number.isFinite(attr.max_temp) && value > attr.max_temp)) throw new Error('Temperature is outside this thermostat range');
    }
    const data = { entity_id: entity, ...(hvac_mode != null ? { hvac_mode } : {}), ...(temperature != null ? { temperature } : {}), ...(target_temp_low != null ? { target_temp_low, target_temp_high } : {}) };
    const service = temperature != null || target_temp_low != null ? 'set_temperature' : 'set_hvac_mode';
    await this.#write(`climate.${service}`, actor, entity, `/api/services/climate/${service}`, data);
    return this.entity(entity);
  }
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
  // recurrenceId: only that occurrence of a repeating event; without it the whole event (or series).
  async calendarDelete(actor, entity, { uid, recurrenceId }) {
    if (!actor || typeof actor !== 'string') throw new Error('Home Assistant writes need a named actor');
    this.audit({ at: new Date().toISOString(), actor, op: 'calendar.delete_event', target: entity });
    return this.#command({ type: 'calendar/event/delete', entity_id: entity, uid, ...(recurrenceId ? { recurrence_id: recurrenceId } : {}) }, 'calendar delete');
  }
  async calendarUpdate(actor, entity, { uid, recurrenceId, summary, start, end, description, location }) {
    if (!actor || typeof actor !== 'string') throw new Error('Home Assistant writes need a named actor');
    this.audit({ at: new Date().toISOString(), actor, op: 'calendar.update_event', target: entity });
    return this.#command({ type: 'calendar/event/update', entity_id: entity, uid, ...(recurrenceId ? { recurrence_id: recurrenceId } : {}), event: { summary, dtstart: start, dtend: end, ...(description ? { description } : {}), ...(location ? { location } : {}) } }, 'calendar change');
  }
  calendarCreate(actor, entity, { summary, start, end, description }) {
    const allDay = /^\d{4}-\d{2}-\d{2}$/.test(start);
    return this.#write('calendar.create_event', actor, entity, '/api/services/calendar/create_event', { entity_id: entity, summary, ...(allDay ? { start_date: start, end_date: end } : { start_date_time: start, end_date_time: end }), ...(description ? { description } : {}) });
  }
}
