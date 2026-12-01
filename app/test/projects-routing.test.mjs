// Tests for core/projects/routing.mjs
// Covers mode switching, shadow logging, and project resolution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectRouting, MODES } from '../core/projects/routing.mjs';

const P = { rental: { id: 'rental', board: ['b-rental'] }, grading: { id: 'grading', board: ['b-g1', 'b-g2'] } };
const registry = { get: (id) => P[id] ?? null, byPath: (path) => (String(path).startsWith('/home/owner/mre-custom') ? P.rental : null), byBoardProject: (b) => Object.values(P).find((p) => p.board.includes(b)) ?? null };

test('MODES is correct and default mode is shadow', () => {
  assert.deepEqual(MODES, ['off', 'shadow', 'on']);
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    assert.equal(routing.mode(), 'shadow');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Shadow mode logs job routing once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    const shadowLines = () => existsSync(join(dir, 'shadow.jsonl')) ? readFileSync(join(dir, 'shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    assert.equal(routing.sessionForJob({ id: 'job-1', lane: 'job', projectId: 'rental' }), 'main');
    const lines = shadowLines();
    assert.equal(lines.length, 1);
    assert.equal(lines[0].kind, 'job');
    assert.equal(lines[0].key, 'job-1');
    assert.equal(lines[0].would, 'proj-rental');
    assert.equal(lines[0].lane, 'job');
    routing.sessionForJob({ id: 'job-1', lane: 'job', projectId: 'rental' });
    assert.equal(shadowLines().length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Shadow mode resolves project by repo path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    const shadowLines = () => existsSync(join(dir, 'shadow.jsonl')) ? readFileSync(join(dir, 'shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    assert.equal(routing.sessionForJob({ id: 'job-3', repo: '/home/owner/mre-custom' }), 'main');
    const lines = shadowLines();
    assert.equal(lines.length, 1);
    assert.equal(lines[0].would, 'proj-rental');
    assert.equal(routing.sessionForJob({ id: 'job-4', repo: '/somewhere/else' }), 'main');
    assert.equal(shadowLines().length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('On mode routes to project session', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    routing.setMode('on');
    assert.equal(readFileSync(join(dir, 'projects.json'), 'utf8').trim(), JSON.stringify({ mode: 'on' }, null, 1));
    assert.equal(routing.mode(), 'on');
    assert.equal(routing.sessionForJob({ id: 'job-2', projectId: 'rental' }), 'proj-rental');
    assert.equal(routing.sessionForJob({ id: 'job-5', projectId: 'ghost' }), 'main');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Off mode disables routing and logging', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    routing.setMode('off');
    assert.equal(routing.sessionForJob({ id: 'job-6', projectId: 'rental' }), 'main');
    const shadowLines = () => existsSync(join(dir, 'shadow.jsonl')) ? readFileSync(join(dir, 'shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    assert.equal(shadowLines().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Invalid mode throws with status 400', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    assert.throws(() => routing.setMode('sideways'), (err) => err.status === 400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Mode file is re-read after cache expires', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const modeFile = join(dir, 'projects.json');
    const routing = createProjectRouting({ registry, modeFile, shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    assert.equal(routing.mode(), 'shadow');
    writeFileSync(modeFile, JSON.stringify({ mode: 'on' }));
    assert.equal(routing.mode(), 'shadow');
    clock += 6000;
    assert.equal(routing.mode(), 'on');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Broken mode file defaults to shadow', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const modeFile = join(dir, 'projects.json');
    writeFileSync(modeFile, '{not json');
    const routing = createProjectRouting({ registry, modeFile, shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    assert.equal(routing.mode(), 'shadow');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Board project routing works in shadow and on modes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    const shadowLines = () => existsSync(join(dir, 'shadow.jsonl')) ? readFileSync(join(dir, 'shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    assert.equal(routing.sessionForBoardProject('b-g2', 'card-1'), 'main');
    const lines = shadowLines();
    assert.equal(lines.length, 1);
    assert.equal(lines[0].kind, 'board');
    assert.equal(lines[0].key, 'card-1');
    assert.equal(lines[0].would, 'proj-grading');
    assert.equal(lines[0].board, 'b-g2');
    routing.setMode('on');
    assert.equal(routing.sessionForBoardProject('b-g2', 'card-2'), 'proj-grading');
    assert.equal(routing.sessionForBoardProject('unknown-board', 'card-3'), 'main');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('projectOfJob resolves project from id or repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  try {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const routing = createProjectRouting({ registry, modeFile: join(dir, 'projects.json'), shadowFile: join(dir, 'shadow.jsonl'), now: () => clock });
    assert.equal(routing.projectOfJob({ projectId: 'grading' }), 'grading');
    assert.equal(routing.projectOfJob({ repo: '/home/owner/mre-custom/x' }), 'rental');
    assert.equal(routing.projectOfJob({}), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
