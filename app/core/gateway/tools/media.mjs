// preview_media: copies a picture, video or 3D model (.glb) from a computer into Neon's own media folder, so open_workspace can show it
// (core/server/mockups.mjs). The bytes go from the computer to that folder and never into a conversation: the assistant is told only the
// name. The same walls as read_file apply (secrets never; a path the user listed as private becomes an override card for a cloud engine). The device's
// own protected-file rule is applied here as well, because a node does not apply it to run_argv, which is how the file is read.
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, posix, win32 } from 'node:path';
import { protectedText, protectedWhy } from '../../../devices/agents/node/lib/base.mjs';
import { PERMISSIONS } from '../../../devices/agents/node/lib/settings.mjs';
import { MAX_MEDIA_BYTES, MEDIA_TYPES, glbProblemOf, mediaType } from '../../server/mockups.mjs';
import { bad } from '../util.mjs';

export const CHUNK = 3_000_000; // one piece as base64 stays well under the node's reply limits
const KINDS = Object.keys(MEDIA_TYPES);
const SHIPPED = new URL('../../../web/mockups/', import.meta.url).pathname;

// Both scripts are fixed text. The path and the piece number go in as environment variables, so nothing in a file name is ever code.
// Without NEON_CHUNK: the real path, the size and the first 16 bytes. With it: that piece, and only of a path that is already the real one.
const SH = `r=$(readlink -f -- "$NEON_MEDIA") || exit 3
[ -f "$r" ] || exit 3
if [ -z "$NEON_CHUNK" ]; then printf '%s\\n' "$r"; wc -c < "$r" | tr -d ' '; head -c 16 -- "$r" | base64 | tr -d '\\n'
else [ "$r" = "$NEON_MEDIA" ] || exit 4; tail -c +$((NEON_CHUNK * ${CHUNK} + 1)) -- "$r" | head -c ${CHUNK} | base64 | tr -d '\\n'
fi`;
const PS = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$i = Get-Item -LiteralPath $env:NEON_MEDIA -Force
if ($i.PSIsContainer -or $i.LinkType -eq 'SymbolicLink' -or $i.LinkType -eq 'Junction') { exit 3 }
$f = [IO.File]::Open($i.FullName, 'Open', 'Read', 'ReadWrite')
try {
  $want = 16; if ($env:NEON_CHUNK) { $want = ${CHUNK}; [void]$f.Seek([long]$env:NEON_CHUNK * ${CHUNK}, 'Begin') }
  $b = New-Object byte[] $want; $n = 0
  while ($n -lt $want) { $got = $f.Read($b, $n, $want - $n); if ($got -le 0) { break }; $n += $got }
  if (-not $env:NEON_CHUNK) { [Console]::Out.WriteLine($i.FullName); [Console]::Out.WriteLine($f.Length) }
  [Console]::Out.Write([Convert]::ToBase64String($b, 0, $n))
} finally { $f.Close() }`;

// Does the file start the way its kind starts? So a renamed document is not copied in as a "picture".
export function looksLike(kind, head) {
  const at = (i, bytes) => head.length >= i + bytes.length && head.subarray(i, i + bytes.length).equals(Buffer.from(bytes, 'latin1'));
  if (kind === 'gif') return at(0, 'GIF87a') || at(0, 'GIF89a');
  if (kind === 'png') return at(0, '\x89PNG\r\n\x1a\n');
  if (kind === 'jpg' || kind === 'jpeg') return at(0, '\xff\xd8\xff');
  if (kind === 'webp') return at(0, 'RIFF') && at(8, 'WEBP');
  if (kind === 'mp4') return at(4, 'ftyp');
  if (kind === 'webm') return at(0, '\x1a\x45\xdf\xa3');
  if (kind === 'glb') return at(0, 'glTF');
  return false;
}

const kindOf = (p, win) => (win ? win32 : posix).extname(p).slice(1).toLowerCase();
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 60).replace(/-+$/, '');

// The name it will be shown under: "walk.gif". `name` may be given with or without the ending; the ending is always the file's own.
export function mediaName(path, name, win = false) {
  const kind = kindOf(path, win);
  if (!KINDS.includes(kind)) bad(`only pictures, videos and .glb models can be shown (${KINDS.join(', ')}); ${kind ? `.${kind}` : 'a file with no ending'} is not one`);
  const base = name == null || name === '' ? (win ? win32 : posix).basename(path).slice(0, -(kind.length + 1)) : String(name).replace(new RegExp(`\\.${kind}$`, 'i'), '');
  const file = `${slug(base)}.${kind}`;
  if (!mediaType(file)) bad('give a name made of letters, digits and dashes, like "walk"');
  return file;
}

export function register({ add, tools, devices, dev, log, approve, pathRules, withStudentCard, mediaDir = null, mockupsDir = null }) {
  if (!mediaDir) return; // nowhere to show it from

  const deviceWall = (path) => { const why = protectedWhy(path); if (why) bad(protectedText(why, `refused: ${path} is protected and is not copied`)); };

  // A file on Neon's own machine (an install without Docker).
  const openHere = (d, path, check) => {
    const look = (p, how) => { let fd; try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); return how(fd); } catch (e) { return bad(`could not read ${p} on ${d} (${e.code ?? e.message})`); } finally { if (fd !== undefined) closeSync(fd); } };
    let real; try { real = realpathSync(path); } catch (e) { bad(`could not read ${path} on ${d} (${e.code ?? e.message})`); }
    check(real);
    const { st, head } = look(real, (fd) => { const b = Buffer.alloc(16); const at = fstatSync(fd); return { st: at, head: at.isFile() ? b.subarray(0, readSync(fd, b, 0, 16, 0)) : b }; });
    if (!st.isFile()) bad(`${path} is not a file`);
    return { path: real, size: st.size, head, read: async () => look(real, (fd) => readFileSync(fd)) };
  };

  // A paired computer's own switches. Its node applies "Run commands" to run_argv, but not "Read files", which is what a copy really is,
  // so both are asked about here. A container has no settings and says it does not know the question; any other trouble stops the copy.
  const switchedOff = async (d) => {
    let r; try { r = await devices.nodeOp(d, 'settings_get', {}, 8000); } catch (e) { if (/unknown operation/.test(e.message)) return; throw e; }
    if (r?.error) bad(`${d}'s own settings file is broken (${String(r.error).slice(0, 120)}), so it allows nothing until that is fixed on that machine`);
    for (const k of ['readFiles', 'commands']) if (r?.settings?.permissions?.[k] === false) bad(`${d}'s own settings turn off "${PERMISSIONS[k]}", which copying a file needs. Only the owner can switch that on, in the Neon node settings on that machine; neither an approval card nor Private mode changes it.`);
  };

  // A file on a paired computer, read in pieces by its node.
  const openThere = async (d, path, check) => {
    const win = !!devices.pathInfo(d, path).win;
    const argv = win ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS] : ['sh', '-c', SH];
    const run = async (p, piece, timeout) => {
      const r = await devices.nodeOp(d, 'run_argv', { argv, env: { NEON_MEDIA: p, NEON_CHUNK: piece }, timeout }, (timeout + 15) * 1000);
      if (r.code === 3) bad(`there is no plain file ${p} on ${d} (a folder or a link is not copied)`);
      if (r.code === 4) bad(`${p} changed while it was being copied; try again`);
      if (r.code) bad(`could not read ${p} on ${d} (exit ${r.code}): ${String(r.stderr || '').trim().slice(0, 200)}`);
      return String(r.stdout ?? '');
    };
    const [real = '', size = '', head = ''] = (await run(path, '', 30)).split(/\r?\n/);
    if (!/^\d+$/.test(size.trim()) || !devices.pathInfo(d, real).abs) bad(`${d} did not describe ${path} as a file`);
    check(real);
    const bytes = Number(size);
    return { path: real, size: bytes, head: Buffer.from(head.trim(), 'base64'), read: async () => {
      const pieces = [];
      for (let i = 0; i * CHUNK < bytes; i += 1) pieces.push(Buffer.from((await run(real, String(i), 120)).trim(), 'base64'));
      return Buffer.concat(pieces);
    } };
  };

  // The real file behind `path`, after the walls were applied to where it really is: { path, size, head, read() }.
  const open = (d, path, check) => {
    const via = devices.via(d);
    if (via === 'local') return openHere(d, path, check);
    if (via === 'node') return openThere(d, path, check);
    return bad(devices.known().includes(d) ? `${d} is not a connected node, so a file cannot be copied from it` : `unknown device '${d}'. Available now: ${devices.known().join(', ')}`);
  };

  const copy = async (a, caller, tier = 'read') => {
    const override = !!a.studentOverride;
    const path = pathRules(a.path, caller, a.device, override); deviceWall(path);
    const win = !!devices.pathInfo?.(a.device, path).win, file = mediaName(path, a.name, win), kind = kindOf(file, false);
    if ([SHIPPED, mockupsDir].some((d) => d && existsSync(join(d, file)))) bad(`there is already a ${file} among the mockups, which would be shown instead; give another name`);
    const check = (real) => {
      pathRules(real, caller, a.device, override); deviceWall(real);
      if (kindOf(real, win) !== kind) bad(`${path} leads to ${real}, which is not a .${kind} file`);
    };
    if (devices.via(a.device) === 'node') await switchedOff(a.device); // before any card, so no one approves a copy that cannot happen
    // A card shows the card's arguments, so a forced ask comes only after the walls on the path as written.
    if (caller.forceAsk) { const r = await approve(caller, 'preview_media', { device: a.device, path, name: file, ...(a.reason ? { reason: String(a.reason).slice(0, 300) } : {}) }, null); log(caller, 'preview_media', 'rule-ask', `${a.device}:${path}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
    const src = await open(a.device, path, check);
    if (!src.size) bad(`${path} is empty`);
    if (src.size > MAX_MEDIA_BYTES) bad(`${path} is ${Math.ceil(src.size / 1e6)} MB; the limit for a preview is ${MAX_MEDIA_BYTES / 1e6} MB. Make a smaller copy (shorter or lower resolution) and copy that`);
    if (!looksLike(kind, src.head)) bad(`${path} is named .${kind} but does not start like one, so it was not copied`);
    const bytes = await src.read();
    if (bytes.length !== src.size || !looksLike(kind, bytes.subarray(0, 16))) bad(`${path} did not arrive whole (${bytes.length} of ${src.size} bytes); it may have changed while it was copied. Try again`);
    const unfit = kind === 'glb' ? glbProblemOf(bytes) : null; if (unfit) bad(`${path} was not copied: ${unfit}`);
    mkdirSync(mediaDir, { recursive: true });
    const tmp = join(mediaDir, `.${randomBytes(6).toString('hex')}.part`);
    try { writeFileSync(tmp, bytes, { mode: 0o600 }); renameSync(tmp, join(mediaDir, file)); } finally { rmSync(tmp, { force: true }); }
    log(caller, 'preview_media', tier, `${a.device}:${src.path} -> ${file}`, 'ok', { bytes: bytes.length });
    return { text: `Copied ${file} (${bytes.length} bytes) from ${a.device}. It is not shown yet: call open_workspace with workspace "mockup" and name "${file}".` };
  };

  add('preview_media', `Copy a picture, video or 3D model (${KINDS.join(', ')}; up to ${MAX_MEDIA_BYTES / 1e6} MB) from a computer into Neon so open_workspace can show it to the user: a render, a screen recording, a model. You get back only its name, not the contents. For a 3D model, copy the self-contained .glb and open it by name: Neon's own viewer turns it, zooms and plays its animations, so you write no page. Draco, meshopt and KTX2 compression can't be read, so export without them.`,
    { device: dev, path: { type: 'string', description: 'Absolute path of the file on that device' }, name: { type: 'string', description: 'Name to show it under (letters, digits, dashes); the default is the file\'s own name' }, reason: { type: 'string' } }, ['device', 'path'],
    withStudentCard('preview_media', copy));
  tools.get('preview_media').approved = async (a, caller) => (await copy(a, { ...caller, forceAsk: false }, 'approved')).text;
}
