import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR } from '../src/config.mjs';
import { createNeonApp } from '../src/server.mjs';
import { parsePlanStepsText, formatPlanStepsText } from '../web/ui/ambient/live-projects.js';

function mkTempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-ambient-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  fs.mkdirSync(cfg, { recursive: true });
  for (const name of ['neon', 'engines', 'mcps', 'pages', 'projects']) {
    fs.copyFileSync(path.join(CONFIG_DIR, `${name}.example.json`), path.join(cfg, `${name}.json`));
  }
  fs.copyFileSync(path.join(CONFIG_DIR, 'soul.default.md'), path.join(cfg, 'soul.default.md'));
  return { dir, cfg, data };
}

test('opt-in /ambient route serves live Ambient UI while / keeps classic shell and /mockups stays sandbox', async () => {
  const { dir, cfg, data } = mkTempConfig();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    for (const p of ['/ambient', '/ambient/', '/ambient/index.html']) {
      const res = await fetch(`${base}${p}`);
      assert.equal(res.status, 200, `${p} should return 200`);
      const html = await res.text();
      assert.match(html, /window\.NEON_AMBIENT_LIVE\s*=\s*true/, `${p} should enable live mode`);
      assert.match(html, /\/speaker\.js/, `${p} should load speaker.js`);
      assert.match(html, /\/voice-stt\.js/, `${p} should load voice-stt.js`);
    }

    const liveJs = await fetch(`${base}/ambient/live.js`);
    assert.equal(liveJs.status, 200);
    const liveProjectsJs = await fetch(`${base}/ambient/live-projects.js`);
    assert.equal(liveProjectsJs.status, 200);
    const liveCss = await fetch(`${base}/ambient/live.css`);
    assert.equal(liveCss.status, 200);

    // Classic shell at / remains untouched
    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
    const rootHtml = await rootRes.text();
    assert.doesNotMatch(rootHtml, /NEON_AMBIENT_LIVE/);
    assert.match(rootHtml, /\/v1-controls\.js/);

    // Sandbox mockup remains untouched
    const mockRes = await fetch(`${base}/mockups/ui-schemes.html`);
    assert.equal(mockRes.status, 200);
    const mockHtml = await mockRes.text();
    assert.doesNotMatch(mockHtml, /NEON_AMBIENT_LIVE/);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Ambient live-projects plan step parser round-trips statuses cleanly', () => {
  const parsed = parsePlanStepsText('1. First step\n[x] Done step\n[~] In progress\n[-] Skipped step\n- Plain bullet');
  assert.deepEqual(parsed, [
    { text: 'First step', status: 'pending' },
    { text: 'Done step', status: 'done' },
    { text: 'In progress', status: 'in_progress' },
    { text: 'Skipped step', status: 'skipped' },
    { text: 'Plain bullet', status: 'pending' },
  ]);
  const formatted = formatPlanStepsText(parsed);
  assert.equal(formatted, 'First step\n[x] Done step\n[~] In progress\n[-] Skipped step\nPlain bullet');
});
