// The Money card on Home: "Money Matters is not connected to Neon yet" was shown forever because nothing in Neon ever filled h.money in. moneySource reads two services
// (a finance "glance" service for data age and fun money, Money Matters for bills due) and gives the card exactly what it draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { moneySource } from '../core/home/sources.mjs';

const NOW = new Date('2026-11-24T15:00:00Z'); // 9:00 in Chicago
const FRESH = { as_of: '2026-11-20T12:00:00Z', sync_age_hours: 99.5, stale: true, soft_stale: true, hard_stale: true, ask_user: 'x' };
const FUN = { person: 'owner', remaining_cents: 12345, funded_cents: 20000, spent_cents: 7655, covers: null };
const pay = (name, date, amount, type = 'expense') => ({ subscriptionId: name, subscriptionName: name, expectedAmount: amount, transactionType: type, nextPaymentDate: date, frequency: 'monthly' });
const BILLS = [pay('Water', '2026-11-26', 41.5), pay('Phone', '2026-11-24', 90), pay('Later', '2026-12-05', 10), pay('Past', '2026-11-23', 5), pay('Paycheck', '2026-11-25', 2000, 'income'), pay('Edge', '2026-12-01T00:00:00Z', 7), pay('Bad', 'soon', 1), pay('NoAmount', '2026-11-27', 'x')];
const glanceOf = (over = {}) => async (name) => { if (over[name] instanceof Error) throw over[name]; return JSON.stringify(over[name] ?? { money_freshness: FRESH, money_fun: FUN }[name]); };
const run = (opts) => moneySource({ tz: 'America/Chicago', ...opts })({ now: NOW });

test('nothing configured is "not connected" (null); something configured but silent is an error the card can say', async () => {
  assert.equal(await run({}), null);
  assert.deepEqual(await run({ glance: glanceOf({ money_freshness: new Error('down'), money_fun: new Error('down') }), bills: async () => { throw new Error('401'); } }), { error: 'no money service answered' });
  assert.deepEqual(await run({ bills: async () => { throw new Error('401'); } }), { error: 'no money service answered' }, 'one service configured, and it failed');
});

test('what the card draws: data age, fun money in dollars, and the bills due in the next 7 days, soonest first', async () => {
  const m = await run({ glance: glanceOf(), bills: async () => JSON.stringify(BILLS) });
  assert.deepEqual(m, { asOf: '2026-11-20T12:00:00.000Z', stale: true, fun: { left: 123.45, of: 200 }, pace: null,
    due: [{ name: 'Phone', amount: 90, date: '2026-11-24' }, { name: 'Water', amount: 41.5, date: '2026-11-26' }, { name: 'Edge', amount: 7, date: '2026-12-01' }] });
  // today (Chicago) is the 24th: the 23rd is past, income is not a bill, December 5th is beyond 7 days, an unreadable date or amount is skipped
  assert.ok(!m.due.some((d) => ['Past', 'Paycheck', 'Later', 'Bad', 'NoAmount'].includes(d.name)));
});

test('"today" and "7 days" are the owner\'s calendar days, not UTC: late evening Chicago is already tomorrow in UTC', async () => {
  const late = new Date('2026-11-24T03:30:00Z'); // 21:30 on the 23rd in Chicago
  const m = await moneySource({ tz: 'America/Chicago', bills: async () => JSON.stringify([pay('A', '2026-11-23', 1), pay('B', '2026-11-30', 2), pay('C', '2026-12-01', 3)]) })({ now: late });
  assert.deepEqual(m.due.map((d) => d.name), ['A', 'B'], 'the 23rd is still today and the 30th is 7 days away');
});

test('fresh data is not stale; a household answer without a number is no fun-money line; at most eight bills', async () => {
  const m = await run({ glance: glanceOf({ money_freshness: { as_of: '2026-11-24T14:00:00Z', stale: false, soft_stale: false, hard_stale: false }, money_fun: { person: 'household', note: 'N/A' } }),
    bills: async () => JSON.stringify(Array.from({ length: 12 }, (_, i) => pay(`Bill ${String(i).padStart(2, '0')}`, '2026-11-25', i + 1))) });
  assert.equal(m.stale, false); assert.equal(m.fun, null); assert.equal(m.due.length, 8);
  assert.equal((await run({ glance: glanceOf({ money_freshness: { as_of: '2026-11-24T14:00:00Z', stale: false, hard_stale: true }, money_fun: FUN }) })).stale, true, 'hard stale counts');
});

test('one service down leaves the other\'s part: the card still draws', async () => {
  const noGlance = await run({ glance: glanceOf({ money_freshness: new Error('x'), money_fun: new Error('x') }), bills: async () => JSON.stringify(BILLS) });
  assert.deepEqual([noGlance.asOf, noGlance.stale, noGlance.fun, noGlance.due.length], [null, false, null, 3], 'no data age: the card says "age unknown", not "stale"');
  const noBills = await run({ glance: glanceOf(), bills: async () => { throw new Error('signed out'); } });
  assert.deepEqual([noBills.fun.left, noBills.due], [123.45, []]);
  const glanceOnly = await run({ glance: glanceOf() }); assert.deepEqual(glanceOnly.due, []);
  const badJson = await run({ glance: async () => 'not json', bills: async () => JSON.stringify({ payments: [pay('Water', '2026-11-26', 41.5)] }) });
  assert.deepEqual([badJson.fun, badJson.due.map((d) => d.name)], [null, ['Water']], 'unreadable answers are skipped, and a { payments: [] } wrapper is accepted');
});

test('the person asked about is passed through, and nothing is written to the console', async () => {
  const asked = []; const logs = []; const real = console.log; console.log = (...a) => logs.push(a);
  try { await moneySource({ tz: 'America/Chicago', person: '<family-name>', glance: async (n, a) => { asked.push([n, a]); return JSON.stringify({}); } })({ now: NOW }); } finally { console.log = real; }
  assert.deepEqual(asked, [['money_freshness', {}], ['money_fun', { person: '<family-name>' }]]); assert.deepEqual(logs, []);
});
