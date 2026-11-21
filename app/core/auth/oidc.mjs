import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');
const sign = (key, data) => createHmac('sha256', key).update(data).digest('base64url');
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

// Signed, expiring cookie value: base64url(json) + "." + hmac. Used for both the login-state cookie and the session cookie.
export function seal(key, obj) { const p = b64u(JSON.stringify(obj)); return `${p}.${sign(key, p)}`; }
export function unseal(key, v) {
  if (typeof v !== 'string' || !v.includes('.')) return null;
  const [p, mac] = v.split('.'); if (!safeEq(mac, sign(key, p))) return null;
  try { const o = JSON.parse(fromB64u(p)); return o.exp && o.exp > Date.now() / 1000 ? o : null; } catch { return null; }
}
const parseCookies = (h = '') => Object.fromEntries(h.split(';').map((c) => c.trim()).filter(Boolean).map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]));
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n : '/');

// OIDC authorization-code + PKCE client (confidential, client_secret_post), for Authelia. Verifies the id_token itself (RS256 via the
// issuer's JWKS, iss, aud, exp, nonce). Only users in `allowed` (matched on preferred_username, email or sub) get a session.
// internalIssuer (optional): where THIS server reaches the provider (e.g. http://authelia:9091 inside Docker). Discovery, token and JWKS calls go
// there with X-Forwarded-Proto/Host naming the public issuer, so the provider still answers as `issuer`; the browser is always sent to the public URL.
export function createOidc({ issuer, internalIssuer = null, clientId, clientSecret, redirectUri, allowed, sessionKey, fetchImpl: rawFetch = fetch, secureCookie = true, ttlHours = 12 }) {
  issuer = issuer.replace(/\/$/, '');
  const inner = internalIssuer ? internalIssuer.replace(/\/$/, '') : null, pub = new URL(issuer);
  const fetchImpl = !inner ? rawFetch : (u, opts = {}) => rawFetch(String(u).startsWith(issuer) ? inner + String(u).slice(issuer.length) : u,
    { ...opts, headers: { ...(opts.headers ?? {}), 'x-forwarded-proto': pub.protocol.replace(':', ''), 'x-forwarded-host': pub.host } });
  const redirect_uri = () => (typeof redirectUri === 'function' ? redirectUri() : redirectUri);
  let disco = null, jwks = null, jwksAt = 0;
  const discover = async () => { if (disco) return disco; const r = await fetchImpl(`${issuer}/.well-known/openid-configuration`); if (!r.ok) throw new Error(`identity provider discovery failed (${r.status})`); return (disco = await r.json()); };
  const getKey = async (kid, force = false) => {
    if (force || !jwks || Date.now() - jwksAt > 600000) { jwks = (await (await fetchImpl((await discover()).jwks_uri)).json()).keys; jwksAt = Date.now(); }
    return jwks.find((k) => k.kid === kid && (!k.use || k.use === 'sig'));
  };
  async function verifyIdToken(token, nonce) {
    const [h, p, s] = String(token).split('.'); if (!s) throw new Error('malformed id_token');
    const header = JSON.parse(fromB64u(h)); if (header.alg !== 'RS256') throw new Error('unsupported id_token alg');
    let jwk = await getKey(header.kid); if (!jwk) jwk = await getKey(header.kid, true);
    if (!jwk) throw new Error('unknown signing key');
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: 'jwk' }), fromB64u(s))) throw new Error('bad id_token signature');
    const c = JSON.parse(fromB64u(p)), now = Date.now() / 1000;
    if (c.iss !== issuer) throw new Error('wrong issuer');
    if (![].concat(c.aud).includes(clientId)) throw new Error('wrong audience');
    if (!c.exp || c.exp < now - 30) throw new Error('id_token expired');
    if (c.nonce !== nonce) throw new Error('nonce mismatch');
    return c;
  }
  const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}; Max-Age=${maxAge}`;
  const redirect = (res, to, cookies = []) => { res.writeHead(302, { location: to, 'set-cookie': cookies, 'cache-control': 'no-store' }); res.end(); };
  const text = (res, code, msg) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(msg); };

  return {
    // The signed-in person for a request, or null.
    userFrom(req) {
      const s = unseal(sessionKey, parseCookies(req.headers.cookie).shell_session);
      return s ? { user: s.u, name: s.n } : null;
    },
    // Handles /auth/*; returns true if it did.
    async handle(req, res, url) {
      if (!url.pathname.startsWith('/auth/')) return false;
      try {
        if (url.pathname === '/auth/login') {
          const state = b64u(randomBytes(16)), nonce = b64u(randomBytes(16)), verifier = b64u(randomBytes(32));
          const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect_uri(), scope: 'openid profile email', state, nonce,
            code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
          redirect(res, `${(await discover()).authorization_endpoint}?${q}`, [cookie('shell_login', seal(sessionKey, { state, nonce, verifier, next: safeNext(url.searchParams.get('next')), exp: Date.now() / 1000 + 600 }), 600)]);
        } else if (url.pathname === '/auth/callback') {
          const st = unseal(sessionKey, parseCookies(req.headers.cookie).shell_login);
          if (!st || !url.searchParams.get('state') || !safeEq(url.searchParams.get('state'), st.state)) return text(res, 400, 'Sign-in expired or invalid. Start again at /auth/login.'), true;
          if (url.searchParams.get('error')) return text(res, 403, `Sign-in refused: ${url.searchParams.get('error')}`), true;
          const tr = await fetchImpl((await discover()).token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code') ?? '', redirect_uri: redirect_uri(), client_id: clientId, client_secret: clientSecret, code_verifier: st.verifier }) });
          if (!tr.ok) return text(res, 400, 'Sign-in failed at the identity provider.'), true;
          const claims = await verifyIdToken((await tr.json()).id_token, st.nonce);
          const ids = [claims.preferred_username, claims.email, claims.sub].filter(Boolean);
          if (!ids.some((i) => allowed.includes(i))) return text(res, 403, 'This account is not allowed to use the shell.'), true;
          const user = claims.preferred_username || claims.email || claims.sub;
          redirect(res, st.next, [cookie('shell_session', seal(sessionKey, { u: user, n: claims.name ?? user, exp: Date.now() / 1000 + ttlHours * 3600 }), ttlHours * 3600), cookie('shell_login', '', 0)]);
        } else if (url.pathname === '/auth/logout') {
          redirect(res, '/', [cookie('shell_session', '', 0)]);
        } else if (url.pathname === '/auth/me') {
          const u = this.userFrom(req);
          res.writeHead(u ? 200 : 401, { 'content-type': 'application/json' }); res.end(JSON.stringify(u ?? { error: 'not signed in', login: '/auth/login' }));
        } else text(res, 404, 'not found');
      } catch (e) { text(res, 400, `Sign-in error: ${e.message}`); }
      return true;
    },
  };
}
