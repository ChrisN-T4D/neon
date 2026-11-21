import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderSegment, exportArchive, keep } from '../memory/archive.mjs';

// A stand-in for the vault's curator route: it keeps what it is sent. `fail` names segments it refuses.
const fakeCurator = (fail = new Set()) => { const got = {}; return { got, archive: async (name, text) => { if (fail.has(name)) throw new Error('down'); got[name] = text; } }; };

const ev = (seq, at, type, data, extra = {}) => ({ v: 1, id: `e${seq}`, seq, at, segment: 'seg-a', type, actor: { kind: 'system', id: 'x' }, dataClass: 'normal', data, ...extra });
const CANARY = 'ZZ-CANARY-7731';
const sample = () => [
  ev(1, '2026-11-08T20:00:00Z', 'session.segment', { action: 'start', segmentId: 'seg-a', brief: { text: 'Earlier we did X.', openQuestions: ['Should Y?'] } }),
  ev(2, '2026-11-08T20:01:00Z', 'run.started', { runner: 'claude' }),
  ev(3, '2026-11-08T20:01:05Z', 'message', { role: 'user', text: 'Hello Neon', attachments: [{ name: `${CANARY}-file.pdf` }] }),
  ev(4, '2026-11-08T20:01:30Z', 'tool.call', { name: 'run_command', args: { command: `echo ${CANARY}` } }),
  ev(5, '2026-11-08T20:02:00Z', 'message', { role: 'assistant', text: 'Hi Alex.' }),
  ev(6, '2026-11-08T20:03:00Z', 'message', { role: 'user', text: `student paper ${CANARY}` }, { dataClass: 'student' }),
  ev(7, '2026-11-08T20:03:10Z', 'message', { role: 'assistant', text: `private reply ${CANARY}` }, { dataClass: 'private' }),
  ev(8, '2026-11-08T20:03:20Z', 'message', { role: 'assistant', text: `no class ${CANARY}` }, { dataClass: undefined }),
  ev(9, '2026-11-08T20:10:00Z', 'session.segment', { action: 'end', segmentId: 'seg-a', reason: 'idle', brief: { text: 'We said hello.', openQuestions: [] } }),
];
const dirWith = (events) => { const d = mkdtempSync(join(tmpdir(), 'arch-')); const src = join(d, 'main.jsonl'); writeFileSync(src, `${events.map((e) => JSON.stringify(e)).join('\n')}\n`); return { d, src, state: join(d, 'sent.json') }; };

test('only dataClass normal is kept: student, private and unclassed events never reach the output', async () => {
  assert.equal(keep({ dataClass: 'normal' }), true);
  for (const c of ['student', 'private', undefined, null, 'Normal', '']) assert.equal(keep({ dataClass: c }), false, String(c));
  const { src, state } = dirWith(sample()); const cur = fakeCurator();
  const res = await exportArchive({ src, curator: cur, stateFile: state });
  assert.equal(res.written, 1);
  const all = Object.values(cur.got).join('\n');
  assert.ok(!readFileSync(state, 'utf8').includes('Hello'), 'the state file keeps hashes, never chat text');
  assert.ok(!all.includes(CANARY), 'the marker from withheld events, attachments and tool arguments must not appear');
  assert.ok(all.includes('Hello Neon') && all.includes('Hi Alex.'));
  assert.match(all, /withheld_events: 3/);
});

test('the file has front matter, both briefs, speaker labels in Chicago time, a tool line with the name only, and the engine', () => {
  const md = renderSegment(sample().filter(keep), 'seg-a', 3);
  assert.match(md, /^---\nsource: neon-chat\nsegment: seg-a\ndate: 2026-11-08\nevents: 6\nengines: claude\nwithheld_events: 3\n---\n/);
  assert.match(md, /## Carried-in brief\n\nEarlier we did X\.\n\n- Should Y\?/);
  assert.match(md, /\*\*Owner\*\* \(14:01\):\n\nHello Neon/); // the owner's name from config (tests: the default) // 20:01Z is 14:01 in Chicago (CST)
  assert.match(md, /\*\*Neon\*\* \(14:02\):\n\nHi Alex\./);
  assert.match(md, /- tool: run_command\n/); assert.ok(!md.includes('echo'));
  assert.match(md, /## Brief at close \(idle\)\n\nWe said hello\./);
});

test('the date is the Chicago date, not UTC (9 PM Chicago is the next day in UTC)', () => {
  const md = renderSegment([ev(1, '2026-11-09T03:30:00Z', 'message', { role: 'user', text: 'late' })], 'seg-b');
  assert.match(md, /date: 2026-11-08\n/);
});

test('empty or unusable input does not throw', () => {
  assert.equal(renderSegment([], 'x'), '');
  assert.equal(renderSegment([{ type: 'message', at: 'nope', data: {} }, null], 'x'), '');
});

test('running again sends nothing (idempotent); a new message resends only that segment; quiet segments are skipped; bad lines are ignored; a failure is retried next time', async () => {
  const events = [...sample(), ev(20, '2026-11-08T21:00:00Z', 'run.started', { runner: 'codex' }, { segment: 'seg-quiet' })];
  const { src, state } = dirWith(events);
  writeFileSync(src, `${readFileSync(src, 'utf8')}not json at all\n`);
  const down = fakeCurator(new Set(['2026-11-08-seg-a']));
  const failed = await exportArchive({ src, curator: down, stateFile: state });
  assert.equal(failed.failed, 1); assert.equal(failed.written, 0);
  const cur = fakeCurator();
  const first = await exportArchive({ src, curator: cur, stateFile: state });
  assert.equal(first.written, 1); assert.equal(first.skipped, 1); assert.deepEqual(Object.keys(cur.got), ['2026-11-08-seg-a']);
  const second = await exportArchive({ src, curator: fakeCurator(), stateFile: state });
  assert.equal(second.written, 0); assert.equal(second.unchanged, 1);
  writeFileSync(src, `${readFileSync(src, 'utf8')}${JSON.stringify(ev(30, '2026-11-08T20:20:00Z', 'message', { role: 'user', text: 'one more' }))}\n`);
  const again = fakeCurator(); const third = await exportArchive({ src, curator: again, stateFile: state });
  assert.equal(third.written, 1); assert.ok(again.got['2026-11-08-seg-a'].includes('one more'));
});

test('segment names fit the vault: letters, digits and hyphens only', async () => {
  const { src, state } = dirWith([ev(1, '2026-11-08T20:00:00Z', 'message', { role: 'user', text: 'x' }, { segment: 'seg_x/../y z' })]);
  const cur = fakeCurator(); await exportArchive({ src, curator: cur, stateFile: state });
  assert.deepEqual(Object.keys(cur.got), ['2026-11-08-seg-x----y-z']);
});
