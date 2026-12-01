// Tests for the main-chat project fence: repo writes and non-read-only commands
// inside a project's repos are refused in 'on' mode, logged in 'shadow', ignored in 'off'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectFence } from '../core/projects/fence.mjs';

const PROJECTS = [
  { id: 'rental', name: 'Rental', home: { device: 'mainhost', path: '/home/owner/mre-custom' }, worktrees: ['/home/owner/mre-custom-prodtest'], otherRepos: [{ device: 'mainhost', path: '/home/owner/openproperty-src' }], folders: ['/home/owner/rental-docs'] },
  { id: 'lab-ops', name: 'Lab ops', home: { device: 'mainhost', path: '/home/owner/lab-build' }, worktrees: [], otherRepos: [{ device: 'gpuhost', path: '/home/owner/homeassistant-config' }], folders: ['/home/owner/lab'] },
];
const registry = { list: () => PROJECTS };
// A fake classifier: commands starting with cat, ls, git log, git status or grep are read-only; everything else is a change.
const classify = (device, cmd) => ({ tier: /^(cat|ls|git log|git status|grep)\b/.test(cmd) ? 'read' : 'safe', segs: [cmd.split(/\s+/)] });
const MAIN = { user: 'claude', class: 'cloud' };

test('write_file into a project home is refused with the project name and Projects tab hint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    const out = fence('write_file', { device: 'mainhost', path: '/home/owner/mre-custom/docs/x.md' }, MAIN);
    assert.equal(typeof out, 'string');
    assert.ok(out.includes('/home/owner/mre-custom/docs/x.md is in the Rental project'));
    assert.ok(out.includes('Projects tab'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('write_file into a worktree or another repo of the same project is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    const wt = fence('write_file', { device: 'mainhost', path: '/home/owner/mre-custom-prodtest/a.js' }, MAIN);
    assert.equal(typeof wt, 'string');
    assert.ok(wt.includes('Rental'));
    const repo = fence('write_file', { device: 'mainhost', path: '/home/owner/openproperty-src/b.js' }, MAIN);
    assert.equal(typeof repo, 'string');
    assert.ok(repo.includes('Rental'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('write_file into an attached folder or outside every project returns null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    assert.equal(fence('write_file', { device: 'mainhost', path: '/home/owner/rental-docs/lease.md' }, MAIN), null);
    assert.equal(fence('write_file', { device: 'mainhost', path: '/home/owner/notes/a.md' }, MAIN), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('write_file with a ~ path is refused after expanding the home', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    const out = fence('write_file', { device: 'mainhost', path: '~/mre-custom/README.md' }, MAIN);
    assert.equal(typeof out, 'string');
    assert.ok(out.includes('/home/owner/mre-custom/README.md'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a path that only shares a prefix with a project root is not fenced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    assert.equal(fence('write_file', { device: 'mainhost', path: '/home/owner/mre-custom-old/x' }, MAIN), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('run_command is refused only when it touches a project repo and is not read-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    assert.equal(fence('run_command', { device: 'mainhost', command: 'git status /home/owner/mre-custom' }, MAIN), null);
    const npm = fence('run_command', { device: 'mainhost', command: 'npm install', cwd: '/home/owner/mre-custom' }, MAIN);
    assert.equal(typeof npm, 'string');
    assert.ok(npm.includes('Rental'));
    const rm = fence('run_command', { device: 'mainhost', command: 'rm -rf /home/owner/lab-build/tmp' }, MAIN);
    assert.equal(typeof rm, 'string');
    assert.ok(rm.includes('Lab ops'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('device matters when matching a project repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    const ha = fence('write_file', { device: 'gpuhost', path: '/home/owner/homeassistant-config/a.yaml' }, MAIN);
    assert.equal(typeof ha, 'string');
    assert.ok(ha.includes('Lab ops'));
    assert.equal(fence('write_file', { device: 'gpuhost', path: '/home/owner/mre-custom/x' }, MAIN), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('other callers (project session, doc session, pipeline, scheduler) are never fenced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    const args = { device: 'mainhost', path: '/home/owner/mre-custom/docs/x.md' };
    assert.equal(fence('write_file', args, { ...MAIN, projectSession: 'proj-rental' }), null);
    assert.equal(fence('write_file', args, { ...MAIN, docSession: 'doc-0123456789abcdef01234567' }), null);
    assert.equal(fence('write_file', args, { ...MAIN, pipeline: {} }), null);
    assert.equal(fence('write_file', args, { user: 'scheduler' }), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tools other than write_file and run_command are not fenced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'on';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    assert.equal(fence('read_file', { device: 'mainhost', path: '/home/owner/mre-custom/docs/x.md' }, MAIN), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('shadow mode lets the call through but logs one fence line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'shadow';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    assert.equal(fence('write_file', { device: 'mainhost', path: '/home/owner/mre-custom/docs/x.md' }, MAIN), null);
    const lines = existsSync(join(dir, 'shadow.jsonl')) ? readFileSync(join(dir, 'shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    assert.equal(lines.length, 1);
    const rec = lines[0];
    assert.equal(rec.kind, 'fence');
    assert.equal(rec.tool, 'write_file');
    assert.equal(rec.device, 'mainhost');
    assert.equal(rec.path, '/home/owner/mre-custom/docs/x.md');
    assert.equal(rec.project, 'rental');
    assert.equal(rec.user, 'claude');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('off mode returns null and writes no shadow line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fence-'));
  try {
    let MODE = 'off';
    const fence = createProjectFence({ registry, mode: () => MODE, shadowFile: join(dir, 'shadow.jsonl'), classify, home: () => '/home/owner' });
    assert.equal(fence('write_file', { device: 'mainhost', path: '/home/owner/mre-custom/docs/x.md' }, MAIN), null);
    const lines = existsSync(join(dir, 'shadow.jsonl')) ? readFileSync(join(dir, 'shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    assert.equal(lines.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
