import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, readTokenFile } from '../config.mjs';

const b64u = (b) => Buffer.from(b).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');
const sign = (key, data) => createHmac('sha256', key).update(data).digest('base64url');
const safeEq = (a, b) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// Signed, expiring cookie value: base64url(json) + "." + hmac. Used for both the login-state cookie and the session cookie.
export function seal(key, obj) {
  const p = b64u(JSON.stringify(obj));
  return `${p}.${sign(key, p)}`;
}

export function unseal(key, v) {
  if (typeof v !== 'string' || !v.includes('.')) return null;
  const [p, mac] = v.split('.');
  if (!safeEq(mac, sign(key, p))) return null;
  try {
    const o = JSON.parse(fromB64u(p));
    return o.exp && o.exp > Date.now() / 1000 ? o : null;
  } catch {
    return null;
  }
}

const parseCookies = (h = '') =>
  Object.fromEntries(
    String(h)
      .split(';')
      .map((c) => c.trim())
      .filter((c) => c.includes('='))
      .map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)])
  );

const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n : '/');

// Hand-off to a dev copy: a short-lived signed ticket, valid for one minute and for one address only.
const HANDOFF_TTL_S = 60;
const originOf = (value) => {
  try {
    const u = new URL(String(value));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : '';
  } catch {
    return '';
  }
};

export function isLoopbackAddress(remoteAddress) {
  const normalized = String(remoteAddress || '')
    .replace(/^::ffff:/, '')
    .trim();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

export function isSameOrigin(req) {
  const rawOrigin = req?.headers?.origin;
  if (!rawOrigin) return false;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (!expectedHost) return false;
  try {
    return new URL(rawOrigin).host === expectedHost;
  } catch {
    return false;
  }
}

// OIDC authorization-code + PKCE client (confidential, client_secret_post), for Authelia.
// Verifies the id_token itself (RS256 via the issuer's JWKS, iss, aud, exp, nonce).
// Only users in `allowed` (matched on preferred_username, email or sub) get a session.
export function createOidc({
  issuer,
  internalIssuer = null,
  clientId,
  clientSecret,
  redirectUri,
  allowed,
  sessionKey,
  fetchImpl: rawFetch = fetch,
  secureCookie = true,
  ttlHours = 12,
  handoff = null,
}) {
  issuer = issuer.replace(/\/$/, '');
  const inner = internalIssuer ? internalIssuer.replace(/\/$/, '') : null;
  const pub = new URL(issuer);
  const fetchImpl = !inner
    ? rawFetch
    : (u, opts = {}) =>
        rawFetch(String(u).startsWith(issuer) ? inner + String(u).slice(issuer.length) : u, {
          ...opts,
          headers: {
            ...(opts.headers ?? {}),
            'x-forwarded-proto': pub.protocol.replace(':', ''),
            'x-forwarded-host': pub.host,
          },
        });
  const redirect_uri = () => (typeof redirectUri === 'function' ? redirectUri() : redirectUri);
  let disco = null;
  let jwks = null;
  let jwksAt = 0;

  const discover = async () => {
    if (disco) return disco;
    const r = await fetchImpl(`${issuer}/.well-known/openid-configuration`);
    if (!r.ok) throw new Error(`identity provider discovery failed (${r.status})`);
    return (disco = await r.json());
  };

  const getKey = async (kid, force = false) => {
    if (force || !jwks || Date.now() - jwksAt > 600000) {
      jwks = (await (await fetchImpl((await discover()).jwks_uri)).json()).keys;
      jwksAt = Date.now();
    }
    return jwks.find((k) => k.kid === kid && (!k.use || k.use === 'sig'));
  };

  async function verifyIdToken(token, nonce) {
    const [h, p, s] = String(token).split('.');
    if (!s) throw new Error('malformed id_token');
    const header = JSON.parse(fromB64u(h));
    if (header.alg !== 'RS256') throw new Error('unsupported id_token alg');
    let jwk = await getKey(header.kid);
    if (!jwk) jwk = await getKey(header.kid, true);
    if (!jwk) throw new Error('unknown signing key');
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: 'jwk' }), fromB64u(s))) {
      throw new Error('bad id_token signature');
    }
    const c = JSON.parse(fromB64u(p));
    const now = Date.now() / 1000;
    if (c.iss !== issuer) throw new Error('wrong issuer');
    if (![].concat(c.aud).includes(clientId)) throw new Error('wrong audience');
    if (!c.exp || c.exp < now - 30) throw new Error('id_token expired');
    if (c.nonce !== nonce) throw new Error('nonce mismatch');
    return c;
  }

  const cookie = (name, value, maxAge) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}; Max-Age=${maxAge}`;
  const redirect = (res, to, cookies = []) => {
    res.writeHead(302, { location: to, 'set-cookie': cookies, 'cache-control': 'no-store' });
    res.end();
  };
  const text = (res, code, msg) => {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(msg);
  };

  return {
    userFrom(req) {
      const s = unseal(sessionKey, parseCookies(req?.headers?.cookie).shell_session);
      return s ? { user: s.u, name: s.n } : null;
    },

    async handle(req, res, url) {
      if (!url.pathname.startsWith('/auth/')) return false;
      try {
        if (url.pathname === '/auth/login') {
          const state = b64u(randomBytes(16));
          const nonce = b64u(randomBytes(16));
          const verifier = b64u(randomBytes(32));
          const q = new URLSearchParams({
            response_type: 'code',
            client_id: clientId,
            redirect_uri: redirect_uri(),
            scope: 'openid profile email',
            state,
            nonce,
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            code_challenge_method: 'S256',
          });
          const loginCookie = seal(sessionKey, {
            state,
            nonce,
            verifier,
            next: safeNext(url.searchParams.get('next')),
            exp: Date.now() / 1000 + 600,
          });
          redirect(res, `${(await discover()).authorization_endpoint}?${q}`, [cookie('shell_login', loginCookie, 600)]);
        } else if (url.pathname === '/auth/callback') {
          const st = unseal(sessionKey, parseCookies(req.headers.cookie).shell_login);
          if (!st || !url.searchParams.get('state') || !safeEq(url.searchParams.get('state'), st.state)) {
            text(res, 400, 'Sign-in expired or invalid. Start again at /auth/login.');
            return true;
          }
          if (url.searchParams.get('error')) {
            text(res, 403, `Sign-in refused: ${url.searchParams.get('error')}`);
            return true;
          }
          const tr = await fetchImpl((await discover()).token_endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              grant_type: 'authorization_code',
              code: url.searchParams.get('code') ?? '',
              redirect_uri: redirect_uri(),
              client_id: clientId,
              client_secret: clientSecret,
              code_verifier: st.verifier,
            }),
          });
          if (!tr.ok) {
            text(res, 400, 'Sign-in failed at the identity provider.');
            return true;
          }
          const claims = await verifyIdToken((await tr.json()).id_token, st.nonce);
          const ids = [claims.preferred_username, claims.email, claims.sub].filter(Boolean);
          if (!ids.some((i) => allowed.includes(i))) {
            text(res, 403, 'This account is not allowed to use Neon.');
            return true;
          }
          const user = claims.preferred_username || claims.email || claims.sub;
          const sessionCookie = seal(sessionKey, {
            u: user,
            n: claims.name ?? user,
            exp: Date.now() / 1000 + ttlHours * 3600,
          });
          redirect(res, st.next, [cookie('shell_session', sessionCookie, ttlHours * 3600), cookie('shell_login', '', 0)]);
        } else if (url.pathname === '/auth/logout') {
          redirect(res, '/', [cookie('shell_session', '', 0)]);
        } else if (url.pathname === '/auth/me') {
          const u = this.userFrom(req);
          res.writeHead(u ? 200 : 401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify(u ?? { error: 'not signed in', login: '/auth/login' }));
        } else if (url.pathname === '/auth/handoff' && handoff) {
          // A dev copy sends the browser here; a signed-in person goes straight back with a ticket, no second sign-in.
          const me = this.userFrom(req);
          if (!me) {
            redirect(res, `/auth/login?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
            return true;
          }
          const to = originOf(url.searchParams.get('to'));
          if (!to || !handoff.copies.includes(to)) {
            text(res, 400, 'That address is not a known dev copy of this Neon.');
            return true;
          }
          const ticket = seal(handoff.secret, {
            u: me.user,
            n: me.name,
            aud: to,
            jti: b64u(randomBytes(12)),
            exp: Date.now() / 1000 + HANDOFF_TTL_S,
          });
          const q = new URLSearchParams({ t: ticket, next: safeNext(url.searchParams.get('next')) });
          redirect(res, `${to}/auth/handoff/accept?${q}`);
        } else {
          text(res, 404, 'not found');
        }
      } catch (e) {
        text(res, 400, `Sign-in error: ${e.message}`);
      }
      return true;
    },
  };
}

// The dev copy's side of the hand-off. It has the same shape as the OIDC client (userFrom + handle), so the server's sign-in
// gate needs no special case: an unsigned browser is sent to the main Neon, which sends it back here with a ticket.
export function createHandoffAuth({ from, self, secret, allowed, sessionKey, ttlHours = 12, secureCookie = false }) {
  const fromOrigin = originOf(from);
  const selfOrigin = originOf(self);
  const used = new Map(); // ticket id -> expiry, so a ticket opens the door once
  const cookie = (name, value, maxAge) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}; Max-Age=${maxAge}`;
  const redirect = (res, to, cookies = []) => {
    res.writeHead(302, { location: to, 'set-cookie': cookies, 'cache-control': 'no-store' });
    res.end();
  };
  const text = (res, code, msg) => {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(msg);
  };
  return {
    userFrom(req) {
      const s = unseal(sessionKey, parseCookies(req?.headers?.cookie).shell_session);
      return s ? { user: s.u, name: s.n } : null;
    },

    async handle(req, res, url) {
      if (!url.pathname.startsWith('/auth/')) return false;
      if (url.pathname === '/auth/login') {
        const q = new URLSearchParams({ to: selfOrigin, next: safeNext(url.searchParams.get('next')) });
        redirect(res, `${fromOrigin}/auth/handoff?${q}`);
      } else if (url.pathname === '/auth/handoff/accept') {
        const now = Date.now() / 1000;
        for (const [id, exp] of used) if (exp < now) used.delete(id);
        const t = unseal(secret, url.searchParams.get('t'));
        const fresh = t && t.exp - now <= HANDOFF_TTL_S + 5;
        if (!fresh || t.aud !== selfOrigin || !t.jti || used.has(t.jti) || !allowed.includes(t.u)) {
          text(res, 403, 'This sign-in link is not valid any more. Open the dev copy again to get a new one.');
          return true;
        }
        used.set(t.jti, t.exp);
        const session = seal(sessionKey, { u: t.u, n: t.n ?? t.u, exp: now + ttlHours * 3600 });
        redirect(res, safeNext(url.searchParams.get('next')), [cookie('shell_session', session, ttlHours * 3600)]);
      } else if (url.pathname === '/auth/logout') {
        redirect(res, '/', [cookie('shell_session', '', 0)]);
      } else if (url.pathname === '/auth/me') {
        const u = this.userFrom(req);
        res.writeHead(u ? 200 : 401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(u ?? { error: 'not signed in', login: '/auth/login' }));
      } else {
        text(res, 404, 'not found');
      }
      return true;
    },
  };
}

// A hand-off secret shorter than 32 characters is treated as missing.
const readHandoffSecret = (h) => {
  const secret = h?.secretFile ? readTokenFile(h.secretFile) : '';
  return secret.length >= 32 ? secret : '';
};

function loadSessionKey(dataDir) {
  const authDir = ensureDir(path.join(dataDir, 'auth'));
  try {
    fs.chmodSync(authDir, 0o700);
  } catch {}
  const keyFile = path.join(authDir, 'session.key');
  if (!fs.existsSync(keyFile)) {
    fs.writeFileSync(keyFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
  }
  return fs.readFileSync(keyFile, 'utf8').trim();
}

export function resolveOidc({ authConfig = null, ownerUser = 'owner', dataDir, env = process.env } = {}) {
  const fromEnv = Boolean(env?.NEON_OIDC_ISSUER);
  const cfg = fromEnv
    ? {
        enabled: true,
        issuer: env.NEON_OIDC_ISSUER,
        internalIssuer: env.NEON_OIDC_INTERNAL_ISSUER || null,
        clientId: env.NEON_OIDC_CLIENT_ID || 'neon',
        clientSecret: env.NEON_OIDC_CLIENT_SECRET_FILE
          ? readTokenFile(env.NEON_OIDC_CLIENT_SECRET_FILE)
          : env.NEON_OIDC_CLIENT_SECRET || '',
        redirectUri:
          env.NEON_OIDC_REDIRECT_URI ||
          (env.NEON_PUBLIC_URL ? `${env.NEON_PUBLIC_URL.replace(/\/$/, '')}/auth/callback` : ''),
        allowed: (env.NEON_ALLOWED_USERS || ownerUser)
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
        secureCookie: env.NEON_OIDC_COOKIE_SECURE !== 'false',
        ttlHours: Number(env.NEON_OIDC_TTL_HOURS || 12),
      }
    : authConfig?.enabled
      ? {
          enabled: true,
          issuer: authConfig.issuer,
          internalIssuer: authConfig.internalIssuer || null,
          clientId: authConfig.clientId || 'neon',
          clientSecret: authConfig.clientSecretFile
            ? readTokenFile(authConfig.clientSecretFile)
            : authConfig.clientSecret || '',
          redirectUri: authConfig.redirectUri || '',
          allowed: Array.isArray(authConfig.allowed) && authConfig.allowed.length ? authConfig.allowed : [ownerUser],
          secureCookie: authConfig.secureCookie !== false,
          ttlHours: Number(authConfig.ttlHours || 12),
        }
      : null;

  // Dev copy: sign-in is handed over from the main Neon (auth.handoff.from) instead of asking the identity provider.
  const h = authConfig?.handoff;
  if (!fromEnv && authConfig?.enabled && h?.from) {
    const secret = readHandoffSecret(h);
    if (!secret) throw new Error('hand-off sign-in is enabled without a secret of at least 32 characters');
    if (!originOf(h.from) || !originOf(h.self)) throw new Error('hand-off sign-in needs a "from" and a "self" address');
    return createHandoffAuth({
      from: h.from,
      self: h.self,
      secret,
      allowed: Array.isArray(authConfig.allowed) && authConfig.allowed.length ? authConfig.allowed : [ownerUser],
      sessionKey: loadSessionKey(dataDir),
      ttlHours: Number(authConfig.ttlHours || 12),
      secureCookie: originOf(h.self).startsWith('https:'),
    });
  }

  if (!cfg?.enabled) return null;
  if (!cfg.issuer) throw new Error('OIDC is enabled without an issuer');
  if (!cfg.clientSecret) throw new Error('OIDC is enabled without a client secret');
  if (!cfg.redirectUri) throw new Error('OIDC is enabled without a redirectUri');

  // Optional: let dev copies of this Neon take over a signed-in session. A missing or short secret just leaves it off.
  let handoff = null;
  const copies = Array.isArray(h?.copies) ? [...new Set(h.copies.map(originOf).filter(Boolean))] : [];
  if (!fromEnv && copies.length) {
    const secret = readHandoffSecret(h);
    if (secret) handoff = { copies, secret };
    else console.warn('neon: auth.handoff.copies is set but its secretFile is missing or shorter than 32 characters; dev hand-off is off');
  }

  return createOidc({
    issuer: cfg.issuer,
    internalIssuer: cfg.internalIssuer,
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    redirectUri: cfg.redirectUri,
    allowed: cfg.allowed,
    sessionKey: loadSessionKey(dataDir),
    secureCookie: cfg.secureCookie,
    ttlHours: cfg.ttlHours,
    handoff,
  });
}
