// Zotero Web API (write) + Crossref lookup. Everything is injectable (fetch, key) so it can be tested against a mock server.
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';

const API = 'https://api.zotero.org';
export function zoteroConfig() {
  const f = `${homedir()}/.config/assistant-workbench/zotero.env`;
  const env = {};
  if (existsSync(f)) for (const l of readFileSync(f, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
  return { key: env.ZOTERO_API_KEY || null, library: env.ZOTERO_LIBRARY || 'users/7102483', collectionName: env.ZOTERO_COLLECTION || 'Workbench uploads', base: env.ZOTERO_API_BASE || API };
}

export class Zotero {
  constructor({ key, library, base = API, fetchImpl = fetch } = {}) { this.key = key; this.library = library; this.base = base; this.f = fetchImpl; }
  get live() { return !!this.key; }
  async req(method, path, { headers = {}, body, ok = [200, 201, 204] } = {}) {
    const r = await this.f(`${this.base}/${this.library}${path}`, { method, headers: { 'Zotero-API-Key': this.key, 'Zotero-API-Version': '3', ...headers }, body });
    if (!ok.includes(r.status)) throw new Error(`Zotero ${method} ${path} -> ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r;
  }
  async findByDoi(doi) {
    const r = await this.req('GET', `/items?q=${encodeURIComponent(doi)}&qmode=everything&itemType=-attachment&limit=10`);
    const items = await r.json();
    return items.find((i) => (i.data?.DOI || '').toLowerCase() === doi.toLowerCase()) || null;
  }
  async ensureCollection(name) {
    const r = await this.req('GET', `/collections?limit=100`);
    const hit = (await r.json()).find((c) => c.data?.name === name);
    if (hit) return hit.key;
    const w = await this.req('POST', '/collections', { headers: { 'Content-Type': 'application/json', 'Zotero-Write-Token': sha(`collection:${name}`).slice(0, 32) }, body: JSON.stringify([{ name }]) });
    const j = await w.json(); const k = j.successful?.['0']?.key; if (!k) throw new Error('could not create collection: ' + JSON.stringify(j).slice(0, 200));
    return k;
  }
  /** idempotent per token: the same upload retried never creates a second item */
  async createItem(item, token) {
    const r = await this.req('POST', '/items', { headers: { 'Content-Type': 'application/json', 'Zotero-Write-Token': token }, body: JSON.stringify([item]), ok: [200] });
    const j = await r.json(); const k = j.successful?.['0']?.key; if (!k) throw new Error('create failed: ' + JSON.stringify(j.failed || j).slice(0, 300));
    return k;
  }
  /** Attachment metadata only. The file itself goes to WebDAV storage, never to Zotero's own storage (quota). */
  async createAttachment({ parent, key, name, md5, mtime }, token) {
    // version 0 = "new item": Zotero refuses a client-chosen key without it (HTTP 428)
    return this.createItem({ key, version: 0, itemType: 'attachment', linkMode: 'imported_file', parentItem: parent, title: name, contentType: 'application/pdf', filename: name, md5, mtime, tags: [{ tag: 'workbench-upload' }] }, token);
  }
  /** Read back: the parent has a PDF attachment whose md5 is the file's md5. */
  async verify(parentKey, md5) {
    const kids = await (await this.req('GET', `/items/${parentKey}/children`)).json();
    return kids.some((k) => k.data?.itemType === 'attachment' && k.data?.contentType === 'application/pdf' && (!md5 || k.data?.md5 === md5));
  }
}
export const sha = (s) => createHash('sha256').update(s).digest('hex');

/** DOI -> Zotero item fields via Crossref. null if Crossref does not know it. */
export async function crossrefItem(doi, fetchImpl = fetch) {
  const r = await fetchImpl(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, { headers: { 'User-Agent': 'assistant-workbench/0.1' } });
  if (r.status !== 200) return null;
  const m = (await r.json()).message;
  const typeMap = { 'journal-article': 'journalArticle', 'proceedings-article': 'conferencePaper', 'book-chapter': 'bookSection', book: 'book', 'posted-content': 'preprint' };
  const itemType = typeMap[m.type] || 'document';
  const date = (m.issued?.['date-parts']?.[0] || []).join('-');
  const item = { itemType, title: (m.title || [''])[0], creators: (m.author || []).map((a) => ({ creatorType: 'author', firstName: a.given || '', lastName: a.family || a.name || '' })), DOI: m.DOI, url: m.URL, date };
  if (itemType === 'journalArticle') Object.assign(item, { publicationTitle: (m['container-title'] || [''])[0], volume: m.volume || '', issue: m.issue || '', pages: m.page || '' });
  return item;
}
