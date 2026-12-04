import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { AttachmentStore, LIMITS, sniff } from '../core/chat/attachments.mjs';
import { ClaudeRunner } from '../core/engines/runners/claude.mjs';
import { CodexRunner } from '../core/engines/runners/codex.mjs';
import { EventQueue, makeEmitter } from '../core/engines/runners/types.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-but-sniffable-png-body')]);
// A real one-page PDF (correct offsets and cross-reference table) whose only text is `words`.
const makePdf = (words) => {
  const stream = `BT /F1 18 Tf 10 50 Td (${words}) Tj ET`;
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Root 1 0 R/Size ${objs.length + 1}>>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
};
const PDF = makePdf('Hello from the PDF');

function fakeRunnerFactory(log, rid) {
  return () => ({ id: rid, klass: 'cloud', supportsSteer: true,
    start(opts) {
      log.push({ rid, ...opts }); const q = new EventQueue(), emit = makeEmitter({ runnerId: rid, klass: 'cloud', session: opts.session, workspace: 'chat' });
      q.push(emit('run.started', { runner: rid, thread: `${rid}-thread-${log.length}` })); q.push(emit('message', { role: 'assistant', text: `saw: ${opts.prompt.slice(0, 40)}` })); q.push(emit('run.finished', { reason: 'done' })); q.end();
      return { events: q, steer() {}, cancel() {} };
    } });
}
async function boot(extraInfo = []) {
  const log = [], dir = mkdtempSync(join(tmpdir(), 'att-')), attachments = new AttachmentStore({ dir });
  const info = [{ id: 'claude-code', label: 'Claude', klass: 'cloud', attach: 'native', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', attach: 'path', ok: true }, { id: 'opencode', label: 'OpenCode', klass: 'local', attach: 'text', ok: true }, ...extraInfo];
  const srv = createSessionServer({ dir, attachments, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, 'cl-1': { user: 'c', kind: 'agent', class: 'cloud' }, 'ag-mcp': { user: 'x', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } },
    chat: ({ publish, history }) => new ChatManager({ publish, history, attachments, runnerFactories: Object.fromEntries(info.map((r) => [r.id, fakeRunnerFactory(log, r.id)])), runnerInfo: info, persona: 'PERSONA', dir, cwd: dir }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const upload = (tok, name, bytes) => fetch(`${base}/chat/upload?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/octet-stream' }, body: bytes }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const tail = async (tok = 'ui-1') => (await call(tok, 'GET', '/sessions/main/tail')).body.events;
  return { dir, log, call, upload, tail, base, attachments, settle: () => new Promise((r) => setTimeout(r, 60)), close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('upload needs the signed-in person, sniffs the real type, and keeps the file under the data dir as possibly-student', async () => {
  const t = await boot();
  assert.equal((await t.upload(null, 'a.png', PNG)).status, 401);
  assert.equal((await t.upload('cl-1', 'a.png', PNG)).status, 403, 'an agent token is not the person');
  assert.equal((await t.upload('ag-mcp', 'a.png', PNG)).status, 403);
  const r = await t.upload('ui-1', '../../etc/passwd.png', PNG);
  assert.equal(r.status, 201); assert.match(r.body.id, /^[a-f0-9]{24}$/); assert.equal(r.body.kind, 'image'); assert.equal(r.body.mime, 'image/png'); assert.equal(r.body.student, false, 'images default to not student data');
  assert.ok(!r.body.name.includes('/'), 'the name cannot carry a path');
  const files = readdirSync(join(t.dir, 'uploads', 'main')); assert.equal(files.length, 2); assert.ok(files.some((f) => f.endsWith('.png')));
  assert.deepEqual(readFileSync(join(t.dir, 'uploads', 'main', files.find((f) => f.endsWith('.png')))), PNG);
  t.close();
});

test('unsupported, empty and oversize uploads are refused with a message that says why', async () => {
  const t = await boot();
  const exe = await t.upload('ui-1', 'tool.exe', Buffer.from('MZ\x90\x00binary'));
  assert.equal(exe.status, 415); assert.match(exe.body.error, /not a type Neon can read/);
  assert.equal((await t.upload('ui-1', 'renamed.png', Buffer.from('this is text, not a png'))).status, 415, 'the extension does not decide');
  assert.equal((await t.upload('ui-1', 'evil.svg', Buffer.from('<svg onload=alert(1)/>'))).status, 415, 'svg can carry script, so it is not an accepted image');
  assert.equal((await t.upload('ui-1', 'empty.txt', Buffer.alloc(0))).status, 400);
  assert.equal((await t.upload('ui-1', 'bin.txt', Buffer.from([0x68, 0x00, 0x69]))).status, 415, 'a "text" file with NUL bytes is binary');
  const big = await t.upload('ui-1', 'huge.png', Buffer.concat([PNG, Buffer.alloc(LIMITS.image)]));
  assert.equal(big.status, 413); assert.match(big.body.error, /over the 5 MB limit for images/);
  const huge = await t.upload('ui-1', 'huge.pdf', Buffer.alloc(LIMITS.pdf + 5000)); assert.equal(huge.status, 413);
  assert.equal(existsSync(join(t.dir, 'uploads')) ? readdirSync(join(t.dir, 'uploads', 'main')).length : 0, 0, 'nothing refused is kept');
  t.close();
});

test('a cloud engine is refused a file that may be student data; marking it "not student" lets it through and the event shows the thumbnail data', async () => {
  const t = await boot();
  const png = (await t.upload('ui-1', 'shot.png', PNG)).body; assert.equal((await t.call('ui-1', 'POST', '/chat/attachment/' + png.id, { student: true })).body.student, true);
  const refused = await t.call('ui-1', 'POST', '/chat/send', { text: 'what is this?', runner: 'claude-code', attachments: [png.id] });
  assert.equal(refused.status, 409); assert.equal(refused.body.code, 'student-data'); assert.match(refused.body.error, /only the private engine.*may see it, not Claude/);
  assert.equal(t.log.length, 0, 'the engine was never started'); assert.deepEqual(await t.tail(), [], 'and nothing was published');
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'x', runner: 'codex', attachments: [png.id] })).status, 409);
  const marked = await t.call('ui-1', 'POST', `/chat/attachment/${png.id}`, { student: false }); assert.equal(marked.status, 200); assert.equal(marked.body.student, false);
  const ok = await t.call('ui-1', 'POST', '/chat/send', { text: 'what is this?', runner: 'claude-code', attachments: [png.id] }); assert.equal(ok.status, 202); await t.settle();
  const msg = (await t.tail()).find((e) => e.type === 'message' && e.data.role === 'user');
  assert.equal(msg.dataClass, 'normal'); assert.equal(msg.data.attachments.length, 1);
  assert.deepEqual(Object.keys(msg.data.attachments[0]).sort(), ['decided', 'id', 'kind', 'mime', 'name', 'size', 'student']);
  assert.ok(!JSON.stringify(msg).includes('fake-but-sniffable'), 'no file bytes in the stream');
  const run = t.log[0]; assert.equal(run.attachments.length, 1); assert.equal(run.attachments[0].kind, 'image'); assert.ok(existsSync(run.attachments[0].path));
  assert.match(run.prompt, /^what is this\?\n\n\[The user attached a file/); assert.match(run.prompt, /"shot\.png" \(image\/png/);
  assert.equal(run.dataClass, undefined);
  t.close();
});

test('the private engine gets a possibly-student file; the turn is tagged student, so a cloud agent cannot read it from the stream', async () => {
  const t = await boot();
  const txt = (await t.upload('ui-1', 'notes.csv', Buffer.from('name,score\nAda,97\n'))).body, pdf = (await t.upload('ui-1', 'paper.pdf', PDF)).body, img = (await t.upload('ui-1', 'chart.png', PNG)).body;
  assert.equal(pdf.kind, 'pdf'); assert.equal(txt.kind, 'text');
  const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'summarize', runner: 'opencode', attachments: [txt.id, pdf.id, img.id] }); assert.equal(r.status, 202); await t.settle();
  const run = t.log[0]; assert.equal(run.dataClass, 'student');
  assert.match(run.prompt, /name,score\nAda,97/, 'text file contents are in the prompt');
  assert.match(run.prompt, /full document available for search on demand.*attachment_search/s, 'PDFs are searched on demand');
  const found = await t.attachments.search(pdf.id, 'main', 'Hello from the PDF');
  assert.match(found.matches[0].text, /Hello from the PDF/);
  assert.equal(found.matches[0].location, 'PDF page 1');
  assert.match(run.prompt, /"chart\.png".*You cannot see images\. Tell the user plainly/s); assert.equal(run.attachments, undefined, 'the private engine is handed no files, only text');
  const evs = await t.tail('ui-1'), user = evs.find((e) => e.type === 'message' && e.data.role === 'user');
  assert.equal(user.dataClass, 'student'); assert.match(user.data.attachments.find((a) => a.id === img.id).note, /cannot see images/, 'the screen says so too, it is not dropped silently');
  assert.ok(evs.filter((e) => e.type !== 'session.segment').every((e) => e.dataClass === 'student'), 'the whole turn, replies included');
  assert.deepEqual((await t.tail('cl-1')).filter((e) => e.dataClass === 'student'), [], 'a cloud agent token sees none of it');
  // later, a cloud engine takes over: the private turn is not replayed to it
  await t.call('ui-1', 'POST', '/chat/send', { text: 'new topic', runner: 'claude-code' }); await t.settle();
  assert.ok(!t.log[1].prompt.includes('summarize') && !t.log[1].prompt.includes('Ada'), `cloud catch-up must skip private turns: ${t.log[1].prompt}`);
  t.close();
});

test('a PDF with no text layer reports that it has no searchable text', async () => {
  const t = await boot();
  const id = (await t.upload('ui-1', 'scan.pdf', makePdf(''))).body.id;
  await t.call('ui-1', 'POST', '/chat/send', { text: 'read it', runner: 'opencode', attachments: [id] }); await t.settle();
  const user = (await t.tail()).find((e) => e.type === 'message' && e.data.role === 'user');
  assert.match(t.log[0].prompt, /full document available for search on demand/);
  assert.equal(user.data.attachments[0].note, undefined);
  await assert.rejects(() => t.attachments.search(id, 'main', 'read'), /no searchable text|OCR is unavailable/i);
  t.close();
});

test('bad send requests: unknown id, too many files, files while a run is active, attachments only (no text)', async () => {
  const t = await boot();
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'hi', attachments: ['0'.repeat(24)] })).status, 400);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'hi', attachments: ['../../x'] })).status, 400, 'an id cannot name a path');
  const ids = []; for (let i = 0; i < LIMITS.perMessage + 1; i++) ids.push((await t.upload('ui-1', `f${i}.txt`, Buffer.from(`file ${i}`))).body.id);
  const many = await t.call('ui-1', 'POST', '/chat/send', { text: 'hi', attachments: ids, runner: 'opencode' }); assert.equal(many.status, 413);
  const only = await t.call('ui-1', 'POST', '/chat/send', { attachments: [ids[0]], runner: 'opencode' }); assert.equal(only.status, 202, 'a file alone is a message'); await t.settle();
  assert.match(t.log[0].prompt, /file 0/);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: '' })).status, 400);
  t.close();
});

test('GET returns the bytes as inert data; an unsent upload can be removed, a sent one cannot', async () => {
  const t = await boot();
  const a = (await t.upload('ui-1', 'a.png', PNG)).body, b = (await t.upload('ui-1', 'b.txt', Buffer.from('<script>alert(1)</script>'))).body;
  assert.equal((await fetch(`${t.base}/chat/attachment/${a.id}`)).status, 401);
  const got = await fetch(`${t.base}/chat/attachment/${a.id}`, { headers: { authorization: 'Bearer ui-1' } });
  assert.equal(got.status, 200); assert.equal(got.headers.get('content-type'), 'image/png'); assert.equal(got.headers.get('x-content-type-options'), 'nosniff'); assert.match(got.headers.get('content-security-policy'), /sandbox/); assert.match(got.headers.get('content-disposition'), /^inline/);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
  const txt = await fetch(`${t.base}/chat/attachment/${b.id}`, { headers: { authorization: 'Bearer ui-1' } }); assert.match(txt.headers.get('content-type'), /^text\/plain/); assert.match(txt.headers.get('content-disposition'), /^attachment/);
  assert.equal((await fetch(`${t.base}/chat/attachment/${a.id}`, { headers: { authorization: 'Bearer cl-1' } })).status, 403);
  assert.equal((await t.call('ui-1', 'DELETE', `/chat/attachment/${a.id}`)).body.removed, true);
  assert.equal((await t.call('ui-1', 'GET', `/chat/attachment/${a.id}`)).status, 404);
  await t.call('ui-1', 'POST', '/chat/send', { text: 'x', runner: 'opencode', attachments: [b.id] }); await t.settle();
  assert.equal((await t.call('ui-1', 'DELETE', `/chat/attachment/${b.id}`)).status, 409);
  t.close();
});

test('old uploads are swept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'att-')); let now = Date.parse('2026-11-01T00:00:00Z'); const s = new AttachmentStore({ dir, now: () => now });
  const a = s.save({ bytes: PNG, name: 'a.png' }); now += 15 * 86400e3; const b = s.save({ bytes: PNG, name: 'b.png' });
  assert.equal(s.sweep(14), 1); assert.equal(s.get(a.id), null); assert.ok(s.get(b.id));
  assert.equal(sniff(Buffer.from('plain'), 'x.md')?.kind, 'text'); rmSync(dir, { recursive: true });
});

// ---- the engines

const fakeChild = () => { const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.kill = () => {}; return c; };

test('Claude gets images and PDFs as content blocks in the user message', () => {
  const dir = mkdtempSync(join(tmpdir(), 'att-')), s = new AttachmentStore({ dir }), img = s.get(s.save({ bytes: PNG, name: 'p.png' }).id), pdf = s.get(s.save({ bytes: PDF, name: 'd.pdf' }).id);
  const child = fakeChild(); let sent = ''; child.stdin.on('data', (d) => { sent += d; });
  new ClaudeRunner().start({ prompt: 'look', attachments: [img, pdf].map((m) => ({ kind: m.kind, mime: m.mime, name: m.name, path: s.path(m) })), spawnImpl: () => child });
  const content = JSON.parse(sent.trim()).message.content;
  assert.deepEqual(content.map((b) => b.type), ['image', 'document', 'text']);
  assert.equal(content[0].source.media_type, 'image/png'); assert.equal(Buffer.from(content[0].source.data, 'base64').equals(PNG), true);
  assert.equal(content[1].source.media_type, 'application/pdf'); assert.equal(content[2].text, 'look');
  let plain = ''; const c2 = fakeChild(); c2.stdin.on('data', (d) => { plain += d; }); new ClaudeRunner().start({ prompt: 'hi', spawnImpl: () => c2 });
  assert.deepEqual(JSON.parse(plain.trim()).message.content, [{ type: 'text', text: 'hi' }], 'no attachments: the message is unchanged');
});

test('Codex is shown images with -i and every file is mounted read-only into its sandbox', () => {
  let argv, launched;
  const child = fakeChild(); child.stdout.end();
  new CodexRunner({ launch: (bin, args, o) => { launched = o; return { bin, args }; } }).start({ prompt: 'p', attachments: [{ kind: 'image', path: '/d/a.png' }, { kind: 'pdf', path: '/d/b.pdf' }], spawnImpl: (b, a) => { argv = a; return child; } });
  assert.deepEqual(argv.slice(0, 4), ['exec', '-i', '/d/a.png', '--json'], 'images first, ended by the next flag'); assert.ok(!argv.includes('/d/b.pdf'), 'a PDF is read through its path, not -i');
  assert.deepEqual(launched.files, ['/d/a.png', '/d/b.pdf']); assert.equal(argv.at(-1), '-');
  const c2 = fakeChild(); let a2; new CodexRunner().start({ prompt: 'p', resume: 'T1', attachments: [{ kind: 'image', path: '/d/a.png' }], spawnImpl: (b, a) => { a2 = a; return c2; } });
  assert.deepEqual(a2.slice(0, 5), ['exec', 'resume', 'T1', '-i', '/d/a.png']);
});

test('the Codex launcher in runners.mjs maps just the upload files read-only', async () => {
  const { buildChatRunners } = await import('../core/engines/runners.mjs');
  const home = mkdtempSync(join(tmpdir(), 'home-')), data = join(home, 'data');
  mkdirSync(join(home, '.config/opencode'), { recursive: true }); writeFileSync(join(home, '.config/opencode/opencode.json'), '{"provider":{}}');
  const r = buildChatRunners({ home, dataDir: data, cwd: join(data, 'cwd'), cfgDir: home, shellMcp: { url: 'http://x/mcp', tokens: { claude: 'a', codex: 'b', opencode: 'c' } }, toolNames: [] });
  assert.deepEqual(r.info.map((i) => [i.id, i.attach]), [['claude-code', 'native'], ['codex', 'path'], ['opencode', 'text'], ['qwen', 'text'], ['agy', 'path'], ['direct-local', 'text']]);
  const runner = r.factories.codex(); let argv; const child = fakeChild(); child.stdout.end();
  runner.start({ prompt: 'p', attachments: [{ kind: 'pdf', path: '/up/main/x.pdf' }], spawnImpl: (b, a) => { argv = a; return child; } });
  const i = argv.indexOf('/up/main/x.pdf'); assert.equal(argv[i - 1], '--ro'); assert.ok(!argv.includes('/up/main'), 'the folder is not mounted, only the file');
});

test('a chat holds up to the per-chat cap of uploads, then says why and how to make room; expiry makes room again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'att-')); let now = Date.parse('2026-11-01T00:00:00Z'); const s = new AttachmentStore({ dir, now: () => now });
  assert.ok(LIMITS.perSession >= 200, 'a normal fortnight of uploads (about 15 a day) fits');
  for (let i = 0; i < LIMITS.perSession; i++) s.save({ bytes: Buffer.from(`note ${i}`), name: `n${i}.txt` });
  assert.throws(() => s.save({ bytes: Buffer.from('one more'), name: 'x.txt' }), (e) => e.status === 429 && /14 days/.test(e.message) && new RegExp(String(LIMITS.perSession)).test(e.message));
  now += 15 * 86400e3; assert.equal(s.sweep(14), LIMITS.perSession); assert.ok(s.save({ bytes: Buffer.from('fresh'), name: 'y.txt' }).id, 'room again after the 14 day sweep');
});

test('vision (OpenCode on the local model): the image is handed over and the prompt says it is shown; text files still go inline', async () => {
  const t = await boot([{ id: 'oc-vision', label: 'OpenCode', klass: 'local', attach: 'vision', ok: true }]);
  const img = (await t.upload('ui-1', 'chart.png', PNG)).body, txt = (await t.upload('ui-1', 'notes.csv', Buffer.from('a,b\n1,2\n'))).body;
  const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'what is this?', runner: 'oc-vision', attachments: [img.id, txt.id] }); assert.equal(r.status, 202); await t.settle();
  const run = t.log[0];
  assert.deepEqual(run.attachments.map((a) => [a.kind, a.name]), [['image', 'chart.png']], 'only the image is handed over as a file'); assert.ok(existsSync(run.attachments[0].path));
  assert.match(run.prompt, /"chart\.png".*shown to you as an image/s); assert.doesNotMatch(run.prompt, /You cannot see images/);
  assert.match(run.prompt, /a,b\n1,2/, 'the text file is inline, as for the text-only local engine');
  const user = (await t.tail('ui-1')).find((e) => e.type === 'message' && e.data.role === 'user');
  assert.equal(user.data.attachments.find((a) => a.id === img.id).note, undefined, 'no "cannot see images" note on the screen');
  t.close();
});

test('vision on an engine that counts as cloud (OpenCode with a cloud model in Engine roles) falls back to text: no image is sent', async () => {
  const t = await boot([{ id: 'oc-cloud', label: 'OpenCode', klass: 'cloud', attach: 'vision', ok: true }]);
  const img = (await t.upload('ui-1', 'chart.png', PNG)).body;
  const r = await t.call('ui-1', 'POST', '/chat/send', { text: 'what is this?', runner: 'oc-cloud', attachments: [img.id] }); assert.equal(r.status, 202); await t.settle();
  const run = t.log[0];
  assert.equal(run.attachments, undefined, 'no file is handed over'); assert.match(run.prompt, /"chart\.png".*You cannot see images/s);
  t.close();
});

test('the engines-container OpenCode gets image paths as plain files on the local model, and none on a cloud model', async () => {
  const { buildChatRunners } = await import('../core/engines/runners.mjs');
  const home = mkdtempSync(join(tmpdir(), 'home-')), data = join(home, 'data'), spawned = [];
  const engines = { status: { opencode: { installed: true } }, spawn: (bin, args, opts) => { const c = fakeChild(); let sent = ''; c.stdin.on('data', (d) => { sent += d; }); spawned.push({ bin, opts, sent: () => sent }); return c; } };
  const r = buildChatRunners({ home, dataDir: data, cwd: join(data, 'cwd'), cfgDir: home, localModel: { baseUrl: 'http://local/v1', model: 'm' }, engines, shellMcp: { url: 'http://x/mcp', tokens: { claude: 'a', codex: 'b', opencode: 'c' } }, toolNames: [] });
  assert.equal(r.info.find((i) => i.id === 'opencode').attach, 'vision');
  const atts = [{ kind: 'image', name: 'a.png', mime: 'image/png', path: '/up/main/a.png' }, { kind: 'pdf', name: 'b.pdf', mime: 'application/pdf', path: '/up/main/b.pdf' }];
  r.factories.opencode().start({ prompt: 'p', attachments: atts });
  const local = spawned[0], files = local.opts.files.map((f) => f.path);
  assert.ok(files.every((f) => typeof f === 'string'), `file paths are strings: ${JSON.stringify(files)}`);
  assert.ok(files.includes('/up/main/a.png') && !files.includes('/up/main/b.pdf'), 'the image is copied in, the PDF is not');
  assert.deepEqual(JSON.parse(local.sent().trim()).attachments, [{ name: 'a.png', mime: 'image/png', path: '/up/main/a.png' }]);
  r.factories.opencode().start({ prompt: 'p', model: 'openrouter/some-cloud-model', attachments: atts });
  const cloud = spawned[1];
  assert.ok(!cloud.opts.files.some((f) => f.path.startsWith('/up/')), 'a cloud model gets no image file'); assert.equal(JSON.parse(cloud.sent().trim()).attachments, undefined);
});

test('the engines-container Antigravity (agy) ships attachment files, allows read_file on uploads, and points agy at image paths', async () => {
  const { buildChatRunners } = await import('../core/engines/runners.mjs');
  const home = mkdtempSync(join(tmpdir(), 'home-')), data = join(home, 'data'), spawned = [];
  const engines = { status: { agy: { installed: true, loggedIn: true } }, spawn: (bin, args, opts) => { const c = fakeChild(); c.stdout.end(); spawned.push({ bin, args, opts }); return c; } };
  const r = buildChatRunners({ home, dataDir: data, cwd: join(data, 'cwd'), cfgDir: home, engines, shellMcp: { url: 'http://x/mcp', tokens: { claude: 'a', codex: 'b', opencode: 'c', qwen: 'd', agy: 'e' } }, toolNames: [] });
  assert.equal(r.info.find((i) => i.id === 'agy').attach, 'path');
  const imgPath = `${data}/uploads/main/a.png`, pdfPath = `${data}/uploads/main/b.pdf`;
  r.factories.agy().start({ prompt: 'what is this?', attachments: [{ kind: 'image', name: 'a.png', mime: 'image/png', path: imgPath }, { kind: 'pdf', name: 'b.pdf', mime: 'application/pdf', path: pdfPath }] });
  const first = spawned[0];
  assert.equal(first.bin, 'agy');
  const files = first.opts.files.map((f) => f.path);
  assert.ok(files.includes(imgPath) && files.includes(pdfPath), 'attached files are copied into the container for the run');
  assert.equal(first.opts.files.find((f) => f.path === imgPath).keep, undefined, 'attachments are temporary, not kept');
  const settings = JSON.parse(Buffer.from(first.opts.files.find((f) => f.path.endsWith('/settings.json')).b64, 'base64').toString());
  assert.ok(settings.permissions.allow.includes(`read_file(${data}/uploads)`), 'agy is allowed to read_file uploaded attachments');
  const promptArg = first.args[first.args.indexOf('-p') + 1];
  assert.match(promptArg, /read_file/);
  assert.ok(promptArg.includes(imgPath), 'image path is named in the prompt so agy inspects it');
  assert.ok(!promptArg.includes(pdfPath), 'non-image path is not duplicated in the image note');
  // Resumed turn with an image also includes the image path; a turn with no attachments leaves prompt unchanged.
  r.factories.agy().start({ prompt: 'and this?', resume: 'conv-1', attachments: [{ kind: 'image', name: 'a.png', mime: 'image/png', path: imgPath }] });
  assert.ok(spawned[1].args[spawned[1].args.indexOf('-p') + 1].includes(imgPath));
  r.factories.agy().start({ prompt: 'plain text' });
  assert.equal(spawned[2].args[spawned[2].args.indexOf('-p') + 1], 'plain text');
});

test('a screen that can ask is asked about an unanswered document instead of being refused', async () => {
  const t = await boot();
  const txt = (await t.upload('ui-1', 'irb-plan.txt', Buffer.from('Research plan, no records.'))).body;
  const asked = await t.call('ui-1', 'POST', '/chat/send', { text: 'read this', runner: 'claude-code', attachments: [txt.id], canAsk: true });
  assert.equal(asked.status, 409); assert.equal(asked.body.needsAnswer, 'files'); assert.match(asked.body.error, /irb-plan\.txt/);
  assert.equal(t.log.length, 0);
  const sent = await t.call('ui-1', 'POST', '/chat/send', { text: 'read this', runner: 'claude-code', attachments: [txt.id], canAsk: true, studentAnswer: 'no' });
  assert.equal(sent.status, 202, JSON.stringify(sent.body)); await t.settle();
  assert.equal(t.log.length, 1);
  t.close();
});
