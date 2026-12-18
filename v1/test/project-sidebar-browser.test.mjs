import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const executablePath = process.env.NEON_TEST_CHROMIUM;
test('project sidebar: recent, categories, drag, keyboard, filters, and reload', { skip: !executablePath }, async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  const root = fileURLToPath(new URL('../web/ui/', import.meta.url));
  try {
    const page = await browser.newPage({ viewport: { width: 1050, height: 960 } });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://sidebar.test/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/mockups/ui-schemes.css"><link rel="stylesheet" href="/ambient/live.css"><body><main class="app-shell" data-scheme="ambient" style="padding:20px"><section class="u-card projects-sidebar-card" style="width:250px;height:900px"><div class="u-card-head"><h3 class="u-card-title">Projects</h3><span class="u-pill">5</span><button class="card-action-btn" title="Expand card">⤢</button><span class="proj-list-head-actions"><button class="card-action-btn">+ New</button><button class="card-action-btn">‹ Hide</button></span></div><div class="u-card-body" id="host"></div></section></main><script type="module">
      import { buildProjectSidebar } from '/mockups/project-sidebar.js';
      function h(tag, attrs = {}, ...kids) { const n = document.createElement(tag); for (const [k,v] of Object.entries(attrs)) { if (v === null || v === false || v === undefined) continue; if(k === 'class') n.className=v; else if(k === 'text') n.textContent=v; else if(k.startsWith('on')) n.addEventListener(k.slice(2),v); else n.setAttribute(k,v === true ? '' : v); } for(const kid of kids.flat()) if(kid) n.append(kid); return n; }
      window.state = { projects: ['Alpha','Beta','Gamma','Delta','Epsilon'].map((name,i) => ({id: String(i), name, branch:'main · clean', status:i === 4 ? 'needs' : 'plan', statusLabel:i === 4 ? 'Needs you' : 'Ready'})), activeProject:'0', projectFilter:'all' };
      window.render = () => document.querySelector('#host').replaceChildren(buildProjectSidebar({h,appState:state,renderApp:render,reactTo(){}},state.projects.find(p=>p.id===state.activeProject)));
      render();</script>` });
      await route.fulfill({ body: await fs.readFile(path.join(root, pathname)), contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
    });
    await page.goto('http://sidebar.test');
    const visibleRows = () => page.locator('[data-sidebar-project]:visible');
    assert.equal(await visibleRows().count(), 3);
    await page.getByText('Other projects (2)', { exact: true }).click();
    await page.locator('[data-sidebar-project="3"] .proj-item').click();
    assert.deepEqual(await page.locator('.project-category').first().locator('[data-sidebar-project]').evaluateAll((nodes) => nodes.map((n) => n.dataset.sidebarProject)), ['3', '0', '1']);
    await page.getByRole('button', { name: 'Organize', exact: true }).click();
    await page.getByRole('textbox', { name: 'New category name', exact: true }).fill('Work');
    await page.getByRole('button', { name: '+ Category', exact: true }).click();
    await page.getByLabel('Category for Alpha', { exact: true }).selectOption({ label: 'Work' });
    const work = page.locator('[data-project-category]').filter({ has: page.getByLabel('Rename Work', { exact: true }) });
    await page.locator('[data-sidebar-project="3"]').dragTo(work);
    assert.equal(await work.locator('[data-sidebar-project]').count(), 2);
    await page.locator('[data-sidebar-project="3"] .proj-item').focus();
    await page.keyboard.press('Alt+ArrowUp');
    assert.deepEqual(await work.locator('[data-sidebar-project]').evaluateAll((nodes) => nodes.map((n) => n.dataset.sidebarProject)), ['3', '0']);
    await page.getByLabel('Rename Work', { exact: true }).fill('Lab');
    await page.getByLabel('Rename Work', { exact: true }).press('Tab');
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.reload();
    assert.equal(await page.getByRole('button', { name: 'All projects', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByText('Lab · 2', { exact: true }).count(), 1);
    await page.evaluate(() => { state.projectFilter = 'needs'; render(); });
    assert.equal(await visibleRows().count(), 1);
    await page.evaluate(() => { state.projectFilter = 'all'; render(); });
    await page.getByRole('button', { name: 'Organize', exact: true }).click();
    await page.getByRole('button', { name: 'Remove category Lab', exact: true }).click();
    assert.equal(await page.getByLabel('Category for Alpha', { exact: true }).inputValue(), '');
    assert.equal(await visibleRows().count(), 5);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: 'Recent 3', exact: true }).click();
    assert.equal(await visibleRows().count(), 3);
    if (process.env.NEON_TEST_SCREENSHOT) await page.locator('.projects-sidebar-card').screenshot({ path: process.env.NEON_TEST_SCREENSHOT });
    await page.locator('[data-sidebar-project="1"]').dragTo(page.locator('[data-sidebar-project="0"]'));
    assert.equal(await page.getByRole('button', { name: 'All projects', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await visibleRows().count(), 5);
    for (const width of [1050, 740, 390]) {
      await page.setViewportSize({ width, height: 960 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
