import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { stripNeonAuthCookies } from './writing.mjs';

const MIN_SSO_KEY_LEN = 32;
const STRIPPED_SSO_HEADERS = new Set([
  'x-lab-sso-key',
  'x-authenticated-user',
  'x-authenticated-email',
  'x-neon-user',
]);

function isStrippedInboundHeader(name) {
  const lower = String(name || '').toLowerCase();
  return (
    STRIPPED_SSO_HEADERS.has(lower) ||
    lower.startsWith('remote-') ||
    lower.startsWith('x-auth-')
  );
}

function stripFrameAncestors(csp) {
  if (!csp) return '';
  return String(csp)
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !/^frame-ancestors\b/i.test(part) && !/^upgrade-insecure-requests\b/i.test(part))
    .join('; ');
}

function rewriteHtml(html, prefix) {
  // Rewrite root-relative attributes (href, src, action, poster) while skipping protocol-relative "//" and already-prefixed paths
  let out = html.replace(
    /(\b(?:href|src|action|poster)\s*=\s*)(["'])\/(?!\/|preview\/)/gi,
    `$1$2${prefix}/`,
  );
  // Rewrite CSS url(/...) inside inline styles
  out = out.replace(
    /(url\(\s*["']?)\/(?!\/|preview\/)/gi,
    `$1${prefix}/`,
  );
  return out;
}

function rewriteCss(css, prefix) {
  return css.replace(
    /(url\(\s*["']?)\/(?!\/|preview\/)/gi,
    `$1${prefix}/`,
  );
}

function rewriteLocation(loc, prefix, targetOrigin) {
  if (!loc) return loc;
  const s = String(loc);
  if (s.startsWith('/') && !s.startsWith('//') && !s.startsWith(`${prefix}/`)) {
    return `${prefix}${s}`;
  }
  if (targetOrigin && s.startsWith(targetOrigin)) {
    const rest = s.slice(targetOrigin.length);
    if (!rest || rest.startsWith('/')) return `${prefix}${rest || '/'}`;
  }
  return s;
}

function rewriteSetCookie(cookies, prefix, isHttps) {
  const list = Array.isArray(cookies) ? cookies : [cookies];
  return list.map((c) => {
    let out = String(c);
    if (/;\s*path=/i.test(out)) {
      out = out.replace(/(;\s*path=)\/([^;\s]*)/i, (_, p, rest) => `${p}${prefix}/${rest}`.replace(/\/+$/, '') || `${p}${prefix}`);
    } else {
      out += `; Path=${prefix}`;
    }
    if (!isHttps) {
      out = out.replace(/;\s*secure\b/gi, '');
    }
    return out;
  });
}

function errorHtml(projectName, previewUrl, message) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    body{margin:0;padding:24px;font:14px/1.5 system-ui,sans-serif;background:#111318;color:#e5e7eb}
    .card{max-width:480px;border:1px solid #2b3040;border-radius:12px;padding:16px 18px;background:#181c24}
    code{font-family:ui-monospace,monospace;font-size:12px;color:#93c5fd;word-break:break-all}
    button{margin-top:12px;padding:7px 14px;border-radius:8px;border:1px solid #3b4254;background:#232836;color:#fff;cursor:pointer;font:inherit}
  </style></head><body><div class="card">
    <strong>Preview unreachable for ${esc(projectName)}</strong>
    <p>Target: <code>${esc(previewUrl)}</code></p>
    <p style="color:#9ca3af">${esc(message)}</p>
    <button onclick="location.reload()">Retry</button>
  </div></body></html>`;
}

export function createPreviewProxy({ projectRegistry, tokenStore = null, allowedSsoUsers = [] }) {
  const allowedUsers = new Set(
    (Array.isArray(allowedSsoUsers) ? allowedSsoUsers : [])
      .map((u) => String(u || '').trim())
      .filter(Boolean),
  );

  function resolveDevSsoHeaders(proj, authUser) {
    const tokenName = typeof proj?.previewSsoToken === 'string' ? proj.previewSsoToken.trim() : '';
    const user = typeof authUser?.user === 'string' ? authUser.user.trim() : '';
    if (!tokenName || !tokenStore || !user || !allowedUsers.has(user) || /[\r\n]/.test(user)) {
      return null;
    }
    let key = '';
    try {
      key = String(tokenStore.get(tokenName) || '').trim();
    } catch {
      return null;
    }
    if (key.length < MIN_SSO_KEY_LEN || /[\r\n]/.test(key)) {
      return null;
    }
    return {
      'x-lab-sso-key': key,
      'remote-email': user,
      'remote-groups': 'admins',
    };
  }

  function resolveTarget(pathname, search = '') {
    const m = pathname.match(/^\/preview\/([^/]+)(\/.*)?$/);
    if (!m) return null;
    const projectId = decodeURIComponent(m[1]);
    const rest = m[2] || '/';
    const proj = projectRegistry.get(projectId);
    if (!proj) return { errorStatus: 404, error: `Unknown project: ${projectId}` };
    if (!proj.previewUrl) return { errorStatus: 400, error: `No previewUrl configured for ${proj.name}` };
    let base;
    try {
      base = new URL(proj.previewUrl);
      if (base.protocol !== 'http:' && base.protocol !== 'https:') {
        throw new Error('Only http/https preview URLs are supported');
      }
    } catch (err) {
      return { errorStatus: 400, error: `Invalid previewUrl for ${proj.name}: ${err.message}` };
    }
    const basePath = base.pathname.replace(/\/+$/, '');
    const targetUrl = new URL(`${basePath}${rest}${search || ''}`, base.origin);
    const prefix = `/preview/${encodeURIComponent(projectId)}`;
    return { projectId, proj, targetUrl, prefix };
  }

  function proxyHttp(req, res, urlObj, authUser = null) {
    const resolved = resolveTarget(urlObj.pathname, urlObj.search);
    if (!resolved) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    if (resolved.error) {
      res.writeHead(resolved.errorStatus || 400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(resolved.error);
      return;
    }

    // Ensure trailing slash on bare /preview/<id> so relative links resolve cleanly
    if (urlObj.pathname === resolved.prefix) {
      res.writeHead(302, { Location: `${resolved.prefix}/${urlObj.search || ''}` });
      res.end();
      return;
    }

    const { proj, targetUrl, prefix } = resolved;
    const mod = targetUrl.protocol === 'https:' ? https : http;
    const isHttpsReq = req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https';

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (isStrippedInboundHeader(k)) continue;
      headers[k] = v;
    }
    headers.host = targetUrl.host;
    headers['accept-encoding'] = 'identity';
    if (headers.cookie) {
      const cleaned = stripNeonAuthCookies(headers.cookie);
      if (cleaned) headers.cookie = cleaned;
      else delete headers.cookie;
    }
    if (headers.origin) headers.origin = targetUrl.origin;
    if (headers.referer) {
      try {
        const refUrl = new URL(headers.referer);
        const refRest = refUrl.pathname.startsWith(prefix) ? (refUrl.pathname.slice(prefix.length) || '/') : '/';
        headers.referer = `${targetUrl.origin}${refRest}${refUrl.search || ''}`;
      } catch {
        headers.referer = `${targetUrl.origin}/`;
      }
    }
    const ssoHeaders = resolveDevSsoHeaders(proj, authUser);
    if (ssoHeaders) {
      Object.assign(headers, ssoHeaders);
    }

    const proxyReq = mod.request(
      targetUrl,
      { method: req.method, headers, timeout: 20_000 },
      (proxyRes) => {
        const outHeaders = { ...proxyRes.headers };
        delete outHeaders['x-frame-options'];
        if (outHeaders['content-security-policy']) {
          const cleaned = stripFrameAncestors(outHeaders['content-security-policy']);
          if (cleaned) outHeaders['content-security-policy'] = cleaned;
          else delete outHeaders['content-security-policy'];
        }
        if (outHeaders['content-security-policy-report-only']) {
          const cleaned = stripFrameAncestors(outHeaders['content-security-policy-report-only']);
          if (cleaned) outHeaders['content-security-policy-report-only'] = cleaned;
          else delete outHeaders['content-security-policy-report-only'];
        }
        if (outHeaders.location) {
          outHeaders.location = rewriteLocation(outHeaders.location, prefix, targetUrl.origin);
        }
        if (outHeaders['set-cookie']) {
          outHeaders['set-cookie'] = rewriteSetCookie(outHeaders['set-cookie'], prefix, isHttpsReq);
        }

        const ctype = String(outHeaders['content-type'] || '').toLowerCase();
        const isHtml = ctype.includes('text/html');
        const isCss = ctype.includes('text/css');

        if (!isHtml && !isCss) {
          res.writeHead(proxyRes.statusCode || 502, outHeaders);
          proxyRes.pipe(res);
          return;
        }

        const chunks = [];
        proxyRes.on('data', (c) => chunks.push(c));
        proxyRes.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const rewritten = isHtml ? rewriteHtml(raw, prefix) : rewriteCss(raw, prefix);
          const buf = Buffer.from(rewritten, 'utf8');
          delete outHeaders['content-encoding'];
          delete outHeaders['transfer-encoding'];
          outHeaders['content-length'] = String(buf.length);
          res.writeHead(proxyRes.statusCode || 200, outHeaders);
          res.end(buf);
        });
      },
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(errorHtml(proj.name, proj.previewUrl, err.message));
      }
    });

    req.pipe(proxyReq);
  }

  function proxyUpgrade(req, socket, head, authUser = null) {
    let urlObj;
    try {
      urlObj = new URL(req.url || '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    const resolved = resolveTarget(urlObj.pathname, urlObj.search);
    if (!resolved || resolved.error) {
      socket.destroy();
      return;
    }
    const { proj, targetUrl } = resolved;
    const ssoHeaders = resolveDevSsoHeaders(proj, authUser);
    const port = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);
    const upstream = net.connect(port, targetUrl.hostname, () => {
      const pathAndQuery = `${targetUrl.pathname}${targetUrl.search || ''}`;
      const headerLines = Object.entries(req.headers)
        .flatMap(([k, v]) => {
          const lower = k.toLowerCase();
          if (isStrippedInboundHeader(lower)) return [];
          if (lower === 'host') return [`${k}: ${targetUrl.host}`];
          if (lower === 'cookie') {
            const cleaned = stripNeonAuthCookies(v);
            return cleaned ? [`${k}: ${cleaned}`] : [];
          }
          return [`${k}: ${v}`];
        });
      if (ssoHeaders) {
        for (const [k, v] of Object.entries(ssoHeaders)) {
          headerLines.push(`${k}: ${v}`);
        }
      }
      upstream.write(`${req.method} ${pathAndQuery} HTTP/${req.httpVersion}\r\n${headerLines.join('\r\n')}\r\n\r\n`);
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  }

  return { proxyHttp, proxyUpgrade };
}
