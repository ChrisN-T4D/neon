import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSessionServer } from '../core/server/server.mjs';

test('a damaged saved layout returns an error without overwriting it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-layout-damaged-'));
  const layouts = join(dir, 'home-layouts'), file = join(layouts, 'device.json');
  mkdirSync(layouts);
  writeFileSync(file, '{broken');
  const srv = createSessionServer({ dir, webDir: new URL('../web', import.meta.url).pathname, tokens: { ui: { user: 'owner', kind: 'ui' } } });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${srv.address().port}/home/layout`, { headers: { authorization: 'Bearer ui', 'x-neon-device': 'device' } });
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /has not been changed/);
    assert.equal(readFileSync(file, 'utf8'), '{broken');
  } finally {
    srv.closeAllConnections(); await new Promise((resolve) => srv.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
