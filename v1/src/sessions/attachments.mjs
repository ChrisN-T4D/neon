import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const LIMITS = {
  image: 5 * 1024 * 1024,
  pdf: 20 * 1024 * 1024,
  docx: 20 * 1024 * 1024,
  text: 1024 * 1024,
  perMessage: 6,
  perSession: 200,
};

export const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'log',
  'yaml', 'yml', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'ts',
  'py', 'sh', 'sql', 'tex', 'bib', 'ini', 'toml', 'r', 'rmd', 'sps', 'syntax',
]);

const IMAGE = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  [DOCX_MIME]: 'docx',
  'text/plain': 'txt',
};

const MAX_XML_BYTES = 30_000_000;
const ID_RE = /^[a-f0-9]{24}$/;

const mb = (n) => `${Math.max(1, Math.round(n / 1048576))} MB`;
const fail = (status, message) => Object.assign(new Error(message), { status });

const u16 = (b, o) => b.readUInt16LE(o);
const u32 = (b, o) => b.readUInt32LE(o);

function zipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22 || u32(buf, 0) !== 0x04034b50) {
    throw Object.assign(new Error('not a zip file'), { code: 'invalid' });
  }
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (u32(buf, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw Object.assign(new Error('the zip directory is missing'), { code: 'invalid' });
  const count = u16(buf, eocd + 10);
  const dirSize = u32(buf, eocd + 12);
  const dirAt = u32(buf, eocd + 16);
  if (count === 0xffff || dirSize === 0xffffffff || dirAt === 0xffffffff) {
    throw Object.assign(new Error('zip64 files are not supported'), { code: 'invalid' });
  }
  if (count > 5000 || dirAt + dirSize > buf.length) {
    throw Object.assign(new Error('the zip directory is not valid'), { code: 'invalid' });
  }
  const out = new Map();
  let p = dirAt;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || u32(buf, p) !== 0x02014b50) {
      throw Object.assign(new Error('the zip directory is damaged'), { code: 'invalid' });
    }
    const nameLen = u16(buf, p + 28);
    const extraLen = u16(buf, p + 30);
    const commentLen = u16(buf, p + 32);
    out.set(buf.toString('utf8', p + 46, p + 46 + nameLen), {
      flags: u16(buf, p + 8),
      method: u16(buf, p + 10),
      csize: u32(buf, p + 20),
      usize: u32(buf, p + 24),
      offset: u32(buf, p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function zipRead(buf, entry, { maxBytes = MAX_XML_BYTES } = {}) {
  if (entry.flags & 1) throw Object.assign(new Error('the file is encrypted'), { code: 'password' });
  if (entry.usize > maxBytes) throw Object.assign(new Error('a part of the file is too large to read safely'), { code: 'too-large' });
  const o = entry.offset;
  if (o + 30 > buf.length || u32(buf, o) !== 0x04034b50) {
    throw Object.assign(new Error('the zip is damaged'), { code: 'invalid' });
  }
  const start = o + 30 + u16(buf, o + 26) + u16(buf, o + 28);
  const data = buf.subarray(start, start + entry.csize);
  if (entry.method === 0) return data;
  if (entry.method !== 8) throw Object.assign(new Error('an unsupported zip compression method'), { code: 'invalid' });
  try {
    return inflateRawSync(data, { maxOutputLength: maxBytes });
  } catch {
    throw Object.assign(new Error('a part of the file would not unpack'), { code: 'invalid' });
  }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
    if (e[0] === '#') {
      const hex = e[1] === 'x' || e[1] === 'X';
      const n = parseInt(hex ? e.slice(2) : e.slice(1), hex ? 16 : 10) || 32;
      return String.fromCodePoint(Math.min(n, 0x10ffff));
    }
    return ENT[e.toLowerCase()] || '';
  });

function docxXmlToText(xml) {
  const tokens = /<w:tbl>|<\/w:tbl>|<w:tr[ >]|<\/w:tr>|<w:tc[ >]|<\/w:tc>|<w:p[ >]|<w:p\/>|<\/w:p>|<w:pStyle w:val="([^"]*)"|<w:numPr>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br[^>]*\/>|<w:cr\/>/g;
  const blocks = [];
  const rows = new Set();
  let para = null;
  let row = null;
  let cell = null;
  let style = '';
  let listed = false;

  const styled = (text) => {
    const h = /^(?:Heading|heading)\s*(\d)$/.exec(style);
    const line = /^Title$/i.test(style)
      ? `# ${text}`
      : h
        ? `${'#'.repeat(Math.min(Number(h[1]), 3))} ${text}`
        : listed || /^List/i.test(style)
          ? `- ${text}`
          : text;
    style = '';
    listed = false;
    return line;
  };

  const endPara = () => {
    if (!para) return;
    const text = para.text.replace(/[ \t]+/g, ' ').trim();
    para = null;
    if (!text) return;
    if (cell) {
      cell.push(text);
      return;
    }
    blocks.push(styled(text));
  };

  let m;
  while ((m = tokens.exec(xml))) {
    const t = m[0];
    if (t === '<w:tbl>' || t === '</w:tbl>') {
      // handled per row
    } else if (t.startsWith('<w:tr')) {
      row = [];
    } else if (t === '</w:tr>') {
      if (row?.length) {
        const line = row.join(' | ');
        blocks.push(line);
        rows.add(line);
      }
      row = null;
    } else if (t.startsWith('<w:tc')) {
      cell = [];
    } else if (t === '</w:tc>') {
      endPara();
      if (row) row.push((cell ?? []).join(' '));
      cell = null;
    } else if (t === '<w:p/>') {
      // empty paragraph
    } else if (t.startsWith('<w:p ') || t === '<w:p>') {
      endPara();
      para = { text: '' };
      style = '';
      listed = false;
    } else if (t === '</w:p>') {
      endPara();
    } else if (t.startsWith('<w:pStyle')) {
      style = decodeEntities(m[1]);
    } else if (t === '<w:numPr>') {
      listed = true;
    } else if (m[2] !== undefined) {
      if (!para) para = { text: '' };
      para.text += decodeEntities(m[2]);
    } else if (t === '<w:tab/>') {
      if (para) para.text += ' ';
    } else if (para) {
      para.text += '\n';
    }
  }
  endPara();

  let out = '';
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    out += i === 0
      ? b
      : (rows.has(b) && rows.has(prev)) || (b.startsWith('- ') && prev.startsWith('- '))
        ? `\n${b}`
        : `\n\n${b}`;
  });
  return out.trim();
}

export function docxText(buf) {
  const parts = zipEntries(buf);
  const main = parts.get('word/document.xml');
  if (!main) throw Object.assign(new Error('there is no Word document inside'), { code: 'invalid' });
  return docxXmlToText(zipRead(buf, main).toString('utf8'));
}

export function sniff(buf, name = '') {
  const b = Buffer.from(buf.subarray(0, 16));
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { kind: 'image', mime: IMAGE.png };
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { kind: 'image', mime: IMAGE.jpeg };
  }
  if (b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'GIF8') {
    return { kind: 'image', mime: IMAGE.gif };
  }
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') {
    return { kind: 'image', mime: IMAGE.webp };
  }
  if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') {
    return { kind: 'pdf', mime: 'application/pdf' };
  }
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  if (ext === 'docx' && b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004') {
    try {
      docxText(buf);
      return { kind: 'docx', mime: DOCX_MIME };
    } catch {
      return null;
    }
  }
  if (ext && TEXT_EXT.has(ext) && !buf.includes(0)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf);
      return { kind: 'text', mime: 'text/plain' };
    } catch {
      return null;
    }
  }
  return null;
}

export const safeName = (n) =>
  String(n ?? '')
    .replace(/[\\/]/g, '_')
    .replace(/[^\w.\- ()[\]]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120) || 'file';

export const normalizeScope = (session = 'main') => {
  const s = String(session || 'main').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  if (!s) throw fail(400, 'bad session');
  return s;
};

export const publicView = (m) => ({
  id: m.id,
  name: m.name,
  mime: m.mime,
  kind: m.kind,
  size: m.size,
  student: m.student !== false,
  ...(m.decided ? { decided: true } : {}),
});

export class AttachmentStore {
  constructor({ dataDir, now = Date.now }) {
    this.root = path.join(dataDir, 'uploads');
    this.now = now;
  }

  #dir(session) {
    return path.join(this.root, normalizeScope(session));
  }

  #meta(id) {
    if (!ID_RE.test(String(id))) return null;
    if (!fs.existsSync(this.root)) return null;
    for (const s of fs.readdirSync(this.root)) {
      const f = path.join(this.root, s, `${id}.json`);
      if (fs.existsSync(f)) {
        try {
          return JSON.parse(fs.readFileSync(f, 'utf8'));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  #write(m) {
    fs.writeFileSync(path.join(this.#dir(m.session), `${m.id}.json`), JSON.stringify(m), { mode: 0o600 });
  }

  save({ bytes, name, session = 'main', user = 'owner' }) {
    const buf = Buffer.from(bytes);
    if (!buf.length) throw fail(400, 'That file is empty.');
    const cleanName = safeName(name);
    const t = sniff(buf, cleanName);
    if (!t) {
      throw fail(
        415,
        `"${cleanName}" is not a type Neon can read. Attach a PNG, JPEG, GIF or WebP image, a PDF, a Word document (.docx), or a plain-text file (txt, md, csv, json, …).`
      );
    }
    if (buf.length > LIMITS[t.kind]) {
      const kindLabel = t.kind === 'image' ? 'images' : t.kind === 'pdf' ? 'PDFs' : t.kind === 'docx' ? 'Word documents' : 'text files';
      throw fail(413, `"${cleanName}" is ${mb(buf.length)}, over the ${mb(LIMITS[t.kind])} limit for ${kindLabel}.`);
    }
    const scope = normalizeScope(session);
    const d = this.#dir(scope);
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    if (fs.readdirSync(d).filter((f) => f.endsWith('.json')).length >= LIMITS.perSession) {
      throw fail(
        429,
        `This chat is holding ${LIMITS.perSession} uploads, the most it keeps. Uploads are deleted 14 days after they were added; remove one you have not sent, or wait for the oldest to expire.`
      );
    }
    const id = randomBytes(12).toString('hex');
    const file = `${id}.${EXT[t.mime]}`;
    fs.writeFileSync(path.join(d, file), buf, { mode: 0o600 });
    const m = {
      id,
      session: scope,
      user,
      name: cleanName,
      mime: t.mime,
      kind: t.kind,
      size: buf.length,
      file,
      sha256: createHash('sha256').update(buf).digest('hex'),
      student: false,
      at: new Date(this.now()).toISOString(),
      sent: false,
    };
    this.#write(m);
    return publicView(m);
  }

  get(id) {
    return this.#meta(id);
  }

  path(m) {
    return path.join(this.#dir(m.session), m.file);
  }

  read(m) {
    return fs.readFileSync(this.path(m));
  }

  mark(id, { student }) {
    const m = this.#meta(id);
    if (!m) throw fail(404, 'That upload is gone.');
    m.student = student !== false;
    m.decided = true;
    this.#write(m);
    return publicView(m);
  }

  hold(m) {
    if (m.student !== true && !(m.decided && m.student === false)) {
      m.student = true;
      this.#write(m);
    }
    return m;
  }

  markSent(ids) {
    for (const id of ids) {
      const m = this.#meta(id);
      if (m && !m.sent) {
        m.sent = true;
        this.#write(m);
      }
    }
  }

  discard(id) {
    const m = this.#meta(id);
    if (!m) return false;
    if (m.sent) throw fail(409, 'That file is already part of the conversation.');
    fs.rmSync(this.path(m), { force: true });
    fs.rmSync(path.join(this.#dir(m.session), `${m.id}.json`), { force: true });
    return true;
  }

  resolve(ids, session = 'main') {
    if (!Array.isArray(ids) || !ids.length) return [];
    if (ids.length > LIMITS.perMessage) throw fail(413, `At most ${LIMITS.perMessage} files per message.`);
    const scope = normalizeScope(session);
    return [...new Set(ids.map(String))].map((id) => {
      const m = this.#meta(id);
      if (!m || m.session !== scope) {
        throw fail(400, 'One of the attached files is gone. Remove it and attach it again.');
      }
      return m;
    });
  }

  sweep(days = 14) {
    let n = 0;
    if (!fs.existsSync(this.root)) return 0;
    for (const s of fs.readdirSync(this.root)) {
      const d = path.join(this.root, s);
      let stat;
      try { stat = fs.statSync(d); } catch { continue; }
      if (!stat.isDirectory()) continue;
      for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.json'))) {
        let m;
        try { m = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); } catch { continue; }
        if (this.now() - Date.parse(m.at) > days * 86400e3) {
          fs.rmSync(path.join(d, m.file), { force: true });
          fs.rmSync(path.join(d, f), { force: true });
          n++;
        }
      }
    }
    return n;
  }
}

export async function extractText(store, m, { maxChars = 60000 } = {}) {
  let text = '';
  if (m.kind === 'text') {
    text = store.read(m).toString('utf8');
  } else if (m.kind === 'docx') {
    try {
      text = docxText(store.read(m));
    } catch {
      return null;
    }
  } else if (m.kind === 'pdf') {
    try {
      const { stdout } = await execFileAsync('pdftotext', ['-l', '40', store.path(m), '-'], {
        timeout: 10000,
        maxBuffer: 4 * 1024 * 1024,
      });
      text = stdout.replace(/\f/g, '\n\n');
    } catch {
      return null;
    }
  } else {
    return null;
  }
  text = text.trim();
  if (!text) return null;
  return {
    text: text.length > maxChars ? text.slice(0, maxChars) : text,
    truncated: text.length > maxChars,
  };
}
