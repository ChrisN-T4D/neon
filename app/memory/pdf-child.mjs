// Runs inside `node --permission` (see extract.mjs): reads a PDF from stdin, writes ONE line of JSON to stdout. It can read only this file and the pdf.js package,
// cannot start programs or workers, and has an empty environment. Anything it prints besides that line is ignored.
const [, , pdfjsUrl, maxPagesArg] = process.argv;
const out = (o) => { process.stdout.write(`${JSON.stringify(o)}\n`, () => process.exit(0)); };
try {
  const pdfjs = await import(pdfjsUrl);
  const chunks = []; for await (const c of process.stdin) chunks.push(c);
  const task = pdfjs.getDocument({ data: new Uint8Array(Buffer.concat(chunks)), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise, last = Math.min(doc.numPages, Math.max(1, Number(maxPagesArg) || 300)), pages = [];
  for (let p = 1; p <= last; p++) {
    const items = (await (await doc.getPage(p)).getTextContent()).items.filter((x) => typeof x.str === 'string');
    // lines: items that sit at the same height; paragraphs: a gap clearly bigger than the usual line gap
    const lines = []; let y = null;
    for (const it of items) { const iy = it.transform?.[5] ?? 0; if (lines.length === 0 || Math.abs(iy - y) > 2.5) lines.push({ y: iy, text: '' }); lines[lines.length - 1].text += it.str; y = iy; }
    const rows = lines.filter((l) => l.text.trim()); if (!rows.length) { pages.push(''); continue; }
    const gaps = rows.slice(1).map((l, i) => Math.abs(rows[i].y - l.y)).filter((g) => g > 0).sort((a, b) => a - b), usual = gaps[Math.floor(gaps.length / 2)] || 12;
    let text = rows[0].text.trim();
    for (let i = 1; i < rows.length; i++) {
      const gap = Math.abs(rows[i - 1].y - rows[i].y), cur = rows[i].text.trim();
      if (gap > usual * 1.6) text += `\n\n${cur}`;
      else if (/[a-z]-$/.test(text) && /^[a-z]/.test(cur)) text = text.slice(0, -1) + cur; // a word split across two lines
      else text += ` ${cur}`;
    }
    pages.push(text);
  }
  await task.destroy();
  const blank = pages.map((t, i) => (t.replace(/\s/g, '').length < 5 ? i + 1 : 0)).filter(Boolean); // pages with no text layer: scans
  out({ pages: doc.numPages, read: last, truncated: last < doc.numPages, text: pages.join('\n\n'), parts: pages, blank });
} catch (e) {
  out(e?.name === 'PasswordException' ? { error: 'password' } : { error: 'unreadable', message: String(e?.message ?? e).slice(0, 160) });
}
