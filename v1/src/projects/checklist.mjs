import path from 'node:path';
import { DATA_DIR, ensureDir, readJson, writeJsonAtomic } from '../config.mjs';

export class ChecklistStore {
  constructor({ dataDir = DATA_DIR } = {}) {
    this.dir = ensureDir(path.join(dataDir, 'checklists'));
  }

  #file(projectId) {
    const safe = String(projectId).replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.dir, `${safe}.json`);
  }

  list(projectId) {
    return readJson(this.#file(projectId), { items: [] }).items;
  }

  add(projectId, text) {
    const items = this.list(projectId);
    const item = {
      id: `chk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      text: String(text || '').trim(),
      done: false,
      createdAt: new Date().toISOString(),
    };
    if (!item.text) throw new Error('Checklist item text is required');
    items.push(item);
    writeJsonAtomic(this.#file(projectId), { items });
    return item;
  }

  toggle(projectId, itemId, done = null) {
    const items = this.list(projectId);
    const item = items.find((i) => i.id === itemId);
    if (!item) throw new Error(`Checklist item not found: ${itemId}`);
    item.done = typeof done === 'boolean' ? done : !item.done;
    writeJsonAtomic(this.#file(projectId), { items });
    return item;
  }

  edit(projectId, itemId, text) {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('Checklist item text is required');
    const items = this.list(projectId);
    const item = items.find((i) => i.id === itemId);
    if (!item) throw new Error(`Checklist item not found: ${itemId}`);
    item.text = clean;
    writeJsonAtomic(this.#file(projectId), { items });
    return item;
  }

  remove(projectId, itemId) {
    const items = this.list(projectId).filter((i) => i.id !== itemId);
    writeJsonAtomic(this.#file(projectId), { items });
    return items;
  }

  formatForPrompt(projectId) {
    const items = this.list(projectId);
    if (!items.length) return '';
    return items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n');
  }
}
