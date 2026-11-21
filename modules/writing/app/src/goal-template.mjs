// Template extraction stays on this service; no model calls and no cloud uploads.
import { createServerAutomationHost } from '@docx-editor.dev/core/automation';
import { pdfText } from './pdftext.mjs';
import * as ops from './ops.mjs';
export async function extractTemplate({ name, base64 } = {}) {
  if (typeof name !== 'string' || name.length > 200 || typeof base64 !== 'string' || base64.length > 1400000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error('Choose a valid template under 1 MB.');
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  if (!bytes.length || bytes.length > 1000000) throw new Error('Choose a template under 1 MB.');
  let text;
  if (/\.docx$/i.test(name)) {
    const result = createServerAutomationHost(bytes);
    if (!result.ok) throw new Error('The Word template could not be opened.');
    const session = { run(operations) { const r = result.host.execute({ operations }); if (!r.ok) throw new Error('The Word template could not be read.'); return r.results.map((x) => x.value); } };
    text = ops.paragraphs(session).map((p) => p.text).join('\n');
  } else if (/\.pdf$/i.test(name)) {
    const result = await pdfText(bytes, { maxPages: 40 });
    if (result.pages > 40) throw new Error('Choose a template of 40 pages or fewer.');
    text = result.text;
  } else if (/\.(txt|md)$/i.test(name)) text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  else throw new Error('Choose a Word (.docx), PDF, text, or Markdown template.');
  text = text.trim();
  if (!text) throw new Error('No text found. For a scanned template, use a text-based PDF or Word file.');
  if (text.length > 40000) throw new Error('Keep the template under 40,000 characters.');
  return { name, text };
}
