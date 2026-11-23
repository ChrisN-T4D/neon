import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOcrService, LIMITS } from '../memory/ocr-service.mjs';
import { createOcr } from '../memory/ocr.mjs';
import { extractText, IMAGE, BINARY } from '../memory/extract.mjs';
import { createImporter } from '../memory/ingest.mjs';

const TOKEN = 'ocr-token-0123456789abcdef';
const PDF = Buffer.from('%PDF-1.4\n% a scan\n');

// A stand-in for pdfinfo, pdftoppm and tesseract: records what was run, draws "pages" into the work folder, reads them back as text.
function toolchain({ pages = 3, text = (p) => `Text of page ${p}`, pad = false, tesseractFails = null, pdfinfoFails = false, slow = 0 } = {}) {
  const calls = [], dirs = [];
  const exec = async (cmd, args, opts) => {
    calls.push({ cmd, args: [...args], env: opts.env, timeout: opts.timeout, cwd: opts.cwd }); dirs.push(opts.cwd);
    if (slow) await new Promise((r) => setTimeout(r, slow));
    if (cmd === 'pdfinfo') { if (pdfinfoFails) throw Object.assign(new Error('Syntax Error'), { stderr: 'Syntax Error: not a pdf' }); return { stdout: `Title: x\nPages:           ${pages}\n`, stderr: '' }; }
    if (cmd === 'pdftoppm') { const p = Number(args[args.indexOf('-f') + 1]); writeFileSync(join(opts.cwd, `pg-${pad ? String(p).padStart(2, '0') : p}.png`), 'PNG'); return { stdout: '', stderr: '' }; }
    if (cmd === 'tesseract') { if (tesseractFails) throw Object.assign(new Error(tesseractFails.message ?? 'x'), { stderr: tesseractFails.stderr ?? '' }); const png = args[0]; return { stdout: png === 'in.img' ? 'A picture of text, read aloud.' : text(Number(/pg-0*(\d+)\.png/.exec(png)[1])), stderr: '' }; }
    throw new Error(`unexpected ${cmd}`);
  };
  return { exec, calls, dirs };
}
const service = (o = {}, svc = {}) => { const t = toolchain(o); return { ...t, s: createOcrService({ token: TOKEN, exec: t.exec, ...svc }) }; };

// ---------- the service
test('ocr service: a scanned PDF is drawn page by page at a bounded size and read; only the pages asked for, only as many as the cap allows', async () => {
  const { s, calls } = service({ pages: 8 });
  const all = await s.recognize(PDF, { kind: 'pdf', pages: [6, 2, 2, 99, 0], lang: 'eng', max: 60 });
  assert.deepEqual(all, { pages: { 2: 'Text of page 2', 6: 'Text of page 6' }, total: 8, read: 2, truncated: false, lang: 'eng' });
  const drawn = calls.filter((c) => c.cmd === 'pdftoppm'); assert.deepEqual(drawn.map((c) => c.args[c.args.indexOf('-f') + 1]), ['2', '6']);
  for (const c of drawn) { assert.ok(c.args.includes('-scale-to') && c.args[c.args.indexOf('-scale-to') + 1] === String(LIMITS.pageSide), 'a page is drawn at a bounded size, whatever its stated dimensions'); assert.ok(c.args.includes('-gray')); }
  const t = calls.find((c) => c.cmd === 'tesseract'); assert.deepEqual(t.args, ['pg-2.png', 'stdout', '-l', 'eng', '--psm', '3']);
  const capped = await s.recognize(PDF, { kind: 'pdf', max: 3 }); assert.deepEqual([capped.read, capped.truncated, Object.keys(capped.pages)], [3, true, ['1', '2', '3']]);
  assert.equal((await s.recognize(PDF, { kind: 'pdf', max: 100000 })).read, 8, 'the cap cannot be raised past what the service allows'); assert.equal(LIMITS.maxPages, 60);
});

test('ocr service: Poppler numbers its files with padding on long documents, and the page is found either way', async () => {
  const { s } = service({ pages: 12, pad: true });
  assert.deepEqual((await s.recognize(PDF, { kind: 'pdf', pages: [3, 11] })).pages, { 3: 'Text of page 3', 11: 'Text of page 11' });
});

test('ocr service: tools run with argument lists and a small fixed environment, and every job\'s folder is removed, even when it fails', async () => {
  const removed = [], made = [];
  const t = toolchain({ pages: 2 }), s = createOcrService({ token: TOKEN, exec: t.exec, makeDir: () => { const d = mkdtempSync(join(tmpdir(), 'ocrt-')); made.push(d); return d; }, removeDir: (d) => { removed.push(d); rmSync(d, { recursive: true, force: true }); } });
  await s.recognize(PDF, { kind: 'pdf' }); await assert.rejects(() => createOcrService({ token: TOKEN, exec: toolchain({ pdfinfoFails: true }).exec, makeDir: () => { const d = mkdtempSync(join(tmpdir(), 'ocrt-')); made.push(d); return d; }, removeDir: (d) => { removed.push(d); rmSync(d, { recursive: true, force: true }); } }).recognize(PDF, { kind: 'pdf' }), (e) => e.status === 400);
  assert.deepEqual(removed.sort(), made.sort()); assert.ok(made.every((d) => !existsSync(d)));
  for (const c of t.calls) { assert.deepEqual(Object.keys(c.env).sort(), ['LANG', 'OMP_THREAD_LIMIT', 'PATH']); assert.ok(c.args.every((a) => typeof a === 'string') && c.timeout <= 60_000, 'every step has a time limit'); assert.ok(!c.args.some((a) => /[;&|`$]/.test(a)), 'nothing is a shell string'); }
  assert.ok(!JSON.stringify(t.calls.map((c) => c.env)).match(/TOKEN|SECRET|KEY/));
});

test('ocr service: a picture goes straight to Tesseract; bad input is refused in words', async () => {
  const { s, calls } = service();
  assert.deepEqual(await s.recognize(Buffer.from('JPEGDATA'), { kind: 'image', lang: 'eng+deu' }), { pages: { 1: 'A picture of text, read aloud.' }, total: 1, read: 1, truncated: false, lang: 'eng+deu' });
  assert.deepEqual(calls.at(-1).args, ['in.img', 'stdout', '-l', 'eng+deu', '--psm', '3']);
  const bad = (o, buf = PDF) => assert.rejects(() => s.recognize(buf, o), (e) => e.status === 400 || e.status === 413);
  await bad({ kind: 'exe' }); await bad({ lang: 'eng; rm -rf /' }); await bad({ lang: '../../etc' }); await bad({ lang: 'ENG' }); await bad({}, Buffer.alloc(0)); await bad({ kind: 'pdf' }, Buffer.from('this is not a pdf at all'));
  await assert.rejects(() => service({}, { limits: { ...LIMITS, upload: 10 } }).s.recognize(PDF, { kind: 'pdf' }), (e) => e.status === 413 && /over/.test(e.message));
  assert.throws(() => createOcrService({ token: 'short' }), /too short/);
});

test('ocr service: a language that is not installed, a PDF that is damaged, and a page that will not draw each get a plain answer', async () => {
  await assert.rejects(() => service({}, { languages: ['eng'] }).s.recognize(PDF, { lang: 'deu' }), (e) => e.status === 400 && /"deu" is not installed/.test(e.message));
  await assert.rejects(() => service({ tesseractFails: { stderr: 'Error opening data file /usr/share/tessdata/deu.traineddata\nFailed loading language \'deu\'' } }).s.recognize(PDF, { lang: 'deu' }), (e) => e.status === 400 && /"deu" is not installed/.test(e.message));
  await assert.rejects(() => service({ pdfinfoFails: true }).s.recognize(PDF, {}), (e) => e.status === 400 && /not a readable PDF/.test(e.message));
  await assert.rejects(() => service({ pages: 0 }).s.recognize(PDF, {}), (e) => /no pages/.test(e.message));
  const noDraw = createOcrService({ token: TOKEN, exec: async (cmd) => { if (cmd === 'pdfinfo') return { stdout: 'Pages: 2' }; throw new Error('boom'); } });
  await assert.rejects(() => noDraw.recognize(PDF, {}), (e) => e.status === 422 && /page 1 could not be drawn/.test(e.message));
  await assert.rejects(() => service({ tesseractFails: { message: 'segfault' } }).s.recognize(PDF, {}), (e) => e.status === 422 && /page 1 could not be read/.test(e.message));
});

test('ocr service: one job at a time, in order, and a full queue says busy instead of piling up', async () => {
  const order = []; let active = 0, most = 0;
  const exec = async (cmd, args, opts) => { if (cmd === 'pdfinfo') { active++; most = Math.max(most, active); order.push(`start ${opts.cwd.slice(-4)}`); await new Promise((r) => setTimeout(r, 15)); active--; return { stdout: 'Pages: 1' }; } if (cmd === 'pdftoppm') writeFileSync(join(opts.cwd, 'pg-1.png'), 'x'); return { stdout: 'text' }; };
  const s = createOcrService({ token: TOKEN, exec, limits: { ...LIMITS, queue: 3 } });
  const jobs = [1, 2, 3].map(() => s.recognize(PDF, { kind: 'pdf' }));
  await assert.rejects(() => s.recognize(PDF, { kind: 'pdf' }), (e) => e.status === 429 && /busy/.test(e.message));
  await Promise.all(jobs); assert.equal(most, 1, 'never two at once'); assert.equal(order.length, 3);
  assert.ok((await s.recognize(PDF, { kind: 'pdf' })).read === 1, 'and it takes work again once the queue drains');
});

test('ocr service over HTTP: the token is checked first, uploads are limited as they stream, and the answers are JSON', async () => {
  const { s } = service({ pages: 2 }); const srv = createServer((req, res) => s.handle(req, res)); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (path, body, headers = { authorization: `Bearer ${TOKEN}` }) => fetch(base + path, { method: 'POST', headers, body });
  try {
    assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true });
    assert.equal((await post('/ocr', PDF, {})).status, 401); assert.equal((await post('/ocr', PDF, { authorization: 'Bearer nope' })).status, 401); assert.equal((await post('/ocr', PDF, { authorization: `Bearer ${TOKEN}x` })).status, 401);
    assert.equal((await fetch(`${base}/ocr`)).status, 404); assert.equal((await fetch(`${base}/nothing`)).status, 404);
    const ok = await post('/ocr?kind=pdf&pages=2&lang=eng&max=5', PDF); assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { pages: { 2: 'Text of page 2' }, total: 2, read: 1, truncated: false, lang: 'eng' });
    const bad = await post('/ocr?lang=%3Bls', PDF); assert.equal(bad.status, 400); assert.match((await bad.json()).error, /language code/);
    const wrongType = await post('/ocr', Buffer.from('plain text, not a pdf')); assert.equal(wrongType.status, 400);
    const small = service({}, { limits: { ...LIMITS, upload: 1000 } }); const srv2 = createServer((req, res) => small.s.handle(req, res)); await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
    const big = await fetch(`http://127.0.0.1:${srv2.address().port}/ocr`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: Buffer.alloc(5000, 1) }); assert.equal(big.status, 413); srv2.closeAllConnections(); srv2.close();
  } finally { srv.closeAllConnections(); srv.close(); }
});

// ---------- the client
test('ocr client: asks if the container is there (and remembers for a moment), and turns every failure into a code the page can explain', async () => {
  let t = 1000, health = true, calls = 0;
  const fetchImpl = async (url, init) => { calls++; if (url.endsWith('/health')) { if (!health) throw new Error('refused'); return { ok: true, json: async () => ({ ok: true }) }; } return fetchImpl.next(url, init); };
  const c = createOcr({ url: 'http://ocr:8795/', token: TOKEN, fetchImpl, now: () => t, languages: 'eng+deu' });
  assert.equal(await c.available(), true); assert.equal(await c.available(), true); assert.equal(calls, 1, 'cached');
  t += 16000; health = false; assert.equal(await c.available(), false);
  assert.equal(await createOcr({ url: 'http://ocr:8795', token: '' }).available(), false); assert.equal(await createOcr({ url: '', token: TOKEN }).available(), false);
  let seen; fetchImpl.next = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ pages: { 2: 'x' }, total: 3, read: 1, truncated: false }) }; };
  assert.deepEqual((await c.recognize(Buffer.from('PDF'), { kind: 'pdf', pages: [2, 5], max: 10 })).pages, { 2: 'x' });
  assert.equal(seen.url, 'http://ocr:8795/ocr?kind=pdf&lang=eng%2Bdeu&max=10&pages=2%2C5'); assert.equal(seen.init.headers.authorization, `Bearer ${TOKEN}`); assert.equal(seen.init.method, 'POST');
  const code = async (status, error) => { fetchImpl.next = async () => ({ ok: false, status, json: async () => ({ error }) }); return c.recognize(Buffer.from('x')).catch((e) => e); };
  for (const [status, expect] of [[401, 'unavailable'], [413, 'too-large'], [429, 'busy'], [504, 'timeout'], [400, 'invalid'], [422, 'invalid']]) assert.equal((await code(status, 'why')).code, expect, String(status));
  assert.match((await code(401, '')).message, /refused Neon's token/);
  fetchImpl.next = async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); }; assert.equal((await c.recognize(Buffer.from('x')).catch((e) => e)).code, 'timeout');
  fetchImpl.next = async () => { throw new Error('ECONNREFUSED'); }; assert.equal((await c.recognize(Buffer.from('x')).catch((e) => e)).code, 'unavailable');
  await assert.rejects(() => createOcr({ url: 'http://x', token: '' }).recognize(Buffer.from('x')), (e) => e.code === 'unavailable');
});

// ---------- reading scans through extractText
const ocrWith = (pages, o = {}) => ({ available: async () => o.available ?? true, recognize: async (buf, opts) => { if (o.fail) throw o.fail; o.asked = opts; return { pages, total: 9, read: Object.keys(pages).length }; } });
const pdfOf = (parts, extra = {}) => ({ runPdf: async () => ({ pages: parts.length, read: parts.length, text: parts.join('\n\n'), parts, blank: parts.map((t, i) => (t.trim() ? 0 : i + 1)).filter(Boolean), ...extra }) });

test('scans: a PDF with no text layer is read by OCR, with a note that it may contain mistakes', async () => {
  const o = { asked: null }; const r = await extractText('scan.pdf', PDF, { ...pdfOf(['', '', '']), ocr: ocrWith({ 1: 'First scanned page text here.', 2: 'Second scanned page text here.', 3: 'Third scanned page text here.' }, o) });
  assert.equal(r.text, 'First scanned page text here.\n\nSecond scanned page text here.\n\nThird scanned page text here.'); assert.match(r.note, /^3 pages read with OCR \(text recognition can make mistakes; check anything that matters\)$/);
  assert.deepEqual(o.asked, { kind: 'pdf', pages: [1, 2, 3], max: 60 });
});

test('scans: a PDF with some real text keeps it, and only the blank pages are sent to OCR, merged back in order', async () => {
  const o = { asked: null }; const r = await extractText('mixed.pdf', PDF, { ...pdfOf(['Typed page one with a real text layer.', '', 'Typed page three, also real text.', '']), ocr: ocrWith({ 2: 'Scanned page two, read by OCR.', 4: 'Scanned page four, read by OCR.' }, o) });
  assert.equal(r.text, 'Typed page one with a real text layer.\n\nScanned page two, read by OCR.\n\nTyped page three, also real text.\n\nScanned page four, read by OCR.'); assert.deepEqual(o.asked.pages, [2, 4]);
  assert.match(r.note, /2 pages read with OCR/);
});

test('scans: without the OCR container a scan is reported (a mixed PDF keeps its typed pages and says which were skipped), and OCR that finds nothing says so', async () => {
  const none = (extra = {}) => ({ ocr: null, ...extra });
  assert.match((await extractText('scan.pdf', PDF, { ...pdfOf(['', '']), ...none() })).reason, /no selectable text \(2 pages\): it looks like a scan, and reading scans needs the OCR container, which is not running here/);
  assert.match((await extractText('scan.pdf', PDF, { ...pdfOf(['', '']), ocr: ocrWith({}, { available: false }) })).reason, /OCR container, which is not running here/);
  const mixed = await extractText('mixed.pdf', PDF, { ...pdfOf(['Typed page with plenty of real text on it.', '', '']), ...none() }); assert.match(mixed.text, /^Typed page with plenty/); assert.match(mixed.note, /2 pages have no text \(scans\) and were skipped: reading scans needs the OCR container/);
  assert.match((await extractText('blank.pdf', PDF, { ...pdfOf(['', '']), ocr: ocrWith({ 1: '  ', 2: '' }) })).reason, /has no readable text \(2 pages\): OCR found nothing on any of its scanned pages/);
  assert.match((await extractText('blank.pdf', PDF, { ...pdfOf(['']), ocr: ocrWith({ 1: '' }) })).reason, /OCR found nothing on the scanned page/);
});

test('scans: OCR failing, being busy or too slow is a reason (or a note beside real text), never a crash or an empty success', async () => {
  const fail = (code, message = 'x') => ({ ...pdfOf(['', '']), ocr: ocrWith({}, { fail: Object.assign(new Error(message), { code }) }) });
  assert.match((await extractText('s.pdf', PDF, fail('busy'))).reason, /OCR container is busy, try again/); assert.match((await extractText('s.pdf', PDF, fail('timeout'))).reason, /took too long/); assert.match((await extractText('s.pdf', PDF, fail('unavailable', 'the OCR container did not answer'))).reason, /cannot be read here \(the OCR container did not answer\)/);
  const typed = await extractText('m.pdf', PDF, { ...pdfOf(['Typed page with plenty of real text on it.', '']), ocr: ocrWith({}, { fail: Object.assign(new Error('the OCR container did not answer'), { code: 'unavailable' }) }) });
  assert.match(typed.text, /Typed page/); assert.match(typed.note, /the scanned pages could not be read by OCR \(the OCR container did not answer\)/);
});

test('scans: only the first 60 scanned pages are read in one go, and the rest are named in the note', async () => {
  const parts = Array.from({ length: 75 }, () => ''), pages = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 1, `Scanned page number ${i + 1} text.`])), o = {};
  const r = await extractText('big.pdf', PDF, { ...pdfOf(parts), ocr: ocrWith(pages, o) });
  assert.equal(o.asked.pages.length, 60); assert.match(r.note, /60 pages read with OCR/); assert.match(r.note, /15 scanned pages past the first 60 were not read/);
  const few = {}; await extractText('big.pdf', PDF, { ...pdfOf(parts), ocr: ocrWith(pages, few), maxOcrPages: 10 }); assert.equal(few.asked.pages.length, 10);
});

test('pictures: read by OCR when it is there, refused with the reason when it is not, and a picture with no text is said to have none', async () => {
  assert.ok(IMAGE.test('Scan.JPG') && IMAGE.test('a.tiff') && IMAGE.test('b.png') && !IMAGE.test('c.gif') && BINARY.test('x.jpeg') && BINARY.test('x.pdf'));
  const r = await extractText('Whiteboard.jpg', Buffer.from('JPEG'), { ocr: ocrWith({ 1: 'Ship on Thursdays. Rollback is always allowed.' }) });
  assert.equal(r.text, 'Ship on Thursdays. Rollback is always allowed.'); assert.match(r.note, /read with OCR \(text recognition can make mistakes/);
  assert.match((await extractText('a.png', Buffer.from('x'), { ocr: null })).reason, /is a picture, and reading scans needs the OCR container, which is not running here/);
  assert.match((await extractText('a.png', Buffer.from('x'), { ocr: ocrWith({ 1: 'ab' }) })).reason, /has no readable text in it \(OCR found nothing/);
  assert.match((await extractText('a.png', Buffer.from('x'), { ocr: ocrWith({}, { fail: Object.assign(new Error('bad picture'), { code: 'invalid' }) }) })).reason, /is not a readable picture \(bad picture\)/);
});

test('import: a picture of text is accepted as an upload, read by the extractor, and the OCR caution is shown with the notes', async () => {
  const notes = new Map(), inbox = new Map(); let n = 0;
  const imp = createImporter({ curator: { index: async () => [], list: async () => [], approve: async () => '' }, propose: async (note) => { inbox.set(`20261123-0000${++n}-x`, note); return `proposed 20261123-0000${n}-x; waiting`; },
    extract: async (name) => ({ text: `Text read from ${name}. It is long enough to keep.`, note: 'read with OCR (text recognition can make mistakes; check anything that matters)' }) });
  const s = await imp.start({ files: [{ name: 'Whiteboard.jpg', data: Buffer.from('JPEG').toString('base64') }, { name: 'clip.gif', data: Buffer.from('G').toString('base64') }], mode: 'asis' });
  assert.equal(s.total, 1); const end = await (async () => { for (let i = 0; i < 200; i++) { const x = imp.status(); if (!x.running) return x; await new Promise((r) => setImmediate(r)); } })();
  assert.deepEqual([...inbox.values()].filter((m) => m.title === 'Whiteboard').length, 1, 'the picture became a note (the other waiting note is the vault\'s conventions)'); assert.match(end.problems.join(' | '), /Whiteboard\.jpg: read with OCR \(text recognition can make mistakes/); assert.equal(end.notes.proposed, 1);
});

// ---------- how it is packaged
test('packaging: Memory brings the OCR container, locked down, and the image has the tools', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  const manifest = JSON.parse(read('modules/memory/module.json')); assert.deepEqual(manifest.compose.services, ['memq', 'qmd', 'ocr']); assert.ok(manifest.compose.secrets.files.includes('ocr_token'));
  for (const file of ['compose.yaml', 'compose.side-memory.yaml']) {
    const text = read(file), block = /\n  ocr:[\s\S]*?(?=\n  [a-z][\w-]*:|\nnetworks:|\nvolumes:|$)/.exec(text)?.[0] ?? ''; assert.ok(block, `${file} defines ocr`);
    for (const must of ['profiles: [memory]', 'NEON_ROLE: ocr', 'networks: [ocr-net]', 'read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true', 'mem_limit:', 'pids_limit:', './secrets/memory/ocr_token:/run/secrets/ocr/token:ro']) assert.ok(block.includes(must), `${file}: ${must}`);
    assert.ok(!/secrets\/memory:\/|secrets\/neon|\/var\/run\/docker|egress|\/home\/neon|workspace/.test(block), `${file}: the OCR container holds nothing else of Neon's`);
    assert.match(text, /ocr-net:[^\n]*\n\s+internal: true/, `${file}: the network has no route out`);
  }
  assert.match(read('docker/Dockerfile'), /poppler-utils tesseract-ocr/); assert.match(read('docker/Dockerfile'), /ARG OCR_LANGS="eng"/); assert.match(read('docker/entrypoint.sh'), /ocr\)\n\s+exec node "\$APP\/bin\/ocr-server\.mjs"/);
  assert.match(read('neon'), /for n in mcp_token curator_token ocr_token; do secret_file/);
});
