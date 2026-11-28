import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const webDir = join(here, '../web');

test('index.html loads home-cards.js before app.js', () => {
  const html = readFileSync(join(webDir, 'index.html'), 'utf8');
  const homeCardsPos = html.indexOf('src="/home-cards.js"');
  const appPos = html.indexOf('src="/app.js"');
  assert.ok(homeCardsPos > 0, 'index.html must reference home-cards.js');
  assert.ok(appPos > 0, 'index.html must reference app.js');
  assert.ok(homeCardsPos < appPos, 'home-cards.js must load before app.js');
});

test('pages.mjs serves /home-cards.js', async () => {
  const { pagesRoutes } = await import('../core/server/routes/pages.mjs');
  const html = readFileSync(join(webDir, 'index.html'), 'utf8');
  assert.ok(html.includes('src="/home-cards.js"'));

  // Verify the route is registered by checking the PAGES map indirectly through the route handler
  const dir = mkdtempSync(join(tmpdir(), 'pages-'));
  try {
    // Copy home-cards.js into the temp dir to serve
    const { writeFileSync: w } = await import('node:fs');
    w(join(dir, 'home-cards.js'), readFileSync(join(webDir, 'home-cards.js'), 'utf8'));

    let captured = null;
    const res = {
      writeHead: (code, headers) => { captured = { code, headers }; },
      end: (body) => { captured.body = body; },
      on: () => {}
    };
    const req = { method: 'GET', headers: { accept: 'text/html' } };
    const url = new URL('http://x/home-cards.js');

    const result = await pagesRoutes(
      { webDir: dir, oidc: null },
      { req, res, url, who: { user: 'owner', kind: 'ui' } }
    );
    assert.ok(captured, 'pagesRoutes should have responded');
    assert.equal(captured.code, 200);
    assert.ok(captured.headers['content-type'].includes('javascript'), 'should serve as javascript');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Plans view assets are served to signed-in users', async () => {
  const { pagesRoutes } = await import('../core/server/routes/pages.mjs');
  const html = readFileSync(join(webDir, 'index.html'), 'utf8');
  for (const [path, type] of [['/plans.js', 'javascript'], ['/plans.css', 'css']]) {
    assert.ok(html.includes(path), `${path} must be loaded by the page`);
    let response;
    await pagesRoutes(
      { webDir, oidc: null },
      {
        req: { method: 'GET', headers: {} },
        res: { writeHead: (status, headers) => { response = { status, headers }; }, end: () => {} },
        url: new URL(`http://x${path}`),
        who: { user: 'owner', kind: 'ui' },
      },
    );
    assert.equal(response?.status, 200, `${path} should be served`);
    assert.match(response.headers['content-type'], new RegExp(type));
  }
});
