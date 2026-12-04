import { WebDav } from '../lib/webdav.mjs';

// Nextcloud (the Nextcloud add-on). \`creds()\` returns { base, user, pass } and is read on first use, so an app password pasted in
// Settings > Tokens later works after a restart. Folders on the private-data list are for the private (local) model only.
export function createNextcloud({ creds, make = () => new WebDav(creds()) } = {}) {
  let dav; const d = () => (dav ??= make());
  const clean = (p) => {
    const s = String(p ?? '/').replace(/\/+/g, '/');
    if (!s.startsWith('/') || s.length > 512 || /[\u0000-\u001f\u007f]/.test(s) || s.split('/').some((part) => part === '.' || part === '..')) throw new Error('path must be an absolute Nextcloud path without dot segments or control characters');
    return s;
  };
  const cleanFile = (p) => {
    const s = clean(p);
    if (s === '/' || s.endsWith('/')) throw new Error('path must name a file');
    return s;
  };
  return {
    normalizePath: cleanFile,
    async ls(p) { const rows = await d().list(clean(p)); return rows.length ? rows.map((r) => (r.dir ? 'd' : '-') + ' ' + String(r.size).padStart(9) + '  ' + r.modified + '  ' + r.name + (r.dir ? '/' : '')).join('\n') : '(empty)'; },
    async cat(p, { max = 200000 } = {}) {
      const { bytes } = await d().get(cleanFile(p)); const buf = Buffer.from(bytes);
      if (buf.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004') throw new Error('that is a zipped format (docx/xlsx/pptx); read it through the workbench instead');
      if (buf.includes(0)) throw new Error('that looks like a binary file');
      return buf.subarray(0, max).toString('utf8') + (buf.length > max ? '\n[truncated at ' + max + ' of ' + buf.length + ' bytes]' : '');
    },
    async etag(p) { return d().etag(cleanFile(p)); },
    async put(p, content, { ifMatch, create = false } = {}) {
      const path = cleanFile(p);
      const bytes = Buffer.from(String(content), 'utf8');
      if (bytes.length > 200000) throw new Error('text file is over the 200 KB limit');
      const etag = await d().put(path, bytes, { ifMatch, create });
      return { bytes: bytes.length, etag };
    },
  };
}
