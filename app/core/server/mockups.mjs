// Where a design mockup (/mockups/<name>.html) is read from. The shipped ones (web/mockups) win on a name clash, so a page Neon wrote can never
// stand in for one of them. A page Neon wrote lives in the workspace (write_file to workspace:/home/neon/workspace/mockups/<name>.html, no card):
// a plain file only (a symlink is refused), under 2 MB. -> { path, made } (made: Neon wrote it, so it is served behind the stricter wall), or null.
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

export const MOCKUP_FILE = /^[a-z0-9-]+\.html$/;
export const MAX_MADE_BYTES = 2_000_000;

export function findMockup({ webDir = null, mockupsDir = null }, file) {
  if (!MOCKUP_FILE.test(String(file))) return null;
  if (webDir) { const f = join(webDir, 'mockups', file); if (existsSync(f)) return { path: f, made: false }; }
  if (mockupsDir) { const g = join(mockupsDir, file); try { const st = lstatSync(g); if (st.isFile() && st.size <= MAX_MADE_BYTES) return { path: g, made: true }; } catch { /* not there */ } }
  return null;
}
