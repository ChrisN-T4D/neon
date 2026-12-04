// Excel and PowerPoint files read as text (app/memory/office.mjs), as nc_cat returns them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { officeText } from '../memory/office.mjs';
import { createNextcloud } from '../core/gateway/nextcloud.mjs';

// A zip with stored (uncompressed) parts: enough for the strict reader.
function zip(files) {
  const locals = [], central = []; let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const n = Buffer.from(name), b = Buffer.from(body), l = Buffer.alloc(30), c = Buffer.alloc(46), sum = crc32(b);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt32LE(sum, 14); l.writeUInt32LE(b.length, 18); l.writeUInt32LE(b.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(sum, 16); c.writeUInt32LE(b.length, 20); c.writeUInt32LE(b.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    locals.push(l, n, b); central.push(c, n); at += 30 + n.length + b.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}

const book = zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Schedule &amp; Dates" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Week</t></si><si><r><t>To</t></r><r><t>pic</t></r></si></sst>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2" s="2"/><c r="C2" t="inlineStr"><is><t>IRB</t></is></c></row></sheetData></worksheet>',
});

test('a workbook reads as sheets and rows, empty cells keeping their column', () => {
  assert.equal(officeText(book), '## Schedule & Dates\nWeek |  | Topic\n1 |  | IRB');
});

test('slides and their notes read in order', () => {
  const deck = zip({
    'ppt/presentation.xml': '<p:presentation/>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Fir</a:t></a:r><a:r><a:t>st</a:t></a:r></a:p></p:sld>',
    'ppt/slides/_rels/slide1.xml.rels': '<Relationships><Relationship Id="r2" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide1.xml': '<p:notes><a:p><a:t>say hello</a:t></a:p><a:p><a:t>1</a:t></a:p></p:notes>',
  });
  assert.equal(officeText(deck), '## Slide 1\nFirst\nNotes: say hello\n\n## Slide 2\nSecond');
});

test('nc_cat reads a Word file; another kind of zip says so', async () => {
  const doc = zip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Consent form</w:t></w:r></w:p></w:body></w:document>' });
  const nc = createNextcloud({ make: () => ({ get: async (p) => ({ bytes: p.endsWith('.docx') ? doc : zip({ 'a.txt': 'x' }) }) }) });
  assert.equal(await nc.cat('/Documents/consent.docx'), 'Consent form');
  await assert.rejects(nc.cat('/Documents/other.zip'), /not a Word, Excel or PowerPoint/);
});
