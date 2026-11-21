import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSkills, frontMatter, HIDE_DEFAULT } from '../core/gateway/skills.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'skills-'));
const skill = (root, path, name, description, body = 'Do the thing.') => { const d = join(root, path); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: "${description}"\n---\n${body}\n`); return d; };

test('front matter: name and description, quotes stripped, a folded line joined; no fences = no meta', () => {
  assert.deepEqual(frontMatter('---\nname: pdf\ndescription: "Read PDFs"\n---\nbody').meta, { name: 'pdf', description: 'Read PDFs' });
  assert.equal(frontMatter('---\nname: x\ndescription: one\n  two\n---\n').meta.description, 'one two');
  assert.deepEqual(frontMatter('no fences').meta, {});
});

function setup() {
  const home = tmp();
  skill(home, 'workspace/skills/docx', 'docx', 'Shared docx skill');
  skill(home, '.claude/skills/synced/abc/docx', 'docx', 'Claude copy, loses the clash');
  skill(home, '.claude/skills/synced/abc/computer-use', 'computer-use', 'Needs Claude tools');
  const cr = skill(home, '.claude/skills/local-code-review', 'local-code-review', 'Review diffs');
  mkdirSync(join(cr, 'scripts')); writeFileSync(join(cr, 'scripts/run.sh'), 'echo review'); writeFileSync(join(cr, '.env'), 'SECRET=1');
  skill(home, '.codex/skills/.system/review-agent', 'review-agent', 'Codex reviewer');
  writeFileSync(join(home, 'outside.txt'), 'NOT FOR YOU'); symlinkSync(join(home, 'outside.txt'), join(cr, 'link.txt'));
  return home;
}

test('every source is found, first source wins a name clash, app-specific skills are hidden by default', () => {
  const home = setup(); const s = createSkills({ home });
  const l = Object.fromEntries(s.list().map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(l).sort(), ['docx', 'local-code-review', 'review-agent']);
  assert.equal(l.docx.source, 'shared'); assert.equal(l.docx.description, 'Shared docx skill');
  assert.equal(l['local-code-review'].source, 'claude'); assert.equal(l['review-agent'].source, 'codex');
  assert.ok(HIDE_DEFAULT.includes('computer-use'));
});

test('the settings file can change the hide list and add a source; it is re-read on every call', () => {
  const home = setup(), settingsFile = join(home, 'skills.json'), extra = tmp(); skill(extra, 'mine', 'mine', 'Extra source');
  const s = createSkills({ home, settingsFile });
  writeFileSync(settingsFile, JSON.stringify({ hide: ['docx'], extraSources: [extra, 'relative/ignored'] }));
  const names = s.list().map((x) => x.name);
  assert.ok(names.includes('computer-use'), 'a hide list replaces the default'); assert.ok(!names.includes('docx')); assert.ok(names.includes('mine'));
  writeFileSync(settingsFile, '{broken'); assert.ok(!s.list().map((x) => x.name).includes('computer-use'), 'a broken file falls back to the defaults');
});

test('skill_get returns SKILL.md and its files; a supporting file must be inside the folder, not a symlink out, not behind a wall', () => {
  const home = setup(); const s = createSkills({ home, isSecretPath: (p) => /\.env$/.test(p) });
  const g = s.get('LOCAL-CODE-REVIEW'); assert.match(g.text, /^---\nname: local-code-review/); assert.deepEqual(g.files.sort(), ['link.txt', 'scripts/run.sh'], 'dot-files are not listed');
  assert.equal(s.get('local-code-review', 'scripts/run.sh').text, 'echo review');
  for (const [f, re] of [['../../../outside.txt', /inside the skill folder/], ['/etc/passwd', /inside the skill folder/], ['link.txt', /outside the skill folder/], ['.env', /behind a wall/], ['nope.txt', /no file/]])
    assert.throws(() => s.get('local-code-review', f), re, f);
  assert.throws(() => s.get('computer-use'), /no skill named/, 'a hidden skill cannot be read either');
});

test('the gateway offers skill_list and skill_get to every engine and redacts what it returns', async () => {
  const home = setup(); const s = createSkills({ home });
  const fake = 'ghp' + '_' + 'abcdefghijklmnopqrstuvwxyz0123456789'; // built at runtime so secret scanners do not flag the fixture
  skill(join(home, 'workspace/skills'), 'leaky', 'leaky', 'has a token', `Use token ${fake} here.`);
  const gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks: null, audit: () => {}, home, skills: s });
  assert.ok(gw.list().some((t) => t.name === 'skill_list') && gw.list().some((t) => t.name === 'skill_get'));
  const l = await gw.call('skill_list', {}, { user: 'codex', class: 'cloud' }); assert.match(l.text, /- docx \(shared\): Shared docx skill/);
  const g = await gw.call('skill_get', { name: 'leaky' }, { user: 'opencode', class: 'local' }); assert.ok(!g.text.includes(fake), 'token shapes are masked');
});

test('the built-in coding-practices pack: a valid skill whose reference can be read, and your own skill of the same name wins', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const builtin = new URL('../skills', import.meta.url).pathname;
  const home = mkdtempSync(`${tmpdir()}/skills-builtin-`);
  const s = createSkills({ home, sources: [[`${home}/workspace/skills`, 'shared'], [builtin, 'built-in']] });
  const pack = s.list().find((x) => x.name === 'coding-practices');
  assert.equal(pack?.source, 'built-in'); assert.match(pack.description, /before any coding work/i);
  const got = s.get('coding-practices');
  assert.match(got.text, /review checklist/i); assert.deepEqual(got.files, ['references/coding-practices.md']);
  assert.match(s.get('coding-practices', 'references/coding-practices.md').text, /Twelve-Factor/);
  mkdirSync(`${home}/workspace/skills/coding-practices`, { recursive: true });
  writeFileSync(`${home}/workspace/skills/coding-practices/SKILL.md`, '---\nname: coding-practices\ndescription: my own rules\n---\nMine.\n');
  assert.equal(s.list().find((x) => x.name === 'coding-practices').source, 'shared');
});

test('the link script puts built-in skills in each CLI\'s folder and leaves a skill you made yourself alone', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readlinkSync, lstatSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const home = mkdtempSync(`${tmpdir()}/skills-link-`), skills = new URL('../skills', import.meta.url).pathname.replace(/\/$/, '');
  mkdirSync(`${home}/.codex/skills/coding-practices`, { recursive: true }); writeFileSync(`${home}/.codex/skills/coding-practices/SKILL.md`, 'mine');
  const run = () => execFileSync('sh', [new URL('../../docker/link-instructions.sh', import.meta.url).pathname], { env: { HOME: home, PATH: process.env.PATH, NEON_SKILLS_DIR: skills } });
  run(); run(); // twice: nothing changes the second time
  assert.equal(readlinkSync(`${home}/.claude/skills/coding-practices`), `${skills}/coding-practices`);
  assert.ok(!lstatSync(`${home}/.codex/skills/coding-practices`).isSymbolicLink(), 'your own folder is kept');
  assert.equal(readFileSync(`${home}/.codex/skills/coding-practices/SKILL.md`, 'utf8'), 'mine');
});
