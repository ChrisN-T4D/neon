import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createSpeakService } from '../src/voice/speak.mjs';
import { TokenStore } from '../src/tokens/store.mjs';
import { createNeonApp } from '../src/server.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'neon-speak-test-'));
}

test('ElevenLabs uses the Neon voice, reads token server-side, and reuses the same keep-alive agent', async () => {
  const dir = makeTempDir();
  const tokens = new TokenStore({ dataDir: dir });
  tokens.set('elevenlabs', 'sk_test_secret_12345');

  const calls = [];
  const logs = [];
  const svc = createSpeakService({
    tokenStore: tokens,
    log: (line) => logs.push(line),
    request: async (url, opts) => {
      calls.push({ url, opts });
      return { status: 200, headers: { 'content-type': 'audio/mpeg' }, body: Buffer.from('ID3fakeaudio') };
    },
  });

  try {
    const pub = svc.getPublicConfig();
    assert.equal(pub.available.elevenlabs, true);
    assert.equal(pub.voiceId, 'ZKQhzsao5H9Ns4U0tuWt');
    assert.equal(pub.modelId, 'eleven_v4_turbo');
    assert.ok(!JSON.stringify(pub).includes('sk_test_secret_12345'), 'secret never appears in public config');

    const r1 = await svc.synthesize({ text: 'First sentence.', replyId: 'rep-1' });
    const r2 = await svc.synthesize({ text: 'Second sentence.', replyId: 'rep-1' });
    assert.equal(r1.ok, true);
    assert.equal(r1.provider, 'elevenlabs');
    assert.equal(r2.ok, true);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/v1\/text-to-speech\/ZKQhzsao5H9Ns4U0tuWt\/stream/);
    assert.equal(calls[0].opts.headers['xi-api-key'], 'sk_test_secret_12345');
    assert.equal(JSON.parse(calls[0].opts.body).model_id, 'eleven_v4_turbo');
    assert.equal(calls[0].opts.agent, calls[1].opts.agent, 'both sentences share one keep-alive agent');
    assert.equal(calls[0].opts.agent.keepAlive, true);
    assert.ok(logs.every((l) => !l.includes('sk_test_secret_12345')), 'secret never appears in logs');
    assert.match(logs[0], /provider=elevenlabs status=200/);
  } finally {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ElevenLabs 401 and 429 log status and return credits_exhausted fallback to browser', async () => {
  const dir = makeTempDir();
  const tokens = new TokenStore({ dataDir: dir });
  tokens.set('elevenlabs', 'sk_test_key');

  for (const status of [401, 429]) {
    const logs = [];
    const svc = createSpeakService({
      tokenStore: tokens,
      log: (line) => logs.push(line),
      request: async () => ({ status, headers: {}, body: Buffer.from('quota') }),
    });
    try {
      const res = await svc.synthesize({ text: 'Hello there.', replyId: `r-${status}` });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'credits_exhausted');
      assert.equal(res.fallback, 'browser');
      assert.equal(res.providerStatus, status);
      assert.match(logs[0], new RegExp(`provider=elevenlabs status=${status}.*credits_exhausted`));
    } finally {
      svc.close();
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('configurable provider order fails over from ElevenLabs to self-hosted and vice versa', async () => {
  const dir = makeTempDir();
  const tokens = new TokenStore({ dataDir: dir });
  tokens.set('elevenlabs', 'sk_test_key');

  const seen = [];
  const svc = createSpeakService({
    config: {
      providers: ['elevenlabs', 'selfhosted'],
      selfhosted: { url: 'http://127.0.0.1:8880/v1/audio/speech', voice: 'neon' },
    },
    tokenStore: tokens,
    log: () => {},
    request: async (url) => {
      seen.push(url);
      if (url.includes('elevenlabs.io')) return { status: 429, headers: {}, body: Buffer.from('out') };
      return { status: 200, headers: { 'content-type': 'audio/wav' }, body: Buffer.from('RIFFwave') };
    },
  });

  try {
    const res = await svc.synthesize({ text: 'Fallback test.', replyId: 'rep-failover' });
    assert.equal(res.ok, true);
    assert.equal(res.provider, 'selfhosted');
    assert.equal(res.contentType, 'audio/wav');
    assert.equal(seen.length, 2);
    assert.match(seen[0], /elevenlabs\.io/);
    assert.match(seen[1], /127\.0\.0\.1:8880/);
  } finally {
    svc.close();
  }

  // Reverse order: selfhosted first
  const seen2 = [];
  const svc2 = createSpeakService({
    config: {
      providers: ['selfhosted', 'elevenlabs'],
      selfhosted: { url: 'http://127.0.0.1:8880/v1/audio/speech' },
    },
    tokenStore: tokens,
    log: () => {},
    request: async (url) => {
      seen2.push(url);
      return { status: 200, headers: { 'content-type': 'audio/mpeg' }, body: Buffer.from('self') };
    },
  });
  try {
    const res2 = await svc2.synthesize({ text: 'Local first.', replyId: 'rep-local' });
    assert.equal(res2.ok, true);
    assert.equal(res2.provider, 'selfhosted');
    assert.equal(seen2.length, 1);
  } finally {
    svc2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('per-reply character budget stops speaking past the cap and resets on a new replyId', async () => {
  const dir = makeTempDir();
  const tokens = new TokenStore({ dataDir: dir });
  tokens.set('elevenlabs', 'sk_test_key');

  const svc = createSpeakService({
    config: { budgetCharsPerReply: 60 },
    tokenStore: tokens,
    log: () => {},
    request: async () => ({ status: 200, headers: { 'content-type': 'audio/mpeg' }, body: Buffer.from('mp3') }),
  });

  try {
    const a = await svc.synthesize({ text: 'A'.repeat(40), replyId: 'r1' });
    assert.equal(a.ok, true);
    assert.equal(a.budgetRemaining, 20);

    const b = await svc.synthesize({ text: 'B'.repeat(30), replyId: 'r1' });
    assert.equal(b.ok, true);
    assert.equal(b.chars, 20);
    assert.equal(b.truncated, true);
    assert.equal(b.budgetRemaining, 0);

    const c = await svc.synthesize({ text: 'Still talking.', replyId: 'r1' });
    assert.equal(c.ok, false);
    assert.equal(c.status, 429);
    assert.equal(c.code, 'budget_exceeded');
    assert.equal(c.fallback, 'browser');

    const d = await svc.synthesize({ text: 'Fresh reply.', replyId: 'r2' });
    assert.equal(d.ok, true);
  } finally {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP /api/voice/speak and /api/voice/speak/config work through createNeonApp', async () => {
  const dir = makeTempDir();
  const configDir = path.join(dir, 'config');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'neon.json'), JSON.stringify({ port: 0, host: '127.0.0.1', auth: { enabled: false } }));

  const app = createNeonApp({
    configDir,
    dataDir,
    port: 0,
    host: '127.0.0.1',
    oidc: null,
    quotaPollMs: 0,
    speakRequest: async () => ({ status: 200, headers: { 'content-type': 'audio/mpeg' }, body: Buffer.from('FAKE_MP3') }),
  });
  app.tokenStore.set('elevenlabs', 'sk_http_test');
  await app.start();
  const port = app.server.address().port;

  try {
    const cfgRes = await fetch(`http://127.0.0.1:${port}/api/voice/speak/config`);
    assert.equal(cfgRes.status, 200);
    const cfgBody = await cfgRes.json();
    assert.equal(cfgBody.available.elevenlabs, true);
    assert.ok(!JSON.stringify(cfgBody).includes('sk_http_test'));

    const spRes = await fetch(`http://127.0.0.1:${port}/api/voice/speak`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Testing audio route.', replyId: 'http-1' }),
    });
    assert.equal(spRes.status, 200);
    assert.equal(spRes.headers.get('content-type'), 'audio/mpeg');
    assert.equal(spRes.headers.get('x-voice-provider'), 'elevenlabs');
    const buf = Buffer.from(await spRes.arrayBuffer());
    assert.equal(buf.toString(), 'FAKE_MP3');
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('self-hosted voice streams PCM through the route when asked, buffers otherwise, and a hang-up reaches the voice server', async () => {
  const seen = [];
  let upstreamClosed = null;
  const closed = new Promise((resolve) => { upstreamClosed = resolve; });
  const voice = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push(body);
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'audio/pcm' });
        res.write(Buffer.from([1, 0, 2, 0]));
        // Stays open, like a sentence still being generated.
        res.on('close', () => upstreamClosed(true));
        return;
      }
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(Buffer.from('RIFFwhole'));
    });
  });
  await new Promise((resolve) => voice.listen(0, '127.0.0.1', resolve));

  const dir = makeTempDir();
  const configDir = path.join(dir, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'neon.json'), JSON.stringify({
    port: 0,
    host: '127.0.0.1',
    auth: { enabled: false },
    voice: {
      tts: {
        providers: ['selfhosted'],
        selfhosted: { url: `http://127.0.0.1:${voice.address().port}/v1/audio/speech`, voice: 'alba', responseFormat: 'wav', stream: true, moods: { happy: 'alba-happy' } },
      },
    },
  }));

  const app = createNeonApp({ configDir, dataDir: path.join(dir, 'data'), port: 0, host: '127.0.0.1', oidc: null, quotaPollMs: 0 });
  await app.start();
  try {
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const speak = (body, extra = {}) => fetch(`${base}/api/voice/speak`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...extra,
    });

    const whole = await speak({ text: 'All at once.', replyId: 'w' });
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('content-type'), 'audio/wav');
    assert.equal(await whole.text(), 'RIFFwhole');
    assert.equal(seen[0].response_format, 'wav');
    assert.equal(seen[0].stream, false);
    assert.equal(seen[0].voice, 'alba');
    await (await speak({ text: 'Good news.', mood: 'happy' })).text();
    await (await speak({ text: 'Unlisted.', mood: 'toString' })).text();
    assert.deepEqual(seen.slice(1, 3).map((b) => b.voice), ['alba-happy', 'alba'], 'only a listed mood changes the voice');
    seen.splice(1, 2);

    const ctrl = new AbortController();
    const live = await speak({ text: 'Bit by bit.', replyId: 'l', stream: true }, { signal: ctrl.signal });
    assert.equal(live.status, 200);
    assert.equal(live.headers.get('content-type'), 'audio/pcm');
    assert.equal(live.headers.get('x-voice-sample-rate'), '24000');
    assert.equal(live.headers.get('x-voice-provider'), 'selfhosted');
    assert.equal(seen[1].response_format, 'pcm');
    assert.equal(seen[1].stream, true);
    const first = await live.body.getReader().read();
    assert.deepEqual(Array.from(first.value), [1, 0, 2, 0], 'first audio arrives before the sentence is finished');

    ctrl.abort();
    const reached = await Promise.race([closed, new Promise((r) => setTimeout(() => r(false), 2000))]);
    assert.equal(reached, true, 'hanging up closes the request to the voice server');
  } finally {
    app.server.closeAllConnections(); // fetch leaves a spare socket behind after an abort
    await app.stop();
    voice.closeAllConnections();
    voice.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
