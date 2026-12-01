// Tests the repo grant: which commands run without a card and which still ask.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectGrants, MAX_HOURS } from '../core/projects/grants.mjs';
import { classify } from '../core/policy/classify.mjs';

const P = {
  rental: { id: 'rental', name: 'Rental', status: 'active', home: { device: 'mainhost', path: '/home/owner/mre-custom' }, worktrees: ['/home/owner/mre-custom-prodtest'], otherRepos: [{ device: 'mainhost', path: '/home/owner/openproperty-src' }, { device: 'gpuhost', path: '/home/owner/mre-gpuhost' }] },
  old: { id: 'old', name: 'Old', status: 'archive', home: { device: 'mainhost', path: '/home/owner/old' }, worktrees: [], otherRepos: [] },
};
const registry = { get: (id) => P[id] ?? null };
const RENTAL = { user: 'claude', class: 'cloud', projectSession: 'proj-rental' };
// classify(cmd) is the gateway's own classifier: { tier, segs } (segs is null when the command uses a substitution, variable or redirect).
const cov = (g, cmd, who = RENTAL, device = 'mainhost') => g.covers(who, device, cmd, null, classify(cmd));

test('No grant', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    assert.deepStrictEqual(cov(g, 'cd /home/owner/mre-custom && npm install'), { ok: false, why: 'no grant' });
    assert.deepStrictEqual(g.status('rental'), { on: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Grant allows project paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    g.grant('rental', { hours: 2, by: 'owner' });
    assert.strictEqual(g.status('rental').on, true);
    assert.strictEqual(g.status('rental').until, new Date(clock + 2 * 3600000).toISOString());
    const r = cov(g, 'cd /home/owner/mre-custom && npm install');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.project.id, 'rental');
    assert.strictEqual(cov(g, 'cd /home/owner/mre-custom-prodtest && npm install').ok, true);
    assert.strictEqual(cov(g, 'cd /home/owner/openproperty-src && npm install').ok, true);
    assert.strictEqual(cov(g, 'cd ~/mre-custom && npm install').ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Still asks with the grant on', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    g.grant('rental', { hours: 2, by: 'owner' });
    let r = cov(g, 'npm install --prefix=/etc');
    assert.strictEqual(r.ok, false);
    assert.ok(r.why.includes('outside'));
    r = cov(g, 'cd /home/owner/mre-custom && cp a ../../x');
    assert.strictEqual(r.ok, false);
    assert.ok(r.why.includes('..'));
    r = cov(g, 'cd /home/owner/mre-custom && git push');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.why, 'a hard rule always asks');
    r = cov(g, 'cd /home/owner/mre-custom && rm -rf build');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.why, 'a hard rule always asks');
    r = cov(g, 'npm install');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.why, 'the command names no path');
    r = cov(g, 'cd /home/owner/mre-custom && echo $(id)');
    assert.strictEqual(r.ok, false);
    assert.ok(r.why.includes('could not be read safely'));
    r = cov(g, 'cd /home/owner/mre-custom && cp a /home/owner/other/b');
    assert.strictEqual(r.ok, false);
    assert.ok(r.why.includes('/home/owner/other/b is outside Rental'));
    r = cov(g, 'cd /home/owner/mre-custom-old && npm install');
    assert.strictEqual(r.ok, false);
    assert.ok(r.why.includes('outside'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Device', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    g.grant('rental', { hours: 2, by: 'owner' });
    const r = cov(g, 'cd /home/owner/mre-custom && npm install', RENTAL, 'gpuhost');
    assert.strictEqual(r.ok, false);
    assert.ok(r.why.includes('not Rental'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Callers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    g.grant('rental', { hours: 2, by: 'owner' });
    assert.strictEqual(cov(g, 'cd /home/owner/mre-custom && npm install', { user: 'claude', class: 'cloud' }).ok, false);
    assert.strictEqual(cov(g, 'cd /home/owner/mre-custom && npm install', { ...RENTAL, forceAsk: true }).ok, false);
    assert.strictEqual(cov(g, 'cd /home/owner/mre-custom && npm install', { ...RENTAL, pipeline: {} }).ok, false);
    assert.strictEqual(cov(g, 'cd /home/owner/mre-custom && npm install', { ...RENTAL, docSession: 'doc-0123456789abcdef01234567' }).ok, false);
    assert.strictEqual(cov(g, 'cd /home/owner/mre-custom && npm install', { user: 'claude', projectSession: 'proj-old' }).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Expiry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    g.grant('rental', { hours: 2, by: 'owner' });
    clock += 2 * 3600000 + 1;
    assert.deepStrictEqual(cov(g, 'cd /home/owner/mre-custom && npm install'), { ok: false, why: 'no grant' });
    assert.deepStrictEqual(g.status('rental'), { on: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Revoke', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    g.grant('rental', { hours: 2, by: 'owner' });
    assert.strictEqual(g.revoke('rental'), true);
    assert.strictEqual(g.status('rental').on, false);
    assert.strictEqual(g.revoke('rental'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Limits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const g = createProjectGrants({ file: join(dir, 'grants.json'), registry, now: () => clock, home: () => '/home/owner' });
    assert.throws(() => g.grant('rental', { hours: 0 }), (e) => e.status === 400);
    assert.throws(() => g.grant('rental', { hours: MAX_HOURS + 1 }), (e) => e.status === 400);
    assert.throws(() => g.grant('old'), (e) => e.status === 409);
    assert.throws(() => g.grant('nope'), (e) => e.status === 404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Persistence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grants-'));
  let clock = Date.parse('2026-12-01T12:00:00Z');
  try {
    const file = join(dir, 'grants.json');
    const g1 = createProjectGrants({ file, registry, now: () => clock, home: () => '/home/owner' });
    g1.grant('rental', { hours: 3 });
    const g2 = createProjectGrants({ file, registry, now: () => clock, home: () => '/home/owner' });
    assert.strictEqual(g2.status('rental').on, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
