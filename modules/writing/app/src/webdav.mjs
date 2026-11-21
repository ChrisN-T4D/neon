// Minimal Nextcloud WebDAV client: GET with etag, conditional PUT, MKCOL, COPY-free (we snapshot locally).
// Credentials are read at start from the existing rclone remote (no second copy of the secret on disk).
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

export class ConflictError extends Error {
  constructor(path, detail) { super(`remote changed since it was opened: ${path}${detail ? ' (' + detail + ')' : ''}`); this.name = 'ConflictError'; this.path = path; }
}

export function credentialsFromRclone(remote = 'ncorca') {
  const conf = readFileSync(`${homedir()}/.config/rclone/rclone.conf`, 'utf8');
  const sec = conf.split(/^\[/m).find((s) => s.startsWith(remote + ']'));
  if (!sec) throw new Error(`rclone remote ${remote} not found`);
  const get = (k) => (sec.match(new RegExp(`^${k}\\s*=\\s*(.*)$`, 'm')) || [])[1]?.trim();
  const pass = execFileSync('rclone', ['reveal', get('pass')], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }).trim(); // bounded: this runs on the shell's event loop
  return { base: get('url').replace(/\/$/, ''), user: get('user'), pass };
}

const enc = (p) => p.split('/').filter(Boolean).map(encodeURIComponent).join('/');

export class WebDav {
  constructor({ base, user, pass }) {
    this.base = base;
    this.auth = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
  }
  url(p) { return `${this.base}/${enc(p)}`; }
  async req(method, p, { headers = {}, body } = {}) {
    return fetch(this.url(p), { method, headers: { Authorization: this.auth, ...headers }, body });
  }
  /** -> { bytes: Uint8Array, etag } */
  async get(p) {
    const r = await this.req('GET', p);
    if (!r.ok) throw new Error(`GET ${p} -> ${r.status}`);
    return { bytes: new Uint8Array(await r.arrayBuffer()), etag: r.headers.get('etag') };
  }
  /** Current etag without downloading, or null if missing. */
  async etag(p) {
    const r = await this.req('PROPFIND', p, {
      headers: { Depth: '0', 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>',
    });
    if (r.status === 404) return null;
    if (r.status !== 207) throw new Error(`PROPFIND ${p} -> ${r.status}`);
    const m = (await r.text()).match(/<d:getetag>(.*?)<\/d:getetag>/);
    return m ? m[1].replace(/&quot;/g, '"') : null;
  }
  /** Write only if the remote etag still equals `ifMatch` (or, for new files, does not exist). -> new etag */
  async put(p, bytes, { ifMatch, create = false } = {}) {
    const headers = { 'Content-Type': 'application/octet-stream' };
    if (ifMatch) headers['If-Match'] = ifMatch;
    else if (create) headers['If-None-Match'] = '*';
    const r = await this.req('PUT', p, { headers, body: bytes });
    if (r.status === 412) throw new ConflictError(p, 'precondition failed');
    if (!r.ok) throw new Error(`PUT ${p} -> ${r.status}`);
    return r.headers.get('etag') || (await this.etag(p));
  }
  /** Immediate children of a folder: [{ name, dir, size, modified }] */
  async list(p) {
    const r = await this.req('PROPFIND', p, {
      headers: { Depth: '1', 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>',
    });
    if (r.status !== 207) throw new Error(`PROPFIND ${p} -> ${r.status}`);
    const xml = await r.text();
    const out = [];
    for (const m of xml.split('<d:response>').slice(1)) {
      const href = decodeURIComponent((m.match(/<d:href>(.*?)<\/d:href>/) || [])[1] || '').replace(/\/$/, '');
      const name = href.split('/').pop();
      if (!name || href.endsWith('/' + p.split('/').filter(Boolean).pop()) && out.length === 0 && m === xml.split('<d:response>')[1]) continue;
      out.push({ name, dir: /<d:collection\s*\/>/.test(m), size: Number((m.match(/<d:getcontentlength>(\d+)/) || [])[1] || 0), modified: (m.match(/<d:getlastmodified>(.*?)</) || [])[1] || '' });
    }
    return out;
  }
  async mkcolp(dir) {
    const parts = dir.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur += '/' + part;
      const r = await this.req('MKCOL', cur);
      if (![201, 405].includes(r.status)) throw new Error(`MKCOL ${cur} -> ${r.status}`);
    }
  }
  async delete(p) { const r = await this.req('DELETE', p); if (![204, 404].includes(r.status)) throw new Error(`DELETE ${p} -> ${r.status}`); }
}
