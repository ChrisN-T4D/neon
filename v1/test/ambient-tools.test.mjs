import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { recordTool, finishTools, formatToolInput } from '../web/ui/ambient/live-tools.js';
import { toolDetail } from '../src/sessions/tool-details.mjs';

test('tool details redact saved credentials before bounding payloads', () => {
  const secret = 'synthetic-credential-for-test';
  const store = { list: () => [{ name: 'example' }], get: () => secret };
  const text = toolDetail({ command: `echo ${secret}`, code: 'export const ready = true;' }, store);
  assert.ok(!text.includes(secret));
  assert.match(text, /export const ready = true/);
  assert.equal(toolDetail(undefined), undefined);
  assert.match(toolDetail('x'.repeat(65000)), /\[truncated\]$/);
  assert.ok(toolDetail('x'.repeat(65000)).length < 64100);
});

test('each call retains its code, late results update the original card, and history repairs missed events', () => {
  const c = { thread: { messages: [] } };
  let seq = 0; const id = () => String(++seq);
  const a = recordTool(c, { id: 'a', runId: 'r', tool: 'bash', input: { command: 'node example.mjs' }, status: 'running' }, id);
  const b = recordTool(c, { id: 'b', runId: 'r', parentId: 'a', tool: 'edit', input: '+ export const ready = true;', status: 'running' }, id);
  c.thread.messages.push({ role: 'neon', text: 'Checking the result.' });
  assert.equal(recordTool(c, { id: 'a', runId: 'r', tool: 'bash', output: 'Syntax error', ok: false }, id), a);
  assert.equal(a.tool.status, 'failed');
  assert.equal(a.tool.output, 'Syntax error');
  assert.equal(c.thread.messages.length, 3);
  finishTools(c);
  assert.equal(b.tool.status, 'incomplete');
  recordTool(c, { id: 'b', runId: 'r', tool: 'edit', input: '+ export const ready = true;', output: 'Applied', status: 'completed' }, id);
  assert.equal(b.tool.output, 'Applied');
  assert.equal(b.tool.status, 'completed');
  assert.equal(c.thread.messages.length, 3);
  recordTool(c, { id: 'a', runId: 'next-run', tool: 'bash', status: 'running' }, id);
  assert.equal(c.thread.messages.length, 4, 'native IDs may repeat in a later run');
});

test('commands and patches show real lines rather than JSON newline escapes', () => {
  const command = 'node --input-type=module <<\'JS\'\nconsole.log("ready");\nJS';
  assert.equal(formatToolInput(JSON.stringify({ command })), `command:\n${command}`);
  const diff = '-export const ready = false;\n+export const ready = true;';
  assert.equal(formatToolInput([{ path: 'example.mjs', diff }]), `path:\nexample.mjs\n\ndiff:\n${diff}`);
});

const executablePath = process.env.NEON_TEST_CHROMIUM;
test('tool cards show literal code, copy input, preserve expansion, and fit a phone', { skip: !executablePath }, async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route('http://tools.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/live-tools.js') return route.fulfill({ contentType: 'text/javascript', body: await fs.readFile(new URL('../web/ui/ambient/live-tools.js', import.meta.url), 'utf8') });
      if (path === '/live.css') return route.fulfill({ contentType: 'text/css', body: await fs.readFile(new URL('../web/ui/ambient/live.css', import.meta.url), 'utf8') });
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><link rel="stylesheet" href="/live.css"><style>main{display:flex;flex-direction:column;max-width:100%}</style><main></main><script type="module">
        import { recordTool, toolCard } from '/live-tools.js';
        window.c = { thread: { messages: [] } }; window.copied = '';
        window.m = recordTool(c, { id:'a', tool:'bash', input:'node example.mjs\\n<img src=x onerror=alert(1)>', status:'running' }, () => 'one');
        window.draw = () => document.querySelector('main').replaceChildren(toolCard(m, async text => { window.copied = text; return true; }));
        window.finish = () => { recordTool(c, { id:'a', tool:'bash', output:'export const ready = true;', ok:true }, () => 'two'); draw(); };
        draw();
      </script>` });
    });
    await page.goto('http://tools.test');
    await page.locator('.live-tool-code').first().waitFor();
    assert.match(await page.locator('.live-tool-code').first().textContent(), /node example.mjs/);
    assert.equal(await page.locator('img').count(), 0);
    await page.getByRole('button', { name: 'Copy input' }).click();
    assert.match(await page.evaluate(() => copied), /<img src=x/);
    await page.locator('.live-tool > summary').click();
    await page.evaluate(() => finish());
    assert.equal(await page.locator('.live-tool').evaluate((el) => el.open), false);
    assert.equal(await page.locator('.live-tool-title').textContent(), 'Used bash');
    await page.locator('.live-tool > summary').click();
    await page.locator('.live-tool-output > summary').click();
    assert.equal(await page.locator('.live-tool-output code').textContent(), 'export const ready = true;');
    await page.evaluate(() => { m.tool.input = 'x'.repeat(2000); draw(); });
    assert.equal(await page.locator('.live-tool-output').evaluate((el) => el.open), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally { await browser.close(); }
});
