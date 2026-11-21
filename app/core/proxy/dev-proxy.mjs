import http from 'node:http';
import https from 'node:https';

// Dev previews (the Dev previews module): a dev server you are working on, shown inside Neon at /dev/<id>/ behind Neon's own sign-in.
// The apps come from config/modules.json:
//   "devPreviews": { "apps": [ { "id": "shop", "label": "Shop", "target": "http://192.168.1.20:5173", "aliases": ["https://shop-dev.example.com"],
//                                 "sso": { "token": "<name in Settings > Tokens>" } } ] }
// `sso` is optional: when set, the signed-in owner is passed to the dev backend with that shared key in x-lab-sso-key (the backend checks it),
// so the app signs you in as you. The key is read from the token store on each request and never reaches the browser.
const APP_ID = /^[a-z][a-z0-9-]{0,39}$/;
export function devApps(settings = {}, { tokenOf = () => null, users = [] } = {}) {
  const apps = [], problems = [];
  for (const a of Array.isArray(settings?.apps) ? settings.apps.slice(0, 20) : []) {
    if (!APP_ID.test(a?.id ?? '')) { problems.push(`dev preview ${a?.id ?? '?'}: id must be lowercase letters, digits and dashes`); continue; }
    let t; try { t = new URL(a.target); } catch { problems.push(`dev preview ${a.id}: target is not a URL`); continue; }
    if (!['http:', 'https:'].includes(t.protocol) || t.username || t.password || t.pathname !== '/') { problems.push(`dev preview ${a.id}: target must be http(s)://host:port/ with nothing after the port`); continue; }
    const aliases = (Array.isArray(a.aliases) ? a.aliases : []).filter((x) => { try { return /^https?:$/.test(new URL(x).protocol); } catch { return false; } }).slice(0, 10);
    const tokenName = a.sso?.token ? String(a.sso.token) : null;
    apps.push({ id: a.id, label: String(a.label || a.id).slice(0, 40), target: t.origin, nativeBase: !!a.nativeBase, aliases, ...(tokenName ? { ssoKey: () => tokenOf(tokenName) ?? '', ssoUsers: users } : {}) });
  }
  return { apps, problems };
}
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const DROP = new Set(['host', 'cookie', 'authorization', 'origin', 'referer', 'accept-encoding', 'content-length', 'x-neon-dev-authorization', 'x-neon-agent-class', 'x-lab-sso-key']);
export const DEV_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";

export function createDevProxy(app) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(app.id)) throw new Error('Invalid dev app id');
  const prefix = '/dev/' + app.id, target = new URL(app.target);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.pathname !== '/') throw new Error('Invalid dev target');
  const transport = target.protocol === 'https:' ? https : http;
  const aliases = new Set([target.origin, ...(app.aliases || [])]);
  const cookiePrefix = 'neon_dev_' + app.id.replaceAll('-', '_') + '_';
  const matches = p => p === prefix || p.startsWith(prefix + '/');
  const mapUrl = raw => {
    if (typeof raw !== 'string' || !raw || raw.startsWith('#') || matches(raw)) return raw;
    if (raw.startsWith('/') && !raw.startsWith('//')) return prefix + raw;
    try { const u = new URL(raw, target); if (aliases.has(u.origin)) return prefix + (matches(u.pathname) ? u.pathname.slice(prefix.length) : u.pathname) + u.search + u.hash; } catch {}
    return raw;
  };
  const upstreamPath = url => (app.nativeBase ? url.pathname : url.pathname.slice(prefix.length) || '/') + url.search;
  function headers(req, websocket = false, who = null) {
    const out = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (DROP.has(k) || k.startsWith('x-forwarded-') || k.startsWith('x-auth-') || k.startsWith('remote-') || ['x-authenticated-user', 'x-authenticated-email', 'x-neon-user', 'forwarded'].includes(k) || k.startsWith('sec-') && !websocket || !websocket && HOP.has(k)) continue;
      out[k] = v;
    }
    out.host = target.host;
    // Dev sign-in handoff: Neon has already verified the person
    // through Authelia. Tell the dev backend who they are, using a secret only the shell and that backend know. Inbound copies of these
    // headers were dropped above, so the browser can never supply them. Needs a key of 32+ characters AND the signed-in owner.
    if (app.ssoKey && who && who.kind === 'ui' && who.user) {
      const key = app.ssoKey() || '', users = app.ssoUsers || [];
      if (key.length >= 32 && users.includes(who.user)) { out['x-lab-sso-key'] = key; out['remote-email'] = who.user; out['remote-groups'] = 'admins'; }
    }
    out['accept-encoding'] = 'identity';
    if (req.headers['content-length']) out['content-length'] = req.headers['content-length'];
    const cookies = (req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s.startsWith(cookiePrefix)).map(s => s.slice(cookiePrefix.length));
    if (cookies.length) out.cookie = cookies.join('; ');
    // App bearer credentials use a separate header; the shell's Authorization never goes upstream.
    if (req.headers['x-neon-dev-authorization']) out.authorization = req.headers['x-neon-dev-authorization'];
    if (req.headers.origin) out.origin = target.origin;
    if (req.headers.referer) {
      try { const r = new URL(req.headers.referer); if (matches(r.pathname)) out.referer = target.origin + upstreamPath(r); } catch {}
    }
    return out;
  }
  const cookie = raw => {
    const parts = raw.split(';'), pair = parts.shift(), eq = pair.indexOf('=');
    if (eq < 1 || !/^[!#$%&'*+\-.^_\x60|~0-9a-z]+$/i.test(pair.slice(0, eq))) return null;
    // Host-only, app-specific name and path; upstream cannot overwrite the shell sign-in.
    return cookiePrefix + pair + '; ' + parts.map(p => p.trim()).filter(p => !/^(domain|path|samesite)=/i.test(p)).join('; ') + '; Path=' + prefix + '/; SameSite=Lax';
  };
  function bootstrap() {
    // First script on the page. Native router base paths handle navigation; these adapters cover
    // root-relative API calls, forms, static assets and dev WebSockets without exposing LAN URLs.
    return '(' + function (prefix, origins, legacy) {
      const root = location.origin;
      const own = p => p === prefix || p.startsWith(prefix + '/');
      const rewrite = value => {
        if (typeof value !== 'string' || !value || value[0] === '#') return value;
        try {
          const u = new URL(value, location.href);
          if (u.origin !== root && !origins.includes(u.origin) && !origins.includes(u.origin.replace(/^ws/, 'http'))) return value;
          if (own(u.pathname)) { u.protocol = location.protocol; u.host = location.host; return u.href; }
          return root + prefix + u.pathname + u.search + u.hash;
        } catch { return value; }
      };
      const originalFetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const request = input instanceof Request, url = rewrite(request ? input.url : String(input));
        const headers = new Headers(options?.headers || (request ? input.headers : undefined));
        const authorization = headers.get('authorization');
        if (authorization) { headers.set('x-neon-dev-authorization', authorization); headers.delete('authorization'); }
        return originalFetch(request ? new Request(url, input) : url, { ...options, headers });
      };
      const open = XMLHttpRequest.prototype.open, set = XMLHttpRequest.prototype.setRequestHeader;
      XMLHttpRequest.prototype.open = function(method, url, ...rest) { return open.call(this, method, rewrite(String(url)), ...rest); };
      XMLHttpRequest.prototype.setRequestHeader = function(name, value) { return set.call(this, name.toLowerCase() === 'authorization' ? 'x-neon-dev-authorization' : name, value); };
      for (const name of ['WebSocket', 'EventSource']) {
        const Original = window[name]; if (!Original) continue;
        window[name] = new Proxy(Original, { construct(Target, args) {
          let url = rewrite(String(args[0]));
          if (name === 'WebSocket') { const u = new URL(url); u.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'; url = u.href; }
          return Reflect.construct(Target, [url, ...args.slice(1)]);
        } });
      }
      // URL property setters run before the browser starts fetching inserted elements.
      for (const [ctor, attrs] of [[HTMLScriptElement, ['src']], [HTMLLinkElement, ['href']], [HTMLImageElement, ['src']], [HTMLFormElement, ['action']], [HTMLAnchorElement, ['href']], [HTMLSourceElement, ['src']]]) {
        for (const attr of attrs) { const descriptor = Object.getOwnPropertyDescriptor(ctor.prototype, attr); if (!descriptor?.set) continue;
          Object.defineProperty(ctor.prototype, attr, { ...descriptor, set(value) { descriptor.set.call(this, rewrite(String(value))); } });
        }
      }
      const nativeSetAttribute = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function(name, value) {
        return nativeSetAttribute.call(this, name, ['src', 'href', 'action', 'poster'].includes(name.toLowerCase()) ? rewrite(String(value)) : value);
      };
      // Limit the adapter to app-owned links and assets; no mutation of shell UI.
      const fix = node => {
        if (node.nodeType !== 1) return;
        for (const attr of ['src', 'href', 'action', 'poster']) {
          const raw = node.getAttribute(attr);
          if (!raw || raw[0] === '#' || /^(data:|blob:|mailto:|tel:)/.test(raw)) continue;
          const next = rewrite(raw); if (next !== raw) node.setAttribute(attr, next);
        }
        node.querySelectorAll('[src],[href],[action],[poster]').forEach(fix);
      };
      new MutationObserver(records => { for (const r of records) { if (r.type === 'attributes') fix(r.target); else r.addedNodes.forEach(fix); } }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'href', 'action', 'poster'] });
      if (legacy) for (const name of ['pushState', 'replaceState']) { const original = history[name].bind(history); history[name] = (state, title, url) => original(state, title, url == null ? url : rewrite(String(url))); }
    }.toString() + ')(' + JSON.stringify(prefix) + ',' + JSON.stringify([...aliases]) + ',' + JSON.stringify(!app.nativeBase) + ');';
  }
  function transform(text, type) {
    if (type.includes('text/html')) {
      text = text.replace(/\b(src|href|action|poster)=(["'])(\/(?!\/)[^"']*)\2/gi, (_, attr, q, url) => attr + '=' + q + mapUrl(url) + q);
      text = text.replace(/url\((["']?)(\/(?!\/)[^)'"]*)\1\)/g, (_, q, url) => 'url(' + q + mapUrl(url) + q + ')');
      const base = '<base href="' + prefix + '/">';
      const setup = base + '<script src="' + prefix + '/__neon_bridge.js"></script>';
      return /<head(?:\s[^>]*)?>/i.test(text) ? text.replace(/<head(?:\s[^>]*)?>/i, m => m + setup) : setup + text;
    }
    if (type.includes('text/css')) return text.replace(/url\((["']?)(\/(?!\/)[^)'"]*)\1\)/g, (_, q, url) => 'url(' + q + mapUrl(url) + q + ')');
    if (/javascript|ecmascript/.test(type)) {
      text = text.replaceAll('/__nextjs_font/', prefix + '/__nextjs_font/');
      return text.replace(/(\b(?:from|import)\s*(?:\(\s*)?["'])(\/(?!\/)[^"']*)(["'])/g,
        (_, start, url, end) => start + mapUrl(url) + end);
    }
    return text;
  }
  const fail = (res, code = 502, message = app.label + ' dev is not answering') => {
    if (res.headersSent) return res.destroy();
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(message);
  };
  return {
    prefix, matches, app,
    handle(req, res, url, who = null) {
      if (!matches(url.pathname)) return fail(res, 404, 'Unknown dev app');
      if (url.pathname === prefix) { res.writeHead(302, { location: prefix + '/' + url.search, 'cache-control': 'no-store' }); return res.end(); }
      if (url.pathname === prefix + '/__neon_bridge.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); return res.end(bootstrap()); }
      const up = transport.request(target, { ...(app.socketPath ? { socketPath: app.socketPath } : {}), method: req.method, path: upstreamPath(url), headers: headers(req, false, who) }, ur => {
        const out = {};
        for (const [k, v] of Object.entries(ur.headers)) if (!HOP.has(k) && !['set-cookie', 'content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'strict-transport-security', 'service-worker-allowed', 'refresh'].includes(k)) out[k] = v;
        if (ur.headers.location) out.location = mapUrl(ur.headers.location);
        if (ur.headers.link) out.link = String(ur.headers.link).replace(/<([^>]+)>/g, (_, url) => '<' + mapUrl(url) + '>');
        const cookies = ur.headers['set-cookie']?.map(cookie).filter(Boolean); if (cookies?.length) out['set-cookie'] = cookies;
        out['content-security-policy'] = DEV_CSP; out['x-content-type-options'] = 'nosniff'; out['referrer-policy'] = 'same-origin'; out['cache-control'] = 'no-store';
        const type = String(ur.headers['content-type'] || '');
        const rewrite = req.method !== 'HEAD' && !ur.headers['content-encoding'] && /text\/html|text\/css|javascript|ecmascript/.test(type);
        if (!rewrite) { res.writeHead(ur.statusCode, out); res.flushHeaders?.(); ur.pipe(res); ur.on('error', () => res.destroy()); return; }
        const chunks = []; let size = 0;
        ur.on('data', chunk => { size += chunk.length; if (size > (/javascript|ecmascript/.test(type) ? 32 : 12) * 1024 * 1024) { ur.destroy(); fail(res, 502, 'Dev page is too large'); } else chunks.push(chunk); });
        ur.on('end', () => { if (res.destroyed) return; delete out['content-length']; delete out.etag; res.writeHead(ur.statusCode, out); res.end(transform(Buffer.concat(chunks).toString('utf8'), type)); });
        ur.on('error', () => fail(res));
      });
      up.setTimeout(30000, () => up.destroy(new Error('Dev upstream timed out')));
      up.on('error', () => fail(res)); res.on('close', () => up.destroy()); req.pipe(up);
    },
    upgrade(req, socket, head, url) {
      const up = transport.request(target, { ...(app.socketPath ? { socketPath: app.socketPath } : {}), method: 'GET', path: upstreamPath(url), headers: headers(req, true) });
      up.on('upgrade', (ur, upstream, initial) => {
        const lines = ['HTTP/1.1 101 Switching Protocols'];
        for (const [key, value] of Object.entries(ur.headers)) if (key !== 'set-cookie') lines.push(key + ': ' + value);
        socket.write(lines.join('\r\n') + '\r\n\r\n'); if (initial.length) socket.write(initial); if (head.length) upstream.write(head);
        upstream.pipe(socket); socket.pipe(upstream);
        upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
        socket.on('close', () => upstream.destroy()); upstream.on('close', () => socket.destroy());
      });
      const refuse = () => { if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\nDev live connection unavailable'); };
      up.on('response', r => { r.resume(); refuse(); }); up.on('error', refuse); up.setTimeout(15000, () => up.destroy());
      socket.on('close', () => up.destroy()); up.end();
    },
  };
}
export const createDevProxies = (apps) => apps.map(createDevProxy);
