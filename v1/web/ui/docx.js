// A tiny Word (.docx) writer for the draft cards in chat (reply-parts.js). No library: a .docx is a zip of a few XML files, and this writes the zip
// itself (stored, not compressed: a letter is a few KB). build(pages) makes one file with one page per string.
// Page text keeps the chat's light markup: blank lines split paragraphs, a single line break stays a line break, **bold** is bold, and a [blank to fill in]
// is highlighted yellow so it is not missed. Runs in the browser and in node (the tests).
(function (root) {
  'use strict';

  const enc = new TextEncoder();
  let table = null;
  function crc32(bytes) {
    if (!table) { table = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  // A zip with every file stored as-is. `files` is [{name, data: string|Uint8Array}], in the order they should appear.
  function zip(files, when = new Date()) {
    const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
    const date = ((Math.max(when.getFullYear(), 1980) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
    const parts = [], central = [];
    let offset = 0;
    const u16 = (v) => [v & 255, (v >>> 8) & 255], u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    for (const f of files) {
      const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(data);
      const common = [...u16(20), ...u16(0x0800) /* UTF-8 names */, ...u16(0), ...u16(time), ...u16(date), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
      parts.push(Uint8Array.from([0x50, 0x4b, 3, 4, ...common]), name, data);
      central.push(Uint8Array.from([0x50, 0x4b, 1, 2, ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((n, a) => n + a.length, 0);
    const end = Uint8Array.from([0x50, 0x4b, 5, 6, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(offset), ...u16(0)]);
    const all = [...parts, ...central, end], out = new Uint8Array(all.reduce((n, a) => n + a.length, 0));
    let at = 0;
    for (const a of all) { out.set(a, at); at += a.length; }
    return out;
  }

  const esc = (s) => String(s).replace(/[^\t\n\r -퟿-�\u{10000}-\u{10ffff}]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const run = (text, { bold = false, hl = false } = {}) => {
    const props = (bold ? '<w:b/>' : '') + (hl ? '<w:highlight w:val="yellow"/>' : '');
    return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
  };
  // One line of page text -> runs. Bold and [blanks] are the only markup.
  const lineRuns = (line) => line.split(/(\*\*[^*\n]+\*\*|\[[^\]\n]{1,60}\])/).filter(Boolean).map((seg) => {
    if (/^\*\*[^*\n]+\*\*$/.test(seg)) return run(seg.slice(2, -2), { bold: true });
    if (/^\[[^\]\n]{1,60}\]$/.test(seg)) return run(seg, { hl: true });
    return run(seg);
  }).join('');

  // One page of text -> its paragraphs. `first` pages start where the file does; every later one starts on a new page.
  function pageXml(text, first) {
    const blocks = String(text).replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((b) => b.replace(/^\n+|\n+$/g, '')).filter((b) => b.trim());
    return blocks.map((block, i) => {
      const body = block.split('\n').map(lineRuns).join('<w:r><w:br/></w:r>');
      return `<w:p><w:pPr>${i === 0 && !first ? '<w:pageBreakBefore/>' : ''}</w:pPr>${body}</w:p>`;
    }).join('') || (first ? '' : '<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>');
  }

  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  function build(pages, when) {
    const list = (Array.isArray(pages) ? pages : [pages]).map(String);
    const body = list.map((p, i) => pageXml(p, i === 0)).join('') || '<w:p/>';
    const sect = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
    return zip([
      { name: '[Content_Types].xml', data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>` },
      { name: '_rels/.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>` },
      { name: 'word/_rels/document.xml.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
      { name: 'word/styles.xml', data: `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>` },
      { name: 'word/document.xml', data: `${XML}<w:document ${NS}><w:body>${body}${sect}</w:body></w:document>` },
    ], when);
  }

  root.NeonDocx = { build, zip, crc32, DOCX_TYPE };
})(typeof window !== 'undefined' ? window : globalThis);
