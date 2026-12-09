import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNeonApp } from '../src/server.mjs';
import { AttachmentStore, sniff } from '../src/sessions/attachments.mjs';

// Minimal valid 1x1 PNG
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex'
);

function makeTempConfig() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-att-test-'));
  const configDir = path.join(tmp, 'config');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  fs.writeFileSync(
    path.join(configDir, 'neon.json'),
    JSON.stringify({
      port: 0,
      host: '127.0.0.1',
      owner: { user: 'owner', name: 'Owner' },
      localModel: { label: 'Local Model', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-default' },
      defaults: { frontierPreference: ['claude', 'agy'], localEngine: 'opencode' },
      auth: { enabled: false },
    })
  );

  fs.writeFileSync(
    path.join(configDir, 'engines.json'),
    JSON.stringify({
      engines: {
        claude: { id: 'claude', label: 'Claude Code', driver: 'claude', bin: '/bin/true', tier: 'frontier', enabled: true },
        agy: { id: 'agy', label: 'Antigravity', driver: 'agy', bin: '/bin/true', tier: 'frontier', enabled: true },
        opencode: { id: 'opencode', label: 'OpenCode (Local)', driver: 'opencode', bin: '/bin/true', tier: 'local', enabled: true, model: 'local/default' },
      },
    })
  );

  fs.writeFileSync(path.join(configDir, 'projects.json'), JSON.stringify({ projects: [] }));
  fs.writeFileSync(path.join(configDir, 'mcps.json'), JSON.stringify({ servers: {}, pages: {} }));

  return { tmp, configDir, dataDir };
}

test('AttachmentStore sniffs images and text, enforces private toggle, discard, and sweep', () => {
  const { tmp, dataDir } = makeTempConfig();
  try {
    let now = Date.parse('2026-12-08T12:00:00Z');
    const store = new AttachmentStore({ dataDir, now: () => now });

    assert.deepEqual(sniff(PNG, 'shot.png'), { kind: 'image', mime: 'image/png' });
    assert.deepEqual(sniff(Buffer.from('hello world'), 'notes.txt'), { kind: 'text', mime: 'text/plain' });
    assert.equal(sniff(Buffer.from([0x00, 0x01, 0x02]), 'bad.bin'), null);

    const img = store.save({ bytes: PNG, name: 'shot.png', session: 'main', user: 'owner' });
    assert.equal(img.kind, 'image');
    assert.equal(img.mime, 'image/png');
    assert.equal(img.student, false);

    const marked = store.mark(img.id, { student: true });
    assert.equal(marked.student, true);
    assert.equal(marked.decided, true);

    const unmarked = store.mark(img.id, { student: false });
    assert.equal(unmarked.student, false);

    const resolved = store.resolve([img.id], 'main');
    assert.equal(resolved.length, 1);
    assert.throws(() => store.resolve([img.id], 'proj-other'), { status: 400 });

    store.markSent([img.id]);
    assert.throws(() => store.discard(img.id), { status: 409 });

    const txt = store.save({ bytes: Buffer.from('draft'), name: 'draft.md', session: 'main' });
    assert.equal(store.discard(txt.id), true);
    assert.equal(store.get(txt.id), null);

    // Sweep after 15 days
    now += 15 * 86400_000;
    assert.equal(store.sweep(14), 1);
    assert.equal(store.get(img.id), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP /chat/upload, /chat/attachment/:id, and /chat/send with Private only toggle', async () => {
  const { tmp, configDir, dataDir } = makeTempConfig();
  const app = createNeonApp({ configDir, dataDir, port: 0, host: '127.0.0.1', oidc: null });
  const startedRuns = [];

  // Stub engine runners so no external CLI is spawned
  app.registry.createRunner = (engineId) => {
    const spec = app.registry.getSpec(engineId);
    return {
      id: engineId,
      label: spec.label,
      tier: spec.tier,
      contextCap: 125000,
      supportsSteer: false,
      start(opts) {
        startedRuns.push({ engineId, tier: spec.tier, ...opts });
        async function* events() {
          yield { type: 'text_delta', text: `seen by ${engineId}` };
          yield { type: 'done', text: `seen by ${engineId}`, contextTokens: 100 };
        }
        return { events: events(), steer: () => false, cancel: () => {} };
      },
    };
  };

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Upload PNG
    const upRes = await fetch(`${base}/chat/upload?name=screenshot.png`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: PNG,
    });
    assert.equal(upRes.status, 201);
    const uploaded = await upRes.json();
    assert.equal(uploaded.name, 'screenshot.png');
    assert.equal(uploaded.kind, 'image');
    assert.equal(uploaded.student, false);

    // 2. Fetch uploaded image back
    const getRes = await fetch(`${base}/chat/attachment/${uploaded.id}`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('content-type'), 'image/png');
    assert.match(getRes.headers.get('content-disposition'), /^inline;/);
    const bytes = Buffer.from(await getRes.arrayBuffer());
    assert.deepEqual(bytes, PNG);

    // 3. Reject unsupported file type
    const badRes = await fetch(`${base}/chat/upload?name=mystery.exe`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from([0x4d, 0x5a, 0x00, 0x00]),
    });
    assert.equal(badRes.status, 415);

    // 4. Toggle "Private only" ON
    const markRes = await fetch(`${base}/chat/attachment/${uploaded.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ student: true }),
    });
    assert.equal(markRes.status, 200);
    assert.equal((await markRes.json()).student, true);

    // 5. Explicit cloud engine MUST be refused (409) when a file is marked Private only
    const refusedRes = await fetch(`${base}/chat/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'inspect this', runner: 'agy', attachments: [uploaded.id] }),
    });
    assert.equal(refusedRes.status, 409);
    const refusedBody = await refusedRes.json();
    assert.equal(refusedBody.code, 'student-data');
    assert.equal(startedRuns.length, 0);

    // 6. Auto routing with a Private only file MUST route to local (opencode) and deliver the image path
    const okRes = await fetch(`${base}/chat/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '', runner: 'auto', attachments: [uploaded.id] }),
    });
    assert.equal(okRes.status, 200);

    // Wait briefly for the async turn to finish
    for (let i = 0; i < 40 && startedRuns.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(startedRuns.length, 1);
    assert.equal(startedRuns[0].engineId, 'opencode');
    assert.equal(startedRuns[0].attachments.length, 1);
    assert.equal(startedRuns[0].attachments[0].id, uploaded.id);

    // 7. Tail returns the user event with attachment metadata (so thumbnails render on reload)
    const tailRes = await fetch(`${base}/sessions/main/tail`);
    const tail = await tailRes.json();
    const userMsg = tail.events.find((e) => e.type === 'message' && e.data.role === 'user');
    assert.ok(userMsg);
    assert.equal(userMsg.data.attachments.length, 1);
    assert.equal(userMsg.data.attachments[0].id, uploaded.id);
    assert.equal(userMsg.data.attachments[0].student, true);

    // 8. Stored user & assistant events are marked private so cloud catch-up never sees them
    const rawEvents = app.sessionHub.get('main').recentEvents(10);
    assert.equal(rawEvents.find((e) => e.type === 'user').private, true);
    assert.equal(rawEvents.find((e) => e.type === 'assistant').private, true);

    // 9. Already-sent upload cannot be discarded (409)
    const delSentRes = await fetch(`${base}/chat/attachment/${uploaded.id}`, { method: 'DELETE' });
    assert.equal(delSentRes.status, 409);

    // 10. Upload another file and send via explicit cloud engine (agy) when NOT marked private
    const up2 = await (
      await fetch(`${base}/chat/upload?name=chart.png`, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: PNG,
      })
    ).json();
    const cloudSend = await fetch(`${base}/chat/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'what is in this chart?', runner: 'agy', attachments: [up2.id] }),
    });
    assert.equal(cloudSend.status, 200);
    for (let i = 0; i < 40 && startedRuns.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(startedRuns[1].engineId, 'agy');
    assert.equal(startedRuns[1].attachments.length, 1);
    assert.equal(startedRuns[1].attachments[0].id, up2.id);

    // 11. Upload and delete an unsent file
    const up3 = await (
      await fetch(`${base}/chat/upload?name=temp.txt`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: 'temporary note',
      })
    ).json();
    const delRes = await fetch(`${base}/chat/attachment/${up3.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).removed, true);
    const goneRes = await fetch(`${base}/chat/attachment/${up3.id}`);
    assert.equal(goneRes.status, 404);
  } finally {
    await app.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
