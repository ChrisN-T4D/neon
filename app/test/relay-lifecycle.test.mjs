import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

test('relay service removes its sockets on a normal stop and can restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-relay-service-'));
  const path = fileURLToPath(new URL('../core/relay/host-relay.mjs', import.meta.url));
  try {
    for (let i = 0; i < 2; i++) {
      const child = spawn(process.execPath, [path], { env: { ...process.env, NEON_RELAY_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
      const exited = once(child, 'exit');
      try {
        await Promise.race([once(child.stdout, 'data'), exited.then(() => { throw new Error('relay exited before ready'); })]);
        assert.equal(existsSync(join(dir, 'board.sock')), true);
        child.kill('SIGTERM');
        await exited;
        assert.equal(existsSync(join(dir, 'board.sock')), false);
        assert.equal(existsSync(join(dir, 'registry.sock')), false);
      } finally { child.kill('SIGKILL'); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
