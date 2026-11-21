import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

export interface OpenCodeTransportFailure {
  code: string;
  phase: 'connect' | 'headers' | 'body';
  elapsedMs: number;
  operation: 'prompt' | 'events' | 'control';
  endpoint: string;
}
export interface OpenCodeHttpOptions {
  timeoutMs: number;
  controlTimeoutMs?: number;
  onFailure?: (failure: OpenCodeTransportFailure) => void;
}
const SAFE_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'ABORT_ERR',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);
export function safeOpenCodeErrorCode(error: unknown): string {
  let current = error;
  for (let depth = 0; current && typeof current === 'object' && depth < 4; depth++) {
    const item = current as { code?: unknown; cause?: unknown };
    if (typeof item.code === 'string' && SAFE_CODES.has(item.code)) return item.code === 'ABORT_ERR' ? 'ABORTED' : item.code;
    current = item.cause;
  }
  return 'HTTP_ERROR';
}
export class OpenCodeTransportError extends Error {
  readonly code: string;
  constructor(readonly report: OpenCodeTransportFailure, cause?: unknown) {
    super('OpenCode HTTP request failed: ' + report.code + ' during ' + report.phase + ' after ' + report.elapsedMs + ' ms.', { cause });
    this.name = 'OpenCodeTransportError';
    this.code = report.code;
  }
}
function operationFor(url: URL): OpenCodeTransportFailure['operation'] {
  if (/\/session\/[^/]+\/(?:message|prompt_async)\/?$/.test(url.pathname)) return 'prompt';
  if (/\/(?:global\/)?event\/?$/.test(url.pathname)) return 'events';
  return 'control';
}

/**
 * Request/Response-compatible transport for the local OpenCode SDK. Node's
 * native fetch has independent header/body deadlines; assigning Request.timeout
 * does not configure them. Node http(s) here uses one explicit request budget,
 * including the response body, and never retries or follows redirects.
 */
export function createOpenCodeHttpFetch(baseUrl: string, options: OpenCodeHttpOptions): typeof fetch {
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password)
    throw new Error('OpenCode base URL must be HTTP(S) without credentials');
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1 ||
      (options.controlTimeoutMs !== undefined && (!Number.isFinite(options.controlTimeoutMs) || options.controlTimeoutMs < 1)))
    throw new Error('OpenCode request budgets must be positive milliseconds');

  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    // Credentials, prompts and headers must never be forwarded to a new origin.
    if (url.origin !== base.origin) throw new Error('OpenCode HTTP request is outside its configured origin');
    const operation = operationFor(url);
    const budget = operation === 'control'
      ? Math.min(options.timeoutMs, options.controlTimeoutMs ?? 30_000) : options.timeoutMs;
    const started = Date.now();
    let phase: OpenCodeTransportFailure['phase'] = 'connect';

    return new Promise<Response>((resolve, reject) => {
      let outgoing: http.ClientRequest | undefined;
      let incoming: http.IncomingMessage | undefined;
      let producer: Readable | undefined;
      let resolved = false;
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        timer = undefined;
        request.signal.removeEventListener('abort', aborted);
      };
      const fail = (cause?: unknown, forcedCode?: string) => {
        if (finished) return;
        finished = true;
        const report: OpenCodeTransportFailure = {
          code: forcedCode ?? safeOpenCodeErrorCode(cause),
          phase, elapsedMs: Math.max(0, Date.now() - started), operation, endpoint: base.origin,
        };
        cleanup();
        // The callback gets operational metadata only. Never error text, paths,
        // request/response bodies, headers, query strings or session identifiers.
        try { options.onFailure?.(report); } catch { /* telemetry cannot break cleanup */ }
        const error = new OpenCodeTransportError(report, cause);
        producer?.destroy();
        incoming?.destroy(error);
        outgoing?.destroy(error);
        if (!resolved) reject(error);
      };
      const aborted = () => fail(undefined, 'ABORTED');
      if (request.signal.aborted) { aborted(); return; }
      request.signal.addEventListener('abort', aborted, { once: true });
      timer = setTimeout(() => fail(undefined, 'REQUEST_TIMEOUT'), budget);
      timer.unref?.();

      try {
        const transport = url.protocol === 'https:' ? https : http;
        outgoing = transport.request(url, {
          method: request.method,
          headers: Object.fromEntries(request.headers.entries()),
          agent: false,
        }, response => {
          incoming = response;
          phase = 'body';
          response.on('error', error => fail(error));
          response.on('end', () => {
            if (finished) return;
            finished = true; cleanup();
            // A peer may answer before it consumes the upload. Do not leave a
            // producer running after the response has cleared its deadline.
            producer?.destroy();
            if (outgoing && !outgoing.writableFinished) outgoing.destroy();
          });
          response.on('close', () => {
            if (!finished && !response.complete) fail(undefined, 'ECONNRESET');
          });
          const headers = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) for (const entry of value) headers.append(key, entry);
            else if (value !== undefined) headers.set(key, value);
          }
          const status = response.statusCode ?? 502;
          const bodyless = request.method === 'HEAD' || [204, 205, 304].includes(status);
          try {
            let body: ReadableStream<Uint8Array> | null = null;
            if (!bodyless) {
              const reader = (Readable.toWeb(response) as ReadableStream<Uint8Array>).getReader();
              body = new ReadableStream<Uint8Array>({
                async pull(controller) {
                  try {
                    const chunk = await reader.read();
                    if (chunk.done) controller.close(); else controller.enqueue(chunk.value);
                  } catch (error) { controller.error(error); }
                },
                async cancel(reason) {
                  fail(undefined, 'ABORTED');
                  try { await reader.cancel(reason); } catch { /* socket is already stopped */ }
                },
              });
            }
            const result = new Response(body, { status, statusText: response.statusMessage, headers });
            resolved = true; resolve(result);
            if (bodyless) response.resume();
          } catch (error) { fail(error); }
        });
        outgoing.on('socket', socket => {
          if (!socket.connecting) phase = 'headers';
          else socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => { phase = 'headers'; });
        });
        outgoing.on('error', error => fail(error));
        if (request.body) {
          producer = Readable.fromWeb(request.body as never);
          producer.on('error', error => fail(error));
          producer.pipe(outgoing);
        } else outgoing.end();
      } catch (error) { fail(error); }
    });
  }) as typeof fetch;
}
