import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TopicStore } from '../src/sessions/topics.mjs';
import { EventStore } from '../src/sessions/store.mjs';
import { documentSessionId, normalizeDocumentPath, conversationKindOf } from '../src/sessions/scopes.mjs';
import { McpResolver } from '../src/mcp/resolver.mjs';
import { createNeonApp } from '../src/server.mjs';

test('topic conversations have separate durable histories and keep the original main chat', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-topics-'));
  try {
    const topics = new TopicStore({ dataDir: dir });
    const research = topics.createCategory('Research');
    const first = topics.createConversation(research.id);
    const second = topics.createConversation(research.id);
    assert.notEqual(first.id, second.id);
    assert.match(first.id, /^chat-[0-9a-f-]+$/);
    assert.equal(topics.list().conversations[0].id, 'main');

    const firstLog = new EventStore(path.join(dir, 'sessions', first.id));
    const secondLog = new EventStore(path.join(dir, 'sessions', second.id));
    firstLog.append({ type: 'user', text: 'Private research idea', private: true });
    assert.equal(secondLog.readAll().length, 0);

    topics.titleFromFirstMessage(first.id, '  A first topic  ');
    topics.setCategory(first.id, 'general');
    const reopened = new TopicStore({ dataDir: dir });
    assert.equal(reopened.conversation(first.id).title, 'A first topic');
    assert.equal(reopened.conversation(first.id).categoryId, 'general');
    assert.equal(new EventStore(path.join(dir, 'sessions', first.id)).readAll()[0].private, true);
    assert.throws(() => reopened.conversation('proj-neon'), /Unknown Chat conversation/);
    assert.throws(() => reopened.setCategory('main', research.id), /stays in General/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Chat topic API routes each selected conversation to its own session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-topic-api-'));
  const configDir = path.join(dir, 'config');
  fs.mkdirSync(configDir);
  const save = (name, value) => fs.writeFileSync(path.join(configDir, name), JSON.stringify(value));
  save('neon.json', { port: 0, host: '127.0.0.1', owner: { user: 'owner' }, localModel: { baseUrl: 'http://127.0.0.1:9/v1', model: 'local' }, auth: { enabled: false } });
  save('engines.json', { engines: {} });
  save('mcps.json', { servers: {}, pages: {} });
  save('projects.json', { projects: [] });
  const app = createNeonApp({ configDir, dataDir: path.join(dir, 'data'), port: 0, host: '127.0.0.1', oidc: null });
  try {
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const post = async (url, body) => {
      const res = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) assert.fail(`${url}: ${res.status} ${await res.text()}`);
      return res.json();
    };
    const category = (await post('/chat/topics', { name: 'Research' })).category;
    const a = (await post('/chat/conversations', { categoryId: category.id })).conversation;
    const b = (await post('/chat/conversations', { categoryId: category.id })).conversation;
    const stateA = await (await fetch(`${base}/chat/state?conversation=${encodeURIComponent(a.id)}`)).json();
    const stateB = await (await fetch(`${base}/chat/state?conversation=${encodeURIComponent(b.id)}`)).json();
    assert.equal(stateA.session, a.id);
    assert.equal(stateB.session, b.id);
    await post(`/api/sessions/${a.id}/new`, {});
    const eventsA = await (await fetch(`${base}/sessions/${a.id}/tail?n=20`)).json();
    const eventsB = await (await fetch(`${base}/sessions/${b.id}/tail?n=20`)).json();
    assert.ok(eventsA.events.length > 0);
    assert.equal(eventsB.events.length, 0);
    const unknown = await fetch(`${base}/chat/state?conversation=proj-neon`);
    assert.equal(unknown.status, 404);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TopicStore supports rename/remove without deleting conversations and preserves privacy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-topics-mgmt-'));
  try {
    const topics = new TopicStore({ dataDir: dir });
    const home = topics.createCategory('Home');
    const work = topics.createCategory('Work');
    const conv = topics.createConversation(home.id);

    const renamedCat = topics.renameCategory(home.id, 'Household');
    assert.equal(renamedCat.name, 'Household');
    assert.throws(() => topics.renameCategory('general', 'Other'), /cannot be renamed/);
    assert.throws(() => topics.renameCategory(home.id, 'Work'), /already exists/);

    const renamedConv = topics.renameConversation(conv.id, 'Kitchen remodel');
    assert.equal(renamedConv.title, 'Kitchen remodel');
    assert.throws(() => topics.renameConversation('main', 'Renamed'), /keeps its name/);

    const deleted = topics.deleteCategory(home.id);
    assert.equal(deleted.moved, 1);
    assert.equal(topics.conversation(conv.id).categoryId, 'general');
    assert.throws(() => topics.deleteCategory('general'), /cannot be removed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Writing documents, Voice, Money, per-conversation picks, scope validation, and localOnly MCP filtering', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-ontology-api-'));
  const configDir = path.join(dir, 'config');
  fs.mkdirSync(configDir);
  const save = (name, value) => fs.writeFileSync(path.join(configDir, name), JSON.stringify(value));
  save('neon.json', {
    port: 0,
    host: '127.0.0.1',
    owner: { user: 'alice', name: 'Alice' },
    localModel: { baseUrl: 'http://127.0.0.1:9/v1', model: 'local' },
    auth: { enabled: false },
  });
  save('engines.json', {
    engines: {
      claude: { id: 'claude', label: 'Claude', driver: 'claude', tier: 'frontier', enabled: true },
      opencode: { id: 'opencode', label: 'OpenCode', driver: 'opencode', tier: 'local', enabled: true },
    },
  });
  save('mcps.json', {
    servers: {
      memory_read: { label: 'Memory Read', transport: 'http', url: 'http://127.0.0.1:8995/mcp' },
      memory_write: { label: 'Memory Write', transport: 'http', url: 'http://127.0.0.1:8951/mcp' },
      cloud_ext: { label: 'External Cloud', transport: 'http', url: 'https://example.com/mcp' },
      neon_core: { label: 'Core', transport: 'builtin_http', path: '/mcp/core' },
    },
  });
  save('pages.json', {
    pages: {
      chat: { label: 'Chat', mcps: ['memory_read', 'memory_write', 'cloud_ext', 'neon_core'] },
      writing: { label: 'Writing', mcps: ['memory_read', 'memory_write', 'cloud_ext'] },
      voice: { label: 'Voice', mcps: ['memory_read', 'memory_write', 'neon_core'] },
      money: { label: 'Money', mcps: ['memory_read'] },
    },
  });
  save('projects.json', { projects: [] });

  // Unit check: hashed document identity binds to (user, path) without leaking filename
  const docA = documentSessionId('alice', 'Documents/Draft 1.docx');
  const docB = documentSessionId('alice', 'Documents/Draft 2.docx');
  const docOtherUser = documentSessionId('bob', 'Documents/Draft 1.docx');
  assert.match(docA, /^doc-[0-9a-f]{24}$/);
  assert.notEqual(docA, docB);
  assert.notEqual(docA, docOtherUser);
  assert.ok(!docA.includes('Draft'));
  assert.equal(conversationKindOf(docA), 'document');
  assert.equal(conversationKindOf('voice'), 'voice');
  assert.equal(conversationKindOf('money'), 'money');
  assert.throws(() => normalizeDocumentPath('../etc/passwd'), /valid document/);

  // Unit check: localOnly strips memory_write and non-loopback external MCPs, keeps memory_read
  const resolver = new McpResolver({ configDir });
  const localMcps = resolver.resolveFor({ page: 'chat', localOnly: true });
  assert.ok('memory_read' in localMcps);
  assert.ok(!('memory_write' in localMcps));
  assert.ok(!('cloud_ext' in localMcps));
  const cloudMcps = resolver.resolveFor({ page: 'chat', localOnly: false });
  assert.ok('memory_write' in cloudMcps);
  assert.ok('cloud_ext' in cloudMcps);

  const app = createNeonApp({ configDir, dataDir: path.join(dir, 'data'), port: 0, host: '127.0.0.1', oidc: null });
  try {
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const reqJson = async (url, method = 'GET', body = undefined) => {
      const res = await fetch(base + url, {
        method,
        headers: body !== undefined ? { 'content-type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };

    // 1. Per-document Writing sessions are isolated, hashed, default localOnly, and not hard-locked
    const stDoc1 = await reqJson('/chat/state?document=' + encodeURIComponent('Documents/Essay.docx'));
    const stDoc2 = await reqJson('/chat/state?document=' + encodeURIComponent('Documents/Notes.docx'));
    assert.equal(stDoc1.status, 200);
    assert.equal(stDoc2.status, 200);
    assert.match(stDoc1.data.session, /^doc-[0-9a-f]{24}$/);
    assert.notEqual(stDoc1.data.session, stDoc2.data.session);
    assert.equal(stDoc1.data.kind, 'document');
    assert.equal(stDoc1.data.localOnly, true);
    const docMcps = await reqJson(`/api/sessions/${stDoc1.data.session}`);
    assert.equal(docMcps.status, 200);
    assert.ok(docMcps.data.mcps.includes('memory_read'));
    assert.ok(!docMcps.data.mcps.includes('memory_write'));
    assert.ok(!docMcps.data.mcps.includes('cloud_ext'));
    // Owner can toggle localOnly off (nothing hard-locked)
    const docPrefs = await reqJson(`/api/sessions/${stDoc1.data.session}/prefs`, 'POST', { localOnly: false });
    assert.equal(docPrefs.status, 200);
    assert.equal(docPrefs.data.state.localOnly, false);

    // Path traversal rejected
    const badDoc = await reqJson('/chat/state?document=' + encodeURIComponent('../secret.docx'));
    assert.equal(badDoc.status, 400);

    // 2. Dedicated Voice and Money conversations
    const stVoice = await reqJson('/chat/state?conversation=voice');
    assert.equal(stVoice.status, 200);
    assert.equal(stVoice.data.session, 'voice');
    assert.equal(stVoice.data.kind, 'voice');
    assert.equal(stVoice.data.mode, 'direct_action');

    const stMoney = await reqJson('/chat/state?conversation=money');
    assert.equal(stMoney.status, 200);
    assert.equal(stMoney.data.session, 'money');
    assert.equal(stMoney.data.kind, 'money');
    assert.equal(stMoney.data.localOnly, false);

    // 3. Per-conversation engine pick isolation
    const cat = (await reqJson('/chat/topics', 'POST', { name: 'Research' })).data.category;
    const convA = (await reqJson('/chat/conversations', 'POST', { categoryId: cat.id })).data.conversation;
    const convB = (await reqJson('/chat/conversations', 'POST', { categoryId: cat.id })).data.conversation;
    await reqJson(`/chat/pick?conversation=${encodeURIComponent(convA.id)}`, 'PUT', { runner: 'opencode', explicit: true });
    const pickA = (await reqJson(`/chat/pick?conversation=${encodeURIComponent(convA.id)}`)).data.pick;
    const pickB = (await reqJson(`/chat/pick?conversation=${encodeURIComponent(convB.id)}`)).data.pick;
    const pickMain = (await reqJson('/chat/pick')).data.pick;
    assert.equal(pickA.runner, 'opencode');
    assert.equal(pickB.runner, 'auto');
    assert.equal(pickMain.runner, 'auto');

    // 4. Category & conversation management HTTP routes
    const renConv = await reqJson(`/chat/conversations/${encodeURIComponent(convA.id)}`, 'PATCH', { title: 'Ontology Study' });
    assert.equal(renConv.status, 200);
    assert.equal(renConv.data.conversation.title, 'Ontology Study');
    const renCat = await reqJson(`/chat/topics/${encodeURIComponent(cat.id)}`, 'PATCH', { name: 'Deep Research' });
    assert.equal(renCat.status, 200);
    assert.equal(renCat.data.category.name, 'Deep Research');
    const delCat = await reqJson(`/chat/topics/${encodeURIComponent(cat.id)}`, 'DELETE');
    assert.equal(delCat.status, 200);
    assert.equal(delCat.data.moved, 2);
    const listed = (await reqJson('/chat/topics')).data;
    assert.equal(listed.conversations.find((c) => c.id === convA.id).categoryId, 'general');

    // 5. Attachment scope enforcement
    const upRes = await fetch(`${base}/chat/upload?name=note.txt&conversation=${encodeURIComponent(convA.id)}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello world',
    });
    assert.equal(upRes.status, 201);
    const uploaded = await upRes.json();
    const wrongScopeGet = await fetch(`${base}/chat/attachment/${uploaded.id}?conversation=${encodeURIComponent(convB.id)}`);
    assert.equal(wrongScopeGet.status, 404);
    const rightScopeGet = await fetch(`${base}/chat/attachment/${uploaded.id}?conversation=${encodeURIComponent(convA.id)}`);
    assert.equal(rightScopeGet.status, 200);

    // 6. Registry validation rejects unknown scopes & terminals without creating orphan dirs
    assert.equal((await reqJson('/api/sessions/bogus-scope')).status, 404);
    assert.equal((await reqJson('/sessions/bogus-scope/tail')).status, 404);
    assert.equal((await reqJson('/chat/state?project=does-not-exist')).status, 404);
    assert.equal((await reqJson('/api/terminal/does-not-exist/keys', 'POST', { key: 'Enter' })).status, 404);
    assert.equal((await reqJson('/phone/ask', 'POST', { text: 'hello', conversation: 'bogus-scope' })).status, 404);
    assert.equal(fs.existsSync(path.join(dir, 'data', 'sessions', 'bogus-scope')), false);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
