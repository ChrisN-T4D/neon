import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuotas } from '../core/quotas/quotas.mjs';
import { createHistory } from '../core/quotas/history.mjs';
import { CLI_DEFS, createDetector, parseVersion, serverPlace, statusPlace, nodePlace } from '../core/quotas/detect.mjs';
import { claudeReader, codexReader } from '../core/quotas/readers.mjs';
import { parseWindows as claudeWindows, claudeUsageSource } from '../core/home/claude-usage.mjs';
import { parseWindows as codexWindows } from '../core/home/codex-usage.mjs';
import { buildHome } from '../core/home/home.mjs';

const T = Date.parse('2026-11-08T12:00:00Z'), HOUR = 3600_000, iso = (ms) => new Date(ms).toISOString();
const DEFS = CLI_DEFS;
const fixed = (found) => ({ detect: async () => found.map(([id, installs]) => ({ cli: DEFS.find((d) => d.id === id), installs })) });
const here = [{ where: 'server', kind: 'server', version: '2.1.0', path: '/usr/bin/x', reachable: true }];
const reader = (r, source = 'test reader') => ({ id: 'r', source, read: async () => (typeof r === 'function' ? r() : r) });
const mk = (over = {}) => createQuotas({ defs: DEFS, history: createHistory(), detector: fixed([]), ...over });
const snap = (q, at = T) => q.snapshot({ now: new Date(at) });

// ---- the snapshot (what h.quotas carries)

test('installed CLIs are listed with their windows; a CLI that is not installed does not appear', async () => {
  const q = mk({
    detector: fixed([['claude', here], ['codex', [{ ...here[0], where: 'laptop', kind: 'node', version: '0.4.0' }]]]), // opencode: installed nowhere
    readers: {
      claude: [reader({ plan: 'Max', windows: [{ kind: 'weekly', percent: 40, resetsAt: iso(T + 50 * HOUR) }, { kind: '5h', percent: 12, resetsAt: iso(T + 2 * HOUR) }] })],
      codex: [reader({ windows: [{ kind: '5h', percent: 5 }] })],
      opencode: [reader(null)],
    },
  });
  const s = await snap(q);
  assert.deepEqual(s.clis.map((c) => c.id), ['claude', 'codex']);
  const claude = s.clis[0];
  assert.equal(claude.status, 'ok'); assert.equal(claude.plan, 'Max'); assert.equal(claude.installs[0].version, '2.1.0');
  assert.deepEqual(claude.windows.map((w) => [w.kind, w.label, w.percent, w.status]), [['5h', '5 h', 12, 'ok'], ['weekly', 'week', 40, 'ok']], 'sorted 5h, weekly; both at once');
  assert.equal(claude.windows[0].source, 'test reader'); assert.equal(claude.windows[0].checkedAt, iso(T)); assert.equal(claude.windows[0].resetsAt, iso(T + 2 * HOUR));
  assert.equal(s.clis[1].installs[0].where, 'laptop');
});

test('window kinds: 5h, weekly, monthly and custom ones sort in that order and keep their own label', async () => {
  const q = mk({ detector: fixed([['claude', here]]), readers: { claude: [reader({ windows: [
    { kind: 'daily', percent: 1 }, { kind: 'monthly', used: 30, limit: 120 }, { kind: 'weekly-sonnet', label: 'Sonnet week', percent: 9 }, { kind: 'weekly', percent: 2 }, { kind: '5h', percent: 3 },
  ] })] } });
  const w = (await snap(q)).clis[0].windows;
  assert.deepEqual(w.map((x) => x.kind), ['5h', 'weekly', 'monthly', 'daily', 'weekly-sonnet']);
  assert.equal(w[2].percent, 25); assert.equal(w[2].used, 30); assert.equal(w[2].limit, 120, 'percent comes from used / limit');
  assert.equal(w.find((x) => x.kind === 'weekly-sonnet').label, 'Sonnet week');
});

test('missing data: no reader, a reader that finds nothing, and windows without a number all say "not reported", never 0%', async () => {
  const q = mk({
    detector: fixed([['claude', here], ['codex', here], ['opencode', here]]),
    readers: { claude: [reader(null)], codex: [reader({ windows: [{ kind: '5h' }, { kind: 'weekly', used: 4 }, { kind: 'monthly', percent: 'x' }], problems: ['Codex usage: token rejected'] })] }, // opencode: no reader at all
  });
  const s = await snap(q);
  assert.deepEqual(s.clis.map((c) => [c.id, c.status, c.windows.length]), [['claude', 'not-reported', 0], ['codex', 'not-reported', 0], ['opencode', 'not-reported', 0]]);
  assert.equal(s.clis[0].note, 'no quota data right now'); assert.equal(s.clis[1].note, 'Codex usage: token rejected'); assert.equal(s.clis[2].note, 'this CLI does not report a quota');
  assert.ok(!JSON.stringify(s).includes('"percent":0'));
});

test('a throwing reader is a note on that CLI; the other CLIs still report', async () => {
  const q = mk({ detector: fixed([['claude', here], ['codex', here]]), readers: { claude: [reader(() => { throw new Error('boom'); })], codex: [reader({ windows: [{ kind: '5h', percent: 7 }] })] } });
  const s = await snap(q);
  assert.equal(s.clis[0].status, 'not-reported'); assert.match(s.clis[0].note, /boom/); assert.equal(s.clis[1].windows[0].percent, 7);
});

test('a reader that sees an account but no binary was found: the CLI appears, installed via sign-in; nothing at all, nothing shown', async () => {
  const q = mk({ detector: fixed([]), readers: { claude: [reader({ windows: [{ kind: '5h', percent: 20 }] })], codex: [reader(null)] } });
  const s = await snap(q);
  assert.deepEqual(s.clis.map((c) => c.id), ['claude']); assert.equal(s.clis[0].installs[0].via, 'sign-in');
});

test('resets: a window whose reset time has passed shows reset with no percent (not 0%) and says when; a later reading starts a new window', async () => {
  const history = createHistory(), win = (resetsAt, percent) => ({ windows: [{ kind: '5h', percent, resetsAt: iso(resetsAt) }] });
  let next = win(T + HOUR, 60);
  const q = mk({ history, detector: fixed([['claude', here]]), readers: { claude: [reader(() => next)] } });
  assert.equal((await snap(q, T)).clis[0].windows[0].status, 'ok');
  const old = (await snap(q, T + 2 * HOUR)).clis[0].windows[0]; // the reader still hands back the old window
  assert.equal(old.status, 'reset'); assert.equal(old.percent, null); assert.equal(old.used, null); assert.equal(old.resetsAt, null); assert.equal(old.lastReset, iso(T + HOUR));
  assert.equal((await snap(q, T + 2 * HOUR)).clis[0].status, 'stale', 'only a rolled-over window: not "ok"');
  next = win(T + 7 * HOUR, 3); // the next reading is the new window
  const fresh = (await snap(q, T + 2 * HOUR + 60_000)).clis[0].windows[0];
  assert.equal(fresh.status, 'ok'); assert.equal(fresh.percent, 3); assert.equal(fresh.lastReset, iso(T + HOUR), 'history remembers the last reset');
});

test('stale readings keep their age and are not written to the history', async () => {
  const history = createHistory(), q = mk({ history, detector: fixed([['claude', here]]), readers: { claude: [reader({ stale: true, ageSeconds: 600, windows: [{ kind: '5h', percent: 30, resetsAt: iso(T + HOUR) }], problems: ['Claude usage: rate limited'] })] } });
  const c = (await snap(q)).clis[0], w = c.windows[0];
  assert.equal(c.status, 'stale'); assert.equal(w.status, 'stale'); assert.equal(w.percent, 30); assert.equal(w.checkedAt, iso(T - 600_000)); assert.equal(c.note, 'Claude usage: rate limited');
  assert.equal(history.trend('claude', '5h', T).samples, 0);
});

test('several readers for one CLI: the first to report a kind wins, later ones add the kinds it lacks', async () => {
  const q = mk({ detector: fixed([['claude', here]]), readers: { claude: [
    reader({ windows: [{ kind: '5h', percent: 10 }] }, 'api'), reader({ windows: [{ kind: '5h', percent: 99 }, { kind: 'monthly', percent: 50 }] }, 'local logs'),
  ] } });
  const w = (await snap(q)).clis[0].windows;
  assert.deepEqual(w.map((x) => [x.kind, x.percent, x.source]), [['5h', 10, 'api'], ['monthly', 50, 'local logs']]);
});

test('history: successive readings give a trend and the snapshot carries it', async () => {
  const q = mk({ detector: fixed([['claude', here]]), readers: { claude: [reader(() => ({ windows: [{ kind: 'weekly', percent: pct, resetsAt: iso(T + 100 * HOUR) }] }))] } });
  let pct = 10;
  await snap(q, T); pct = 30;
  const w = (await snap(q, T + HOUR)).clis[0].windows[0];
  assert.equal(w.trend.direction, 'up'); assert.equal(w.trend.perHour, 20); assert.deepEqual(w.trend.spark, [10, 30]); assert.equal(w.trend.projectedFullAt, iso(T + HOUR + 3.5 * HOUR));
  assert.equal(w.lastReset, null);
});

test('a detection failure is a problem, not an exception; readers still run', async () => {
  const q = mk({ detector: { detect: async () => { throw new Error('no probe'); } }, readers: { codex: [reader({ windows: [{ kind: '5h', percent: 1 }] })] } });
  const s = await snap(q);
  assert.match(s.problems[0], /no probe/); assert.deepEqual(s.clis.map((c) => c.id), ['codex']);
});

// ---- the readers for Claude and Codex

test('Claude windows: five_hour, seven_day, per-model weeks and any other utilization entry; entries without a number are dropped', () => {
  const w = claudeWindows({
    five_hour: { utilization: 42, resets_at: '2026-11-08T20:00:00Z' }, seven_day: { utilization: 61.4, resets_at: null }, seven_day_sonnet: { utilization: 5 }, seven_day_opus: null,
    monthly_extra: { utilization: 12, resets_at: '2026-12-01T00:00:00Z' }, bogus: { utilization: 'x' }, other: 7,
  });
  assert.deepEqual(w.map((x) => [x.kind, x.percent]), [['5h', 42], ['weekly', 61], ['weekly-sonnet', 5], ['monthly-extra', 12]]);
  assert.equal(w[0].resetsAt, '2026-11-08T20:00:00.000Z'); assert.equal(w[2].label, 'Sonnet week');
  assert.deepEqual(claudeWindows(null), []);
});

test('Codex windows: the kind comes from the window length (5 h, week, month, other); with no length, position decides', () => {
  const rl = (a, b) => ({ rate_limit: { primary_window: a, secondary_window: b } });
  const w = codexWindows(rl({ used_percent: 13, limit_window_seconds: 18000, reset_at: 1794139200 }, { used_percent: 40, limit_window_seconds: 604800, reset_at: 1794500000 }));
  assert.deepEqual(w.map((x) => [x.kind, x.percent]), [['5h', 13], ['weekly', 40]]); assert.equal(w[0].resetsAt, iso(1794139200 * 1000));
  assert.deepEqual(codexWindows(rl({ used_percent: 80, limit_window_seconds: 604800 }, null)).map((x) => x.kind), ['weekly'], 'weekly only, as some plans send');
  assert.deepEqual(codexWindows(rl({ used_percent: 1, limit_window_seconds: 18000 }, { used_percent: 2, limit_window_seconds: 2592000 })).map((x) => x.kind), ['5h', 'monthly']);
  assert.deepEqual(codexWindows(rl({ used_percent: 1, limit_window_seconds: 86400 }, { used_percent: 2 })).map((x) => x.kind), ['24h', 'weekly']);
  assert.deepEqual(codexWindows(rl({ used_percent: 'x' }, {})), []); assert.deepEqual(codexWindows(undefined), []);
});

test('claudeReader / codexReader: use the source\'s windows; an older shape (session/weekly only) still works; a signed-out source reports nothing', async () => {
  const legacy = claudeReader(async () => ({ plan: 'Pro', session: { pct: 10, resetsAt: null }, weekly: { pct: 20, resetsAt: null }, sonnet: { pct: 3, resetsAt: null }, stale: false, ageSeconds: 0, problems: [] }));
  assert.deepEqual((await legacy.read({})).windows.map((x) => [x.kind, x.percent]), [['5h', 10], ['weekly', 20], ['weekly-sonnet', 3]]);
  assert.deepEqual((await codexReader(async () => ({ session: { pct: 1 }, weekly: null })).read({})).windows.map((x) => x.kind), ['5h']);
  assert.equal(await codexReader(async () => null).read({}), null);
  const r = await claudeReader(async () => ({ plan: 'Max', windows: [{ kind: '5h', percent: 1 }], stale: true, ageSeconds: 30, problems: ['p'] })).read({});
  assert.deepEqual([r.plan, r.stale, r.ageSeconds, r.problems], ['Max', true, 30, ['p']]);
});

test('the Claude usage source returns every window it read (end to end with a fake endpoint)', async () => {
  const body = { five_hour: { utilization: 42, resets_at: '2026-11-08T20:00:00Z' }, seven_day: { utilization: 10 }, seven_day_opus: { utilization: 3 } };
  const src = claudeUsageSource({ readCreds: async () => JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: T + 9 * HOUR, subscriptionType: 'max' } }), fetchImpl: async () => ({ ok: true, status: 200, json: async () => body }) });
  const r = await src({ now: new Date(T) });
  assert.deepEqual(r.windows.map((x) => x.kind), ['5h', 'weekly', 'weekly-opus']); assert.equal(r.session.pct, 42, 'the fixed fields are unchanged');
  const q = mk({ detector: fixed([['claude', here]]), readers: { claude: [claudeReader(src)] } });
  assert.equal((await snap(q)).clis[0].windows.length, 3);
});

// ---- detection

test('parseVersion: the first dotted number on the first non-empty line', () => {
  assert.equal(parseVersion('claude 2.1.3 (Claude Code)'), '2.1.3'); assert.equal(parseVersion('\ncodex-cli 0.46.0\nmore'), '0.46.0'); assert.equal(parseVersion('v1.4.2-beta.1'), '1.4.2-beta.1');
  assert.equal(parseVersion('1.2'), '1.2'); assert.equal(parseVersion('no number here'), null); assert.equal(parseVersion(''), null); assert.equal(parseVersion(null), null);
});

test('serverPlace finds a program on PATH, runs it with --version, and lists nothing for one that is missing or fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-bin-'));
  try {
    for (const n of ['claude', 'opencode']) { writeFileSync(join(dir, n), '#!/bin/sh\n'); chmodSync(join(dir, n), 0o755); }
    const calls = [], exec = async (file, args) => { calls.push([file, ...args]); return file.endsWith('opencode') ? { ok: false, out: '' } : { ok: true, out: 'claude 2.1.3 (Claude Code)\n' }; };
    const found = await serverPlace({ dirs: [dir], exec }).detect(DEFS);
    assert.deepEqual(found.claude, { version: '2.1.3', path: join(dir, 'claude') }); assert.equal(found.codex, null, 'not on PATH'); assert.equal(found.opencode, null, 'present but --version fails');
    assert.deepEqual(calls[0], [join(dir, 'claude'), '--version']);
    const viaExtra = await serverPlace({ dirs: [], exec: async (f, a) => ({ ok: true, out: `codex-cli 0.9.0 ${[f, ...a].length}` }), extra: { codex: [['/usr/bin/node', '/opt/codex.js']] } }).detect(DEFS);
    assert.deepEqual(viaExtra.codex, { version: '0.9.0', path: '/opt/codex.js' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('nodePlace asks one info call for the program names and reads versions; statusPlace reads installed flags and fails when the agent is silent', async () => {
  const asked = [];
  const node = nodePlace({ id: 'laptop', nodeOp: async (id, op, args) => { asked.push([id, op, args]); return { clis: { claude: 'claude 2.0.5 (Claude Code)', codex: null } }; } });
  const f = await node.detect(DEFS);
  assert.deepEqual(asked, [['laptop', 'info', { clis: ['claude', 'codex', 'opencode', 'qwen', 'agy'] }]]);
  assert.deepEqual(f, { claude: { version: '2.0.5', path: null }, codex: null, opencode: null, qwen: null, agy: null });
  assert.deepEqual(await nodePlace({ id: 'old', nodeOp: async () => ({ os: 'x' }) }).detect(DEFS), { claude: null, codex: null, opencode: null, qwen: null, agy: null }, 'an older node sends no clis');
  const eng = await statusPlace({ status: async () => ({ codex: { installed: true }, opencode: { installed: false } }) }).detect(DEFS);
  assert.deepEqual(eng, { claude: null, codex: { version: null, path: null }, opencode: null, qwen: null, agy: null });
  await assert.rejects(() => statusPlace({ status: async () => null }).detect(DEFS), /not answering/);
});

test('createDetector: lists only CLIs found somewhere, caches per place, keeps a failed place\'s last answer marked unreachable, forgets unpaired places', async () => {
  let t = 0, calls = 0, up = true;
  const server = { id: 'server', kind: 'server', detect: async () => ({ claude: { version: '1.0.0', path: '/b/claude' }, codex: null, opencode: null }) };
  const pc = { id: 'pc', kind: 'node', detect: async () => { calls++; if (!up) throw new Error('offline'); return { claude: null, codex: { version: '0.5.0', path: null }, opencode: null }; } };
  let places = [server, pc];
  const d = createDetector({ places: () => places, ttlMs: 1000, now: () => t });
  let r = await d.detect();
  assert.deepEqual(r.map((x) => [x.cli.id, x.installs.map((i) => i.where)]), [['claude', ['server']], ['codex', ['pc']]], 'opencode is installed nowhere: not listed');
  await d.detect(); assert.equal(calls, 1, 'cached');
  t = 2000; up = false; r = await d.detect(); assert.equal(calls, 2, 'asked again');
  assert.deepEqual(r.find((x) => x.cli.id === 'codex').installs.map((i) => [i.where, i.reachable]), [['pc', true]], 'meanwhile the last answer is still shown');
  await d.idle(); r = await d.detect();
  assert.deepEqual(r.find((x) => x.cli.id === 'codex').installs.map((i) => [i.where, i.reachable]), [['pc', false]]);
  assert.equal(r.find((x) => x.cli.id === 'claude').installs[0].reachable, true);
  places = [server]; r = await d.detect(); assert.deepEqual(r.map((x) => x.cli.id), ['claude'], 'an unpaired PC is gone');
});

// ---- the home payload

test('buildHome carries h.quotas (clis only) and surfaces detection problems; with no quotas source it is null', async () => {
  const quotas = async () => ({ clis: [{ id: 'claude', label: 'Claude', windows: [] }], problems: ['CLI detection: x'], secret: 'no' });
  const home = await buildHome({ now: new Date(T), sources: { quotas } });
  assert.deepEqual(home.quotas, { clis: [{ id: 'claude', label: 'Claude', windows: [] }] });
  assert.deepEqual(home.problems, [{ source: 'quotas', error: 'CLI detection: x' }]);
  assert.equal((await buildHome({ now: new Date(T), sources: {} })).quotas, null);
});

// ---- slow node: Home must not wait for it or lose the card

test('createQuotas: a slow detector returns within the budget; the last good snapshot is reused (stale), not blanked', async () => {
  const { createQuotas } = await import('../core/quotas/quotas.mjs');
  let slow = false, release;
  const detector = { detect: () => slow ? new Promise((r) => { release = () => r([{ cli: { id: 'codex' }, installs: [{ where: 'pc', kind: 'node', reachable: true }] }]); }) : Promise.resolve([{ cli: { id: 'codex' }, installs: [{ where: 'pc', kind: 'node', reachable: true }] }]) };
  const history = { record() {}, lastReset: () => null, trend: () => null };
  const q = createQuotas({ defs: [{ id: 'codex', label: 'Codex' }], detector, readers: {}, history, budgetMs: 50 });
  const first = await q.snapshot();
  assert.equal(first.clis.length, 1);
  slow = true;
  const t0 = Date.now();
  const second = await q.snapshot();
  assert.ok(Date.now() - t0 < 500, 'returned within the budget');
  assert.equal(second.clis.length, 1, 'last good snapshot kept, not blanked');
  assert.equal(second.stale, true);
  assert.deepEqual(second.problems, [], 'slow is not a failure: Home would turn a problem into "quotas did not answer"');
  release();
});

test('createDetector: a place asked before keeps showing its last answer while it is asked again; a place never asked is waited for; two refreshes never overlap', async () => {
  let t = 0, calls = 0, release; const gate = new Promise((r) => { release = r; });
  const pc = { id: 'pc', kind: 'node', detect: async () => { calls++; if (calls > 1) await gate; return { claude: { version: '1.0.0', path: null }, codex: null, opencode: null }; } };
  const d = createDetector({ places: () => [pc], ttlMs: 1000, now: () => t });
  await d.detect(); assert.equal(calls, 1, 'the first look waits for the place');
  t = 5000; const t0 = Date.now(); const r = await d.detect();
  assert.ok(Date.now() - t0 < 200, 'a slow refresh does not hold the reading up'); assert.equal(r[0].installs[0].reachable, true);
  await d.detect(); await d.detect(); assert.equal(calls, 2, 'the refresh in flight is shared, not started again');
  release(); await d.idle(); assert.equal(calls, 2);
});

test('createQuotas: before the first reading exists the snapshot says pending, not a problem, and Home does not list quotas as failing', async () => {
  const { createQuotas } = await import('../core/quotas/quotas.mjs');
  const q = createQuotas({ defs: [{ id: 'codex', label: 'Codex' }], detector: { detect: () => new Promise(() => {}) }, readers: {}, history: { record() {}, lastReset: () => null, trend: () => null }, budgetMs: 30 });
  const s = await q.snapshot();
  assert.deepEqual([s.clis, s.problems, s.pending], [[], [], true]);
  const home = await buildHome({ now: new Date(T), sources: { quotas: () => q.snapshot() } });
  assert.deepEqual(home.problems, [], 'no "some sources did not answer: quotas"');
});
