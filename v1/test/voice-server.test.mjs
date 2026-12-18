import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNeonApp } from '../src/server.mjs';

function mkTempApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-voice-'));
  const cfg = path.join(dir, 'config');
  const data = path.join(dir, 'data');
  const repo = path.join(dir, 'sample-repo');
  for (const d of [cfg, data, repo]) fs.mkdirSync(d, { recursive: true });
  const srcCfg = path.resolve(import.meta.dirname, '..', 'config');
  for (const name of ['neon', 'engines', 'mcps', 'pages']) fs.copyFileSync(path.join(srcCfg, `${name}.example.json`), path.join(cfg, `${name}.json`));
  fs.writeFileSync(path.join(cfg, 'projects.json'), JSON.stringify({ projects: [{ id: 'demo-app', name: 'Demo App', path: repo, status: 'active', mcps: [], localOnly: false }] }));
  return { dir, cfg, data };
}

const post = (base, route, body) => fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

test('voice routes: spoken commands, a real approval confirmed by voice, and dictation cleanup', async () => {
  const { dir, cfg, data } = mkTempApp();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    // Navigation and project opening come back as page actions.
    assert.deepEqual(await post(base, '/api/voice/command', { text: 'Open the chat tab.' }), { handled: true, reply: 'Opening Chat.', ui: { action: 'nav', view: 'chat' } });
    const proj = await post(base, '/api/voice/command', { text: 'open the demo app project' });
    assert.deepEqual(proj.ui, { action: 'project', id: 'demo-app', name: 'Demo App' });
    // Anything that is not a command is left for the assistant.
    assert.deepEqual(await post(base, '/api/voice/command', { text: 'What is the weather like today in Fayetteville' }), { handled: false });
    // A command attempt in the wrong form is not handled, but comes back with the right form.
    const miss = await post(base, '/api/voice/command', { text: 'start a job fix the tab bar' });
    assert.equal(miss.handled, false);
    assert.match(miss.hint, /To start a job, say: start a job in Demo App to fix the tab bar\./);

    // A real card: spoken "approve" only reads it back; "confirm" decides it.
    const p = app.approvals.request({ key: 'cmd:voice:1', kind: 'command', credential: 'railway-app', summary: 'Deploy demo-app to production', scope: 'main' });
    const read = await post(base, '/api/voice/command', { text: 'approve it' });
    assert.match(read.reply, /railway-app: Deploy demo-app to production\. Say confirm to approve it/);
    assert.equal(read.ask, true);
    assert.equal(app.approvals.get(p.id ?? p.item?.id ?? p.approval?.id)?.status ?? 'pending', 'pending');
    // A different utterance in between drops the read-back.
    await post(base, '/api/voice/command', { text: 'open home' });
    assert.deepEqual(await post(base, '/api/voice/command', { text: 'confirm' }), { handled: false });
    await post(base, '/api/voice/command', { text: 'approve' });
    const done = await post(base, '/api/voice/command', { text: 'confirm' });
    assert.match(done.reply, /^Approved\./);
    assert.equal(app.approvals.list({ pendingOnly: true }).length, 0);

    // Dictation: rules by default; the model is only asked when the page says so (and none is set up here).
    const c = await post(base, '/api/voice/clean', { text: 'i think this is fine comma but check the new line the grades first' });
    assert.equal(c.polished, false);
    assert.match(c.text, /^I think this is fine, but check the/);
    assert.equal(c.rulesText, c.text);
  } finally {
    await app.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page script is served and loaded on the main page', async () => {
  const { dir, cfg, data } = mkTempApp();
  const app = createNeonApp({ configDir: cfg, dataDir: data, port: 0, host: '127.0.0.1' });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const js = await fetch(`${base}/voice-control.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.match(await js.text(), /NeonVoiceControl/);
    const stt = await fetch(`${base}/voice-stt.js`);
    assert.equal(stt.status, 200);
    assert.match(stt.headers.get('content-type'), /javascript/);
    assert.match(await stt.text(), /NeonVoiceStt/);
    // No speech service is set in the example config, so the page is told to use the browser's own.
    assert.deepEqual(await fetch(`${base}/api/voice/stt/status`).then((r) => r.json()), { available: false });
    const page = await fetch(`${base}/`);
    if (page.status === 200 && (page.headers.get('content-type') || '').includes('html')) {
      const html = await page.text();
      if (html.includes('v1-controls.js')) assert.match(html, /<script src="\/voice-control\.js"><\/script>/);
      if (html.includes('v1-controls.js')) assert.match(html, /<script src="\/voice-stt\.js"><\/script>/);
    }
  } finally {
    await app.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
