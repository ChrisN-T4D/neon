#!/usr/bin/env node
// One-time sign-in of the Neon shell to an OAuth-protected MCP server (Money Matters). Two steps, so it works from a terminal or a chat session with no interactive input:
//
//   node tools/oauth-login.mjs moneymatter start     registers Neon as an OAuth client, prints a link. Open it in YOUR browser, sign in (Authelia) and approve.
//   node tools/oauth-login.mjs moneymatter finish '<the address your browser ends up on>'
//
// The browser lands on a page that will not load (http://127.0.0.1:8799/callback?code=...&state=...): that is expected. Copy the whole address from the address bar and pass it to
// `finish` within a few minutes (the code is short-lived). The grant is written to ~/.config/neon/oauth/<name>.json (600) and NEVER printed; the shell reads it
// (restart the shell once so the tools appear). Re-run `start` any time to replace the grant; to revoke, delete that file (and the client in the app if you want it gone).
// Scopes: everything the server offers except finance:delete (Neon cannot delete anything). Override with --scopes "a b c".
import { homedir } from 'node:os';
import { readFileSync, writeFileSync, renameSync, chmodSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { config } from '../core/config/index.mjs';

// The Money Matters module's MCP endpoint (NEON_MONEYMATTERS_URL, https://money.<your domain>, set by ./neon setup).
// An address saved in Settings > Add-ons (Money Matters you run yourself) wins over the bundled one's.
const savedMm = (() => { try { const m = config.modules?.moneyMatters; return m?.mode === 'external' && m.url ? m.url : ''; } catch { return ''; } })();
export const SERVICES = { moneymatter: { resource: `${(savedMm || process.env.NEON_MONEYMATTERS_URL || 'https://money.localhost').replace(/\/$/, '')}/mcp`, clientName: 'Neon', withhold: ['finance:delete'] } };
const b64u = (b) => Buffer.from(b).toString('base64url');
const sameOrigin = (a, b) => new URL(a).origin === new URL(b).origin;
const jsonOrThrow = async (r, what) => { const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = null; } if (!r.ok || !j) throw new Error(`${what}: HTTP ${r.status}${j?.error ? ` ${String(j.error).slice(0, 80)}` : ''}`); return j; };

// resource -> { as, scopesSupported, meta } by the standard discovery documents (RFC 9728, then RFC 8414)
export async function discover(resource, fetchImpl = fetch) {
  const u = new URL(resource), origin = u.origin;
  const pr = await jsonOrThrow(await fetchImpl(`${origin}/.well-known/oauth-protected-resource${u.pathname === '/' ? '' : u.pathname}`, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r : fetchImpl(`${origin}/.well-known/oauth-protected-resource`, { signal: AbortSignal.timeout(15000) }))), 'protected-resource metadata');
  const issuer = pr.authorization_servers?.[0]; if (!issuer) throw new Error('the server does not name an authorization server');
  const ia = new URL(issuer);
  const tries = [`${ia.origin}/.well-known/oauth-authorization-server${ia.pathname === '/' ? '' : ia.pathname}`, `${ia.origin}/.well-known/oauth-authorization-server`, `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`];
  let meta = null, last = null;
  for (const t of tries) { try { const r = await fetchImpl(t, { signal: AbortSignal.timeout(15000) }); if (r.ok) { meta = await r.json(); break; } last = `HTTP ${r.status}`; } catch (e) { last = e.message; } }
  if (!meta) throw new Error(`no authorization server metadata (${last})`);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) if (!meta[k]) throw new Error(`the authorization server has no ${k}`);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) if (!sameOrigin(meta[k], issuer)) throw new Error(`${k} is on a different origin than the issuer; refusing`);
  if (!(meta.code_challenge_methods_supported ?? []).includes('S256')) throw new Error('the server does not offer PKCE S256; refusing');
  return { issuer, meta, scopesSupported: pr.scopes_supported ?? meta.scopes_supported ?? [] };
}

export async function start({ name, redirect, scopes, cfgDir, fetchImpl = fetch, service = SERVICES[name] }) {
  const svc = service; if (!svc) throw new Error(`unknown service ${name} (known: ${Object.keys(SERVICES).join(', ')})`);
  const { meta, scopesSupported } = await discover(svc.resource, fetchImpl);
  const scope = scopes ?? scopesSupported.filter((s) => !svc.withhold.includes(s)).join(' ');
  if (!scope.trim()) throw new Error('no scopes to ask for');
  const reg = await jsonOrThrow(await fetchImpl(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ client_name: svc.clientName, redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope }) }), 'client registration');
  if (!reg.client_id) throw new Error('client registration returned no client_id');
  const verifier = b64u(randomBytes(48)), state = b64u(randomBytes(24));
  const url = new URL(meta.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, scope, state, code_challenge: b64u(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: svc.resource })) url.searchParams.set(k, v);
  const dir = `${cfgDir}/oauth`; mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pending = { name, token_endpoint: meta.token_endpoint, client_id: reg.client_id, client_secret: reg.client_secret ?? null, redirect, verifier, state, scope, resource: svc.resource, at: Date.now() };
  const f = `${dir}/${name}.pending.json`; writeFileSync(f, JSON.stringify(pending), { mode: 0o600 }); chmodSync(f, 0o600);
  return { url: url.toString(), scope };
}

export async function finish({ name, returned, cfgDir, fetchImpl = fetch, now = Date.now }) {
  const f = `${cfgDir}/oauth/${name}.pending.json`; if (!existsSync(f)) throw new Error(`nothing pending for ${name}: run start first`);
  const p = JSON.parse(readFileSync(f, 'utf8'));
  if (now() - p.at > 30 * 60 * 1000) { unlinkSync(f); throw new Error('that start is more than 30 minutes old; run start again'); }
  let u; try { u = new URL(returned); } catch { throw new Error('pass the whole address from the browser (it starts with http)'); }
  if (u.origin + u.pathname !== new URL(p.redirect).origin + new URL(p.redirect).pathname) throw new Error('that address is not the redirect this sign-in was started with');
  if (u.searchParams.get('error')) throw new Error(`the server refused: ${u.searchParams.get('error')} ${(u.searchParams.get('error_description') ?? '').slice(0, 120)}`);
  if (u.searchParams.get('state') !== p.state) throw new Error('state does not match: this is not the answer to the link that was printed; run start again');
  const code = u.searchParams.get('code'); if (!code) throw new Error('the address has no code');
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: p.redirect, client_id: p.client_id, code_verifier: p.verifier, resource: p.resource });
  if (p.client_secret) body.set('client_secret', p.client_secret);
  const tok = await jsonOrThrow(await fetchImpl(p.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: body.toString(), signal: AbortSignal.timeout(20000) }), 'token exchange');
  if (!tok.access_token) throw new Error('the token response had no access token');
  if (!tok.refresh_token) throw new Error('the server gave no refresh token (offline_access missing?), so Neon would be signed out within the hour; not saving');
  const rec = { token_endpoint: p.token_endpoint, client_id: p.client_id, client_secret: p.client_secret, access_token: tok.access_token, refresh_token: tok.refresh_token, expires_at: now() + (Number(tok.expires_in) > 0 ? Number(tok.expires_in) : 300) * 1000, scope: tok.scope ?? p.scope, resource: p.resource, granted_at: new Date(now()).toISOString() };
  const out = `${cfgDir}/oauth/${name}.json`, tmp = `${out}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(rec, null, 1)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, out); unlinkSync(f);
  return { scope: rec.scope, expiresInMin: Math.round((rec.expires_at - now()) / 60000), file: out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [name, cmd, arg, ...rest] = process.argv.slice(2);
  const cfgDir = process.env.NEON_CONFIG || process.env.SHELL_CFG || `${homedir()}/.config/neon`;
  const flag = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  try {
    if (cmd === 'start') {
      const { url, scope } = await start({ name, redirect: flag('--redirect', 'http://127.0.0.1:8799/callback'), scopes: flag('--scopes'), cfgDir });
      console.log(`Open this in your browser, sign in and approve:\n\n${url}\n\nScopes asked for: ${scope}\n\nThe browser will then land on a page that does not load. Copy its full address and run:\n  node ${process.argv[1]} ${name} finish '<that address>'`);
    } else if (cmd === 'finish' && arg) {
      const r = await finish({ name, returned: arg, cfgDir });
      console.log(`Signed in. Scopes granted: ${r.scope}. Access token lasts ~${r.expiresInMin} min and renews itself. Saved to ${r.file} (not printed). Restart the shell once so Neon picks up the tools.`);
    } else { console.error(`usage: oauth-login.mjs <${Object.keys(SERVICES).join('|')}> start [--redirect URI] [--scopes "a b"]\n       oauth-login.mjs <name> finish '<address the browser ended on>'`); process.exit(2); }
  } catch (e) { console.error(`oauth-login: ${e.message}`); process.exit(1); }
  void rest;
}
