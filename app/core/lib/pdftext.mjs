// Text out of a PDF (first pages by default) with pdf.js. Used to find a DOI/title and to let the assistant read an upload.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

export async function pdfText(bytes, { maxPages = 3, from = 1 } = {}) { // from: the first page to read (1-based)
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  const first = Math.max(1, Math.min(doc.numPages, Math.floor(from) || 1)), last = Math.min(doc.numPages, first + maxPages - 1);
  let text = '';
  for (let i = first; i <= last; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    text += tc.items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join('') + '\n\f';
  }
  const meta = await doc.getMetadata().catch(() => ({}));
  const total = doc.numPages;
  await task.destroy();
  return { text, pages: total, info: meta?.info || {} };
}

export function findDoi(text) {
  const m = text.replace(/\s+/g, ' ').match(/\b(10\.\d{4,9}\/[^\s"<>]+?)(?=[\s"<>,;]|\.\s|\.$|$)/i);
  return m ? m[1].replace(/[).\]]+$/, '') : null;
}
