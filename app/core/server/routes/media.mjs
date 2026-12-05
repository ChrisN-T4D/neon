// Routes: pictures, videos and 3D models shown as mockups (/mockups/<name>.gif and the like; core/server/mockups.mjs says where they are
// read from), and the code of Neon's own model viewer. HTML mockups stay in routes/pages.mjs. Signed-in people only. Returns NEXT when the
// request is not one of these.
// Opened in a frame or a tab, a file is wrapped in a small page that fits it to the space (a browser shows a framed picture at full size and
// cuts it off, and can't show a model at all); asked for as a picture, video or model, it is the file.
// A model's page runs Neon's shipped viewer with the user's sign-in; the model is only data to it, and one that points outside itself is
// refused here (glbProblem). Pages that Neon writes itself keep their wall (routes/pages.mjs).
import { closeSync, constants, createReadStream, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream';
import { MAX_MEDIA_BYTES, MEDIA_TYPES, findMockup, glbProblemIn, mediaType } from '../mockups.mjs';
import { NEXT } from './next.mjs';

const HEADERS = { 'accept-ranges': 'bytes', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN', 'referrer-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'", vary: 'sec-fetch-dest, accept' };
// The name matched MEDIA_FILE (a-z, digits, dashes, a known ending), so it needs no escaping.
const MODEL_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' blob: data:; img-src 'self' blob: data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
const modelViewer = (name) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#15171c;color:#e8eaf0;font:14px/1.4 system-ui,sans-serif}body{display:flex;flex-direction:column}main{flex:1;min-height:0;position:relative}canvas{display:block;width:100%;height:100%;touch-action:none}#note{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:16px;pointer-events:none}#bar{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;padding:8px 10px;background:#1e2129}button,select{font:inherit;color:inherit;background:#2b2f3a;border:1px solid #454b5a;border-radius:6px;padding:6px 10px;min-height:34px}select{max-width:100%}label{display:flex;gap:6px;align-items:center}[hidden]{display:none!important}</style><main><canvas id="view" aria-label="3D model ${name}"></canvas><div id="note" role="status">Loading ${name}\u2026</div></main><div id="bar" hidden><span id="anim" hidden><select id="clip" aria-label="Animation"></select> <button id="play" type="button">Pause</button> <button id="restart" type="button">Restart</button></span><label id="speedbox" hidden>Speed <input id="speed" type="range" min="0.1" max="2" step="0.1" value="1"> <output id="speedval">1.0\u00d7</output></label><label id="loopbox" hidden><input id="loop" type="checkbox" checked> Loop</label><button id="frame" type="button">Reset view</button></div><script type="module" src="/model-viewer.js"></script>`;

// The viewer's code, served here and not by routes/pages.mjs. Paths are from the web folder; three.js add-ons import by bare or relative
// name, and the browser needs the path.
const CODE = { '/model-viewer.js': 'model-viewer.js', '/vendor/GLTFLoader.js': '../../node_modules/three/examples/jsm/loaders/GLTFLoader.js',
  '/vendor/BufferGeometryUtils.js': '../../node_modules/three/examples/jsm/utils/BufferGeometryUtils.js', '/vendor/SkeletonUtils.js': '../../node_modules/three/examples/jsm/utils/SkeletonUtils.js',
  '/vendor/RoomEnvironment.js': '../../node_modules/three/examples/jsm/environments/RoomEnvironment.js' };
const pointed = (code) => code.replace(/\bfrom\s+(['"])three\1/g, "from '/vendor/three.module.js'").replace(/\bfrom\s+(['"])\.\.\/utils\/(BufferGeometryUtils|SkeletonUtils)\.js\1/g, "from '/vendor/$2.js'");

const viewer = (name, type) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title><style>html,body{margin:0;height:100%;background:#111}body{display:flex;align-items:center;justify-content:center}img,video{max-width:100%;max-height:100%;object-fit:contain}</style>${type.startsWith('video/') ? `<video src="${name}" controls autoplay muted loop playsinline></video>` : `<img src="${name}" alt="${name}">`}`;

export async function mediaRoutes({ oidc, webDir, mockupsDir, mediaDir, json }, { req, res, url, who }) {
  const code = webDir && Object.hasOwn(CODE, url.pathname) ? CODE[url.pathname] : null;
  const name = url.pathname.startsWith('/mockups/') ? url.pathname.slice('/mockups/'.length) : null;
  if (req.method !== 'GET' || (!code && (!name || !mediaType(name)))) return NEXT;
  if (!who) {
    if (oidc && (req.headers.accept ?? '').includes('text/html')) { res.writeHead(302, { location: '/auth/login?next=%2F', 'cache-control': 'no-store' }); return res.end(); }
    return json(res, 401, { error: 'unauthorized', ...(oidc ? { login: '/auth/login' } : {}) });
  }
  if (who.kind !== 'ui') return json(res, 403, { error: 'pages are for the signed-in user only' });
  if (code) {
    let text; try { text = pointed(readFileSync(join(webDir, code), 'utf8')); } catch { return json(res, 404, { error: 'not found' }); }
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(text) });
    return res.end(text);
  }
  const found = findMockup({ webDir, mockupsDir, mediaDir }, name);
  let fd = null, size = 0;
  try {
    if (found) { fd = openSync(found.path, found.made ? constants.O_RDONLY | constants.O_NOFOLLOW : constants.O_RDONLY); const st = fstatSync(fd); size = st.isFile() ? st.size : 0; } // the file that was opened, whatever was looked at before
  } catch { /* gone, or swapped for a link since it was looked at */ }
  if (!size || (found.made && size > MAX_MEDIA_BYTES)) { if (fd !== null) closeSync(fd); return json(res, 404, { error: 'not found' }); }
  const { type } = found, model = type === MEDIA_TYPES.glb;
  // Browsers send sec-fetch-dest only over https and localhost; over plain http on the network, a page being opened still asks for text/html.
  const dest = req.headers['sec-fetch-dest'];
  if (dest ? ['document', 'iframe'].includes(dest) : (req.headers.accept ?? '').includes('text/html')) {
    closeSync(fd);
    const page = model ? modelViewer(name) : viewer(name, type);
    res.writeHead(200, { ...HEADERS, ...(model ? { 'content-security-policy': MODEL_CSP } : {}), 'accept-ranges': 'none', 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(page) });
    return res.end(page);
  }
  if (model) { // looked at every time it is handed out: the file may have been written into the workspace and never passed preview_media
    let why; try { why = glbProblemIn(fd, size); } catch { why = 'it could not be read'; }
    if (why) { closeSync(fd); return json(res, 422, { error: `This model can't be shown: ${why}.` }); }
  }
  // A video player asks for byte ranges: one range is answered, anything else gets the whole file.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0, end = size - 1, status = 200;
  if (range && (range[1] || range[2])) {
    if (!range[1]) start = Math.max(size - Number(range[2]), 0);
    else { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), end); }
    if (start > end) { closeSync(fd); res.writeHead(416, { ...HEADERS, 'content-range': `bytes */${size}` }); return res.end(); }
    status = 206;
  }
  res.writeHead(status, { ...HEADERS, 'content-type': type, 'content-length': end - start + 1, ...(status === 206 ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
  pipeline(createReadStream(null, { fd, start, end }), res, () => {}); // a viewer that goes away mid-file is not an error
}
