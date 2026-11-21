// A document session: open a .docx from Nextcloud into the free eigenpal automation host, run operation
// batches as a named author, and commit back ONLY if the remote file is unchanged since it was opened.
// Every commit first snapshots the bytes that were opened (the pre-pass state) and appends an audit record.
import { createServerAutomationHost } from '@docx-editor.dev/core/automation';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { ConflictError } from './webdav.mjs';

const DATA = process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const slug = (p) => p.replace(/^\/+/, '').replace(/[^A-Za-z0-9._-]+/g, '_');

// One writer per path inside this process. (Across processes the etag check is the guard.)
const locks = new Map();
export function withPathLock(path, fn) {
  const prev = locks.get(path) ?? Promise.resolve();
  const next = prev.then(fn);
  locks.set(path, next.catch(() => {}));
  return next;
}

export function audit(rec) {
  mkdirSync(DATA, { recursive: true });
  appendFileSync(`${DATA}/audit.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n');
}

export class DocSession {
  constructor(dav, path, author, model) { this.dav = dav; this.path = path; this.author = author; this.model = model; }

  static async open(dav, path, { author = 'Assistant', model = null } = {}) {
    const s = new DocSession(dav, path, author, model);
    const { bytes, etag } = await dav.get(path);
    s.openedBytes = bytes; s.openedEtag = etag;
    const o = createServerAutomationHost(bytes);
    if (!o.ok) throw new Error('docx rejected: ' + JSON.stringify(o).slice(0, 300));
    s.host = o.host; s.ops = 0; s.dirty = false;
    audit({ event: 'open', path, author, model, etag, sha: sha(bytes) });
    return s;
  }

  /** Run a batch. Throws on any failed operation (nothing from a failed batch is committed by the host). */
  run(operations) {
    const r = this.host.execute({ operations });
    if (!r.ok) throw new Error('batch refused: ' + JSON.stringify(r.results.filter((x) => x.status !== 'ok')).slice(0, 600));
    this.ops += operations.length;
    if (operations.some((o) => /^(insert|propose|replace|reply|delete|set|update|accept|reject)/.test(o.op))) this.dirty = true;
    return r.results.map((x) => x.value);
  }

  /** Snapshot pre-pass state, then conditional PUT. Refuses (ConflictError) if the file changed underneath. */
  async commit({ reason = '' } = {}) {
    return withPathLock(this.path, async () => {
      if (!this.dirty) { audit({ event: 'commit-skip', path: this.path, author: this.author, reason: 'no changes' }); return { committed: false }; }
      const now = await this.dav.etag(this.path);
      if (now !== this.openedEtag) {
        audit({ event: 'commit-refused', path: this.path, author: this.author, openedEtag: this.openedEtag, nowEtag: now });
        throw new ConflictError(this.path, `etag ${this.openedEtag} -> ${now}`);
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const cpDir = `${DATA}/checkpoints/${slug(this.path)}`;
      mkdirSync(cpDir, { recursive: true });
      const cpFile = `${cpDir}/${stamp}.docx`;
      writeFileSync(cpFile, this.openedBytes);
      const saved = this.host.save();
      if (!saved.ok) throw new Error('save failed: ' + JSON.stringify(saved).slice(0, 300));
      const etag = await this.dav.put(this.path, saved.bytes, { ifMatch: this.openedEtag });
      audit({ event: 'commit', path: this.path, author: this.author, model: this.model, reason, ops: this.ops, checkpoint: cpFile, before: sha(this.openedBytes), after: sha(saved.bytes), etag });
      this.openedEtag = etag; this.openedBytes = saved.bytes; this.dirty = false;
      return { committed: true, etag, checkpoint: cpFile };
    });
  }
}

/** Put a checkpoint back as the live file (human-initiated undo of a pass). Still etag-guarded. */
export async function restoreCheckpoint(dav, path, checkpointFile, { by = 'human' } = {}) {
  const { readFileSync } = await import('node:fs');
  return withPathLock(path, async () => {
    const etag = await dav.etag(path);
    const etagNew = await dav.put(path, new Uint8Array(readFileSync(checkpointFile)), { ifMatch: etag });
    audit({ event: 'restore', path, by, checkpoint: checkpointFile, etag: etagNew });
    return etagNew;
  });
}

/** Where an error came from (our own file:line and function) - safe to log for student papers because it contains no document text. */
export const errWhere = (e) => { const f = String((e && e.stack) || '').split('\n').slice(1).find((l) => l.includes('assistant-workbench/src/')) || ''; const m = /at (?:(\S+) \()?.*assistant-workbench\/(src\/[^:)]+:\d+)/.exec(f); return m ? `${m[2]}${m[1] ? ' ' + m[1] : ''}` : ''; };
