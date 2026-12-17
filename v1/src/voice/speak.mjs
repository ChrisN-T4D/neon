import http from 'node:http';
import https from 'node:https';

// Provider-neutral text-to-speech route for Neon chat.
// One sentence in, audio bytes out (or, for a self-hosted voice with `stream: true`, raw PCM as it is made), trying configured providers in order (ElevenLabs first by default,
// then an optional self-hosted TTS endpoint, with a structured fallback signal so the page can drop to
// the browser's speechSynthesis and explain why the Neon voice went quiet).
//
// Connections to upstream TTS hosts reuse persistent keep-alive HTTP(S) agents so consecutive sentences
// do not pay a fresh TCP/TLS handshake each time. Secrets stay strictly server-side (read from TokenStore).

export const DEFAULTS = {
  providers: ['elevenlabs', 'selfhosted'],
  budgetCharsPerReply: 600,
  maxSentenceChars: 600,
  timeoutMs: 15_000,
  elevenlabs: {
    tokenName: 'elevenlabs',
    voiceId: 'ZKQhzsao5H9Ns4U0tuWt',
    modelId: 'eleven_v4_turbo',
    outputFormat: 'mp3_22050_32',
    baseUrl: 'https://api.elevenlabs.io',
  },
  selfhosted: {
    url: '',
    voice: 'neon',
    model: 'tts-1',
    responseFormat: 'mp3',
    tokenName: '',
    // Set `stream` when the server can send raw 16-bit mono PCM as it generates it.
    stream: false,
    sampleRate: 24000,
    // Voice per mood, e.g. { happy: '…' }; a mood with no entry uses `voice`.
    moods: {},
  },
};

const MAX_TRACKED_REPLIES = 250;

function defaultRequest(urlStr, { method = 'POST', headers = {}, body = '', agent = null, timeoutMs = 15_000, stream = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || undefined,
        path: `${u.pathname}${u.search}`,
        method,
        headers,
        agent: agent || undefined,
      },
      (res) => {
        if (stream && res.statusCode === 200) {
          res.on('error', () => {});
          resolve({ status: 200, headers: res.headers || {}, body: Buffer.alloc(0), stream: res });
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error('TTS upstream timed out'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function trimToBudget(text, maxChars) {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  return (lastSpace > maxChars * 0.5 ? slice.slice(0, lastSpace) : slice).trim();
}

export function createSpeakService({
  config = {},
  tokenStore = null,
  request = defaultRequest,
  log = console.log,
  now = () => Date.now(),
} = {}) {
  const ttsCfg = config || {};
  const eleven = { ...DEFAULTS.elevenlabs, ...(ttsCfg.elevenlabs || {}) };
  const selfhosted = { ...DEFAULTS.selfhosted, ...(ttsCfg.selfhosted || {}) };
  const budgetCharsPerReply = Math.max(
    50,
    Number(ttsCfg.budgetCharsPerReply ?? DEFAULTS.budgetCharsPerReply) || DEFAULTS.budgetCharsPerReply,
  );
  const maxSentenceChars = Math.max(
    50,
    Number(ttsCfg.maxSentenceChars ?? DEFAULTS.maxSentenceChars) || DEFAULTS.maxSentenceChars,
  );
  const timeoutMs = Math.max(1000, Number(ttsCfg.timeoutMs ?? DEFAULTS.timeoutMs) || DEFAULTS.timeoutMs);
  const providers = Array.isArray(ttsCfg.providers) && ttsCfg.providers.length
    ? ttsCfg.providers.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean)
    : [...DEFAULTS.providers];

  const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 4 });
  const httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 4 });

  // Per-reply character budget tracker (bounded LRU via Map insertion order).
  const replyUsage = new Map(); // replyId -> usedChars

  function getUsed(replyId) {
    if (!replyId) return 0;
    return replyUsage.get(replyId) || 0;
  }

  function recordUsed(replyId, chars) {
    if (!replyId || chars <= 0) return;
    const next = (replyUsage.get(replyId) || 0) + chars;
    replyUsage.delete(replyId);
    replyUsage.set(replyId, next);
    while (replyUsage.size > MAX_TRACKED_REPLIES) {
      const oldest = replyUsage.keys().next().value;
      replyUsage.delete(oldest);
    }
  }

  function readToken(name) {
    if (!name || !tokenStore || typeof tokenStore.get !== 'function') return '';
    try {
      return String(tokenStore.get(name) || '').trim();
    } catch {
      return '';
    }
  }

  function agentFor(urlStr) {
    return urlStr.startsWith('https:') ? httpsAgent : httpAgent;
  }

  async function tryElevenLabs(text, { voiceId = eleven.voiceId } = {}) {
    const key = readToken(eleven.tokenName);
    if (!key) {
      log(`voice-speak provider=elevenlabs status=0 chars=${text.length} ms=0 reason=missing_key`);
      return {
        ok: false,
        provider: 'elevenlabs',
        code: 'missing_key',
        providerStatus: 0,
        reason: 'ElevenLabs token is not saved in Settings > Tokens.',
      };
    }

    const cleanVoice = String(voiceId || eleven.voiceId).replace(/[^A-Za-z0-9_-]/g, '') || eleven.voiceId;
    const base = String(eleven.baseUrl || DEFAULTS.elevenlabs.baseUrl).replace(/\/+$/, '');
    const url = `${base}/v1/text-to-speech/${cleanVoice}/stream?output_format=${encodeURIComponent(eleven.outputFormat)}`;
    const payload = JSON.stringify({
      text,
      model_id: eleven.modelId,
    });

    const t0 = now();
    let res;
    try {
      res = await request(url, {
        method: 'POST',
        headers: {
          'xi-api-key': key,
          'content-type': 'application/json',
          accept: 'audio/mpeg',
          'content-length': Buffer.byteLength(payload),
        },
        body: payload,
        agent: agentFor(url),
        timeoutMs,
      });
    } catch (err) {
      const ms = Math.max(0, now() - t0);
      const msg = err?.code === 'ETIMEDOUT' ? 'ElevenLabs timed out.' : `ElevenLabs unreachable (${err?.code || err?.message || 'network error'}).`;
      log(`voice-speak provider=elevenlabs status=0 chars=${text.length} ms=${ms} reason=network_error`);
      return {
        ok: false,
        provider: 'elevenlabs',
        code: 'provider_error',
        providerStatus: 0,
        reason: msg,
      };
    }

    const ms = Math.max(0, now() - t0);
    if (res.status === 200 && res.body?.length) {
      log(`voice-speak provider=elevenlabs status=200 chars=${text.length} ms=${ms} bytes=${res.body.length}`);
      return {
        ok: true,
        provider: 'elevenlabs',
        contentType: String(res.headers['content-type'] || 'audio/mpeg'),
        audio: res.body,
        ms,
      };
    }

    if (res.status === 401 || res.status === 429) {
      const reason = res.status === 429
        ? 'ElevenLabs returned 429 (credits exhausted or rate-limited).'
        : 'ElevenLabs returned 401 (key rejected or credits exhausted).';
      log(`voice-speak provider=elevenlabs status=${res.status} chars=${text.length} ms=${ms} reason=credits_exhausted`);
      return {
        ok: false,
        provider: 'elevenlabs',
        code: 'credits_exhausted',
        providerStatus: res.status,
        reason,
      };
    }

    log(`voice-speak provider=elevenlabs status=${res.status} chars=${text.length} ms=${ms} reason=provider_error`);
    return {
      ok: false,
      provider: 'elevenlabs',
      code: 'provider_error',
      providerStatus: res.status,
      reason: `ElevenLabs returned HTTP ${res.status}.`,
    };
  }

  async function trySelfHosted(text, { speed = 1.0, stream = false, mood = '' } = {}) {
    const url = String(selfhosted.url || '').trim();
    if (!url) {
      return {
        ok: false,
        provider: 'selfhosted',
        code: 'not_configured',
        providerStatus: 0,
        reason: 'Self-hosted voice is not configured.',
      };
    }

    const key = selfhosted.tokenName ? readToken(selfhosted.tokenName) : '';
    const clampedSpeed = Math.min(2.0, Math.max(0.5, Number(speed) || 1.0));
    const live = Boolean(stream && selfhosted.stream);
    const payload = JSON.stringify({
      model: selfhosted.model,
      voice: (Object.hasOwn(selfhosted.moods || {}, mood) && selfhosted.moods[mood]) || selfhosted.voice,
      input: text,
      text,
      speed: clampedSpeed,
      response_format: live ? 'pcm' : selfhosted.responseFormat,
      ...(selfhosted.stream ? { stream: live } : {}),
    });
    const headers = {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(payload),
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    };

    const t0 = now();
    let res;
    try {
      res = await request(url, {
        method: 'POST',
        headers,
        body: payload,
        agent: agentFor(url),
        timeoutMs,
        ...(live ? { stream: true } : {}),
      });
    } catch (err) {
      const ms = Math.max(0, now() - t0);
      log(`voice-speak provider=selfhosted status=0 chars=${text.length} ms=${ms} reason=network_error`);
      return {
        ok: false,
        provider: 'selfhosted',
        code: 'provider_error',
        providerStatus: 0,
        reason: `Self-hosted voice unreachable (${err?.code || err?.message || 'network error'}).`,
      };
    }

    const ms = Math.max(0, now() - t0);
    if (res.status === 200 && live && res.stream) {
      log(`voice-speak provider=selfhosted status=200 chars=${text.length} ms=${ms} stream=1`);
      return {
        ok: true,
        provider: 'selfhosted',
        contentType: 'audio/pcm',
        stream: res.stream,
        sampleRate: Number(selfhosted.sampleRate) || 24000,
        ms,
      };
    }
    if (res.status === 200 && res.body?.length) {
      log(`voice-speak provider=selfhosted status=200 chars=${text.length} ms=${ms} bytes=${res.body.length}`);
      return {
        ok: true,
        provider: 'selfhosted',
        contentType: String(res.headers['content-type'] || 'audio/mpeg'),
        audio: res.body,
        ms,
      };
    }

    log(`voice-speak provider=selfhosted status=${res.status} chars=${text.length} ms=${ms} reason=provider_error`);
    return {
      ok: false,
      provider: 'selfhosted',
      code: 'provider_error',
      providerStatus: res.status,
      reason: `Self-hosted voice returned HTTP ${res.status}.`,
    };
  }

  /** Synthesizes one sentence through the configured provider chain. */
  async function synthesize({ text = '', replyId = '', speed = 1.0, voiceId = '', stream = false, mood = '' } = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) {
      return { ok: false, status: 400, code: 'empty_text', fallback: null, reason: 'Text is required.' };
    }

    const rid = String(replyId || '').trim().slice(0, 120);
    const usedBefore = getUsed(rid);
    const remainingBefore = rid ? Math.max(0, budgetCharsPerReply - usedBefore) : maxSentenceChars;

    if (rid && remainingBefore <= 0) {
      log(`voice-speak provider=none status=429 chars=0 reply=${rid.slice(0, 16)} reason=budget_exceeded`);
      return {
        ok: false,
        status: 429,
        fallback: 'browser',
        code: 'budget_exceeded',
        budgetChars: budgetCharsPerReply,
        usedChars: usedBefore,
        remainingChars: 0,
        reason: `Per-reply voice budget (${budgetCharsPerReply} characters) reached.`,
      };
    }

    const clipped = trimToBudget(clean, Math.min(maxSentenceChars, remainingBefore));
    if (!clipped) {
      return {
        ok: false,
        status: 429,
        fallback: 'browser',
        code: 'budget_exceeded',
        budgetChars: budgetCharsPerReply,
        usedChars: usedBefore,
        remainingChars: 0,
        reason: `Per-reply voice budget (${budgetCharsPerReply} characters) reached.`,
      };
    }

    let primaryFailure = null;
    for (const provider of providers) {
      if (provider === 'browser') {
        return {
          ok: false,
          status: 503,
          fallback: 'browser',
          code: primaryFailure?.code || 'browser_selected',
          provider: primaryFailure?.provider || 'browser',
          providerStatus: primaryFailure?.providerStatus || 0,
          reason: primaryFailure?.reason || 'Using browser voice.',
        };
      }

      let attempt;
      if (provider === 'elevenlabs') {
        attempt = await tryElevenLabs(clipped, { voiceId });
      } else if (provider === 'selfhosted') {
        attempt = await trySelfHosted(clipped, { speed, stream, mood: String(mood || '') });
      } else {
        continue;
      }

      if (attempt.ok) {
        recordUsed(rid, clipped.length);
        const usedAfter = getUsed(rid);
        return {
          ok: true,
          status: 200,
          provider: attempt.provider,
          contentType: attempt.contentType,
          audio: attempt.audio,
          ...(attempt.stream ? { stream: attempt.stream, sampleRate: attempt.sampleRate } : {}),
          chars: clipped.length,
          truncated: clipped.length < clean.length,
          budgetRemaining: rid ? Math.max(0, budgetCharsPerReply - usedAfter) : null,
          ms: attempt.ms,
        };
      }

      // Preserve the most informative failure (prefer credits_exhausted or an active provider error over not_configured).
      if (!primaryFailure || (primaryFailure.code === 'not_configured' && attempt.code !== 'not_configured') || attempt.code === 'credits_exhausted') {
        primaryFailure = attempt;
      }
    }

    const fail = primaryFailure || {
      provider: 'none',
      code: 'no_provider',
      providerStatus: 0,
      reason: 'No voice provider is configured.',
    };
    const httpStatus = fail.code === 'credits_exhausted' || fail.code === 'missing_key' || fail.code === 'no_provider' ? 503 : 502;
    return {
      ok: false,
      status: httpStatus,
      fallback: 'browser',
      code: fail.code,
      provider: fail.provider,
      providerStatus: fail.providerStatus || 0,
      reason: fail.reason,
    };
  }

  /** Safe non-secret config for the UI. */
  function getPublicConfig() {
    return {
      providers: [...providers],
      available: {
        elevenlabs: Boolean(readToken(eleven.tokenName)),
        selfhosted: Boolean(String(selfhosted.url || '').trim()),
      },
      budgetCharsPerReply,
      voiceId: eleven.voiceId,
      modelId: eleven.modelId,
    };
  }

  function close() {
    httpsAgent.destroy();
    httpAgent.destroy();
  }

  return {
    synthesize,
    getPublicConfig,
    close,
    agents: { httpsAgent, httpAgent },
  };
}
