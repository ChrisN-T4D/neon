import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONVENTIONS, aboutNotes, chunkText, destOf, hintScope, htmlToText, readable, slug, stripFrontmatter, validScope } from '../memory/structure.mjs';
import { createImporter, hintFor, parseImportNotes, IMPORT_SYSTEM } from '../memory/ingest.mjs';
import { memoryRoutes } from '../core/server/routes/memory.mjs';

// A stand-in for memq with its real rules: a destination path from scope + title, refusal of anything that looks like a secret, a full inbox, in-place supersede.
function fakeVault({ inboxCap = 200 } = {}) {
  const notes = new Map(), inbox = new Map(); let n = 0;
  const curator = {
    index: async () => [...notes].map(([path, m]) => ({ path, title: m.title, scope: m.scope, kind: m.kind, status: 'active', tier0: !!m.tier0 })),
    list: async () => [...inbox].map(([id, m]) => ({ id, title: m.title, scope: m.scope, tier0: !!m.tier0 })),
    approve: async (id) => { const m = inbox.get(id), dest = destOf(m.scope, m.title); if (notes.has(dest) && dest !== m.supersedes) throw new Error(`${dest} exists`); if (m.supersedes) notes.delete(m.supersedes); notes.set(dest, { ...m }); inbox.delete(id); return `approved -> ${dest}`; },
  };
  const propose = async (note) => {
    if (/hunter2|sk-[a-z0-9]{16}/i.test(note.body)) throw new Error('refused: looks like it contains a secret. Store a pointer to where it lives, never the value.');
    if (inbox.size >= inboxCap) throw new Error('inbox is full; ask the curator to review first');
    const id = `20261123-0000${String(++n).padStart(2, '0')}-x`; inbox.set(id, { ...note }); return `proposed ${id}; waiting for curator approval`;
  };
  return { curator, propose, notes, inbox };
}
const tmp = () => mkdtempSync(join(tmpdir(), 'neon-import-'));
const done = async (imp) => { for (let i = 0; i < 400; i++) { const s = imp.status(); if (!s.running) return s; await new Promise((r) => setImmediate(r)); } throw new Error('import did not finish'); };
const llmReply = (fn) => ({ llm: { url: 'http://llm.test/v1', model: 'm' }, fetchImpl: async (url, init) => { const b = JSON.parse(init.body); const content = fn(b.messages[1].content, b.messages[0].content); if (content instanceof Error) throw content; return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) }; } });

// ---------- structure.mjs
test('structure: a destination is exactly memq\'s rule, so a duplicate is found before it is proposed', () => {
  assert.equal(destOf('global', 'How this memory is organised'), '_global/how-this-memory-is-organised.md');
  assert.equal(destOf('profile:code', 'Use tabs!'), '_profiles/code/use-tabs.md'); assert.equal(destOf('project:my-site', 'Deploy steps'), 'my-site/deploy-steps.md');
  assert.equal(destOf('project:x', '???'), 'x/note.md'); assert.equal(destOf('nonsense', 'a'), null);
  assert.equal(slug('A'.repeat(100)).length, 60); assert.equal(slug('  --Hello, World!--  '), 'hello-world');
  for (const ok of ['global', 'profile:code', 'project:my-site']) assert.ok(validScope(ok)); for (const bad of ['', 'profile:', 'project:Bad Name', 'student:x', 'global:x']) assert.ok(!validScope(bad), bad);
  assert.ok(CONVENTIONS.body.length < 8000 && /memory_propose/.test(CONVENTIONS.body) && /scope/.test(CONVENTIONS.body) && !CONVENTIONS.tier0);
});

test('structure: what you say about yourself becomes a few well-shaped notes, the first ones always loaded', () => {
  const notes = aboutNotes({ name: 'Sam', role: 'I teach statistics and build small web tools.', style: 'Be brief. Ask before deleting anything.', rules: 'Never email students. Always back up first.', tools: 'Home Assistant, Nextcloud', people: 'Partner: Alex', other: 'I travel in June.',
    projects: [{ name: 'Grade Helper', about: 'A tool that scores rubrics.' }, { name: 'grade helper', about: 'duplicate by name' }, { name: '', about: 'no name' }, { name: 'Site', about: '' }, { name: 'Course Site', about: 'The class website.' }] });
  assert.deepEqual(notes.map((n) => n.key), ['about', 'style', 'rules', 'tools', 'people', 'other', 'project:grade-helper', 'project:course-site']);
  const by = Object.fromEntries(notes.map((n) => [n.key, n]));
  assert.equal(by.about.title, 'About Sam'); assert.equal(by.about.scope, 'global'); assert.ok(by.about.tier0 && by.about.summary.startsWith('Sam: I teach')); assert.ok(by.about.summary.length <= 160);
  assert.ok(by.style.tier0 && by.rules.tier0 && !by.tools.tier0, 'a few always-loaded facts, not everything');
  assert.equal(by['project:grade-helper'].scope, 'project:grade-helper'); assert.equal(by['project:grade-helper'].title, 'Project: Grade Helper'); assert.equal(by.rules.kind, 'constraint'); assert.equal(by.style.kind, 'rule');
  assert.deepEqual(aboutNotes({}), []); assert.deepEqual(aboutNotes({ name: '  ', projects: 'nope' }), []);
  assert.equal(aboutNotes({ role: 'x'.repeat(5000) })[0].body.length < 700, true, 'long answers are cut to a sensible size');
});

test('structure: files are read as people wrote them: front matter dropped, HTML flattened, a sensible title found', () => {
  assert.deepEqual(stripFrontmatter('---\ntitle: "My Plan"\ntags: [a]\n---\nBody here'), { title: 'My Plan', body: 'Body here' }); assert.deepEqual(stripFrontmatter('no front matter'), { title: null, body: 'no front matter' });
  assert.equal(htmlToText('<h1>Title</h1><p>One &amp; two</p><script>evil()</script><ul><li>a</li><li>b</li></ul>'), '# Title\n\nOne & two\n\na\nb');
  assert.deepEqual(readable('plan.md', '---\ntitle: Real Title\n---\n# Heading\ntext'), { title: 'Real Title', text: '# Heading\ntext' });
  assert.equal(readable('weekly-review_notes.txt', 'plain words').title, 'weekly review notes'); assert.equal(readable('x.md', '# From Heading\nbody').title, 'From Heading');
  assert.equal(readable('page.html', '<title>t</title><h2>Section</h2><p>hi</p>').text.includes('<'), false);
});

test('structure: long documents are split at headings and paragraphs, in order, never into empty or oversized pieces', () => {
  assert.deepEqual(chunkText('short'), ['short']);
  const doc = `# One\n${'alpha '.repeat(300)}\n\n# Two\n${'beta '.repeat(300)}\n\n## Three\n${'gamma '.repeat(300)}`;
  const parts = chunkText(doc, 2000); assert.ok(parts.length >= 3); assert.ok(parts.every((p) => p.length <= 2000 && p.trim()), 'sized and non-empty');
  assert.ok(parts.join('\n').indexOf('alpha') < parts.join('\n').indexOf('beta') && parts.join('\n').indexOf('beta') < parts.join('\n').indexOf('gamma'), 'order kept');
  assert.ok(chunkText('x'.repeat(5000), 2000).every((p) => p.length <= 2000), 'one enormous paragraph is still split');
  assert.deepEqual(chunkText(''), []);
  assert.equal(hintScope('loose.md'), 'global'); assert.equal(hintScope('Work Notes/a.md'), 'project:work-notes');
  assert.equal(hintFor('Notes', 'Notes/Work/a.md'), 'project:work'); assert.equal(hintFor('Notes', 'Notes/loose.md'), 'project:notes'); assert.equal(hintFor('a/b', 'a/b/c/d.md'), 'project:c'); assert.equal(hintFor('', 'x.md'), 'global');
});

test('import: what the model says is cut to the shape memq accepts, and it cannot invent a project', () => {
  const reply = JSON.stringify({ notes: [
    { title: ' Deploys go through CI ', body: 'Pushes to main deploy after tests pass.', kind: 'decision', scope: 'project:other', tier0: true, summary: 'Deploys use CI' },
    { title: 'Area note', body: 'About home.', kind: 'weird', scope: 'profile:home' }, { title: 'Global', body: 'Everywhere.', scope: 'global' },
    { title: 'No summary', body: 'x', tier0: true }, { title: '', body: 'no title' }, { body: 'no title key' }, 'garbage', { title: 't', body: 'b'.repeat(20000) }] });
  const n = parseImportNotes(`Here you go: ${reply} thanks`, { max: 10, hint: 'project:site' });
  assert.deepEqual(n.map((x) => [x.title, x.scope, x.kind]), [['Deploys go through CI', 'project:site', 'decision'], ['Area note', 'profile:home', 'fact'], ['Global', 'global', 'fact'], ['No summary', 'project:site', 'fact'], ['t', 'project:site', 'fact']]);
  assert.deepEqual([n[0].tier0, n[0].summary, n[3].tier0], [true, 'Deploys use CI', undefined]); assert.ok(n[4].body.length <= 7500);
  assert.deepEqual(parseImportNotes('no json here', { hint: 'global' }), []); assert.deepEqual(parseImportNotes('{ "notes": "nope" }', { hint: 'global' }), []); assert.equal(parseImportNotes(reply, { max: 2, hint: 'global' }).length, 2);
  assert.ok(/NEVER include secrets/.test(IMPORT_SYSTEM) && /JSON only/.test(IMPORT_SYSTEM));
});

// ---------- the interview
test('about: the vault begins with its conventions, notes are filed with the right scopes, and answering again replaces them instead of adding copies', async () => {
  const v = fakeVault(), after = []; const imp = createImporter({ curator: v.curator, propose: v.propose, afterFiling: async (x) => after.push(x) });
  const first = await imp.about({ name: 'Sam', role: 'Teacher', style: 'Brief please.', projects: [{ name: 'Site', about: 'The class site.' }] });
  assert.equal(first.structured, true); assert.deepEqual(first.failed, []); assert.deepEqual(first.made.map((m) => m.title), ['About Sam', 'How the owner likes to work with Neon', 'Project: Site']);
  assert.deepEqual([...v.notes.keys()].sort(), ['_global/about-sam.md', '_global/how-the-owner-likes-to-work-with-neon.md', '_global/how-this-memory-is-organised.md', 'site/project-site.md']);
  assert.equal(v.notes.get('_global/about-sam.md').tier0, true); assert.equal(v.notes.get('site/project-site.md').scope, 'project:site'); assert.equal(v.inbox.size, 0, 'filed, nothing waiting');
  assert.ok(after.some((x) => x.tier0), 'the always-loaded facts reach the instructions');
  const again = await imp.about({ name: 'Sam', role: 'Teacher and builder', style: 'Brief please.', projects: [{ name: 'Site', about: 'The class site, rebuilt.' }] });
  assert.equal(again.structured, false, 'the conventions note is made once'); assert.ok(again.made.every((m) => m.replaced), 'the same answers replace the same notes');
  assert.equal(v.notes.size, 4, 'no copies'); assert.match(v.notes.get('_global/about-sam.md').body, /Teacher and builder/); assert.match(v.notes.get('site/project-site.md').body, /rebuilt/);
  await assert.rejects(() => imp.about({}), (e) => e.status === 400 && /at least one answer/.test(e.message));
});

test('about: a secret in an answer is refused with a reason, the other answers still go in, and "wait for review" leaves them for the owner', async () => {
  const v = fakeVault(); const imp = createImporter({ curator: v.curator, propose: v.propose });
  const r = await imp.about({ name: 'Sam', tools: 'My router password is hunter2' });
  assert.equal(r.made.length, 1); assert.equal(r.failed.length, 1); assert.match(r.failed[0].reason, /looks like it contains a secret/); assert.equal(r.failed[0].title, 'Tools and services the owner uses');
  const w = fakeVault(), imp2 = createImporter({ curator: w.curator, propose: w.propose });
  const waiting = await imp2.about({ name: 'Pat' }, { autoFile: false });
  assert.equal(waiting.made[0].filed, false); assert.equal(w.inbox.size, 1, 'the conventions note is filed, the answer waits'); assert.ok(w.notes.has('_global/how-this-memory-is-organised.md') && !w.notes.has('_global/about-pat.md'));
});

// ---------- importing files
const files = [{ name: 'Gym plan.md', text: '# Gym plan\nMonday: squats. Wednesday: press.' }, { name: 'Wifi.txt', text: 'The guest network is called Cottage. The router is in the hall.' }, { name: 'photo.png', text: 'not text' }, { name: 'empty.md', text: '   ' }];

test('import: files kept as they are become notes in the chosen scope, with a plain summary, and running it again only does what is new', async () => {
  const v = fakeVault(), dir = tmp(), stateFile = join(dir, 'import.json'); const imp = createImporter({ curator: v.curator, propose: v.propose, stateFile });
  try {
    const started = await imp.start({ files, mode: 'asis', scope: 'profile:home' });
    assert.equal(started.state, 'running'); assert.equal(started.total, 2); assert.match(started.problems[0], /2 files were not readable \(Markdown, text, HTML, PDF, Word \.docx and pictures of text only\)/);
    const end = await done(imp);
    assert.equal(end.state, 'done'); assert.equal(end.notes.proposed, 2); assert.match(end.summary, /2 files read: 2 notes waiting for your review\./);
    assert.deepEqual([...v.inbox.values()].map((m) => [m.title, m.scope, m.kind]).sort(), [['Gym plan', 'profile:home', 'fact'], ['Wifi', 'profile:home', 'fact']]);
    assert.ok(v.notes.has('_global/how-this-memory-is-organised.md'), 'the structure was started first');
    assert.equal(statSync(stateFile).mode & 0o777, 0o600);
    await imp.start({ files, mode: 'asis', scope: 'profile:home' }); const again = await done(imp);
    assert.equal(again.alreadyRead, 2); assert.equal(again.notes.proposed, 0); assert.equal(v.inbox.size, 2, 'nothing proposed twice'); assert.match(again.summary, /\(2 already done before\)/);
    const fresh = createImporter({ curator: v.curator, propose: v.propose, stateFile }); await fresh.start({ files, mode: 'asis', scope: 'profile:home' });
    assert.equal((await done(fresh)).alreadyRead, 2, 'remembered across restarts');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('import: files with the same name get numbered titles, a note already in memory is skipped, and a secret is skipped with the file named', async () => {
  const v = fakeVault(); v.notes.set('_global/gym-plan.md', { title: 'Gym plan', scope: 'global', kind: 'fact' });
  const imp = createImporter({ curator: v.curator, propose: v.propose });
  await imp.start({ files: [{ name: 'Gym plan.md', text: 'Already there.' }, { name: 'a/Notes.md', text: 'first' }, { name: 'b/Notes.md', text: 'second' }, { name: 'Router.md', text: 'The password is hunter2, keep it safe.' }], mode: 'asis', scope: 'global', autoFile: true });
  const end = await done(imp);
  assert.deepEqual([...v.notes.keys()].filter((k) => k.includes('notes')).sort(), ['_global/notes-2.md', '_global/notes.md'], 'both kept, the second numbered');
  assert.equal(end.notes.duplicate, 1, 'the note already in memory is skipped'); assert.equal(end.notes.skipped, 1); assert.match(end.problems[0], /Router\.md: refused: looks like it contains a secret/);
  assert.match(end.summary, /filed/); assert.equal(v.inbox.size, 0);
});

test('import: with a local model each part is read and only what is worth keeping is filed; the model cannot move notes to a project it made up', async () => {
  const v = fakeVault(), seen = [];
  const m = llmReply((user, system) => { seen.push({ user, system }); return JSON.stringify({ notes: [{ title: `Fact from ${/Document: (.+)/.exec(user)[1]}`, body: 'Something durable.', kind: 'decision', scope: 'project:invented' }] }); });
  const imp = createImporter({ curator: v.curator, propose: v.propose, ...m });
  await imp.start({ folders: ['Work'], mode: 'distill', autoFile: true, ...{} }).catch((e) => assert.equal(e.status, 409, 'no collector here'));
  const imp2 = createImporter({ curator: v.curator, propose: v.propose, ...m, collect: ({ folders }) => ({ refused: [], held: 0, files: [{ rel: 'Work/API/Design.md', folder: 'Work', text: '# API design\nWe use REST and version in the path.' }, { rel: 'Work/Standup.md', folder: 'Work', text: 'Daily at 9.' }] }) });
  await imp2.start({ folders: ['Work'], mode: 'distill', autoFile: true });
  const end = await done(imp2);
  assert.equal(end.state, 'done'); assert.equal(seen.length, 2); assert.ok(seen.every((s) => s.system.includes('NEVER include secrets')));
  assert.match(seen[0].user, /Document: API design\nSuggested scope: project:api/); assert.match(seen[1].user, /Suggested scope: project:work/);
  assert.deepEqual([...v.notes].filter(([k]) => !k.startsWith('_global')).map(([k, n]) => [k, n.scope, n.kind]).sort(), [['api/fact-from-api-design.md', 'project:api', 'decision'], ['work/fact-from-standup.md', 'project:work', 'decision']]);
});

test('import: with no local model it says so for "pick out what matters", and defaults to keeping files as they are', async () => {
  const v = fakeVault(), imp = createImporter({ curator: v.curator, propose: v.propose });
  await assert.rejects(() => imp.start({ files, mode: 'distill' }), (e) => e.status === 409 && /needs a local model/.test(e.message));
  const s = await imp.start({ files }); assert.equal(s.mode, 'asis'); await done(imp);
  const withModel = createImporter({ curator: v.curator, propose: v.propose, ...llmReply(() => '{"notes":[]}') }); assert.equal((await withModel.start({ files: [files[0]], limit: 1 })).mode, 'distill', 'with a model, picking out what matters is the default');
  await done(withModel);
});

test('import: a local model that stops answering ends the run with a reason after three tries; the file is not marked as read', async () => {
  const v = fakeVault(), dir = tmp(), stateFile = join(dir, 's.json'); let calls = 0;
  const imp = createImporter({ curator: v.curator, propose: v.propose, stateFile, ...llmReply(() => { calls++; return new Error('connect ECONNREFUSED'); }) });
  try {
    await imp.start({ files: [1, 2, 3, 4, 5].map((i) => ({ name: `n${i}.md`, text: `note ${i}` })), mode: 'distill' });
    const end = await done(imp);
    assert.equal(end.state, 'failed'); assert.match(end.message, /local model did not answer.*Nothing more was read/); assert.equal(calls, 3);
    assert.ok(!existsSync(stateFile) || Object.keys(JSON.parse(readFileSync(stateFile, 'utf8')).files).length === 0, 'unread files stay unread');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('import: a full review inbox pauses the run with what to do, and the files already read are remembered', async () => {
  const v = fakeVault({ inboxCap: 3 }); const imp = createImporter({ curator: v.curator, propose: v.propose });
  await imp.start({ files: [1, 2, 3, 4, 5].map((i) => ({ name: `n${i}.md`, text: `note ${i}` })), mode: 'asis' });
  const end = await done(imp);
  assert.equal(end.state, 'paused'); assert.match(end.message, /inbox is full.*Keep or drop some, then import again/); assert.ok(end.notes.proposed >= 1);
  const r = await imp.fileAll(); assert.ok(r.filed >= 1 && r.pending.length === 0);
  await imp.start({ files: [1, 2, 3, 4, 5].map((i) => ({ name: `n${i}.md`, text: `note ${i}` })), mode: 'asis' }); const second = await done(imp);
  assert.ok(second.alreadyRead >= 1 && second.state === 'done', 'it carries on from where it stopped'); assert.equal(v.inbox.size + [...v.notes.keys()].filter((k) => /^_global\/n\d/.test(k)).length, 5, 'every file ends up as exactly one note');
});

test('import: one at a time, cancelable, capped per run, and bad input is refused in words', async () => {
  const v = fakeVault(); const imp = createImporter({ curator: v.curator, propose: v.propose, maxFiles: 3 });
  const many = Array.from({ length: 8 }, (_, i) => ({ name: `f${i}.md`, text: `body ${i}` }));
  const s = await imp.start({ files: many, mode: 'asis' }); assert.equal(s.total, 3); assert.match(s.problems.join(' '), /5 more files were left for next time/);
  await assert.rejects(() => imp.start({ files: many }), (e) => e.status === 409 && /already running/.test(e.message)); await done(imp);
  await assert.rejects(() => imp.start({}), /Choose folders or files/); await assert.rejects(() => imp.start({ files: [{ name: 'x.png', text: 'x' }] }), /nothing readable/i);
  await assert.rejects(() => imp.start({ files, scope: 'student:grades' }), /scope must be/); await assert.rejects(() => imp.start({ folders: ['a'] }), (e) => e.status === 409);
  const big = createImporter({ curator: v.curator, propose: v.propose }); await big.start({ files: many, mode: 'asis' }); big.cancel(); assert.equal((await done(big)).state, 'cancelled');
});

test('import: workspace folders keep the walls\' report, name the folders as scopes, and can also keep the originals searchable', async () => {
  const v = fakeVault(), kept = [];
  const imp = createImporter({ curator: v.curator, propose: v.propose, keepSearchable: async (f) => kept.push(f),
    collect: () => ({ refused: ['secrets (walled: secrets or student data)'], held: 2, files: [{ rel: 'Notes/Home/Plants.md', folder: 'Notes', text: 'Water the fern weekly.' }, { rel: 'Notes/Ideas.md', folder: 'Notes', text: 'Build a bird feeder.' }] }) });
  await imp.start({ folders: ['Notes'], mode: 'asis', autoFile: true, keepOriginals: true }); const end = await done(imp);
  assert.deepEqual(end.problems, ['refused: secrets (walled: secrets or student data)', '2 secret or student files were left out']); assert.deepEqual(kept, [['Notes']]); assert.equal(end.originals, true);
  assert.deepEqual([...v.notes].filter(([k]) => !k.startsWith('_global')).map(([k, n]) => [k, n.scope]).sort(), [['home/plants.md', 'project:home'], ['notes/ideas.md', 'project:notes']]);
});

test('paste: one text becomes a note now, and a long or empty one is refused in words', async () => {
  const v = fakeVault(), imp = createImporter({ curator: v.curator, propose: v.propose });
  const r = await imp.paste({ text: 'We always ship on Thursdays.', title: 'Ship day', scope: 'profile:ops', autoFile: true });
  assert.equal(r.proposed, 1); assert.equal(r.filed, 1); assert.equal(v.notes.get('_profiles/ops/ship-day.md').scope, 'profile:ops');
  await assert.rejects(() => imp.paste({ text: '  ' }), /Paste some text/); await assert.rejects(() => imp.paste({ text: 'x'.repeat(60001) }), /too long/); await assert.rejects(() => imp.paste({ text: 'a', scope: 'bogus' }), /scope must be/);
  assert.equal((await imp.paste({ text: 'My key is sk-abcdefghijklmnop1234.', title: 'Secret' })).skipped, 1);
});

test('file all and structure: every waiting note is kept one at a time, failures are named, and the structure is counted by scope', async () => {
  const v = fakeVault(); const imp = createImporter({ curator: v.curator, propose: v.propose });
  await imp.about({ name: 'Sam', projects: [{ name: 'Site', about: 'x' }] }, { autoFile: false });
  v.inbox.set('20261123-000099-x', { title: 'About Sam', scope: 'global', kind: 'fact' }); // a clash with a note that is already in memory
  const r = await imp.fileAll(); assert.ok(r.filed >= 2); assert.equal(r.failed.length, 1); assert.match(r.failed[0].reason, /exists/); assert.equal(r.failed[0].title, 'About Sam');
  const s = await imp.structure(); assert.equal(s.total, v.notes.size); assert.deepEqual(s.scopes.find((x) => x.name === 'project:site'), { name: 'project:site', count: 1 }); assert.ok(s.scopes[0].count >= s.scopes.at(-1).count, 'biggest first'); assert.ok(s.alwaysLoaded >= 1);
});

// ---------- the routes
test('routes: Add to memory is for the signed-in owner, validates what it is sent, and says plainly when it is not available', async () => {
  const v = fakeVault(), audit = [], calls = [];
  const importer = { structure: async () => ({ total: 3, scopes: [], kinds: [], alwaysLoaded: 0 }), status: () => ({ state: 'idle', running: false }), cancel: () => true,
    start: async (o) => { calls.push(['start', o]); return { state: 'running', total: 1 }; }, about: async (a, o) => { calls.push(['about', a, o]); return { made: [{ title: 'x' }], failed: [], structured: false }; },
    paste: async (o) => { calls.push(['paste', o]); return { proposed: 1, filed: 0, duplicate: 0, skipped: 0 }; }, fileAll: async () => ({ filed: 2, failed: [], pending: [] }) };
  const memory = { mode: 'bundled', curator: { list: async () => [], ...v.curator }, importer, localModel: true, workspaceFolders: () => [{ name: 'Notes', files: 4 }], audit: (who, op, id) => audit.push([op, id]), lastArchive: () => null };
  const json = (_res, status, value) => ({ status, value });
  const call = (method, path, body, who = { kind: 'ui', user: 'o' }, mem = memory) => memoryRoutes({ memory: mem, json, body: async () => body }, { req: { method }, res: {}, parts: path.split('/').filter(Boolean), who });
  assert.equal((await call('GET', '/settings/memory/options', undefined, { kind: 'agent' })).status, 403);
  const o = await call('GET', '/settings/memory/options'); assert.deepEqual([o.value.available, o.value.localModel, o.value.folders], [true, true, [{ name: 'Notes', files: 4 }]]);
  assert.equal((await call('GET', '/settings/memory/import')).value.state, 'idle');
  assert.equal((await call('POST', '/settings/memory/import', { folders: 'Notes' })).status, 400); assert.equal((await call('POST', '/settings/memory/import', { folders: Array(21).fill('a') })).status, 400); assert.equal((await call('POST', '/settings/memory/import', { files: Array(301).fill({}) })).status, 400);
  const s = await call('POST', '/settings/memory/import', { folders: ['Notes'], mode: 'asis', autoFile: true, keepOriginals: true, bogus: 1 }); assert.equal(s.status, 202);
  assert.deepEqual(calls[0][1], { folders: ['Notes'], files: null, mode: 'asis', scope: 'global', autoFile: true, keepOriginals: true, limit: undefined });
  await call('POST', '/settings/memory/import', { files: [{ name: 'a.md', text: 'x' }], scope: 'project:site' }); assert.equal(calls[1][1].autoFile, false, 'wait for review unless asked'); assert.equal(calls[1][1].scope, 'project:site');
  const a = await call('POST', '/settings/memory/about', { answers: { name: 'Sam' } }); assert.equal(a.status, 200); assert.deepEqual(calls[2], ['about', { name: 'Sam' }, { autoFile: true }]); assert.ok(a.value.structure && a.value.pending);
  assert.equal((await call('POST', '/settings/memory/about', { answers: { name: 'Sam' }, autoFile: false })).status, 200); assert.equal(calls[3][2].autoFile, false);
  assert.equal((await call('POST', '/settings/memory/paste', { text: 'hi', title: 't' })).status, 200); assert.equal((await call('POST', '/settings/memory/file-all')).value.filed, 2);
  assert.equal((await call('POST', '/settings/memory/import/cancel')).value.cancelled, true);
  assert.deepEqual(audit.map((x) => x[0]), ['memory.import', 'memory.import', 'memory.about', 'memory.about', 'memory.paste', 'memory.file-all']);
  const none = await call('POST', '/settings/memory/about', { answers: {} }, undefined, { ...memory, importer: null }); assert.equal(none.status, 404); assert.match(none.value.error, /not available here/);
  assert.equal((await call('GET', '/settings/memory/options', undefined, undefined, { ...memory, importer: null })).value.available, false);
  const refused = await memoryRoutes({ memory: { ...memory, importer: { ...importer, about: async () => { throw Object.assign(new Error('Write at least one answer first.'), { status: 400 }); } } }, json, body: async () => ({}) }, { req: { method: 'POST' }, res: {}, parts: ['settings', 'memory', 'about'], who: { kind: 'ui' } });
  assert.equal(refused.status, 400); assert.match(refused.value.error, /at least one answer/);
});

// ---------- the page
import vm from 'node:vm';
function memoryPage(responses) {
  const make = (tag) => ({ tag, nodeType: 1, children: [], attrs: {}, isConnected: true, setAttribute(k, v) { this.attrs[k] = v; }, append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; } });
  const document = { createElement: make, createTextNode: (text) => ({ nodeType: 3, textContent: text }) };
  let tab; const opened = [], calls = [];
  const window = { neonSettings: { register: (x) => { tab = x; }, open: (id) => opened.push(id) } };
  const fetchImpl = async (url, opts = {}) => { const method = opts.method ?? 'GET', body = opts.body ? JSON.parse(opts.body) : undefined; if (method !== 'GET') calls.push({ method, url, body }); const r = await responses({ url, method, body }); const http = typeof r.status === 'number' ? r.status : 200; return { ok: http < 400, status: http, json: async () => r.json ?? r }; };
  vm.runInNewContext(readFileSync(new URL('../web/settings-memory.js', import.meta.url), 'utf8'), { document, window, fetch: fetchImpl, setTimeout: (fn) => setImmediate(fn), Date, JSON, Promise, Array, Object, String, encodeURIComponent, confirm: () => true, prompt: () => 'no', console, btoa, TextEncoder, Uint8Array: Uint8Array });
  const host = make(); tab.mount(host);
  const raw = (n) => [n.textContent ?? '', ...(n.children ?? []).map(raw)].join(' '), text = (n) => raw(n).replace(/\s+/g, ' ').trim();
  const find = (n, p) => (p(n) ? n : (n.children ?? []).map((c) => find(c, p)).find(Boolean)), all = (n, p, out = []) => { if (p(n)) out.push(n); (n.children ?? []).forEach((c) => all(c, p, out)); return out; };
  const button = (label, scope = host) => find(scope, (n) => n.tag === 'button' && text(n) === label);
  const labelled = (label) => find(host, (n) => n.tag === 'label' && text(n).startsWith(label));
  const input = (label) => find(labelled(label), (n) => n.tag === 'input' || n.tag === 'textarea' || n.tag === 'select');
  const settle = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r)); };
  return { host, text, find, all, button, input, labelled, settle, opened, calls };
}
const baseView = { mode: 'bundled', status: { notes: 4, pending: 0 }, pending: [], lastArchive: null };
const baseOpts = (o = {}) => ({ available: true, localModel: true, folders: [{ name: 'Notes', files: 12 }, { name: 'Journal', files: 1 }], structure: { total: 4, scopes: [{ name: 'global', count: 3 }, { name: 'project:site', count: 1 }], kinds: [], alwaysLoaded: 2 }, ...o });

test('page: Add to memory shows what is in memory and the three ways to add to it', async () => {
  const p = memoryPage(({ url }) => (url === '/settings/memory/options' ? baseOpts() : url === '/settings/memory/import' ? { state: 'idle', running: false } : baseView)); await p.settle();
  const t = p.text(p.host);
  for (const s of ['Add to memory', 'In memory now: 4 notes · global 3 · project:site 1 · 2 always loaded', 'Tell Neon about you', 'Import notes', 'Paste a note', 'It uses your local model, never a cloud engine']) assert.ok(t.includes(s), s);
  const off = memoryPage(({ url }) => (url === '/settings/memory/options' ? { available: false } : baseView)); await off.settle();
  assert.match(off.text(off.host), /Adding to memory is not available here yet/); assert.ok(!off.button('Tell Neon about you'));
});

test('page: "Tell Neon about you" sends only the answers you gave, files them, and says what happened', async () => {
  const p = memoryPage(({ url, method, body }) => {
    if (url === '/settings/memory/about') return { made: [{ title: 'About Sam', filed: true, replaced: false }, { title: 'Project: Site', filed: true, replaced: true }], failed: [{ title: 'Tools and services the owner uses', reason: 'refused: looks like it contains a secret' }], structured: true, pending: [], structure: baseOpts().structure };
    return url === '/settings/memory/options' ? baseOpts() : url === '/settings/memory/import' ? { state: 'idle' } : baseView; });
  await p.settle(); p.button('Tell Neon about you').onclick(); await p.settle();
  for (const l of ['What should Neon call you?', 'What do you do?', 'How should Neon work with you?', 'Anything Neon must always or never do?', 'Tools and services you use', 'Project name']) assert.ok(p.labelled(l), l);
  p.input('What should Neon call you?').oninput({ target: { value: 'Sam' } }); p.input('What do you do?').oninput({ target: { value: 'Teach statistics' } });
  p.input('Project name').oninput({ target: { value: 'Site' } }); p.input('What it is').oninput({ target: { value: 'The class site' } });
  p.button('Save to memory').onclick(); await p.settle();
  assert.deepEqual(p.calls.at(-1), { method: 'POST', url: '/settings/memory/about', body: { answers: { name: 'Sam', role: 'Teach statistics', style: '', rules: '', tools: '', people: '', other: '', projects: [{ name: 'Site', about: 'The class site' }] }, autoFile: true } });
  const t = p.text(p.host); assert.match(t, /Filed 2 notes \(answering again replaces what you said before\)/); assert.match(t, /started the vault with a note on how it is organised/); assert.match(t, /Not saved: Tools and services the owner uses \(refused: looks like it contains a secret\)/);
  p.button('Add another project').onclick(); await p.settle(); assert.equal(p.all(p.host, (n) => n.tag === 'label' && p.text(n).startsWith('Project name')).length, 2);
});

test('page: importing folders starts a run, shows its progress, and ends with a plain summary; no local model means no "pick out what matters"', async () => {
  let polls = 0;
  const p = memoryPage(({ url, method, body }) => {
    if (url === '/settings/memory/import' && method === 'POST') return { status: 202, json: { state: 'running', running: true, total: 2, done: 0, notes: { proposed: 0 } } };
    if (url === '/settings/memory/import') { polls++; return polls < 3 ? { state: 'running', running: true, total: 2, done: polls - 1, current: 'Notes/Plants.md', notes: { proposed: polls } } : { state: 'done', running: false, total: 2, done: 2, notes: { proposed: 3 }, summary: '2 files read: 3 notes waiting for your review.', problems: ['Notes/Router.md: refused: looks like it contains a secret'] }; }
    return url === '/settings/memory/options' ? baseOpts() : baseView; });
  await p.settle(); p.button('Import notes').onclick(); await p.settle();
  let t = p.text(p.host); assert.ok(t.includes('Notes (12 files)') && t.includes('Journal (1 file)') && t.includes('Pick out what matters (uses your local model)') && t.includes('Also keep the original files searchable'));
  assert.equal(p.button('Start importing') !== undefined, true);
  p.button('Start importing').onclick(); await p.settle(); assert.match(p.text(p.host), /Choose at least one folder/); assert.equal(p.calls.length, 0, 'nothing is sent without a folder');
  const box = p.find(p.host, (n) => n.tag === 'input' && n.attrs.type === 'checkbox' && /Notes \(12/.test(p.text(n.parent ?? n)))
    ?? p.all(p.host, (n) => n.tag === 'label' && p.text(n).startsWith('Notes (12')).map((l) => p.find(l, (n) => n.tag === 'input'))[0];
  box.onchange({ target: { checked: true } });
  p.find(p.labelled('Also keep'), (n) => n.tag === 'input').onchange({ target: { checked: true } });
  p.button('Start importing').onclick(); await p.settle();
  assert.deepEqual(p.calls.at(-1), { method: 'POST', url: '/settings/memory/import', body: { mode: 'distill', autoFile: false, folders: ['Notes'], keepOriginals: true } });
  t = p.text(p.host); assert.match(t, /2 files read: 3 notes waiting for your review\./); assert.match(t, /1 thing to know/); assert.match(t, /Router\.md: refused/);
  const none = memoryPage(({ url }) => (url === '/settings/memory/options' ? baseOpts({ localModel: false }) : url === '/settings/memory/import' ? { state: 'idle' } : baseView)); await none.settle(); none.button('Import notes').onclick(); await none.settle();
  assert.match(none.text(none.host), /needs a local model, and none is set up\. Your text never goes to a cloud engine/);
  const asis = none.all(none.host, (n) => n.tag === 'input' && n.attrs.type === 'radio' && 'disabled' in n.attrs); assert.equal(asis.length, 1, 'only the model option is disabled');
});

test('page: uploaded files are read in the browser and sent with the scope you chose', async () => {
  const p = memoryPage(({ url, method }) => (url === '/settings/memory/import' && method === 'POST' ? { status: 202, json: { state: 'done', running: false, total: 1, done: 1, notes: { proposed: 1 }, summary: '1 file read: 1 note waiting for your review.' } } : url === '/settings/memory/options' ? baseOpts() : url === '/settings/memory/import' ? { state: 'idle' } : baseView));
  await p.settle(); p.button('Import notes').onclick(); await p.settle();
  p.find(p.labelled('Files from this computer'), (n) => n.tag === 'input').onchange(); await p.settle();
  const picker = p.find(p.host, (n) => n.tag === 'input' && n.attrs.type === 'file'); assert.ok(picker && /\.md/.test(picker.attrs.accept));
  await picker.onchange({ target: { files: [{ name: 'Gym plan.md', size: 40, text: async () => '# Gym plan\nSquats.' }, { name: 'photo.bmp', size: 10, text: async () => 'x' }, { name: 'huge.md', size: 9_000_000, text: async () => 'x' }] } }); await p.settle();
  assert.match(p.text(p.host), /1 file ready/);
  p.find(p.labelled('One project'), (n) => n.tag === 'input').onchange(); await p.settle(); p.find(p.host, (n) => n.tag === 'input' && n.attrs.placeholder?.includes('project')).oninput({ target: { value: 'Home Life' } });
  p.button('Start importing').onclick(); await p.settle();
  assert.deepEqual(p.calls.at(-1).body, { mode: 'distill', autoFile: false, files: [{ name: 'Gym plan.md', text: '# Gym plan\nSquats.' }], scope: 'project:home-life' });
});

test('page: pasting a note, and keeping every waiting note after a confirmation', async () => {
  let pending = [{ id: 'a', title: 'One', scope: 'global', kind: 'fact', agent: 'neon-import' }, { id: 'b', title: 'Two', scope: 'global', kind: 'fact', agent: 'neon-import' }];
  const p = memoryPage(({ url, method }) => {
    if (url === '/settings/memory/paste') return { proposed: 1, filed: 0, duplicate: 0, skipped: 0, pending, structure: baseOpts().structure };
    if (url === '/settings/memory/file-all') { pending = []; return { filed: 2, failed: [], pending, structure: baseOpts().structure }; }
    return url === '/settings/memory/options' ? baseOpts() : url === '/settings/memory/import' ? { state: 'idle' } : { ...baseView, pending, status: { notes: 4, pending: pending.length } }; });
  await p.settle(); p.button('Paste a note').onclick(); await p.settle();
  p.input('The text').oninput({ target: { value: 'We ship on Thursdays.' } }); p.input('Title (optional)').oninput({ target: { value: 'Ship day' } });
  p.button('Add to memory').onclick(); await p.settle();
  assert.deepEqual(p.calls.at(-1), { method: 'POST', url: '/settings/memory/paste', body: { text: 'We ship on Thursdays.', title: 'Ship day', scope: 'global', mode: 'asis', autoFile: false } }); assert.match(p.text(p.host), /1 waiting for your review below/);
  assert.ok(p.button('Keep all 2'), 'two are waiting'); p.button('Keep all 2').onclick(); await p.settle();
  assert.equal(p.calls.at(-1).url, '/settings/memory/file-all'); assert.match(p.text(p.host), /Kept 2 notes/); assert.ok(!p.button('Keep all 2')); assert.match(p.text(p.host), /Nothing to review/);
});

test('page: small uploads are sized in characters, and the import summary is dropped once everything it proposed has been kept', async () => {
  let pending = [{ id: 'a', title: 'One', scope: 'global', kind: 'fact', agent: 'neon-import' }, { id: 'b', title: 'Two', scope: 'global', kind: 'fact', agent: 'neon-import' }];
  const p = memoryPage(({ url, method }) => {
    if (url === '/settings/memory/file-all') { pending = []; return { filed: 2, failed: [], pending, structure: baseOpts().structure }; }
    if (url === '/settings/memory/import') return { state: 'done', running: false, total: 2, done: 2, notes: { proposed: 2 }, summary: '2 files read: 2 notes waiting for your review.' };
    return url === '/settings/memory/options' ? baseOpts() : { ...baseView, pending, status: { notes: 4, pending: pending.length } }; });
  await p.settle(); p.button('Import notes').onclick(); await p.settle();
  p.find(p.labelled('Files from this computer'), (n) => n.tag === 'input').onchange(); await p.settle();
  await p.find(p.host, (n) => n.tag === 'input' && n.attrs.type === 'file').onchange({ target: { files: [{ name: 'a.md', size: 20, text: async () => 'tiny note' }] } }); await p.settle();
  assert.match(p.text(p.host), /1 file ready \(9 characters of text\)/);
  assert.match(p.text(p.host), /2 files read: 2 notes waiting for your review/);
  p.button('Keep all 2').onclick(); await p.settle();
  assert.ok(!/2 notes waiting for your review/.test(p.text(p.host)), 'no stale claim once they are kept');
});

test('import: if keeping the originals searchable fails, the summary says so instead of claiming it worked', async () => {
  const v = fakeVault(); const imp = createImporter({ curator: v.curator, propose: v.propose, keepSearchable: async () => { throw new Error('the Index documents schedule is not available'); },
    collect: () => ({ refused: [], held: 0, files: [{ rel: 'Notes/a.md', folder: 'Notes', text: 'Some note.' }] }) });
  await imp.start({ folders: ['Notes'], mode: 'asis', keepOriginals: true }); const end = await done(imp);
  assert.equal(end.state, 'done'); assert.ok(!end.originals); assert.match(end.problems.join(' '), /keeping the originals searchable failed: the Index documents schedule is not available/);
});

test('page: PDF and Word files are offered, read as bytes and sent as base64, and anything else is counted as skipped', async () => {
  const p = memoryPage(({ url, method }) => (url === '/settings/memory/import' && method === 'POST' ? { status: 202, json: { state: 'done', running: false, total: 3, done: 3, notes: { proposed: 3 }, summary: '3 files read.' } } : url === '/settings/memory/options' ? baseOpts() : url === '/settings/memory/import' ? { state: 'idle' } : baseView));
  await p.settle(); p.button('Import notes').onclick(); await p.settle();
  p.find(p.labelled('Files from this computer'), (n) => n.tag === 'input').onchange(); await p.settle();
  const picker = p.find(p.host, (n) => n.tag === 'input' && n.attrs.type === 'file'); assert.match(picker.attrs.accept, /\.pdf,\.docx,\.png,\.jpg,\.jpeg,\.tif,\.tiff/); assert.match(p.text(p.host), /PDF and Word \(\.docx\) files/); assert.match(p.text(p.host), /Scanned PDFs and pictures of text are read with OCR when the OCR container is running/);
  const bytes = (s) => new TextEncoder().encode(s).buffer;
  await picker.onchange({ target: { files: [
    { name: 'Report.PDF', size: 20, arrayBuffer: async () => bytes('%PDF-fake') }, { name: 'Memo.docx', size: 20, arrayBuffer: async () => bytes('PK-fake') }, { name: 'notes.md', size: 10, text: async () => 'A note.' },
    { name: 'old.doc', size: 10 }, { name: 'Huge.pdf', size: 13_000_000, arrayBuffer: async () => bytes('x') }] } }); await p.settle();
  assert.match(p.text(p.host), /3 files ready \(7 characters of text, 2 PDF, Word or pictures\)\. 2 skipped \(not a type Neon reads, or too large for one go\)\./);
  p.button('Start importing').onclick(); await p.settle();
  const sent = p.calls.at(-1).body.files; assert.deepEqual(sent, [{ name: 'Report.PDF', data: Buffer.from('%PDF-fake').toString('base64') }, { name: 'Memo.docx', data: Buffer.from('PK-fake').toString('base64') }, { name: 'notes.md', text: 'A note.' }]);
  assert.ok(sent.slice(0, 2).every((f) => f.text === undefined), 'a PDF is never sent as text');
});
