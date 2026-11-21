import { TZ } from '../core/config/index.mjs';
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parseCron, matches, nextCron, describeCron } from './cron.mjs';
import { runCheck, validateTarget, KINDS as CHECK_KINDS } from './checks.mjs';

// Neon's clock: the one place anything runs on a schedule. Jobs are saved in <dir>/jobs.json and survive restarts; a tick runs every 30 s.
// Three sorts of job:
//   checks (http, tcp, device) look at something and stay quiet while it passes; after `failAfter` misses in a row they alert once, and again on recovery.
//   ask hands a question to Neon on schedule (a morning brief), or once later (Neon waking itself); it waits while Neon is busy.
//   tasks (jobs/kinds/*) do Neon's own housekeeping: archive the chats, re-index the vault, propose memories, review the board. Each kind has its
//   own settings. Built-in tasks are seeded on start (one per kind that is available) and can be paused or re-timed, not removed.
// A task returns { ok, detail, alert?, state? }: a failure alerts like a failing check; `alert` is a message the task wants sent anyway (something
// due tomorrow); `state` is kept on the job between runs (what was already announced). The last 10 results are kept as history.
const bad = (m) => { throw Object.assign(new Error(m), { tool: true }); };
const HISTORY = 10;

// Settings come from a form: each kind declares its fields, and values are coerced to that shape here (unknown keys are dropped).
export function cleanSettings(fields = [], given = {}, prev = {}) {
  const out = {};
  for (const f of fields) {
    const v = given?.[f.key] !== undefined ? given[f.key] : prev?.[f.key] !== undefined ? prev[f.key] : f.default;
    if (v === undefined || v === null) continue;
    if (f.type === 'number') { const n = Number(v); if (!Number.isFinite(n) || n < (f.min ?? -Infinity) || n > (f.max ?? Infinity)) bad(`${f.label}: a number${f.min !== undefined ? ` from ${f.min}` : ''}${f.max !== undefined ? ` to ${f.max}` : ''}`); out[f.key] = n; }
    else if (f.type === 'boolean') out[f.key] = v === true || v === 'true';
    else if (f.type === 'list') { const l = (Array.isArray(v) ? v : String(v).split(/[\n,]/)).map((x) => String(x).trim()).filter(Boolean); if (l.length > (f.max ?? 20)) bad(`${f.label}: at most ${f.max ?? 20} entries`); if (l.some((x) => x.length > 300)) bad(`${f.label}: an entry is too long`); out[f.key] = l; }
    else { const s = String(v).trim(); if (s.length > (f.maxLength ?? 300)) bad(`${f.label}: too long`); if (f.pattern && s && !new RegExp(f.pattern).test(s)) bad(`${f.label}: ${f.help ?? 'not in the expected form'}`); out[f.key] = s; }
  }
  return out;
}

export class Scheduler {
  #jobs = []; #file; #deps; #running = new Set(); #timer;
  constructor({ dir, tz = TZ, now = () => new Date(), notify = async () => {}, ask = async () => false, deviceStatus, audit = () => {}, failAfter = 2, tasks = {}, ctx = {} }) {
    this.#file = `${dir}/jobs.json`; this.#deps = { tz, now, notify, ask, deviceStatus, audit, failAfter, tasks, ctx };
    if (existsSync(this.#file)) { try { this.#jobs = JSON.parse(readFileSync(this.#file, 'utf8')); } catch { this.#jobs = []; } }
  }
  #save() { const t = `${this.#file}.tmp`; writeFileSync(t, JSON.stringify(this.#jobs, null, 1), { mode: 0o600 }); renameSync(t, this.#file); }
  start(ms = 30000) { this.#timer = setInterval(() => this.tick().catch(() => {}), ms); this.#timer.unref?.(); return this; }
  stop() { clearInterval(this.#timer); }
  #task(j) { return this.#deps.tasks[j.kind] ?? null; }
  #off(j) { const t = this.#task(j); return !!t && t.available?.(this.#deps.ctx) === false; } // its module is switched off: shown, never run
  #find(idOrName) { return this.#jobs.find((x) => x.id === idOrName || x.name.toLowerCase() === String(idOrName).toLowerCase()) ?? null; }

  // What the Settings page offers: every kind, with its form.
  kinds() {
    const checks = [
      { id: 'http', label: 'Watch a web address', about: 'Fetches a URL and tells you when it stops answering.', target: 'URL', group: 'watch' },
      { id: 'tcp', label: 'Watch a port', about: 'Checks that host:port accepts connections.', target: 'host:port', group: 'watch' },
      { id: 'device', label: 'Watch a device', about: 'Checks that a paired device is up.', target: 'device id', group: 'watch' },
      { id: 'ask', label: 'Ask Neon', about: 'Sends Neon a question on schedule (a morning brief, a weekly summary).', target: 'question', group: 'ask' },
    ];
    const tasks = Object.values(this.#deps.tasks).map((t) => ({ id: t.id, label: t.label, about: t.about, group: 'task', builtin: !!t.builtin, settings: t.settings ?? [], schedule: t.schedule, available: t.available?.(this.#deps.ctx) !== false, needs: t.needs ?? null }));
    return [...checks, ...tasks];
  }
  list() { const { now, tz } = this.#deps; return this.#jobs.map((j) => ({ ...j, ...(j.cron ? { cronText: describeCron(j.cron) } : {}), ...(this.#off(j) ? { status: 'off' } : {}), next: this.#off(j) ? null : this.#next(j, now(), tz)?.toISOString() ?? null })); }
  get(idOrName) { const j = this.#find(idOrName); return j ? this.list().find((x) => x.id === j.id) : null; }
  #next(j, from, tz) { if (j.paused) return null; if (j.runAt) return new Date(j.runAt); if (j.everyMin) return new Date((j.lastRun ? Date.parse(j.lastRun) : from.getTime()) + j.everyMin * 60000); return nextCron(j.cron, from, tz); }
  #when({ cron, everyMin }) {
    if (!!cron === !!everyMin) bad('give either cron (5 fields) or everyMin, not both');
    if (cron) { try { parseCron(cron); } catch (e) { bad(e.message); } return { cron: String(cron).trim() }; }
    if (!Number.isInteger(everyMin) || everyMin < 1 || everyMin > 10080) bad('everyMin is a whole number from 1 to 10080'); return { everyMin };
  }

  add({ name, kind, target, cron, everyMin, failAfter, inMin, at, settings }) {
    name = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60); if (!name) bad('give the job a short name');
    const task = this.#deps.tasks[kind];
    if (!CHECK_KINDS.includes(kind) && !task) bad(`kind must be one of ${[...CHECK_KINDS, ...Object.keys(this.#deps.tasks)].join(', ')}`);
    if (!task) validateTarget(kind, target);
    const once = inMin != null || at != null; let runAt;
    if (once) { // a one-time wake-up: Neon is asked the question once, later
      if (kind !== 'ask') bad('a one-time job (inMin or at) is kind ask: Neon is asked the question once, later');
      if (cron || everyMin || (inMin != null && at != null)) bad('give ONE of inMin, at, cron or everyMin');
      const t = this.#deps.now().getTime();
      if (inMin != null) { if (!Number.isInteger(inMin) || inMin < 1 || inMin > 43200) bad('inMin is a whole number of minutes from 1 to 43200 (30 days)'); runAt = new Date(t + inMin * 60000); }
      else { runAt = new Date(at); if (!/^\d{4}-\d{2}-\d{2}T/.test(String(at)) || Number.isNaN(runAt.getTime())) bad('at is a date and time such as 2026-11-14T09:30:00-06:00'); if (runAt.getTime() < t - 60000 || runAt.getTime() > t + 43200 * 60000) bad('at must be in the future, within 30 days'); }
    }
    const when = once ? { runAt: runAt.toISOString() } : this.#when({ cron, everyMin });
    if (this.#jobs.length >= 60) bad('too many jobs (60); remove one first');
    const j = { id: randomBytes(4).toString('hex'), name, kind, ...(task ? { settings: cleanSettings(task.settings, settings) } : { target: String(target).trim() }), ...when,
      failAfter: Math.min(Math.max(failAfter ?? (task ? 1 : this.#deps.failAfter), 1), 10), created: this.#deps.now().toISOString(), status: 'new', misses: 0 };
    this.#jobs.push(j); this.#save(); this.#deps.audit({ at: j.created, tool: 'schedule_add', summary: `${name} (${kind})`, outcome: 'ok' }); return j;
  }

  // Built-in tasks: one job per kind that declares `builtin`, added the first time its kind is known. A built-in job keeps its id (b-<kind>), so it
  // is never added twice; it can be paused or re-timed, not removed.
  seed() {
    let n = 0;
    for (const t of Object.values(this.#deps.tasks)) {
      if (!t.builtin || this.#jobs.some((j) => j.id === `b-${t.id}`)) continue;
      this.#jobs.push({ id: `b-${t.id}`, name: t.label, kind: t.id, builtin: true, settings: cleanSettings(t.settings), ...this.#when(t.schedule), ...(t.startPaused ? { paused: true } : {}), failAfter: 1, created: this.#deps.now().toISOString(), status: 'new', misses: 0 });
      n++;
    }
    if (n) this.#save(); return n;
  }

  update(idOrName, { name, cron, everyMin, settings, failAfter, target } = {}) {
    const j = this.#find(idOrName); if (!j) return null; if (j.runAt) bad('a one-time job cannot be edited; remove it and add a new one');
    const task = this.#task(j), next = { ...j };
    if (name !== undefined) { next.name = String(name).replace(/\s+/g, ' ').trim().slice(0, 60); if (!next.name) bad('give the job a short name'); }
    if (cron !== undefined || everyMin !== undefined) { delete next.cron; delete next.everyMin; Object.assign(next, this.#when({ cron: cron || undefined, everyMin: everyMin || undefined })); }
    if (settings !== undefined) { if (!task) bad('only tasks have settings'); next.settings = cleanSettings(task.settings, settings, j.settings); }
    if (target !== undefined) { if (task) bad('a task has settings, not a target'); validateTarget(j.kind, target); next.target = String(target).trim(); }
    if (failAfter !== undefined) next.failAfter = Math.min(Math.max(Number(failAfter) || 1, 1), 10);
    for (const k of ['cron', 'everyMin']) if (!(k in next)) delete j[k]; // a schedule switched from times to an interval (or back) drops the old one
    Object.assign(j, next); this.#save(); return j;
  }
  remove(idOrName) { const j = this.#find(idOrName); if (!j) return null; if (j.builtin) bad(`${j.name} is built in: pause it instead`); this.#jobs = this.#jobs.filter((x) => x !== j); this.#save(); return j; }
  pause(idOrName, paused) { const j = this.#find(idOrName); if (!j) return null; j.paused = !!paused; this.#save(); return j; }
  #due(j, t) { if (j.paused || this.#off(j)) return false; if (j.runAt) return t >= Date.parse(j.runAt); if (j.everyMin) return !j.lastRun || t - Date.parse(j.lastRun) >= j.everyMin * 60000; if (j.lastRun && Math.floor(Date.parse(j.lastRun) / 60000) === Math.floor(t / 60000)) return false; return matches(parseCron(j.cron), new Date(t), this.#deps.tz); }
  async tick() { const t = this.#deps.now().getTime(); await Promise.all(this.#jobs.filter((j) => !this.#running.has(j.id) && this.#due(j, t)).map((j) => this.runNow(j.id))); }
  running(id) { return this.#running.has(id); }

  async runNow(idOrName) {
    const j = this.#find(idOrName); if (!j) return null; const id = j.id;
    if (this.#running.has(id)) return { ...j, status: 'running' };
    this.#running.add(id);
    try {
      const { now, notify, ask, deviceStatus, ctx } = this.#deps; const at = now().toISOString();
      if (j.kind === 'ask') {
        const sent = await ask(j.target, j).catch(() => false);
        if (!sent) return j; // Neon is busy: try again on the next tick, do not mark it run
        Object.assign(j, { lastRun: at, status: 'ok', lastDetail: 'asked Neon' });
        if (j.runAt) { this.#jobs = this.#jobs.filter((x) => x !== j); this.#deps.audit({ at, tool: 'schedule_fired', summary: `${j.name} (one-time)`, outcome: 'ok' }); } // a one-time wake-up is done once Neon has been asked
        this.#save(); return j;
      }
      const task = this.#task(j); let r;
      if (task) {
        if (this.#off(j)) return { ...j, status: 'off' };
        try { r = await task.run({ settings: j.settings ?? {}, state: j.state ?? {}, ctx, now, job: { id: j.id, name: j.name } }); } catch (e) { r = { ok: false, detail: String(e.message ?? e) }; }
        r = { ok: !!r?.ok, detail: String(r?.detail ?? '').replace(/\s+/g, ' ').slice(0, 300), alert: r?.alert, state: r?.state };
        if (r.state && typeof r.state === 'object') j.state = r.state;
        this.#deps.audit({ at, tool: 'scheduler', op: 'task', summary: `${j.name}: ${r.ok ? 'ok' : 'failed'} (${r.detail.slice(0, 120)})` });
      } else r = await runCheck(j.kind, j.target, { deviceStatus });
      const was = j.status; j.lastRun = at; j.lastDetail = r.detail;
      j.history = [{ at, ok: r.ok, detail: r.detail }, ...(j.history ?? [])].slice(0, HISTORY);
      if (r.ok) { j.misses = 0; j.status = 'ok'; j.lastOk = at; if (was === 'failing') { j.since = undefined; await notify(`${j.name} is back (${r.detail}).`, 'normal', j); } }
      else { j.misses = (j.misses ?? 0) + 1; if (j.status !== 'failing' && j.misses >= j.failAfter) { j.status = 'failing'; j.since = at; await notify(`${j.name} is failing: ${r.detail}.`, 'high', j); } else if (j.status !== 'failing') j.status = 'warn'; }
      if (r.alert?.text) await notify(String(r.alert.text).slice(0, 400), r.alert.urgency === 'high' ? 'high' : 'normal', j);
      this.#save(); return j;
    } finally { this.#running.delete(id); }
  }
}
