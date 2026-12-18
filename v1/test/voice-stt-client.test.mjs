import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../web/voice-stt.js', import.meta.url), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v)); // values made inside the vm have its own Array/Object prototypes
const settle = () => new Promise((r) => setImmediate(r));

// ---- a page with a fake microphone, audio engine, socket and clock ----
function page({ micError = null, apis = true, status = { available: true }, sampleRate = 48000 } = {}) {
  const log = { sockets: [], tracksStopped: 0, ctxClosed: 0, fetched: 0 };
  const timers = new Map();
  let nextTimer = 1;
  class FakeWebSocket {
    constructor(url) { this.url = url; this.sent = []; this.closed = false; log.sockets.push(this); }
    send(b) { this.sent.push(Buffer.from(b)); }
    close() { this.closed = true; }
    open() { this.onopen?.(); }
    receive(bytes) { this.onmessage?.({ data: Uint8Array.from(bytes).buffer }); }
    fail() { this.onerror?.(); this.onclose?.(); }
  }
  const processors = [];
  class FakeAudioContext {
    constructor() { this.sampleRate = sampleRate; this.destination = {}; }
    resume() { return Promise.resolve(); }
    close() { log.ctxClosed += 1; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { const p = { connect() {}, disconnect() {}, onaudioprocess: null }; processors.push(p); return p; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  }
  const ctx = {
    WebSocket: FakeWebSocket,
    location: { protocol: 'https:', host: 'neon.example' },
    Date, TextEncoder, TextDecoder, Uint8Array, DataView, Math, Number, String, Array, Error, Promise, Object, JSON, console,
    setTimeout: (fn, ms) => { const id = nextTimer; nextTimer += 1; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    fetch: async () => { log.fetched += 1; return { ok: true, json: async () => status }; },
  };
  if (apis) {
    ctx.AudioContext = FakeAudioContext;
    ctx.navigator = {
      mediaDevices: {
        getUserMedia: async () => {
          if (micError) { const e = new Error('no'); e.name = micError; throw e; }
          return { getTracks: () => [{ stop() { log.tracksStopped += 1; } }] };
        },
      },
    };
  }
  vm.runInNewContext(src, ctx);
  const stt = ctx.NeonVoiceStt;
  const t = stt._test;
  const bytes = (msg) => Buffer.from(t.encode(msg));
  const decoded = (b) => plain(t.decode(new Uint8Array(b)));
  // Give the recorder `n` samples at the microphone's rate.
  const mic = (n, value = 0.25) => processors.at(-1).onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(n).fill(value) } });
  // Run every timer that is waiting for at most `ms`, over and over, until none is left (drain loops re-arm themselves).
  const runTimers = (ms = 100) => { for (let i = 0; i < 500; i += 1) { const due = [...timers].filter(([, v]) => v.ms <= ms); if (!due.length) return; for (const [id, v] of due) { timers.delete(id); v.fn(); } } };
  const fireTimer = (ms) => { const hit = [...timers].find(([, v]) => v.ms === ms); if (hit) { timers.delete(hit[0]); hit[1].fn(); } return Boolean(hit); };
  return { stt, t, log, bytes, decoded, mic, runTimers, fireTimer, timers, ctx };
}

async function begin(p, opts = {}) {
  const events = { text: [], end: null, error: null };
  const session = p.stt.start({ onText: (x) => events.text.push(x), onEnd: (...a) => { events.end = a; }, onError: (e) => { events.error = e; }, ...opts });
  await settle();
  const ws = p.log.sockets.at(-1);
  return { session, events, ws };
}

test('msgpack: what Kyutai is sent and what it sends back', () => {
  const { t } = page();
  // The same bytes the Python msgpack library makes for these messages.
  assert.deepEqual([...t.encode({ type: 'Marker', id: 0 })], [0x82, 0xa4, 0x74, 0x79, 0x70, 0x65, 0xa6, 0x4d, 0x61, 0x72, 0x6b, 0x65, 0x72, 0xa2, 0x69, 0x64, 0x00]);
  const audio = Buffer.from(t.encodeAudio([0.5, -1]));
  assert.deepEqual([...audio.subarray(0, 19)], [0x82, 0xa4, 0x74, 0x79, 0x70, 0x65, 0xa5, 0x41, 0x75, 0x64, 0x69, 0x6f, 0xa3, 0x70, 0x63, 0x6d, 0xdc, 0x00, 0x02]);
  assert.deepEqual([...audio.subarray(19)], [0xca, 0x3f, 0x00, 0x00, 0x00, 0xca, 0xbf, 0x80, 0x00, 0x00]);
  assert.equal(Buffer.from(t.encodeAudio(new Array(t.FRAME).fill(0))).readUInt16BE(17), 1920);
  // Audio decodes back to the same samples.
  assert.deepEqual(plain(t.decode(audio)), { type: 'Audio', pcm: [0.5, -1] });
  // A word and a step as the server sends them (64-bit floats, nested arrays).
  const word = Buffer.concat([Buffer.from([0x83, 0xa4, ...Buffer.from('type'), 0xa4, ...Buffer.from('Word'), 0xa4, ...Buffer.from('text'), 0xa6, ...Buffer.from('Hello,'), 0xaa, ...Buffer.from('start_time'), 0xcb]), Buffer.from(new Float64Array([1.5]).buffer).reverse()]);
  assert.deepEqual(plain(t.decode(word)), { type: 'Word', text: 'Hello,', start_time: 1.5 });
  const step = t.encode({ type: 'Step', step_idx: 300, prs: [0.1, 0.2, 0.75, 0.01] });
  const back = plain(t.decode(step));
  assert.equal(back.step_idx, 300);
  assert.ok(Math.abs(back.prs[2] - 0.75) < 1e-6);
});

test('resampler: 48 kHz down to 24 kHz, the same in one piece or many', () => {
  const { t } = page();
  const ramp = Array.from({ length: 4800 }, (_, i) => i / 4800);
  const one = new t.Resampler(48000, 24000).feed(ramp);
  assert.ok(Math.abs(one.length - 2400) <= 1);
  assert.ok(Math.abs(one[1000] - ramp[2000]) < 1e-9);
  const r = new t.Resampler(48000, 24000);
  const pieces = [...r.feed(ramp.slice(0, 1000)), ...r.feed(ramp.slice(1000, 1001)), ...r.feed(ramp.slice(1001, 4800))];
  assert.equal(pieces.length, one.length);
  assert.ok(pieces.every((v, i) => Math.abs(v - one[i]) < 1e-9));
  // An odd rate lands on the line between neighbours, and the same rate passes straight through.
  const odd = new t.Resampler(44100, 24000).feed(ramp.slice(0, 441));
  assert.ok(Math.abs(odd[10] - (10 * 44100 / 24000) / 4800) < 1e-9);
  assert.deepEqual(plain(new t.Resampler(24000, 24000).feed([0.1, 0.2])), [0.1, 0.2]);
});

test('a dictation: words appear as they come, a pause ends it, the last words are flushed with a Marker', async () => {
  const p = page();
  const { session, events, ws } = await begin(p);
  assert.equal(ws.url, 'wss://neon.example/api/voice/stt');
  ws.open();
  // 4096 samples at 48 kHz are 2048 at 24 kHz: one 80 ms frame goes out and 128 samples wait.
  p.mic(4096);
  assert.equal(ws.sent.length, 1);
  assert.equal(plain(p.t.decode(new Uint8Array(ws.sent[0]))).pcm.length, 1920);

  ws.receive(p.bytes({ type: 'Word', text: 'Hello,', start_time: 0.5 }));
  ws.receive(p.bytes({ type: 'Word', text: 'there.', start_time: 0.9 }));
  assert.deepEqual(events.text, ['Hello,', 'Hello, there.']);
  // A step with a low pause guess changes nothing...
  ws.receive(p.bytes({ type: 'Step', prs: [0, 0, 0.1, 0] }));
  assert.equal(events.end, null);
  // ...a high one stops the microphone and starts the flush.
  ws.receive(p.bytes({ type: 'Step', prs: [0, 0, 0.9, 0] }));
  assert.equal(p.log.tracksStopped, 1);
  const kinds = ws.sent.slice(1).map((b) => p.decoded(b).type);
  assert.equal(kinds[0], 'Audio'); // the padded last piece
  assert.equal(plain(p.t.decode(new Uint8Array(ws.sent[1]))).pcm.length, 1920);
  assert.equal(kinds[1], 'Marker');
  assert.equal(kinds.slice(2).filter((k) => k === 'Audio').length, kinds.length - 2);
  assert.equal(events.end, null); // not finished until Kyutai has answered the Marker
  p.runTimers(100);
  const silent = ws.sent.filter((b) => p.decoded(b).type === 'Audio').length;
  assert.ok(silent <= 1 + 1 + 40, `at most 40 silence frames, sent ${silent}`);
  // The recogniser's late words arrive during the flush, then the Marker comes back.
  ws.receive(p.bytes({ type: 'Word', text: 'Thanks.', start_time: 1.2 }));
  ws.receive(p.bytes({ type: 'Marker', id: 0 }));
  assert.equal(events.end[0], 'Hello, there. Thanks.');
  assert.equal(ws.closed, true);
  assert.equal(p.log.ctxClosed, 1);
  assert.equal(events.error, null);
  // Nothing more is sent or reported after the end.
  const count = ws.sent.length;
  p.runTimers(10000);
  assert.equal(ws.sent.length, count);
  void session;
});

test('autoStop off: only the button ends it, and stopping twice is harmless', async () => {
  const p = page();
  const { session, events, ws } = await begin(p, { autoStop: false });
  ws.open();
  ws.receive(p.bytes({ type: 'Word', text: 'Okay.', start_time: 0.2 }));
  ws.receive(p.bytes({ type: 'Step', prs: [0, 0, 0.99, 0] }));
  assert.equal(p.log.tracksStopped, 0);
  session.stop();
  session.stop();
  assert.equal(p.log.tracksStopped, 1);
  assert.equal(ws.sent.filter((b) => p.decoded(b).type === 'Marker').length, 1);
  ws.receive(p.bytes({ type: 'Marker', id: 0 }));
  assert.deepEqual(events.end.slice(0, 2), ['Okay.', 'done']);
});

test('if Kyutai never answers the Marker, the page still ends with what it has', async () => {
  const p = page();
  const { session, events, ws } = await begin(p);
  ws.open();
  ws.receive(p.bytes({ type: 'Word', text: 'Done.', start_time: 0.2 }));
  session.stop();
  p.runTimers(100);
  assert.equal(events.end, null);
  assert.equal(p.fireTimer(6000), true);
  assert.deepEqual(events.end.slice(0, 2), ['Done.', 'stop']);
});

test('nothing said for 15 seconds ends the session with no text', async () => {
  const p = page();
  const { events, ws } = await begin(p);
  ws.open();
  assert.equal(p.fireTimer(15000), true);
  ws.receive(p.bytes({ type: 'Marker', id: 0 }));
  assert.deepEqual(events.end.slice(0, 2), ['', 'done']);
});

test('frames made before the socket opens are kept and sent once it does', async () => {
  const p = page();
  const { events, ws } = await begin(p);
  p.mic(4096); p.mic(4096);
  assert.equal(ws.sent.length, 0);
  ws.open();
  assert.equal(ws.sent.length, 2);
  assert.equal(events.error, null);
});

test('errors: no connection, a blocked microphone, a missing one, and cancelling early', async () => {
  let p = page();
  let r = await begin(p);
  r.ws.fail();
  assert.equal(r.events.error.code, 'connect');
  assert.equal(p.log.tracksStopped, 1); // the microphone that had opened is let go
  assert.equal(r.events.end, null);

  p = page({ micError: 'NotAllowedError' });
  r = await begin(p);
  assert.equal(r.events.error.code, 'blocked');
  assert.equal(r.ws.closed, true);

  p = page({ micError: 'NotFoundError' });
  r = await begin(p);
  assert.equal(r.events.error.code, 'no-mic');

  // Stopping before the microphone is open ends quietly with no text.
  p = page();
  const events = { end: null, error: null };
  const s = p.stt.start({ onEnd: (...a) => { events.end = a; }, onError: (e) => { events.error = e; } });
  s.stop();
  await settle();
  assert.equal(events.end[0], '');
  assert.equal(events.error, null);
  assert.equal(p.log.tracksStopped, 1);

  // A socket that drops mid-dictation still hands back what was heard.
  p = page();
  r = await begin(p);
  r.ws.open();
  r.ws.receive(p.bytes({ type: 'Word', text: 'Partial', start_time: 0.2 }));
  r.ws.onclose();
  assert.deepEqual(r.events.end.slice(0, 2), ['Partial', 'closed']);
});

test('available(): needs the browser parts and a server that says it is set up, and remembers a yes', async () => {
  let p = page({ apis: false });
  assert.equal(await p.stt.available(), false);
  assert.equal(p.log.fetched, 0);

  p = page({ status: { available: false } });
  assert.equal(await p.stt.available(), false);
  assert.equal(await p.stt.available(), false);
  assert.equal(p.log.fetched, 1); // a no is remembered for a minute too

  p = page();
  assert.equal(await p.stt.available(), true);
  assert.equal(await p.stt.available(), true);
  assert.equal(p.log.fetched, 1);
});
