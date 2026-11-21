// Uploads made in the workbench chat, and the deterministic hand-off to Zotero when the chat ends.
// No model is involved in the hand-off: same steps, same order, every time, with a ledger so nothing is lost or duplicated.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { pdfText, findDoi } from './pdftext.mjs';
import { Zotero, zoteroConfig, crossrefItem, sha } from './zotero.mjs';
import { storeFile, keyFromHash, md5 } from './zotero-webdav.mjs';
import { audit } from './session.mjs';

const DATA = () => process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`;
const LEDGER = () => `${DATA()}/uploads/ledger.json`;
const FILES = () => `${DATA()}/uploads/files`;
const load = () => (existsSync(LEDGER()) ? JSON.parse(readFileSync(LEDGER(), 'utf8')) : {});
const save = (l) => { mkdirSync(`${DATA()}/uploads`, { recursive: true }); writeFileSync(LEDGER(), JSON.stringify(l, null, 1)); };
export const listUploads = (doc) => Object.values(load()).filter((u) => !doc || u.doc === doc).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
export function setField(id, patch) { const l = load(); if (l[id]) { Object.assign(l[id], patch); save(l); } }
export const getUpload = (id) => load()[id] || null;
export const fileBytes = (id) => new Uint8Array(readFileSync(`${FILES()}/${id}.pdf`));

export const safeName = (n) => { const s = String(n).replace(/[^\w.\- ()\[\]]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'upload'; return /\.pdf$/i.test(s) ? s : `${s}.pdf`; };

/** Accepts only real PDFs; the sha256 is the identity, so the same file uploaded twice is one upload. */
export function saveUpload(bytes, name, doc) {
  const buf = Buffer.from(bytes);
  if (buf.slice(0, 5).toString('latin1') !== '%PDF-') throw Object.assign(new Error('not a PDF'), { status: 415 });
  if (buf.length > 80 * 1024 * 1024) throw Object.assign(new Error('file too large (80 MB limit)'), { status: 413 });
  const id = sha(buf).slice(0, 24);
  const led = load();
  if (led[id]) return { ...led[id], duplicate: true };
  mkdirSync(FILES(), { recursive: true });
  writeFileSync(`${FILES()}/${id}.pdf`, buf);
  led[id] = { id, name: safeName(name), size: buf.length, doc, receivedAt: new Date().toISOString(), status: 'pending', attempts: 0 };
  save(led);
  audit({ event: 'upload', path: doc, name: led[id].name, id, size: buf.length });
  return led[id];
}

/**
 * The end-of-chat step. For every upload that is pending, dry_run or failed:
 *  1. read the DOI from the PDF text  2. skip if Zotero already has that DOI  3. metadata from Crossref (or a clearly
 *  tagged placeholder if there is no DOI)  4. create the item in the collection  5. attach the PDF  6. read it back.
 * Each step's outcome is written to the ledger. Re-running is safe (write tokens are derived from the file hash).
 */
export async function ingestPending({ doc, cfg = zoteroConfig(), fetchImpl = fetch, dav = null, webdavDir = process.env.ZOTERO_WEBDAV_DIR || 'zotero', emit = () => {} } = {}) {
  const z = new Zotero({ key: cfg.key, library: cfg.library, base: cfg.base, fetchImpl });
  const led = load();
  const todo = Object.values(led).filter((u) => (!doc || u.doc === doc) && ['pending', 'dry_run', 'failed'].includes(u.status));
  const results = [];
  let collection = null;
  for (const u of todo) {
    const step = (s) => { u.step = s; };
    try {
      u.attempts = (u.attempts || 0) + 1; delete u.error;
      const bytes = fileBytes(u.id);
      step('read');
      const { text, info } = await pdfText(bytes, { maxPages: 3 });
      u.doi = findDoi(text) || null;
      step('metadata');
      let item = u.doi ? await crossrefItem(u.doi, fetchImpl) : null;
      u.metadata = item ? 'crossref' : 'placeholder';
      if (!item) item = { itemType: 'document', title: (info.Title || '').trim() || u.name.replace(/\.pdf$/i, ''), creators: [], DOI: u.doi || '', abstractNote: 'Added from a workbench chat without a DOI; metadata needs completing.' };
      item.tags = [{ tag: 'workbench-upload' }, ...(u.metadata === 'placeholder' ? [{ tag: 'needs-metadata' }] : [])];
      item.extra = `Uploaded via workbench chat ${u.receivedAt.slice(0, 10)}; file ${u.name}; sha ${u.id}`;
      u.planned = { itemType: item.itemType, title: item.title, doi: item.DOI || null };
      if (!z.live) { u.status = 'dry_run'; u.step = 'planned'; results.push({ id: u.id, name: u.name, status: 'dry_run', planned: u.planned }); continue; }
      step('duplicate-check');
      // an item we created ourselves on an earlier, half-finished attempt is not a duplicate: finish it instead
      const dup = !u.zoteroKey && u.doi ? await z.findByDoi(u.doi) : null;
      if (dup) { u.status = 'exists'; u.zoteroKey = dup.key; u.step = 'done'; results.push({ id: u.id, name: u.name, status: 'exists', zoteroKey: dup.key }); continue; }
      step('collection');
      collection ||= await z.ensureCollection(cfg.collectionName);
      item.collections = [collection];
      step('create-item');
      const parent = u.zoteroKey || await z.createItem(item, sha(`item:${u.id}`).slice(0, 32));
      u.zoteroKey = parent;
      // The PDF goes to WebDAV storage (not Zotero's 300 MB), then the attachment item is created pointing at it.
      if (!dav) throw new Error('no WebDAV storage configured');
      const attKey = keyFromHash(u.id); const hash = md5(bytes); const mtime = new Date(u.receivedAt).getTime();
      step('store-file');
      await storeFile(dav, webdavDir, attKey, u.name, bytes, mtime);
      step('create-attachment');
      if (!(await z.verify(parent, hash))) await z.createAttachment({ parent, key: attKey, name: u.name, md5: hash, mtime }, sha(`att:${u.id}`).slice(0, 32));
      u.attachmentKey = attKey;
      step('verify');
      if (!(await z.verify(parent, hash))) throw new Error('read-back found no PDF attachment with the right md5');
      u.status = 'added'; u.step = 'done'; u.addedAt = new Date().toISOString();
      results.push({ id: u.id, name: u.name, status: 'added', zoteroKey: parent, title: item.title });
    } catch (e) {
      u.status = 'failed'; u.error = `${u.step || ''}: ${String(e.message).slice(0, 240)}`;
      results.push({ id: u.id, name: u.name, status: 'failed', error: u.error });
    }
    save(led);
    emit(results.at(-1));
  }
  save(led);
  audit({ event: 'ingest', path: doc, results: results.map((r) => `${r.name}:${r.status}`) });
  return { live: z.live, collection: cfg.collectionName, library: cfg.library, results };
}
