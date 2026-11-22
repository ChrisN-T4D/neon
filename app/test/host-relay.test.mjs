import test from 'node:test';
import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRelay } from '../core/relay/host-relay.mjs';

test('private relay forwards bytes only to its fixed loopback destination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-relay-'));
  const target = createServer((socket) => socket.pipe(socket));
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  let relays = [];
  try {
    relays = await startRelay({ dir, targets: { board: target.address().port } });
    assert.equal(statSync(join(dir, 'board.sock')).mode & 0o777, 0o600);
    const result = await new Promise((resolve, reject) => {
      const client = connect(join(dir, 'board.sock'), () => client.write('hello'));
      client.once('data', (data) => { client.destroy(); resolve(data.toString()); });
      client.once('error', reject);
    });
    assert.equal(result, 'hello');
  } finally {
    await Promise.all(relays.map((s) => new Promise((resolve) => s.close(resolve))));
    await new Promise((resolve) => target.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('relay refuses to replace existing paths and rejects invalid targets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-relay-'));
  try {
    const path = join(dir, 'board.sock');
    writeFileSync(path, 'keep');
    await assert.rejects(() => startRelay({ dir, targets: { board: 8952 } }), /already exists/);
    assert.equal(readFileSync(path, 'utf8'), 'keep');
    await assert.rejects(() => startRelay({ dir, targets: { '../x': 8952 } }), /invalid relay target/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
