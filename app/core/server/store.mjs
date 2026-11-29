import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Events that count toward "unread" (something a person should look at). Deltas, tool chatter and cursors do not.
export const NOTABLE = new Set(['message', 'ask.question', 'run.error', 'notify.request']); // a reply is one thing to read; run.finished is the same signal twice

// Append-only log per session (jsonl) plus read cursors per USER (not per device). One writer process.
export class SessionStore {
  constructor(dir) {
    this.dir = dir; mkdirSync(dir, { recursive: true });
    this.logs = new Map();   // session -> events[]
    this.cursors = existsSync(join(dir, 'cursors.json')) ? JSON.parse(readFileSync(join(dir, 'cursors.json'), 'utf8')) : {}; // user -> session -> seq
  }
  #log(s) {
    if (!this.logs.has(s)) {
      const f = join(this.dir, `${encodeURIComponent(s)}.jsonl`);
      this.logs.set(s, existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    }
    return this.logs.get(s);
  }
  sessions() { return [...new Set([...this.logs.keys(), ...Object.values(this.cursors).flatMap((o) => Object.keys(o))])]; }
  append(session, ev) {
    const log = this.#log(session);
    const stored = { ...ev, session, seq: log.length + 1 };
    log.push(stored);
    appendFileSync(join(this.dir, `${encodeURIComponent(session)}.jsonl`), JSON.stringify(stored) + '\n');
    return stored;
  }
  since(session, seq = 0) { return this.#log(session).filter((e) => e.seq > seq); }
  recent(session, n = 200) { return this.#log(session).slice(-n); } // the latest n events, oldest first
  cursor(user, session) { return this.cursors[user]?.[session] ?? 0; }
  markRead(user, session, upTo) {
    const top = this.#log(session).length;
    const v = Math.min(Math.max(upTo, this.cursor(user, session)), top); // never moves backwards, never past the end
    (this.cursors[user] ??= {})[session] = v;
    writeFileSync(join(this.dir, 'cursors.json'), JSON.stringify(this.cursors));
    return v;
  }
  // `visible` filters events this viewer may see (student-data wall).
  unread(user, session, visible = () => true) {
    const c = this.cursor(user, session);
    return this.#log(session).filter((e) => e.seq > c && NOTABLE.has(e.type) && visible(e) && !(e.actor.kind === 'user' && e.actor.id === user)).length;
  }
}
