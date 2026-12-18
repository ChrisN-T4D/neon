import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { inflateRawSync } from 'node:zlib';

// web/ui/docx.js is a classic browser script (it sets NeonDocx on the page); it needs no DOM, so load it into a bare context.
const box = { TextEncoder, Uint8Array, Uint32Array };
vm.runInNewContext(fs.readFileSync(new URL('../web/ui/docx.js', import.meta.url), 'utf8'), box);
const { build, crc32 } = box.NeonDocx;

// A small zip reader that goes by the central directory, the way Word does, and checks every file's CRC.
function unzip(bytes) {
  const b = Buffer.from(bytes), files = {};
  const eocd = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  assert.ok(eocd >= 0, 'has an end-of-central-directory record');
  const count = b.readUInt16LE(eocd + 10);
  let at = b.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(b.readUInt32LE(at), 0x02014b50, 'central directory entry');
    const method = b.readUInt16LE(at + 10), crc = b.readUInt32LE(at + 16), size = b.readUInt32LE(at + 24);
    const nameLen = b.readUInt16LE(at + 28), extraLen = b.readUInt16LE(at + 30), commentLen = b.readUInt16LE(at + 32), local = b.readUInt32LE(at + 42);
    const name = b.toString('utf8', at + 46, at + 46 + nameLen);
    assert.equal(b.readUInt32LE(local), 0x04034b50, 'local header');
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = method === 0 ? b.subarray(start, start + size) : inflateRawSync(b.subarray(start, start + size));
    assert.equal(crc32(data), crc, `crc of ${name}`);
    files[name] = data.toString('utf8');
    at += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
const pagesOf = (xml) => (xml.match(/<w:pageBreakBefore\/>/g) ?? []).length + 1;

test('a docx is a valid zip with the parts Word needs', () => {
  const files = unzip(build(['Dear Sam,\n\nThanks.\n\nPat']));
  assert.deepEqual(Object.keys(files), ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/document.xml']);
  for (const [name, xml] of Object.entries(files)) assert.match(xml, /^<\?xml/, `${name} is XML`);
  assert.match(files['word/document.xml'], /<w:sectPr>/);
});

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('one page per string: later pages start on a new page, the first does not', () => {
  const xml = unzip(build(['One.', 'Two.\n\nMore.', 'Three.']))['word/document.xml'];
  assert.equal(pagesOf(xml), 3);
  assert.ok(!/<w:p><w:pPr><w:pageBreakBefore\/><\/w:pPr>[^]*?One\./.test(xml.split('Two.')[0]), 'the first page has no break before it');
  assert.equal((xml.match(/<w:p>/g) ?? []).length, 4, 'a paragraph per blank-line block');
});

test('blank lines split paragraphs, single line breaks stay inside one', () => {
  const xml = unzip(build(['Sincerely,\nPat\n\nP.S. Thanks.']))['word/document.xml'];
  assert.equal((xml.match(/<w:p>/g) ?? []).length, 2);
  assert.match(xml, /Sincerely,<\/w:t><\/w:r><w:r><w:br\/><\/w:r><w:r><w:t xml:space="preserve">Pat/);
});

test('bold is bold and [blanks] are highlighted; everything else is plain', () => {
  const xml = unzip(build(['Claim **ab12** is [claim ID] today']))['word/document.xml'];
  assert.match(xml, /<w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">ab12<\/w:t>/);
  assert.match(xml, /<w:rPr><w:highlight w:val="yellow"\/><\/w:rPr><w:t xml:space="preserve">\[claim ID\]<\/w:t>/);
  assert.match(xml, /<w:t xml:space="preserve">Claim <\/w:t>/);
});

test('XML characters are escaped and unusable control characters dropped', () => {
  const files = unzip(build(['A & B <tag> "q" \u0000 \u0008 end ☕ café']));
  const xml = files['word/document.xml'];
  assert.match(xml, /A &amp; B &lt;tag&gt; "q"\s+ end ☕ café/);
  assert.ok(!/[\u0000-\u0008]/.test(xml));
});

test('no pages still makes a document Word can open', () => {
  assert.match(unzip(build([]))['word/document.xml'], /<w:p\/>/);
  assert.equal(pagesOf(unzip(build('just a string'))['word/document.xml']), 1);
});
