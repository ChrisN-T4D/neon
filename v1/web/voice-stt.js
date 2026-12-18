// Speech input for the web page, through Neon's Kyutai speech recogniser (the one the phone uses), so dictation comes back with real
// punctuation and capitals. The page streams microphone audio over a WebSocket to Neon (/api/voice/stt); Neon adds the Kyutai key
// and passes the bytes on (src/voice/stt-proxy.mjs). Where it is not set up, or fails to connect, the page falls back to the browser's
// own recogniser (see the mic button in overlay-v1.js).
//
// window.NeonVoiceStt = { available(), start({ onText, onEnd, onError, autoStop }) -> { stop(), cancel() } }
(function (root) {
  'use strict';

  const RATE = 24000;            // Kyutai wants 24 kHz mono
  const FRAME = 1920;            // 80 ms at 24 kHz
  const PAUSE_HEAD = 2;          // Kyutai's end-of-speech guess: 0 = 0.5 s, 1 = 1 s, 2 = 2 s, 3 = 3 s of quiet
  const PAUSE_THRESHOLD = 0.5;
  const NO_SPEECH_MS = 15000;    // nothing heard for this long: stop listening
  const DRAIN_FRAMES = 40;       // up to 3.2 s of trailing silence so the last words come out (the recogniser lags by about 0.5 s)
  const DRAIN_GIVE_UP_MS = 6000;

  // ---------- msgpack: the few shapes Kyutai uses ----------

  function encodeAudio(samples) {
    const head = [0x82, 0xa4, 0x74, 0x79, 0x70, 0x65, 0xa5, 0x41, 0x75, 0x64, 0x69, 0x6f, 0xa3, 0x70, 0x63, 0x6d, 0xdc, (samples.length >> 8) & 255, samples.length & 255];
    const out = new Uint8Array(head.length + samples.length * 5);
    out.set(head, 0);
    const view = new DataView(out.buffer);
    let o = head.length;
    for (let i = 0; i < samples.length; i += 1) { out[o] = 0xca; view.setFloat32(o + 1, samples[i], false); o += 5; }
    return out;
  }

  function encode(value) {
    const parts = [];
    const str = (s) => { const b = new TextEncoder().encode(s); if (b.length < 32) parts.push(Uint8Array.of(0xa0 | b.length)); else parts.push(Uint8Array.of(0xd9, b.length)); parts.push(b); };
    const one = (v) => {
      if (typeof v === 'string') return str(v);
      if (typeof v === 'number') {
        if (Number.isInteger(v) && v >= 0 && v < 128) return parts.push(Uint8Array.of(v));
        if (Number.isInteger(v) && v >= 0 && v < 65536) return parts.push(Uint8Array.of(0xcd, v >> 8, v & 255));
        const b = new Uint8Array(5); b[0] = 0xca; new DataView(b.buffer).setFloat32(1, v, false); return parts.push(b);
      }
      if (Array.isArray(v)) { parts.push(Uint8Array.of(0xdc, v.length >> 8, v.length & 255)); return v.forEach(one); }
      if (v && typeof v === 'object') { const keys = Object.keys(v); parts.push(Uint8Array.of(0x80 | keys.length)); return keys.forEach((k) => { str(k); one(v[k]); }); }
      if (v === null || v === undefined) return parts.push(Uint8Array.of(0xc0));
      if (v === true) return parts.push(Uint8Array.of(0xc3));
      if (v === false) return parts.push(Uint8Array.of(0xc2));
      throw new Error('cannot encode that');
    };
    one(value);
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  function decode(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = 0;
    const text = (n) => { const s = new TextDecoder().decode(bytes.subarray(o, o + n)); o += n; return s; };
    const arr = (n) => { const a = []; for (let i = 0; i < n; i += 1) a.push(read()); return a; };
    const map = (n) => { const m = {}; for (let i = 0; i < n; i += 1) { const k = read(); m[k] = read(); } return m; };
    const u = (n, get) => { const v = view[get](o); o += n; return v; };
    function read() {
      const b = bytes[o]; o += 1;
      if (b <= 0x7f) return b;
      if (b >= 0xe0) return b - 256;
      if ((b & 0xe0) === 0xa0) return text(b & 0x1f);
      if ((b & 0xf0) === 0x90) return arr(b & 0x0f);
      if ((b & 0xf0) === 0x80) return map(b & 0x0f);
      switch (b) {
        case 0xc0: return null;
        case 0xc2: return false;
        case 0xc3: return true;
        case 0xc4: { const n = bytes[o]; o += 1; const v = bytes.slice(o, o + n); o += n; return v; }
        case 0xc5: { const n = u(2, 'getUint16'); const v = bytes.slice(o, o + n); o += n; return v; }
        case 0xca: return u(4, 'getFloat32');
        case 0xcb: return u(8, 'getFloat64');
        case 0xcc: return u(1, 'getUint8');
        case 0xcd: return u(2, 'getUint16');
        case 0xce: return u(4, 'getUint32');
        case 0xcf: return Number(u(8, 'getBigUint64'));
        case 0xd0: return u(1, 'getInt8');
        case 0xd1: return u(2, 'getInt16');
        case 0xd2: return u(4, 'getInt32');
        case 0xd3: return Number(u(8, 'getBigInt64'));
        case 0xd9: { const n = bytes[o]; o += 1; return text(n); }
        case 0xda: return text(u(2, 'getUint16'));
        case 0xdb: return text(u(4, 'getUint32'));
        case 0xdc: return arr(u(2, 'getUint16'));
        case 0xdd: return arr(u(4, 'getUint32'));
        case 0xde: return map(u(2, 'getUint16'));
        case 0xdf: return map(u(4, 'getUint32'));
        default: throw new Error(`unsupported msgpack byte ${b}`);
      }
    }
    return read();
  }

  // Linear resampling from the microphone's rate to Kyutai's, chunk by chunk (the same arithmetic as the phone gateway's).
  class Resampler {
    constructor(inRate, outRate = RATE) { this.inRate = inRate; this.outRate = outRate; this.step = inRate / outRate; this.prev = null; this.pos = 0; }
    feed(samples) {
      if (!samples.length) return [];
      if (this.inRate === this.outRate) return Array.from(samples);
      const buf = this.prev === null ? Array.from(samples) : [this.prev, ...samples];
      const last = buf.length - 1;
      const out = [];
      let pos = this.pos;
      while (pos < last) { const i = Math.floor(pos); const f = pos - i; out.push(buf[i] + (buf[i + 1] - buf[i]) * f); pos += this.step; }
      this.prev = buf[last];
      this.pos = pos - last;
      return out;
    }
  }

  // ---------- is it set up? ----------

  let availability = null; // { ok, at }
  async function available() {
    const hasApis = Boolean(root.navigator?.mediaDevices?.getUserMedia && (root.AudioContext || root.webkitAudioContext) && root.WebSocket);
    if (!hasApis) return false;
    if (availability && (availability.ok || Date.now() - availability.at < 60000)) return availability.ok;
    let ok = false;
    try { const r = await root.fetch('/api/voice/stt/status'); ok = r.ok && Boolean((await r.json()).available); } catch { ok = false; }
    availability = { ok, at: Date.now() };
    return ok;
  }

  // ---------- one listening session ----------

  function start({ onText = () => {}, onEnd = () => {}, onError = () => {}, autoStop = true } = {}) {
    const WS = root.WebSocket;
    const Ctx = root.AudioContext || root.webkitAudioContext;
    const words = [];
    let state = 'starting'; // starting -> listening -> draining -> done
    let ws = null, ctx = null, stream = null, proc = null, gain = null, source = null;
    let resampler = null;
    let pending = [];
    let queue = [];           // frames made before the socket is open
    let opened = false, heardAnything = false, markerSeen = false;
    let noSpeechTimer = null, drainTimer = null, drainSleep = null;

    const text = () => words.join(' ').trim();
    const releaseMic = () => {
      try { proc && (proc.onaudioprocess = null); } catch { /* already gone */ }
      for (const n of [source, proc, gain]) { try { n?.disconnect(); } catch { /* already gone */ } }
      try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* already gone */ }
      try { ctx?.close(); } catch { /* already gone */ }
      source = proc = gain = stream = ctx = null;
    };
    const finish = (reason) => {
      if (state === 'done') return;
      const wasState = state;
      state = 'done';
      clearTimeout(noSpeechTimer); clearTimeout(drainTimer); clearTimeout(drainSleep);
      releaseMic();
      try { ws?.close(); } catch { /* already closed */ }
      onEnd(text(), reason, wasState);
    };
    const fail = (code, message) => {
      if (state === 'done') return;
      state = 'done';
      clearTimeout(noSpeechTimer); clearTimeout(drainTimer); clearTimeout(drainSleep);
      releaseMic();
      try { ws?.close(); } catch { /* already closed */ }
      onError({ code, message });
    };
    const send = (bytes) => { if (!opened) { queue.push(bytes); if (queue.length > 400) queue.shift(); return; } try { ws.send(bytes); } catch { /* the close handler reports it */ } };

    function onAudio(ev) {
      if (state !== 'listening' && state !== 'starting') return;
      const input = ev.inputBuffer.getChannelData(0);
      for (const v of resampler.feed(input)) pending.push(v);
      while (pending.length >= FRAME) send(encodeAudio(pending.splice(0, FRAME)));
    }

    function onMessage(ev) {
      if (typeof ev.data === 'string') return;
      let m;
      try { m = decode(ev.data); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'Word') {
        const w = String(m.text || '').trim();
        if (w) { words.push(w); heardAnything = true; clearTimeout(noSpeechTimer); onText(text()); }
      } else if (m.type === 'Step') {
        if (autoStop && heardAnything && state === 'listening' && Array.isArray(m.prs) && Number(m.prs[PAUSE_HEAD]) > PAUSE_THRESHOLD) stop('pause');
      } else if (m.type === 'Marker') {
        markerSeen = true;
        finish('done');
      }
    }

    function stop(reason = 'stop') {
      if (state === 'starting') return finish('cancel');
      if (state !== 'listening') return undefined;
      state = 'draining';
      clearTimeout(noSpeechTimer);
      const mic = stream; // stop recording at once, then flush what is left
      try { mic?.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
      if (pending.length) { while (pending.length < FRAME) pending.push(0); send(encodeAudio(pending.splice(0, FRAME))); }
      send(encode({ type: 'Marker', id: 0 }));
      const silence = encodeAudio(new Array(FRAME).fill(0));
      let n = 0;
      const pump = () => {
        if (state !== 'draining' || markerSeen || n >= DRAIN_FRAMES) return;
        send(silence); n += 1;
        if (n < 10) pump(); else drainSleep = setTimeout(pump, 10);
      };
      pump();
      drainTimer = setTimeout(() => finish(reason), DRAIN_GIVE_UP_MS);
      return undefined;
    }

    // Connect and open the microphone together.
    (async () => {
      try {
        const proto = root.location?.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WS(`${proto}//${root.location.host}/api/voice/stt`);
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => { opened = true; for (const q of queue) { try { ws.send(q); } catch { /* reported on close */ } } queue = []; };
        ws.onmessage = onMessage;
        ws.onerror = () => { if (!opened) fail('connect', 'Could not reach the speech service.'); };
        ws.onclose = () => {
          if (state === 'done') return;
          if (!opened) return fail('connect', 'Could not reach the speech service.');
          finish(markerSeen ? 'done' : 'closed');
        };
        try {
          stream = await root.navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
        } catch (e) {
          return fail(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'blocked' : 'no-mic', e?.message || 'The microphone could not be opened.');
        }
        if (state === 'done') { releaseMic(); return undefined; }
        ctx = new Ctx();
        try { await ctx.resume?.(); } catch { /* it starts on its own after a tap */ }
        resampler = new Resampler(ctx.sampleRate || RATE, RATE);
        source = ctx.createMediaStreamSource(stream);
        // ScriptProcessor is the one capture node every browser still has without a separate worker file.
        proc = ctx.createScriptProcessor(4096, 1, 1);
        gain = ctx.createGain(); gain.gain.value = 0; // the node must reach the output to run; this keeps it silent
        proc.onaudioprocess = onAudio;
        source.connect(proc); proc.connect(gain); gain.connect(ctx.destination);
        if (state === 'starting') state = 'listening';
        noSpeechTimer = setTimeout(() => { if (!heardAnything) stop('silence'); }, NO_SPEECH_MS);
      } catch (e) {
        fail('error', e?.message || 'Voice input failed.');
      }
      return undefined;
    })();

    return { stop: () => stop('stop'), cancel: () => finish('cancel') };
  }

  root.NeonVoiceStt = { available, start, _test: { encode, encodeAudio, decode, Resampler, FRAME } };
})(typeof window !== 'undefined' ? window : globalThis);
