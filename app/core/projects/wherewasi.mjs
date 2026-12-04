// "Where was I": the notes and checklist herdr agents keep per repo, in the herdr-wherewasi plugin's Markdown format
// (## Now, ## Plan, ## Tasks, ## Log, ...). Read only. The same file order as the plugin, first one that exists wins:
//   <repo>/.herdr/wherewasi.md, <repo>/WHEREWASI.md, <notes folder>/<repo name>.md
// The notes folder is the plugin's notes_dir setting, else ~/checklists (so this works without the plugin too). The repo name comes from
// the origin remote, else the folder's name. Files are read through devices.readFile, so the device's own walls apply.
import { posix } from 'node:path';
import { redact } from '../policy/policy.mjs';

export const DEFAULT_NOTES_DIR = '~/checklists';
const PLUGIN_CONFIG = '.config/herdr/plugins/config/trolz.wherewasi/config.toml';
const MAX_CHARS = 40000, MAX_ITEMS = 300;
const MISSING = /ENOENT|ENOTDIR|no such file|not a file/i;

const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export function repoNameFrom(url, path) {
  const fromUrl = String(url ?? '').trim().replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop();
  const name = fromUrl || posix.basename(path);
  return name === '.' || name === '..' ? posix.basename(path) : name;
}
export function notesDirFrom(config) {
  const m = /^[ \t]*notes_dir[ \t]*=[ \t]*"?([^"\n]*?)"?[ \t]*$/m.exec(String(config ?? ''));
  return m?.[1] || null;
}

// [{ title, items: [{ kind: 'task' | 'item' | 'text', done?, text, depth }] }]. The leading "# title" and HTML comments are dropped.
export function parseNotes(text) {
  const sections = [];
  let current = null, fenced = false, count = 0;
  for (const raw of String(text ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    const heading = fenced ? null : /^(#{1,6})\s+(.*?)\s*$/.exec(raw);
    if (heading) {
      if (heading[1] === '#' && !current) continue;
      current = { title: heading[2].slice(0, 120), items: [] }; sections.push(current); continue;
    }
    if (!raw.trim() || count >= MAX_ITEMS) continue;
    if (!current) { current = { title: '', items: [] }; sections.push(current); }
    const list = fenced ? null : /^(\s*)(?:[-*+]|\d+\.)\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(raw);
    const depth = list ? Math.min(Math.floor(list[1].replace(/\t/g, '  ').length / 2), 3) : 0;
    const item = !list ? { kind: 'text', text: raw.trim(), depth } : list[2] === undefined ? { kind: 'item', text: list[3], depth } : { kind: 'task', done: list[2] !== ' ', text: list[3], depth };
    item.text = item.text.slice(0, 500);
    current.items.push(item); count += 1;
  }
  return sections;
}

export function createWherewasi({ registry, devices, timeoutMs = 10000 }) {
  return async function read(projectId) {
    const p = registry.get(projectId);
    if (!p) return null;
    const { device, path } = p.home;
    const home = devices.homeOf?.(device) ?? '/home/owner';
    const expand = (f) => (f === '~' ? home : f.startsWith('~/') ? `${home}/${f.slice(2)}` : f);
    const tryRead = async (file) => {
      try { return await devices.readFile(device, file); }
      catch (e) { if (MISSING.test(String(e?.message))) return null; throw e; }
    };
    let url = '';
    try {
      const r = await devices.runCommand(device, `git -C ${quote(path)} remote get-url origin`, { approved: true, timeout: timeoutMs });
      if (r?.ok) url = String(r.output ?? '').split('\n[stderr]\n')[0].trim().split('\n')[0] ?? '';
    } catch { /* no origin, or git unavailable: the folder name stands in */ }
    const repo = repoNameFrom(url, path);
    const out = { id: p.id, repo, file: null, notesFile: `${DEFAULT_NOTES_DIR}/${repo}.md`, sections: [] };
    try {
      let dir = DEFAULT_NOTES_DIR;
      try { dir = notesDirFrom(await tryRead(`${home}/${PLUGIN_CONFIG}`)) ?? dir; } catch { /* unreadable setting: the default folder */ }
      out.notesFile = `${dir.replace(/\/+$/, '')}/${repo}.md`;
      for (const file of [`${path}/.herdr/wherewasi.md`, `${path}/WHEREWASI.md`, expand(out.notesFile)]) {
        const text = await tryRead(file);
        if (text === null) continue;
        return { ...out, file, sections: parseNotes(redact(String(text).slice(0, MAX_CHARS))) };
      }
      return out;
    } catch (e) {
      return { ...out, error: String(e?.message ?? e).slice(0, 200) };
    }
  };
}
