// Minimal Nextcloud WebDAV client: GET with etag, conditional PUT, MKCOL, COPY-free (we snapshot locally).
// Credentials are read at start from the existing rclone remote (no second copy of the secret on disk).

export class ConflictError extends Error {
  constructor(path, detail) { super(`remote changed since it was opened: ${path}${detail ? ' (' + detail + ')' : ''}`); this.name = 'ConflictError'; this.path = path; }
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
  /** MOVE or COPY a file or folder; never onto something that is already there. */
  async transfer(method, from, to) {
    const r = await this.req(method, from, { headers: { Destination: this.url(to), Overwrite: 'F', ...(method === 'COPY' ? { Depth: 'infinity' } : {}) } });
    if (r.status === 412) throw new Error(`${to} is already there`);
    if (![201, 204].includes(r.status)) throw new Error(`${method} ${from} -> ${r.status}`);
  }
}
