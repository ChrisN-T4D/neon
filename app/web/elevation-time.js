// Deadline form values in a NAMED time zone (the server's: GET /elevation reports it as timeZone), independent of the browser's own zone.
// An <input type="datetime-local"> holds a wall-clock string like 2026-11-22T06:30; the server wants an absolute instant with an offset. These convert between
// the two, and refuse a wall-clock time that does not exist (the spring clock change) or happens twice (the autumn one) instead of silently picking one.
const parts = (ms, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
export function zonedInput(ms, tz = 'UTC') {
  const p = parts(ms, tz); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export function zonedUntil(value, tz = 'UTC') {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error(`Choose a date and time in ${tz}.`);
  const base = Date.parse(`${value}Z`), matches = new Set();
  // Every real UTC offset is a multiple of 15 minutes between -12:00 and +14:00. An instant belongs to the form value only when the zone reads it back as exactly that value:
  // that also rejects invalid dates and the missing hour (no match), and the repeated hour (two matches).
  for (let off = -14 * 60; off <= 12 * 60; off += 15) { const t = base + off * 60000; if (Number.isFinite(t) && zonedInput(t, tz) === value) matches.add(t); }
  if (matches.size !== 1) throw new Error('That time is missing or ambiguous because the clocks change. Choose another time.');
  return new Date([...matches][0]).toISOString();
}
// The default deadline: the next 6:30 a.m. in the zone.
export function nextMorning(now = Date.now(), tz = 'UTC') {
  let day = zonedInput(now, tz).slice(0, 10);
  if (Date.parse(zonedUntil(`${day}T06:30`, tz)) <= now) day = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  return `${day}T06:30`;
}
export const zonedClock = (iso, tz = 'UTC') => new Date(iso).toLocaleString('en-US', {
  timeZone: tz, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
