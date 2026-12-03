// Project tools (docs/NEON-PROJECTS-PLAN.md):
//   project_list   — read-only list of registered projects (id, name, status, local, home, aliases).
//   project_create — propose registering a brand-new project on an approval card; on Approve it adds the project to the
//                    registry (optionally creating its folder + git init if requested) and opens it with an optional handoff draft.
import { posix } from 'node:path';
import { isSecretPath, isStudentPath } from '../../policy/policy.mjs';
import { bad, trunc } from '../util.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_DRAFT = 4000;
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const slugify = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

export function register({ projects = null, openProject = null, isSourcePrivate = null, devices, home, add, approve, log, tools }) {
  if (!projects) return;
  const reg = () => (typeof projects === 'function' ? projects() : projects);
  const homeOf = (dev) => devices?.homeOf?.(dev) ?? home ?? '/home/owner';
  const expand = (raw, dev) => {
    const s = String(raw ?? '').trim();
    if (!s) bad('home must be an absolute path on the machine, like /home/owner/my-project or ~/my-project');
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
    const machine = String(a?.machine ?? 'mainhost').trim() || 'mainhost';
    const knownDevices = devices?.known?.() ?? [];
    if (knownDevices.length && !knownDevices.includes(machine)) bad(`unknown machine '${machine}'. Available: ${knownDevices.join(', ')}`);
    const homePath = expand(a?.home, machine);
    if (isSecretPath(homePath)) bad('refused: that folder is behind the secrets wall');
    const clash = r.list({ includeArchived: true }).find((p) => p.home.device === machine && p.home.path === homePath);
    if (clash) bad(`${homePath} on ${machine} is already the home of project "${clash.name}" (${clash.id}). Use open_workspace with workspace "project" and project "${clash.id}" instead.`);
    const local = a?.local === true;
    if (isStudentPath(homePath) && !local) bad('that folder matches the student-data rules; set local: true so the new project stays on the private local model.');
    const createDir = a?.create_dir === true;
    const baseHome = posix.normalize(homeOf(machine)).replace(/\/+$/, '');
    if (createDir && !(homePath.startsWith(`${baseHome}/`) && homePath.length > baseHome.length + 1)) {
      bad(`create_dir only creates folders inside ${baseHome}/ (got ${homePath}).`);
    }
    let aliases = [];
    if (a?.aliases != null) {
      if (!Array.isArray(a.aliases) || a.aliases.length > 10) bad('aliases must be an array of up to 10 short names');
      aliases = a.aliases.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 10);
      if (aliases.some((x) => x.length > 40)) bad('each alias must be 40 characters or fewer');
    }
    const open = a?.open !== false;
    const message = a?.message == null ? '' : String(a.message).trim();
    if (message.length > MAX_DRAFT) bad(`message must be ${MAX_DRAFT} characters or fewer`);
    const sourcePrivate = caller?.class === 'local' || !!isSourcePrivate?.(caller);
    if (message && sourcePrivate && !local) {
      bad('This conversation may hold student or private data, so it cannot carry a handoff message into a cloud project. Either set local: true on the new project, or omit message.');
    }
    const reason = a?.reason == null ? '' : String(a.reason).trim().slice(0, 200);
    return { id, name, home: homePath, machine, aliases, local, create_dir: createDir, open, ...(message ? { message } : {}), ...(reason ? { reason } : {}) };
  };

  add('project_create', 'Propose creating a brand-new registered Neon project via an approval card. Nothing is created until the user approves. Once approved, it registers the project (optionally creating its folder and running git init when create_dir is true) and, unless open is false, asks the user\'s screen to switch to the new project tab with an optional handoff message prefilled in its chat box.',
    {
      name: { type: 'string', description: 'Display name of the new project, like "Fall 2027 Lab"' },
      home: { type: 'string', description: 'Absolute path to its folder/repo on the machine, like /home/owner/fall-2027-lab or ~/fall-2027-lab' },
      id: { type: 'string', description: 'Optional lowercase slug id (auto-generated from name if omitted)' },
      machine: { type: 'string', description: 'Machine where the folder lives (default mainhost)' },
      aliases: { type: 'array', items: { type: 'string' }, description: 'Optional short nicknames for finding the project' },
      local: { type: 'boolean', description: 'Set true if this project holds student or private data (private local model only)' },
      create_dir: { type: 'boolean', description: 'If true, create the folder and run git init if it is not already a git repo (only inside the user\'s home directory)' },
      open: { type: 'boolean', description: 'Open the new project tab after creation (default true)' },
      message: { type: 'string', description: 'Optional handoff prompt (up to 4000 chars) to prefill in the new project\'s chat box after opening' },
      reason: { type: 'string', description: 'Short reason shown on the approval card' },
    }, ['name', 'home'],
    async (a, caller) => {
      const clean = checkCreate(a, caller);
      const r = await approve(caller, 'project_create', clean, null);
      log(caller, 'project_create', 'asked', `${clean.id} (${clean.machine}:${clean.home})`, 'asked', { askId: r.ev.id });
      return { text: r.text, ev: r.ev };
    });

  tools.get('project_create').say = (a) => ({
    say: [
      `Create project "${a.name}" (${a.id})`,
      `Home: ${a.machine}:${a.home}${a.create_dir ? ' (will create folder and run git init if needed)' : ''}`,
      ...(a.local ? ['Local only: student / private data (private local model only)'] : []),
      ...(a.aliases?.length ? [`Aliases: ${a.aliases.join(', ')}`] : []),
      ...(a.open !== false ? [`Then open ${a.name} in Projects${a.message ? ' with a prefilled handoff draft' : ''}.`] : []),
      ...(a.message ? [`Handoff draft: ${trunc(a.message, 220)}`] : []),
    ],
  });

  tools.get('project_create').approved = async (a, caller) => {
    const c = checkCreate(a, caller);
    const r = reg();
    if (c.create_dir) {
      if (!devices?.runCommand) bad('cannot create folder: no device runner is wired in');
      const cmd = `mkdir -p ${q(c.home)} && ([ -d ${q(`${c.home}/.git`)} ] || git -C ${q(c.home)} init)`;
      const res = await devices.runCommand(c.machine, cmd, { approved: true, timeout: 15000 });
      if (!res?.ok) bad(`could not create folder ${c.machine}:${c.home}: ${String(res?.output ?? `exit ${res?.code ?? '?'}`).slice(0, 300)}`);
    }
    const created = r.add({ id: c.id, name: c.name, home: { device: c.machine, path: c.home }, aliases: c.aliases, local: c.local, status: 'active' });
    log(caller, 'project_create', 'approved', `${created.id} (${created.home.device}:${created.home.path})`, 'ok');
    let opened = false;
    if (c.open !== false && openProject) {
      opened = !!(await openProject(caller, { workspace: 'project', project: created.id, ...(c.message ? { message: c.message } : {}), reason: c.reason || `Open new project ${created.name}` }));
    }
    return `Created project "${created.name}" (${created.id}) at ${created.home.device}:${created.home.path}.${opened ? ` Asked the user's screen to open ${created.name}${c.message ? ' with your handoff note prefilled in its message box' : ''}.` : ''}`;
  };
}
