import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { normalizeWindow, kindFromSeconds, windowState, slug, defaultLabel } from '../core/quotas/windows.mjs';
import { createHistory } from '../core/quotas/history.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const T0 = Date.parse('2026-11-08T12:00:00Z');
const HOUR = 3600_000;
const DAY = 86400_000;

describe('windows: normalizeWindow', () => {
  test('keeps known kinds', () => {
    for (const kind of ['5h', 'weekly', 'monthly']) {
      const w = normalizeWindow({ kind, used: 10, limit: 100 });
      assert.equal(w.kind, kind);
    }
  });

  test('slugs custom kinds and falls back to default label', () => {
    const w = normalizeWindow({ kind: 'Weekly Sonnet', used: 1, limit: 10 });
    assert.equal(w.kind, 'weekly-sonnet');
    assert.equal(w.label, 'weekly sonnet');
  });

  test('uses raw label when provided', () => {
    const w = normalizeWindow({ kind: '5h', label: 'Five-Hour Window', used: 1, limit: 10 });
    assert.equal(w.label, 'Five-Hour Window');
  });

  test('computes percent from used/limit', () => {
    const w = normalizeWindow({ kind: '5h', used: 25, limit: 100 });
    assert.equal(w.percent, 25);
  });

  test('rounds percent to one decimal', () => {
    const w = normalizeWindow({ kind: '5h', used: 1, limit: 3 });
    assert.equal(w.percent, 33.3);
  });

  test('clamps percent to 0 and 100', () => {
    const over = normalizeWindow({ kind: '5h', used: 150, limit: 100 });
    assert.equal(over.percent, 100);
    const under = normalizeWindow({ kind: '5h', used: 0, limit: 100 });
    assert.equal(under.percent, 0);
  });

  test('returns null when only used is given (no limit)', () => {
    assert.equal(normalizeWindow({ kind: '5h', used: 10 }), null);
  });

  test('returns null when no numeric data at all', () => {
    assert.equal(normalizeWindow({ kind: '5h' }), null);
  });

  test('returns null for non-object input', () => {
    assert.equal(normalizeWindow(null), null);
    assert.equal(normalizeWindow('hello'), null);
  });

  test('an unparseable resetsAt becomes null but the window is kept', () => {
    const w = normalizeWindow({ kind: '5h', used: 1, limit: 10, resetsAt: 'not-a-date' });
    assert.equal(w.resetsAt, null);
    assert.equal(w.percent, 10);
  });

  test('carries source and checkedAt', () => {
    const w = normalizeWindow({ kind: '5h', used: 1, limit: 10 }, { source: 'test', checkedAt: T0 });
    assert.equal(w.source, 'test');
    assert.equal(w.checkedAt, new Date(T0).toISOString());
  });
});

describe('windows: kindFromSeconds', () => {
  test('recognises 5h, weekly, monthly', () => {
    assert.equal(kindFromSeconds(18000), '5h');
    assert.equal(kindFromSeconds(604800), 'weekly');
    assert.equal(kindFromSeconds(2592000), 'monthly');
  });

  test('falls back to h/d for other lengths', () => {
    assert.equal(kindFromSeconds(86400), '24h');
    assert.equal(kindFromSeconds(3 * 86400), '3d');
  });

  test('returns null for zero or NaN', () => {
    assert.equal(kindFromSeconds(0), null);
    assert.equal(kindFromSeconds(NaN), null);
  });
});

describe('windows: windowState', () => {
  test('past resetsAt -> reset status with null percent', () => {
    const w = normalizeWindow({ kind: '5h', used: 50, limit: 100, resetsAt: T0 - HOUR });
    const s = windowState(w, { now: T0 });
    assert.equal(s.status, 'reset');
    assert.equal(s.percent, null);
    assert.equal(s.used, null);
    assert.equal(s.lastReset, w.resetsAt);
    assert.equal(s.resetsAt, null);
  });

  test('future resetsAt -> ok status', () => {
    const w = normalizeWindow({ kind: '5h', used: 50, limit: 100, resetsAt: T0 + HOUR });
    const s = windowState(w, { now: T0 });
    assert.equal(s.status, 'ok');
    assert.equal(s.percent, 50);
  });

  test('stale flag -> stale status', () => {
    const w = normalizeWindow({ kind: '5h', used: 50, limit: 100, resetsAt: T0 + HOUR });
    const s = windowState(w, { now: T0, stale: true });
    assert.equal(s.status, 'stale');
  });
});

describe('history: in-memory', () => {
  test('record rejects windows without numeric percent', () => {
    const h = createHistory();
    assert.equal(h.record('claude', { kind: '5h' }), false);
    assert.equal(h.record('claude', { kind: '5h', percent: '50' }), false);
  });

  test('trend with fewer than two points has null direction', () => {
    const h = createHistory();
    h.record('claude', { kind: '5h', percent: 10 }, T0);
    const t = h.trend('claude', '5h', T0 + HOUR);
    assert.equal(t.direction, null);
    assert.equal(t.perHour, null);
  });

  test('trend computes perHour and direction up', () => {
    const h = createHistory();
    h.record('claude', { kind: '5h', percent: 10 }, T0);
    h.record('claude', { kind: '5h', percent: 30 }, T0 + HOUR);
    const t = h.trend('claude', '5h', T0 + 2 * HOUR);
    assert.equal(t.perHour, 20);
    assert.equal(t.direction, 'up');
    assert.ok(t.projectedFullAt);
    const projected = Date.parse(t.projectedFullAt);
    assert.equal(projected, T0 + 2 * HOUR + 3.5 * HOUR);
  });

  test('flat readings give flat direction', () => {
    const h = createHistory();
    h.record('claude', { kind: '5h', percent: 50 }, T0);
    h.record('claude', { kind: '5h', percent: 50 }, T0 + 2 * HOUR);
    const t = h.trend('claude', '5h', T0 + 3 * HOUR);
    assert.equal(t.direction, 'flat');
    assert.equal(t.perHour, 0);
  });

  test('reset time moving later by >5 min sets lastReset to the old resetsAt', () => {
    const h = createHistory();
    const oldReset = T0 + 4 * HOUR;
    h.record('claude', { kind: '5h', percent: 10, resetsAt: new Date(oldReset).toISOString() }, T0);
    const newReset = oldReset + 5 * HOUR;
    h.record('claude', { kind: '5h', percent: 15, resetsAt: new Date(newReset).toISOString() }, T0 + 5 * HOUR);
    assert.equal(h.lastReset('claude', '5h'), new Date(oldReset).toISOString());
    const t = h.trend('claude', '5h', T0 + 6 * HOUR);
    assert.equal(t.samples, 1);
  });

  test('a reset time that moved while the old one is still ahead is an early reset at the record time', () => {
    const h = createHistory();
    const oldReset = T0 + 4 * HOUR;
    h.record('claude', { kind: '5h', percent: 10, resetsAt: new Date(oldReset).toISOString() }, T0);
    h.record('claude', { kind: '5h', percent: 2, resetsAt: new Date(oldReset + 5 * HOUR).toISOString() }, T0 + HOUR);
    assert.equal(h.lastReset('claude', '5h'), new Date(T0 + HOUR).toISOString());
  });

  test('an old reset time that passed with no new one in sight is a reset at that time', () => {
    const h = createHistory();
    const oldReset = T0 + 4 * HOUR;
    h.record('claude', { kind: '5h', percent: 10, resetsAt: new Date(oldReset).toISOString() }, T0);
    h.record('claude', { kind: '5h', percent: 1, resetsAt: null }, T0 + 6 * HOUR);
    assert.equal(h.lastReset('claude', '5h'), new Date(oldReset).toISOString());
  });

  test('percent drop >=25 with no reset times sets lastReset to record time', () => {
    const h = createHistory();
    h.record('claude', { kind: '5h', percent: 80 }, T0);
    h.record('claude', { kind: '5h', percent: 50 }, T0 + HOUR);
    assert.equal(h.lastReset('claude', '5h'), new Date(T0 + HOUR).toISOString());
  });

  test('resetsAt jitter under 5 min is not a reset', () => {
    const h = createHistory();
    const base = T0 + 4 * HOUR;
    h.record('claude', { kind: '5h', percent: 10, resetsAt: new Date(base).toISOString() }, T0);
    h.record('claude', { kind: '5h', percent: 15, resetsAt: new Date(base + 3 * 60_000).toISOString() }, T0 + HOUR);
    assert.equal(h.lastReset('claude', '5h'), null);
  });
});

describe('history: file persistence', () => {
  test('second createHistory reloads points and lastReset', () => {
    const dir = mkdtempSync(join(tmpdir(), 'quota-hist-'));
    const file = join(dir, 'history.json');
    try {
      const h1 = createHistory({ file });
      const oldReset = T0 + 4 * HOUR;
      h1.record('claude', { kind: '5h', percent: 10, resetsAt: new Date(oldReset).toISOString() }, T0);
      h1.record('claude', { kind: '5h', percent: 15, resetsAt: new Date(oldReset + 5 * HOUR).toISOString() }, T0 + 5 * HOUR);

      const h2 = createHistory({ file });
      const t = h2.trend('claude', '5h', T0 + 6 * HOUR);
      assert.equal(t.samples, 1);
      assert.equal(h2.lastReset('claude', '5h'), new Date(oldReset).toISOString());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('corrupt file is ignored without throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'quota-hist-'));
    const file = join(dir, 'history.json');
    try {
      writeFileSync(file, 'not json at all');
      const h = createHistory({ file });
      h.record('claude', { kind: '5h', percent: 20 }, T0);
      const t = h.trend('claude', '5h', T0 + HOUR);
      assert.equal(t.samples, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
