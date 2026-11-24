// Neon's sign-in to a Google (Gmail) account, one account per click, no terminal. The owner makes a Google OAuth client once (Settings > Add-ons > Email walks
// through it) and saves its id and secret as two tokens; after that every account is: press "Connect a Gmail account", approve at Google, land back on
// /oauth/callback/google, done. The same shape as the Money Matters sign-in (core/addons/mm-signin.mjs), with Google's fixed endpoints instead of discovery.
//
// Safe the way the Money Matters sign-in is: a callback is accepted only if it carries the random `state` written at begin() (a link someone else sends you does
// nothing), the code is single-use and PKCE-bound, the grant is written mode 600 into the folder the secret wall hides from every assistant, and nothing here ever
// returns or logs a token. The scopes asked for are gmail.modify (read, label, archive, trash; NOT permanent delete) and gmail.send. Whether Neon may USE the second
// and third is a separate switch per account (accounts.mjs), off until the owner turns it on.
import { existsSync, readFileSync, writeFileSync, renameSync, chmodSync, mkdirSync, unlinkSync, statSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const GOOGLE = Object.freeze({ auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', revoke: 'https://oauth2.googleapis.com/revoke', profile: 'https://gmail.googleapis.com/gmail/v1/users/me/profile' });
export const SCOPE_MODIFY = 'https://www.googleapis.com/auth/gmail.modify', SCOPE_SEND = 'https://www.googleapis.com/auth/gmail.send';
export const REDIRECT_PATH = '/oauth/callback/google';
export const redirectFor = (origin) => `${origin}${REDIRECT_PATH}`;
export const grantFile = (cfgDir, key) => `${cfgDir}/oauth/gmail-${key}.json`;

const FRESH_MS = 30 * 60 * 1000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const b64u = (b) => Buffer.from(b).toString('base64url');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const writeSecret = (file, value) => { const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file); };

// client: () => { id, secret } | null   (the two saved tokens)     accounts: createAccounts(...)
export function createGoogleSignin({ cfgDir, client, accounts, origin = () => null, fetchImpl = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  if (!cfgDir || typeof client !== 'function' || !accounts) throw new Error('cfgDir, client and accounts are required');
  const pending = `${cfgDir}/oauth/google.pending.json`;
  const stat = (f) => { try { return statSync(f); } catch { return null; } };
  const json = async (r, what) => { const j = await r.json().catch(() => null); if (!r.ok || !j) throw fail(502, `${what}: HTTP ${r.status}${j?.error ? ` ${String(j.error_description ?? j.error).slice(0, 120)}` : ''}`); return j; };
  return {
    // What the card shows. `configured` is false until the client id and secret are saved.
    status() { const p = stat(pending), o = origin(); return { configured: !!client(), pending: !!p && now() - p.mtimeMs < FRESH_MS, accounts: accounts.list(), redirect: o ? redirectFor(o) : null }; },

    async begin({ origin, label }) {
      const c = client(); if (!c) throw fail(409, 'Save the Google client id and secret first (steps 1 and 2), then connect an account.');
      if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(String(origin))) throw fail(400, 'Google only sends the browser back to an https address. Open Neon at its https address (or set NEON_PUBLIC_URL) and try again.');
      const name = String(label ?? '').trim(); if (name.length > 40) throw fail(400, 'Give the account a shorter name (40 characters at most).');
      const verifier = b64u(randomBytes(48)), state = b64u(randomBytes(24)), redirect = redirectFor(origin);
      const url = new URL(GOOGLE.auth);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: c.id, redirect_uri: redirect, scope: `${SCOPE_MODIFY} ${SCOPE_SEND}`, state, code_challenge: b64u(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'false' })) url.searchParams.set(k, v);
      mkdirSync(`${cfgDir}/oauth`, { recursive: true, mode: 0o700 });
      writeSecret(pending, { state, verifier, redirect, label: name, at: now() });
      return { url: url.toString() };
    },

    // pathAndQuery is what the browser asked Neon for (/oauth/callback/google?code=...&state=...). The origin comes from the saved sign-in, never from the request.
    async complete(pathAndQuery) {
      if (!existsSync(pending)) throw fail(409, 'No sign-in is waiting (it may have timed out). Start it again from Settings > Add-ons.');
      let p; try { p = JSON.parse(readFileSync(pending, 'utf8')); } catch { throw fail(409, 'The waiting sign-in is unreadable. Start it again from Settings > Add-ons.'); }
      if (now() - p.at > FRESH_MS) { try { unlinkSync(pending); } catch { /* gone */ } throw fail(409, 'That sign-in is more than 30 minutes old. Start it again.'); }
      const c = client(); if (!c) throw fail(409, 'The Google client id and secret are no longer saved.');
      let u; try { u = new URL(new URL(p.redirect).origin + pathAndQuery); } catch { throw fail(400, 'That address is not a sign-in answer.'); }
      if (u.pathname !== REDIRECT_PATH) throw fail(400, 'That address is not the redirect this sign-in was started with.');
      if (u.searchParams.get('error')) { try { unlinkSync(pending); } catch { /* gone */ } throw fail(400, `Google did not finish the sign-in: ${String(u.searchParams.get('error')).slice(0, 60)}`); }
      if (!same(u.searchParams.get('state') ?? '', p.state)) throw fail(400, 'This is not the answer to the sign-in Neon started. Start it again from Settings > Add-ons.');
      const code = u.searchParams.get('code'); if (!code) throw fail(400, 'Google sent no code.');
      try { unlinkSync(pending); } catch { /* the code is single-use either way */ }
      const tok = await json(await fetchImpl(GOOGLE.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, signal: AbortSignal.timeout(20000),
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: p.redirect, client_id: c.id, client_secret: c.secret, code_verifier: p.verifier }).toString() }), 'Google would not exchange the code');
      if (!tok.access_token) throw fail(502, 'Google sent no access token.');
      if (!tok.refresh_token) throw fail(400, 'Google gave no lasting login (it only does when you approve from the "Connect" button). Remove Neon at myaccount.google.com/permissions and connect again.');
      const granted = String(tok.scope ?? '').split(/\s+/);
      const scopes = { organize: granted.includes(SCOPE_MODIFY), send: granted.includes(SCOPE_SEND) };
      if (!scopes.organize) throw fail(400, 'Google did not grant access to read the mailbox (a box was unticked). Connect again and leave every box ticked.');
      const me = await json(await fetchImpl(GOOGLE.profile, { headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/json' }, signal: AbortSignal.timeout(20000) }), 'Gmail would not say who signed in');
      const account = accounts.upsert({ label: p.label, email: me.emailAddress, scopes });
      mkdirSync(`${cfgDir}/oauth`, { recursive: true, mode: 0o700 });
      writeSecret(grantFile(cfgDir, account.key), { token_endpoint: GOOGLE.token, client_id: c.id, client_secret: c.secret, access_token: tok.access_token, refresh_token: tok.refresh_token, expires_at: now() + (Number(tok.expires_in) > 0 ? Number(tok.expires_in) : 3000) * 1000, scope: tok.scope, email: account.email });
      return { account };
    },

    // Forget an account: tell Google to drop the grant (best effort: if Google cannot be reached the local copy is still deleted), delete the grant and the record.
    async remove(key) {
      const f = grantFile(cfgDir, key); let revoked = false;
      try { const g = JSON.parse(readFileSync(f, 'utf8')); if (g.refresh_token) { const r = await fetchImpl(GOOGLE.revoke, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: g.refresh_token }).toString(), signal: AbortSignal.timeout(10000) }); revoked = r.ok; } } catch { /* offline or no grant */ }
      let had = accounts.remove(key); try { unlinkSync(f); had = true; } catch { /* not there */ }
      return { had, revoked };
    },
  };
}
