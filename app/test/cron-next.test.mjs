import test from 'node:test';
import assert from 'node:assert/strict';
import { nextCron, parseCron, matches } from '../jobs/cron.mjs';

// nextCron skips whole hours that cannot match. That must find EXACTLY what looking at every single minute finds, including across daylight-saving changes
// (a 23- or 25-hour day) and in zones that are not whole hours from UTC.
const everyMinute = (expr, from, tz) => { const c = parseCron(expr), t = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000); for (let i = 0; i < 527040; i++, t.setTime(t.getTime() + 60000)) if (matches(c, t, tz)) return new Date(t); return null; };
const EXPRS = ['0 6,21 * * *', '30 21 * * *', '10 * * * *', '15 8 * * 1', '0 7 * * 1-5', '0 */6 * * *', '59 23 * * *', '0 0 1 * *', '*/15 * * * *', '5 4 * * 0', '0 12 13 * 5', '30 2 * * *', '0 1 * * *', '45 23 * * 6'];
const ZONES = { 'America/Chicago': ['2026-03-08T06:50:00Z', '2026-03-08T07:59:00Z', '2026-11-01T05:59:00Z', '2026-11-01T06:30:00Z', '2026-11-24T19:30:00Z'],
  'Europe/London': ['2026-03-29T00:30:00Z', '2026-10-25T00:30:00Z', '2026-06-15T12:00:00Z'],
  'Asia/Kolkata': ['2026-11-24T19:30:00Z', '2026-12-31T18:29:00Z'],
  'Australia/Lord_Howe': ['2026-10-03T15:10:00Z', '2026-04-04T14:40:00Z', '2026-11-24T19:30:00Z'], // a 30-minute daylight-saving change
  UTC: ['2026-02-28T23:59:30Z', '2026-12-31T23:59:00Z'] };

test('the hour-skipping search finds exactly what the minute-by-minute search finds, in every zone and across daylight-saving changes', () => {
  let n = 0;
  for (const [tz, froms] of Object.entries(ZONES)) for (const f of froms) for (const e of EXPRS) {
    const from = new Date(f), fast = nextCron(e, from, tz), slow = everyMinute(e, from, tz); n += 1;
    assert.equal(fast?.toISOString() ?? null, slow?.toISOString() ?? null, `${e} in ${tz} after ${f}`);
  }
  assert.ok(n > 150, `${n} cases`);
});

test('the answer is strictly after the moment asked, and asking from the firing minute itself gives the next one', () => {
  const from = new Date('2026-11-24T21:30:00Z'); // 3:30 pm Chicago
  assert.equal(nextCron('30 15 * * *', from, 'America/Chicago').toISOString(), '2026-11-25T21:30:00.000Z', 'not the minute asked from');
  assert.equal(nextCron('31 15 * * *', from, 'America/Chicago').toISOString(), '2026-11-24T21:31:00.000Z');
  assert.equal(nextCron('0 0 * * *', new Date('2026-11-24T05:59:59Z'), 'America/Chicago').toISOString(), '2026-11-24T06:00:00.000Z', 'one second before Chicago midnight (06:00 UTC in November)');
  assert.equal(nextCron('0 0 * * *', new Date('2026-11-24T06:00:00Z'), 'America/Chicago').toISOString(), '2026-11-25T06:00:00.000Z', 'from the midnight itself: the next one');
});

test('both day fields restricted means either one (cron rule), and a step in the hour field works', () => {
  assert.equal(nextCron('0 12 13 * 5', new Date('2026-11-24T00:00:00Z'), 'UTC').toISOString(), '2026-11-27T12:00:00.000Z', 'the next Friday comes before the 13th');
  assert.equal(nextCron('0 */6 * * *', new Date('2026-11-24T05:00:00Z'), 'UTC').toISOString(), '2026-11-24T06:00:00.000Z');
});

test('speed: working out the times of a whole schedule takes milliseconds, and a schedule that never fires does not freeze the server', () => {
  // Neon asks for every job's next run each time Home is built; the minute-by-minute search took 1.8 s for these (and 46 s for the never-matching one), with everything else frozen.
  const real = ['0 6,21 * * *', '30 21 * * *', '30 3 * * *', '45 2 * * *', '10 * * * *', '15 8 * * 1', '30 7 * * *', '0 8 * * 1', '45 23 * * *', '0 7 * * 1-5', '0 */6 * * *'];
  const from = new Date('2026-11-24T19:30:00Z');
  let t0 = performance.now(); for (const e of real) assert.ok(nextCron(e, from, 'America/Chicago')); const ms = performance.now() - t0;
  assert.ok(ms < 400, `eleven schedules took ${ms.toFixed(0)} ms`);
  t0 = performance.now(); assert.equal(nextCron('0 0 31 2 *', from, 'America/Chicago'), null); const never = performance.now() - t0;
  assert.ok(never < 1500, `a never-matching schedule took ${never.toFixed(0)} ms`);
});

test('bad expressions are still refused', () => {
  assert.throws(() => nextCron('61 * * * *'), /out of range/); assert.throws(() => nextCron('* * *'), /5 fields/); assert.throws(() => nextCron('a b c d e'), /bad cron field/);
});
