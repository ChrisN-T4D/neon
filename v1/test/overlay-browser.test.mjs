import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Optional local browser check: no live Neon, credentials, model, or network.
const executablePath = process.env.NEON_TEST_CHROMIUM;
test('browser: final/history parity, missing chunks, copy, activity and request ordering', { skip: !executablePath }, async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath, headless: true });
  const web = fileURLToPath(new URL('../web/', import.meta.url));
  const raw = 'Ready.\n\n## Options\n- One\n- Two\n\n## What I need from you\n- Which route?\n\n## Caveat\nCheck the destination first.';
  const blocks = [
    { type: 'thinking', id: 'think', text: 'Checking the routes.' },
    { type: 'text', id: 'before', text: 'Checking now.' },
    { type: 'tool', id: 'a', name: 'read', ok: false },
    { type: 'tool', id: 'b', parentId: 'a', name: 'read', ok: null },
    { type: 'text', id: 'after', text: raw },
  ];
  const final = { seq: 2, type: 'message', actor: { id: 'opencode' }, data: { role: 'assistant', text: raw, blocks } };
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<html><head></head><body></body></html>' }));
    await page.goto('http://neon.test');
    await page.evaluate(() => {
      window.neonNow = 'idle';
      window.neonSprite = () => document.createElement('i');
      window.setNeonState = (state) => { window.neonNow = state; };
      window.testHistory = [];
      window.testStreams = [];
      window.testCopied = '';
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => { window.testCopied = s; } } });
      window.EventSource = class extends EventTarget {
        constructor() { super(); window.testStreams.push(this); }
        close() {}
      };
      window.testEmit = (ev) => window.testStreams[0].dispatchEvent(new MessageEvent(ev.type, { data: JSON.stringify({ at: new Date().toISOString(), ...ev }) }));
      window.fetch = async (url) => {
        const body = String(url).includes('/chat/state') ? { session: 'main', running: false, runners: [{ id: 'opencode', label: 'OpenCode', klass: 'local', capabilities: { structuredTools: true, steering: true } }], pick: { runner: 'opencode' } }
          : String(url).includes('/tail') ? { events: window.testHistory }
          : String(url).includes('/sessions') ? [] : {};
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      };
    });
    await page.addStyleTag({ path: path.join(web, 'ui/app.css') });
    for (const script of ['ui/pacer.js', 'ui/reply-parts.js', 'overlay-v1.js']) await page.addScriptTag({ path: path.join(web, script) });
    await page.waitForFunction(() => window.testStreams.length > 0);
    await page.evaluate(() => {
      const host = document.createElement('main'); host.style.cssText = 'height:100vh;width:100%;padding:8px;box-sizing:border-box'; document.body.append(host);
      window.neon.dock(host);
    });
    await page.evaluate(() => {
      const emit = (type, seq, data) => window.testEmit({ type, seq, data, actor: { id: 'opencode' } });
      emit('run.started', 1.01, { runner: 'opencode' });
      emit('thought.delta', 1.02, { blockId: 'think', text: 'Checking the routes.' });
      emit('message.delta', 1.03, { blockId: 'before', text: 'Checking now.' });
      emit('tool.call', 1.04, { id: 'a', tool: 'read' });
      emit('tool.call', 1.05, { id: 'b', tool: 'read', parentId: 'a' });
      emit('message', 1.06, { role: 'user', text: 'Please keep both routes.', steered: true });
      emit('message.delta', 1.07, { blockId: 'after', text: 'Ready.\n\n## Options\n- One' }); // simulate dropped later chunks
      emit('tool.result', 1.08, { id: 'a', tool: 'read', ok: false }); // result after later text
    });
    await page.evaluate((ev) => { window.testEmit(ev); window.testEmit({ type: 'run.finished', seq: 2.01, data: {} }); }, final);
    const log = page.locator('.neon-log').first();
    assert.equal(await log.locator('.neon-think').count(), 1);
    assert.equal(await log.locator('.neon-act-group').count(), 1);
    assert.equal(await log.locator('.neon-act-group .neon-act.bad').count(), 1);
    assert.match(await log.locator('.neon-act-group .neon-act').last().textContent(), /incomplete/);
    assert.equal(await log.locator('.neon-m.me').textContent(), 'Please keep both routes.');
    const reply = log.locator('.neon-r').last();
    assert.match(await reply.textContent(), /OneTwo/);
    assert.ok((await reply.textContent()).indexOf('Which route?') < (await reply.textContent()).indexOf('Check the destination'));
    await reply.locator('button[aria-label="Copy message"]').click();
    assert.equal(await page.evaluate(() => window.testCopied), raw);
    await page.setViewportSize({ width: 390, height: 844 });
    await reply.scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.neon-panel').isVisible(), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.NEON_TEST_SCREENSHOT) await page.screenshot({ path: process.env.NEON_TEST_SCREENSHOT, fullPage: true });
    const live = await log.locator('.neon-r, .neon-think, .neon-act-group').allTextContents();
    // Rebuild the same actual renderer from saved blocks as on reopening.
    await page.evaluate((ev) => window.testEmit({ ...ev, seq: 3 }), final);
    const history = await log.locator('.neon-r, .neon-think, .neon-act-group').allTextContents();
    assert.deepEqual(history.slice(live.length), live.map((s) => s.replace(/Copied$/, 'Copy')));
    assert.deepEqual(errors, []);
    await context.close();
  } finally { await browser.close(); }
});
