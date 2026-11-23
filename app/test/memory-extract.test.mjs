import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { deflateRawSync, crc32 } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipEntries, zipRead, docxXmlToText, docxText, extractText, pdfSandbox, defaultRunPdf, BINARY } from '../memory/extract.mjs';
import { createImporter } from '../memory/ingest.mjs';
import { indexDocuments } from '../jobs/kinds/documents.mjs';
import { chunkText } from '../memory/structure.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'neon-extract-'));

// ---- a zip writer for the tests (stored or deflated), so real .docx files can be built without any tool
function makeZip(entries, { method = 8, flags = 0, claim = {} } = {}) {
  const locals = [], central = []; let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const raw = Buffer.from(content), data = method === 8 ? deflateRawSync(raw) : raw, nm = Buffer.from(name), crc = crc32(raw);
    const usize = claim[name] ?? raw.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nm, data); central.push(ch, nm); offset += 30 + nm.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
const W = (body) => `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`;
const P = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const docx = (body, opts) => makeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': W(body) }, opts);

// ---- a real, minimal PDF built here (header, objects, cross-reference table)
function makePdf(textOps, { pages = 1 } = {}) {
  const objs = [];
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ');
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'; objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`; objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  for (let i = 0; i < pages; i++) {
    const stream = `BT /F1 12 Tf ${textOps(i)} ET`;
    objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objs[5 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  }
  let out = '%PDF-1.4\n'; const at = [];
  for (let n = 1; n < objs.length; n++) { at[n] = out.length; out += `${n} 0 obj\n${objs[n]}\nendobj\n`; }
  const xref = out.length; out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${at.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// ---------- Word
test('docx: text, headings, lists, tables, tabs and breaks come out in order, as Markdown-ish text; deleted text does not', () => {
  const xml = W(`${P('Quarterly plan', 'Title')}${P('Goals', 'Heading1')}${P('Ship the import &amp; &lt;b&gt;check&lt;/b&gt; it')}`
    + `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>`
    + `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/></w:pPr><w:r><w:t>Second item</w:t></w:r></w:p>`
    + `<w:p><w:r><w:t>Line one</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>Line two</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>after tab</w:t></w:r></w:p>`
    + `<w:p><w:r><w:t>Kept </w:t></w:r><w:del><w:r><w:delText>deleted words</w:delText></w:r></w:del><w:ins><w:r><w:t>inserted words</w:t></w:r></w:ins></w:p>`
    + `<w:tbl><w:tr><w:tc>${P('Name')}</w:tc><w:tc>${P('Role')}</w:tc></w:tr><w:tr><w:tc>${P('Sam')}</w:tc><w:tc>${P('Teacher')}${P('and builder')}</w:tc></w:tr></w:tbl>`
    + `${P('Sub-goal', 'Heading2')}${P('&#169; 2026 &#x41;')}<w:p/><w:p></w:p>`);
  const text = docxXmlToText(xml);
  assert.equal(text, '# Quarterly plan\n\n# Goals\n\nShip the import & <b>check</b> it\n\n- First item\n- Second item\n\nLine one\nLine two after tab\n\nKept inserted words\n\nName | Role\nSam | Teacher and builder\n\n## Sub-goal\n\n© 2026 A');
  assert.ok(!text.includes('deleted words'));
  assert.equal(docxXmlToText(W('')), '');
});

test('docx: a real zip is read through both zip methods, and the Word text comes out', () => {
  for (const method of [0, 8]) assert.equal(docxText(docx(`${P('Hello', 'Heading1')}${P('World')}`, { method })), '# Hello\n\nWorld');
  const parts = zipEntries(docx(P('x')));
  assert.deepEqual([...parts.keys()], ['[Content_Types].xml', 'word/document.xml']); assert.ok(parts.get('word/document.xml').usize > 0);
});

test('docx: files that are not what they say are refused in words, and a zip bomb is stopped before anything is inflated', async () => {
  const r = async (name, buf) => (await extractText(name, buf)).reason;
  assert.match(await r('a.docx', Buffer.from('plain text, not a zip at all, long enough to look real')), /is not a readable Word \(\.docx\) file \(not a zip file\)/);
  assert.match(await r('a.docx', makeZip({ 'other.xml': '<x/>' })), /no Word document inside/);
  assert.match(await r('a.docx', docx(P('x'), { flags: 1 })), /password-protected/);
  assert.match(await r('a.docx', docx('<w:p/>')), /has no text in it/);
  // the zip says the part is 50 MB: refused without inflating
  assert.match(await r('bomb.docx', makeZip({ 'word/document.xml': W(P('hi')) }, { claim: { 'word/document.xml': 50_000_000 } })), /too large to read safely/);
  // the zip LIES about the size (claims 10 bytes, holds 40 MB of zeros): the inflater is capped, so it fails instead of filling memory
  const bomb = makeZip({ 'word/document.xml': '0'.repeat(40_000_000) }, { claim: { 'word/document.xml': 10 } });
  assert.ok(bomb.length < 200_000, 'it is a small file');
  const before = process.memoryUsage().rss; assert.match(await r('liar.docx', bomb), /would not unpack/); assert.ok(process.memoryUsage().rss - before < 200_000_000, 'memory stayed bounded');
  const cut = docx(P('x')).subarray(0, 40); assert.match(await r('cut.docx', cut), /not a readable Word|zip/);
  const z64 = Buffer.from(docx(P('x'))); z64.writeUInt16LE(0xffff, z64.length - 22 + 10); assert.match(await r('z.docx', z64), /zip64/);
  assert.throws(() => zipRead(docx(P('x')), { flags: 0, method: 99, csize: 1, usize: 1, offset: 0 }), /unsupported zip compression/);
});

// ---------- PDF
test('pdf: what the reader says becomes text, a note, or a plain reason', async () => {
  const run = (o) => ({ runPdf: async () => o });
  assert.deepEqual(await extractText('a.pdf', Buffer.from('x'), run({ pages: 2, read: 2, text: 'A real paragraph of text from the document.' })), { text: 'A real paragraph of text from the document.' });
  assert.deepEqual(await extractText('a.pdf', Buffer.from('x'), run({ pages: 400, read: 300, truncated: true, text: 'Plenty of text here for a note.' })), { text: 'Plenty of text here for a note.', note: 'only the first 300 of 400 pages were read' });
  assert.match((await extractText('scan.pdf', Buffer.from('x'), run({ pages: 12, read: 12, text: '  \n ' }))).reason, /no selectable text \(12 pages\): it looks like a scan, and reading scans needs the OCR container, which is not running here/);
  assert.match((await extractText('a.pdf', Buffer.from('x'), run({ error: 'password' }))).reason, /password-protected/);
  assert.match((await extractText('a.pdf', Buffer.from('x'), run({ error: 'unreadable', message: 'Invalid PDF structure.' }))).reason, /not a readable PDF \(Invalid PDF structure\.\)/);
  for (const [code, re] of [['timeout', /took too long/], ['too-large', /too large/], ['unavailable', /cannot be read here/]]) assert.match((await extractText('a.pdf', Buffer.from('x'), { runPdf: async () => { throw Object.assign(new Error('boom'), { code }); } })).reason, re);
  assert.match((await extractText('old.doc', Buffer.from('x'))).reason, /old Word \(\.doc\) file: open it in Word and save it as \.docx/); assert.match((await extractText('x.xyz', Buffer.from('x'))).reason, /not a type Neon can read/);
  assert.equal((await extractText('a.pdf', Buffer.from('x'), { ...run({ pages: 1, text: 'x'.repeat(5000) }), maxChars: 100 })).text.length, 100);
  assert.ok(BINARY.test('A.PDF') && BINARY.test('b.DOCX') && !BINARY.test('c.doc') && !BINARY.test('d.md'));
});

test('pdf: the reader is started with exactly the permissions it needs and nothing more', () => {
  const s = pdfSandbox({ pdfjsDir: '/app/node_modules/pdfjs-dist', pdfjsUrl: 'file:///app/node_modules/pdfjs-dist/legacy/build/pdf.mjs', script: '/app/app/memory/pdf-child.mjs', execPath: '/usr/bin/node', maxPages: 300 });
  assert.equal(s.cmd, '/usr/bin/node'); assert.deepEqual(s.env, {}, 'an empty environment: no secrets, no tokens');
  assert.deepEqual(s.args, ['--permission', '--allow-fs-read=/app/app/memory/pdf-child.mjs', '--allow-fs-read=/app/node_modules/pdfjs-dist', '--max-old-space-size=768', '/app/app/memory/pdf-child.mjs', 'file:///app/node_modules/pdfjs-dist/legacy/build/pdf.mjs', '300']);
  for (const flag of ['--allow-child-process', '--allow-worker', '--allow-addons', '--allow-wasi', '--allow-fs-write']) assert.ok(!s.args.some((a) => a.startsWith(flag)), `${flag} is never granted`);
  assert.equal(s.args.filter((a) => a.startsWith('--allow-fs-read')).length, 2, 'it may read its own script and the PDF library, nothing else');
});

test('pdf: the sandbox really holds on this Node: the child cannot read your files or start a program', { skip: !process.allowedNodeEnvironmentFlags.has('--permission') }, () => {
  const dir = tmp(), secret = join(dir, 'secret.env'), probe = join(dir, 'probe.mjs'); writeFileSync(secret, 'TOKEN=abc');
  writeFileSync(probe, `import { readFileSync, writeFileSync } from 'node:fs'; import { spawnSync } from 'node:child_process'; import { Worker } from 'node:worker_threads';
const t = (f) => { try { f(); return 'allowed'; } catch (e) { return e.code; } };
console.log(JSON.stringify({ read: t(() => readFileSync(${JSON.stringify(secret)})), write: t(() => writeFileSync(${JSON.stringify(dir)} + '/x', 'x')), spawn: t(() => spawnSync('id')), worker: t(() => new Worker('1', { eval: true })), env: Object.keys(process.env).filter((k) => /TOKEN|SECRET|KEY/.test(k)) }));`);
  try {
    const s = pdfSandbox({ pdfjsDir: dir + '/none', pdfjsUrl: 'x', script: probe });
    const r = spawnSync(s.cmd, s.args.filter((a) => !a.includes('none')).slice(0, -2), { env: { ...s.env }, encoding: 'utf8' });
    const got = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepEqual(got, { read: 'ERR_ACCESS_DENIED', write: 'ERR_ACCESS_DENIED', spawn: 'ERR_ACCESS_DENIED', worker: 'ERR_ACCESS_DENIED', env: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pdf: a real PDF is read through the real sandboxed reader, lines joined and paragraphs kept', async () => {
  const pdf = makePdf(() => '72 700 Td (First paragraph line one.) Tj 0 -14 Td (and it continues here.) Tj 0 -14 Td (and ends on this line.) Tj 0 -44 Td (Second paragraph is apart.) Tj');
  const r = await extractText('plan.pdf', pdf);
  assert.equal(r.reason, undefined); assert.equal(r.text, 'First paragraph line one. and it continues here. and ends on this line.\n\nSecond paragraph is apart.');
  const three = await extractText('three.pdf', makePdf((i) => `72 700 Td (Page ${i + 1} text of the document.) Tj`, { pages: 3 }));
  assert.match(three.text, /Page 1 text of the document\.\n\nPage 2 text of the document\.\n\nPage 3/);
  assert.match((await extractText('bad.pdf', Buffer.from('%PDF-1.4 this is not really a pdf, just a header and then nothing useful at all'))).reason, /not a readable PDF/);
  assert.match((await extractText('blank.pdf', makePdf(() => '72 700 Td () Tj'))).reason, /no selectable text/);
});

test('pdf: a reader that hangs or floods is stopped, and one that cannot start says so', async () => {
  const fake = (script) => () => { const c = new EventEmitter(); c.stdout = new PassThrough(); c.stdin = new PassThrough(); c.killed = false; c.kill = () => { c.killed = true; }; setImmediate(() => script(c)); return c; };
  await assert.rejects(() => defaultRunPdf(Buffer.from('x'), { timeoutMs: 30, spawnImpl: fake(() => {}) }), (e) => e.code === 'timeout' && /took too long/.test(e.message));
  let flooded; await assert.rejects(() => defaultRunPdf(Buffer.from('x'), { spawnImpl: (...a) => { flooded = fake((c) => c.stdout.write('x'.repeat(4_100_000)))(...a); return flooded; } }), (e) => e.code === 'too-large'); assert.equal(flooded.killed, true, 'the child is killed');
  await assert.rejects(() => defaultRunPdf(Buffer.from('x'), { spawnImpl: fake((c) => c.emit('error', new Error('ENOENT'))) }), (e) => e.code === 'unavailable');
  await assert.rejects(() => defaultRunPdf(Buffer.from('x'), { spawnImpl: fake((c) => { c.stdout.write('not json'); c.emit('close'); }) }), (e) => e.code === 'invalid');
  assert.deepEqual(await defaultRunPdf(Buffer.from('x'), { spawnImpl: fake((c) => { c.stdout.write('{"pages":1,"text":"ok"}\n'); c.emit('close'); }) }), { pages: 1, text: 'ok' });
});

test('chunking: one enormous paragraph is cut at sentences or words, never in the middle of one', () => {
  const sentence = 'The hives were inspected and the brood pattern looked healthy. '; const text = sentence.repeat(300);
  const c = chunkText(text, 3000); assert.ok(c.length >= 6 && c.every((x) => x.length <= 3000 && x.endsWith('.'))); assert.equal(c.join(' ').replace(/\s+/g, ' ').trim(), text.trim());
  assert.ok(chunkText('word '.repeat(2000), 1000).every((x) => x.length <= 1000 && !x.endsWith('wor')));
  assert.equal(chunkText('x'.repeat(2500), 1000).join('').length, 2500, 'a block with no break at all is cut hard, losing nothing');
});

// ---------- the importer with PDF and Word files
function fakeVault() {
  const notes = new Map(), inbox = new Map(); let n = 0;
  const dest = (m) => (m.scope === 'global' ? '_global' : m.scope.replace(/^project:/, '')) + '/' + m.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.md';
  return { notes, inbox, curator: { index: async () => [...notes].map(([path, m]) => ({ path, title: m.title, scope: m.scope, kind: m.kind, status: 'active', tier0: !!m.tier0 })), list: async () => [...inbox].map(([id, m]) => ({ id, title: m.title })), approve: async (id) => { const m = inbox.get(id); notes.set(dest(m), m); inbox.delete(id); return `approved -> ${dest(m)}`; } },
    propose: async (note) => { const id = `20261123-0000${String(++n).padStart(2, '0')}-x`; inbox.set(id, { ...note }); return `proposed ${id}; waiting for curator approval`; } };
}
const done = async (imp) => { for (let i = 0; i < 400; i++) { const s = imp.status(); if (!s.running) return s; await new Promise((r) => setImmediate(r)); } throw new Error('did not finish'); };
const b64 = (s) => Buffer.from(s).toString('base64');

test('import: uploaded PDF and Word files are read by the extractor, kept as notes, and the reasons for any it cannot read are given by name', async () => {
  const v = fakeVault(), asked = [];
  const extract = async (name, buf) => { asked.push([name, buf.toString()]); return name === 'scan.pdf' ? { reason: 'has no selectable text (2 pages): it looks like a scan, and Neon cannot read scans yet' } : name === 'Big.pdf' ? { text: 'Long report text that is fine.', note: 'only the first 300 of 400 pages were read' } : { text: `Text of ${name}.` }; };
  const imp = createImporter({ curator: v.curator, propose: v.propose, extract });
  const s = await imp.start({ files: [{ name: 'Report.docx', data: b64('docx-bytes') }, { name: 'scan.pdf', data: b64('scan-bytes') }, { name: 'Big.pdf', data: b64('pdf-bytes') }, { name: 'old.doc', data: b64('x') }, { name: 'notes.md', text: 'Plain note.' }, { name: 'bad.pdf' }, { name: 'pic.png', text: 'x' }], mode: 'asis', scope: 'project:work' });
  assert.equal(s.total, 4); assert.match(s.problems.join(' | '), /2 files were not readable .*PDF, Word/); assert.match(s.problems.join(' | '), /1 old Word \(\.doc\) file cannot be read: open it in Word and save as \.docx/);
  const end = await done(imp);
  assert.equal(end.state, 'done'); assert.deepEqual(asked.map((a) => a[0]).sort(), ['Big.pdf', 'Report.docx', 'scan.pdf'], 'only binaries go to the extractor');
  assert.deepEqual(asked.find((a) => a[0] === 'Report.docx'), ['Report.docx', 'docx-bytes'], 'the bytes arrive decoded');
  assert.deepEqual([...v.inbox.values()].map((m) => m.title).sort(), ['Big', 'Report', 'notes']);
  assert.match(end.problems.join(' | '), /scan\.pdf has no selectable text \(2 pages\)/); assert.match(end.problems.join(' | '), /Big\.pdf: only the first 300 of 400 pages were read/);
  assert.equal(end.notes.skipped, 1); assert.match(end.summary, /3 notes waiting for your review, 1 skipped/);
});

test('import: a PDF or Word file read once is not read again (the ledger is by the file\'s bytes), but one that could not be read is tried again', async () => {
  const v = fakeVault(), dir = tmp(); let calls = 0, scan = true;
  const extract = async (name) => { calls++; return name === 'scan.pdf' && scan ? { reason: 'looks like a scan' } : { text: `Text of ${name}.` }; };
  const imp = createImporter({ curator: v.curator, propose: v.propose, extract, stateFile: join(dir, 's.json') });
  const files = [{ name: 'a.docx', data: b64('AAA') }, { name: 'scan.pdf', data: b64('SCAN') }];
  try {
    await imp.start({ files, mode: 'asis' }); await done(imp); assert.equal(calls, 2);
    scan = false; await imp.start({ files, mode: 'asis' }); const again = await done(imp);
    assert.equal(again.alreadyRead, 1, 'a.docx is remembered'); assert.equal(calls, 3, 'the scan, now readable, is read again'); assert.ok([...v.inbox.values()].some((m) => m.title === 'scan'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('import: workspace folders load each file only when its turn comes, and binaries reach the extractor as bytes', async () => {
  const v = fakeVault(); const loads = [];
  const collect = () => ({ refused: [], held: 0, files: ['Notes/a.md', 'Notes/b.pdf', 'Notes/c.docx'].map((rel) => ({ rel, folder: 'Notes', load: async () => { loads.push(rel); return /\.md$/.test(rel) ? { text: 'A note.' } : { buffer: Buffer.from(`bytes of ${rel}`) }; } })) });
  const imp = createImporter({ curator: v.curator, propose: v.propose, collect, extract: async (name, buf) => ({ text: `${name}: ${buf.toString()}` }) });
  const started = await imp.start({ folders: ['Notes'], mode: 'asis' }); assert.deepEqual(loads, [], 'nothing is read at the start: 50 big PDFs are not held in memory at once');
  assert.equal(started.total, 3); const end = await done(imp);
  assert.deepEqual(loads, ['Notes/a.md', 'Notes/b.pdf', 'Notes/c.docx']); assert.equal(end.notes.proposed, 3);
  assert.match([...v.inbox.values()].find((m) => m.title === 'b').body, /b\.pdf: bytes of Notes\/b\.pdf/);
  const broken = createImporter({ curator: v.curator, propose: v.propose, collect: () => ({ refused: [], held: 0, files: [{ rel: 'Notes/x.md', folder: 'Notes', load: async () => { throw new Error('EACCES'); } }] }) });
  await broken.start({ folders: ['Notes'], mode: 'asis' }); const bad = await done(broken); assert.match(bad.problems[0], /Notes\/x\.md could not be opened \(EACCES\)/);
});

test('import: too-large files and files with no data are refused in words, and a pile of only unreadable files says what Neon does read', async () => {
  const v = fakeVault(); const imp = createImporter({ curator: v.curator, propose: v.propose, extract: async () => ({ text: 'x' }) });
  const huge = Buffer.alloc(12_000_001).toString('base64');
  const s = await imp.start({ files: [{ name: 'Huge.pdf', data: huge }, { name: 'ok.docx', data: b64('z') }], mode: 'asis' }); assert.equal(s.total, 1); assert.match(s.problems.join(' '), /1 file was too large \(over 11\.4\d* MB\)|1 file was too large/); await done(imp);
  await assert.rejects(() => imp.start({ files: [{ name: 'a.pdf', data: '' }, { name: 'b.png', text: 'x' }] }), (e) => e.status === 400 && /Markdown, text, HTML, PDF and Word \(\.docx\)/.test(e.message));
});

// ---------- the Index documents job
test('index documents: PDF and Word files are read for search (cached while unchanged), and any whose text holds a secret is left out', async () => {
  const root = tmp(), out = tmp(), cache = tmp(); mkdirSync(`${root}/notes`, { recursive: true });
  writeFileSync(`${root}/notes/plan.md`, '# Plan'); writeFileSync(`${root}/notes/report.pdf`, 'PDFBYTES'); writeFileSync(`${root}/notes/memo.docx`, 'DOCXBYTES'); writeFileSync(`${root}/notes/leaky.pdf`, 'LEAKY'); writeFileSync(`${root}/notes/scan.pdf`, 'SCAN'); writeFileSync(`${root}/notes/odd.docx`, 'ODD');
  const calls = []; const extract = async (name) => { calls.push(name); return name.endsWith('leaky.pdf') ? { text: 'the admin password: correcthorsebatterystaple99' } : name.endsWith('scan.pdf') ? { reason: 'has no selectable text (1 page): it looks like a scan' } : name.endsWith('odd.docx') ? { reason: 'is not a readable Word (.docx) file' } : { text: `Body of ${name.split('/').pop()}` }; };
  const noop = () => false, run = (ctx = {}) => indexDocuments.run({ settings: { folders: ['notes'] }, ctx: { documents: { root, out, isSecretPath: noop, isStudentPath: noop, extract, cacheDir: cache, ...ctx }, reindex: async () => {} } });
  try {
    const first = await run();
    assert.deepEqual(readdirSync(`${out}/notes`).sort(), ['memo.docx.md', 'plan.md', 'report.pdf.md']); assert.match(readFileSync(`${out}/notes/report.pdf.md`, 'utf8'), /^# report\n\nBody of report\.pdf/);
    assert.match(first.detail, /3 files \(2 PDF or Word\)/); assert.match(first.detail, /1 scanned PDF is not searchable here \(notes\/scan\.pdf\): reading scans takes OCR, which happens when you import them from Settings > Memory > Add to memory/); assert.match(first.detail, /1 left out because they look like they hold a secret \(notes\/leaky\.pdf\)/);
    assert.match(first.detail, /1 PDF or Word file could not be read \(notes\/odd\.docx\)/); assert.equal(calls.length, 5); calls.length = 0;
    await run(); assert.deepEqual(calls.filter((c) => !/scan|odd/.test(c)), [], 'unchanged files come from the cache: nothing is read again'); assert.equal(calls.length, 2, 'only the two unreadable files are retried');
    writeFileSync(`${root}/notes/report.pdf`, 'PDFBYTES-CHANGED v2'); const t = new Date(Date.now() + 5000); utimesSync(`${root}/notes/report.pdf`, t, t); calls.length = 0;
    await run(); assert.ok(calls.some((c) => c.endsWith('report.pdf')) && !calls.some((c) => c.endsWith('memo.docx')), 'a changed file is read again, the others are not');
    assert.ok(readdirSync(cache).every((n) => n.endsWith('.txt')) && readdirSync(cache).length === 3, 'the cache holds what is current (the old version of report.pdf is gone)');
    rmSync(`${root}/notes/memo.docx`); await run(); assert.equal(readdirSync(cache).length, 2, 'a deleted file leaves the cache too');
    const noReader = await indexDocuments.run({ settings: { folders: ['notes'] }, ctx: { documents: { root, out, isSecretPath: noop, isStudentPath: noop }, reindex: async () => {} } });
    assert.deepEqual(readdirSync(`${out}/notes`), ['plan.md'], 'without a reader only text files are copied, as before'); assert.match(noReader.detail, /1 file/);
  } finally { for (const d of [root, out, cache]) rmSync(d, { recursive: true, force: true }); }
});

test('index documents: at most 200 PDF or Word files are read in a run; the rest wait for the next', async () => {
  const root = tmp(), out = tmp(); mkdirSync(`${root}/n`, { recursive: true });
  for (let i = 0; i < 203; i++) writeFileSync(`${root}/n/f${String(i).padStart(3, '0')}.docx`, `d${i}`);
  const noop = () => false;
  try {
    const res = await indexDocuments.run({ settings: { folders: ['n'] }, ctx: { documents: { root, out, isSecretPath: noop, isStudentPath: noop, extract: async () => ({ text: 'text' }) }, reindex: async () => {} } });
    assert.equal(readdirSync(`${out}/n`).length, 200); assert.match(res.detail, /200 files \(200 PDF or Word\)/); assert.match(res.detail, /3 more PDF or Word files wait for the next run \(200 per run\)/);
  } finally { for (const d of [root, out]) rmSync(d, { recursive: true, force: true }); }
});

import { readable, destOf } from '../memory/structure.mjs';
test('titles: a PDF is named by its file, and the parts of a long title stay distinct once memq cuts them to a file name', async () => {
  assert.equal(readable('Spec sheet.pdf', 'Intro line\n# this is a code comment inside the pdf\nmore').title, 'Spec sheet');
  assert.equal(readable('Plan.docx', '# Real Heading\ntext').title, 'Real Heading', 'a Word heading is a real heading');
  const v = fakeVault(); const longTitle = 'This file was automatically generated by the update-mime-database command, do not edit it by hand';
  const text = `${'First section sentence. '.repeat(400)}\n\n${'Second section sentence. '.repeat(400)}\n\n${'Third section sentence. '.repeat(400)}`;
  const imp = createImporter({ curator: v.curator, propose: v.propose, extract: async () => ({ text: `# ${longTitle}\n${text}` }) });
  await imp.start({ files: [{ name: 'Big.docx', data: b64('x') }], mode: 'asis' }); const end = await done(imp);
  const titles = [...v.inbox.values()].map((m) => m.title); assert.ok(titles.length >= 3, `${titles.length} parts`); assert.equal(new Set(titles.map((t) => destOf('global', t))).size, titles.length, 'every part is its own note');
  assert.equal(end.notes.duplicate, 0); assert.ok(titles.every((t) => /\(part \d+\)$/.test(t) && t.length <= 60));
  // and two files whose titles are long and alike are numbered, not dropped
  const w = fakeVault(); const same = 'A very long document title that goes on and on well past the fifty character mark';
  const imp2 = createImporter({ curator: w.curator, propose: w.propose, extract: async (n) => ({ text: 'Body of ' + n }) });
  await imp2.start({ files: [{ name: `${same} one.docx`, data: b64('1') }, { name: `${same} two.docx`, data: b64('2') }, { name: `${same} three.docx`, data: b64('3') }], mode: 'asis' }); const e2 = await done(imp2);
  assert.equal(w.inbox.size, 3); assert.equal(e2.notes.duplicate, 0);
});
