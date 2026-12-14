import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadBrowserScript(relPath, sandbox = {}) {
  const src = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');
  vm.runInNewContext(src, sandbox);
  return sandbox;
}

const pacerBox = loadBrowserScript('../web/ui/pacer.js');
const speakerBox = loadBrowserScript('../web/ui/speaker.js', { AbortController, URL, setTimeout, clearTimeout });

const { splitReply, createDetailSplitter } = pacerBox.NeonPacer;
const { cleanForSpeech, cutSentence, createVoicePrefs, createSpeaker } = speakerBox.NeonSpeaker;

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('splitReply separates spoken head and detail and strips the delimiter', () => {
  const plain = splitReply('Just two sentences. Nothing else.');
  assert.equal(plain.hasDetail, false);
  assert.equal(plain.head, 'Just two sentences. Nothing else.');
  assert.equal(plain.detail, '');

  const both = splitReply('Here is the short answer.\n\n<<<DETAIL>>>\n\n- item one\n- item two');
  assert.equal(both.hasDetail, true);
  assert.equal(both.head, 'Here is the short answer.');
  assert.equal(both.detail, '- item one\n- item two');
  assert.ok(!both.head.includes('<<<DETAIL>>>'));
  assert.ok(!both.detail.includes('<<<DETAIL>>>'));
});

test('createDetailSplitter handles markers split across arbitrary chunk boundaries without leaking them', () => {
  const full = 'Short spoken answer here. Second sentence.\n<<<DETAIL>>>\nHere is a list:\n- one\n- two';
  let head = '';
  let detail = '';
  let splits = 0;
  const sp = createDetailSplitter({
    onHead: (t) => { head += t; },
    onDetail: (t) => { detail += t; },
    onSplit: () => { splits++; },
  });
  for (let i = 0; i < full.length; i += 3) {
    sp.push(full.slice(i, i + 3));
  }
  sp.flush();
  assert.equal(splits, 1);
  assert.equal(head, 'Short spoken answer here. Second sentence.');
  assert.equal(detail, 'Here is a list:\n- one\n- two');
});

test('createDetailSplitter preserves angle brackets that are not the detail marker', () => {
  let head = '';
  let detail = '';
  const sp = createDetailSplitter({
    onHead: (t) => { head += t; },
    onDetail: (t) => { detail += t; },
  });
  sp.push('Check a <<<not');
  sp.push(' a marker>>> value.');
  sp.flush();
  assert.equal(head, 'Check a <<<not a marker>>> value.');
  assert.equal(detail, '');
});

test('cleanForSpeech strips code blocks, URLs and markdown while keeping readable words', () => {
  const raw = '## Summary\nCheck [the status page](https://example.com/status) and https://foo.bar/baz.\n```js\nconst x = 1;\n```\nUse `neon1` with `/home/user/neon/v1/src/server.mjs` and **bold** text.';
  const cleaned = cleanForSpeech(raw);
  assert.ok(!cleaned.includes('```'));
  assert.ok(!cleaned.includes('https://'));
  assert.ok(!cleaned.includes('const x = 1'));
  assert.ok(!cleaned.includes('/home/user/neon'));
  assert.ok(!cleaned.includes('**'));
  assert.match(cleaned, /Summary/);
  assert.match(cleaned, /the status page/);
  assert.match(cleaned, /neon1/);
  assert.match(cleaned, /bold text/);
});

test('per-device voice prefs offer Off/Always on desktop and Off/Headphones/Always when Android outputRoute exists', () => {
  const desk = createVoicePrefs({ storage: memStorage(), neonVoice: null });
  assert.deepEqual([...desk.availableModes()], ['off', 'always']);
  assert.equal(desk.shouldSpeak(), false);
  desk.setMode('headphones');
  assert.equal(desk.get().mode, 'off', 'desktop rejects headphones mode');
  desk.setMode('always');
  assert.equal(desk.shouldSpeak(), true);
  desk.setSpeed(1.2);
  assert.equal(desk.get().wpm, 300);

  let route = 'speaker';
  const phone = createVoicePrefs({
    storage: memStorage(),
    neonVoice: { outputRoute: () => route },
  });
  assert.deepEqual([...phone.availableModes()], ['off', 'headphones', 'always']);
  phone.setMode('headphones');
  assert.equal(phone.shouldSpeak(), false);
  route = 'headphones';
  phone.setOutputRoute('headphones');
  assert.equal(phone.shouldSpeak(), true);
});

test('speaker prefetches next sentence while current plays and reveals text in sync with playback', async () => {
  const prefs = createVoicePrefs({ storage: memStorage(), neonVoice: null });
  prefs.setMode('always');

  const fetches = [];
  const reveals = [];
  const playResolvers = [];

  const speaker = createSpeaker({
    prefs,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      fetches.push(body.text);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'elevenlabs' },
        blob: async () => ({ size: 10, text: body.text }),
      };
    },
    playAudio: (blob) => new Promise((resolve) => {
      playResolvers.push({ blob, resolve });
    }),
    onReveal: (text) => reveals.push(text),
  });

  speaker.push('First spoken sentence is ready. Second spoken sentence follows right after.');
  speaker.finishHead();

  // Wait a microtask tick for fetch + playback start of sentence 1
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(reveals.length, 1, 'only sentence 1 is revealed while sentence 1 plays');
  assert.equal(reveals[0].trim(), 'First spoken sentence is ready.');
  assert.equal(fetches.length, 2, 'sentence 2 was prefetched while sentence 1 played');
  assert.equal(fetches[1], 'Second spoken sentence follows right after.');

  // Finish sentence 1 -> sentence 2 reveals and starts playing
  playResolvers[0].resolve({ ok: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(reveals.length, 2);
  assert.equal(reveals[1].trim(), 'Second spoken sentence follows right after.');

  playResolvers[1].resolve({ ok: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(speaker.isSpeaking(), false);
});

test('speaker falls back to browser voice and surfaces notice on 429 credits_exhausted', async () => {
  const prefs = createVoicePrefs({ storage: memStorage(), neonVoice: null });
  prefs.setMode('always');

  let fetchCount = 0;
  const notices = [];
  const browserSpoken = [];
  const reveals = [];

  const speaker = createSpeaker({
    prefs,
    fetchImpl: async () => {
      fetchCount++;
      return {
        ok: false,
        status: 503,
        json: async () => ({
          ok: false,
          fallback: 'browser',
          code: 'credits_exhausted',
          reason: 'ElevenLabs returned 429 (credits exhausted or rate-limited).',
        }),
      };
    },
    speakBrowser: async (text) => {
      browserSpoken.push(text);
      return { ok: true };
    },
    onReveal: (text) => reveals.push(text),
    onNotice: (reason, code) => notices.push({ reason, code }),
  });

  speaker.push('First sentence hits quota limit.');
  speaker.finishHead();
  await new Promise((r) => setTimeout(r, 20));
  speaker.push('Second sentence skips straight to browser.');
  speaker.finishHead();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(fetchCount, 1, 'caches skip window after credits_exhausted instead of hammering ElevenLabs');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].code, 'credits_exhausted');
  assert.equal(browserSpoken.length, 2);
  assert.equal(reveals.join(''), 'First sentence hits quota limit.Second sentence skips straight to browser.');
});

test('speaker stop() aborts playback and flushes unrevealed text, and speakAside never reveals into bubble', async () => {
  const prefs = createVoicePrefs({ storage: memStorage(), neonVoice: null });
  prefs.setMode('always');

  const reveals = [];
  const fetched = [];
  let aborted = false;

  const speaker = createSpeaker({
    prefs,
    fetchImpl: async (_url, opts) => {
      fetched.push(JSON.parse(opts.body).text);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'elevenlabs' },
        blob: async () => ({ size: 5 }),
      };
    },
    playAudio: (_blob, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted = true; resolve({ ok: false, aborted: true }); });
    }),
    onReveal: (text) => reveals.push(text),
  });

  assert.equal(speaker.speakAside('Let me take a look.'), true);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(reveals, [], 'asides never write into the reply text');
  assert.equal(fetched[0], 'Let me take a look.');

  // Real text arrives and then user hits Stop before it finishes
  speaker.push('Here is the real reply sentence. And a second sentence waiting.');
  speaker.finishHead();
  speaker.stop({ flush: true });

  assert.equal(aborted, true);
  assert.equal(reveals.join(''), 'Here is the real reply sentence. And a second sentence waiting.');
  assert.equal(speaker.isSpeaking(), false);
});

test('overlay and index.html wire speaker.js, Read the rest, and voice.aside', () => {
  const html = fs.readFileSync(new URL('../web/ui/index.html', import.meta.url), 'utf8');
  const overlay = fs.readFileSync(new URL('../web/overlay-v1.js', import.meta.url), 'utf8');
  assert.match(html, /<script src="\/speaker\.js"><\/script>/);
  assert.match(overlay, /Read the rest/);
  assert.match(overlay, /createDetailSplitter/);
  assert.match(overlay, /case 'voice\.aside':/);
  assert.match(overlay, /NeonSpeaker\?\.createVoicePrefs/);
});
