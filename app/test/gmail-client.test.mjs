import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccounts } from '../core/email/accounts.mjs';
import { createGmail, htmlToText, parseMessage, buildRaw, MAX_ORGANIZE } from '../core/email/gmail.mjs';
import { grantFile } from '../core/email/google-signin.mjs';

const enc = (s) => Buffer.from(s, 'utf8').toString('base64url');
const hdr = (name, value) => ({ name, value });
const T0 = 5_000_000;

// a pretend Gmail: messages by id, every request recorded
function rig({ messages = {}, signedIn = true, status = null, allow = {}, scopes = { organize: true, send: true } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gm-')), calls = [];
  const accounts = createAccounts({ file: join(dir, 'email', 'accounts.json') });
  accounts.upsert({ label: 'Personal', email: 'me@gmail.test', scopes }); accounts.setAllow('personal', allow);
  if (signedIn) { mkdirSync(join(dir, 'oauth'), { recursive: true }); writeFileSync(grantFile(dir, 'personal'), JSON.stringify({ token_endpoint: 'https://t.example/token', client_id: 'c', refresh_token: 'rt', access_token: 'AT-SECRET', expires_at: T0 + 3_600_000, scope: 'x' })); }
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url); calls.push({ method: opts.method ?? 'GET', path: u.pathname.replace('/gmail/v1/users/me/', ''), query: Object.fromEntries(u.searchParams), all: u.searchParams, body: opts.body ? JSON.parse(opts.body) : null, auth: opts.headers?.authorization });
    const ok = (b, s = 200) => ({ ok: s < 400, status: s, json: async () => b });
    if (status) return ok({ error: { message: 'boom' } }, status);
    const path = u.pathname.replace('/gmail/v1/users/me/', ''), get = !opts.method || opts.method === 'GET';
    if (path === 'messages' && get) return ok({ messages: Object.keys(messages).map((id) => ({ id })), resultSizeEstimate: Object.keys(messages).length, nextPageToken: 'NEXT' });
    let m; if ((m = /^messages\/([^/]+)\/attachments\/(.+)$/.exec(path))) return ok({ data: messages[m[1]]?.__att ?? '' });
    if ((m = /^messages\/([^/]+)$/.exec(path)) && get) return messages[m[1]] ? ok(messages[m[1]]) : ok({ error: { message: 'nf' } }, 404);
    if (path === 'labels' && get) return ok({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'Label_1', name: 'Receipts', type: 'user' }] });
    if (path === 'labels') return ok({ id: 'Label_9', name: JSON.parse(opts.body).name });
    if (path === 'messages/batchModify' || /\/trash$/.test(path)) return ok({}, 204);
    if (path === 'messages/send') return ok({ id: 'sent1', threadId: 'th1' });
    if (path === 'profile') return ok({ emailAddress: 'me@gmail.test', messagesTotal: 10, threadsTotal: 4 });
    return ok({ error: { message: 'unexpected' } }, 400);
  };
  return { dir, calls, accounts, gmail: createGmail({ cfgDir: dir, accounts, fetchImpl, now: () => T0 }) };
}
const mail = (id, { from = 'Shop <orders@shop.test>', subject = 'Your order', plain, html, parts, labels = ['INBOX', 'UNREAD'], date = 'Mon, 1 Jan 2026 10:00:00 +0000' } = {}) => ({
  id, threadId: `t-${id}`, labelIds: labels, snippet: 'snippet text', internalDate: String(Date.parse('2026-01-01T10:00:00Z')),
  payload: { headers: [hdr('From', from), hdr('Subject', subject), hdr('Date', date)], mimeType: 'multipart/alternative', parts: parts ?? [...(plain !== undefined ? [{ mimeType: 'text/plain', body: { data: enc(plain) } }] : []), ...(html !== undefined ? [{ mimeType: 'text/html', body: { data: enc(html) } }] : [])] } });

test('htmlToText: drops scripts and styles, keeps the layout readable, decodes entities, removes zero-width characters', () => {
  const t = htmlToText('<html><head><style>p{x:y}</style></head><body><script>alert(1)</script><p>Total:&nbsp;$12.50 &amp; tax</p><table><tr><td>Item</td><td>Qty</td></tr></table>Hi&#39;s<br>a​b</body></html>');
  assert.ok(!/alert|p\{x/.test(t)); assert.match(t, /Total: \$12\.50 & tax/); assert.match(t, /Item \| Qty/); assert.match(t, /Hi's\nab/);
});

test('parseMessage: prefers the plain part, falls back to HTML, lists attachments, caps length, strips line breaks from headers', () => {
  const both = parseMessage(mail('a1', { plain: 'plain wins', html: '<b>html loses</b>' })); assert.equal(both.text, 'plain wins');
  assert.equal(parseMessage(mail('a2', { html: '<p>only <b>html</b></p>' })).text, 'only html');
  const withAtt = parseMessage(mail('a3', { parts: [{ mimeType: 'text/plain', body: { data: enc('see attached') } }, { mimeType: 'application/pdf', filename: 'receipt.pdf', body: { attachmentId: 'ATT1', size: 1234 } }] }));
  assert.deepEqual(withAtt.attachments, [{ filename: 'receipt.pdf', mimeType: 'application/pdf', size: 1234, attachmentId: 'ATT1' }]); assert.equal(withAtt.text, 'see attached');
  const long = parseMessage(mail('a4', { plain: 'x'.repeat(50) }), { maxChars: 10 }); assert.equal(long.text.length, 10); assert.equal(long.truncated, true);
  assert.ok(!/[\r\n]/.test(parseMessage(mail('a5', { subject: 'one\r\ntwo', plain: 'b' })).headers.Subject));
});

test('search: sends the query, caps the page size at 50, reads each hit\'s headers, reports unread and ISO time, and never leaks the token into results', async () => {
  const r = rig({ messages: { m1: mail('m1', { plain: 'a' }), m2: mail('m2', { plain: 'b', labels: ['INBOX'] }) } });
  const out = await r.gmail.search('personal', { q: 'from:shop newer_than:7d', max: 500 });
  const list = r.calls.find((c) => c.path === 'messages'); assert.equal(list.query.q, 'from:shop newer_than:7d'); assert.equal(list.query.maxResults, '50');
  assert.deepEqual(out.messages.map((m) => [m.id, m.unread, m.subject]), [['m1', true, 'Your order'], ['m2', false, 'Your order']]); assert.equal(out.messages[0].at, '2026-01-01T10:00:00.000Z'); assert.equal(out.next, 'NEXT');
  assert.ok(r.calls.every((c) => c.auth === 'Bearer AT-SECRET')); assert.ok(!JSON.stringify(out).includes('AT-SECRET'));
  assert.deepEqual(r.calls.find((c) => c.path === 'messages/m1').all.getAll('metadataHeaders'), ['From', 'Subject', 'Date'], 'metadata only: bodies are not fetched for a search');
});

test('read and attachment: body text, attachment list, bytes decoded, oversize refused', async () => {
  const r = rig({ messages: { m1: { ...mail('m1', { parts: [{ mimeType: 'text/plain', body: { data: enc('Order #123 total $9.99') } }, { mimeType: 'application/pdf', filename: 'r.pdf', body: { attachmentId: 'A1', size: 5 } }] }), __att: Buffer.from('%PDF-hello').toString('base64url') } } });
  const m = await r.gmail.read('personal', 'm1'); assert.match(m.text, /Order #123 total \$9\.99/); assert.equal(m.attachments[0].attachmentId, 'A1');
  assert.equal((await r.gmail.attachment('personal', 'm1', 'A1')).toString(), '%PDF-hello');
  const big = rig({ messages: { m1: { __att: Buffer.alloc(16 * 1024 * 1024).toString('base64url') } } });
  await assert.rejects(big.gmail.attachment('personal', 'm1', 'A1'), { status: 413 });
});

test('not signed in, unknown account, and Google errors are named plainly', async () => {
  const out = rig({ signedIn: false }); await assert.rejects(out.gmail.search('personal', {}), (e) => e.status === 401 && /Connect it again/.test(e.message));
  await assert.rejects(out.gmail.search('nobody', {}), { status: 404 });
  for (const [s, want] of [[429, 429], [500, 502], [403, 403]]) { const r = rig({ status: s }); await assert.rejects(r.gmail.search('personal', {}), (e) => e.status === want && !/AT-SECRET/.test(e.message)); }
});

test('organize is refused while its switch is off, and the request never reaches Gmail', async () => {
  const r = rig({ allow: {} }); await assert.rejects(r.gmail.organize('personal', ['abcdef12'], { trash: true }), (e) => e.status === 403 && /switched off/.test(e.message));
  await assert.rejects(r.gmail.createLabel('personal', 'Receipts'), { status: 403 }); assert.equal(r.calls.length, 0);
});

test('organize: label and archive in one batch, trash one at a time, ids checked, 100 at most, and nothing is ever a DELETE', async () => {
  const r = rig({ allow: { organize: true } });
  assert.deepEqual(await r.gmail.organize('personal', ['abcdef12', 'abcdef12', 'ghijkl34'], { addLabels: ['Label_1'], removeLabels: ['INBOX'] }), { changed: 2, trashed: false });
  const b = r.calls.find((c) => c.path === 'messages/batchModify'); assert.deepEqual(b.body, { ids: ['abcdef12', 'ghijkl34'], addLabelIds: ['Label_1'], removeLabelIds: ['INBOX'] });
  assert.deepEqual(await r.gmail.organize('personal', ['abcdef12', 'ghijkl34'], { trash: true }), { changed: 2, trashed: true }); assert.equal(r.calls.filter((c) => /\/trash$/.test(c.path)).length, 2);
  await assert.rejects(r.gmail.organize('personal', ['../../etc'], { trash: true }), { status: 400 }); await assert.rejects(r.gmail.organize('personal', [], { trash: true }), { status: 400 });
  await assert.rejects(r.gmail.organize('personal', Array.from({ length: MAX_ORGANIZE + 1 }, (_, i) => `id${String(i).padStart(6, '0')}`), { trash: true }), /at most/);
  await assert.rejects(r.gmail.organize('personal', ['abcdef12'], {}), /nothing to change/);
  assert.ok(r.calls.every((c) => c.method !== 'DELETE'), 'permanent delete is not something this client can do');
});

test('organize needs Google to have granted it as well as the switch', async () => {
  const r = rig({ scopes: { organize: true, send: false }, allow: { organize: true } });
  await r.gmail.organize('personal', ['abcdef12'], { trash: true });
  await assert.rejects(r.gmail.send('personal', { to: 'a@b.test', subject: 's', text: 't' }), { status: 403 });
});

test('send: refused while off; on, it builds a clean RFC 822 message', async () => {
  const off = rig({ allow: { organize: true } }); await assert.rejects(off.gmail.send('personal', { to: 'a@b.test', subject: 'Hi', text: 'x' }), { status: 403 }); assert.equal(off.calls.length, 0);
  const r = rig({ allow: { send: true } }); const out = await r.gmail.send('personal', { to: 'a@b.test, c@d.test', cc: 'e@f.test', subject: 'Héllo', text: 'Line one\nLine two é', threadId: 'th1', inReplyTo: '<abc@x>' });
  assert.deepEqual(out, { id: 'sent1', threadId: 'th1' });
  const sent = r.calls.find((c) => c.path === 'messages/send'); assert.equal(sent.body.threadId, 'th1');
  const raw = Buffer.from(sent.body.raw, 'base64url').toString('utf8'); const [head, body] = raw.split('\r\n\r\n');
  assert.match(head, /^To: a@b\.test, c@d\.test\r\nCc: e@f\.test\r\nSubject: =\?UTF-8\?B\?/); assert.match(head, /In-Reply-To: <abc@x>/); assert.match(head, /Content-Transfer-Encoding: base64/);
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Line one\nLine two é');
});

test('buildRaw refuses header injection, odd addresses and too many recipients', () => {
  assert.throws(() => buildRaw({ to: 'a@b.test', subject: 'hi\r\nBcc: spy@x.test', text: 'x' }), /line break/);
  assert.throws(() => buildRaw({ to: 'a@b.test', subject: 'ok', text: 'x', inReplyTo: '<a>\nBcc: x@y.test' }), /line break/);
  assert.throws(() => buildRaw({ to: 'a@b.test\r\nBcc: spy@x.test', subject: 's', text: 'x' }), /not a plain email address/);
  assert.throws(() => buildRaw({ to: 'Name <a@b.test>', subject: 's', text: 'x' }), /not a plain email address/);
  assert.throws(() => buildRaw({ to: '', subject: 's', text: 'x' }), /recipient/);
  assert.throws(() => buildRaw({ to: Array.from({ length: 11 }, (_, i) => `u${i}@b.test`), subject: 's', text: 'x' }), /at most 10/);
  assert.doesNotMatch(Buffer.from(buildRaw({ to: 'a@b.test', subject: 'Plain subject', text: 'x' }), 'base64url').toString(), /=\?UTF-8/, 'plain ASCII subjects are not encoded');
});
