import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startThinking, finishThinking } from '../web/ui/ambient/live-thinking.js';

test('pending thinking adopts the stream; finishing preserves text and clears empty placeholders', () => {
  const c = { thread: { messages: [] } };
  const pending = startThinking(c, 'pending');
  assert.equal(startThinking(c, 'started'), pending);
  pending.text += 'Checking the route.';
  finishThinking(c);
  assert.equal(pending.active, false);
  assert.equal(c.thinkMsg, null);
  assert.deepEqual(c.thread.messages.map((m) => m.text), ['Checking the route.']);
  startThinking(c, 'next');
  finishThinking(c);
  assert.equal(c.thread.messages.length, 1);
  const next = startThinking(c, 'next-block');
  next.text = 'Checking the result.';
  finishThinking(c);
  assert.deepEqual(c.thread.messages.map((m) => m.role), ['thinking', 'thinking']);
});

const executablePath = process.env.NEON_TEST_CHROMIUM;
test('thinking preview streams safely and expansion survives redraws and completion', { skip: !executablePath }, async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.route('http://thinking.test/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/live-thinking.js') return route.fulfill({ contentType: 'text/javascript', body: await fs.readFile(new URL('../web/ui/ambient/live-thinking.js', import.meta.url), 'utf8') });
      if (pathname === '/live.css') return route.fulfill({ contentType: 'text/css', body: await fs.readFile(new URL('../web/ui/ambient/live.css', import.meta.url), 'utf8') });
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><link rel="stylesheet" href="/live.css"><main></main><script type="module">
        import { startThinking, finishThinking, thinkingCard } from '/live-thinking.js';
        window.c = { thread: { messages: [] } };
        window.m = startThinking(c, 'pending');
        window.draw = () => document.querySelector('main').replaceChildren(thinkingCard(m));
        window.update = (text, done = false) => { m.text = text; if (done) finishThinking(c); draw(); };
        draw();
      </script>` });
    });
    await page.goto('http://thinking.test');
    await page.getByText('Starting…', { exact: true }).waitFor();
    await page.evaluate(() => update('Checking <img src=x onerror=alert(1)>'));
    assert.equal(await page.locator('.live-thinking-peek').textContent(), 'Checking <img src=x onerror=alert(1)>');
    assert.equal(await page.locator('img').count(), 0);
    await page.locator('summary').click();
    await page.evaluate(() => update('Checking the next step.'));
    assert.equal(await page.locator('details').evaluate((el) => el.open), true);
    assert.equal(await page.locator('.live-thinking-body').isVisible(), true);
    await page.evaluate(() => update('Checked the route.', true));
    assert.equal(await page.locator('details').getAttribute('data-active'), 'false');
    assert.equal(await page.locator('.live-thinking-label').textContent(), 'Thinking');
    assert.equal(await page.locator('details').evaluate((el) => el.open), true);
  } finally { await browser.close(); }
});
