// Settings > Connections: for each MCP server or connection the gateway serves, who may use each kind of permission (all engines, only the
// local model, nobody) and whether it asks first. This is the user's choice, made in Settings (an assistant has no way to write it), and
// enforced in the gateway on every call and again when an approved card runs. It never lifts a secret wall or any other refusal:
// "don't ask" only skips ROUTINE approval cards (see isGuardCard for the ones that stay).
import { readFileSync, writeFileSync, renameSync, mkdirSync, copyFileSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export const WHO = ['all', 'local', 'off'];
export const ASK = ['normal', 'always', 'never'];
const RANK = { all: 0, local: 1, off: 2 };

// connection, label, [type, label, tools, warning shown beside "don't ask"]
const BUILTIN = [
  ['files', 'Files and commands', [
    ['read', 'Look: read, list and search files; look-only commands', 'read_file list_dir find_files search_files git_info list_nodes'],
    ['change', 'Change: write and delete files; every other command', 'write_file edit_file delete_file undo_change', 'Every command and file change runs without a card, including deletions and changes to this Neon\'s own code. Pushes, deploys and scripts you must read first still ask.'],
  ]],
  ['sandbox', 'Sandbox', [
    ['run', 'Run code in a throwaway workspace', 'sandbox_put sandbox_get sandbox_list sandbox_clean'],
    ['network', 'Run code with network access', '', 'Sandbox code reaches the network without asking.'],
  ]],
  ['web', 'Web search', [['read', 'Search and read public web pages', 'web_search web_fetch']]],
  ['browser', 'Headless browser', [['use', 'Open and use web pages', 'browser']]],
  ['nextcloud', 'Nextcloud', [
    ['read', 'List and read files', 'nc_ls nc_cat'],
    ['change', 'Upload, move and organize', 'nc_organize nc_put mark_not_student_data', 'Files are uploaded and moved without asking.'],
  ]],
  ['email', 'Email', [
    ['read', 'Read mail', 'email_accounts email_search email_read email_labels'],
    ['organize', 'Label, archive and trash mail', 'email_organize', 'Mail is moved and trashed without asking.'],
    ['send', 'Send mail', 'email_send', 'Mail goes out without you seeing it first.'],
  ]],
  ['calendar', 'Calendar', [
    ['read', 'Read events', 'calendar_events'],
    ['change', 'Add, change and delete events', 'calendar_add calendar_change calendar_delete', 'Events change without asking.'],
  ]],
  ['homeassistant', 'Home Assistant', [
    ['read', 'Read states and automations', 'ha_search ha_entity ha_automation ha_automations ha_automation_editor'],
    ['control', 'Control devices', 'ha_climate_set', 'Includes doors, garage, locks and covers.'],
    ['automations', 'Edit and switch automations', 'ha_automation_save ha_automation_enabled'],
  ]],
  ['todos', 'To-dos and reminders', [['read', 'Read lists', 'todo_list'], ['change', 'Add, complete and remind', 'todo_add todo_complete remind_me']]],
  ['desktop', 'PC screen and apps', [
    ['look', 'See apps and the screen', 'desktop_look desktop_see', 'A cloud engine reads your screen without asking.'],
    ['act', 'Click and type', 'desktop_act', 'The assistant clicks and types on your PC without asking.'],
  ]],
  ['railway', 'Railway', [['read', 'Queries', ''], ['change', 'Changes', '', 'Live services change without asking.']]],
  ['credentials', 'Stored credentials', [['list', 'See credential names', 'list_credentials'], ['use', 'Run a command with a credential', '', 'Credential commands run without asking.']]],
  ['projects', 'Projects and checklists', [
    ['read', 'Read', 'project_list checklist_show'],
    ['change', 'Create and change', 'project_create project_update project_remove checklist_add checklist_tick checklist_edit checklist_now'],
  ]],
  ['goals', 'Goals', [['read', 'Read', 'goals_list objective_card_children'], ['change', 'Create and change', 'goal_add goal_update objective_add objective_update objective_remove objective_link_card objective_unlink_card objective_send']]],
  ['schedules', 'Schedules', [['read', 'Read', 'schedule_list'], ['change', 'Create, change and run', 'schedule_add schedule_update schedule_remove schedule_pause schedule_run']]],
  ['skills', 'Skills', [['read', 'Read', 'skill_list skill_get'], ['change', 'Save and remove', 'skill_save skill_remove', 'Skills change without you reading them first.']]],
  ['neon', 'Neon tools', [['use', 'Previews, documents, CAD, research, lab map', 'preview_media cad_build cad_look document_tools document_tool research_folder lab_map']]],
  ['roomorg', 'Room organizer', [['read', 'Read', 'roomorg_room_state roomorg_next_question roomorg_item_list roomorg_export'], ['change', 'Record and change', '']]],
];

// Servers Neon wires up itself. Any other upstream server is one the user added; its id gets a prefix so it can never merge with these.
const SERVERS = {
  homeassistant: { label: 'Home Assistant', types: { read: 'Read states and automations', control: 'Control devices' } },
  phone: { label: 'Phone', types: { notify: 'Notify and speak', control: 'Ring, torch, apps, timers and alarms', info: 'Battery and location', sms: 'Send text messages', private: 'Read notifications, clipboard and screen', read: 'Other lookups', change: 'Other actions', confirm: 'Other sensitive actions' } },
  vault: { label: 'Vault', types: { read: 'Search and read notes', change: 'Change notes' } },
  memory: { label: 'Memory', types: { read: 'See pending proposals', propose: 'Propose a fact' } },
  board: { label: 'Board', types: { read: 'Read cards', change: 'Create and change cards', delete: 'Delete cards' } },
};
const PHONE = { phone_notify: 'notify', phone_speak: 'notify', phone_ring: 'control', phone_torch: 'control', phone_launch_app: 'control', phone_set_timer: 'control', phone_set_alarm: 'control', phone_battery: 'info', phone_location: 'info', phone_send_sms: 'sms', phone_read_notifications: 'private', phone_clipboard_get: 'private', phone_screen_context: 'private' };

// Not configurable: these are how an assistant asks for, checks and gives back elevation, which has its own card and code.
export const EXEMPT = new Set(['elevation_status', 'request_elevation', 'end_elevation', 'elevation_grant']);
const ALIAS = { browser_open: 'browser' }; // the name the browser's approval card runs under
const WARN = new Map(BUILTIN.flatMap(([conn, , types]) => types.map(([type, , , warn]) => [`${conn}.${type}`, warn])));
const LABELS = new Map(BUILTIN.flatMap(([conn, label, types]) => types.map(([type, typeLabel]) => [`${conn}.${type}`, [label, typeLabel]])));

const ref = (conn, type, { label, typeLabel, defaultWho = 'all' } = {}) => {
  const known = LABELS.get(`${conn}.${type}`);
  return { key: `${conn}.${type}`, conn, type, label: label ?? known?.[0] ?? conn, typeLabel: typeLabel ?? known?.[1] ?? type, defaultWho, warn: WARN.get(`${conn}.${type}`) };
};
const BY_TOOL = new Map(BUILTIN.flatMap(([conn, , types]) => types.flatMap(([type, , tools]) => tools.split(' ').filter(Boolean).map((t) => [t, [conn, type]]))));

function upstreamRef(name, t) {
  const server = String(t.server), known = Object.hasOwn(SERVERS, server) ? SERVERS[server] : null;
  const byTier = t.tier === 'read' ? 'read' : t.tier === 'confirm' ? 'confirm' : 'change';
  let type = byTier;
  if (server === 'phone' && PHONE[name]) type = PHONE[name];
  else if (server === 'homeassistant') type = t.tier === 'read' ? 'read' : 'control';
  else if (server === 'vault') type = t.tier === 'read' ? 'read' : 'change';
  else if (server === 'memory') type = t.tier === 'read' ? 'read' : 'propose';
  else if (server === 'board') type = byTier === 'confirm' ? 'delete' : byTier;
  const typeLabel = known?.types[type] ?? { read: 'Look-only tools', change: 'Tools that change things', confirm: 'Sensitive tools' }[type] ?? type;
  // A tool shipped as local-only keeps its own row, so that default survives beside its server's open tools.
  const split = !!t.localOnly && !(server === 'phone' && type === 'private');
  return ref(known ? server : `srv-${server}`, split ? `private-${type}` : type, { label: known?.label ?? server, typeLabel: split ? `${typeLabel} (personal data)` : typeLabel, defaultWho: t.localOnly ? 'local' : 'all' });
}

// Every combination of types one tool can need, the first entry of each being the one whose "ask" setting applies.
export function variantsOf(toolName, t) {
  const name = ALIAS[toolName] ?? toolName;
  if (EXEMPT.has(name)) return [];
  if (t?.fromCatalog) {
    const prefix = name.replace(/_(find|describe|call)$/, ''), extra = { label: String(t.server), defaultWho: t.localOnly ? 'local' : 'all' };
    const read = ref(prefix, 'read', { ...extra, typeLabel: 'Look-only tools' }), change = ref(prefix, 'change', { ...extra, typeLabel: 'Tools that change things' });
    return name.endsWith('_call') ? [[read], [change]] : [[read]];
  }
  if (t?.upstreamCfg) return [[upstreamRef(name, t)]];
  // A command can read whatever it likes, so every kind of run_command also needs the right to look.
  if (name === 'run_command') return [[ref('files', 'read')], [ref('files', 'change'), ref('files', 'read')], [ref('credentials', 'use'), ref('files', 'read')]];
  if (name === 'sandbox_run') return [[ref('sandbox', 'run')], [ref('sandbox', 'network'), ref('sandbox', 'run')]];
  if (name === 'railway_api') return [[ref('railway', 'read')], [ref('railway', 'change')]];
  const hit = BY_TOOL.get(name);
  if (hit) return [[ref(...hit)]];
  if (name.startsWith('roomorg_')) return [[ref('roomorg', 'change')]];
  return [[ref('neon', 'use')]];
}
export const isMapped = (name) => EXEMPT.has(name) || BY_TOOL.has(ALIAS[name] ?? name) || ['run_command', 'sandbox_run', 'railway_api'].includes(name) || name.startsWith('roomorg_');

// info: { commandTier, railwayTier, catalogKind } - what the gateway knows about this particular call. Unknown counts as a change.
export function typesFor(toolName, t, args, info = {}) {
  const v = variantsOf(toolName, t);
  if (v.length < 2) return v[0] ?? null;
  if (toolName === 'run_command') return v[args?.credential ? 2 : info.commandTier === 'read' ? 0 : 1];
  if (toolName === 'sandbox_run') return v[args?.network ? 1 : 0];
  if (toolName === 'railway_api') return v[info.railwayTier === 'read' ? 0 : 1];
  return v[info.catalogKind === 'read' ? 0 : 1];
}

// Cards that "don't ask" never skips: each one is the only moment the user hears about something other than routine use.
// A push or deploy always gets a card, whatever "don't ask" says (devices tool and credential commands share this).
export const isDeploy = (command) => /\bgit\b[\s\S]*\bpush\b|\brailway\b[\s\S]*\b(up|deploy|redeploy)\b|\b(vercel|netlify|flyctl|fly)\b[\s\S]*\b(deploy|publish)\b/i.test(String(command ?? ''));
export function isGuardCard(tool, args = {}) {
  if (tool === 'run_command' && isDeploy(args.command)) return true;
  if (tool === 'elevation_grant' || tool === 'mark_not_student_data') return true;
  if (args.studentOverride || args.fromPrivate || args.intoPrivate || args.leaves || args.reviewSha) return true; // private data going somewhere new; a script to review
  return tool === 'project_update' && args.changes?.local === false; // opens a private project to cloud engines
}

// Tools whose handler already shows its own card, with better words than a generic one: "always ask" changes nothing for them.
const OWN_CARD = new Set(['desktop_act', 'email_organize', 'email_send', 'calendar_add', 'calendar_change', 'calendar_delete', 'project_create', 'project_update', 'project_remove', 'skill_save', 'skill_remove', 'nc_organize', 'nc_put', 'mark_not_student_data', 'research_folder']);
export const alwaysHasCard = (tool, args, caller) => OWN_CARD.has(tool) || ((tool === 'desktop_look' || tool === 'desktop_see') && caller?.class !== 'local') || (tool === 'sandbox_run' && !!args?.network);

export const allows = (who, cls) => who === 'all' || (who === 'local' && cls === 'local');
export const refusalText = (tool, g) => g.who === 'off'
  ? `refused: ${g.whoRef.label} > ${g.whoRef.typeLabel} is turned off in Settings > Connections. Do not retry; tell the user.`
  : `refused: ${tool} is available in Private mode only, because ${g.whoRef.label} > ${g.whoRef.typeLabel} is set to the local model only in Settings > Connections. Do not retry; tell the user.`;

const bad = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const isKey = (k) => { const [c, t, ...rest] = String(k).split('.'); return !rest.length && ID.test(c) && ID.test(t ?? ''); };
function parse(text) {
  const doc = JSON.parse(text);
  if (doc?.version !== 1 || typeof doc.choices !== 'object' || !doc.choices || Array.isArray(doc.choices)) throw new Error('not a connection settings file');
  for (const [k, v] of Object.entries(doc.choices)) {
    if (!isKey(k) || typeof v !== 'object' || !v || (v.who !== undefined && !WHO.includes(v.who)) || (v.ask !== undefined && !ASK.includes(v.ask))) throw new Error(`bad entry ${k}`);
  }
  return doc.choices;
}

// Only what differs from the defaults is stored: { "email.send": { "who": "local", "ask": "always" } }.
export function createConnectionPerms({ file = null, audit = () => {}, now = () => Date.now(), onChange = () => {} } = {}) {
  let choices = {}, problem = null, locked = false, loaded = false, seen = null;
  const sig = () => { if (!file) return ''; try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch (e) { return e.code === 'ENOENT' ? '' : 'unreadable'; } };
  const load = () => {
    seen = sig(); problem = null;
    if (!seen) { choices = {}; locked = false; }
    else {
      try { choices = parse(readFileSync(file, 'utf8')); locked = false; }
      catch (e) {
        // Never fall back to something wider than what the user chose: keep what was in force, or lock cloud engines out until it is fixed.
        locked = !loaded;
        problem = loaded ? `The saved connection settings could not be read (${e.message}). The last good settings stay in force.`
          : `The saved connection settings could not be read (${e.message}). Until you save or reset here, only the local model may use connections.`;
      }
    }
    loaded = true;
  };
  load();
  const whoOf = (r) => { const w = choices[r.key]?.who ?? r.defaultWho; return locked && RANK[w] < RANK.local ? 'local' : w; };
  const askOf = (r) => choices[r.key]?.ask ?? 'normal';
  const write = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try { copyFileSync(file, `${file}.prev`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, choices }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file); seen = sig();
  };
  return {
    refresh() { if (sig() === seen) return false; load(); onChange(); return true; },
    problem: () => problem,
    whoOf, askOf,
    // The setting that decides one call: the strictest "who" among the types it needs, and the "ask" of the first.
    gate(tool, t, args, info) {
      const refs = typesFor(tool, t, args, info); if (!refs) return null;
      const whoRef = refs.reduce((a, r) => (RANK[whoOf(r)] > RANK[whoOf(a)] ? r : a));
      return { ref: refs[0], whoRef, who: whoOf(whoRef), ask: askOf(refs[0]) };
    },
    hidden(tool, t) { const v = variantsOf(tool, t); return v.length > 0 && v.every((refs) => refs.some((r) => whoOf(r) === 'off')); },
    // What Settings shows: only the connections and types that the served tools actually use.
    view(tools) {
      const order = [...BUILTIN.map(([id]) => id), ...Object.keys(SERVERS)], conns = new Map();
      for (const [name, t] of tools) {
        for (const [r] of variantsOf(name, t)) {
          if (!conns.has(r.conn)) conns.set(r.conn, { id: r.conn, label: r.label, types: new Map() });
          const types = conns.get(r.conn).types;
          if (!types.has(r.type)) types.set(r.type, { id: r.type, label: r.typeLabel, who: whoOf(r), ask: askOf(r), defaultWho: r.defaultWho, ...(r.warn ? { warn: r.warn } : {}), tools: [] });
          types.get(r.type).tools.push(name);
        }
      }
      const rank = (id) => (order.includes(id) ? order.indexOf(id) : order.length);
      return [...conns.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.label.localeCompare(b.label)).map((c) => ({ ...c, types: [...c.types.values()] }));
    },
    // changes: [{ conn, type, who?, ask? }]. tools: the served tools, so only rows that exist can be set.
    save(changes, actor, tools) {
      if (!file) bad('connection settings cannot be saved on this Neon');
      if (!Array.isArray(changes) || !changes.length || changes.length > 300) bad('changes: a list of 1 to 300 settings');
      const rows = new Map([...tools].flatMap(([name, t]) => variantsOf(name, t).map(([r]) => [r.key, r])));
      const next = locked ? {} : structuredClone(choices), changed = [];
      for (const c of changes) {
        const r = rows.get(`${c?.conn}.${c?.type}`); if (!r) bad(`there is no connection setting ${c?.conn}.${c?.type}`);
        if (c.who !== undefined && !WHO.includes(c.who)) bad(`who: one of ${WHO.join(', ')}`);
        if (c.ask !== undefined && !ASK.includes(c.ask)) bad(`ask: one of ${ASK.join(', ')}`);
        const v = { ...next[r.key] };
        if (c.who !== undefined) { if (c.who === r.defaultWho) delete v.who; else v.who = c.who; }
        if (c.ask !== undefined) { if (c.ask === 'normal') delete v.ask; else v.ask = c.ask; }
        if (Object.keys(v).length) next[r.key] = v; else delete next[r.key];
        changed.push(`${r.key}${c.who !== undefined ? ` who=${c.who}` : ''}${c.ask !== undefined ? ` ask=${c.ask}` : ''}`);
      }
      choices = next; write(); locked = false; problem = null; loaded = true;
      audit({ at: new Date(now()).toISOString(), caller: actor, tool: 'connection-perms', op: 'save', summary: changed.join('; ').slice(0, 500) });
      onChange();
    },
    reset(actor) {
      if (!file) bad('connection settings cannot be saved on this Neon');
      try { copyFileSync(file, `${file}.prev`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      rmSync(file, { force: true }); load();
      audit({ at: new Date(now()).toISOString(), caller: actor, tool: 'connection-perms', op: 'reset', summary: 'back to the defaults' });
      onChange();
    },
  };
}
