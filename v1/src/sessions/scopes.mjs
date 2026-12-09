import { createHash } from 'node:crypto';

const DOC_SCOPE_RE = /^doc-[0-9a-f]{24}$/;
const CHAT_SCOPE_RE = /^chat-[0-9a-f-]+$/i;

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const notFound = (message) => Object.assign(new Error(message), { status: 404 });

export const isDocumentScope = (id) => typeof id === 'string' && DOC_SCOPE_RE.test(id);
export const isChatScope = (id) => id === 'main' || (typeof id === 'string' && CHAT_SCOPE_RE.test(id));

export function normalizeDocumentPath(rawPath) {
  if (typeof rawPath !== 'string') throw badRequest('Choose a valid document in Writing first.');
  const trimmed = rawPath.trim().replace(/^\/+/, '');
  if (!trimmed || trimmed.length > 1200 || /[\\\0\r\n]/.test(trimmed)) {
    throw badRequest('Choose a valid document in Writing first.');
  }
  const parts = trimmed.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw badRequest('Choose a valid document in Writing first.');
  }
  return parts.join('/');
}

/**
 * Opaque hashed scope ID for a Writing document, bound to (principal, exact path)
 * so document names never leak into filenames, directories, or logs.
 */
export function documentSessionId(user, docPath) {
  const principal = String(user || 'owner').trim() || 'owner';
  const normalized = normalizeDocumentPath(docPath);
  const digest = createHash('sha256')
    .update(`writing-document-session\0${principal}\0${normalized}`)
    .digest('hex')
    .slice(0, 24);
  return `doc-${digest}`;
}

export function conversationKindOf(scopeId) {
  if (isChatScope(scopeId)) return 'chat';
  if (scopeId === 'voice') return 'voice';
  if (scopeId === 'money') return 'money';
  if (typeof scopeId === 'string' && scopeId.startsWith('proj-') && scopeId.length > 5) return 'project';
  if (isDocumentScope(scopeId) || scopeId === 'writing') return 'document';
  return null;
}

export function defaultPageForKind(kind) {
  switch (kind) {
    case 'voice': return 'voice';
    case 'money': return 'money';
    case 'project': return 'projects';
    case 'document': return 'writing';
    case 'chat':
    default: return 'chat';
  }
}

/**
 * Validates that a scope ID refers to a known, registered conversation so arbitrary
 * path/query strings cannot create orphan scopes or cross boundaries.
 */
export function validateScope(scopeId, { topicStore = null, projectRegistry = null, knownDocScopes = null, hasSession = null } = {}) {
  const id = String(scopeId || '').trim();
  if (!id) throw badRequest('Conversation scope is required.');
  if (id === 'main' || id === 'voice' || id === 'money') return id;
  if (CHAT_SCOPE_RE.test(id)) {
    if (topicStore && !topicStore.hasConversation(id)) throw notFound('Unknown Chat conversation.');
    return id;
  }
  if (id.startsWith('proj-')) {
    const pid = id.slice(5);
    if (!pid || (projectRegistry && !projectRegistry.get(pid))) throw notFound(`Unknown project: ${pid || id}`);
    return id;
  }
  if (isDocumentScope(id)) {
    const known = (knownDocScopes && knownDocScopes.has(id)) || (hasSession && hasSession(id));
    if (!known) throw notFound('Unknown document conversation.');
    return id;
  }
  throw notFound(`Unknown conversation scope: ${id}`);
}
