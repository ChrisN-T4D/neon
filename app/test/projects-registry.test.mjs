// Tests for the project registry: normalization, seed import/persistence, path lookup, git worktree resolution, and name matching.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry, normalizeProject } from '../core/projects/registry.mjs';

const SEED = { v: 1, projects: [
  { id: 'rental', name: 'Rental', aliases: ['mre', 'rental app'], home: { device: 'mainhost', path: '/home/owner/mre-custom' }, folders: ['/home/owner/rental-docs'], board: ['b-rental'], goals: ['g-lease'] },
  { id: 'class-tools', name: 'Class Tools', aliases: ['classtools'], home: { device: 'mainhost', path: '/home/owner/class-tools' }, board: ['b-ct'] },
  { id: 'lab-ops', name: 'Lab ops', aliases: ['lab'], home: { device: 'mainhost', path: '/home/owner/lab-build' }, otherRepos: [{ device: 'mainhost', path: '/home/owner/apps/ai-agent-board', note: 'the live Board' }] },
  { id: 'neon', name: 'Neon', status: 'active', home: { device: 'mainhost', path: '/home/owner/neon' }, otherRepos: [{ device: 'mainhost', path: '/home/owner/assistant-workbench' }] },
  { id: 'old-shell', name: 'Old shell', aliases: ['neon workbench'], status: 'archive', home: { device: 'mainhost', path: '/home/owner/old-shell' } },
  { id: 'audiobook', name: 'Audiobook', status: 'dormant', home: { device: 'gpuhost', path: '/home/owner/orpheus' } }
] };

const NOW = () => Date.parse('2026-11-30T12:00:00Z');

test('normalizeProject lower-cases id, adds id/name to aliases, defaults status/local, strips trailing slashes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const p = normalizeProject({ id: 'Rental', name: 'Rental App', home: '/home/owner/mre-custom/', aliases: ['MRE'] }, { device: 'mainhost', now: NOW });
    assert.equal(p.id, 'rental');
    assert.ok(p.aliases.includes('rental'));
    assert.ok(p.aliases.includes('rental app'));
    assert.ok(p.aliases.includes('mre'));
    assert.equal(p.status, 'active');
    assert.equal(p.local, false);
    assert.equal(p.home.path, '/home/owner/mre-custom');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('normalizeProject throws for bad id, bad status, relative home path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    assert.throws(() => normalizeProject({ id: 'Rental App!', name: 'x', home: '/a' }), /must be lower-case/);
    assert.throws(() => normalizeProject({ id: 'rental', name: 'x', status: 'paused', home: '/a' }), /status must be one of/);
    assert.throws(() => normalizeProject({ id: 'rental', name: 'x', home: 'mre-custom' }), /absolute path/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('importSeed adds all projects, returns ids in added, and writes the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg = createRegistry({ file, now: NOW });
    const res = reg.importSeed(SEED);
    assert.equal(res.already, false);
    assert.deepEqual(res.added.sort(), ['audiobook', 'class-tools', 'lab-ops', 'neon', 'old-shell', 'rental']);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(data.projects.rental.home.path, '/home/owner/mre-custom');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('importSeed with same version returns already:true; persistence across new registry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg1 = createRegistry({ file, now: NOW });
    reg1.importSeed(SEED);
    const res2 = reg1.importSeed(SEED);
    assert.equal(res2.already, true);
    assert.deepEqual(res2.added, []);
    const reg2 = createRegistry({ file, now: NOW });
    assert.equal(reg2.list({ includeArchived: true }).length, 6);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('importSeed never overwrites existing projects', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg = createRegistry({ file, now: NOW });
    reg.importSeed(SEED);
    reg.update('rental', { name: 'Rental house' });
    const seed2 = { v: 2, projects: [{ id: 'rental', name: 'Rental', home: '/home/owner/mre-custom' }] };
    const res = reg.importSeed(seed2);
    assert.equal(res.already, false);
    assert.deepEqual(res.added, []);
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].id, 'rental');
    assert.equal(res.skipped[0].why, 'exists');
    assert.equal(reg.get('rental').name, 'Rental house');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('list excludes archived by default and orders active before dormant; includeArchived includes old-shell', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg = createRegistry({ file, now: NOW });
    reg.importSeed(SEED);
    const list = reg.list();
    assert.ok(!list.some((p) => p.id === 'old-shell'));
    const statuses = list.map((p) => p.status);
    for (let i = 1; i < statuses.length; i++) {
      const order = { active: 0, dormant: 1 };
      assert.ok(order[statuses[i - 1]] <= order[statuses[i]]);
    }
    const withArchived = reg.list({ includeArchived: true });
    assert.ok(withArchived.some((p) => p.id === 'old-shell'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('add throws when id exists and when home path clashes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg = createRegistry({ file, now: NOW });
    reg.importSeed(SEED);
    assert.throws(() => reg.add({ id: 'rental', name: 'Dup', home: '/home/owner/other' }), /already exists/);
    assert.throws(() => reg.add({ id: 'new-one', name: 'New', home: '/home/owner/mre-custom' }), /already the home of project rental/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('byPath resolves homes, folders, other repos; rejects prefix-only matches; device-aware', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg = createRegistry({ file, now: NOW });
    reg.importSeed(SEED);
    assert.equal(reg.byPath('/home/owner/mre-custom/docs/RAILWAY-PLAN.md').id, 'rental');
    assert.equal(reg.byPath('/home/owner/rental-docs').id, 'rental');
    assert.equal(reg.byPath('/home/owner/apps/ai-agent-board/src').id, 'lab-ops');
    assert.equal(reg.byPath('/home/owner/class-toolsX'), null);
    assert.equal(reg.byPath('/home/owner/orpheus', 'mainhost'), null);
    assert.equal(reg.byPath('/home/owner/orpheus', 'gpuhost').id, 'audiobook');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('resolveRepo asks git for a jobs worktree and maps it to the project; returns null on failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const commands = [];
    let gitOk = true;
    const devices = { runCommand: async (device, cmd) => {
      commands.push(cmd);
      if (!gitOk) return { ok: false, code: 128, output: '' };
      return { ok: true, code: 0, output: '/home/owner/mre-custom/.git' };
    } };
    const reg = createRegistry({ file, devices, now: NOW });
    reg.importSeed(SEED);
    const p = await reg.resolveRepo('/home/owner/neon-jobs/job-123');
    assert.equal(p.id, 'rental');
    assert.ok(commands.some((c) => c.includes('rev-parse') && c.includes('git-common-dir')));
    gitOk = false;
    const nullP = await reg.resolveRepo('/home/owner/neon-jobs/job-123');
    assert.equal(nullP, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('refreshWorktrees parses porcelain output and excludes home and jobs dir; byPath sees new worktree', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const devices = { runCommand: async (device, cmd) => ({ ok: true, code: 0, output: 'worktree /home/owner/mre-custom\nHEAD abc\nbranch refs/heads/main\n\nworktree /home/owner/mre-custom-prodtest\nHEAD def\n\nworktree /home/owner/neon-jobs/job-9\nHEAD 123\n' }) };
    const reg = createRegistry({ file, devices, now: NOW });
    reg.importSeed(SEED);
    const p = await reg.refreshWorktrees('rental');
    assert.deepEqual(p.worktrees, ['/home/owner/mre-custom-prodtest']);
    assert.equal(reg.byPath('/home/owner/mre-custom-prodtest/x').id, 'rental');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('byBoardProject and byGoal resolve ids; unknown returns null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg = createRegistry({ file, now: NOW });
    reg.importSeed(SEED);
    assert.equal(reg.byBoardProject('b-ct').id, 'class-tools');
    assert.equal(reg.byGoal('g-lease').id, 'rental');
    assert.equal(reg.byBoardProject('nope'), null);
    assert.equal(reg.byGoal('nope'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('byName matches aliases case-insensitively, prefers exact alias, handles archived and ambiguous text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const file = join(dir, 'projects.json');
    const reg = createRegistry({ file, now: NOW });
    reg.importSeed(SEED);
    assert.equal(reg.byName('open the rental project').id, 'rental');
    assert.equal(reg.byName('add this to classtools please').id, 'class-tools');
    assert.equal(reg.byName('MRE').id, 'rental');
    assert.equal(reg.byName('neon workbench').id, 'old-shell');
    assert.equal(reg.byName('show me the neon stuff').id, 'neon');
    assert.equal(reg.byName('the weather today'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('resolveRepo: a job copy of a project whose home is a linked worktree resolves before the first worktree read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'projects-'));
  try {
    const commands = [];
    const devices = { runCommand: async (device, cmd) => {
      commands.push(cmd);
      if (cmd.includes('git-common-dir')) return { ok: true, code: 0, output: '/home/owner/microrealestate-src/.git' };
      if (cmd.includes("'/home/owner/mre-custom' worktree list")) return { ok: true, code: 0, output: 'worktree /home/owner/microrealestate-src\nHEAD a\n\nworktree /home/owner/mre-custom\nHEAD b\n' };
      return { ok: true, code: 0, output: '' };
    } };
    const reg = createRegistry({ file: join(dir, 'projects.json'), devices, now: NOW });
    reg.importSeed(SEED);
    assert.equal((await reg.resolveRepo('/home/owner/neon-jobs/job-1c33be0b26')).id, 'rental');
    assert.ok(commands.some((c) => c.includes('worktree list')));
    const before = commands.length;
    assert.equal((await reg.resolveRepo('/home/owner/neon-jobs/job-2')).id, 'rental');
    assert.equal(commands.length, before + 1); // known now: one git question, no second refresh
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
