// Text out of a PDF (first pages by default) with pdf.js. Used to find a DOI/title and to let the assistant read an upload.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

export async function pdfText(bytes, { maxPages = 3 } = {}) {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  const pages = Math.min(doc.numPages, maxPages);
  let text = '';
  for (let i = 1; i <= pages; i++) {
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
