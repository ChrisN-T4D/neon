// A small Gmail REST client (https://gmail.googleapis.com/gmail/v1/users/me/...), no third-party package: it holds the owner's mail login, so it is plain fetch calls
// that can be read in one sitting. Reads need only a signed-in account. Organizing (labels, archive, trash) and sending are checked HERE against the account's switches
// (accounts.mjs can()), so no caller, an assistant tool or a scheduled job, can step round them. Nothing here deletes a message for good: trash is the strongest
// verb, and Gmail keeps trash for 30 days.
//
// What comes back from read() is text written by strangers. This client returns it as plain data; the tools wrap it so an assistant treats it as such.
import { createOAuthToken } from '../gateway/oauth-upstream.mjs';
import { grantFile } from './google-signin.mjs';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const fail = (status, message) => Object.assign(new Error(message), { status });
const b64u = (s) => Buffer.from(String(s), 'base64url');
const HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date', 'Reply-To', 'Message-ID', 'References', 'In-Reply-To', 'List-Unsubscribe'];
export const MAX_SEARCH = 50, MAX_ORGANIZE = 100, MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024, MAX_RECIPIENTS = 10;

// HTML mail to readable text. Scripts and styles go; tags become line breaks or nothing; the common entities are decoded. It is NOT a sanitizer for display (nothing is ever
// displayed as HTML), and hidden text (display:none) is kept, because dropping it would need a real HTML parser: the tools label every message as untrusted instead.
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table)\b[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d{1,6});/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; })
    .replace(/[​-‏⁠﻿­]/g, '').replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// One message resource (format=full) -> { headers, text, attachments }
export function parseMessage(m, { maxChars = 12000 } = {}) {
  const headers = {}; for (const h of m.payload?.headers ?? []) if (HEADERS.includes(h.name) && headers[h.name] === undefined) headers[h.name] = String(h.value ?? '').replace(/[\r\n]+/g, ' ').slice(0, 500);
  const plain = [], html = [], attachments = [];
  (function walk(p) {
    if (!p) return;
    if (p.filename && p.body?.attachmentId) attachments.push({ filename: String(p.filename).slice(0, 200), mimeType: p.mimeType, size: p.body.size ?? 0, attachmentId: p.body.attachmentId });
    else if (p.mimeType === 'text/plain' && p.body?.data) plain.push(b64u(p.body.data).toString('utf8'));
    else if (p.mimeType === 'text/html' && p.body?.data) html.push(b64u(p.body.data).toString('utf8'));
    for (const c of p.parts ?? []) walk(c);
  })(m.payload);
  const whole = plain.length ? plain.join('\n\n').replace(/[​-‏⁠﻿]/g, '').trim() : htmlToText(html.join('\n'));
  return { headers, text: whole.slice(0, maxChars), truncated: whole.length > maxChars, attachments };
}

// RFC 822 message for users.messages.send. Header values may not carry a line break (that is how a header gets injected), recipients are checked, the subject is
// encoded when it is not plain ASCII, and the body goes as base64 so no line of it can be mistaken for a header.
export function buildRaw({ to, cc, subject, text, inReplyTo, references }) {
  const addr = (l) => (Array.isArray(l) ? l : String(l ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);
  const T = addr(to), C = addr(cc);
  if (!T.length) throw fail(400, 'a message needs at least one recipient');
  if (T.length + C.length > MAX_RECIPIENTS) throw fail(400, `at most ${MAX_RECIPIENTS} recipients`);
  for (const a of [...T, ...C]) if (!/^[^\s<>@,;"]+@[^\s<>@,;"]+\.[^\s<>@,;"]+$/.test(a)) throw fail(400, `"${String(a).slice(0, 60)}" is not a plain email address`);
  const one = (name, v) => { const s = String(v ?? ''); if (/[\r\n]/.test(s)) throw fail(400, `${name} may not contain a line break`); return s; };
  const subj = one('subject', subject).slice(0, 300); const enc = /^[\x20-\x7e]*$/.test(subj) ? subj : `=?UTF-8?B?${Buffer.from(subj, 'utf8').toString('base64')}?=`;
  const lines = [`To: ${T.join(', ')}`, ...(C.length ? [`Cc: ${C.join(', ')}`] : []), `Subject: ${enc}`, ...(inReplyTo ? [`In-Reply-To: ${one('in-reply-to', inReplyTo)}`] : []), ...(references ? [`References: ${one('references', references)}`] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(String(text ?? ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n')];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

export function createGmail({ cfgDir, accounts, fetchImpl = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  if (!cfgDir || !accounts) throw new Error('cfgDir and accounts are required');
  const tokens = new Map();
  const tokenFor = (key) => { if (!accounts.get(key)) throw fail(404, `no Gmail account called "${key}"`); if (!tokens.has(key)) tokens.set(key, createOAuthToken({ file: grantFile(cfgDir, key), fetchImpl, now })); return tokens.get(key); };
  async function api(key, path, { method = 'GET', query, body } = {}) {
    const t = tokenFor(key), access = await t.token();
    if (!access) throw fail(401, `Neon is not signed in to ${accounts.get(key).email} any more${t.lastError() ? ` (${t.lastError()})` : ''}. Connect it again in Settings > Add-ons > Email.`);
    const u = new URL(`${API}/${path}`); for (const [k, v] of Object.entries(query ?? {})) for (const x of [].concat(v)) if (x !== undefined && x !== null && x !== '') u.searchParams.append(k, String(x));
    const r = await fetchImpl(u, { method, headers: { authorization: `Bearer ${access}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) });
    if (r.status === 204) return {};
    const j = await r.json().catch(() => null);
    if (!r.ok) throw fail(r.status === 404 ? 404 : r.status === 429 ? 429 : r.status >= 500 ? 502 : r.status === 403 ? 403 : 400, `Gmail said ${r.status}${j?.error?.message ? `: ${String(j.error.message).slice(0, 160)}` : ''}`);
    return j ?? {};
  }
  const need = (key, cap) => { if (!accounts.can(key, cap)) throw fail(403, `${cap === 'send' ? 'Sending' : 'Organizing'} is switched off for ${accounts.get(key)?.email ?? key}. Turn it on in Settings > Add-ons > Email.`); };
  const meta = (m) => ({ id: m.id, threadId: m.threadId, from: (m.payload?.headers ?? []).find((h) => h.name === 'From')?.value ?? '', subject: (m.payload?.headers ?? []).find((h) => h.name === 'Subject')?.value ?? '', date: (m.payload?.headers ?? []).find((h) => h.name === 'Date')?.value ?? '', snippet: String(m.snippet ?? '').slice(0, 200), labels: m.labelIds ?? [], unread: (m.labelIds ?? []).includes('UNREAD'), at: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : null });
  return {
    accounts: () => accounts.list(),
    can: (key, cap) => accounts.can(key, cap),
    // Gmail's own search syntax (from:amazon newer_than:7d "order confirmation"). Newest first.
    async search(key, { q = '', max = 20, pageToken, labelIds } = {}) {
      const n = Math.max(1, Math.min(MAX_SEARCH, Number(max) || 20));
      const list = await api(key, 'messages', { query: { q, maxResults: n, pageToken, labelIds } });
      const ids = (list.messages ?? []).map((x) => x.id), out = [];
      for (let i = 0; i < ids.length; i += 5) out.push(...await Promise.all(ids.slice(i, i + 5).map((id) => api(key, `messages/${encodeURIComponent(id)}`, { query: { format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] } }).then(meta))));
      return { messages: out, next: list.nextPageToken ?? null, estimate: list.resultSizeEstimate ?? out.length };
    },
    async read(key, id, opts = {}) { const m = await api(key, `messages/${encodeURIComponent(id)}`, { query: { format: 'full' } }); const p = parseMessage(m, opts); return { ...meta(m), headers: p.headers, text: p.text, truncated: p.truncated, attachments: p.attachments }; },
    async attachment(key, id, attachmentId) {
      const a = await api(key, `messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`);
      const bytes = b64u(a.data ?? ''); if (bytes.length > MAX_ATTACHMENT_BYTES) throw fail(413, 'that attachment is larger than Neon will fetch (15 MB)');
      return bytes;
    },
    // Who/what/when for a few messages (headers only), so an approval card can show what an action would touch. At most 10; one that cannot be read is named as such.
    async peek(key, ids, n = 10) {
      const list = [...new Set([].concat(ids ?? []).map(String))].filter((x) => /^[A-Za-z0-9_-]{6,40}$/.test(x)).slice(0, Math.min(10, n));
      return Promise.all(list.map((id) => api(key, `messages/${encodeURIComponent(id)}`, { query: { format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] } }).then(meta).catch(() => ({ id, from: '', subject: '(could not be read)', date: '' }))));
    },
    async labels(key) { const l = await api(key, 'labels'); return (l.labels ?? []).map((x) => ({ id: x.id, name: x.name, type: x.type })); },
    async profile(key) { const p = await api(key, 'profile'); return { email: p.emailAddress, messages: p.messagesTotal, threads: p.threadsTotal }; },

    // Labels and archive (removing INBOX) for many messages at once; reversible. Needs the organize switch.
    async organize(key, ids, { addLabels = [], removeLabels = [], trash = false } = {}) {
      need(key, 'organize'); const list = [...new Set([].concat(ids ?? []).map(String))].filter((x) => /^[A-Za-z0-9_-]{6,40}$/.test(x));
      if (!list.length) throw fail(400, 'no valid message ids'); if (list.length > MAX_ORGANIZE) throw fail(400, `at most ${MAX_ORGANIZE} messages per call`);
      const lab = (l) => [].concat(l ?? []).map(String).filter((x) => /^[A-Za-z0-9_ -]{1,100}$/.test(x));
      if (trash) { for (const id of list) await api(key, `messages/${encodeURIComponent(id)}/trash`, { method: 'POST' }); return { changed: list.length, trashed: true }; }
      if (!lab(addLabels).length && !lab(removeLabels).length) throw fail(400, 'nothing to change');
      await api(key, 'messages/batchModify', { method: 'POST', body: { ids: list, addLabelIds: lab(addLabels), removeLabelIds: lab(removeLabels) } });
      return { changed: list.length, trashed: false };
    },
    async createLabel(key, name) { need(key, 'organize'); const n = String(name ?? '').trim(); if (!/^[^\r\n]{1,100}$/.test(n)) throw fail(400, 'a label needs a name of 1 to 100 characters'); const l = await api(key, 'labels', { method: 'POST', body: { name: n, labelListVisibility: 'labelShow', messageListVisibility: 'show' } }); return { id: l.id, name: l.name }; },

    // Throws when a message could not be sent (bad address, a line break in a header, too many recipients); sends nothing. The tools call it before showing a card.
    checkMessage(msg) { buildRaw(msg); return true; },

    // Needs the send switch. The tools put an approval card in front of this every time.
    async send(key, msg) { need(key, 'send'); const r = await api(key, 'messages/send', { method: 'POST', body: { raw: buildRaw(msg), ...(msg.threadId ? { threadId: String(msg.threadId) } : {}) } }); return { id: r.id, threadId: r.threadId }; },
  };
}
