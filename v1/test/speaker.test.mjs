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

// ---- streamed PCM playback ----

function fakeAudio({ state = 'running', canResume = true } = {}) {
  const log = { starts: [], stopped: 0, contexts: 0 };
  class AudioContext {
    constructor({ sampleRate } = {}) {
      log.contexts++;
      this.sampleRate = sampleRate;
      this.state = state;
      this.currentTime = 0;
      this.destination = {};
    }
    resume() {
      if (canResume) this.state = 'running';
      return Promise.resolve();
    }
    createBuffer(_channels, length, rate) {
      const data = new Float32Array(length);
      return { duration: length / rate, getChannelData: () => data };
    }
    createBufferSource() {
      const node = {
        connect() {},
        start(at) {
          log.starts.push({ at, samples: Array.from(node.buffer.getChannelData(0)) });
          node.timer = setTimeout(() => node.onended?.(), 5);
        },
        stop() {
          log.stopped++;
          clearTimeout(node.timer);
        },
      };
      return node;
    }
  }
  return { AudioContext, log };
}

function loadSpeaker(extra = {}) {
  return loadBrowserScript('../web/ui/speaker.js', { AbortController, URL, setTimeout, clearTimeout, ...extra }).NeonSpeaker;
}

function pcmResponse(reads, { onRead = () => {} } = {}) {
  const headers = { 'content-type': 'audio/pcm', 'x-voice-sample-rate': '24000', 'x-voice-provider': 'selfhosted' };
  let i = 0;
  return {
    ok: true,
    headers: { get: (k) => headers[k] ?? null },
    body: {
      getReader: () => ({
        async read() {
          onRead();
          if (i >= reads.length) return { done: true };
          return { done: false, value: reads[i++] };
        },
      }),
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 60));

function alwaysOn(box) {
  const prefs = box.createVoicePrefs({ storage: memStorage() });
  prefs.setMode('always');
  return prefs;
}

test('a streamed PCM reply is asked for, decoded across odd-sized reads and scheduled back to back', async () => {
  const audio = fakeAudio();
  const box = loadSpeaker({ AudioContext: audio.AudioContext });
  const sent = [];
  // Samples 16384, -16384, 8192 as little-endian bytes, split in the middle of a sample.
  const bytes = [0x00, 0x40, 0x00, 0xc0, 0x00, 0x20];
  const revealed = [];
  const states = [];
  const speaker = box.createSpeaker({
    prefs: alwaysOn(box),
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return pcmResponse([Uint8Array.from(bytes.slice(0, 3)), Uint8Array.from(bytes.slice(3))]);
    },
    onReveal: (t) => revealed.push(t),
    onState: (s) => states.push(s),
    speakBrowser: async () => assert.fail('browser voice should not be used'),
  });
  speaker.push('This is the first spoken sentence of the reply.');
  speaker.finishHead();
  await settle();

  assert.equal(sent[0].stream, true);
  assert.deepEqual(audio.log.starts.flatMap((s) => s.samples), [0.5, -0.5, 0.25]);
  assert.equal(audio.log.starts.length, 2);
  assert.ok(Math.abs(audio.log.starts[1].at - (audio.log.starts[0].at + 1 / 24000)) < 1e-9, 'second chunk starts where the first ends');
  assert.equal(revealed.join(''), 'This is the first spoken sentence of the reply.');
  assert.equal(states.at(-1), 'idle');
});

test('streaming is not requested at other speeds, so the pitch-preserving audio element is used', async () => {
  const audio = fakeAudio();
  const box = loadSpeaker({ AudioContext: audio.AudioContext });
  const prefs = alwaysOn(box);
  prefs.setSpeed(1.4);
  const sent = [];
  const speaker = box.createSpeaker({
    prefs,
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return { ok: true, headers: { get: () => 'audio/wav' }, blob: async () => ({}) };
    },
    playAudio: async () => ({ ok: true }),
  });
  speaker.push('This sentence is read a little faster than usual.');
  speaker.finishHead();
  await settle();
  assert.equal(sent.length, 1);
  assert.equal('stream' in sent[0], false);
});

test('a blocked audio context falls back to the browser voice', async () => {
  const audio = fakeAudio({ state: 'suspended', canResume: false });
  const box = loadSpeaker({ AudioContext: audio.AudioContext });
  const spoken = [];
  const notices = [];
  const speaker = box.createSpeaker({
    prefs: alwaysOn(box),
    fetchImpl: async () => pcmResponse([Uint8Array.from([0, 0])]),
    speakBrowser: async (t) => { spoken.push(t); return { ok: true }; },
    onNotice: (reason, code) => notices.push(code),
  });
  speaker.push('Nobody has touched this page yet, so sound is blocked.');
  speaker.finishHead();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(audio.log.starts.length, 0);
  assert.equal(spoken.length, 1);
  assert.deepEqual(notices, ['autoplay_blocked']);
});

test('stop() during a stream silences playback and aborts the request that is still arriving', async () => {
  const audio = fakeAudio();
  const box = loadSpeaker({ AudioContext: audio.AudioContext });
  let signal = null;
  const speaker = box.createSpeaker({
    prefs: alwaysOn(box),
    fetchImpl: async (_url, init) => {
      signal = init.signal;
      const headers = { 'content-type': 'audio/pcm' };
      let sent = false;
      return {
        ok: true,
        headers: { get: (k) => headers[k] ?? null },
        body: {
          getReader: () => ({
            read() {
              if (!sent) { sent = true; return Promise.resolve({ done: false, value: new Uint8Array(4800) }); }
              return new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
              });
            },
          }),
        },
      };
    },
    speakBrowser: async () => assert.fail('a stopped sentence must not restart in the browser voice'),
  });
  speaker.push('A long answer that gets interrupted part of the way through.');
  speaker.finishHead();
  await settle();
  assert.equal(speaker.isSpeaking(), true);
  speaker.stop();
  await settle();
  assert.equal(signal.aborted, true);
  assert.equal(speaker.isSpeaking(), false);
});

test('stop() while a sentence is still being fetched keeps its text in the reply', async () => {
  const box = loadSpeaker();
  const revealed = [];
  const speaker = box.createSpeaker({
    prefs: alwaysOn(box),
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }),
    onReveal: (t) => revealed.push(t),
  });
  speaker.push('The voice server has not answered for this sentence yet.');
  speaker.finishHead();
  await settle();
  speaker.stop();
  await settle();
  assert.equal(revealed.join(''), 'The voice server has not answered for this sentence yet.');
});

test('mood comes from what happened in the turn: failure, then waiting, then finished work, else none', () => {
  const t = speakerBox.NeonSpeaker.createMoodTracker();
  const result = (tool, ok) => t.see({ type: 'tool.result', data: { tool, ok } });
  assert.equal(t.mood(false), '');
  assert.equal(t.mood(true), 'calm');
  result('Read', true);
  result('TodoWrite', true);
  assert.equal(t.mood(false), '', 'looking things up and planning are not a finished job');
  result('Bash', false);
  result('Read', true);
  assert.equal(t.mood(true), 'sympathetic', 'a failure decides, and a later unrelated success does not hide it');
  result('Bash', true);
  assert.equal(t.mood(false), 'happy', 'the same tool succeeding afterwards means it was fixed');
  t.see({ type: 'run.started', data: {} });
  assert.equal(t.mood(false), '', 'each turn starts fresh');
});

test('every sentence of a reply carries the mood chosen when it started; asides carry none', async () => {
  const prefs = createVoicePrefs({ storage: memStorage(), neonVoice: null });
  prefs.setMode('always');
  const sent = [];
  let mood = 'happy';
  const speaker = createSpeaker({
    prefs,
    mood: () => mood,
    fetchImpl: async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: false, status: 503, json: async () => ({}) }; },
    speakBrowser: async () => ({ ok: true }),
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  speaker.startReply();
  speaker.push('The first sentence is long enough to stand alone. ');
  mood = 'sympathetic';
  speaker.push('The second sentence belongs to the very same reply. ');
  speaker.finishHead();
  await settle();
  speaker.speakAside('Still working on it.');
  await settle();
  speaker.startReply();
  mood = '';
  speaker.push('A new reply picks its mood again when it starts. ');
  speaker.finishHead();
  await settle();
  speaker.startReply();
  speaker.push('With nothing going on there is no mood to send. ');
  speaker.finishHead();
  await settle();
  assert.deepEqual(sent.map((b) => b.mood), ['happy', 'happy', undefined, 'sympathetic', undefined]);
});


test('the next sentence is requested only after the one before it has been answered, so it cannot overtake', async () => {
  const prefs = createVoicePrefs({ storage: memStorage(), neonVoice: null });
  prefs.setMode('always');
  const asked = [];
  const answer = [];
  const speaker = createSpeaker({
    prefs,
    fetchImpl: (_url, init) => new Promise((resolve) => {
      asked.push(JSON.parse(init.body).text);
      answer.push(() => resolve({ ok: false, status: 503, json: async () => ({}) }));
    }),
    speakBrowser: async () => ({ ok: true }),
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  speaker.push('The first sentence is long enough to stand alone. ');
  speaker.push('The second sentence has to wait for its turn here. ');
  speaker.finishHead();
  await settle();
  assert.equal(asked.length, 1, 'only the first request is out');
  answer[0]();
  await settle();
  assert.deepEqual(asked, ['The first sentence is long enough to stand alone.', 'The second sentence has to wait for its turn here.']);
  answer[1]();
  await settle();
  assert.equal(speaker.isSpeaking(), false);
});
