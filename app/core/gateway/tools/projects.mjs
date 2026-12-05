// Project tools (docs/NEON-PROJECTS-PLAN.md):
//   project_list   — read-only list of registered projects (id, name, status, local, home, aliases).
//   project_create — propose registering a brand-new project on an approval card; on Approve it adds the project to the
//                    registry (optionally creating its folder + git init, and writing starting files) and opens it with an optional
//                    handoff draft. "Private model only" is decided from evidence (the folder-name rules, or material carried out of a
//                    private conversation), never from the model's say-so, and the card's second button is the other choice.
//   project_update — change a project's name, aliases, status, note or "private model only" (card).
//   project_remove — take a project off the list (card); nothing on disk is touched.
import { HOST_DEVICE, HOST_HOME } from '../../config/host.mjs';
import { posix } from 'node:path';
import { isSecretPath, isStudentPath } from '../../policy/policy.mjs';
import { exceptionLine, mayRemember } from '../../policy/overrides.mjs';
import { bad, trunc } from '../util.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_DRAFT = 4000;
const MAX_FILES = 10, MAX_FILE_BYTES = 100000, SHOWN_ON_CARD = 8000; // private material can only be released to cloud engines if the card shows all of it
const STATUSES = ['active', 'dormant', 'archive'];
const carried = (a) => (a.message?.length ?? 0) + (a.files ?? []).reduce((n, f) => n + f.path.length + f.content.length, 0);
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const slugify = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

export function register({ projects = null, openProject = null, isSourcePrivate = null, rules = null, devices, home, add, approve, log, tools }) {
  if (!projects) return;
  const reg = () => (typeof projects === 'function' ? projects() : projects);
  const homeOf = (dev) => devices?.homeOf?.(dev) ?? home ?? HOST_HOME;
  const expand = (raw, dev) => {
    const s = String(raw ?? '').trim();
    if (!s) bad(`home must be an absolute path on the machine, like ${HOST_HOME}/my-project or ~/my-project`);
    if (/[\u0000-\u001f]/.test(s)) bad('home contains invalid characters');
    const expanded = s === '~' ? homeOf(dev) : s.startsWith('~/') ? `${homeOf(dev)}/${s.slice(2)}` : s;
    if (!expanded.startsWith('/')) bad('home must be an absolute path (starting with / or ~/)');
    if (expanded.split('/').includes('..')) bad('no .. in home path');
    return posix.normalize(expanded).replace(/\/+$/, '') || '/';
  };

  add('project_list', 'List registered Neon projects (id, name, status, local-only flag, home folder and aliases). Use this to find a project before switching to it with open_workspace (workspace "project") or proposing a new one with project_create.',
    { include_archived: { type: 'boolean', description: 'Include archived projects (default false)' } }, [],
    async (a, caller) => {
      const r = reg();
      if (!r) bad('the project registry is not running');
      const list = r.list({ includeArchived: a?.include_archived === true });
      log(caller, 'project_list', 'read', `${list.length} projects`, 'ok');
      if (!list.length) return { text: 'No projects registered.' };
      const lines = list.map((p) => `- ${p.name} (id: ${p.id}, ${p.status}${p.local ? ', local-only' : ''}) — ${p.home.device}:${p.home.path}${p.aliases?.length ? ` [aliases: ${p.aliases.join(', ')}]` : ''}`);
      return { text: lines.join('\n') };
    });

  const checkAliases = (raw) => {
    if (!Array.isArray(raw) || raw.length > 10) bad('aliases must be an array of up to 10 short names');
    const out = raw.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 10);
    if (out.some((x) => x.length > 40)) bad('each alias must be 40 characters or fewer');
    return out;
  };
  const checkFiles = (raw, root, machine) => {
    if (raw == null) return [];
    if (!Array.isArray(raw) || raw.length > MAX_FILES) bad(`files must be a list of up to ${MAX_FILES} { path, content } entries`);
    const base = posix.normalize(homeOf(machine)).replace(/\/+$/, '');
    let total = 0;
    const out = raw.map((f) => {
      const rel = String(f?.path ?? '').trim();
      if (!rel || rel.length > 200 || /^[\/~]/.test(rel) || /[\u0000-\u001f\\]/.test(rel) || rel.split('/').some((x) => !x || x === '.' || x === '..' || x === '.git')) bad(`file path "${rel.slice(0, 80)}" must be a plain path inside the project folder`);
      if (typeof f.content !== 'string') bad(`file ${rel}: content must be text`);
      total += Buffer.byteLength(f.content);
      if (isSecretPath(`${root}/${rel}`)) bad(`refused: ${rel} is behind the secrets wall`);
      return { path: rel, content: f.content };
    });
    if (out.length && !root.startsWith(`${base}/`)) bad(`starting files can only be written inside ${base}/`);
    if (total > MAX_FILE_BYTES) bad('the starting files are over the 100 KB limit together');
    if (new Set(out.map((f) => f.path)).size !== out.length) bad('give each file path once');
    return out;
  };

  const checkCreate = (a, caller) => {
    const r = reg();
    if (!r) bad('the project registry is not running');
    if (caller?.docSession) bad('project_create is not available in a document chat.');
    const name = String(a?.name ?? '').trim();
    if (name.length < 1 || name.length > 80) bad('name must be 1 to 80 characters');
    const id = a?.id != null && String(a.id).trim() !== '' ? String(a.id).trim().toLowerCase() : slugify(name);
    if (!ID.test(id)) bad(`id "${id}" must be 1 to 48 lowercase letters, digits and dashes`);
    const existing = r.get(id);
    if (existing) bad(`project "${id}" already exists (${existing.name}). Use open_workspace with workspace "project" and project "${id}" instead.`);
    const machine = String(a?.machine ?? HOST_DEVICE).trim() || HOST_DEVICE;
    const knownDevices = devices?.known?.() ?? [];
    if (knownDevices.length && !knownDevices.includes(machine)) bad(`unknown machine '${machine}'. Available: ${knownDevices.join(', ')}`);
    const homePath = expand(a?.home, machine);
    if (isSecretPath(homePath)) bad('refused: that folder is behind the secrets wall');
    const clash = r.list({ includeArchived: true }).find((p) => p.home.device === machine && p.home.path === homePath);
    if (clash) bad(`${homePath} on ${machine} is already the home of project "${clash.name}" (${clash.id}). Use open_workspace with workspace "project" and project "${clash.id}" instead.`);
    const createDir = a?.create_dir === true;
    const baseHome = posix.normalize(homeOf(machine)).replace(/\/+$/, '');
    if (createDir && !(homePath.startsWith(`${baseHome}/`) && homePath.length > baseHome.length + 1)) {
      bad(`create_dir only creates folders inside ${baseHome}/ (got ${homePath}).`);
    }
    const aliases = a?.aliases != null ? checkAliases(a.aliases) : [];
    const open = a?.open !== false;
    const message = a?.message == null ? '' : String(a.message).trim();
    if (message.length > MAX_DRAFT) bad(`message must be ${MAX_DRAFT} characters or fewer`);
    const files = checkFiles(a?.files, homePath, machine);
    const reason = a?.reason == null ? '' : String(a.reason).trim().slice(0, 200);
    return { id, name, home: homePath, machine, aliases, create_dir: createDir, open, ...(files.length ? { files } : {}), ...(message ? { message } : {}), ...(reason ? { reason } : {}) };
  };
  // What the card proposes. The model's `local` is only a suggestion: private by default takes a folder-name rule, or material leaving a private conversation.
  const proposePrivacy = (a, c, caller) => {
    const ruleMatch = isStudentPath(c.home) || (c.files ?? []).some((f) => isStudentPath(`${c.home}/${f.path}`));
    const fromPrivate = (caller?.class === 'local' || !!isSourcePrivate?.(caller)) && !!(c.message || c.files);
    const local = ruleMatch || fromPrivate;
    return { ...c, local, ...(ruleMatch ? { ruleMatch } : {}), ...(fromPrivate ? { fromPrivate } : {}), ...(!local && a?.local === true ? { suggested: true } : {}) };
  };
  // The card's second button, or null. Never opens grading records; opening private material needs all of it on the card.
  const otherChoice = (a) => {
    if (!a.local) return 'Private model only';
    if (!mayRemember(a.home) || (a.files ?? []).some((f) => !mayRemember(`${a.home}/${f.path}`))) return null;
    if (a.ruleMatch && (!rules?.addException || !exceptionLine(a.home))) return null;
    if (a.fromPrivate && carried(a) > SHOWN_ON_CARD) return null;
    return 'Not private: cloud allowed';
  };

  add('project_create', 'Propose creating a brand-new registered Neon project via an approval card. Nothing is created until the user approves. Once approved, it registers the project (optionally creating its folder and running git init when create_dir is true), writes any starting files, and, unless open is false, asks the user\'s screen to switch to the new project tab with an optional handoff message prefilled in its chat box. Put plans and notes the new project needs in `files`: a new project\'s own conversation cannot read this one. Whether the project is private (local model only) is the user\'s choice on the card.',
    {
      name: { type: 'string', description: 'Display name of the new project, like "Fall 2027 Lab"' },
      home: { type: 'string', description: `Absolute path to its folder/repo on the machine, like ${HOST_HOME}/new-project or ~/new-project` },
      id: { type: 'string', description: 'Optional lowercase slug id (auto-generated from name if omitted)' },
      machine: { type: 'string', description: `Machine where the folder lives (default ${HOST_DEVICE})` },
      aliases: { type: 'array', items: { type: 'string' }, description: 'Optional short nicknames for finding the project' },
      local: { type: 'boolean', description: 'Only a suggestion shown on the card: set true if the project will hold actual student records. Do not set it for coursework, research planning, IRB paperwork or textbooks with no student records in them.' },
      files: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] }, description: 'Starting text files written into the project folder on approval (up to 10, 100 KB together; existing files are never overwritten)' },
      create_dir: { type: 'boolean', description: 'If true, create the folder and run git init if it is not already a git repo (only inside the user\'s home directory)' },
      open: { type: 'boolean', description: 'Open the new project tab after creation (default true)' },
      message: { type: 'string', description: 'Optional handoff prompt (up to 4000 chars) to prefill in the new project\'s chat box after opening' },
      reason: { type: 'string', description: 'Short reason shown on the approval card' },
    }, ['name', 'home'],
    async (a, caller) => {
      if (caller?.pipeline) bad('refused: project_create needs the user');
      const clean = proposePrivacy(a, checkCreate(a, caller), caller);
      const r = await approve(caller, 'project_create', clean, null);
      log(caller, 'project_create', 'asked', `${clean.id} (${clean.machine}:${clean.home})`, 'asked', { askId: r.ev.id });
      return { text: r.text, ev: r.ev };
    });

  const whyPrivate = (a) => (a.ruleMatch ? 'its folder or a file name matches your private-data rules' : 'it carries material out of a private conversation');
  tools.get('project_create').say = (a) => {
    const alt = otherChoice(a), full = !!a.fromPrivate; // releasing private material: show every word of it
    return {
      say: [
        `Create project "${a.name}" (${a.id})`,
        `Home: ${a.machine}:${a.home}${a.create_dir ? ' (will create folder and run git init if needed)' : ''}`,
        ...(a.local
          ? [`PRIVATE MODEL ONLY, because ${whyPrivate(a)}.`, ...(alt ? [`"${alt}" instead opens it to every assistant${a.ruleMatch ? ' and remembers this folder as not private data' : ''}${full ? ', including the text below' : ''}.`] : [])]
          : ['Open to every assistant.', ...(a.suggested ? ['The assistant suggested keeping it private; nothing in its folder name or this conversation requires that.'] : []), '"Private model only" instead keeps it on your own GPU.']),
        ...(a.aliases?.length ? [`Aliases: ${a.aliases.join(', ')}`] : []),
        ...(a.files ?? []).map((f) => (full ? `File ${f.path}:\n${f.content}` : `File ${f.path} (${Buffer.byteLength(f.content)} bytes): ${trunc(f.content.split('\n').slice(0, 2).join(' ⏎ '), 160)}`)),
        ...(a.open !== false ? [`Then open ${a.name} in Projects${a.message ? ' with a prefilled handoff draft' : ''}.`] : []),
        ...(a.message ? [`Handoff draft: ${full ? a.message : trunc(a.message, 220)}`] : []),
      ],
      ...(alt ? { alt } : {}),
    };
  };

  // Files are new ones only. -> a sentence for the result.
  const writeFiles = async (c, caller) => {
    const done = [], failed = [];
    for (const f of c.files ?? []) {
      const path = `${c.home}/${f.path}`;
      try {
        if (!devices?.writeFile || !devices?.runCommand) throw new Error('no device runner');
        if (!(await devices.runCommand(c.machine, `test ! -e ${q(path)}`, { approved: true, timeout: 15000 }))?.ok) throw new Error('already there, not overwritten');
        await devices.writeFile(c.machine, path, f.content, { by: caller.user }); done.push(f.path);
      } catch (e) { failed.push(`${f.path} (${String(e.message).slice(0, 120)})`); }
    }
    if (done.length && c.create_dir) await devices.runCommand(c.machine, `git -C ${q(c.home)} add -- ${done.map(q).join(' ')} && git -C ${q(c.home)} commit -qm 'Initial project files'`, { approved: true, timeout: 20000 }).catch(() => null);
    return `${done.length ? ` Wrote ${done.join(', ')}.` : ''}${failed.length ? ` NOT written: ${failed.join('; ')}.` : ''}`;
  };

  tools.get('project_create').approved = async (a, caller, opts = {}) => {
    const c = checkCreate(a, caller);
    const flip = !!opts.alt && !!otherChoice(a), local = flip ? !a.local : !!a.local;
    const r = reg();
    if (c.create_dir) {
      if (!devices?.runCommand) bad('cannot create folder: no device runner is wired in');
      const cmd = `mkdir -p ${q(c.home)} && ([ -d ${q(`${c.home}/.git`)} ] || git -C ${q(c.home)} init)`;
      const res = await devices.runCommand(c.machine, cmd, { approved: true, timeout: 15000 });
      if (!res?.ok) bad(`could not create folder ${c.machine}:${c.home}: ${String(res?.output ?? `exit ${res?.code ?? '?'}`).slice(0, 300)}`);
    }
    if (!local && a.ruleMatch) rules.addException(exceptionLine(c.home), 'owner (project card)');
    const created = r.add({ id: c.id, name: c.name, home: { device: c.machine, path: c.home }, aliases: c.aliases, local, status: 'active' });
    log(caller, 'project_create', 'approved', `${created.id} (${created.home.device}:${created.home.path})${local ? ' private' : ''}`, 'ok');
    const wrote = await writeFiles(c, caller);
    let opened = false;
    if (c.open !== false && openProject) {
      const cleared = !local && !!a.fromPrivate; // the user saw all of it on the card and chose cloud
      opened = !!(await openProject(caller, { workspace: 'project', project: created.id, ...(c.message ? { message: c.message } : {}), reason: c.reason || `Open new project ${created.name}` }, ...(cleared ? [{ cleared }] : [])));
    }
    return `Created project "${created.name}" (${created.id}) at ${created.home.device}:${created.home.path}, ${local ? 'private model only' : 'open to every assistant'}.${wrote}${opened ? ` Asked the user's screen to open ${created.name}${c.message ? ' with your handoff note prefilled in its message box' : ''}.` : ''}`;
  };

  const find = (ref) => {
    const r = reg(); if (!r) bad('the project registry is not running');
    const p = r.get(ref) ?? r.byName(ref);
    if (!p) bad(`no project "${String(ref ?? '').slice(0, 80)}". Use project_list.`);
    return p;
  };
  const checkUpdate = (a, caller) => {
    if (caller?.docSession) bad('project_update is not available in a document chat.');
    const p = find(a?.project), changes = {};
    if (a.name != null) { const n = String(a.name).trim(); if (!n || n.length > 80) bad('name must be 1 to 80 characters'); if (n !== p.name) changes.name = n; }
    if (a.aliases != null) changes.aliases = checkAliases(a.aliases);
    if (a.status != null && a.status !== p.status) { if (!STATUSES.includes(a.status)) bad(`status is one of ${STATUSES.join(', ')}`); changes.status = a.status; }
    if (a.note != null) changes.note = String(a.note).trim().slice(0, 500);
    if (a.private != null && !!a.private !== !!p.local) {
      changes.local = !!a.private;
      if (!changes.local && !mayRemember(p.home.path)) bad(`refused: ${p.home.path} holds grading records or Neon's own data. Only the user can open that, in Settings > Gateway rules.`);
      if (!changes.local && isStudentPath(p.home.path) && (!rules?.addException || !exceptionLine(p.home.path))) bad(`${p.home.path} matches the private-data rules and is too wide to except from here; the user can do it in Settings > Gateway rules.`);
    }
    if (!Object.keys(changes).length) bad(`nothing to change: ${p.name} already is like that`);
    return { project: p.id, changes };
  };
  add('project_update', 'Propose changing a registered project (name, aliases, status, note, or whether it is private model only) on an approval card. Use private: false when the user says a project holds no student data.',
    { project: { type: 'string', description: 'Project id, name or alias' }, name: { type: 'string' }, aliases: { type: 'array', items: { type: 'string' } }, status: { type: 'string', description: 'active, dormant or archive' }, note: { type: 'string' },
      private: { type: 'boolean', description: 'false: cloud assistants may work in it. true: private local model only.' }, reason: { type: 'string', description: 'Short reason shown on the card' } }, ['project'],
    async (a, caller) => {
      if (caller?.pipeline) bad('refused: project_update needs the user');
      const clean = { ...checkUpdate(a, caller), ...(a.reason ? { reason: String(a.reason).slice(0, 200) } : {}) };
      const r = await approve(caller, 'project_update', clean, null);
      log(caller, 'project_update', 'asked', `${clean.project}: ${Object.keys(clean.changes).join(', ')}`, 'asked', { askId: r.ev.id });
      return { text: r.text, ev: r.ev };
    });
  tools.get('project_update').say = (a) => {
    const p = find(a.project), c = a.changes;
    return { say: [
      `Change project "${p.name}" (${p.id})`,
      ...(c.local === false ? [`Private model only: ON → OFF. Cloud assistants may work in it from now on; what was already said in its conversation stays private.${isStudentPath(p.home.path) ? ` Also remembers ${p.home.path} as not private data.` : ''}`] : []),
      ...(c.local === true ? ['Private model only: OFF → ON. Only your own GPU works in it.'] : []),
      ...(c.name ? [`Name: ${c.name}`] : []), ...(c.status ? [`Status: ${p.status} → ${c.status}`] : []), ...(c.aliases ? [`Aliases: ${c.aliases.join(', ') || '(none)'}`] : []), ...(c.note != null ? [`Note: ${trunc(c.note, 220) || '(cleared)'}`] : []),
    ] };
  };
  tools.get('project_update').approved = async (a, caller) => {
    const p = find(a.project);
    const { changes } = checkUpdate({ project: p.id, ...a.changes, ...(a.changes.local != null ? { private: a.changes.local } : {}) }, caller);
    if (changes.local === false && isStudentPath(p.home.path)) rules.addException(exceptionLine(p.home.path), 'owner (project card)');
    const next = reg().update(p.id, changes);
    log(caller, 'project_update', 'approved', `${p.id}: ${Object.keys(changes).join(', ')}`, 'ok');
    return `Updated project "${next.name}" (${next.id}): ${next.status}, ${next.local ? 'private model only' : 'open to every assistant'}.`;
  };

  const checkRemove = (a, caller) => {
    if (caller?.docSession) bad('project_remove is not available in a document chat.');
    const p = find(a?.project);
    if (caller?.projectSession === `proj-${p.id}`) bad('ask for this from the main chat, not from the project being removed.');
    return p;
  };
  add('project_remove', 'Propose removing a project from Neon\'s list on an approval card (for one created by mistake). Its folder, files and saved conversation are not touched.',
    { project: { type: 'string', description: 'Project id, name or alias' }, reason: { type: 'string', description: 'Short reason shown on the card' } }, ['project'],
    async (a, caller) => {
      if (caller?.pipeline) bad('refused: project_remove needs the user');
      const p = checkRemove(a, caller);
      const r = await approve(caller, 'project_remove', { project: p.id, ...(a.reason ? { reason: String(a.reason).slice(0, 200) } : {}) }, null);
      log(caller, 'project_remove', 'asked', p.id, 'asked', { askId: r.ev.id });
      return { text: r.text, ev: r.ev };
    });
  tools.get('project_remove').say = (a) => { const p = find(a.project); return { say: [`Remove project "${p.name}" (${p.id}) from Neon's list`, `Its folder ${p.home.device}:${p.home.path}, its files and its saved conversation are not touched.`] }; };
  tools.get('project_remove').approved = async (a, caller) => { const p = checkRemove(a, caller); reg().remove(p.id); log(caller, 'project_remove', 'approved', p.id, 'ok'); return `Removed "${p.name}" from the project list. Nothing on disk was deleted.`; };
}
