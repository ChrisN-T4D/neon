import crypto from 'node:crypto';
import { readTokenFile } from '../config.mjs';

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
  approvals = null,
}) {
  const gatewayUrl = normalizeBaseUrl(
    phoneConfig.gatewayUrl || 'http://127.0.0.1:11410'
  );

  const askTokenFile = phoneConfig.askTokenFile || '';
  const adminTokenFile = phoneConfig.adminTokenFile || '';
  const neonTokenFile = phoneConfig.neonTokenFile || '';
  const ASK_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

  async function callGatewayTool(name, args) {
    const neonToken = readTokenSafe(neonTokenFile);
    if (!neonToken && !phoneConfig.allowUnauthenticatedGateway) return false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${gatewayUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(neonToken ? { Authorization: `Bearer ${neonToken}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name, arguments: args },
        }),
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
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

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');

    if (typeof res.status === 'function') {
      res.status(200);
    }

    let doneEmitted = false;

    function emit(type, payload = {}) {
      if (res.writableEnded) return;

      const line = JSON.stringify({
        type,
        ...payload
      });

      res.write(`${line}\n`);
    }

    try {
      const session = getWiredSession('main');

      if (!session || typeof session.send !== 'function') {
        emit('error', {
          message: 'Wired session is unavailable'
        });
        res.end();
        return;
      }

      await session.send(text, {
        pageOverride: 'voice',
        mode: 'direct_action',
        onEvent(event) {
          const type = event?.type;

          if (type === 'text') {
            emit('text', {
              text: event.text ?? event.message ?? ''
            });
            return;
          }

          if (type === 'tool') {
            emit('tool', {
              name: event.name ?? event.tool ?? '',
              args: event.args ?? event.input ?? null
            });
            return;
          }

          if (type === 'done') {
            doneEmitted = true;
            emit('done', {
              result: event.result ?? event.data ?? null
            });
            return;
          }

          if (type === 'error') {
            emit('error', {
              message: event.message ?? event.error ?? 'Unknown wired session error'
            });
            return;
          }

          emit(type ?? 'event', event);
        }
      });

      if (!doneEmitted) {
        emit('done', {
          result: null
        });
      }
    } catch (error) {
      emit('error', {
        message: error?.message || String(error)
      });
    }

    res.end();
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

  async function handleStatus(req, res) {
    const askToken = readTokenSafe(askTokenFile);
    const adminToken = readTokenSafe(adminTokenFile);
    const neonToken = readTokenSafe(neonTokenFile);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    try {
      const response = await fetch(`${gatewayUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(neonToken ? { Authorization: `Bearer ${neonToken}` } : {})
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'neon1-health', version: '1.0' } }
        }),
        signal: controller.signal
      });

      const ok = response.status < 500;

      sendJson(res, 200, {
        ok,
        gatewayUrl,
        hasAskToken: askToken !== '',
        hasAdminToken: adminToken !== '',
        hasNeonToken: neonToken !== '',
        ...(ok ? {} : { error: `gateway returned status ${response.status}` })
      });
    } catch (error) {
      sendJson(res, 200, {
        ok: false,
        gatewayUrl,
        hasAskToken: askToken !== '',
        hasAdminToken: adminToken !== '',
        hasNeonToken: neonToken !== '',
        error: error?.message || String(error)
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    handleAsk,
    handleAnswer,
    handlePair,
    handleStatus,
    onApprovalChange,
  };
}
