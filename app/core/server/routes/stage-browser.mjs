// Routes: stage-browser. Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';

export async function stageBrowserRoutes({ stageBrowser, cache, store, json, body }, { req, res, url, who }) {
    // The Stage's shared browser (gateway/browser.mjs): the user sees and drives the SAME page the `browser` tool works on. Signed-in person only. The address check
    // is the browser tool's own (classifyUrl): public pages open, a lab address needs their click on an approval (per origin, per session), the shell, workbench
    // and model services are never browsed. His keystrokes are forwarded and forgotten: nothing here logs or returns them.
    if (url.pathname.startsWith('/stage/browser/')) {
      if (who.kind !== 'ui') return json(res, 403, { error: 'the shared browser is for the signed-in user only' });
      if (!stageBrowser) return json(res, 503, { error: 'the browser is not available on this shell' });
      const site = req.headers['sec-fetch-site']; if (site && site !== 'same-origin' && site !== 'none') return json(res, 403, { error: 'cross-origin request refused' }); // a GET carries the cookie too
      const op = url.pathname.slice('/stage/browser/'.length), fail = (e, code = 502) => json(res, e?.status ?? code, { error: String(e?.message ?? e).split('\n')[0].replace(/^page\.\w+: /, '').slice(0, 300) });
      try {
        if (op === 'state' && req.method === 'GET') return json(res, 200, { ...(await stageBrowser.state(url.searchParams.get('session'))), sessions: stageBrowser.sessions() });
        if (op === 'stream' && req.method === 'GET') {
          const name = url.searchParams.get('session'); if (!(await stageBrowser.state(name)).open) return json(res, 404, { error: 'no page is open in that session' });
          res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=frame', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff', connection: 'keep-alive' });
          res.socket?.setNoDelay(true); let unwatch = null, gone = false, busy = false; res.on('drain', () => { busy = false; });
          res.on('close', () => { gone = true; unwatch?.(); }); // the viewer left (tab hidden, page closed) or the session ended
          const viewer = { frame: (buf) => { if (busy || gone) return; res.write(`--frame\r\ncontent-type: image/jpeg\r\ncontent-length: ${buf.length}\r\n\r\n`); res.write(buf); busy = !res.write('\r\n'); }, end: () => res.end() };
          try { const off = await stageBrowser.watch(name, viewer); if (gone) off(); else unwatch = off; } catch { res.end(); }
          return;
        }
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        const b = await body(req, op === 'input' ? 200000 : 5000);
        if (op === 'go') {
          const raw = String(b.url ?? '').trim(); let u; try { u = new URL(raw); } catch { return json(res, 400, { error: 'That is not a web address.' }); }
          if (raw.length > 2000 || u.username || u.password) return json(res, 400, { error: 'That address is not allowed (no logins in the address).' });
          const kind = await stageBrowser.classifyUrl(raw, b.session);
          if (kind === 'bad') return json(res, 400, { error: 'Only http and https pages can be shown.' });
          if (kind === 'refused') return json(res, 400, { error: 'That address is not allowed: the shell, workbench and model services are never browsed.' });
          if (kind === 'lab' && b.allowLab !== true) return json(res, 200, { needsApproval: true, origin: u.origin, session: b.session || 'default' }); // The user clicks Allow in the Stage, which sends it again with allowLab
          return json(res, 200, await stageBrowser.go(raw, b.session, { allowLab: kind === 'lab' }));
        }
        if (op === 'nav') return json(res, 200, await stageBrowser.history(b.session, b.action));
        if (op === 'input') return json(res, 200, await stageBrowser.input(b.session, b.events));
        if (op === 'close') return json(res, 200, { closed: await stageBrowser.close(b.session) });
        return json(res, 404, { error: 'not found' });
      } catch (e) { return fail(e); }
    }
  return NEXT;
}
