import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, ensureDir, readJson, writeJsonAtomic } from '../config.mjs';
import { SYSTEM_TZ, describeCron, nextCron } from './cron.mjs';
import { RETIRED } from './tasks.mjs';

const WATCH_KINDS = new Set(['http', 'tcp', 'device']);
const PROMPT_KINDS = new Set(['prompt', 'ask']);
const ALERT_AFTER = 2; // misses in a row before a watch says so
const CATCH_UP_MS = 2 * 60 * 60 * 1000; // a cron time missed by a restart is still run this long afterwards

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

async function probeHttp(target, timeoutMs = 4000) {
  const url = /^https?:\/\//i.test(target) ? target : `http://${target}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (res.status < 500) return { ok: true, detail: `HTTP ${res.status}` };
  return { ok: false, detail: `HTTP ${res.status}` };
}

function probeTcp(target, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const idx = target.lastIndexOf(':');
    if (idx <= 0) return resolve({ ok: false, detail: 'Expected host:port' });
    const host = target.slice(0, idx).replace(/^\[|\]$/g, '');
    const port = Number(target.slice(idx + 1));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      return resolve({ ok: false, detail: 'Invalid host:port' });
    }
    const sock = net.createConnection({ host, port });
    let settled = false;
    const done = (ok, detail) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve({ ok, detail });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true, 'Port open'));
    sock.once('timeout', () => done(false, 'Timed out'));
    sock.once('error', (err) => done(false, err.code || err.message));
  });
}

/**
 * The recurring scheduler. Watches (http, tcp, device) probe directly, housekeeping jobs run as code (tasks.mjs), the
 * morning brief is gathered by code and posted into its chat, and only plain prompts start an agent run.
 * A schedule says "ok" only when its work was done.
 */
export class ScheduleManager {
  constructor({
    dataDir = DATA_DIR, getWiredSession, nodeHub = null, probeDevice = null, notify = null,
    tasks = {}, brief = null, tz = SYSTEM_TZ, promptTimeoutMs = 10 * 60_000, postRetryMs = 10_000,
  }) {
    this.filePath = path.join(ensureDir(dataDir), 'schedules.json');
    this.getWiredSession = getWiredSession;
    this.nodeHub = nodeHub;
    this.probeDevice = probeDevice;
    this.notify = notify;
    this.tasks = tasks;
    this.brief = brief;
    this.tz = tz;
    this.promptTimeoutMs = promptTimeoutMs;
    this.postRetryMs = postRetryMs;
    this.items = (readJson(this.filePath, { items: [] }).items || []).map((it) => {
      // The old Neon stored the brief as a question for the model; here the facts are gathered by code.
      const kind = it.kind === 'ask' && /morning brief/i.test(it.name) ? 'brief' : it.kind;
      if (RETIRED[kind]) return { ...it, kind, lastStatus: 'off', lastSnippet: RETIRED[kind] };
      return { ...it, kind, lastStatus: it.lastStatus === 'running' ? 'pending' : it.lastStatus };
    });
    this.timer = null;
    this.runningIds = new Set();
  }

  #save() {
    writeJsonAtomic(this.filePath, { items: this.items });
  }

  /** The schedules as the page shows them: the stored record plus when it runs, what is next and why one is retired. */
  list() {
    return this.items.map((it) => {
      const retired = RETIRED[it.kind] || null;
      let when = `every ${it.everyMin} minutes`;
      let nextRunAt = null;
      try {
        if (it.cron) when = describeCron(it.cron) || `cron ${it.cron}`;
        if (!retired && !it.paused) {
          const next = it.cron
            ? nextCron(it.cron, new Date(), this.tz)
            : new Date(Math.max(Date.now(), (Date.parse(it.lastRunAt) || 0) + it.everyMin * 60_000));
          nextRunAt = next ? next.toISOString() : null;
        }
      } catch (err) {
        when = `${it.cron}: ${err.message}`;
      }
      return { ...it, when, nextRunAt, retired };
    });
  }

  // A cron schedule is due once per firing time; the others when their interval has passed.
  #isDue(it, now) {
    if (it.paused || RETIRED[it.kind]) return false;
    if (it.pendingRun) return true;
    const last = Date.parse(it.lastRunAt) || 0;
    if (!it.cron) return now - last >= it.everyMin * 60_000;
    try {
      const next = nextCron(it.cron, new Date(Math.max(last, now - CATCH_UP_MS)), this.tz);
      return Boolean(next) && next.getTime() <= now;
    } catch {
      return false;
    }
  }

  listWatches() {
    return this.items.filter((it) => WATCH_KINDS.has(it.kind));
  }

  add({ name, kind = 'prompt', target = null, prompt = '', everyMin = 60, scope = 'main', engine = 'opencode', paused = false }) {
    const cleanKind = String(kind || 'prompt').trim().toLowerCase();
    const cleanName = String(name || '').trim();
    const cleanTarget = target != null ? String(target).trim() : null;
    const cleanPrompt = String(prompt || '').trim();

    if (WATCH_KINDS.has(cleanKind)) {
      if (!cleanTarget) throw new Error('Watch target is required');
      const mins = Math.max(1, Math.min(10080, Number(everyMin) || 5));
      const item = {
        id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name: cleanName || `${cleanKind} ${cleanTarget}`.slice(0, 60),
        kind: cleanKind,
        target: cleanTarget,
        prompt: '',
        everyMin: mins,
        scope: 'lab',
        engine: 'native',
        paused: Boolean(paused),
        lastRunAt: null,
        lastStatus: 'pending',
        lastSnippet: '',
        createdAt: new Date().toISOString(),
      };
      this.items.push(item);
      this.#save();
      return item;
    }

    if (!cleanName || !cleanPrompt) throw new Error('Schedule name and prompt are required');
    const mins = Math.max(5, Math.min(10080, Number(everyMin) || 60));
    const item = {
      id: `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      kind: cleanKind,
      target: cleanTarget,
      prompt: cleanPrompt,
      everyMin: mins,
      scope: String(scope || 'main'),
      engine: String(engine || 'opencode'),
      paused: Boolean(paused),
      lastRunAt: null,
      lastStatus: null,
      lastSnippet: '',
      createdAt: new Date().toISOString(),
    };
    this.items.push(item);
    this.#save();
    return item;
  }

  setPaused(id, paused) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error(`Unknown schedule: ${id}`);
    it.paused = Boolean(paused);
    this.#save();
    return it;
  }

  remove(id) {
    this.items = this.items.filter((x) => x.id !== id);
    this.#save();
    return { removed: id };
  }

  async #runWatch(it) {
    const target = String(it.target || '').trim();
    if (!target) return { ok: false, detail: 'Missing target' };
    if (it.kind === 'http') return probeHttp(target);
    if (it.kind === 'tcp') return probeTcp(target);
    if (it.kind === 'device') {
      const host = os.hostname().toLowerCase();
      if (target.toLowerCase() === host) return { ok: true, detail: 'Local host online' };
      if (this.nodeHub) {
        const dev = this.nodeHub.list().find(
          (d) => d.id.toLowerCase() === target.toLowerCase() || String(d.hostname || '').toLowerCase() === target.toLowerCase(),
        );
        if (dev) {
          return dev.online
            ? { ok: true, detail: 'Connected via node' }
            : { ok: false, detail: 'Node offline' };
        }
      }
      if (this.probeDevice) {
        return this.probeDevice(target);
      }
      return { ok: false, detail: 'Device not paired' };
    }
    return { ok: false, detail: `Unsupported watch kind: ${it.kind}` };
  }

  // What is broken right now, for the morning brief.
  #failing(exceptId) {
    return this.items
      .filter((it) => it.id !== exceptId && !it.paused && (it.lastStatus === 'failing' || it.lastStatus === 'error'))
      .map((it) => (WATCH_KINDS.has(it.kind) || this.tasks[it.kind] ? `${it.name}: ${it.lastSnippet}` : it.name));
  }

  async #runBrief(it) {
    const res = await this.brief({ failing: this.#failing(it.id) });
    const mgr = this.getWiredSession(it.scope || 'main');
    // Posting into a running turn would break that turn, so wait for the chat to be free (up to 30 minutes).
    for (let i = 0; i < 180; i++) {
      if (await mgr.postReply(res.post)) return { status: res.ok ? 'ok' : 'failing', detail: res.detail };
      await sleep(this.postRetryMs);
    }
    return { status: 'failing', detail: 'The chat stayed busy, so the brief was not posted.' };
  }

  async #runPrompt(it) {
    const promptText = it.kind === 'ask' && it.target ? it.target : it.prompt;
    const mgr = this.getWiredSession(it.scope || 'main');
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      mgr.cancelActive();
    }, this.promptTimeoutMs);
    try {
      const res = await mgr.send(`[Scheduled: ${it.name}]\n${promptText}`, { engine: it.engine || 'opencode', mode: 'direct_action', steer: false, scheduled: true });
      const reply = res.assistantEvent;
      if (timedOut) return { status: 'failing', detail: `No answer within ${Math.round(this.promptTimeoutMs / 60_000)} minutes; the run was stopped.` };
      if (reply?.error) return { status: 'failing', detail: reply.error };
      if (!reply?.text || reply.text === '(no output)') return { status: 'failing', detail: 'The engine gave no answer.' };
      return { status: 'ok', detail: reply.text };
    } finally {
      clearTimeout(timer);
    }
  }

  async #execute(it) {
    if (WATCH_KINDS.has(it.kind)) {
      const res = await this.#runWatch(it);
      return { status: res.ok ? 'ok' : 'failing', detail: res.detail };
    }
    if (this.tasks[it.kind]) {
      const res = await this.tasks[it.kind]();
      return { status: res.ok ? 'ok' : 'failing', detail: res.detail, notice: res.notice, signature: res.signature };
    }
    if (it.kind === 'brief' && this.brief) return this.#runBrief(it);
    if (PROMPT_KINDS.has(it.kind || 'prompt')) return this.#runPrompt(it);
    return { status: 'error', detail: `Nothing here knows how to run a "${it.kind}" schedule.` };
  }

  async runNow(id) {
    const it = this.items.find((x) => x.id === id);
    if (!it) throw new Error(`Unknown schedule: ${id}`);
    if (this.runningIds.has(id) || RETIRED[it.kind]) return it;
    // A scheduled prompt must never be typed into a conversation that is already running: it waits for the next tick.
    if (PROMPT_KINDS.has(it.kind || 'prompt') && this.getWiredSession(it.scope || 'main').getState().busy) {
      it.pendingRun = true;
      it.lastSnippet = 'Waiting for the chat to finish what it is doing.';
      this.#save();
      return it;
    }
    this.runningIds.add(id);
    delete it.pendingRun;
    it.lastRunAt = new Date().toISOString();
    it.lastStatus = 'running';
    this.#save();

    let outcome;
    try {
      outcome = await this.#execute(it);
    } catch (err) {
      outcome = { status: WATCH_KINDS.has(it.kind) ? 'failing' : 'error', detail: err?.message || err };
    }
    try {
      it.lastStatus = outcome.status;
      it.lastSnippet = String(outcome.detail || '').slice(0, WATCH_KINDS.has(it.kind) ? 160 : 300);
      this.#save();
      await this.#alert(it, outcome.signature);
      if (outcome.notice) await this.#tell(it, outcome.notice, 'normal');
    } finally {
      this.runningIds.delete(id);
      this.#save();
    }
    return it;
  }

  async #tell(it, text, urgency) {
    if (!this.notify || !this.items.includes(it)) return false;
    try {
      return await this.notify(text, urgency);
    } catch (err) {
      console.warn(`schedule: the notice for ${it.name} was not sent: ${err?.message || err}`);
      return false;
    }
  }

  // A watch speaks after ALERT_AFTER misses in a row, a job at its first failure, and both again when they are back.
  // `toldDown` is what the user was last told, so it changes only when a notice was delivered: a lost one is sent again
  // at the next run, and a restart repeats nothing. A `signature` that changed means a different thing is wrong now.
  async #alert(it, signature) {
    const watch = WATCH_KINDS.has(it.kind);
    const ok = it.lastStatus === 'ok';
    it.misses = ok ? 0 : (it.misses || 0) + 1;
    const changed = Boolean(it.toldDown && signature && signature !== it.toldSignature);
    const due = ok ? it.toldDown : changed || (!it.toldDown && it.misses >= (watch ? ALERT_AFTER : 1));
    if (!due) return;
    // A job's own answer may hold personal text, so only a failure reason ever goes to the phone.
    const back = watch ? `${it.name} is back (${it.lastSnippet}).` : `${it.name} is working again.`;
    const text = ok ? back : `${it.name} is failing: ${it.lastSnippet.slice(0, 160).replace(/\.$/, '')}.`;
    if (await this.#tell(it, text, ok ? 'normal' : 'high')) {
      it.toldDown = !ok;
      it.toldSignature = ok ? undefined : signature;
    }
  }

  start() {
    if (this.timer) return;
    // Run watches shortly after startup so Lab card has fresh readings right away
    setTimeout(() => {
      for (const it of this.listWatches()) {
        if (!it.paused) this.runNow(it.id).catch(() => {});
      }
    }, 1500).unref();

    this.timer = setInterval(() => this.tick(), 30_000);
    this.timer.unref();
  }

  /** Start whatever is due now. */
  tick(now = Date.now()) {
    return Promise.all(this.items
      .filter((it) => !this.runningIds.has(it.id) && this.#isDue(it, now))
      .map((it) => this.runNow(it.id).catch(() => {})));
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
