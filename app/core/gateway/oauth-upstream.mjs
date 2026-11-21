// OAuth for an upstream MCP server that has no static token (Money Matters' /mcp: OAuth 2.1, PKCE, refresh tokens). The gateway holds the credential, like it does for
// every other upstream; an assistant never sees it.
//
// The grant is made once by the user with tools/oauth-login.mjs (they sign in and approves in their own browser). That writes
//   ~/.config/neon/oauth/<name>.json   (mode 600, inside the folder the secret wall hides from every assistant)
//   { token_endpoint, client_id, client_secret?, refresh_token, access_token, expires_at, scope }
// and this module keeps it fresh: a refresh when the access token has under a minute left, one refresh at a time, the (possibly rotated) refresh token written back
// atomically. If the file is missing or the refresh is refused (revoked, expired) the token is null and the tool says so instead of failing in a confusing way.
import { readFileSync, writeFileSync, renameSync, chmodSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export function createOAuthToken({ file, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), skewMs = 60000 }) {
  let cache = null, mtime = 0, inflight = null, lastError = null, failed = null;
  const stamp = () => { try { return statSync(file).mtimeMs; } catch { return 0; } };
  const load = () => { try { const j = JSON.parse(readFileSync(file, 'utf8')); return j?.refresh_token && j?.token_endpoint && j?.client_id ? j : null; } catch { return null; } };
  const save = (rec) => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(rec, null, 1)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file);
    mtime = stamp();
  };
  async function refresh(rec) {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rec.refresh_token, client_id: rec.client_id });
    if (rec.client_secret) body.set('client_secret', rec.client_secret);
    const r = await fetchImpl(rec.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: body.toString(), signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`refresh refused: HTTP ${r.status}${j.error ? ` ${String(j.error).slice(0, 60)}` : ''}`);
    const next = { ...rec, access_token: j.access_token, expires_at: now() + (Number(j.expires_in) > 0 ? Number(j.expires_in) : 300) * 1000, refresh_token: j.refresh_token ?? rec.refresh_token, scope: j.scope ?? rec.scope };
    save(next); return next;
  }
  return {
    exists: () => existsSync(file),
    lastError: () => lastError,
    // -> the access token, or null when nobody has signed in (or the grant was revoked); never throws for those cases
    async token() {
      const m = stamp();
      if (!cache || m !== mtime) { cache = load(); mtime = m; if (failed && failed.mtime !== m) { failed = null; lastError = null; } } // a fresh login by the user replaces what is cached and clears an old refusal
      if (!cache) return null;
      if (cache.access_token && cache.expires_at - now() > skewMs) return cache.access_token;
      if (failed && failed.mtime === mtime && now() - failed.at < 60000) return null; // the server refused this very grant a moment ago: do not ask again on every tool call
      try {
        inflight ??= refresh(cache).finally(() => { inflight = null; });
        cache = await inflight; failed = null; lastError = null; return cache.access_token;
      } catch (e) { lastError = e.message; failed = { at: now(), mtime }; return null; }
    },
  };
}
