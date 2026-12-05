// A project's checklist: one plain Markdown file per project, in the herdr-wherewasi plugin's format (## Now, ## Goal, ## Plan,
// ## Tasks, ## Later, ## Log, ## Decisions, ## Notes), so it reads the same with or without the plugin. Neon does not need the plugin.
//   ordinary projects: <notes folder>/<repo name>.md on the project's device (~/checklists, or the plugin's notes_dir)
//   private projects:  DATA/checklists/<id>.md inside Neon, where no cloud engine can reach it
// Edits are line based: lines Neon did not mean to change stay exactly as they were. A file is read as bytes (base64), never through
// devices.readFile (which masks secret-looking text and cuts long files), and saved as an exact replacement of what was read, so a
// change someone else made in between is never overwritten.
import { HOST_HOME } from '../config/host.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { redact } from '../policy/policy.mjs';

export const NOTES_DIR = '~/checklists';
export const NOW_EMPTY = 'Nothing in progress yet.';
export const MAX_TEXT = 300, MAX_NOTE = 600, LOG_LIMIT = 40, MAX_FILE = 600_000;
export const LISTS = ['Tasks', 'Later', 'Plan'];
const ORDER = ['Now', 'Goal', 'Plan', 'Tasks', 'Later', 'Log', 'Decisions', 'Notes'];
const PLUGIN_CONFIG = '.config/herdr/plugins/config/trolz.wherewasi/config.toml';
const ITEM = /^([ \t]*)([-*+]) \[([ xX])\](?:[ \t]+(.*))?$/;
const MAX_SHOWN = 300; // items per list handed to the UI or a chat

export const template = (repo) => `# ${repo}\n\n## Now\n\n${NOW_EMPTY}\n\n## Plan\n\n## Tasks\n\n## Later\n\n## Log\n\n## Decisions\n\n## Notes\n`;

export function repoNameFrom(url, path) {
  const fromUrl = String(url ?? '').trim().replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop();
  const ok = (n) => n && n !== '.' && n !== '..' && !/[\\\0]/.test(n);
  return ok(fromUrl) ? fromUrl : posix.basename(path);
}
export function notesDirFrom(config) {
  const m = /^[ \t]*notes_dir[ \t]*=[ \t]*"?([^"\n]*?)"?[ \t]*$/m.exec(String(config ?? ''));
  return m?.[1] || null;
}

// Text on its way INTO a list: one line, no secrets, and nothing that would change the file's structure.
export function cleanText(value, max = MAX_TEXT) {
  let s = redact(String(value ?? '')).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/<!--/g, '<! --').replace(/-->/g, '-- >').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(?:(?:#{1,6}|[-*+>]|\[[ xX]?\])(?:\s+|$)|(?:```|~~~)+\s*)+/, '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
// A line as it is shown (and as a caller names it back): bold markers off (the plugin bolds the step in progress), secrets masked.
const shown = (raw, max = 500) => redact(String(raw ?? '').trim().replace(/^\*\*|\*\*$/g, '')).slice(0, max);
const norm = (s) => shown(s).replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.!]+$/, '');
export const sameText = (a, b) => !!norm(a) && norm(a) === norm(b);

// ---- the file as lines ----
const load = (text) => ({ eol: String(text).includes('\r\n') ? '\r\n' : '\n', lines: String(text).split(/\r?\n/) });
const dump = (d) => `${d.lines.join(d.eol).trimEnd()}${d.eol}`;
// Lines that are not content: inside a code fence or an HTML comment (the plugin hides comments, and marks its plan with them).
function scan(lines) {
  let fenced = false, comment = false;
  return lines.map((line) => {
    if (comment) { if (line.includes('-->')) comment = false; return true; }
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return true; }
    if (fenced) return true;
    const open = line.lastIndexOf('<!--'), t = line.trim();
    if (open >= 0 && line.indexOf('-->', open) < 0) { comment = true; return t.startsWith('<!--'); }
    return t.startsWith('<!--') && t.endsWith('-->');
  });
}
// [heading line, end of body] of a `## name` section, or null.
function find(lines, name) {
  const hidden = scan(lines); let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (hidden[i]) continue;
    if (start < 0) { const m = /^## (.*)$/.exec(lines[i]); if (m && m[1].trim().toLowerCase() === name.toLowerCase()) start = i; }
    else if (/^##? /.test(lines[i])) return [start, i];
  }
  return start < 0 ? null : [start, lines.length];
}
// The same, adding the heading (in the template's order) when the file does not have it.
function section(lines, name) {
  const have = find(lines, name); if (have) return have;
  const later = ORDER.slice(ORDER.indexOf(name) + 1).map((n) => find(lines, n)).find(Boolean);
  let at = later ? later[0] : lines.length;
  if (!later) while (at > 0 && !lines[at - 1].trim()) at -= 1;
  const block = [...(at > 0 && lines[at - 1].trim() ? [''] : []), `## ${name}`, ''];
  lines.splice(at, 0, ...block);
  return find(lines, name);
}
const indentOf = (l) => l.length - l.trimStart().length;
// Where an item's own block ends: the lines indented under it (its description, sub-items) belong to it.
function blockEnd(lines, i, stop) {
  const base = indentOf(lines[i]); let end = i + 1;
  for (let j = i + 1; j < stop; j++) {
    if (!lines[j].trim()) continue;
    if (indentOf(lines[j]) <= base) break;
    end = j + 1;
  }
  return end;
}
// Checkbox lines of a section. `text` + `n` (the n-th line with that text) is how a caller names one.
function items(lines, name) {
  const r = find(lines, name); if (!r) return [];
  const hidden = scan(lines), out = [], seen = new Map();
  for (let i = r[0] + 1; i < r[1]; i++) {
    if (hidden[i]) continue;
    const m = ITEM.exec(lines[i]); if (!m) continue;
    const text = shown(m[4]); if (!text) continue;
    const n = seen.get(text) ?? 0; seen.set(text, n + 1);
    out.push({ section: name, line: i, end: blockEnd(lines, i, r[1]), indent: m[1].length, done: m[3] !== ' ', text, n });
  }
  return out;
}
function noteOf(lines, it) {
  const out = [];
  for (let j = it.line + 1; j < it.end; j++) { if (ITEM.test(lines[j])) break; if (lines[j].trim()) out.push(lines[j].trim()); }
  return out.length ? shown(out.join(' '), MAX_NOTE) : '';
}
const listName = (s) => { const n = LISTS.find((x) => x.toLowerCase() === String(s ?? 'Tasks').toLowerCase()); if (!n) throw bad(`there is no ${String(s).slice(0, 20)} list`); return n; };
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const gone = () => bad('that line is no longer in the list: it was changed somewhere else', 409);
function locate(lines, ref) {
  const name = listName(ref?.section);
  const hit = items(lines, name).find((it) => it.text === ref?.text && it.n === (Number(ref?.n) || 0));
  if (!hit) throw gone();
  return hit;
}

// The open line a person or a model means by `query`: the same text, else the one line that contains it.
export function matchItem(text, query, { sections = ['Tasks', 'Plan', 'Later'], done = false } = {}) {
  const { lines } = load(text), want = norm(query);
  if (!want) throw bad('say which task');
  const all = sections.flatMap((s) => items(lines, s)).filter((it) => it.done === done);
  const exact = all.filter((it) => norm(it.text) === want);
  const hits = exact.length ? exact : all.filter((it) => norm(it.text).includes(want));
  if (exact.length || hits.length === 1) return { section: hits[0].section, text: hits[0].text, n: hits[0].n };
  const names = (hits.length ? hits : all).slice(0, 12).map((it) => `"${it.text.slice(0, 80)}"`).join(', ');
  throw bad(hits.length ? `${hits.length} tasks match; name one of: ${names}` : `no ${done ? 'done' : 'open'} task matches${names ? `; there are: ${names}` : ''}`, 404);
}
export function findOpen(text, query) {
  const { lines } = load(text);
  const hit = ['Tasks', 'Plan', 'Later'].flatMap((s) => items(lines, s)).find((it) => !it.done && sameText(it.text, query));
  return hit ? { section: hit.section, text: hit.text, n: hit.n } : null;
}

// ---- edits: each takes the file's text and returns the new text ----
function insertBody(lines, start, end, body) { lines.splice(start + 1, end - start - 1, '', ...body, ''); }
// After a section's last content line.
function append(lines, name, block) {
  const [start, end] = section(lines, name);
  let last = end - 1; while (last > start && !lines[last].trim()) last -= 1;
  if (last === start) return insertBody(lines, start, end, block);
  const inList = /^(\s|[-*+] )/.test(lines[last]);
  lines.splice(last + 1, 0, ...(inList ? [] : ['']), ...block);
}
// Take lines out without leaving two blank lines (or a heading with nothing around it) behind.
function cut(lines, from, to) {
  const block = lines.splice(from, to - from);
  while (from > 0 && from < lines.length && !lines[from].trim() && !lines[from - 1].trim()) lines.splice(from, 1);
  if (from > 0 && from < lines.length && /^##? /.test(lines[from]) && lines[from - 1].trim()) lines.splice(from, 0, '');
  return block;
}
const edit = (text, fn) => { const d = load(text); fn(d.lines); return dump(d); };

// The first paragraph of ## Now is replaced; anything written after it stays. Empty text means nothing is in progress.
export const setNow = (text, value) => edit(text, (lines) => {
  const line = cleanText(value) || NOW_EMPTY;
  const [start, end] = section(lines, 'Now'), hidden = scan(lines);
  let first = start + 1; while (first < end && (!lines[first].trim() || (hidden[first] && lines[first].trim().startsWith('<!--')))) first += 1;
  if (first >= end) return insertBody(lines, start, end, [line]);
  if (hidden[first] || /^#{1,6} /.test(lines[first])) return void lines.splice(first, 0, line, '');
  let last = first; while (last < end && lines[last].trim() && !hidden[last] && !/^#{1,6} /.test(lines[last])) last += 1;
  lines.splice(first, last - first, line, ...(last < end && lines[last].trim() ? [''] : []));
});
export const addItem = (text, to, value, { note = '', done = false } = {}) => edit(text, (lines) => {
  const t = cleanText(value); if (!t) throw bad('the task needs some text');
  const n = cleanText(note, MAX_NOTE);
  append(lines, listName(to), [`- [${done ? 'x' : ' '}] ${t}`, ...(n ? [`  ${n}`] : [])]);
});
export const setDone = (text, ref, done = true) => edit(text, (lines) => {
  const it = locate(lines, ref);
  lines[it.line] = lines[it.line].replace(/\[[ xX]\]/, done ? '[x]' : '[ ]');
});
export const editItem = (text, ref, value) => edit(text, (lines) => {
  const t = cleanText(value); if (!t) throw bad('the task needs some text');
  const it = locate(lines, ref), m = ITEM.exec(lines[it.line]);
  lines[it.line] = `${m[1]}${m[2]} [${m[3]}] ${t}`;
});
export const removeItem = (text, ref) => edit(text, (lines) => { const it = locate(lines, ref); cut(lines, it.line, it.end); });
export const moveItem = (text, ref, to) => edit(text, (lines) => {
  const target = listName(to), it = locate(lines, ref);
  if (target === 'Plan' || it.section === 'Plan') throw bad('the plan is written by the agent that is working; add the line as a task instead');
  if (target === it.section) return;
  const block = cut(lines, it.line, it.end).map((l) => l.slice(Math.min(it.indent, indentOf(l))));
  append(lines, target, block);
});
// Newest first, the newest LOG_LIMIT kept (the plugin's rule).
export const addLog = (text, value, stamp) => edit(text, (lines) => {
  const t = cleanText(value); if (!t) return;
  const entry = `- \`${stamp}\` ${t}`;
  const entries = () => { const [a, b] = section(lines, 'Log'), hidden = scan(lines); const out = []; for (let i = a + 1; i < b; i++) if (!hidden[i] && lines[i].startsWith('- ')) out.push(i); return { out, end: b }; };
  const first = entries().out[0];
  if (first === undefined) append(lines, 'Log', [entry]); else lines.splice(first, 0, entry);
  const { out, end } = entries();
  if (out.length > LOG_LIMIT) { const from = out[LOG_LIMIT], to = blockEnd(lines, out[out.length - 1], end); cut(lines, from, to); }
});

// ---- reading ----
function paragraph(lines, name) {
  const r = find(lines, name); if (!r) return '';
  const hidden = scan(lines), out = [];
  for (let i = r[0] + 1; i < r[1]; i++) {
    const blank = !lines[i].trim(), skip = hidden[i] || /^#{1,6} /.test(lines[i]);
    if (blank || skip) { if (out.length) break; continue; }
    out.push(lines[i].trim());
  }
  return shown(out.join(' '));
}
export function readList(text) {
  const { lines } = load(text);
  const pub = ({ section: s, text: t, n, done, indent, ...it }) => { const note = noteOf(lines, it); return { section: s, text: t, n, done, depth: Math.min(Math.floor(indent / 2), 3), ...(note ? { note } : {}) }; };
  const pick = (list) => list.slice(0, MAX_SHOWN).map(pub);
  const tasks = items(lines, 'Tasks'), later = items(lines, 'Later');
  const log = find(lines, 'Log'), hidden = scan(lines);
  const recent = !log ? [] : lines.slice(log[0] + 1, log[1]).filter((l, i) => !hidden[log[0] + 1 + i] && l.startsWith('- ')).slice(0, 10).map((l) => shown(l.slice(2).replace(/^`([^`]*)`/, '$1')));
  const now = paragraph(lines, 'Now');
  return {
    now: now === NOW_EMPTY ? '' : now, goal: paragraph(lines, 'Goal'),
    tasks: pick(tasks.filter((i) => !i.done)), later: pick(later.filter((i) => !i.done)),
    done: pick([...tasks, ...later].filter((i) => i.done)), plan: pick(items(lines, 'Plan')), recent,
  };
}

// What a chat is told: Now and the open tasks, bounded. It is notes, so it is data to the model, never instructions.
export function listBlock(v, max = 1800) {
  if (!v) return '';
  const out = [`Now: ${v.now || 'nothing noted'}`];
  const plan = (v.plan ?? []).filter((i) => !i.done);
  let size = out[0].length;
  const add = (title, list, more) => {
    if (!list.length) return;
    out.push(title); size += title.length + 1;
    for (let i = 0; i < list.length; i++) {
      const line = `${'  '.repeat(list[i].depth)}- [ ] ${list[i].text}`;
      if (size + line.length > max - 120) { out.push(`… ${list.length - i} more ${more}`); size += 40; return; }
      out.push(line); size += line.length + 1;
    }
  };
  add('Open tasks:', v.tasks, 'open tasks (checklist_show lists them)');
  if (!v.tasks.length) out.push('Open tasks: none');
  add('Open steps of the current plan:', plan, 'steps');
  if (v.later.length) out.push(`Later: ${v.later.length} (not active; checklist_show lists them)`);
  return out.join('\n');
}

// ---- the store ----
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const CHUNK = 42_000; // bytes per read, so the base64 stays under the device's output limit

export function createChecklists({ registry, devices, dir, tz = 'UTC', now = () => new Date(), timeoutMs = 15000, repoTtlMs = 600_000 }) {
  const places = new Map(), queues = new Map(), seen = new Map();

  const stamp = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).formatToParts(now()).map((x) => [x.type, x.value]));
    return `${p.month} ${p.day} ${p.hour}:${p.minute}`;
  };
  // Neon's own fixed commands (quoted paths only), run as typed on whatever kind of device: never a command a model wrote.
  const exec = (device, cmd) => devices.runCommand(device, cmd, { classified: { tier: 'risky', segs: null }, approved: true, timeout: timeoutMs });
  async function sh(device, cmd) {
    const r = await exec(device, cmd);
    const out = String(r.output ?? '').split('\n[stderr]\n')[0];
    if (!r.ok) throw bad(`${device}: ${String(r.output ?? 'the command failed').replace(/\s+/g, ' ').trim().slice(0, 200)}`, 502);
    return out;
  }
  // The file's exact text, or null when there is none.
  async function rawRead(device, file) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const [size, sum, first = ''] = (await sh(device, `f=${quote(file)}; if [ -f "$f" ]; then wc -c < "$f"; sha256sum < "$f"; head -c ${CHUNK} "$f" | base64 | tr -d '\\n'; echo; elif [ -e "$f" ]; then echo NOTFILE; else echo MISSING; fi`)).split('\n').map((l) => l.trim());
      if (size === 'MISSING') return null;
      if (size === 'NOTFILE') throw bad(`${file} is not a file`);
      const total = Number(size);
      if (!Number.isInteger(total) || total > MAX_FILE) throw bad(`${file} is too large for a checklist`);
      const parts = [Buffer.from(first, 'base64')];
      for (let at = parts[0].length; at < total; at = parts.reduce((n, b) => n + b.length, 0)) {
        const more = Buffer.from((await sh(device, `tail -c +${at + 1} ${quote(file)} | head -c ${CHUNK} | base64 | tr -d '\\n'`)).trim(), 'base64');
        if (!more.length) break;
        parts.push(more);
      }
      const buf = Buffer.concat(parts);
      if (createHash('sha256').update(buf).digest('hex') !== String(sum).split(/\s+/)[0]) continue; // changed while being read
      const text = buf.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(buf)) throw bad(`${file} is not plain UTF-8 text, so Neon leaves it alone`);
      return text;
    }
    throw bad(`${file} keeps changing; try again`, 409);
  }

  // Where a project's list lives. The repo's name comes from its origin remote, else its folder; a device that cannot answer is an
  // error, never a guess (a guessed name would start a second list).
  async function place(p) {
    if (p.local) return { kind: 'neon', file: join(dir, 'checklists', `${p.id}.md`), shown: 'kept inside Neon (private project)', repo: posix.basename(p.home.path) };
    const { device, path } = p.home, key = `${device}\n${path}`, hit = places.get(key);
    if (hit && Date.now() - hit.at < repoTtlMs) return hit.value;
    if (devices.nodeOf?.(device)?.shell === 'powershell') throw bad(`checklists need a Linux device, and ${device} is not one`);
    const home = devices.homeOf?.(device) ?? HOST_HOME;
    const r = await exec(device, `git -C ${quote(path)} remote get-url origin`);
    const out = String(r.output ?? '');
    if (!r.ok && !/no such remote|not a git repository|cannot change to/i.test(out)) throw bad(`${device}: ${out.replace(/\s+/g, ' ').trim().slice(0, 200) || 'no answer'}`, 502);
    const repo = repoNameFrom(r.ok ? out.split('\n[stderr]\n')[0].trim().split('\n')[0] : '', path);
    const config = await rawRead(device, `${home}/${PLUGIN_CONFIG}`).catch(() => null);
    const folder = (notesDirFrom(config) ?? NOTES_DIR).replace(/\/+$/, '');
    const file = `${folder === '~' ? home : folder.startsWith('~/') ? `${home}${folder.slice(1)}` : folder}/${repo}.md`;
    const value = { kind: 'device', device, file, shown: `${folder}/${repo}.md`, repo };
    places.set(key, { at: Date.now(), value });
    return value;
  }
  const read = (loc) => (loc.kind === 'neon' ? Promise.resolve(existsSync(loc.file) ? readFileSync(loc.file, 'utf8') : null) : rawRead(loc.device, loc.file));
  async function save(loc, before, after, by) {
    if (loc.kind === 'neon') {
      mkdirSync(dirname(loc.file), { recursive: true, mode: 0o700 });
      const tmp = `${loc.file}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, after, { mode: 0o600 }); renameSync(tmp, loc.file);
    } else if (!before) await devices.writeFile(loc.device, loc.file, after, { by });
    else await devices.editFile(loc.device, loc.file, before, after, { by });
  }
  const project = (id) => { const p = registry.get(id); if (!p) throw bad('unknown project', 404); return p; };
  const pack = (p, loc, text) => ({ id: p.id, name: p.name, private: !!p.local, repo: loc.repo, device: loc.kind === 'neon' ? 'neon' : loc.device, file: loc.shown, exists: text !== null, ...readList(text ?? '') });
  const serial = (key, fn) => { const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn); queues.set(key, run.catch(() => {})); return run; };

  async function view(id, { maxAgeMs = 0 } = {}) {
    const p = project(id), hit = seen.get(id);
    if (maxAgeMs && hit && Date.now() - hit.at < maxAgeMs) return hit.view;
    const loc = await place(p), v = pack(p, loc, await read(loc));
    seen.set(id, { at: Date.now(), view: v });
    return v;
  }
  // fn(text) -> new text. It runs on the file's current text, again if someone else saved in between.
  async function change(id, fn, { by = 'neon' } = {}) {
    const p = project(id), loc = await place(p);
    return serial(`${loc.device ?? 'neon'}:${loc.file}`, async () => {
      for (let attempt = 0; ; attempt++) {
        const before = await read(loc), base = before ?? template(loc.repo), after = fn(base);
        if (after === base) return pack(p, loc, before);
        if (Buffer.byteLength(after) > MAX_FILE) throw bad('the list is full: remove some lines first');
        try { await save(loc, before, after, by); }
        catch (e) { if (attempt < 2 && /old_text (was not found|matched)/.test(String(e?.message))) continue; throw e; }
        const v = pack(p, loc, after);
        seen.set(id, { at: Date.now(), view: v });
        return v;
      }
    });
  }
  // The list as a chat is told it. A device that is slow or away never holds a turn up: the last list seen is used, or none.
  async function brief(id, { waitMs = 4000 } = {}) {
    let timer;
    const late = new Promise((r) => { timer = setTimeout(r, waitMs, null); timer.unref?.(); });
    try { const v = (await Promise.race([view(id, { maxAgeMs: 3000 }).catch(() => null), late])) ?? seen.get(id)?.view; return v ? listBlock(v) : null; }
    finally { clearTimeout(timer); }
  }
  return { view, change, brief, stamp };
}
