// What a page Neon wrote itself asks for that its wall will refuse (core/server/routes/pages.mjs: default-src 'none', only inline style and
// script, only data: pictures and fonts, no network). Such a page comes up blank or broken in the user's browser with no error that anyone
// reads, so open_workspace looks here first and tells the engine that wrote it instead (core/server/mockups.mjs).
// -> { breaks, degrades }: breaks stop the page from working (a script, a picture, a video, a fetch); degrades only make it plainer (a
// stylesheet, a font, a background). It is a check for honest mistakes, not the wall itself: the browser enforces that whatever this finds.
// Every pass over the page is linear or bounded, because it can be 2 MB of anything.

const MAX_LISTED = 8;
const TAG = /<([a-zA-Z][^\s/>]*)/y;
const ATTR = /[\s/]*([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'xmp']); // what is inside these is text, not tags
const JS_TYPE = /^(|module|(text|application)\/(x-)?(java|ecma)script)$/;
const CSS_URL = /url\(\s*(?:"([^"]{0,2000})|'([^']{0,2000})|([^"')\s]{0,2000}))/gi;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s;]{0,200})/gi;
// import ... from 'x' and export ... from 'x' (modules only). Any of them is refused: the wall allows no second file, not even a data: one.
const STATIC_IMPORT = /(?:^|[;\n}])[ \t]{0,200}(?:import|export)\b\s{0,50}(?:[\w$*{},\s]{0,300}?\bfrom\s{0,50})?(["'])([^"'\n]{1,500})\1/g;
const FILE_EXT = 'glb|gltf|obj|stl|fbx|png|jpe?g|gif|webp|hdr|exr|json|bin|mp3|wav|ogg|mp4|webm|svg';
// Calls that fetch something, when the address is written out. [pattern with the address in group 2, how to name it]
const JS_ASKS = [
  [/(?<![\w$.])import\s{0,20}\(\s{0,20}(["'`])([^"'`\n]{0,120})/g, (u) => `import("${u}")`],
  [/(?<![\w$.])(?:(?:window|self|globalThis)\.)?fetch\s{0,20}\(\s{0,20}(["'`])([^"'`\n]{0,120})/g, (u) => `fetch("${u}")`],
  [/(?<![\w$.])new\s{1,20}(?:Worker|SharedWorker|WebSocket|EventSource)\s{0,20}\(\s{0,20}(["'`])([^"'`\n]{0,120})/g, (u) => `a worker or socket at "${u}"`],
  [/\.open\(\s{0,20}["'`](?:GET|POST|PUT|DELETE|HEAD)["'`]\s{0,20},\s{0,20}(["'`])([^"'`\n]{0,120})/gi, (u) => `a request for "${u}"`],
  [new RegExp(`\\.load(?:Async)?\\(\\s{0,20}(["'\`])([^"'\`\\n]{0,300}\\.(?:${FILE_EXT}))\\1`, 'gi'), (u) => `load("${u}")`],
  [/\.src\s{0,20}=\s{0,20}(["'`])(?!data:|blob:)([^"'`\n]{0,300}\.(?:png|jpe?g|gif|webp|svg|mp4|webm|mp3|wav|ogg|js))\1/gi, (u) => `.src = "${u}"`],
];

const inline = (u) => /^\s*data:/i.test(u);
const nothing = (u) => { const t = u.trim(); return !t || t.startsWith('#') || t.startsWith('%23') || t === 'about:blank'; };
const shown = (u) => { const t = u.trim().replace(/[\u0000-\u001f\s]+/g, ' '); return inline(t) ? 'data:…' : t.length > 80 ? `${t.slice(0, 80)}…` : t; };

// Drops /* comments */. `opens` says whether the character before "/*" lets it start one ('image/*' in a script string does not).
function stripComments(s, opens = () => true) {
  let out = '', from = 0, at = 0;
  for (;;) {
    const a = s.indexOf('/*', at); if (a === -1) break;
    if (a > 0 && !opens(s[a - 1])) { at = a + 2; continue; }
    const b = s.indexOf('*/', a + 2); if (b === -1) break;
    out += `${s.slice(from, a)} `; from = at = b + 2;
  }
  return out + s.slice(from);
}

// Each start tag with its attributes, and the text of the raw-text ones.
function* elements(html) {
  let i = 0;
  while ((i = html.indexOf('<', i)) !== -1) {
    if (html.startsWith('<!--', i)) { const e = html.indexOf('-->', i + 4); i = e === -1 ? html.length : e + 3; continue; }
    TAG.lastIndex = i; const m = TAG.exec(html);
    if (!m) { if ('/!?'.includes(html[i + 1] ?? ' ')) { const e = html.indexOf('>', i + 1); i = e === -1 ? html.length : e + 1; } else i += 1; continue; }
    const name = m[1].toLowerCase(), attrs = Object.create(null); let j = TAG.lastIndex;
    for (;;) { ATTR.lastIndex = j; const a = ATTR.exec(html); if (!a) break; const k = a[1].toLowerCase(); if (!(k in attrs)) attrs[k] = a[2] ?? a[3] ?? a[4] ?? ''; j = ATTR.lastIndex; }
    const e = html.indexOf('>', j); i = e === -1 ? html.length : e + 1;
    let text = '';
    if (RAW_TEXT.has(name)) { const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi'); close.lastIndex = i; const end = close.exec(html)?.index ?? html.length; text = html.slice(i, end); i = end; }
    yield { name, attrs, text };
  }
}

function scanCss(css, degrade) {
  const s = stripComments(css);
  for (const m of s.matchAll(CSS_IMPORT)) degrade(`@import "${shown(m[1])}"`);
  for (const m of s.replace(/@import[^;\n]*/gi, '').matchAll(CSS_URL)) { const u = m[1] ?? m[2] ?? m[3] ?? ''; if (!nothing(u) && !inline(u)) degrade(`url(${shown(u)})`); }
}

function scanJs(js, isModule, bad) {
  const code = stripComments(js.replace(/^[ \t]*\/\/[^\n]*$/gm, ''), (before) => /[\s;{}(),]/.test(before)); // a library's examples live in its comments
  if (isModule) for (const m of code.matchAll(STATIC_IMPORT)) bad(`import from "${shown(m[2])}"`);
  for (const [pattern, say] of JS_ASKS) for (const m of code.matchAll(pattern)) bad(say(shown(m[2])));
}

export function wallProblems(html) {
  const breaks = new Set(), degrades = new Set();
  const into = (set) => (what) => { if (set.size < MAX_LISTED) set.add(what); };
  const bad = into(breaks), degrade = into(degrades);
  for (const { name, attrs: a, text } of elements(String(html))) {
    const tag = (attr, u) => `<${name} ${attr}="${shown(u)}">`;
    if (a.style) scanCss(a.style, degrade);
    if (name === 'script') {
      const type = (a.type ?? '').split(';')[0].trim().toLowerCase(); if (!JS_TYPE.test(type)) continue; // a block of data, never run or fetched
      const src = a.src ?? a.href ?? a['xlink:href'];
      if (src !== undefined) bad(tag('src', src)); else scanJs(text, type === 'module', bad);
    } else if (name === 'style') scanCss(text, degrade);
    else if (name === 'link') { if (/\bstylesheet\b/i.test(a.rel ?? '') && a.href?.trim()) degrade(`<link rel="stylesheet" href="${shown(a.href)}">`); }
    else if (name === 'img' || (name === 'input' && a.type?.toLowerCase() === 'image')) {
      if (a.src && !nothing(a.src) && !inline(a.src)) bad(tag('src', a.src));
      else if (a.srcset?.trim() && !/data:/i.test(a.srcset)) bad(tag('srcset', a.srcset));
    } else if (name === 'video' || name === 'audio') { // media may not even be a data: address here
      if (a.src?.trim()) bad(tag('src', a.src));
      if (a.poster?.trim() && !inline(a.poster)) degrade(tag('poster', a.poster));
    } else if (name === 'source') { if (a.src?.trim()) bad(tag('src', a.src)); else if (a.srcset?.trim() && !/data:/i.test(a.srcset)) bad(tag('srcset', a.srcset)); }
    else if (name === 'track') { if (a.src?.trim()) degrade(tag('src', a.src)); }
    else if (name === 'iframe' || name === 'frame' || name === 'embed') { if (a.src && !nothing(a.src)) bad(tag('src', a.src)); }
    else if (name === 'object') { if (a.data && !nothing(a.data)) bad(tag('data', a.data)); }
    else if (name === 'image' || name === 'use') { const u = a.href ?? a['xlink:href']; if (u && !nothing(u) && !(name === 'image' && inline(u))) bad(tag('href', u)); }
  }
  return { breaks: [...breaks], degrades: [...degrades] };
}
