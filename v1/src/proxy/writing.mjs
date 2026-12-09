import http from 'node:http';
import https from 'node:https';
import { readTokenFile } from '../config.mjs';

const NEON_AUTH_COOKIES = new Set(['shell_session', 'shell_login']);

export function stripNeonAuthCookies(cookieHeader) {
  if (!cookieHeader) return '';
  return String(cookieHeader)
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const eq = part.indexOf('=');
      const name = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase();
      return !NEON_AUTH_COOKIES.has(name);
    })
    .join('; ');
}

export function createServiceProxy({ writingConfig = {}, moneyConfig = {} } = {}) {
  const writingUrl = (writingConfig.url || 'http://127.0.0.1:8790').replace(/\/+$/, '');
  const graderUrl = (writingConfig.graderUrl || 'http://127.0.0.1:8096').replace(/\/+$/, '');
  const writingTokenFile = writingConfig.tokenFile || '';
  const moneyUrl = (moneyConfig.url || '').replace(/\/+$/, '');
  const glanceUrl = moneyConfig.glanceUrl || '';

  async function probe(url, timeoutMs = 2500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      return { ok: res.status < 500, status: res.status, url };
    } catch (err) {
      return { ok: false, status: 0, url, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  function proxyWriting(req, res, strippedPath) {
    const target = new URL(strippedPath || '/', writingUrl + '/');
    const mod = target.protocol === 'https:' ? https : http;
    const token = readTokenFile(writingTokenFile);

    const headers = { ...req.headers, host: target.host };
    if (headers.cookie) {
      const cleaned = stripNeonAuthCookies(headers.cookie);
      if (cleaned) headers.cookie = cleaned;
      else delete headers.cookie;
    }
    if (token && !headers.authorization) {
      headers.authorization = `Bearer ${token}`;
    }

    const proxyReq = mod.request(
      target,
      { method: req.method, headers },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: `Writing workbench unreachable at ${writingUrl}: ${err.message}` }));
      }
    });

    req.pipe(proxyReq);
  }

  async function writingHealth() {
    const [wb, grader] = await Promise.all([
      probe(`${writingUrl}/`),
      probe(`${graderUrl}/health`),
    ]);
    return { writing: wb, grader };
  }

  async function moneyHealth() {
    const glance = await probe(glanceUrl);
    return { url: moneyUrl, glance };
  }

  return { proxyWriting, writingHealth, moneyHealth };
}
