import http from 'node:http';
import net from 'node:net';
import { readTokenFile } from '../config.mjs';

// Same-origin reverse proxy for the GenOffice desktop stream (KasmVNC on the Neon host, bound to loopback).
// Neon's own sign-in is the only way in: KasmVNC's password is added here from a token file, so the browser never
// sees it and the stream itself never faces the network. Mounted at /office/* (HTTP) and /office/websockify (upgrade).

const DEFAULT_PREFIX = '/office';
const DEFAULT_USER = 'office';

// Inbound headers that must never reach the stream: anything that carries Neon's identity or could pass for a
// credential of the stream's own.
const DROPPED_REQUEST_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-lab-sso-key',
  'x-authenticated-user',
  'x-authenticated-email',
  'x-neon-user',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
]);

// KasmVNC's admin HTTP API (create/remove users, screenshots, frame stats) is not needed by the web client.
const BLOCKED_PATH = /^\/api(\/|$)/i;

function stripFrameAncestors(csp) {
  return String(csp || '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !/^frame-ancestors\b/i.test(part))
    .join('; ');
}

function isDroppedRequestHeader(name) {
  const lower = String(name || '').toLowerCase();
  return DROPPED_REQUEST_HEADERS.has(lower) || lower.startsWith('remote-') || lower.startsWith('x-auth-');
}

// loginEnforced: the server tells us whether Neon's own sign-in is on. The stream is a whole desktop under a real
// user, so without a sign-in in front of it the proxy refuses to forward unless allowWithoutLogin is set on purpose.
export function createStreamProxy({
  url = '',
  user = DEFAULT_USER,
  tokenFile = '',
  prefix = DEFAULT_PREFIX,
  loginEnforced = false,
  allowWithoutLogin = false,
} = {}) {
  const baseUrl = String(url || '').replace(/\/+$/, '');
  const enabled = Boolean(baseUrl);
  const base = enabled ? new URL(baseUrl + '/') : null;
  const open = loginEnforced === true || allowWithoutLogin === true;
  const NO_LOGIN = 'The Office stream needs Neon sign-in turned on before it will forward anything.';

  function matches(pathname) {
    return enabled && (pathname === prefix || pathname.startsWith(`${prefix}/`));
  }

  // "/office/websockify?x=1" -> { pathname: "/websockify", search: "?x=1" }; null for a path that may not be proxied.
  function mapPath(pathname, search = '') {
    if (!matches(pathname)) return null;
    const rest = pathname.slice(prefix.length) || '/';
    // A leading "//" would read as a protocol-relative URL and could point the proxy at another host.
    if (rest.startsWith('//') || rest.includes('\\') || rest.includes('\0')) return null;
    let decoded;
    try {
      decoded = decodeURIComponent(rest);
    } catch {
      return null;
    }
    // Reject anything that decodes into a dot segment, a backslash, a NUL, a leading "//" or the blocked admin API,
    // so percent-encoding cannot get around the checks above.
    if (decoded.startsWith('//') || decoded.includes('\\') || decoded.includes('\0')) return null;
    if (decoded.split('/').some((seg) => seg === '..' || seg === '.') || BLOCKED_PATH.test(decoded)) return null;
    return { pathname: rest, search: search || '' };
  }

  function authHeader() {
    const secret = readTokenFile(tokenFile);
    if (!secret) return '';
    return `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;
  }

  function upstreamHeaders(req, authorization) {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!isDroppedRequestHeader(k)) headers[k] = v;
    }
    headers.host = base.host;
    // The browser's Origin is Neon's; the stream sits on loopback and has no use for it.
    if (headers.origin) headers.origin = base.origin;
    headers.authorization = authorization;
    return headers;
  }

  function reject(res, status, message) {
    if (res.headersSent) return res.end();
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: message }));
  }

  function proxyHttp(req, res, urlObj) {
    if (!enabled) return reject(res, 404, 'The Office stream is not configured.');
    if (!open) return reject(res, 503, NO_LOGIN);
    if (urlObj.pathname === prefix) {
      // The client loads its files relative to the page, so it has to live at "/office/".
      res.writeHead(302, { location: `${prefix}/${urlObj.search || ''}`, 'cache-control': 'no-store' });
      return res.end();
    }
    const mapped = mapPath(urlObj.pathname, urlObj.search);
    if (!mapped) return reject(res, 403, 'That path is not available through Neon.');
    const authorization = authHeader();
    if (!authorization) return reject(res, 503, 'The Office stream has no password on file, so Neon will not forward to it.');

    const target = new URL(`${base.origin}${mapped.pathname}${mapped.search}`);
    const proxyReq = http.request(
      target,
      { method: req.method, headers: upstreamHeaders(req, authorization) },
      (proxyRes) => {
        const headers = { ...proxyRes.headers };
        delete headers['x-frame-options'];
        if (headers['content-security-policy']) {
          const csp = stripFrameAncestors(headers['content-security-policy']);
          if (csp) headers['content-security-policy'] = csp;
          else delete headers['content-security-policy'];
        }
        // The stream sets no cookies of its own that Neon should hand to the browser.
        delete headers['set-cookie'];
        const loc = headers.location;
        if (typeof loc === 'string' && loc.startsWith('/') && !loc.startsWith('//') && !loc.startsWith(`${prefix}/`)) {
          headers.location = `${prefix}${loc}`;
        }
        res.writeHead(proxyRes.statusCode || 502, headers);
        proxyRes.pipe(res);
      },
    );
    proxyReq.on('error', (err) => reject(res, 502, `The Office stream is unreachable: ${err.message}`));
    req.pipe(proxyReq);
  }

  // The caller has already checked the Neon sign-in and the same-origin rule (see server.on('upgrade')).
  function proxyUpgrade(req, socket, head) {
    let urlObj;
    try {
      urlObj = new URL(req.url || '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    const mapped = open ? mapPath(urlObj.pathname, urlObj.search) : null;
    const authorization = mapped ? authHeader() : '';
    if (!mapped || !authorization) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const port = Number(base.port) || 80;
    const upstream = net.connect(port, base.hostname, () => {
      const headers = upstreamHeaders(req, authorization);
      const lines = Object.entries(headers).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
      upstream.write(`${req.method} ${mapped.pathname}${mapped.search} HTTP/${req.httpVersion}\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
  }

  async function health() {
    if (!enabled) return { ok: false, configured: false };
    const authorization = authHeader();
    if (!authorization) return { ok: false, configured: true, error: 'no password on file' };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(base, { headers: { authorization }, signal: ctrl.signal });
      return { ok: res.status === 200, configured: true, status: res.status };
    } catch (err) {
      return { ok: false, configured: true, status: 0, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  return { enabled, matches, mapPath, proxyHttp, proxyUpgrade, health };
}
