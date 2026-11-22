import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngineControl } from '../core/engines/control.mjs';

test('a helper that closes without a reply returns immediately', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-helper-close-'));
  const socketPath = join(dir, 'helper.sock');
  const server = createServer((socket) => socket.on('data', () => socket.destroy()));
  try {
    await new Promise((resolve) => server.listen(socketPath, resolve));
    const helper = createEngineControl({ home: dir, helperSocket: socketPath });
    const start = Date.now();
    assert.deepEqual(await helper.helper({ action: 'status' }, 2000), { ok: false, error: 'host helper closed without a reply' });
    assert.ok(Date.now() - start < 1000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
