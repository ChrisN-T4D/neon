import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevices } from '../devices/devices.mjs';

// Audit F20: execFile leaves the child's stdin pipe open, so an approved command that reads stdin (`codex exec`, `opencode run`, `cat`, python's input()) waited for the whole
// timeout. The default runner closes it at once.
test('an approved command that reads stdin sees end-of-file at once instead of waiting for the timeout', async () => {
  const home = mkdtempSync(join(tmpdir(), 'stdin-home-')), d = createDevices({ home, dataDir: mkdtempSync(join(tmpdir(), 'stdin-data-')) });
  const t0 = Date.now();
  const r = await d.runCommand('neon', 'cat', { classified: { tier: 'risky', segs: null }, approved: true, timeout: 20000 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(Date.now() - t0 < 5000, `returned in ${Date.now() - t0} ms, not at the 20 s timeout`);
  const r2 = await d.runCommand('neon', 'read line; echo "got:[$line]"', { classified: { tier: 'risky', segs: null }, approved: true, timeout: 20000 });
  assert.equal(r2.ok, true, JSON.stringify(r2)); assert.match(r2.output, /got:\[\]/);
});
