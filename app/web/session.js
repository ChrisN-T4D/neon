'use strict';
// One sign-in for everything. Neon's own session lasts 12 hours; Authelia's lasts 12 hours too, or a month with "Remember me".
// When Neon's runs out while Authelia's is still good, going through /auth/login comes straight back signed in (no password), so this:
//   - sends the page through /auth/login whenever a request to Neon answers 401 (and checks every few minutes, and when you come back to the tab),
//   - asks Neon whether the Job Board's sign-in (Authelia's session) is still good, so a tab can say "sign in again" instead of showing a blank frame.
(() => {
  const realFetch = window.fetch.bind(window);
  let leaving = false;
  const relogin = () => {
    if (leaving) return; leaving = true;
    // never loop: if we were sent to sign in less than a minute ago and are still signed out, stop and say so
    let last = 0; try { last = Number(sessionStorage.getItem('neon.relogin') || 0); sessionStorage.setItem('neon.relogin', String(Date.now())); } catch {}
    if (Date.now() - last < 60000) { leaving = false; document.body?.insertAdjacentHTML('afterbegin', '<div class="warnbar" role="alert">You are signed out. <a href="/auth/login">Sign in again</a></div>'); return; }
    location.href = `/auth/login?next=${encodeURIComponent('/' + location.hash)}`;
  };
  window.fetch = async (input, init) => {
    const r = await realFetch(input, init);
    try {
      const u = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (r.status === 401 && u.origin === location.origin && !u.pathname.startsWith('/auth/')) relogin();
    } catch {}
    return r;
  };
  const check = () => realFetch('/auth/me', { credentials: 'same-origin', cache: 'no-store' }).then((r) => { if (r.status === 401) relogin(); }).catch(() => {});
  setInterval(check, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  // { board: true|false|null } — null when Neon cannot tell (then the frame is simply shown)
  const info = (app) => realFetch(`/sso-status?app=${encodeURIComponent(app)}`, { credentials: 'same-origin', cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  window.neonSso = { info, status: (app) => info(app).then((j) => (j ? j.signedIn : null)) }; // info('money') also says up: false when Money Matters does not answer
})();
