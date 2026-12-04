import { assertPublic } from './web.mjs';
import { looksStudentUrl, isGradingUrl } from '../policy/policy.mjs';

// A headless browser for when the user is not at a computer. One shared Chromium, one fresh private context per named session (no cookies or
// logins survive; closed after 15 idle minutes). Every request the page makes (not only the first URL) goes through `guard`, so a public page
// cannot pull in lab addresses. A lab page is only reachable after the user approves its origin for that session. Passwords are never typed.
//
// The same session is also the user's. The Stage's web tab streams it (CDP screencast -> JPEG frames, `watch`) and forwards their mouse, keyboard and
// scroll back to it (`input`), so a `browser` tool call and the user act on ONE page and each sees the other's changes. What the user types goes
// straight to the page: it is never logged and never returned, and any field he typed into is hidden from everything Neon reads (the page
// snapshot) or looks at (masked screenshots). Streaming alone does not keep a session alive; only an action does (idle close is unchanged).
const IDLE_MS = 15 * 60 * 1000, MAX_SESSIONS = 3, TEXT_MAX = 15000, REFS_MAX = 60;
const NEVER_LAB = /:(8790|8791|11410|11400|11402)\b/; // the shell, workbench, phone gateway and model brokers are never browsed
const DEFAULT_VP = Object.freeze({ width: 1280, height: 900 });
const VP_MIN = Object.freeze({ width: 360, height: 240 }), VP_MAX = Object.freeze({ width: 1920, height: 1400 });

const SNAP = () => {
  document.querySelectorAll('[data-neon-ref]').forEach((e) => e.removeAttribute('data-neon-ref'));
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const out = []; let n = 0;
  for (const e of document.querySelectorAll('a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[onclick]')) {
    if (n >= 60 || !vis(e)) continue; n++; e.setAttribute('data-neon-ref', String(n));
    // an input's value is only a label for button-like inputs: what a person typed into a field is never shown to Neon
    const tag = e.tagName.toLowerCase(), label = (e.innerText || (/^(button|submit|reset)$/.test(e.type) ? e.value : '') || e.getAttribute('aria-label') || e.placeholder || e.name || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 70);
    out.push(`[${n}] ${tag === 'a' ? 'link' : tag === 'input' ? `input(${e.type})` : tag}${label ? ` "${label}"` : ''}${tag === 'a' ? ` -> ${e.href}` : ''}`);
  }
  // text the user typed into an editable region (contenteditable) is hidden while the page text is read
  const hid = [...document.querySelectorAll('[data-neon-human]')].map((e) => [e, e.style.visibility]);
  for (const [e] of hid) e.style.visibility = 'hidden';
  const text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
  for (const [e, v] of hid) e.style.visibility = v;
  return { title: document.title, text, refs: out };
};
// Elements whose content Neon never sees in a screenshot: passwords, one-time codes, card fields, and anything the user typed into by hand.
const MASK = 'input[type=password],[data-neon-human],input[autocomplete="one-time-code"],input[autocomplete^="cc-"]';
const MARK_HUMAN = () => { const a = document.activeElement; if (a && (a.matches?.('input,textarea') || a.isContentEditable)) a.setAttribute('data-neon-human', '1'); };
const BUTTONS = new Set(['left', 'middle', 'right']);
const num = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : lo));
const KEYNAME = /^(?:.|[A-Z][A-Za-z0-9]{1,15})$/u;

// ownHosts: the user's own private services (Nextcloud): a cloud engine never browses their private pages, the file tools (with their cards) do that job.
export function createBrowser({ launch, guard = assertPublic, now = () => Date.now(), setTimer = setInterval, frameWatchMs = 3000, ownHosts = [] } = {}) {
  const hostOf = (url) => { try { return new URL(url).host.toLowerCase(); } catch { return null; } };
  const own = new Set(ownHosts.map((h) => String(h).toLowerCase()));
  // The user approved this site's private-looking pages for this session. Never covers a grading address.
  const clearedFor = (s, url) => !!s?.cleared.has(hostOf(url)) && !isGradingUrl(url);
  const privateFor = (s, url) => looksStudentUrl(url) && !clearedFor(s, url);
  let browser = null; const sessions = new Map(); let sweeper = null, generation = 0; // `since` tells the Stage that a session is a new one (the old one idled out or was closed)
  const getBrowser = async () => (browser?.isConnected() ? browser : (browser = await launch()));
  const nameOf = (name) => String(name || 'default').slice(0, 40);
  const peek = (name) => sessions.get(nameOf(name));
  // A session the user acts on must already exist (the Stage opens one with `go`); touching it counts as activity, so it idles out like Neon's does.
  const need = (name) => { const s = peek(name); if (!s) throw Object.assign(new Error('no page is open in that session'), { status: 404 }); s.last = now(); return s; };
  const stopCast = async (s) => { const c = s.cast; s.cast = null; if (!c) return; try { await c; await s.cdp?.send('Page.stopScreencast'); await s.cdp?.detach(); } catch {} s.cdp = null; };
  const close = async (name) => {
    name = nameOf(name); const s = sessions.get(name); if (!s) return false; sessions.delete(name);
    clearInterval(s.dog); for (const v of [...s.viewers]) { try { v.end?.(); } catch {} } s.viewers.clear();
    await stopCast(s); try { await s.ctx.close(); } catch {} return true;
  };
  const sweep = async () => { for (const [n, s] of sessions) if (now() - s.last > IDLE_MS) await close(n); if (!sessions.size && browser) { try { await browser.close(); } catch {} browser = null; } };
  const checkUrl = async (s, url) => {
    let u; try { u = new URL(url); } catch { throw new Error('not a valid URL'); }
    if (u.protocol === 'about:' || u.protocol === 'data:' || u.protocol === 'blob:') return;
    if (s.lab.has(u.host)) return;
    await guard(url);
  };
  async function session(name) {
    name = nameOf(name); let s = sessions.get(name);
    if (!s) {
      if (sessions.size >= MAX_SESSIONS) throw new Error(`at most ${MAX_SESSIONS} browser sessions are open; close one with browser_close`);
      const ctx = await (await getBrowser()).newContext({ viewport: { ...DEFAULT_VP }, acceptDownloads: false, serviceWorkers: 'block', locale: 'en-US' });
      s = { name, ctx, page: await ctx.newPage(), lab: new Set(), cleared: new Set(), last: now(), since: ++generation, viewers: new Set(), frame: null, frameAt: 0, cast: null, cdp: null, dog: null, vp: { ...DEFAULT_VP } };
      s.page.on('dialog', (d) => d.dismiss().catch(() => {}));
      await ctx.route('**/*', async (route) => { try { await checkUrl(s, route.request().url()); await route.continue(); } catch { await route.abort('blockedbyclient'); } });
      sessions.set(name, s); sweeper ??= (setTimer(() => sweep().catch(() => {}), 60000)).unref?.();
    }
    s.last = now(); return s;
  }
  const snapshot = async (s) => { const r = await s.page.evaluate(SNAP); return `Title: ${r.title}\nURL: ${s.page.url()}\n\n${r.text.slice(0, TEXT_MAX)}${r.text.length > TEXT_MAX ? '\n[page text truncated]' : ''}\n\nControls (use these numbers):\n${r.refs.join('\n') || '(none)'}`; };
  const settle = (s) => s.page.waitForLoadState('domcontentloaded', { timeout: 8000 }).then(() => s.page.waitForLoadState('networkidle', { timeout: 4000 })).catch(() => {});
  const ref = (s, n) => { n = Number(n); if (!Number.isInteger(n) || n < 1) throw new Error('ref must be a control number from the last snapshot'); return s.page.locator(`[data-neon-ref="${n}"]`).first(); };
  const navigate = async (url, sessionName, { allowLab = false, allowPrivate = false } = {}) => {
    const s = await session(sessionName); const u = new URL(url);
    if (allowLab) { if (NEVER_LAB.test(u.host)) throw new Error('that service is never browsed'); s.lab.add(u.host); }
    if (allowPrivate) s.cleared.add(u.host.toLowerCase());
    await checkUrl(s, url); await s.page.goto(url, { timeout: 25000, waitUntil: 'domcontentloaded' }); return s;
  };
  const stateOf = async (s) => { const url = s.page.url(); return { open: true, session: s.name, since: s.since, url, title: await s.page.title().catch(() => ''), lab: [...s.lab], student: privateFor(s, url), viewport: { ...s.vp } }; };

  // ---- the live view (the user's side of the shared page)
  const pushFrame = (s, buf) => { s.frame = buf; s.frameAt = Date.now(); for (const v of [...s.viewers]) { try { v.frame(buf); } catch {} } };
  const startCast = (s) => {
    if (s.cast) return s.cast;
    const cast = (async () => {
      const cdp = await s.ctx.newCDPSession(s.page); s.cdp = cdp;
      cdp.on('Page.screencastFrame', (f) => { cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); pushFrame(s, Buffer.from(f.data, 'base64')); });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: VP_MAX.width, maxHeight: VP_MAX.height, everyNthFrame: 1 });
    })();
    s.cast = cast; cast.catch(() => { if (s.cast === cast) s.cast = null; }); return cast;
  };
  // The screencast sends frames only when pixels change. A still page (or a viewer that just connected) gets one picture taken the ordinary way, and a
  // quiet page is refreshed every few seconds, which also keeps the stream alive through proxies.
  const snap = async (s) => { try { pushFrame(s, await s.page.screenshot({ type: 'jpeg', quality: 70, timeout: 8000 })); } catch {} };
  const humanMark = (s) => Promise.all(s.page.frames().map((f) => f.evaluate(MARK_HUMAN).catch(() => {})));
  async function applyInput(s, e) {
    const p = s.page;
    switch (e?.t) {
      case 'm': {
        const x = num(e.x, 0, 4000), y = num(e.y, 0, 4000), button = BUTTONS.has(e.b) ? e.b : 'left', clickCount = Math.round(num(e.c ?? 1, 1, 3));
        await p.mouse.move(x, y);
        if (e.a === 'down') await p.mouse.down({ button, clickCount }); else if (e.a === 'up') await p.mouse.up({ button, clickCount });
        return;
      }
      case 'w': await p.mouse.move(num(e.x, 0, 4000), num(e.y, 0, 4000)); await p.mouse.wheel(num(e.dx ?? 0, -3000, 3000), num(e.dy ?? 0, -3000, 3000)); return;
      case 'k': { if (typeof e.k !== 'string' || !KEYNAME.test(e.k)) return; const key = e.k === ' ' ? 'Space' : e.k; if (e.a === 'up') await p.keyboard.up(key); else await p.keyboard.down(key); return; }
      case 't': if (typeof e.s === 'string' && e.s) await p.keyboard.insertText(e.s.slice(0, 5000)); return;
      case 'r': await resize(s, e.w, e.h); return;
    }
  }
  async function resize(s, w, h) {
    const width = Math.round(num(w, VP_MIN.width, VP_MAX.width)), height = Math.round(num(h, VP_MIN.height, VP_MAX.height));
    if (width === s.vp.width && height === s.vp.height) return; s.vp = { width, height }; await s.page.setViewportSize(s.vp);
  }
  return {
    // Is this URL one that needs the user's approval (a lab address) rather than a refusal or a plain open?
    async classifyUrl(url, sessionName) {
      const s = peek(sessionName); let u; try { u = new URL(url); } catch { return 'bad'; }
      if (!['http:', 'https:'].includes(u.protocol)) return 'bad'; if (s?.lab.has(u.host)) return 'public';
      try { await guard(url); return 'public'; } catch (e) { return /private|local/.test(e.message) && !NEVER_LAB.test(u.host) && !/@/.test(u.href) ? 'lab' : 'refused'; }
    },
    async open(url, sessionName, opts = {}) { const s = await navigate(url, sessionName, opts); await settle(s); return snapshot(s); },
    async read(sessionName) { const s = await session(sessionName); return snapshot(s); },
    async click(sessionName, n) { const s = await session(sessionName); await ref(s, n).click({ timeout: 8000 }); await settle(s); return snapshot(s); },
    async type(sessionName, n, text, { submit = false } = {}) {
      const s = await session(sessionName), el = ref(s, n);
      if ((await el.getAttribute('type')) === 'password' || /pass(word)?|pwd|otp|2fa|cvv|card/i.test(`${await el.getAttribute('name')} ${await el.getAttribute('autocomplete')}`)) throw new Error('refused: the browser never types passwords, codes or card numbers. Ask the user to do that part themselves.');
      await el.fill(String(text).slice(0, 2000), { timeout: 8000 }); if (submit) await el.press('Enter'); await settle(s); return snapshot(s);
    },
    // Neon's screenshot: password, code and card fields, and every field the user typed into, are painted over first.
    async screenshot(sessionName, { fullPage = false } = {}) { const s = await session(sessionName); return (await s.page.screenshot({ type: 'png', fullPage, timeout: 15000, mask: [s.page.locator(MASK)] })).toString('base64'); },
    async scroll(sessionName, dy = 800) { const s = await session(sessionName); await s.page.mouse.wheel(0, Math.max(-5000, Math.min(5000, Number(dy) || 800))); await s.page.waitForTimeout(300); return snapshot(s); },
    async back(sessionName) { const s = await session(sessionName); await s.page.goBack({ timeout: 8000 }).catch(() => {}); await settle(s); return snapshot(s); },
    // Is the page this session shows right now a student-data page? Only the private (local) model may read or act on one (checked by the gateway).
    studentPage(sessionName) { const s = peek(sessionName); return !!s && privateFor(s, s.page.url()); },
    pageUrl: (sessionName) => peek(sessionName)?.page.url() ?? null,
    cleared: (sessionName, url) => clearedFor(peek(sessionName), url),
    // What kind of place an address is, whatever any session has been allowed: 'own' (the user's own service) | 'public' | 'lab'.
    async reach(url) { const h = hostOf(url); if (h && own.has(h)) return 'own'; try { await guard(url); return 'public'; } catch { return 'lab'; } },

    // ---- for the Stage (the user). Same sessions as above; `go` opens or navigates, the rest need the session to exist.
    async go(url, sessionName, opts = {}) { return stateOf(await navigate(url, sessionName, opts)); },
    async state(sessionName) { const s = peek(sessionName); return s ? stateOf(s) : { open: false, session: nameOf(sessionName) }; }, // looking does not count as activity
    async history(sessionName, action) {
      const s = need(sessionName);
      if (action === 'back') await s.page.goBack({ timeout: 8000 }).catch(() => {});
      else if (action === 'forward') await s.page.goForward({ timeout: 8000 }).catch(() => {});
      else if (action === 'reload') await s.page.reload({ timeout: 25000, waitUntil: 'domcontentloaded' }).catch(() => {});
      else throw new Error('action must be back, forward or reload');
      return stateOf(s);
    },
    // The user's mouse, scroll, keys and pasted text, in order. Nothing here is logged or returned: a typed password stays between the user and the page.
    async input(sessionName, events) {
      const s = need(sessionName), list = (Array.isArray(events) ? events : []).slice(0, 300), typing = list.some((e) => e?.t === 'k' || e?.t === 't');
      if (typing) await humanMark(s);
      for (const e of list) { try { await applyInput(s, e); } catch {} }
      if (typing) await humanMark(s);
      return { ok: true };
    },
    // Live frames: `viewer.frame(buffer)` per JPEG, `viewer.end()` when the session closes. Returns an unwatch function. Does not create a session or keep one alive.
    async watch(sessionName, viewer) {
      const s = peek(sessionName); if (!s) throw Object.assign(new Error('no page is open in that session'), { status: 404 });
      s.viewers.add(viewer);
      if (s.viewers.size === 1) { s.dog = setInterval(() => { if (Date.now() - s.frameAt >= frameWatchMs) snap(s); }, Math.max(250, frameWatchMs / 3)); s.dog.unref?.(); startCast(s).catch(() => {}); }
      if (s.frame) { try { viewer.frame(s.frame); } catch {} } else snap(s);
      return () => { if (!s.viewers.delete(viewer) || s.viewers.size) return; clearInterval(s.dog); s.dog = null; stopCast(s); };
    },
    close, sweep, sessions: () => [...sessions.keys()], async shutdown() { for (const n of [...sessions.keys()]) await close(n); try { await browser?.close(); } catch {} browser = null; },
  };
}

// In Docker the browser runs in its own container (app/browser/server.mjs), which holds nothing: NEON_BROWSER_WS names it (ws://browser:3000/<token>).
// The guard still runs here: every request the page makes is routed through this process and checked before it leaves.
export async function launchChromium({ home = process.env.HOME, wsEndpoint = null } = {}) {
  const { chromium } = await import('playwright-core');
  if (!wsEndpoint && process.env.NEON_BROWSER_WS_FILE) wsEndpoint = (await import('node:fs')).readFileSync(process.env.NEON_BROWSER_WS_FILE, 'utf8').trim();
  wsEndpoint ??= process.env.NEON_BROWSER_WS || null;
  if (wsEndpoint) return chromium.connect(wsEndpoint, { timeout: 30000 });
  return chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
}
