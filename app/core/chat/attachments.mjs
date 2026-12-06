import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { join } from 'node:path';
import { docxText } from '../../memory/extract.mjs';
import { buildAttachmentIndex, searchAttachmentIndex } from './attachment-index.mjs';

// Files and images attached to the Neon chat. They live under the shell's data directory (never in the repo), one folder per session:
//   <dir>/uploads/<session>/<id>.<ext> plus <id>.json (name, type, size, whether it is private: the `student` field).
// Any engine may be given an upload unless the user keeps it private (the label on its chip) or shares it in a private turn. Nothing is guessed
// from the file's name or type.
// Nothing here copies file contents anywhere else (no memory, no vault, no Zotero): this store is the only place the bytes live.
export const LIMITS = { image: 5 * 1024 * 1024, pdf: 20 * 1024 * 1024, docx: 20 * 1024 * 1024, text: 1024 * 1024, perMessage: 6, perSession: 200 };
export const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'log', 'yaml', 'yml', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'ts', 'py', 'sh', 'sql', 'tex', 'bib', 'ini', 'toml', 'r', 'rmd', 'sps', 'syntax']);
const IMAGE = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf', [DOCX_MIME]: 'docx', 'text/plain': 'txt' };
const mb = (n) => `${Math.round(n / 1048576)} MB`;
const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[a-f0-9]{24}$/;

// What the bytes really are, whatever the file name or browser says. Returns { kind, mime } or null.
export function sniff(buf, name = '') {
  const b = Buffer.from(buf.subarray(0, 16));
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', mime: IMAGE.png };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: 'image', mime: IMAGE.jpeg };
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return { kind: 'image', mime: IMAGE.gif };
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { kind: 'image', mime: IMAGE.webp };
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return { kind: 'pdf', mime: 'application/pdf' };
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  if (ext === 'docx' && b.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004') {
    try {
      // DOCX is a ZIP package; validate its Word document and use the bounded reader
      // so a renamed ZIP or a decompression bomb never becomes an accepted document.
      docxText(buf);
      return { kind: 'docx', mime: DOCX_MIME };
    } catch { return null; }
  }
  if (ext && TEXT_EXT.has(ext) && !buf.includes(0)) { try { new TextDecoder('utf-8', { fatal: true }).decode(buf); return { kind: 'text', mime: 'text/plain' }; } catch { return null; } }
  return null;
}

export const safeName = (n) => String(n ?? '').replace(/[\\/]/g, '_').replace(/[^\w.\- ()\[\]]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';

// The part of a stored upload that goes to the screen and into the event stream: never any bytes.
export const publicView = (m) => ({ id: m.id, name: m.name, mime: m.mime, kind: m.kind, size: m.size, student: m.student !== false, ...(m.decided ? { decided: true } : {}) });

export class AttachmentStore {
  constructor({ dir, now = Date.now, ocr = null }) { this.root = join(dir, 'uploads'); this.now = now; this.ocr = ocr; this.indexes = new Map(); }
  setOcr(ocr) { this.ocr = ocr; }
  #dir(session) { if (!/^[A-Za-z0-9_-]{1,40}$/.test(session)) throw fail(400, 'bad session'); return join(this.root, session); }
  #meta(id) { // an id is only ever 24 hex characters, so it cannot name a path outside the store
    if (!ID.test(String(id))) return null;
    if (!existsSync(this.root)) return null;
    for (const s of readdirSync(this.root)) { const f = join(this.root, s, `${id}.json`); if (existsSync(f)) { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } } }
    return null;
  }
  #write(m) { writeFileSync(join(this.#dir(m.session), `${m.id}.json`), JSON.stringify(m), { mode: 0o600 }); }

  // Validates and stores one upload. Throws an Error with .status (413 too big, 415 unsupported type, 429 too many) and a message fit to show the user.
  save({ bytes, name, session = 'main', user = 'owner' }) {
    const buf = Buffer.from(bytes);
    if (!buf.length) throw fail(400, 'That file is empty.');
    name = safeName(name);
    const t = sniff(buf, name);
    if (!t) throw fail(415, `"${name}" is not a type Neon can read. Attach a PNG, JPEG, GIF or WebP image, a PDF, a Word document (.docx), or a plain-text file (txt, md, csv, json, …).`);
    if (buf.length > LIMITS[t.kind]) throw fail(413, `"${name}" is ${mb(buf.length)}, over the ${mb(LIMITS[t.kind])} limit for ${t.kind === 'image' ? 'images' : t.kind === 'pdf' ? 'PDFs' : t.kind === 'docx' ? 'Word documents' : 'text files'}.`);
    const d = this.#dir(session); mkdirSync(d, { recursive: true, mode: 0o700 });
    if (readdirSync(d).filter((f) => f.endsWith('.json')).length >= LIMITS.perSession) throw fail(429, `This chat is holding ${LIMITS.perSession} uploads, the most it keeps. Uploads are deleted 14 days after they were added; remove one you have not sent, or wait for the oldest to expire.`);
    const id = randomBytes(12).toString('hex'), file = `${id}.${EXT[t.mime]}`;
    writeFileSync(join(d, file), buf, { mode: 0o600 });
    const m = { id, session, user, name, mime: t.mime, kind: t.kind, size: buf.length, file, sha256: createHash('sha256').update(buf).digest('hex'), student: false, at: new Date(this.now()).toISOString(), sent: false };
    this.#write(m);
    return publicView(m);
  }
  get(id) { return this.#meta(id); }
  path(m) { return join(this.#dir(m.session), m.file); }
  read(m) { return readFileSync(this.path(m)); }
  async search(id, session, query) {
    const m = this.get(id);
    if (!m || m.session !== session) throw fail(404, 'That attachment is not available in this chat.');
    if (!['pdf', 'docx'].includes(m.kind)) throw fail(400, 'Search is available for PDF and Word (.docx) attachments.');
    const q = String(query ?? '').trim().slice(0, 300);
    if (!q) throw fail(400, 'Enter a search phrase.');
    let index = this.indexes.get(id);
    if (!index) {
      index = buildAttachmentIndex(m, this.read(m), this.ocr);
      this.indexes.set(id, index);
      while (this.indexes.size > 20) this.indexes.delete(this.indexes.keys().next().value);
    }
    try { index = await index; } catch (e) { this.indexes.delete(id); throw fail(422, e.message); }
    this.indexes.delete(id); this.indexes.set(id, index); // LRU; the index is memory-only and rebuilt after a restart
    const matches = searchAttachmentIndex(index, q);
    return { file: m.name, query: q, matches: matches.map((x) => ({ location: x.location, text: x.text, score: Number(x.score.toFixed(3)) })), ...(index.note ? { note: index.note } : {}) };
  }
  // The user's own call about one file (the label on its chip). Anything but an explicit false keeps it private.
  mark(id, { student }) { const m = this.#meta(id); if (!m) throw fail(404, 'That upload is gone.'); m.student = student !== false; m.decided = true; this.#write(m); return publicView(m); } // decided: the user said, so hold() leaves it alone
  // A file that went into a private turn stays private afterwards, unless the user marked it open themselves. Takes and returns a stored record.
  hold(m) { if (m.student !== true && !(m.decided && m.student === false)) { m.student = true; this.#write(m); } return m; }
  markSent(ids) { for (const id of ids) { const m = this.#meta(id); if (m && !m.sent) { m.sent = true; this.#write(m); } } }
  // Removes a file that was attached but never sent (the chip's ×).
  discard(id) { const m = this.#meta(id); if (!m) return false; if (m.sent) throw fail(409, 'That file is already part of the conversation.'); rmSync(this.path(m), { force: true }); rmSync(join(this.#dir(m.session), `${m.id}.json`), { force: true }); this.indexes.delete(id); return true; }
  // Looks up the ids on a message. Every one must exist in this session.
  resolve(ids, session = 'main') {
    if (!Array.isArray(ids)) return [];
    if (ids.length > LIMITS.perMessage) throw fail(413, `At most ${LIMITS.perMessage} files per message.`);
    return [...new Set(ids.map(String))].map((id) => { const m = this.#meta(id); if (!m || m.session !== session) throw fail(400, 'One of the attached files is gone. Remove it and attach it again.'); return m; });
  }
  // Uploads may hold anything, student records included: delete them after a while (default 14 days). Returns how many went.
  sweep(days = 14) {
    let n = 0; if (!existsSync(this.root)) return 0;
    for (const s of readdirSync(this.root)) {
      const d = join(this.root, s);
      for (const f of readdirSync(d).filter((x) => x.endsWith('.json'))) {
        let m; try { m = JSON.parse(readFileSync(join(d, f), 'utf8')); } catch { continue; }
        if (this.now() - Date.parse(m.at) > days * 86400e3) { rmSync(join(d, m.file), { force: true }); rmSync(join(d, f), { force: true }); this.indexes.delete(m.id); n++; }
      }
    }
    return n;
  }
}

// The text a model without eyes or file access can be given: text as is, a PDF through pdf.js, or Word through the bounded DOCX reader.
// Returns { text, truncated, pages? } or null when there is nothing to read (a scanned PDF has no text layer).
export async function extractText(store, m, { maxChars = 120000 } = {}) {
  let text, pages;
  if (m.kind === 'text') text = store.read(m).toString('utf8');
  else if (m.kind === 'pdf') {
    try { const { pdfText } = await import('../lib/pdftext.mjs'); const r = await pdfText(store.read(m), { maxPages: 40 }); text = r.text.replace(/\f/g, '\n\n'); pages = r.pages; } catch { return null; }
  } else if (m.kind === 'docx') {
    try { text = docxText(store.read(m)); } catch { return null; }
  } else return null;
  text = text.trim(); if (!text) return null;
  return { text: text.length > maxChars ? text.slice(0, maxChars) : text, truncated: text.length > maxChars, ...(pages ? { pages } : {}) };
}

// What each engine can do with an upload (see RUNNER_INFO.attach in runners.mjs).
//   native: Claude takes images and PDFs as content blocks and a text file inline.  path: Codex is shown images and finds the other files at a read-only path.
//   text:   the private local model model is sent the text of text files and PDFs; it cannot see images.
export const IMAGE_NOTE = 'This engine cannot see images, so it did not receive this one.';
