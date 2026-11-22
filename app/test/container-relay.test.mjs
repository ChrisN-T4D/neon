import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startRelay } from '../core/relay/host-relay.mjs';
import { startContainerRelay } from '../core/relay/container-relay.mjs';

test('container loopback reaches the fixed host service through its private socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-bridge-'));
  const target = createServer((socket) => socket.pipe(socket));
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  let host = [], container = [];
  try {
    host = await startRelay({ dir, targets: { board: target.address().port } });
    container = await startContainerRelay({ dir, targets: { board: 0 } });
    assert.equal(container[0].address().address, '127.0.0.1');
    const result = await new Promise((resolve, reject) => {
      const client = connect(container[0].address().port, '127.0.0.1', () => client.write('request'));
      client.once('data', (data) => { client.destroy(); resolve(data.toString()); });
      client.once('error', reject);
    });
    assert.equal(result, 'request');
  } finally {
    await Promise.all(container.map((s) => new Promise((resolve) => s.close(resolve))));
    await Promise.all(host.map((s) => new Promise((resolve) => s.close(resolve))));
    await new Promise((resolve) => target.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
