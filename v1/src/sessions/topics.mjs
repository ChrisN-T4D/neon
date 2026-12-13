import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR, readJson, writeJsonAtomic } from '../config.mjs';

const invalid = (message) => Object.assign(new Error(message), { status: 400 });
const missing = (message) => Object.assign(new Error(message), { status: 404 });
const conflict = (message) => Object.assign(new Error(message), { status: 409 });
const cleanName = (value) => {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 60) throw invalid('Category name must be 1–60 characters.');
  return name;
};
const cleanTitle = (value) => {
  const title = String(value || '').trim().replace(/\s+/g, ' ');
  if (!title || title.length > 72) throw invalid('Conversation title must be 1–72 characters.');
  return title;
};

export class TopicStore {
  constructor({ dataDir = DATA_DIR } = {}) {
    this.file = path.join(dataDir, 'chat-topics.json');
    const saved = readJson(this.file, { categories: [], conversations: [] });
    this.categories = Array.isArray(saved.categories) ? saved.categories : [];
    this.conversations = Array.isArray(saved.conversations) ? saved.conversations : [];
  }

  #save() {
    writeJsonAtomic(this.file, { categories: this.categories, conversations: this.conversations });
  }

  list() {
    return {
      categories: [{ id: 'general', name: 'General' }, ...this.categories],
      conversations: [
        { id: 'main', categoryId: 'general', title: 'Original chat', legacy: true },
        ...this.conversations,
      ],
    };
  }

  category(id) {
    return id === 'general' ? { id: 'general', name: 'General' } : this.categories.find((c) => c.id === id) || null;
  }

  hasConversation(id) {
    return id === 'main' || this.conversations.some((c) => c.id === id);
  }

  conversation(id) {
    if (id === 'main') return this.list().conversations[0];
    const conversation = this.conversations.find((c) => c.id === id);
    if (!conversation) throw missing('Unknown Chat conversation.');
    return conversation;
  }

  createCategory(name) {
    const clean = cleanName(name);
    const existing = this.list().categories.find((c) => c.name.toLowerCase() === clean.toLowerCase());
    if (existing) return existing;
    const category = { id: `cat-${randomUUID()}`, name: clean };
    this.categories.push(category);
    this.#save();
    return category;
  }

  renameCategory(id, name) {
    if (id === 'general') throw invalid('General cannot be renamed.');
    const category = this.categories.find((c) => c.id === id);
    if (!category) throw missing('Unknown topic category.');
    const clean = cleanName(name);
    const dup = this.list().categories.find((c) => c.id !== id && c.name.toLowerCase() === clean.toLowerCase());
    if (dup) throw conflict(`A category named "${dup.name}" already exists.`);
    category.name = clean;
    this.#save();
    return category;
  }

  deleteCategory(id) {
    if (id === 'general') throw invalid('General cannot be removed.');
    const idx = this.categories.findIndex((c) => c.id === id);
    if (idx < 0) throw missing('Unknown topic category.');
    const [removed] = this.categories.splice(idx, 1);
    // Conversations are never deleted when a category is removed; they move back to General.
    let moved = 0;
    for (const c of this.conversations) {
      if (c.categoryId === id) {
        c.categoryId = 'general';
        moved += 1;
      }
    }
    this.#save();
    return { removed, moved };
  }

  createConversation(categoryId = 'general') {
    if (!this.category(categoryId)) throw invalid('Choose an existing category.');
    const conversation = {
      id: `chat-${randomUUID()}`,
      categoryId,
      title: 'New chat',
      createdAt: new Date().toISOString(),
    };
    this.conversations.push(conversation);
    this.#save();
    return conversation;
  }

  renameConversation(id, title) {
    if (id === 'main') throw invalid('The original chat keeps its name.');
    const conversation = this.conversation(id);
    conversation.title = cleanTitle(title);
    this.#save();
    return conversation;
  }

  setCategory(id, categoryId) {
    if (!this.category(categoryId)) throw invalid('Choose an existing category.');
    if (id === 'main') throw invalid('The original chat stays in General.');
    const conversation = this.conversation(id);
    conversation.categoryId = categoryId;
    this.#save();
    return conversation;
  }

  titleFromFirstMessage(id, text) {
    if (id === 'main') return;
    const conversation = this.conversation(id);
    if (conversation.title !== 'New chat') return;
    conversation.title = String(text || '').trim().replace(/\s+/g, ' ').slice(0, 72) || 'New chat';
    this.#save();
  }
}

/** Local-only, advisory classification. The caller must confirm before changing metadata. */
export async function suggestTopic(text, categories, localModel = {}) {
  const input = String(text || '').trim().slice(0, 1200);
  if (!input) throw invalid('A message is needed for a category suggestion.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const baseUrl = (localModel.baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/$/, '');
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Deep-Job': 'Neon chat topic' },
      body: JSON.stringify({
        model: localModel.briefModel || localModel.model || 'default',
        temperature: 0,
        messages: [
          { role: 'system', content: 'Suggest one concise topic category for this Chat request. Prefer an existing specific category if it fits; use General only if no specific topic is clear. Return JSON only: {"category":"name"}. Do not include a person, student, or secret in the name.' },
          { role: 'user', content: `Existing categories: ${categories.map((c) => c.name).join(', ')}\n\nRequest: ${input}` },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`local category model returned ${res.status}`);
    const data = await res.json();
    const raw = String(data?.choices?.[0]?.message?.content || '');
    const match = raw.match(/\{[\s\S]*?\}/);
    if (!match) throw new Error('local category model returned no JSON');
    const name = cleanName(JSON.parse(match[0]).category);
    return categories.find((c) => c.name.toLowerCase() === name.toLowerCase()) || { id: null, name };
  } finally {
    clearTimeout(timer);
  }
}
