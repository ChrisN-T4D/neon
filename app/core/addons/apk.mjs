// The Android app's installer file, offered on the Phone add-on's card. Neon does not build it: the file is put in the downloads folder
// (modules/phone/android/build.sh makes one; see the Phone README). It is read only when a signed-in person asks for it, and described by size and
// checksum so the person can check what they got.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const APK_NAME = 'neon-phone.apk';

export function createApkStore({ dirs = [], name = APK_NAME } = {}) {
  let cache = null; // { stamp, sha256 }: hashing a 30 MB file on every page load would be wasteful
  const find = () => { for (const d of dirs) { const f = join(d, name); try { if (existsSync(f) && statSync(f).isFile()) return f; } catch { /* next folder */ } } return null; };
  return {
    // What the card shows. Never an absolute path: the person does not need to know where it lives.
    info() {
      const f = find();
      if (!f) return { available: false, name, folder: 'the downloads folder of this install (./downloads, mounted into Neon)' };
      const st = statSync(f), stamp = `${f}:${st.mtimeMs}:${st.size}`;
      if (cache?.stamp !== stamp) cache = { stamp, sha256: createHash('sha256').update(readFileSync(f)).digest('hex') };
      return { available: true, name, size: st.size, sha256: cache.sha256, builtAt: new Date(st.mtimeMs).toISOString(), url: `/downloads/${name}` };
    },
    open() { const f = find(); if (!f) return null; const st = statSync(f); return { stream: createReadStream(f), size: st.size }; },
  };
}
