// Speech to text for the web page. The page streams microphone audio to Neon, and Neon hands the stream to the same Kyutai speech
// recogniser the phone uses (so the web gets real punctuation and capitals instead of the browser's plain text).
//
// Neon is only a pipe here: it checks the sign-in (server.mjs does that before calling us), adds the Kyutai key, and copies the
// bytes both ways. The page speaks the Kyutai protocol itself (web/voice-stt.js), so the key never reaches the browser and no
// WebSocket library is needed on the server.

import net from 'node:net';
import tls from 'node:tls';

export const STT_PATH = '/api/voice/stt';
const DEFAULT_UPSTREAM_PATH = '/api/asr-streaming';
const MAX_SESSIONS = 4;
const MAX_SESSION_MS = 5 * 60 * 1000;

/** "ws://host:10302" -> { secure, host, port, path } or null when unset or not a websocket address. */
export function parseSttUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  let u;
  try { u = new URL(text); } catch { return null; }
  if (!['ws:', 'wss:', 'http:', 'https:'].includes(u.protocol)) return null;
  const secure = u.protocol === 'wss:' || u.protocol === 'https:';
  return { secure, host: u.hostname, port: Number(u.port) || (secure ? 443 : 80), path: `${u.pathname && u.pathname !== '/' ? u.pathname : DEFAULT_UPSTREAM_PATH}${u.search}` };
}

export function createSttProxy({ getConfig = () => ({}), env = process.env, connectFn } = {}) {
  let sessions = 0;

  const settings = () => {
    const cfg = getConfig() || {};
    const target = parseSttUrl(env.KYUTAI_STT_URL || cfg.url);
    const apiKey = String(env.KYUTAI_STT_API_KEY || cfg.apiKey || '').trim() || 'public_token';
    return { target, apiKey };
  };

  const status = () => ({ available: Boolean(settings().target) });

  function reject(socket, code, text) {
    try { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* the client is gone */ }
    socket.destroy();
  }

  // The caller has already checked the Neon sign-in and the same-origin rule (see server.on('upgrade')).
  function proxyUpgrade(req, socket, head) {
    const { target, apiKey } = settings();
    if (!target) return reject(socket, 404, 'Not Found');
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return reject(socket, 400, 'Bad Request');
    if (sessions >= MAX_SESSIONS) return reject(socket, 503, 'Service Unavailable');
    sessions += 1;
    let closed = false;
    const finish = () => { if (!closed) { closed = true; sessions -= 1; } };

    const open = connectFn || ((t, onConnect) => (t.secure
      ? tls.connect({ host: t.host, port: t.port, servername: t.host }, onConnect)
      : net.connect({ host: t.host, port: t.port }, onConnect)));

    const upstream = open(target, () => {
      // Only what Kyutai needs. Not the page's cookies, origin or extensions.
      const lines = [
        `GET ${target.path} HTTP/1.1`,
        `Host: ${target.host}:${target.port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        `Sec-WebSocket-Version: ${req.headers['sec-websocket-version'] || '13'}`,
        `kyutai-api-key: ${apiKey}`,
        '', '',
      ];
      upstream.write(lines.join('\r\n'));
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const timer = setTimeout(() => { upstream.destroy(); socket.destroy(); }, MAX_SESSION_MS);
    timer.unref?.();
    const end = () => { clearTimeout(timer); finish(); upstream.destroy(); socket.destroy(); };
    upstream.on('error', () => { if (!socket.destroyed && !socket.writableEnded && !closed && !upstream.bytesRead) { reject(socket, 502, 'Bad Gateway'); } end(); });
    upstream.on('close', end);
    socket.on('error', end);
    socket.on('close', end);
  }

  return { status, proxyUpgrade };
}
