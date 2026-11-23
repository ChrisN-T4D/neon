// Neon's one-time OAuth sign-in to Money Matters' MCP endpoint, from a click instead of a terminal (the CLI is `./neon login moneymatters`; both run the
// same two steps in tools/oauth-login.mjs). begin() registers Neon as an OAuth client and returns the link to open; Money Matters sends the browser back
// to Neon's callback page, which calls complete() with the address it landed on. Safe the same way the CLI is: only a callback that carries the random
// `state` written at begin() is accepted (so a link someone else sends you does nothing), the code is single-use, and the grant is written 0600 and never shown.
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { start as oauthStart, finish as oauthFinish } from '../../tools/oauth-login.mjs';

const FRESH_MS = 30 * 60 * 1000; // the same window the CLI gives a started sign-in
const fail = (status, message) => Object.assign(new Error(message), { status });

export function createMoneyMattersSignin({ cfgDir, address, startImpl = oauthStart, finishImpl = oauthFinish, fetchImpl = fetch, name = 'moneymatter', now = () => Date.now() } = {}) {
  if (!cfgDir || !address) throw new Error('cfgDir and address are required');
  const grant = `${cfgDir}/oauth/${name}.json`, pending = `${cfgDir}/oauth/${name}.pending.json`;
  const stat = (f) => { try { return statSync(f); } catch { return null; } };
  return {
    // What the card shows: is Neon signed in, is a sign-in waiting for the person to finish it in the other tab, and is there an address to sign in to.
    status() { const g = stat(grant), p = stat(pending); return { signedIn: !!g, pending: !!p && now() - p.mtimeMs < FRESH_MS, address: !!address() }; },
    async begin({ origin }) {
      const base = String(address() ?? '').replace(/\/$/, '');
      if (!base) throw fail(409, 'Money Matters has no address yet. Save its address (step 1 or 2) first, then sign in.');
      if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(String(origin))) throw fail(400, 'Neon does not know the address it is reached at, so Money Matters cannot send the browser back to it. Set NEON_PUBLIC_URL.');
      try {
        return await startImpl({ name, redirect: `${origin}/oauth/callback/${name}`, cfgDir, fetchImpl, service: { resource: `${base}/mcp`, clientName: 'Neon', withhold: ['finance:delete'] } });
      } catch (e) { throw fail(502, `Money Matters did not start the sign-in: ${String(e.message || e).slice(0, 200)}`); }
    },
    // pathAndQuery is what the browser asked Neon for (/oauth/callback/moneymatter?code=...&state=...). The origin comes from the saved sign-in, never from the request.
    async complete(pathAndQuery) {
      if (!existsSync(pending)) throw fail(409, 'No sign-in is waiting (it may have timed out). Start it again from Settings > Add-ons.');
      let p; try { p = JSON.parse(readFileSync(pending, 'utf8')); } catch { throw fail(409, 'The waiting sign-in is unreadable. Start it again from Settings > Add-ons.'); }
      try { return await finishImpl({ name, returned: new URL(p.redirect).origin + pathAndQuery, cfgDir, fetchImpl }); }
      catch (e) { throw fail(400, String(e.message || e).slice(0, 300)); }
    },
    // Forget the grant (and any waiting sign-in). Neon drops the tools at its next start.
    signOut() { let had = false; for (const f of [grant, pending]) { try { unlinkSync(f); if (f === grant) had = true; } catch { /* not there */ } } return had; },
  };
}
