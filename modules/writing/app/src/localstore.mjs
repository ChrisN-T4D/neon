// Documents in a local folder (the default storage in Neon's Docker install: ~/workspace), with the same interface as webdav.mjs:
// get / etag / put (If-Match, create) / list / mkcolp / delete. Paths are relative to the root ("Documents/paper.docx"); ".." is refused.
// The etag is size + modification time, so a document changed on disk (by you, in another editor) is a conflict, never overwritten.
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join, dirname, normalize, sep } from 'node:path';
import { ConflictError } from './webdav.mjs';

export class LocalStore {
  constructor({ root }) { this.root = normalize(root).replace(/[\\/]+$/, ''); }
  file(p) {
    const rel = String(p ?? '').replace(/^[\\/]+/, '');
    if (rel.split(/[\\/]/).includes('..')) throw new Error(`refused path ${p}`);
    const f = normalize(join(this.root, rel));
    if (f !== this.root && !f.startsWith(this.root + sep)) throw new Error(`refused path ${p}`);
    return f;
  }
  tag(st) { return `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`; }
  /** -> { bytes: Uint8Array, etag } */
  async get(p) {
    const f = this.file(p); if (!existsSync(f) || !statSync(f).isFile()) throw new Error(`GET ${p} -> 404`);
    return { bytes: new Uint8Array(readFileSync(f)), etag: this.tag(statSync(f)) };
  }
  async etag(p) { const f = this.file(p); return existsSync(f) ? this.tag(statSync(f)) : null; }
  /** Write only if the file's etag still equals `ifMatch` (or, with create, if it does not exist). -> new etag */
  async put(p, bytes, { ifMatch, create = false } = {}) {
    const f = this.file(p), now = existsSync(f) ? this.tag(statSync(f)) : null;
    if (ifMatch && now !== ifMatch) throw new ConflictError(p, 'precondition failed');
    if (!ifMatch && create && now) throw new ConflictError(p, 'already exists');
    mkdirSync(dirname(f), { recursive: true });
    const tmp = `${f}.wb-tmp-${process.pid}`; writeFileSync(tmp, bytes); renameSync(tmp, f);
    return this.tag(statSync(f));
  }
  /** Immediate children of a folder: [{ name, dir, size, modified }] */
  async list(p) {
    const d = this.file(p); if (!existsSync(d)) throw new Error(`PROPFIND ${p} -> 404`);
    return readdirSync(d, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && !e.name.includes('.wb-tmp-')).map((e) => {
      let st = null; try { st = statSync(join(d, e.name)); } catch {}
      return { name: e.name, dir: e.isDirectory(), size: st && !e.isDirectory() ? st.size : 0, modified: st ? new Date(st.mtimeMs).toUTCString() : '' };
    });
  }
  async mkcolp(dir) { mkdirSync(this.file(dir), { recursive: true }); }
  async delete(p) { rmSync(this.file(p), { force: true }); }
}
