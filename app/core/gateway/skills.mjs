// Shared skills (2026-11-20; idea from LM Studio Bionic, which reads the Agent Skills format and "skills found in other apps").
//
// A skill is a folder with a SKILL.md (YAML front matter: name, description) and optional supporting files: the same format Claude Code and Codex use.
// Every Neon engine (Claude, Codex, OpenCode/local model) gets the same two gateway tools, skill_list and skill_get, so one set of skills serves all of them.
//
// Sources, in order (first one wins on a name clash): ~/workspace/skills (the user's own), then the
// skills installed for Claude Code (~/.claude/skills) and Codex (~/.codex/skills). The GATEWAY reads those folders and returns only SKILL.md text and
// files inside a skill folder; an assistant still cannot list or read ~/.claude itself (that wall is unchanged).
// Settings file data/skills.json { "hide": [names], "extraSources": [abs dirs] } is re-read on every call. Some skills from other apps are written for
// that app's own tools (Chrome, computer use, a docs connector); those are hidden by default (HIDE_DEFAULT) because they would send an engine looking for
// tools it does not have. A skill is only words: the gateway's walls apply to whatever an engine does after reading one.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

export const HIDE_DEFAULT = ['built-in-browser', 'chrome-browser', 'computer-use', 'import-memory', 'morning', 'google-workspace', 'docs', 'skill-installer', 'imagegen', 'openai-docs'];
const MAX_SKILL = 60000, MAX_FILE = 200000, MAX_WRITE = 20000; // what an assistant may save is short enough to be read on its card
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// Minimal front matter: `key: value` lines between --- fences (quotes stripped). Enough for name/description; anything fancier is ignored.
export function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text); if (!m) return { meta: {}, body: text };
  const meta = {}; let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) { key = kv[1]; meta[key] = kv[2].replace(/^["']|["']$/g, '').trim(); }
    else if (key && /^\s+\S/.test(line)) meta[key] = `${meta[key]} ${line.trim()}`.trim(); // folded continuation
  }
  return { meta, body: text.slice(m[0].length) };
}

export function createSkills({ home, sources = null, settingsFile = null, isSecretPath = () => false, isStudentPath = () => false }) {
  const settings = () => { try { return settingsFile && existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {}; } catch { return {}; } };
  const roots = () => {
    const s = settings();
    const base = sources ?? [[`${home}/workspace/skills`, 'shared'], [`${home}/.claude/skills`, 'claude'], [`${home}/.codex/skills`, 'codex']];
    const extra = (Array.isArray(s.extraSources) ? s.extraSources : []).filter((d) => typeof d === 'string' && d.startsWith('/')).map((d) => [d, 'extra']);
    return [...base.slice(0, 1), ...extra, ...base.slice(1)];
  };
  const hidden = () => { const s = settings(); return new Set(Array.isArray(s.hide) ? s.hide : HIDE_DEFAULT); };

  // Walk each root up to `depth` folders down (Claude's synced skills sit two levels down) and collect folders holding a SKILL.md.
  function scan() {
    const out = new Map(), hide = hidden();
    for (const [root, source, maxDepth = 3] of roots()) {
      if (!existsSync(root)) continue;
      const walk = (dir, depth) => {
        let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        if (entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
          const file = join(dir, 'SKILL.md');
          try {
            if (statSync(file).size > MAX_SKILL) return;
            const { meta } = frontMatter(readFileSync(file, 'utf8'));
            const name = String(meta.name || dir.split(sep).pop()).toLowerCase();
            if (NAME.test(name) && !hide.has(name) && !out.has(name)) out.set(name, { name, description: String(meta.description || '').slice(0, 400), source, dir });
          } catch { /* unreadable skill: skipped */ }
          return;
        }
        if (depth >= maxDepth) return;
        for (const e of entries) if (e.isDirectory() && !['node_modules', '.git', 'data'].includes(e.name)) walk(join(dir, e.name), depth + 1);
      };
      walk(root, 0);
    }
    return out;
  }

  const bad = (m) => { throw Object.assign(new Error(m), { tool: true }); };
  // Writing goes only to the user's own folder (the first source). No part of the way there may be a symlink: engines can make files in the workspace.
  const own = () => roots()[0][0];
  const notLink = (p) => { let st = null; try { st = lstatSync(p); } catch { /* not there yet */ } if (st?.isSymbolicLink()) bad('that path goes through a symlink, so nothing is written there'); };
  const target = (name, file) => {
    const n = String(name ?? '').trim().toLowerCase(); if (!NAME.test(n)) bad('a skill name is lower-case letters, digits, dots and dashes');
    const rel = file == null || file === '' || file === 'SKILL.md' ? 'SKILL.md' : String(file);
    if (rel.startsWith('/') || /[\\\u0000-\u001f]/.test(rel) || rel.split('/').some((p) => !p || p.startsWith('.')) || rel.split('/').length > 3) bad('file must be a plain path inside the skill folder, like scripts/helper.py');
    const dir = join(own(), n), path = join(dir, rel);
    for (let p = path; p.startsWith(own()); p = dirname(p)) notLink(p);
    if (isSecretPath(path)) bad('that file is behind a wall');
    return { name: n, rel, dir, path };
  };
  const hashOf = (path) => { try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { return null; } };
  return {
    // What saving would do, checked: { name, file, content, exists, copies (a skill of another app that this one replaces), was (hash of the file now) }.
    plan({ name, content, description, file = null }) {
      const t = target(name, file), other = scan().get(t.name);
      let text = String(content ?? '');
      if (!text.trim()) bad('content is empty');
      if (t.rel === 'SKILL.md') {
        if (!/^---\r?\n/.test(text)) { const d = String(description ?? '').replace(/\s+/g, ' ').trim(); if (!d) bad('give a one-line description (or start the content with front matter that has one)'); text = `---\nname: ${t.name}\ndescription: ${d.slice(0, 300)}\n---\n\n${text.trim()}\n`; }
        const { meta } = frontMatter(text);
        if (String(meta.name ?? '').toLowerCase() !== t.name) bad(`the front matter's name must be ${t.name}`);
        if (!meta.description) bad('the front matter needs a description');
      } else if (!existsSync(join(t.dir, 'SKILL.md')) && !other) bad(`there is no skill named ${t.name} yet: save its SKILL.md first`);
      if (text.length > MAX_WRITE) bad(`a saved file is at most ${MAX_WRITE} characters; split it into supporting files`);
      const copies = other && other.dir !== t.dir ? other.source : null;
      return { name: t.name, file: t.rel, content: text, exists: existsSync(t.path), ...(copies ? { copies } : {}), was: hashOf(t.path) };
    },
    save(p) {
      const t = target(p.name, p.file), other = scan().get(t.name);
      if (hashOf(t.path) !== (p.was ?? null)) bad('that file changed after the card was made; ask again');
      // Taking over another app's skill: its folder is copied first, so its supporting files come along.
      if (other && other.dir !== t.dir && !existsSync(t.dir)) cpSync(other.dir, t.dir, { recursive: true, filter: (src) => !lstatSync(src).isSymbolicLink() && !isSecretPath(src) && !isStudentPath(src) });
      mkdirSync(dirname(t.path), { recursive: true }); writeFileSync(`${t.path}.tmp`, p.content); renameSync(`${t.path}.tmp`, t.path);
      return t.path;
    },
    // Only a skill in the user's own folder can be removed. It is moved aside, not deleted.
    ownSkill(name) { const s = scan().get(String(name ?? '').toLowerCase()); if (!s) bad(`no skill named "${name}"; call skill_list`); const t = target(s.name); if (s.dir !== t.dir) bad(`${s.name} comes from ${s.source}, not from your own skills folder, so it can't be removed from here (skill_save replaces it with your own version)`); return { name: s.name, dir: s.dir }; },
    remove(name) { const s = this.ownSkill(name), to = join(dirname(own()), '.skills-removed', `${s.name}-${Date.now()}`); notLink(dirname(to)); mkdirSync(dirname(to), { recursive: true }); renameSync(s.dir, to); return to; },
    list() { return [...scan().values()].map(({ name, description, source }) => ({ name, description, source })); },
    // -> text of SKILL.md (front matter included, so the engine sees name/description), or one supporting file inside the skill folder.
    get(name, file = null) {
      const s = scan().get(String(name ?? '').toLowerCase()); if (!s) bad(`no skill named "${name}"; call skill_list`);
      if (!file) return { name: s.name, source: s.source, text: readFileSync(join(s.dir, 'SKILL.md'), 'utf8').slice(0, MAX_SKILL), files: listFiles(s.dir) };
      if (typeof file !== 'string' || file.startsWith('/') || file.split(/[\\/]/).includes('..')) bad('file must be a path inside the skill folder, like scripts/helper.py');
      let real; try { real = realpathSync(join(s.dir, file)); } catch { bad(`no file ${file} in skill ${s.name}`); }
      const rel = relative(realpathSync(s.dir), real); if (rel.startsWith('..') || rel.startsWith(sep)) bad('that file is outside the skill folder'); // a symlink out is refused
      if (isSecretPath(real) || isStudentPath(real)) bad('that file is behind a wall');
      if (statSync(real).size > MAX_FILE) bad('that file is over 200 KB');
      return { name: s.name, source: s.source, file: rel, text: readFileSync(real, 'utf8') };
    },
  };
}

function listFiles(dir, prefix = '', out = []) {
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (out.length >= 50) break;
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'data') continue;
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) { if (prefix.split('/').length < 3) listFiles(join(dir, e.name), p, out); } else if (e.name !== 'SKILL.md') out.push(p);
  }
  return out;
}
