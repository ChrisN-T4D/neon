// The shape Neon's memory needs, and the pure helpers that put people's raw material into it. Nothing here touches the network or the disk:
// the importer (ingest.mjs) does that, so every rule below can be tested on its own.
//
// A memory note is one fact in a file with a title, a scope (global, profile:<area> or project:<name>), a kind and a status; memq (modules/memory)
// keeps them in git and refuses secrets. Most people's notes are not in that shape, so Neon builds it for them: scopes from their folders,
// kinds and short atomic notes from what they wrote, and the few "always loaded" (tier0) facts from what they say about themselves.

export const KINDS = ['fact', 'rule', 'procedure', 'pointer', 'decision', 'constraint'];
export const MAX_BODY = 7500; // memq refuses a body over 8000 characters

export const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
// The folder a note lands in, and so the file it will be: exactly memq's rule (scope_dir + slug), so a duplicate is found before it is proposed.
export function destOf(scope, title) {
  const [, kind, name] = String(scope).match(/^(global|profile|project)(?::(.+))?$/) ?? [];
  const dir = kind === 'global' ? '_global' : kind === 'profile' ? `_profiles/${name}` : kind === 'project' ? name : null;
  return dir ? `${dir}/${slug(title) || 'note'}.md` : null;
}
export const validScope = (s) => /^(global|profile:[a-z0-9-]{1,30}|project:[a-z0-9-]{1,60})$/.test(String(s));

// The note every vault starts with: how it is organised, in words an assistant (and the owner) can search for. Not "always loaded": it is there when asked.
export const CONVENTIONS = Object.freeze({
  scope: 'global', kind: 'rule', title: 'How this memory is organised',
  body: `This vault is Neon's long-term memory for its owner. One fact per note. Every note has a title, a scope, a kind and a status.

Scopes say where a note belongs:
- global: true everywhere (who the owner is, how they like to work).
- profile:<area>: an area of the owner's life or work (code, writing, home, teaching, ops).
- project:<name>: one project.

Kinds: fact (how things are), rule (always or never do this), procedure (how to do something), pointer (where something lives, never the secret itself), decision (what was chosen and why), constraint (a limit that must hold).

Adding and changing notes: assistants propose a note with memory_propose and the owner keeps or drops each one in Settings > Memory. To replace a note, propose the new one with supersedes set to the old note's path; the old one is archived, not deleted.

A few notes are marked tier0: they are summarised into every conversation, so keep that for facts every conversation needs.

Never store secrets (store where they live), or other people's private details. Before guessing how something works, search this vault with vault_query.`,
});

const clip = (v, n) => String(v ?? '').replace(/\r/g, '').trim().slice(0, n);
const oneLine = (v, n) => clip(v, n * 3).replace(/\s+/g, ' ').slice(0, n).trim();

// What a person tells Neon about themselves -> notes. Deterministic on purpose: no model reads it, so it works with no local model and nothing leaves the machine.
// Each question has a stable key, so answering again REPLACES the earlier note (the importer passes `supersedes`) instead of piling up copies.
export function aboutNotes(a = {}) {
  const out = [], name = oneLine(a.name, 80), role = clip(a.role, 600);
  if (name || role) out.push({ key: 'about', scope: 'global', kind: 'fact', title: name ? `About ${name}` : 'About the owner', tier0: true,
    body: [name ? `The owner's name is ${name}.` : '', role ? `What they do: ${role}` : ''].filter(Boolean).join('\n\n'), summary: oneLine([name, role].filter(Boolean).join(': '), 160) });
  const style = clip(a.style, 3000);
  if (style) out.push({ key: 'style', scope: 'global', kind: 'rule', title: 'How the owner likes to work with Neon', body: style, tier0: true, summary: oneLine(style, 160) });
  const rules = clip(a.rules, 3000);
  if (rules) out.push({ key: 'rules', scope: 'global', kind: 'constraint', title: 'Always and never', body: rules, tier0: true, summary: oneLine(`Standing rules: ${rules}`, 160) });
  for (const [key, title, kind, text] of [['tools', 'Tools and services the owner uses', 'fact', a.tools], ['people', 'People and places in the owner\'s life', 'fact', a.people], ['other', 'Other things Neon should know', 'fact', a.other]]) {
    const body = clip(text, 4000); if (body) out.push({ key, scope: 'global', kind, title, body });
  }
  const seen = new Set();
  for (const p of (Array.isArray(a.projects) ? a.projects : []).slice(0, 12)) {
    const pname = oneLine(p?.name, 60), id = slug(pname), about = clip(p?.about, 4000);
    if (!id || !about || seen.has(id)) continue; seen.add(id);
    out.push({ key: `project:${id}`, scope: `project:${id}`, kind: 'fact', title: `Project: ${pname}`, body: about });
  }
  return out;
}

// ---- reading what people bring
// Text that looks like a secret: the same patterns memq refuses in a note (modules/memory/memq/memq.py SECRET), checked on the way into search too.
// A path wall cannot see a password a person typed into an ordinary note, so a file that matches is left out rather than made searchable by every engine.
export const SECRET_LIKE = /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9/+_-]{12,})/i;
export const READABLE = /\.(md|markdown|txt|rst|org|html?|pdf|docx)$/i; // pdf and docx are turned into text first (extract.mjs)

export function stripFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(String(text));
  if (!m) return { title: null, body: String(text) };
  const t = /^title:\s*["']?(.+?)["']?\s*$/mi.exec(m[1]);
  return { title: t ? t[1].trim() : null, body: String(text).slice(m[0].length) };
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
export function htmlToText(html) {
  return String(html).replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|h[1-6]|section|article)>/gi, '\n\n').replace(/<\/(li|tr)>|<br\s*\/?>/gi, '\n')
    .replace(/<h([1-3])[^>]*>/gi, (_, n) => `\n${'#'.repeat(Number(n))} `).replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e]).replace(/\n{3,}/g, '\n\n').trim();
}

// The text of one file, ready to read: HTML flattened, a note's front matter dropped (its title kept).
export function readable(name, raw) {
  const isHtml = /\.html?$/i.test(name), { title, body } = isHtml ? { title: null, body: htmlToText(raw) } : stripFrontmatter(raw);
  // a PDF's text has no real headings (a "# ..." line in it is a code comment), so its title is its file name
  const heading = /\.pdf$/i.test(name) ? null : /^\s*#\s+(.+?)\s*$/m.exec(body);
  return { title: oneLine(title || heading?.[1] || String(name).split('/').pop().replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '), 100), text: body.replace(/\r\n/g, '\n').trim() };
}

// Cut one enormous paragraph into pieces of at most `max` characters, at a sentence end if there is one in the last quarter, else at a space; only a block with neither is cut hard.
function softSplit(text, max) {
  const out = []; let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max), floor = Math.floor(max * 0.75);
    let cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '), window.lastIndexOf('.\n')) + 1;
    if (cut < floor) cut = window.lastIndexOf(' ');
    if (cut < floor) cut = max;
    out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// Split a long document where a person would: at headings, then paragraphs, never mid-sentence unless one paragraph is enormous.
export function chunkText(text, max = 6000) {
  const parts = String(text).split(/\n(?=#{1,3}\s)/), chunks = [];
  let cur = '';
  const push = () => { if (cur.trim()) chunks.push(cur.trim()); cur = ''; };
  for (const part of parts) {
    for (const para of part.split(/\n{2,}/)) {
      if (para.length > max) { push(); for (const piece of softSplit(para, max)) chunks.push(piece); continue; }
      if (cur.length + para.length + 2 > max) push();
      cur += (cur ? '\n\n' : '') + para;
    }
    if (cur.length > max * 0.6) push(); // start a new chunk at a heading once this one is well on its way
  }
  push();
  return chunks.filter(Boolean);
}

// Where a note from this file belongs, from where the person kept it: the top folder is a project; a loose file is global.
export function hintScope(rel) {
  const parts = String(rel).split('/').filter(Boolean);
  if (parts.length < 2) return 'global';
  const id = slug(parts[0]);
  return id ? `project:${id}` : 'global';
}
