'use strict';
// In-page speaker for Neon chat:
//  - Cuts incoming spoken-head text at sentence ends (same rule as v1/src/phone/spoken-stream.mjs).
//  - Strips markdown, code blocks and URLs before sending each sentence to POST /api/voice/speak.
//  - Prefetches sentence N+1 while sentence N plays so gaps stay short.
//  - Drives text reveal in sync with speech so the words shown match the words heard.
//  - Falls back to NeonVoice.speak (Android bridge) or window.speechSynthesis if /api/voice/speak
//    returns a fallback signal (credits exhausted, key missing, budget reached, or upstream error),
//    surfacing a brief notice explaining why the Neon voice went quiet.
//  - Speaks tool-narration asides without ever writing them into the reply text.
//  - Per-device settings stored in localStorage: mode (off / headphones / always) + speed.
//    Desktop browsers only expose Off and Always because they cannot detect headphones reliably.
(function (root) {
  const PREFS_KEY = 'neon.voice.device.v1';
  const MIN_PIECE = 20;

  /** Strips markdown, code fences, inline code paths and URLs so spoken output sounds natural. */
  function cleanForSpeech(text) {
    let s = String(text ?? '');
    if (!s) return '';
    // Fenced code blocks
    s = s.replace(/```[\s\S]*?```/g, ' ');
    // Markdown images
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
    // Markdown links: keep the readable label, drop the URL
    s = s.replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1');
    // Bare URLs and file:// links
    s = s.replace(/\b(?:https?|file):\/\/\S+/gi, ' ');
    // Inline code: keep short readable names, drop long paths/expressions
    s = s.replace(/`([^`]*)`/g, (_m, inner) => {
      const clean = String(inner || '').trim();
      if (!clean || clean.length > 36 || /[\/\\{}();=]/.test(clean)) return ' ';
      return clean;
    });
    // Headings, blockquotes, list bullets, horizontal rules, table pipes
    s = s.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
    s = s.replace(/^[ \t]*>[ \t]?/gm, '');
    s = s.replace(/^[ \t]*(?:[-*+]\s+|\d+\.\s+)/gm, '');
    s = s.replace(/^[ \t]*[-*_]{3,}[ \t]*$/gm, ' ');
    s = s.replace(/\|/g, ' ');
    // Bold / italic / strikethrough markers
    s = s.replace(/(\*\*|__|~~)/g, '');
    s = s.replace(/(^|[\s(])[*_]([^*_]+)[*_](?=[\s).,!?;:]|$)/g, '$1$2');
    // Collapse whitespace
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  /** Returns the index of the first sentence/line end of at least minPiece chars, or -1. */
  function cutSentence(text, minPiece = MIN_PIECE) {
    const s = String(text ?? '');
    for (const match of s.matchAll(/[.!?…]["')\]*_`]*(?=\s)|(?=\n)/g)) {
      const end = match.index + match[0].length;
      if (end >= minPiece) return end;
    }
    return -1;
  }

  function clampSpeed(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1.0;
    return Math.round(Math.min(1.5, Math.max(0.75, n)) * 100) / 100;
  }

  function createVoicePrefs({
    storage = typeof localStorage !== 'undefined' ? localStorage : null,
    neonVoice = typeof window !== 'undefined' ? window.NeonVoice : null,
    onChange = null,
  } = {}) {
    const listeners = new Set();
    if (typeof onChange === 'function') listeners.add(onChange);

    let outputRoute = 'unknown';
    const supportsHeadphones = () => typeof neonVoice?.outputRoute === 'function';

    const readRoute = () => {
      if (!supportsHeadphones()) return outputRoute;
      try {
        const r = String(neonVoice.outputRoute() || 'unknown').toLowerCase();
        outputRoute = r;
      } catch {}
      return outputRoute;
    };

    const load = () => {
      try {
        const raw = JSON.parse(storage?.getItem(PREFS_KEY) || '{}') || {};
        const mode = raw.mode === 'always' || raw.mode === 'headphones' ? raw.mode : 'off';
        return { mode, speed: clampSpeed(raw.speed ?? 1.0) };
      } catch {
        return { mode: 'off', speed: 1.0 };
      }
    };

    let state = load();

    const save = () => {
      try { storage?.setItem(PREFS_KEY, JSON.stringify(state)); } catch {}
    };

    const notify = () => {
      const snap = api.get();
      for (const fn of listeners) {
        try { fn(snap); } catch {}
      }
    };

    const api = {
      get() {
        const modes = api.availableModes();
        const effectiveMode = modes.includes(state.mode) ? state.mode : 'off';
        return {
          mode: effectiveMode,
          storedMode: state.mode,
          speed: state.speed,
          wpm: Math.round(250 * state.speed),
          supportsHeadphones: supportsHeadphones(),
          outputRoute: readRoute(),
          availableModes: modes,
        };
      },
      availableModes() {
        return supportsHeadphones() ? ['off', 'headphones', 'always'] : ['off', 'always'];
      },
      setMode(mode) {
        const allowed = api.availableModes();
        const next = allowed.includes(mode) ? mode : 'off';
        if (state.mode === next) return api.get();
        state.mode = next;
        save();
        notify();
        return api.get();
      },
      setSpeed(speed) {
        const next = clampSpeed(speed);
        if (state.speed === next) return api.get();
        state.speed = next;
        save();
        notify();
        return api.get();
      },
      setOutputRoute(route) {
        const next = String(route || 'unknown').toLowerCase();
        if (outputRoute === next) return api.get();
        outputRoute = next;
        notify();
        return api.get();
      },
      shouldSpeak() {
        const cur = api.get();
        if (cur.mode === 'always') return true;
        if (cur.mode === 'headphones') return cur.supportsHeadphones && cur.outputRoute === 'headphones';
        return false;
      },
      subscribe(fn) {
        if (typeof fn === 'function') listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    return api;
  }

  function defaultPlayAudio(blob, { speed = 1.0, signal = null } = {}) {
    return new Promise((resolve) => {
      if (typeof Audio === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
        resolve({ ok: false, reason: 'no_audio_element' });
        return;
      }
      const objectUrl = URL.createObjectURL(blob);
      const audio = new Audio(objectUrl);
      audio.playbackRate = speed;
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        try { audio.pause(); } catch {}
        try { audio.src = ''; } catch {}
        try { URL.revokeObjectURL(objectUrl); } catch {}
        signal?.removeEventListener?.('abort', onAbort);
        resolve(res);
      };
      const onAbort = () => finish({ ok: false, aborted: true });
      if (signal?.aborted) { finish({ ok: false, aborted: true }); return; }
      signal?.addEventListener?.('abort', onAbort, { once: true });
      audio.addEventListener('ended', () => finish({ ok: true }), { once: true });
      audio.addEventListener('error', () => finish({ ok: false, reason: 'audio_playback_error' }), { once: true });
      try {
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => finish({ ok: false, reason: 'autoplay_blocked' }));
        }
      } catch {
        finish({ ok: false, reason: 'audio_play_threw' });
      }
    });
  }

  function defaultSpeakBrowser(text, { speed = 1.0, signal = null, neonVoice = null } = {}) {
    return new Promise((resolve) => {
      if (signal?.aborted) { resolve({ ok: false, aborted: true }); return; }
      if (typeof neonVoice?.speak === 'function') {
        try {
          neonVoice.speak(text, speed);
          // Android bridge speak() is fire-and-forget unless it returns a promise; approximate duration.
          const estMs = Math.max(400, Math.round((text.split(/\s+/).length / (2.7 * speed)) * 1000));
          const timer = setTimeout(() => resolve({ ok: true }), estMs);
          signal?.addEventListener?.('abort', () => {
            clearTimeout(timer);
            try { neonVoice.stop?.(); } catch {}
            resolve({ ok: false, aborted: true });
          }, { once: true });
          return;
        } catch {}
      }
      const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
      const Utter = typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : null;
      if (!synth || !Utter) {
        resolve({ ok: false, reason: 'no_speech_synthesis' });
        return;
      }
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        signal?.removeEventListener?.('abort', onAbort);
        resolve(res);
      };
      const onAbort = () => {
        try { synth.cancel(); } catch {}
        finish({ ok: false, aborted: true });
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      const u = new Utter(text);
      u.rate = speed;
      u.onend = () => finish({ ok: true });
      u.onerror = () => finish({ ok: false, reason: 'speech_synthesis_error' });
      try {
        synth.speak(u);
      } catch {
        finish({ ok: false, reason: 'speech_synthesis_threw' });
      }
    });
  }

  function createSpeaker({
    prefs = createVoicePrefs(),
    speakUrl = '/api/voice/speak',
    fetchImpl = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
    playAudio = defaultPlayAudio,
    speakBrowser = defaultSpeakBrowser,
    neonVoice = typeof window !== 'undefined' ? window.NeonVoice : null,
    onReveal = () => {},
    onNotice = () => {},
    onState = () => {},
    now = () => Date.now(),
    minPiece = MIN_PIECE,
  } = {}) {
    let gen = 0;
    let replyId = '';
    let buffer = '';
    let queue = [];
    let running = false;
    let activeAbort = null;
    let serverSkipUntil = 0;
    let noticedReply = '';

    const nextReplyId = () => `r-${now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

    const emitNoticeOnce = (reason, code) => {
      if (!reason) return;
      const key = `${replyId || 'aside'}:${code || reason}`;
      if (noticedReply === key) return;
      noticedReply = key;
      onNotice(reason, code);
    };

    const startFetch = (item) => {
      if (!item || item.fetchPromise || !item.spoken) return;
      if (!fetchImpl || (serverSkipUntil && now() < serverSkipUntil)) {
        item.fetchPromise = Promise.resolve({ ok: false, fallback: 'browser', code: 'server_skipped', reason: '' });
        return;
      }
      const ctrl = new AbortController();
      item.abort = ctrl;
      const speed = prefs.get().speed;
      item.fetchPromise = (async () => {
        try {
          const res = await fetchImpl(speakUrl, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: item.spoken,
              replyId: item.aside ? '' : item.replyId,
              speed,
            }),
            signal: ctrl.signal,
          });
          if (res.ok) {
            const blob = await res.blob();
            return { ok: true, blob, provider: res.headers?.get?.('x-voice-provider') || 'server' };
          }
          const data = await res.json().catch(() => ({}));
          if (data.code === 'credits_exhausted' || data.code === 'missing_key') {
            serverSkipUntil = now() + 60_000;
          }
          return {
            ok: false,
            fallback: data.fallback || 'browser',
            code: data.code || `http_${res.status}`,
            reason: data.reason || `Voice server returned ${res.status}.`,
          };
        } catch (err) {
          if (err?.name === 'AbortError') return { ok: false, aborted: true };
          return { ok: false, fallback: 'browser', code: 'network_error', reason: 'Could not reach the voice route; using browser voice.' };
        }
      })();
    };

    const enqueue = (raw, { aside = false } = {}) => {
      const spoken = cleanForSpeech(raw);
      if (!aside && !raw) return;
      if (aside && !spoken) return;
      // Real reply text supersedes any unplayed tool-narration asides.
      if (!aside) {
        const dropped = queue.filter((q) => q.aside);
        for (const d of dropped) d.abort?.abort?.();
        queue = queue.filter((q) => !q.aside);
      }
      const item = { raw: aside ? '' : raw, spoken, replyId, aside, abort: null, fetchPromise: null };
      queue.push(item);
      // Prefetch immediately when nothing is running or this is the immediate next sentence.
      if (queue.length <= 2) startFetch(item);
      if (!running) void drain();
    };

    async function drain() {
      if (running) return;
      running = true;
      const myGen = gen;
      onState('speaking');
      try {
        while (queue.length && myGen === gen) {
          const item = queue.shift();
          // Prefetch the NEXT sentence while this one plays.
          if (queue.length) startFetch(queue[0]);

          if (!item.spoken) {
            if (item.raw) onReveal(item.raw);
            continue;
          }

          startFetch(item);
          const fetched = await item.fetchPromise;
          if (myGen !== gen) break;

          // Reveal the sentence right as playback begins so the words seen match the words heard.
          if (item.raw) onReveal(item.raw);

          const ctrl = new AbortController();
          activeAbort = ctrl;
          const speed = prefs.get().speed;

          if (fetched?.ok && fetched.blob) {
            const played = await playAudio(fetched.blob, { speed, signal: ctrl.signal });
            if (myGen !== gen) break;
            if (!played?.ok && !played?.aborted) {
              if (played?.reason === 'autoplay_blocked') {
                emitNoticeOnce('Browser blocked audio autoplay; using browser voice.', 'autoplay_blocked');
              }
              await speakBrowser(item.spoken, { speed, signal: ctrl.signal, neonVoice });
            }
          } else if (!fetched?.aborted) {
            if (fetched?.reason) emitNoticeOnce(fetched.reason, fetched.code);
            await speakBrowser(item.spoken, { speed, signal: ctrl.signal, neonVoice });
          }
          activeAbort = null;
        }
      } finally {
        activeAbort = null;
        if (myGen === gen) {
          running = false;
          onState('idle');
        }
      }
    }

    const api = {
      prefs,
      active() {
        return prefs.shouldSpeak();
      },
      startReply(id = '') {
        replyId = id || nextReplyId();
        noticedReply = '';
      },
      push(chunk) {
        const text = String(chunk ?? '');
        if (!text) return;
        if (!replyId) api.startReply();
        if (!prefs.shouldSpeak()) {
          api.flush();
          onReveal(text);
          return;
        }
        buffer += text;
        for (let end = cutSentence(buffer, minPiece); end !== -1; end = cutSentence(buffer, minPiece)) {
          const piece = buffer.slice(0, end);
          buffer = buffer.slice(end);
          enqueue(piece, { aside: false });
        }
      },
      /** Flushes any remaining buffered spoken-head text into the speech queue. */
      finishHead() {
        if (!buffer) return;
        const rest = buffer;
        buffer = '';
        if (!prefs.shouldSpeak()) {
          onReveal(rest);
          return;
        }
        enqueue(rest, { aside: false });
      },
      /** Speaks a short tool narration aside without adding it to the reply bubble text. */
      speakAside(text) {
        if (!prefs.shouldSpeak()) return false;
        const clean = cleanForSpeech(text);
        if (!clean) return false;
        enqueue(clean, { aside: true });
        return true;
      },
      /** Reveals all pending/unrevealed text immediately without waiting for audio. */
      flush() {
        const pending = [];
        for (const item of queue) {
          if (!item.aside && item.raw) pending.push(item.raw);
        }
        if (buffer) {
          pending.push(buffer);
          buffer = '';
        }
        if (pending.length) {
          for (const item of queue) {
            if (!item.aside) item.raw = '';
          }
          onReveal(pending.join(''));
        }
        return pending.length > 0;
      },
      /** Stops playback and cancels prefetches; optionally flushes any unrevealed reply text. */
      stop({ flush = true } = {}) {
        gen++;
        const pending = [];
        for (const item of queue) {
          item.abort?.abort?.();
          if (flush && !item.aside && item.raw) pending.push(item.raw);
        }
        queue = [];
        if (buffer) {
          if (flush) pending.push(buffer);
          buffer = '';
        }
        if (activeAbort) {
          try { activeAbort.abort(); } catch {}
          activeAbort = null;
        }
        try { neonVoice?.stop?.(); } catch {}
        try { if (typeof window !== 'undefined') window.speechSynthesis?.cancel?.(); } catch {}
        running = false;
        onState('idle');
        if (pending.length) onReveal(pending.join(''));
      },
      pending() {
        return buffer.length > 0 || queue.some((q) => !q.aside && q.raw);
      },
      isSpeaking() {
        return running;
      },
      resetServerSkip() {
        serverSkipUntil = 0;
      },
    };
    return api;
  }

  root.NeonSpeaker = {
    PREFS_KEY,
    cleanForSpeech,
    cutSentence,
    createVoicePrefs,
    createSpeaker,
  };
})(typeof window !== 'undefined' ? window : globalThis);
