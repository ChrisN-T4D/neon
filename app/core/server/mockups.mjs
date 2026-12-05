// Where a design mockup (/mockups/<name>) is read from, and whether it would show. A mockup is an HTML page, or a picture, video or 3D
// model that is shown as it is (a model by Neon's own viewer, web/model-viewer.js). The shipped ones (web/mockups) win on a name clash, so nothing Neon made can stand in for one of them. Neon's own live in
// the workspace (write_file to workspace:/home/neon/workspace/mockups/<name>, no card), or, for a picture, video or model copied from a computer by
// preview_media (core/gateway/tools/media.mjs), in DATA/mockup-media. A plain file only (a symlink is refused): a page under 2 MB, a picture,
// video or model under 25 MB. findMockup -> { path, made } (made: not shipped, so served behind the stricter wall), plus { type, size } for a
// picture, video or model; or null.
import { closeSync, lstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { wallProblems } from './mockup-wall.mjs';

export const MEDIA_TYPES = { gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', glb: 'model/gltf-binary' }; // no SVG: it can carry script
export const MOCKUP_FILE = /^[a-z0-9-]+\.html$/;
export const MEDIA_FILE = new RegExp(`^[a-z0-9-]{1,60}\\.(?:${Object.keys(MEDIA_TYPES).join('|')})$`);
export const MAX_MADE_BYTES = 2_000_000;
export const MAX_MEDIA_BYTES = 25_000_000;

export const mediaType = (file) => (MEDIA_FILE.test(String(file)) ? MEDIA_TYPES[String(file).split('.').pop()] : null);
const isName = (file) => MOCKUP_FILE.test(String(file)) || !!mediaType(file);
const look = (path, how) => { try { return how(path); } catch { return null; } };

export function findMockup({ webDir = null, mockupsDir = null, mediaDir = null }, file) {
  if (!isName(file)) return null;
  const type = mediaType(file);
  const places = [webDir && { dir: join(webDir, 'mockups'), made: false }, mockupsDir && { dir: mockupsDir, made: true }, type && mediaDir && { dir: mediaDir, made: true }];
  for (const place of places.filter(Boolean)) {
    const path = join(place.dir, file), st = look(path, place.made ? lstatSync : statSync);
    if (!st?.isFile() || (type && !st.size) || (place.made && st.size > (type ? MAX_MEDIA_BYTES : MAX_MADE_BYTES))) continue;
    return { path, made: place.made, ...(type ? { type, size: st.size } : {}) };
  }
  return null;
}

// A .glb is shown by Neon's own viewer, which runs with the user's sign-in, so the model file must not be able to make it ask for anything:
// everything has to be inside the one file. `read(at, length)` returns those bytes of the file. -> why it can't be shown, or null.
const JSON_CHUNK = 0x4e4f534a;
const PACKED = { KHR_draco_mesh_compression: 'Draco mesh compression', EXT_meshopt_compression: 'meshopt compression', KHR_meshopt_compression: 'meshopt compression', KHR_texture_basisu: 'KTX2 textures' };
export function glbProblem(read, size) {
  const head = size >= 20 ? read(0, 20) : null;
  if (!head || head.length < 20 || head.toString('latin1', 0, 4) !== 'glTF' || head.readUInt32LE(4) !== 2) return 'it is not a binary glTF 2.0 file';
  const total = head.readUInt32LE(8), length = head.readUInt32LE(12);
  if (total > size || head.readUInt32LE(16) !== JSON_CHUNK || length > total - 20) return 'it is cut off or damaged';
  for (let at = 20 + length, n = 0; at < total; n += 1) { // a loader takes the last description it finds, so there may be only the one checked here
    const chunk = at + 8 <= total ? read(at, 8) : null;
    if (n >= 8 || !chunk || chunk.length < 8 || chunk.readUInt32LE(4) === JSON_CHUNK) return 'it is cut off or damaged';
    at += 8 + chunk.readUInt32LE(0);
  }
  let gltf;
  try { gltf = JSON.parse(read(20, length).toString('utf8')); } catch { return 'its description is damaged'; }
  if (!gltf || typeof gltf !== 'object') return 'its description is damaged';
  const left = [gltf]; // every "uri" outside "extras" (free notes the loader never follows)
  while (left.length) {
    for (const [k, v] of Object.entries(left.pop())) {
      if (k === 'extras') continue;
      if (k === 'uri' && !(typeof v === 'string' && /^data:/i.test(v))) return `it points at another file or address ("${String(v).slice(0, 60)}"); export it as one self-contained .glb with the textures packed in`;
      if (v && typeof v === 'object') left.push(v);
    }
  }
  const names = (list) => (Array.isArray(list) ? list : []);
  // the loader gives up on Draco wherever it is named; meshopt and KTX2 only when the file cannot do without them
  const packed = [...names(gltf.extensionsRequired), ...names(gltf.extensionsUsed).filter((e) => e === 'KHR_draco_mesh_compression')].find((e) => Object.hasOwn(PACKED, e));
  return packed ? `it needs ${PACKED[packed]}, which Neon's viewer can't read; export it without compression` : null;
}

// The same, for a file that is already open or for bytes already in memory.
export const glbProblemIn = (fd, size) => glbProblem((at, length) => { const b = Buffer.alloc(length); return b.subarray(0, readSync(fd, b, 0, length, at)); }, size);
export const glbProblemOf = (bytes) => glbProblem((at, length) => bytes.subarray(at, at + length), bytes.length);

const reviews = new Map(); // path -> { key, found }: a 2 MB page is not read again until it changes
function wallOf(path) {
  const st = statSync(path), key = `${st.mtimeMs}:${st.size}`;
  let r = reviews.get(path);
  if (r?.key !== key) { if (reviews.size >= 200) reviews.clear(); r = { key, found: wallProblems(readFileSync(path, 'utf8')) }; reviews.set(path, r); }
  return r.found;
}

// May open_workspace show this? -> { ok: true, note } or { ok: false, why, breaks? } (breaks: what a page asks for that its wall refuses).
// A page Neon wrote that loads something is refused here, in words its writer can act on, instead of coming up blank in front of the user.
export function reviewMockup(dirs, file) {
  const media = !!mediaType(file), model = mediaType(file) === MEDIA_TYPES.glb, where = `workspace:/home/neon/workspace/mockups/${file}`;
  const m = findMockup(dirs, file);
  if (!m) {
    if (dirs.mockupsDir && isName(file) && look(join(dirs.mockupsDir, file), lstatSync)) return { ok: false, why: `${file} is there but can't be shown: ${media ? 'a picture, video or model must be a plain file, not empty and under 25 MB' : 'a page you write must be a plain file under 2 MB'} (a link is refused).` };
    return { ok: false, why: media ? `There is no ${file} yet. Copy it from a computer with preview_media, or put it at ${where}, then call open_workspace again.` : `There is no mockup ${file} yet. Write it first, as one self-contained HTML page, to ${where}, then call open_workspace again.` };
  }
  if (model) {
    let why, fd;
    try { fd = openSync(m.path, 'r'); why = glbProblemIn(fd, m.size); } catch (e) { why = `it could not be read (${e.code ?? e.message})`; } finally { if (fd !== undefined) closeSync(fd); }
    return why ? { ok: false, why: `${file} was not shown: ${why}.` } : { ok: true, note: '' };
  }
  if (!m.made || media) return { ok: true, note: '' };
  let found;
  try { found = wallOf(m.path); } catch (e) { return { ok: false, why: `${file} could not be read (${e.code ?? e.message}).` }; }
  const { breaks, degrades } = found;
  if (breaks.length) return { ok: false, breaks, why: `${file} would show up blank or broken, so it was not shown. A page you write is served behind a wall and cannot load anything: no other files (not even ones next to it), no websites, no fetch, only what is written inside it. It asks for: ${breaks.join(', ')}. The wall is deliberate (your page is served from Neon's own address), so do not try to get around it. To show a 3D model, write no page at all: copy the .glb with preview_media and open it by its file name, such as "robot.glb", and Neon's own viewer turns it and plays its animations. Otherwise put it all in the one file (inline <script> and <style>, pictures as data: URLs, under 2 MB), or show a picture or video itself: open_workspace with its file name, such as "walk.gif".` };
  return { ok: true, note: degrades.length ? ` Note: it asks for ${degrades.join(', ')}, which the wall blocks, so it may look plainer than intended.` : '' };
}
