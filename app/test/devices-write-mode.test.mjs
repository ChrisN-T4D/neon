import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevices } from '../devices/devices.mjs';

// 2026-11-18: write_file replaces a file by writing a temp file and renaming it over the original. The temp file used to get the default mode (644), so rewriting a 600 file such as
// ~/.config/neon/credentials.json left it group/world-readable, and the credential broker then switches EVERY credential off until someone runs chmod 600.
// The rewrite now keeps the old file's mode (the temp file is private until it takes it); a new file still gets the default mode.
const setup = () => { const home = mkdtempSync(join(tmpdir(), 'wm-home-')), dir = mkdtempSync(join(tmpdir(), 'wm-dir-')); return { d: createDevices({ home, dataDir: mkdtempSync(join(tmpdir(), 'wm-data-')) }), dir }; };

test('rewriting an existing file through write_file keeps its mode, and leaves no temp file behind', async () => {
  const { d, dir } = setup();
  for (const mode of [0o600, 0o640, 0o755]) {
    const p = join(dir, `f-${mode.toString(8)}.json`); writeFileSync(p, 'old'); chmodSync(p, mode);
    const w = await d.writeFile('neon', p, 'new content', { by: 'test' });
    assert.equal(readFileSync(p, 'utf8'), 'new content'); assert.equal(statSync(p).mode & 0o7777, mode, `mode ${mode.toString(8)} kept`); assert.equal(w.backedUp, true);
  }
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes('neon-tmp')), [], 'no temp file is left');
});

test('a new file still gets the default mode, and undo restores the old content of a 600 file without widening it', async () => {
  const { d, dir } = setup();
  const fresh = join(dir, 'fresh.txt'); await d.writeFile('neon', fresh, 'hello', { by: 'test' }); assert.equal(readFileSync(fresh, 'utf8'), 'hello'); assert.ok((statSync(fresh).mode & 0o044) !== 0 || (process.umask() & 0o044) !== 0, 'default mode, as before');
  const p = join(dir, 'registry.json'); writeFileSync(p, '{"a":1}'); chmodSync(p, 0o600);
  const w = await d.writeFile('neon', p, '{"a":2}', { by: 'test' }); assert.equal(readFileSync(p, 'utf8'), '{"a":2}');
  await d.undoWrite(w.undoId); assert.equal(readFileSync(p, 'utf8'), '{"a":1}'); assert.equal(statSync(p).mode & 0o777, 0o600, 'still private after undo');
});
