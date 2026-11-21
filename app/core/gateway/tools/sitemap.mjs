import { existsSync, readFileSync } from 'node:fs';

// ---- the Site map module: a short guide you write to where things live (machines and ports, projects, services, rules), in markdown with
// "## " sections. Read on demand, so it costs tokens only when an engine asks. The file is re-read on every call, so edits need no restart.
export function register({ siteMapFile, add, log }) {
  if (!siteMapFile) return;
  add('lab_map', 'Where things live in the owner\'s setup: machines and ports, assistants, projects and repos, services, rules and gotchas (a guide the owner keeps). With no topic it returns the table of contents; with a topic (a heading word such as "machines" or "projects") it returns that section. Use it before guessing where something is; then check with a real tool, since the map can be stale.',
    { topic: { type: 'string' } }, [],
    async (a, caller) => {
      if (!existsSync(siteMapFile)) return { text: `The site map is switched on but its file is missing (${siteMapFile.split('/').pop()} in the install's config folder).` };
      const raw = readFileSync(siteMapFile, 'utf8').slice(0, 200000), parts = raw.split(/^## /m), head = parts.shift().trim(), secs = parts.map((x) => ({ title: x.split('\n')[0].trim(), body: x }));
      const want = String(a.topic ?? '').trim().toLowerCase(); log(caller, 'lab_map', 'read', want || '(contents)', 'ok');
      if (!want) return { text: `${head}\n\nSections: ${secs.map((x) => x.title).join(' | ')}\nCall lab_map again with a topic to read one.` };
      const hit = secs.filter((x) => x.title.toLowerCase().includes(want) || want.includes(x.title.toLowerCase().split(' ')[0]) || x.body.toLowerCase().includes(want));
      return { text: hit.length ? hit.map((x) => `## ${x.body.trim()}`).join('\n\n') : `No section matches "${a.topic}". Sections: ${secs.map((x) => x.title).join(' | ')}` };
    });
}
