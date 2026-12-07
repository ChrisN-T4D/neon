import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

/**
 * One-tap approvals for broker actions that change something on a confirm credential (e.g. `railway up`).
 * An approval is bound to the exact action (its key), is single use, and expires. In memory on purpose: a restart
 * drops pending taps and the session simply asks again. This is a checkpoint against accidents, not a sandbox.
 */
export class ApprovalStore extends EventEmitter {
  constructor({ now = () => Date.now(), pendingTtlMs = 60 * 60 * 1000, approvedTtlMs = 10 * 60 * 1000, keep = 50 } = {}) {
    super();
    this.now = now;
    this.pendingTtlMs = pendingTtlMs;
    this.approvedTtlMs = approvedTtlMs;
    this.keep = keep;
    this.items = new Map();
  }

  #expire() {
    const t = this.now();
    for (const it of this.items.values()) {
      if (it.status === 'pending' && t - it.createdAt > this.pendingTtlMs) this.#set(it, 'expired');
      else if (it.status === 'approved' && t - it.decidedAt > this.approvedTtlMs) this.#set(it, 'expired');
    }
    const done = [...this.items.values()].filter((i) => i.status !== 'pending' && i.status !== 'approved');
    for (const it of done.slice(0, Math.max(0, done.length - this.keep))) this.items.delete(it.id);
  }

  #set(it, status) {
    it.status = status;
    if (status !== 'pending') it.decidedAt = this.now();
    this.emit('change', this.view(it));
  }

  view(it) {
    return { id: it.id, kind: it.kind, credential: it.credential, summary: it.summary, note: it.note, scope: it.scope, project: it.project, status: it.status, createdAt: it.createdAt, decidedAt: it.decidedAt ?? null };
  }

  /** A pending approval for the same exact action is reused, so a session that asks twice raises one tap, not two. */
  request({ key, kind, credential, summary, note = '', scope = null, project = null }) {
    this.#expire();
    for (const it of this.items.values()) if (it.key === key && it.status === 'pending') return it;
    const it = { id: crypto.randomBytes(5).toString('hex'), key, kind, credential, summary, note, scope, project, status: 'pending', createdAt: this.now() };
    this.items.set(it.id, it);
    this.emit('change', this.view(it));
    return it;
  }

  get(id) { this.#expire(); return this.items.get(String(id)) ?? null; }
  list({ pendingOnly = false } = {}) {
    this.#expire();
    return [...this.items.values()].filter((i) => !pendingOnly || i.status === 'pending').map((i) => this.view(i)).reverse();
  }

  approve(id) { const it = this.get(id); if (!it || it.status !== 'pending') return null; this.#set(it, 'approved'); return this.view(it); }
  deny(id) { const it = this.get(id); if (!it || it.status !== 'pending') return null; this.#set(it, 'denied'); return this.view(it); }

  /** Single use: true once, only for an approved item whose key matches. */
  consume(id, key) {
    const it = this.get(id);
    if (!it || it.status !== 'approved' || it.key !== key) return false;
    this.#set(it, 'used');
    return true;
  }

  /** Resolves with the item as soon as it leaves "pending", or still pending after ms. */
  wait(id, ms) {
    const it = this.get(id);
    if (!it || it.status !== 'pending') return Promise.resolve(it);
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.off('change', onChange); resolve(it); };
      const onChange = (v) => { if (v.id === it.id && it.status !== 'pending') done(); };
      const timer = setTimeout(done, ms);
      this.on('change', onChange);
    });
  }
}
