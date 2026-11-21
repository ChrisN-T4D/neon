// Zotero file storage on WebDAV (what the user uses instead of Zotero's own 300 MB storage):
//   <dir>/<ATTACHMENTKEY>.zip   the file, zipped, under its own filename
//   <dir>/<ATTACHMENTKEY>.prop  <properties version="1"><mtime>ms</mtime><hash>md5 of the file</hash></properties>
// The .prop is written last: it is what tells Zotero clients the file is complete. Format checked against an existing attachment.
import { zipSync } from 'fflate';
import { createHash } from 'node:crypto';

const ALPHABET = '23456789ABCDEFGHIJKLMNPQRSTUVWXYZ';
/** Zotero item keys are 8 characters from this alphabet. A key derived from the file hash makes retries land on the same item. */
export function keyFromHash(hex) {
  const b = createHash('sha256').update(hex).digest();
  return Array.from({ length: 8 }, (_, i) => ALPHABET[b[i] % ALPHABET.length]).join('');
}
export const md5 = (bytes) => createHash('md5').update(Buffer.from(bytes)).digest('hex');

export function propXml(mtime, hash) { return `<properties version="1"><mtime>${mtime}</mtime><hash>${hash}</hash></properties>`; }

/** Already stored with this exact content? (idempotent retry) */
export async function isStored(dav, dir, key, hash) {
  try {
    const p = await dav.get(`${dir}/${key}.prop`); // throws if missing
    return Buffer.from(p.bytes).toString('utf8').includes(`<hash>${hash}</hash>`);
  } catch { return false; }
}

export async function storeFile(dav, dir, key, filename, bytes, mtime) {
  const hash = md5(bytes);
  if (await isStored(dav, dir, key, hash)) return { hash, mtime, skipped: true };
  const zip = zipSync({ [filename]: new Uint8Array(bytes) }, { level: 6 });
  await dav.mkcolp(dir);
  await dav.put(`${dir}/${key}.zip`, zip);
  await dav.put(`${dir}/${key}.prop`, new Uint8Array(Buffer.from(propXml(mtime, hash), 'utf8')));
  return { hash, mtime, skipped: false };
}
