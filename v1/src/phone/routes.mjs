import crypto from 'node:crypto';
import { readTokenFile } from '../config.mjs';
import { createSpokenStream, stripDetailForSpeech } from './spoken-stream.mjs';
import { createAskTiming } from './ask-timing.mjs';
import { createToolNarrator, createNarrationReplies, NARRATION_DEFAULTS } from '../voice/narration.mjs';
import { clean as cleanDictation } from '../voice/dictation.mjs';

function normalizeToken(value) {
  if (value == null) return '';
  return String(value).trim();
}

function readTokenSafe(tokenFile) {
  try {
    return normalizeToken(readTokenFile(tokenFile));
  } catch {
    return '';
  }
}

function isLocalLoopback(req) {
  const remote =
    req?.socket?.remoteAddress ||
    req?.ip ||
    '';

  const normalized = String(remote)
    .replace(/^::ffff:/, '')
    .trim();

  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === 'localhost' ||
    normalized.startsWith('127.0.0.1:')
  );
}

function verifyBearer(req, expectedToken) {
  if (expectedToken === '') {
    return isLocalLoopback(req);
  }

  const authHeader = req?.headers?.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return false;
  }

  const providedToken = normalizeToken(match[1]);

  if (providedToken.length !== expectedToken.length) {
    return false;
  }

  return crypto.timingSafeEqual(
    Buffer.from(providedToken, 'utf8'),
    Buffer.from(expectedToken, 'utf8')
  );
}

function sendJson(res, status, payload) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(status).json(payload);
    return;
  }

  const body = JSON.stringify(payload);

  if (typeof res.writeHead === 'function') {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(body);
    return;
  }

  res.end(body);
}

function normalizeBaseUrl(url) {
  return String(url || '').replace(/\/+$/, '');
}

function sanitizePairName(name) {
  const raw = typeof name === 'string' ? name : '';
  return (raw || 'my-phone')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');
}

export function createPhoneHandler({
  phoneConfig = {},
  getWiredSession,
  resolveScope = null,
  approvals = null,
  voiceTiming = {},
  narrationReplies = null,
  narrationTiming = {},
  voiceControl = null,
  uiCommand = null,
  log = console.log,
}) {
  const sharedNarrationReplies = narrationReplies || createNarrationReplies();
  const gatewayUrl = normalizeBaseUrl(
    phoneConfig.gatewayUrl || 'http://127.0.0.1:11410'
  );

  const askTokenFile = phoneConfig.askTokenFile || '';
  const adminTokenFile = phoneConfig.adminTokenFile || '';
  const neonTokenFile = phoneConfig.neonTokenFile || '';
  const ASK_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

  // The gateway speaks streamable-HTTP MCP and refuses a tools/call outside a session ("Missing session ID"), so every
  // request to it starts with initialize.
  async function openGatewaySession(neonToken, signal) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(neonToken ? { Authorization: `Bearer ${neonToken}` } : {})
    };
    const post = async (body) => {
      const response = await fetch(`${gatewayUrl}/mcp`, { method: 'POST', headers, body: JSON.stringify(body), signal });
      return { response, raw: await response.text() };
    };

    const { response } = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'neon1', version: '1.0' } }
    });
    const sessionId = response.headers.get('mcp-session-id');
    if (sessionId) headers['mcp-session-id'] = sessionId;
    if (response.ok) await post({ jsonrpc: '2.0', method: 'notifications/initialized' });

    return {
      status: response.status,
      ok: response.ok,
      // The tool's own answer, read from plain JSON or one server-sent event. Throws when the gateway or the tool refuses.
      async call(name, args) {
        const { response: reply, raw } = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
        if (!reply.ok) throw new Error(`gateway returned status ${reply.status}`);
        const event = raw.split('\n').find((line) => line.startsWith('data:') && /"(result|error)"/.test(line));
        const message = JSON.parse(event ? event.slice(5) : raw);
        if (message.error) throw new Error(message.error.message || 'gateway error');
        const text = message.result?.content?.[0]?.text || '';
        let answer;
        try { answer = JSON.parse(text); } catch { answer = null; }
        if (message.result?.isError || answer?.ok === false) {
          throw new Error(String(answer?.error?.message || answer?.error || text || 'the tool failed').slice(0, 300));
        }
        return answer;
      },
      close() {
        if (sessionId) void fetch(`${gatewayUrl}/mcp`, { method: 'DELETE', headers, signal: AbortSignal.timeout(2000) }).catch(() => {});
      }
    };
  }

  // A send that fails is logged: nothing else would show that the phone never heard about an approval.
  async function callGatewayTool(name, args) {
    const neonToken = readTokenSafe(neonTokenFile);
    if (!neonToken && !phoneConfig.allowUnauthenticatedGateway) return false;
    let session;
    try {
      session = await openGatewaySession(neonToken, AbortSignal.timeout(5000));
      if (!session.ok) throw new Error(`gateway returned status ${session.status}`);
      await session.call(name, args);
      return true;
    } catch (error) {
      console.warn(`phone: ${name} was not delivered: ${error?.message || error}`);
      return false;
    } finally {
      session?.close();
    }
  }

  // A plain notice on the phone. True only when the gateway took it.
  function notify(text, urgency = 'normal') {
    return callGatewayTool('phone_notify', {
      title: urgency === 'high' ? 'Neon: needs a look' : 'Neon',
      text: String(text).slice(0, 400),
      channel: 'agent',
    });
  }

  function onApprovalChange(item) {
    if (!item?.id) return;
    if (item.status === 'pending') {
      const details = [
        item.credential ? `Credential: ${item.credential}` : null,
        item.project ? `Project: ${item.project}` : null,
        item.note ? String(item.note) : null,
      ]
        .filter(Boolean)
        .map((s) => s.slice(0, 500));
      const pendingTtl = approvals?.pendingTtlMs ?? 60 * 60 * 1000;
      const expiresMs = Math.max(1000, Math.min(3_600_000, pendingTtl));
      void callGatewayTool('phone_approval', {
        askId: String(item.id),
        question: String(item.summary || item.credential || 'Approve action').slice(0, 400),
        details,
        ...(item.note ? { reason: String(item.note).slice(0, 300) } : {}),
        mode: 'quick',
        expires_ms: expiresMs,
      });
      return;
    }
    if (item.status === 'approved' || item.status === 'denied' || item.status === 'expired') {
      void callGatewayTool('phone_approval_cancel', { askId: String(item.id) });
      if (item.status === 'expired') {
        const what = String(item.summary || '').slice(0, 200);
        void callGatewayTool('phone_notify', {
          title: 'Neon: approval expired',
          text: `Nobody answered in time, so this was denied and nothing was done${what ? `: ${what}` : ''}. Ask Neon again if you still want it.`,
          channel: 'agent',
        });
      }
    }
  }

  async function handleAnswer(req, res, body) {
    const askToken = readTokenSafe(askTokenFile);
    if (!verifyBearer(req, askToken)) {
      sendJson(res, 401, { ok: false, error: 'Invalid or missing ask token' });
      return;
    }
    if (!approvals) {
      sendJson(res, 404, { ok: false, error: 'approvals not configured' });
      return;
    }
    const askId = body?.askId;
    const choice = body?.choice;
    const via = body?.via;
    if (typeof askId !== 'string' || !ASK_ID_RE.test(askId)) {
      sendJson(res, 400, { ok: false, error: 'bad askId' });
      return;
    }
    if (choice !== 'Approve' && choice !== 'Deny') {
      sendJson(res, 400, { ok: false, error: 'choice must be Approve or Deny' });
      return;
    }
    if (via !== 'notification' && via !== 'overlay') {
      sendJson(res, 400, { ok: false, error: 'via must be notification or overlay' });
      return;
    }
    const existing = approvals.get(askId);
    if (!existing) {
      sendJson(res, 404, { ok: false, error: 'unknown question' });
      return;
    }
    if (existing.status !== 'pending') {
      sendJson(res, 409, { ok: false, error: `approval already ${existing.status}`, outcome: existing.status });
      return;
    }
    const decided = choice === 'Approve' ? approvals.approve(askId) : approvals.deny(askId);
    if (!decided) {
      sendJson(res, 409, { ok: false, error: 'that approval is not waiting any more' });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      outcome: choice === 'Approve' ? 'done' : 'denied',
      text: decided.summary || '',
      approval: decided,
    });
  }

  async function handleAsk(req, res, body) {
    const askToken = readTokenSafe(askTokenFile);

    if (!verifyBearer(req, askToken)) {
      sendJson(res, 401, {
        ok: false,
        error: 'Invalid or missing ask token'
      });
      return;
    }

    const rawText = body?.text;
    const text =
      typeof rawText === 'string'
        ? rawText.trim()
        : rawText == null
          ? ''
          : String(rawText).trim();

    if (!text) {
      sendJson(res, 400, {
        ok: false,
        error: 'body.text is required'
      });
      return;
    }

    let scopeId = 'voice';
    if (body?.conversation) {
      const requested = String(body.conversation).trim();
      try {
        scopeId = resolveScope ? resolveScope(requested) : requested;
      } catch (err) {
        sendJson(res, err.status || 400, { ok: false, error: err.message });
        return;
      }
    }

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');

    if (typeof res.status === 'function') {
      res.status(200);
    }

    const timing = createAskTiming();

    function emit(type, payload = {}) {
      // The first sentence of the engine's own words, not a "Working on it." filler sent before it spoke.
      if (type === 'text' && timing.has('first_text')) timing.mark('first_piece');
      if (res.writableEnded || res.destroyed) return;

      const line = JSON.stringify({
        type,
        ...payload
      });

      res.write(`${line}\n`);
    }

    let spoken = null;
    let pauseTimer = null;

    try {
      const session = getWiredSession(scopeId);

      if (!session || typeof session.send !== 'function') {
        emit('error', {
          message: 'Wired session is unavailable'
        });
        res.end();
        return;
      }

      spoken = createSpokenStream(emit, voiceTiming);

      // A spoken command ("open chat", "stop", "approve") is matched by code and never reaches a model.
      // Page actions go to the open Neon pages as ui.command; the phone only hears the short answer.
      if (voiceControl) {
        let command = null;
        try {
          command = await voiceControl.handle(text, { source: 'phone', scopeId });
        } catch (err) {
          command = { handled: true, reply: `That command failed: ${String(err?.message || err).split('\n')[0].slice(0, 120)}` };
        }
        if (command?.handled) {
          if (command.ui && typeof uiCommand === 'function') {
            try { uiCommand({ ...command.ui, scopeId }); } catch { /* a page that is gone never blocks the answer */ }
          }
          if (command.reply) spoken.say(command.reply);
          spoken.flush();
          emit('done', { result: null });
          res.end();
          return;
        }
      }

      const narrator = createToolNarrator({
        replies: sharedNarrationReplies,
        ...narrationTiming,
      });
      const pauseMs = Math.max(100, Number(narrationTiming.pauseMs ?? NARRATION_DEFAULTS.pauseMs) || NARRATION_DEFAULTS.pauseMs);
      const clearPause = () => {
        if (pauseTimer) {
          clearTimeout(pauseTimer);
          pauseTimer = null;
        }
      };
      // If a turn stays silent past pauseMs (default 5s) with no output, speak one short aside.
      // Skipped when voiceTiming overrides firstNoticeMs below pauseMs (e.g., fast unit tests).
      if (!(voiceTiming.firstNoticeMs && voiceTiming.firstNoticeMs < pauseMs)) {
        pauseTimer = setTimeout(() => {
          pauseTimer = null;
          if (spoken?.answered || spoken?.inDetail) return;
          const aside = narrator.onPause();
          if (aside) spoken.aside(aside.text);
        }, pauseMs);
        pauseTimer.unref?.();
      }
      // The run itself carries on if the phone goes away; only the filler stops.
      res.on?.('close', () => { clearPause(); spoken.stop(); });

      let result = null;

      // Speech comes in without punctuation or capitals; the rules fix that before the engine sees it.
      const sendText = text.startsWith('/') ? text : (cleanDictation(text) || text);

      const sent = await session.send(sendText, {
        pageOverride: 'voice',
        mode: 'direct_action',
        onEvent(event) {
          const type = event?.type;
          timing.mark('first_event');

          if (type === 'text') {
            const chunk = event.text ?? event.message ?? '';
            if (String(chunk).trim()) {
              clearPause();
              timing.mark('first_text');
              narrator.noteText(chunk);
            }
            spoken.add(chunk);
            return;
          }

          if (type === 'tool') {
            timing.tool();
            spoken.toolBreak();
            const toolName = event.name ?? event.tool ?? '';
            spoken.line('tool', {
              name: toolName,
              args: event.args ?? event.input ?? null
            });
            if (!spoken.inDetail) {
              const aside = narrator.onTool(toolName);
              if (aside) {
                clearPause();
                spoken.aside(aside.text);
              }
            }
            return;
          }

          // Sent last, after anything that still has to be said about how the turn ended.
          if (type === 'done') {
            result = event.result ?? event.data ?? null;
            return;
          }

          if (type === 'error') {
            spoken.flush();
            spoken.line('error', {
              message: event.message ?? event.error ?? 'Unknown wired session error'
            });
            return;
          }

          spoken.line(type ?? 'event', event);
        }
      });

      spoken.flush();
      sayOutcome(spoken, sent);
      emit('done', { result });
    } catch (error) {
      spoken?.flush();
      // "Still busy with your last message" is something to hear, not a broken model.
      if (spoken && error?.code === 'busy') {
        spoken.say(error.message);
        emit('done', { result: null });
      } else {
        emit('error', {
          message: error?.message || String(error)
        });
      }
    } finally {
      if (pauseTimer) clearTimeout(pauseTimer);
      spoken?.stop();
      timing.mark('done');
      try { log(timing.line()); } catch { /* a logging problem never breaks a turn */ }
    }

    res.end();
  }

  // How a turn ended, when the streamed text does not already say it.
  function sayOutcome(spoken, sent) {
    if (sent?.steered) {
      spoken.say('I added that to what I am already working on.');
      return;
    }
    const reply = sent?.assistantEvent;
    if (reply?.error) {
      const why = String(reply.error).split('\n')[0].slice(0, 160);
      spoken.say(`${spoken.answered ? 'That stopped early' : 'That did not work'}: ${why}`);
      return;
    }
    if (spoken.answered) return;
    // Some engines hand over their whole reply at the end, and slash commands answer with a notice.
    const whole = stripDetailForSpeech(reply?.text || sent?.event?.text || '');
    spoken.say(whole && whole !== '(no output)' ? whole : (reply?.text && reply.text !== '(no output)' ? 'The reply is available in chat.' : 'I finished, but I have nothing to report.'));
  }

  async function handlePair(req, res, body) {
    const adminToken = readTokenSafe(adminTokenFile);
    const name = sanitizePairName(body?.name);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    try {
      const response = await fetch(`${gatewayUrl}/admin/pair`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {})
        },
        body: JSON.stringify({ name }),
        signal: controller.signal
      });

      const text = await response.text();

      let payload;

      if (response.status === 204 || text === '') {
        payload = { ok: true };
      } else {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = {
            ok: false,
            error: 'phone-gateway returned a non-JSON response',
            status: response.status,
            body: text
          };
        }
      }

      sendJson(res, response.status, payload);
    } catch (error) {
      sendJson(res, 502, {
        ok: false,
        error: 'phone-gateway is unreachable',
        gatewayUrl,
        reason: error?.message || String(error)
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  // Connected phones' app versions and the gateway's own. Null when it does not let Neon ask.
  async function readVersions(session) {
    try {
      const status = await session.call('phone_status', {});
      if (!status?.ok || !Array.isArray(status.data)) return null;
      return {
        gatewayVersion: status.gateway_version || null,
        phones: status.data.map((p) => ({ name: String(p.device || 'phone'), version: p.app_version ? String(p.app_version) : null }))
      };
    } catch {
      return null;
    }
  }

  async function handleStatus(req, res) {
    const neonToken = readTokenSafe(neonTokenFile);
    const base = {
      gatewayUrl,
      hasAskToken: readTokenSafe(askTokenFile) !== '',
      hasAdminToken: readTokenSafe(adminTokenFile) !== '',
      hasNeonToken: neonToken !== ''
    };

    let session;
    try {
      session = await openGatewaySession(neonToken, AbortSignal.timeout(3000));
      const ok = session.status < 500;
      const versions = session.ok ? await readVersions(session) : null;

      sendJson(res, 200, {
        ok,
        ...(versions || {}),
        ...base,
        ...(ok ? {} : { error: `gateway returned status ${session.status}` })
      });
    } catch (error) {
      sendJson(res, 200, { ok: false, ...base, error: error?.message || String(error) });
    } finally {
      session?.close();
    }
  }

  return {
    handleAsk,
    handleAnswer,
    handlePair,
    handleStatus,
    onApprovalChange,
    notify,
  };
}
