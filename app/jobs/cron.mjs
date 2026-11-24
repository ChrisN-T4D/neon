import { TZ } from '../core/config/index.mjs';
// Minimal cron: five fields (minute hour day-of-month month day-of-week), lists, ranges, steps, in the user's time zone. Also "every N minutes".
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
const field = (src, [lo, hi], dow) => {
  const out = new Set();
  for (const part of src.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part); if (!m) throw new Error(`bad cron field "${src}"`);
    let [a, b] = m[1] === '*' ? [lo, hi] : m[1].split('-').map(Number); if (b === undefined) b = m[2] ? hi : a;
    const step = m[2] ? Number(m[2]) : 1; if (!step || a < lo || b > hi + (dow ? 1 : 0) || a > b) throw new Error(`cron value out of range in "${src}"`);
    for (let v = a; v <= b; v += step) out.add(dow && v === 7 ? 0 : v);
  }
  return out;
};
export function parseCron(expr) {
  const f = String(expr).trim().split(/\s+/); if (f.length !== 5) throw new Error('cron needs 5 fields: minute hour day month weekday');
  return f.map((x, i) => field(x, RANGES[i], i === 4)).concat([f[2] !== '*', f[4] !== '*']);
}
// One formatter per time zone, made once: building an Intl.DateTimeFormat costs far more than using one, and this runs for every minute searched.
const FORMATTERS = new Map();
const formatter = (tz) => { let f = FORMATTERS.get(tz); if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }); FORMATTERS.set(tz, f); } return f; };
const parts = (d, tz) => { const p = Object.fromEntries(formatter(tz).formatToParts(d).map((x) => [x.type, x.value])); return { mi: +p.minute, h: +p.hour, d: +p.day, mo: +p.month, w: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) }; };
const dayOk = (c, p) => { const [, , dom, , dow, domR, dowR] = c, a = dom.has(p.d), b = dow.has(p.w); return domR && dowR ? a || b : a && b; }; // cron rule: both restricted means either
const fits = (c, p) => c[0].has(p.mi) && c[1].has(p.h) && c[3].has(p.mo) && dayOk(c, p);
export const matches = (c, d, tz = TZ) => fits(c, parts(d, tz));
// Next firing strictly after `from`, searched for up to 366 days. When the hour, the day or the month cannot match, no minute left in that local hour can either, so the
// search goes straight to the next hour (it used to look at every minute, which froze the whole server for seconds on every list of the schedules).
export function nextCron(expr, from = new Date(), tz = TZ) {
  const c = parseCron(expr); const t = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000);
  for (let i = 0; i < 527040;) {
    const p = parts(t, tz);
    if (fits(c, p)) return new Date(t);
    const step = !c[1].has(p.h) || !c[3].has(p.mo) || !dayOk(c, p) ? 60 - p.mi : 1; // minutes to the next local hour, or just the next minute
    t.setTime(t.getTime() + step * 60000); i += step;
  }
  return null;
}

// Plain words for the common shapes ("6:00 AM and 9:00 PM, every day", "every 6 hours", "8:15 AM on Mondays"); anything else is null and the page shows the cron.
const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const clock = (h, m) => `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
const list = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
export function describeCron(expr) {
  const f = String(expr ?? '').trim().split(/\s+/); if (f.length !== 5) return null;
  const [mi, h, dom, mo, dow] = f; if (mo !== '*' || !/^\d+$/.test(mi)) return null;
  let days;
  if (dom === '*' && dow === '*') days = 'every day';
  else if (dom === '*' && dow === '1-5') days = 'on weekdays';
  else if (dom === '*' && /^\d(,\d)*$/.test(dow)) days = `on ${list(dow.split(',').map((d) => DAYS[Number(d) % 7]))}`;
  else if (dow === '*' && /^\d{1,2}$/.test(dom)) days = `on day ${dom} of each month`;
  else return null;
  if (h === '*') return days === 'every day' ? `every hour at :${mi.padStart(2, '0')}` : null;
  const step = /^\*\/(\d+)$/.exec(h); if (step) return days === 'every day' ? `every ${step[1]} hours` : null;
  if (!/^\d+(,\d+)*$/.test(h)) return null;
  return `${list(h.split(',').map((x) => clock(Number(x), Number(mi))))}, ${days}`;
}
