import { WebDav } from '../lib/webdav.mjs';
import { pdfText } from '../lib/pdftext.mjs';

// Nextcloud (the Nextcloud add-on). `creds()` returns { base, user, pass } and is read on first use, so an app password pasted in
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
    entries: (p) => d().list(clean(p)), // [{ name, dir, size, modified }] (the research lane walks a folder with this)
    bytes: async (p) => (await d().get(clean(p))).bytes,
    async ls(p) { const rows = await d().list(clean(p)); return rows.length ? rows.map((r) => `${r.dir ? 'd' : '-'} ${String(r.size).padStart(9)}  ${r.modified}  ${r.name}${r.dir ? '/' : ''}`).join('\n') : '(empty)'; },
    // A PDF is read as text, a page range at a time (from, count up to 30): a textbook's contents page, then the chapters it points to.
    async cat(p, { max = 200000, from = 1, count = 20 } = {}) {
      const { bytes } = await d().get(cleanFile(p)); const buf = Buffer.from(bytes);
      if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
        const n = Math.max(1, Math.min(30, Math.floor(count) || 20)), r = await pdfText(buf, { from, maxPages: n });
        const first = Math.max(1, Math.min(r.pages, Math.floor(from) || 1)), last = Math.min(r.pages, first + n - 1);
        return `[PDF, ${r.pages} pages; pages ${first}-${last} below${last < r.pages ? `; read more with from: ${last + 1}` : ''}]\n${r.text.slice(0, max)}`;
      }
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
