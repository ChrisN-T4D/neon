// A project's checklist (core/projects/checklist.mjs): the line edits, and the store against a real device and real files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevices } from '../devices/devices.mjs';
import { addItem, addLog, cleanText, createChecklists, editItem, findOpen, listBlock, matchItem, moveItem, notesDirFrom, readList, removeItem, repoNameFrom, setDone, setNow, template, NOW_EMPTY } from '../core/projects/checklist.mjs';

const HAND = `# class-tools

## Now
Fixing the join screen.

Second paragraph stays.

## Plan
<!-- wherewasi:plan -->

**Join screen**

- [x] Read the code
- [ ] **Fix the layout**

<!-- /wherewasi:plan -->

## Tasks

- [ ] Fix the layout
  at 360 px wide
  - [ ] Check it on a phone
- [x] Old thing
<!--
- [ ] hidden in a comment
-->

\`\`\`
## Tasks
- [ ] inside a fence
\`\`\`

## Log

- \`Dec 1 09:00\` first step

## My own section
Keep me.
`;
const ref = (text, section = 'Tasks', n = 0) => ({ section, text, n });

test('reading: Now, open and done tasks, the plan, the log; comments and fences are not tasks', () => {
  const v = readList(HAND);
  assert.equal(v.now, 'Fixing the join screen.');
  assert.deepEqual(v.tasks.map((t) => [t.text, t.depth, t.note]), [['Fix the layout', 0, 'at 360 px wide'], ['Check it on a phone', 1, undefined]]);
  assert.deepEqual(v.done.map((t) => t.text), ['Old thing']);
  assert.deepEqual(v.plan.map((t) => [t.text, t.done]), [['Read the code', true], ['Fix the layout', false]]);
  assert.deepEqual(v.recent, ['Dec 1 09:00 first step']);
  assert.deepEqual(v.later, []);
  assert.equal(readList(template('x')).now, '');
});

test('edits change only the lines they mean to', () => {
  const unchanged = (out) => { for (const keep of ['Second paragraph stays.', '<!-- wherewasi:plan -->', '- [ ] hidden in a comment', '- [ ] inside a fence', '## My own section\nKeep me.']) assert.ok(out.includes(keep), keep); };
  let out = setNow(HAND, 'Testing on a phone');
  assert.equal(out, HAND.replace('Fixing the join screen.', 'Testing on a phone'));
  out = addItem(HAND, 'Tasks', 'Write the help page');
  assert.deepEqual(readList(out).tasks.map((t) => t.text), ['Fix the layout', 'Check it on a phone', 'Write the help page']);
  unchanged(out);
  out = setDone(HAND, ref('Fix the layout'));
  assert.equal(out, HAND.replace('## Tasks\n\n- [ ] Fix the layout', '## Tasks\n\n- [x] Fix the layout'));
  assert.equal(setDone(out, ref('Fix the layout'), false), HAND);
  out = editItem(HAND, ref('Check it on a phone'), 'Check it on a real phone');
  assert.equal(out, HAND.replace('  - [ ] Check it on a phone', '  - [ ] Check it on a real phone'));
  out = removeItem(HAND, ref('Old thing'));
  assert.equal(out, HAND.replace('- [x] Old thing\n', ''));
  assert.throws(() => setDone(HAND, ref('No such line')), (e) => e.status === 409);
});

test('Later: made when missing, a task moves with its description and sub-tasks, and moves back', () => {
  const out = moveItem(HAND, ref('Fix the layout'), 'Later');
  assert.match(out, /## Tasks\n\n- \[x\] Old thing[\s\S]*## Later\n\n- \[ \] Fix the layout\n {2}at 360 px wide\n {2}- \[ \] Check it on a phone\n\n## Log/);
  const v = readList(out);
  assert.deepEqual(v.tasks, []);
  assert.deepEqual(v.later.map((t) => t.text), ['Fix the layout', 'Check it on a phone']);
  const back = moveItem(out, ref('Check it on a phone', 'Later'), 'Tasks');
  assert.deepEqual(readList(back).tasks.map((t) => [t.text, t.depth]), [['Check it on a phone', 0]]);
  assert.throws(() => moveItem(HAND, ref('Read the code', 'Plan'), 'Later'), /plan/);
});

test('two lines with the same text are told apart', () => {
  const two = addItem(addItem(template('x'), 'Tasks', 'Same'), 'Tasks', 'Same');
  const out = setDone(two, ref('Same', 'Tasks', 1));
  assert.match(out, /- \[ \] Same\n- \[x\] Same/);
});

test('text going in is one safe line', () => {
  assert.equal(cleanText('## a heading\nand more'), 'a heading and more');
  assert.equal(cleanText('- [ ] already a task'), 'already a task');
  assert.equal(cleanText('before <!-- hide --> after'), 'before <! -- hide -- > after');
  assert.match(cleanText('use token=abcdefgh12345678'), /\*\*\*/);
  assert.equal(cleanText('x'.repeat(900)).length, 300);
  assert.throws(() => addItem(template('x'), 'Tasks', '  ###  '), /needs some text/);
  assert.equal(readList(setNow(HAND, '')).now, '');
  assert.ok(setNow(HAND, '').includes(NOW_EMPTY));
});

test('the log is newest first and keeps 40 entries; what follows it survives', () => {
  let t = HAND;
  for (let i = 0; i < 45; i++) t = addLog(t, `step ${i}`, 'Dec 2 10:00');
  const lines = t.split('\n').filter((l) => l.startsWith('- `'));
  assert.equal(lines.length, 40);
  assert.equal(lines[0], '- `Dec 2 10:00` step 44');
  assert.equal(lines[39], '- `Dec 2 10:00` step 5');
  assert.match(t, /step 5\n\n## My own section\nKeep me\./);
});

test('finding a task: same text first, else the one that contains it', () => {
  assert.deepEqual(matchItem(HAND, 'check it on'), ref('Check it on a phone'));
  assert.deepEqual(findOpen(HAND, 'fix the layout.'), ref('Fix the layout'));
  assert.equal(findOpen(HAND, 'Old thing'), null);
  assert.throws(() => matchItem(HAND, 'nothing like this'), /no open task matches; there are:/);
  assert.throws(() => matchItem(addItem(HAND, 'Tasks', 'Check the sound'), 'check'), /2 tasks match/);
});

test('CRLF files stay CRLF', () => {
  const crlf = HAND.replaceAll('\n', '\r\n');
  const out = setDone(crlf, ref('Fix the layout'));
  assert.ok(!/[^\r]\n/.test(out));
  assert.equal(readList(out).done.length, 2);
});

test('a chat is told Now and the open tasks, bounded', () => {
  let t = setNow(template('x'), 'Fixing');
  for (let i = 0; i < 200; i++) t = addItem(t, 'Tasks', `task number ${i} with a reasonably long description of the work`);
  t = addItem(t, 'Later', 'someday');
  const block = listBlock(readList(t), 900);
  assert.ok(block.length <= 900, String(block.length));
  assert.match(block, /^Now: Fixing\nOpen tasks:\n- \[ \] task number 0/);
  assert.match(block, /… \d+ more open tasks \(checklist_show lists them\)\nLater: 1 /);
});

test('the repo name comes from the origin remote, else the folder; the notes folder from the plugin setting', () => {
  assert.equal(repoNameFrom('git@github.com:someone/mre.git', '/home/owner/mre-custom'), 'mre');
  assert.equal(repoNameFrom('https://github.com/someone/neon/', '/x/y'), 'neon');
  assert.equal(repoNameFrom('', '/home/owner/teaching'), 'teaching');
  assert.equal(repoNameFrom('..', '/home/owner/teaching'), 'teaching');
  assert.equal(notesDirFrom('# c\nnotes_dir = "~/notes"\n'), '~/notes');
  assert.equal(notesDirFrom('other = 1'), null);
});

// ---- the store, on a real device (this machine, in a throwaway home)
function setup() {
  const home = mkdtempSync(join(tmpdir(), 'cl-home-')), data = mkdtempSync(join(tmpdir(), 'cl-data-'));
  const repo = join(home, 'mre-custom'); mkdirSync(repo);
  execFileSync('git', ['-C', repo, 'init', '-q']); execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:x/microrealestate.git']);
  mkdirSync(join(home, 'teaching')); mkdirSync(join(home, 'secretclass'));
  const devices = createDevices({ home, dataDir: data });
  const projects = {
    rental: { id: 'rental', name: 'Rental', home: { device: 'neon', path: repo } },
    teaching: { id: 'teaching', name: 'Teaching', home: { device: 'neon', path: join(home, 'teaching') } },
    grading: { id: 'grading', name: 'Grading', local: true, home: { device: 'neon', path: join(home, 'secretclass') } },
    gone: { id: 'gone', name: 'Gone', home: { device: 'nowhere', path: '/x' } },
  };
  const lists = createChecklists({ registry: { get: (id) => projects[id] ?? null }, devices, dir: data, tz: 'America/Chicago', now: () => new Date('2026-12-04T20:05:00Z') });
  return { home, data, repo, devices, projects, lists, done: () => { rmSync(home, { recursive: true, force: true }); rmSync(data, { recursive: true, force: true }); } };
}

test('the store makes ~/checklists/<repo>.md on first change, named after the origin remote', async () => {
  const t = setup();
  const empty = await t.lists.view('rental');
  assert.deepEqual([empty.exists, empty.file, empty.tasks.length], [false, '~/checklists/microrealestate.md', 0]);
  const v = await t.lists.change('rental', (text) => addItem(text, 'Tasks', 'Sign the lease'), { by: 'test' });
  assert.deepEqual(v.tasks.map((x) => x.text), ['Sign the lease']);
  const file = readFileSync(join(t.home, 'checklists', 'microrealestate.md'), 'utf8');
  assert.match(file, /^# microrealestate\n[\s\S]*## Tasks\n\n- \[ \] Sign the lease\n\n## Later/);
  assert.equal((await t.lists.view('teaching')).file, '~/checklists/teaching.md');
  assert.equal(t.lists.stamp(), 'Dec 4 14:05');
  t.done();
});

test('a line that looks like a secret is shown masked and saved exactly as it was; a long file is read whole', async () => {
  const t = setup(), file = join(t.home, 'checklists', 'teaching.md');
  mkdirSync(join(t.home, 'checklists'));
  const secret = '- [ ] set api_key=abcdefghij1234567890 on the box';
  const filler = Array.from({ length: 2500 }, (_, i) => `- [ ] filler number ${i} ${'é'.repeat(20)}`).join('\n');
  writeFileSync(file, `# teaching\n\n## Tasks\n\n${secret}\n${filler}\n\n## Notes\nlast line\n`);
  const v = await t.lists.view('teaching');
  assert.match(v.tasks[0].text, /\*\*\*/);
  assert.doesNotMatch(JSON.stringify(v), /abcdefghij1234567890/);
  await t.lists.change('teaching', (text) => setDone(text, v.tasks[0]));
  const after = readFileSync(file, 'utf8');
  assert.ok(after.length > 100_000);
  assert.ok(after.includes('- [x] set api_key=abcdefghij1234567890 on the box'));
  assert.ok(after.includes('filler number 2499') && after.endsWith('last line\n'));
  t.done();
});

test('a change made by someone else in between is kept: the edit runs again on the new text', async () => {
  const t = setup(), file = join(t.home, 'checklists', 'teaching.md');
  await t.lists.change('teaching', (text) => addItem(text, 'Tasks', 'one'));
  let runs = 0;
  await t.lists.change('teaching', (text) => {
    if (++runs === 1) writeFileSync(file, readFileSync(file, 'utf8').replace('## Tasks', '## Tasks\n\nan agent wrote here'));
    return addItem(text, 'Tasks', 'two');
  });
  assert.equal(runs, 2);
  const after = readFileSync(file, 'utf8');
  assert.ok(after.includes('an agent wrote here') && after.includes('- [ ] one') && after.includes('- [ ] two'));
  appendFileSync(file, '\nappended by hand\n');
  await t.lists.change('teaching', (text) => addItem(text, 'Tasks', 'three'));
  assert.ok(readFileSync(file, 'utf8').includes('appended by hand'));
  t.done();
});

test('a private project keeps its list inside Neon, not on the device', async () => {
  const t = setup();
  const v = await t.lists.change('grading', (text) => addItem(text, 'Tasks', 'mark the essays'));
  assert.deepEqual([v.private, v.device, v.file], [true, 'neon', 'kept inside Neon (private project)']);
  assert.ok(existsSync(join(t.data, 'checklists', 'grading.md')));
  assert.ok(!existsSync(join(t.home, 'checklists')));
  t.done();
});

test('the plugin\'s notes_dir is honored', async () => {
  const t = setup(), cfg = join(t.home, '.config/herdr/plugins/config/trolz.wherewasi');
  mkdirSync(cfg, { recursive: true }); writeFileSync(join(cfg, 'config.toml'), 'notes_dir = "~/notes"\n');
  const v = await t.lists.change('teaching', (text) => setNow(text, 'hello'));
  assert.equal(v.file, '~/notes/teaching.md');
  assert.ok(existsSync(join(t.home, 'notes', 'teaching.md')));
  t.done();
});

test('a device that cannot answer is an error, and no list is made', async () => {
  const t = setup();
  await assert.rejects(() => t.lists.view('gone'), /unknown device/);
  await assert.rejects(() => t.lists.view('nobody'), (e) => e.status === 404);
  t.done();
});
