import { request } from 'node:http';
import { connect } from 'node:net';

// Same-origin reverse proxy: serves an internal web app (the workbench) under /wb/ for the signed-in person only. The browser never
// sees the app's own credential: the proxy attaches it, and strips the shell's cookie before forwarding. Responses get a strict CSP so
// markup inside a document (student papers render here) cannot run script on the shell's origin.
// The same proxy serves the terminal (ttyd) under /term/: it reaches ttyd over a unix socket (`socketPath`, mode 700 directory, so no other
// process can open a shell), has its own CSP (ttyd's page is one file with inline script and talks WebSocket), and `upgrade` carries the
// WebSocket. The session server decides who may upgrade (signed-in person, same-origin Origin header) before this is called.
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const DROP_REQ = new Set(['cookie', 'authorization', 'host', 'origin', 'referer', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-neon-agent-class']);
const DROP_RES = new Set(['set-cookie', 'content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'strict-transport-security']);
export const PROXY_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
// ttyd's own page (trusted code; terminal output is drawn on a canvas, never as HTML). Inline script is needed; it may only talk to this origin.
export const TERMINAL_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; worker-src 'self' blob:; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";

export function createProxy({ prefix = '/wb', host = '127.0.0.1', port, socketPath = null, token = null, name = 'the workbench', csp = PROXY_CSP }) {
  const target = socketPath ? { socketPath } : { host, port };
  return {
    prefix,
    matches: (pathname) => pathname === prefix || pathname.startsWith(prefix + '/'),
    handle(req, res, url) {
      if (url.pathname === prefix) { res.writeHead(302, { location: `${prefix}/${url.search}`, 'cache-control': 'no-store' }); return res.end(); }
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !DROP_REQ.has(k) && !k.startsWith('sec-')) headers[k] = v;
      headers.host = socketPath ? 'localhost' : `${host}:${port}`; if (token) headers.authorization = `Bearer ${token}`;
      const up = request({ ...target, method: req.method, path: url.pathname.slice(prefix.length) + url.search, headers }, (ur) => {
        const out = {};
        for (const [k, v] of Object.entries(ur.headers)) if (!HOP.has(k) && !DROP_RES.has(k)) out[k] = v;
        out['content-security-policy'] = csp; out['x-content-type-options'] = 'nosniff'; out['referrer-policy'] = 'same-origin';
        res.writeHead(ur.statusCode, out); res.flushHeaders?.(); ur.pipe(res);
        ur.on('error', () => res.destroy());
      });
      up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `${name} is not answering` })); } else res.destroy(); });
      res.on('close', () => up.destroy()); // client left (or SSE ended): drop the upstream request too
      req.pipe(up);
    },
    // WebSocket: replay the handshake to the app (minus the shell's cookie and credentials) and then copy bytes both ways.
    upgrade(req, socket, head, url) {
      const path = url.pathname.slice(prefix.length) + url.search, lines = [`${req.method} ${path} HTTP/1.1`, `Host: ${socketPath ? 'localhost' : `${host}:${port}`}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) { const k = req.rawHeaders[i], l = k.toLowerCase(); if (!DROP_REQ.has(l) && !/[\r\n]/.test(req.rawHeaders[i + 1])) lines.push(`${k}: ${req.rawHeaders[i + 1]}`); }
      if (token) lines.push(`Authorization: Bearer ${token}`);
      const up = connect(socketPath ? { path: socketPath } : { host, port });
      const bail = () => { socket.destroy(); up.destroy(); };
      up.on('connect', () => { up.write(lines.join('\r\n') + '\r\n\r\n'); if (head?.length) up.write(head); up.pipe(socket); socket.pipe(up); });
      up.on('error', () => { // not answering: say so (the page shows it) instead of a silent hang; once bytes have flowed, just drop the connection
        if (socket.writable && !socket.bytesWritten) { socket.end('HTTP/1.1 502 Bad Gateway\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n' + JSON.stringify({ error: `${name} is not answering` })); up.destroy(); } else bail();
      });
      socket.on('error', bail); up.on('close', () => socket.end()); socket.on('close', () => up.destroy());
    },
  };
}
