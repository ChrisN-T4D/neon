// The `ocr` container's service: reads the text out of a scanned PDF or a picture with Poppler (renders a page) and Tesseract (reads it).
// It exists so that native code parsing files from anywhere never runs where Neon's secrets are: the container has no secrets but one shared token,
// a read-only filesystem, an internal-only network and memory limits (compose.yaml). Everything here is bounded too: one job at a time, a size limit
// on the upload, a cap on the pixels of a page (so a huge page cannot exhaust memory), a time limit on every step, and no shell anywhere.
//
//   GET  /health                       -> { ok: true }            (no sign-in; says nothing)
//   POST /ocr?kind=pdf|image&pages=1,3&lang=eng&max=60   body = the file   (Authorization: Bearer <token>)
//        -> { pages: { "1": "text", ... }, total, read, truncated, lang }
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';

export const LIMITS = Object.freeze({ upload: 30_000_000, maxPages: 60, pageSide: 2400, stepMs: 60_000, jobMs: 15 * 60_000, textPerPage: 200_000, queue: 3 });
const LANG = /^[a-z]{3}(_[a-z]+)?(\+[a-z]{3}(_[a-z]+)?)*$/;

const run = (cmd, args, opts) => new Promise((resolve, reject) => execFile(cmd, args, { ...opts, encoding: 'utf8' }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr }))));
const fail = (status, message) => Object.assign(new Error(message), { status });
const clean = (t) => String(t).replace(/\f/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, LIMITS.textPerPage);

export function createOcrService({ token, exec = run, makeDir = () => mkdtempSync(join(tmpdir(), 'ocr-')), removeDir = (d) => rmSync(d, { recursive: true, force: true }), limits = LIMITS, languages = null } = {}) {
  if (!token || String(token).length < 20) throw new Error('the OCR token is missing or too short');
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C', OMP_THREAD_LIMIT: '2' }; // a small, fixed environment for the tools
  let tail = Promise.resolve(), waiting = 0;

  async function ocrPdf(dir, pages, lang, max) {
    let total;
    try { total = Number(/^Pages:\s+(\d+)/m.exec((await exec('pdfinfo', ['in.pdf'], { cwd: dir, env, timeout: 20_000, maxBuffer: 1_000_000 })).stdout)?.[1]); } catch { throw fail(400, 'that is not a readable PDF'); }
    if (!Number.isInteger(total) || total < 1 || total > 5000) throw fail(400, 'that PDF has no pages Neon can read');
    const want = pages ? [...new Set(pages)].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b) : Array.from({ length: total }, (_, i) => i + 1);
    const todo = want.slice(0, max), out = {}, t0 = Date.now();
    for (const p of todo) {
      if (Date.now() - t0 > limits.jobMs) throw fail(504, 'reading the pages took too long');
      await exec('pdftoppm', ['-f', String(p), '-l', String(p), '-scale-to', String(limits.pageSide), '-gray', '-png', 'in.pdf', 'pg'], { cwd: dir, env, timeout: limits.stepMs, maxBuffer: 1_000_000 }).catch(() => { throw fail(422, `page ${p} could not be drawn (the file may be damaged)`); });
      const png = readdirSync(dir).find((f) => new RegExp(`^pg-0*${p}\\.png$`).test(f)); if (!png) throw fail(422, `page ${p} could not be drawn`);
      out[p] = clean((await exec('tesseract', [png, 'stdout', '-l', lang, '--psm', '3'], { cwd: dir, env, timeout: limits.stepMs, maxBuffer: 8_000_000 }).catch((e) => { throw fail(/Failed loading language|Error opening data file/i.test(`${e.stderr}${e.message}`) ? 400 : 422, /Failed loading language|Error opening data file/i.test(`${e.stderr}${e.message}`) ? `the language "${lang}" is not installed in the OCR container` : `page ${p} could not be read`); })).stdout);
      rmSync(join(dir, png), { force: true });
    }
    return { pages: out, total, read: todo.length, truncated: want.length > todo.length };
  }

  async function ocrImage(dir, lang) {
    const text = clean((await exec('tesseract', ['in.img', 'stdout', '-l', lang, '--psm', '3'], { cwd: dir, env, timeout: limits.stepMs * 2, maxBuffer: 8_000_000 }).catch((e) => { throw fail(/Failed loading language|Error opening data file/i.test(`${e.stderr}${e.message}`) ? 400 : 422, /Failed loading language|Error opening data file/i.test(`${e.stderr}${e.message}`) ? `the language "${lang}" is not installed in the OCR container` : 'that picture could not be read'); })).stdout);
    return { pages: { 1: text }, total: 1, read: 1, truncated: false };
  }

  // One job at a time: a page render and a recognition each use a core and hundreds of MB.
  const job = (fn) => {
    if (waiting >= limits.queue) throw fail(429, 'the OCR container is busy; try again in a moment');
    waiting++; const next = tail.then(fn, fn); tail = next.catch(() => {}).finally(() => { waiting--; });
    return next;
  };

  async function recognize(body, { kind = 'pdf', pages = null, lang = 'eng', max = limits.maxPages } = {}) {
    if (!['pdf', 'image'].includes(kind)) throw fail(400, 'kind must be pdf or image');
    if (!LANG.test(lang) || lang.length > 40) throw fail(400, 'that is not a language code like eng or eng+deu');
    if (languages && !lang.split('+').every((l) => languages.includes(l))) throw fail(400, `the language "${lang}" is not installed in the OCR container`);
    if (!Buffer.isBuffer(body) || !body.length) throw fail(400, 'send the file as the request body');
    if (body.length > limits.upload) throw fail(413, `that file is over ${Math.round(limits.upload / 1_000_000)} MB`);
    if (kind === 'pdf' && body.subarray(0, 1024).indexOf('%PDF-') < 0) throw fail(400, 'that is not a PDF');
    const cap = Math.min(Math.max(Number(max) || limits.maxPages, 1), limits.maxPages);
    return job(async () => {
      const dir = makeDir();
      try { writeFileSync(join(dir, kind === 'pdf' ? 'in.pdf' : 'in.img'), body); return { ...(kind === 'pdf' ? await ocrPdf(dir, pages, lang, cap) : await ocrImage(dir, lang)), lang }; }
      finally { removeDir(dir); }
    });
  }

  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
  const send = (res, status, obj) => { const data = JSON.stringify(obj); res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store' }); res.end(data); };

  // The HTTP side. The body is read with a hard limit, and only after the token has been checked.
  async function handle(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://ocr');
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
      if (req.method !== 'POST' || url.pathname !== '/ocr') return send(res, 404, { error: 'not found' });
      if (!same(String(req.headers.authorization ?? '').replace(/^Bearer /, ''), token)) return send(res, 401, { error: 'unauthorized' });
      const declared = Number(req.headers['content-length']); if (declared > limits.upload) { req.resume(); return send(res, 413, { error: `that file is over ${Math.round(limits.upload / 1_000_000)} MB` }); }
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > limits.upload) { req.destroy(); return send(res, 413, { error: `that file is over ${Math.round(limits.upload / 1_000_000)} MB` }); } chunks.push(c); }
      const q = url.searchParams, list = q.get('pages');
      const pages = list ? list.split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0 && n <= 100000).slice(0, 5000) : null;
      send(res, 200, await recognize(Buffer.concat(chunks), { kind: q.get('kind') ?? 'pdf', pages, lang: q.get('lang') ?? 'eng', max: q.get('max') }));
    } catch (e) { if (!res.headersSent) send(res, e.status ?? 500, { error: e.status ? e.message : 'the OCR container failed on that file' }); else res.destroy(); }
  }

  return { handle, recognize };
}

export const readToken = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return ''; } };
