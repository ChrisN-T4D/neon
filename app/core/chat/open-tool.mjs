import { isStudentPath } from '../policy/policy.mjs'; // the same private-data walls the gateway uses (Settings > Gateway rules)
import { addon, config } from '../config/index.mjs';
import { mediaType } from '../server/mockups.mjs'; // which file names are a picture or a video
// The MCP tool the chat assistants use to switch the user's screen. It does not switch anything itself: it publishes a workspace.open event
// and every connected screen shows a 5-second prompt that the user can cancel.
// 'code' is the Job Board; write/grade are the Writing module; cad and rental only when those modules are on
const WORKSPACES = ['home', 'write', 'grade', 'code', 'coding', 'chat', 'project', 'web', 'mockup', ...(addon('cad') ? ['cad'] : []), ...(addon('rental') ? ['rental'] : [])];
const DEV_IDS = addon('devPreviews') ? (config.modules?.devPreviews?.apps ?? []).map((a) => a?.id).filter((id) => /^[a-z][a-z0-9-]{0,39}$/.test(id ?? '')) : [];
const MOCKUP = /^[a-z0-9-]{1,60}$/; // a design mockup is a page, <name>.html, served by the shell itself; a picture, video or model goes by its whole file name
const MAX_DRAFT = 4000;
const bad = (m) => { throw Object.assign(new Error(m), { tool: true }); };

export const TOOL = {
  name: 'open_workspace',
  description: 'Ask to open a screen for the user: Home (home), a document in the Writing module (write, or grade for the Grading view; with doc), the Job Board (code, optionally one card), the Coding page with the chat beside a terminal (coding), the full-page chat (chat, optionally with a handoff message), another registered project tab and chat (project, with project ID or name and optional message handoff draft), a web page beside the chat (web, with url; a dev preview is /dev/<id>/), one of Neon\'s design mockups, or a picture, video or 3D model, beside the chat (mockup, with name), a CadQuery part in the CAD viewer (cad, with name; CAD module) or the rental app (rental; Rental module). The user gets a 5-second prompt they can cancel.',
  inputSchema: { type: 'object', properties: {
    workspace: { type: 'string', enum: WORKSPACES },
    project: { type: 'string', description: 'Project ID, name or alias (project), like "methods-market" or "Methods Market"' },
    message: { type: 'string', description: 'Optional handoff prompt (up to 4000 chars) prefilled into the target project or main chat message box (project or chat)' },
    doc: { type: 'string', description: 'Path of a document in the Writing module, like Documents/report.docx (write or grade)' },
    card: { type: 'string', description: 'Board card as <projectId>/<cardId> (code)' },
    url: { type: 'string', description: 'A web page to show beside the chat (web): https, or http on the local network. No passwords in the URL.' },
    name: { type: 'string', description: 'Design mockup name (mockup): lowercase letters, digits and dashes, for a page; or a picture, video or model file name like walk.gif or robot.glb (gif, png, jpg, webp, mp4, webm, glb; Neon has its own viewer for a .glb, so write no page for a model). A page you write must hold everything in itself: it cannot load other files or the network. Or a CadQuery part name (cad): letters, digits, - and _.' },
    reason: { type: 'string', description: 'Short reason shown in the prompt, under 120 characters' } }, required: ['workspace'] },
};

// The same tool as a project's own conversation sees it (core/server/routes/mcp.mjs): it can show a mockup in this project's Preview pane,
// switch to another registered project's tab and chat (with an optional handoff draft), or return to the main chat. It never switches other screens.
export const PROJECT_TOOL = {
  name: 'open_workspace',
  description: 'In a project conversation: (1) workspace "mockup" shows a design mockup in this project\'s Preview pane beside this conversation and adds it to the project\'s mockups (write workspace:/home/neon/workspace/mockups/<name>.html first, then call with workspace "mockup" and name; the page must hold everything in itself, because it cannot load other files or anything from the network, and one that tries is refused with the reason). To show a picture, video or 3D model as it is, pass its file name, such as walk.gif or robot.glb, as name: preview_media copies one from a computer, and Neon has its own viewer for a .glb (turn, zoom, animations), so write no page for a model. (2) workspace "project" asks to switch the user to another registered project\'s tab and chat (pass project ID, name or alias, and optional message to prefill its message box with a handoff note); (3) workspace "chat" asks to switch to the main Neon chat (optional message). For an outline or mind map, use show_diagram. Cannot switch to other screens like Home, Writing or web pages.',
  inputSchema: { type: 'object', properties: {
    workspace: { type: 'string', enum: ['mockup', 'project', 'chat'] },
    name: { type: 'string', description: 'The mockup\'s name (mockup): lowercase letters, digits and dashes (the file is <name>.html), or a picture, video or model file name like walk.gif or robot.glb.' },
    project: { type: 'string', description: 'Target project ID, name or alias (project), like "methods-market" or "Methods Market".' },
    message: { type: 'string', description: 'Optional handoff prompt (up to 4000 chars) prefilled into the destination chat box (project or chat).' },
    reason: { type: 'string', description: 'Short reason, under 120 characters' } }, required: ['workspace'] },
};

// A page that may be shown beside the chat: https anywhere, or plain http on the local network. Never credentials in the URL.
export function parseWebUrl(raw) {
  const dev = /^\/dev\/([a-z][a-z0-9-]{0,39})\/$/.exec(String(raw)); // a dev preview (the Dev previews module) is Neon's own path
  if (dev && DEV_IDS.includes(dev[1])) return { href: raw, host: `${dev[1]} (dev preview)` };
  let u; try { u = new URL(raw); } catch { bad('that is not a valid URL'); }
  if (raw.length > 500 || /[\u0000-\u001f\s]/.test(raw)) bad('that is not a valid URL');
  if (u.username || u.password) bad('the URL must not contain a user name or password');
  const lan = /^(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|100\.\d+\.\d+\.\d+|localhost|127\.0\.0\.1)$/i.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && lan)) bad('only https pages, or http pages on the local network, can be shown');
  return u;
}

// "avatar", "avatar.html" or "/mockups/avatar.html" -> "avatar"; "walk.gif" and "robot.glb" stay as they are. The link built from it is always relative, so it loads from Neon's own origin.
export function parseMockupName(raw) {
  const n = String(raw).trim().replace(/^\/?mockups\//, '').replace(/\.html$/, '');
  if (!MOCKUP.test(n) && !mediaType(n)) bad('a mockup name is lowercase letters, digits and dashes, like "avatar", or a picture, video or model file name like "walk.gif" or "robot.glb"');
  return n;
}

export function resolveProjectTarget(projects, raw) {
  if (!projects) bad('projects are not enabled on this Neon');
  const q = String(raw ?? '').trim();
  if (!q) bad('project needs a project ID, name or alias');
  const hit = projects.get(q) ?? projects.byName(q);
  if (hit) {
    if (hit.status === 'archive') bad(`${hit.name} (${hit.id}) is archived; make it active or dormant before opening it.`);
    return hit;
  }
  const matches = projects.find(q).filter((p) => p.status !== 'archive');
  if (matches.length > 1) bad(`"${q}" matches more than one project: ${matches.map((p) => `${p.name} (${p.id})`).join(', ')}. Pass the exact project ID.`);
  const known = projects.list().map((p) => `${p.name} (${p.id})`).join(', ');
  bad(`no project matching "${q}".${known ? ` Available projects: ${known}.` : ''} You can propose creating a new one with project_create.`);
}

export function buildOpen(args, who, now = new Date(), { projects = null, currentProjectId = null, sourcePrivate = false } = {}) {
  const ws = args.workspace; if (!WORKSPACES.includes(ws)) bad(`workspace must be one of ${WORKSPACES.join(', ')}`);
  const url = args.url == null ? null : String(args.url), name = args.name == null ? null : String(args.name), card = args.card == null ? null : String(args.card);
  const projArg = args.project == null ? null : String(args.project);
  const rawMsg = args.message == null ? null : String(args.message).trim();
  const reason = args.reason == null ? '' : String(args.reason).slice(0, 120);
  let link = '', projectId = null, draft = '', label = { home: 'Home', chat: 'the full-page chat', code: 'the Job Board', coding: 'the Coding page', write: 'the Writing workbench', grade: 'the Grading view', rental: 'Rental' }[ws], student = false;
  const doc = args.doc == null ? null : String(args.doc);
  if (ws === 'web') {
    if (url == null) bad('web needs a url');
    const u = parseWebUrl(url); link = u.href; label = u.host;
  } else if (url != null) bad('url only applies to web');
  if (ws === 'mockup') {
    if (name == null) bad('mockup needs a name');
    const n = parseMockupName(name), media = !!mediaType(n); link = `/mockups/${media ? n : `${n}.html`}`; label = media ? n : `the ${n} mockup`;
  } else if (ws === 'cad') {
    if (name != null && !/^[A-Za-z0-9_-]{1,60}$/.test(name)) bad('a CAD part name is letters, digits, - and _');
    link = name ? `/cad?part=${encodeURIComponent(name)}` : ''; label = name ? `the ${name} part` : 'CAD';
  } else if (name != null) bad('name only applies to mockup or cad');
  if (ws === 'project') {
    const p = resolveProjectTarget(projects, projArg);
    if (currentProjectId && p.id === currentProjectId) bad(`You are already in ${p.name}'s conversation.`);
    projectId = p.id;
    link = `#/projects?p=${encodeURIComponent(p.id)}`;
    label = p.name;
    if (rawMsg) {
      if (rawMsg.length > MAX_DRAFT) bad(`message must be ${MAX_DRAFT} characters or fewer`);
      if (sourcePrivate && !p.local) bad(`This conversation may hold student or private data, so it cannot carry a handoff message into a cloud project (${p.name}). You can switch to ${p.name} without a message, or hand off to a local project.`);
      draft = rawMsg;
      if (p.local || sourcePrivate) student = true;
    }
  } else if (projArg != null) bad('project only applies to workspace "project"');
  if (rawMsg && ws !== 'project') {
    if (ws !== 'chat') bad('message only applies to workspace "project" or "chat"');
    if (rawMsg.length > MAX_DRAFT) bad(`message must be ${MAX_DRAFT} characters or fewer`);
    if (sourcePrivate) bad('This conversation may hold student or private data, so it cannot carry a handoff message into the main chat. You can switch without a message.');
    draft = rawMsg;
  }
  if (doc != null) {
    if (ws !== 'write' && ws !== 'grade') bad('doc only applies to write or grade');
    if (doc.length > 400 || doc.includes('..') || doc.startsWith('/') || /[\u0000-\u001f]/.test(doc)) bad('that is not a valid document path');
    student = isStudentPath(doc);
    if (student && who.class !== 'local') bad('private papers can only be opened by the private (local) assistant; ask the user to open them themselves');
    link = `#doc=${encodeURIComponent(doc)}&ws=${ws}`;
    label = student ? 'a private paper' : doc.split('/').filter(Boolean).pop(); // never a private file name in the prompt
  }
  if (card != null) {
    if (ws !== 'code') bad('card only applies to code');
    if (!/^[A-Za-z0-9-]{1,80}\/[A-Za-z0-9-]{1,80}$/.test(card)) bad('card must be <projectId>/<cardId>');
    link = card;
  }
  return { v: 1, id: `open-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, at: now.toISOString(), workspace: 'chat', type: 'workspace.open',
    actor: { kind: 'agent', id: who.user, class: who.class }, dataClass: student ? 'student' : 'normal', data: { workspace: ws, ...(projectId ? { project: projectId } : {}), ...(link ? { link } : {}), label, ...(reason ? { reason } : {}), ...(draft ? { draft } : {}) } };
}

// ---- Asking the user: questions with buttons, and proposed changes that wait for their Approve (see chat/asks.mjs).
export const ASK_TOOL = {
  name: 'ask_user',
  description: 'Put a question to the user as a card in the chat, with buttons if you give options. Use it when you need a decision before you can go on. It returns at once; their answer arrives as their next message, so end your turn after asking.',
  inputSchema: { type: 'object', properties: { question: { type: 'string', description: 'The question, one or two sentences' }, options: { type: 'array', items: { type: 'string' }, description: 'Up to 6 short answers shown as buttons (they can also type their own)' } }, required: ['question'] },
};
export const proposeTool = (help) => ({
  name: 'propose_action',
  description: `Propose a change for the user to approve. You cannot make changes yourself: they see a card describing exactly what will happen, written by the shell from your arguments, and the shell carries it out only if they press Approve. It returns at once; end your turn after proposing. Types:\n${help}`,
  inputSchema: { type: 'object', properties: { type: { type: 'string' }, args: { type: 'object', description: 'Arguments for that type' }, reason: { type: 'string', description: 'Why, in a sentence (shown to the user as your reason)' } }, required: ['type', 'args'] },
});
