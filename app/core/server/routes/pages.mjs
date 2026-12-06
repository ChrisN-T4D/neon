// Routes: pages. Returns NEXT when the request is not one of these, so the next group is tried.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { findMockup } from '../mockups.mjs';
import { NEXT } from './next.mjs';

export async function pagesRoutes({ tokens, oidc, webDir, elevation, uiConfig, ssoCheck, moneyUp, cache, store, moneyMattersSignin, googleSignin, addonControl, mockupsDir, json, body }, { req, res, url, who, px }) {
    const PAGES = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/app.css': ['app.css', 'text/css; charset=utf-8'], '/settings-engines.css': ['settings-engines.css', 'text/css; charset=utf-8'], '/home-cards.js': ['home-cards.js', 'text/javascript; charset=utf-8'], '/lab-card.js': ['lab-card.js', 'text/javascript; charset=utf-8'],'/stage.js': ['stage.js', 'text/javascript; charset=utf-8'], '/client-context.js': ['client-context.js', 'text/javascript; charset=utf-8'], '/slash-menu.js': ['slash-menu.js', 'text/javascript; charset=utf-8'], '/overlay.js': ['overlay.js', 'text/javascript; charset=utf-8'], '/result.js': ['result.js', 'text/javascript; charset=utf-8'],'/session.js': ['session.js', 'text/javascript; charset=utf-8'],'/shell.js': ['shell.js', 'text/javascript; charset=utf-8'], '/coding.js': ['coding.js', 'text/javascript; charset=utf-8'], '/toast.js': ['toast.js', 'text/javascript; charset=utf-8'], '/settings.js': ['settings.js', 'text/javascript; charset=utf-8'], '/settings-rules.js': ['settings-rules.js', 'text/javascript; charset=utf-8'], '/settings-tokens.js': ['settings-tokens.js', 'text/javascript; charset=utf-8'], '/settings-devices.js': ['settings-devices.js', 'text/javascript; charset=utf-8'], '/settings-memory.js': ['settings-memory.js', 'text/javascript; charset=utf-8'], '/settings-instructions.js': ['settings-instructions.js', 'text/javascript; charset=utf-8'], '/settings-schedules.js': ['settings-schedules.js', 'text/javascript; charset=utf-8'], '/settings-maintenance.js': ['settings-maintenance.js', 'text/javascript; charset=utf-8'], '/cad-viewer.js': ['cad-viewer.js', 'text/javascript; charset=utf-8'], '/capture.html': ['capture.html', 'text/html; charset=utf-8'], '/capture.js': ['capture.js', 'text/javascript; charset=utf-8'], '/vendor/three.module.js': ['../../node_modules/three/build/three.module.js', 'text/javascript; charset=utf-8'], '/vendor/three.core.js': ['../../node_modules/three/build/three.core.js', 'text/javascript; charset=utf-8'], '/vendor/OrbitControls.js': ['../../node_modules/three/examples/jsm/controls/OrbitControls.js', 'text/javascript; charset=utf-8'], '/vendor/STLLoader.js': ['../../node_modules/three/examples/jsm/loaders/STLLoader.js', 'text/javascript; charset=utf-8'], '/settings-autoreview.js': ['settings-autoreview.js', 'text/javascript; charset=utf-8'], '/settings-pipeline.js': ['settings-pipeline.js', 'text/javascript; charset=utf-8'], '/settings-pipeline.css': ['settings-pipeline.css', 'text/css; charset=utf-8'], '/settings-intake.js': ['settings-intake.js', 'text/javascript; charset=utf-8'], '/settings-intake.css': ['settings-intake.css', 'text/css; charset=utf-8'] };
    PAGES['/settings-engines.js'] = ['settings-engines.js', 'text/javascript; charset=utf-8'];
    PAGES['/settings-addons.js'] = ['settings-addons.js', 'text/javascript; charset=utf-8'];
    PAGES['/settings-connections.js'] = ['settings-connections.js', 'text/javascript; charset=utf-8'];
    PAGES['/elevation.js'] = ['elevation.js', 'text/javascript; charset=utf-8'];
    PAGES['/elevation.css'] = ['elevation.css', 'text/css; charset=utf-8'];
    PAGES['/elevation-time.js'] = ['elevation-time.js', 'text/javascript; charset=utf-8'];
    PAGES['/layout-editor.css'] = ['layout-editor.css', 'text/css; charset=utf-8'];
    PAGES['/layout-editor.js'] = ['layout-editor.js', 'text/javascript; charset=utf-8'];
    PAGES['/job-status.js'] = ['job-status.js', 'text/javascript; charset=utf-8']; // the pipeline's job chip in the header
    PAGES['/job-status.css'] = ['job-status.css', 'text/css; charset=utf-8'];
    PAGES['/projects.js'] = ['projects.js', 'text/javascript; charset=utf-8']; // the Projects tab: one tab per project (docs/NEON-PROJECTS-PLAN.md)
    PAGES['/projects.css'] = ['projects.css', 'text/css; charset=utf-8'];
    PAGES['/home-cards.css'] = ['home-cards.css', 'text/css; charset=utf-8'];
    PAGES['/plans.js'] = ['plans.js', 'text/javascript; charset=utf-8'];
    PAGES['/plans.css'] = ['plans.css', 'text/css; charset=utf-8'];
    PAGES['/neon/logo.png'] = ['neon/logo.png', 'image/png'];
    for (const n of ['idle', 'thinking', 'working', 'writing', 'speaking', 'listening', 'greet', 'done', 'dive', 'emerge', 'dive-centered', 'emerge-centered']) PAGES[`/neon/${n}.png`] = [`neon/${n}.png`, 'image/png']; // Neon's sprite strips (10 frames each; the error pose reuses thinking, see app.css)
    const mock = /^\/mockups\/([a-z0-9-]+\.html)$/.exec(url.pathname); if (mock) PAGES[url.pathname] = [`mockups/${mock[1]}`, 'text/html; charset=utf-8']; // design mockups: signed-in only, inline styles allowed here and nowhere else
    if (req.method === 'GET' && /^\/oauth\/callback\/[a-z0-9-]{1,40}$/.test(url.pathname)) { // where an OAuth sign-in for Neon lands
      const page = (status, title, html) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' }); res.end(`<!doctype html><meta charset="utf-8"><title>Neon sign-in</title><body style="font:16px system-ui;margin:3em;max-width:40em"><h1>${title}</h1>${html}</body>`); };
      const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
      if (url.pathname === '/oauth/callback/moneymatter' && moneyMattersSignin) { // started from Settings > Add-ons > Money Matters: finish it here, no pasting
        if (!who || who.kind !== 'ui') return page(401, 'Sign in to Neon first', '<p>This browser is not signed in to Neon, so the Money Matters sign-in was not finished. Sign in to Neon, then press the Money Matters sign-in button in Settings &gt; Add-ons again.</p>');
        try {
          await moneyMattersSignin.complete(`${url.pathname}${url.search}`);
          const restart = addonControl ? await addonControl.restart() : { started: false };
          return page(200, 'Neon is signed in to Money Matters', `<p>${restart.started ? 'Neon is restarting to load the Money Matters tools. You can close this tab and go back to Settings &gt; Add-ons.' : 'Restart Neon (<code>./neon restart</code>) so the Money Matters tools appear, then go back to Settings &gt; Add-ons.'}</p>`);
        } catch (e) { return page(e.status ?? 400, 'The sign-in did not finish', `<p>${esc(e.message)}</p><p>Go back to Settings &gt; Add-ons and press the Money Matters sign-in button again.</p>`); }
      }
      if (url.pathname === '/oauth/callback/google' && googleSignin) { // started from Settings > Add-ons > Email > Connect a Gmail account
        if (!who || who.kind !== 'ui') return page(401, 'Sign in to Neon first', '<p>This browser is not signed in to Neon, so the Gmail connection was not finished. Sign in to Neon, then connect the account again from Settings &gt; Add-ons.</p>');
        try {
          const { account } = await googleSignin.complete(`${url.pathname}${url.search}`);
          return page(200, 'Gmail connected', `<p>${esc(account.email)} is connected to Neon. You can close this tab and go back to Settings &gt; Add-ons.</p>`);
        } catch (e) { return page(e.status ?? 400, 'The connection did not finish', `<p>${esc(e.message)}</p><p>Go back to Settings &gt; Add-ons and press Connect a Gmail account again.</p>`); }
      }
      return page(200, 'Almost done', '<p>Copy the whole address from your browser\'s address bar and paste it into the terminal where <code>./neon login</code> is waiting. The code in it works for a few minutes and only once.</p>'); // the terminal way, and any other service
    }
    if (req.method === 'GET' && url.pathname === '/sso-status') { // is the Authelia session (the one sign-in behind the Job Board) still good? signed-in people only
      if (!who) return json(res, 401, { error: 'unauthorized' }); if (who.kind !== 'ui') return json(res, 403, { error: 'for the signed-in user only' });
      const app = url.searchParams.get('app') || '';
      let signedIn = null; try { signedIn = ssoCheck ? await ssoCheck(req, app) : null; } catch { signedIn = null; }
      if (app !== 'money' || !moneyUp) return json(res, 200, { signedIn });
      let up = false; try { up = await moneyUp(); } catch { /* it does not answer */ }
      return json(res, 200, { signedIn, up });
    }
    if (req.method === 'GET' && url.pathname === '/ui-config.js') { // per-install settings the page needs (the Job Board's address); signed-in people only
      if (!who) return json(res, 401, { error: 'unauthorized' }); if (who.kind !== 'ui') return json(res, 403, { error: 'pages are for the signed-in user only' });
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(`window.NEON_UI = ${JSON.stringify(uiConfig).replace(/</g, '\\u003c')};\n`);
    }
    if (webDir && req.method === 'GET' && PAGES[url.pathname]) { // the dashboard itself: signed-in people only
      if (!who) {
        if (oidc && (req.headers.accept ?? '').includes('text/html')) { res.writeHead(302, { location: '/auth/login?next=%2F', 'cache-control': 'no-store' }); return res.end(); }
        return json(res, 401, { error: 'unauthorized', ...(oidc ? { login: '/auth/login' } : {}) });
      }
      if (who.kind !== 'ui') return json(res, 403, { error: 'pages are for the signed-in user only' });
      const [file, type] = PAGES[url.pathname]; let f = join(webDir, file), made = false;
      // A mockup Neon wrote itself lives in the workspace (core/server/mockups.mjs: the shipped ones win on a name clash; a plain file under 2 MB). It is served with a
      // stricter wall than the shipped ones (see the policy below).
      if (mock && !existsSync(f)) { const m = findMockup({ mockupsDir }, mock[1]); if (m) { f = m.path; made = true; } }
      if (!existsSync(f)) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': type, 'cache-control': type === 'image/png' ? 'private, max-age=86400' : 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': mock ? 'SAMEORIGIN' : 'DENY', 'referrer-policy': 'same-origin',
        'content-security-policy': made ? "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'" // walled: its own scripts run, but in an empty origin (no sign-in cookie, no Neon page to reach) with no network, no forms, no frames, no popups
        : "default-src 'self'; style-src 'self'" + (mock ? " 'unsafe-inline'" : '') + "; img-src 'self' blob:; script-src 'self'; connect-src 'self'; frame-src 'self' https:; frame-ancestors " + (mock ? "'self'" : "'none'") + "; base-uri 'none'; form-action 'self'" });
      let content = readFileSync(f); // the three.js add-ons import 'three' by bare name; the browser needs the path
      if (url.pathname === '/vendor/OrbitControls.js' || url.pathname === '/vendor/STLLoader.js') content = content.toString().replace(/\bfrom\s+(['"])three\1/g, "from '/vendor/three.module.js'");
      return res.end(content);
    }
  return NEXT;
}
