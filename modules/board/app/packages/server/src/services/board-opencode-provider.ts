import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mapOpenCodeEvent,
  type AgentAttachment,
  type AgentEvent,
  type AgentProvider,
  type AgentResult,
  type AgentSession,
  type AgentSessionConfig,
} from '@codewithdan/agent-sdk-core';
import { createOpencodeClient, type Event as OpenCodeEvent } from '@opencode-ai/sdk';
import { createOpenCodeHttpFetch, type OpenCodeTransportFailure } from './opencode-http-transport.js';

export interface BoardOpenCodeProviderOptions {
  model?: string;
  baseUrl?: string;
  hostname?: string;
  port?: number;
  requestTimeoutMs?: number;
  startupTimeoutMs?: number;
  streamSetupTimeoutMs?: number;
}
export interface BoardOpenCodeSessionConfig extends AgentSessionConfig {
  requestTimeoutMs?: number;
}
const MAX_TIMEOUT_MS = 240 * 60_000;
const SAFE_NETWORK_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH',
  'ENOTFOUND', 'EAI_AGAIN', 'ABORT_ERR', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'OPENCODE_REQUEST_TIMEOUT', 'REQUEST_TIMEOUT',
]);
function timeoutMs(value: unknown, fallback = 60 * 60_000): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_TIMEOUT_MS) : fallback;
}
function loopbackBase(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('OpenCode endpoint must be a credential-free loopback HTTP origin');
  return url.origin;
}
function safeNetworkCode(error: unknown): string {
  let current: unknown = error;
  for (let n = 0; n < 5 && current && typeof current === 'object'; n++) {
    const item = current as { code?: unknown; cause?: unknown };
    if (typeof item.code === 'string' && SAFE_NETWORK_CODES.has(item.code)) return item.code;
    current = item.cause;
  }
  return 'OPENCODE_REQUEST_FAILED';
}
function deadlineSignal(): AbortSignal { return AbortSignal.timeout(5000); }
async function boundedWait(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([promise, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}

/**
 * Board-owned integration based on agent-sdk-core's OpenCode provider (MIT).
 * The upstream event mapper is reused, but HTTP and SSE both use our supported
 * task-bounded Node transport rather than the SDK's Request.timeout property.
 */
export class BoardOpenCodeProvider implements AgentProvider {
  readonly name = 'opencode' as const;
  readonly displayName = 'OpenCode';
  readonly model: string;
  private readonly options: BoardOpenCodeProviderOptions;
  private endpoint: string | null = null;
  private server: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private sessions = new Set<AgentSession>();
  private pendingSetups = new Set<AbortController>();
  private stopping: Promise<void> | null = null;

  constructor(options: BoardOpenCodeProviderOptions = {}) {
    this.options = options;
    this.model = options.model || process.env.OPENCODE_MODEL || 'configured default';
  }

  start(): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('OpenCode provider is stopping'));
    if (this.starting) return this.starting;
    if (this.endpoint && (!this.server || this.server.exitCode === null && this.server.signalCode === null))
      return Promise.resolve();
    this.starting = this.startServer().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async startServer(): Promise<void> {
    if (this.options.baseUrl) {
      this.endpoint = loopbackBase(this.options.baseUrl);
      return;
    }
    const hostname = this.options.hostname || '127.0.0.1';
    loopbackBase('http://' + (hostname.includes(':') && !hostname.startsWith('[') ? '[' + hostname + ']' : hostname));
    const port = this.options.port ?? 0;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid OpenCode server port');
    const child = spawn('opencode', ['serve', '--hostname=' + hostname, '--port=' + port], {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    this.server = child;
    try {
      this.endpoint = await new Promise<string>((resolve, reject) => {
        let buffer = '', settled = false;
        const finish = (error?: Error, endpoint?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(error); else resolve(endpoint!);
        };
        const timer = setTimeout(() => finish(new Error('OpenCode server startup timed out')),
          timeoutMs(this.options.startupTimeoutMs, 5000));
        child.stdout?.on('data', chunk => {
          buffer = (buffer + String(chunk)).slice(-8192);
          const found = buffer.match(/opencode server listening on\s+(https?:\/\/[^\s]+)/);
          if (found) {
            try { finish(undefined, loopbackBase(found[1])); }
            catch { finish(new Error('OpenCode announced an invalid local endpoint')); }
          }
        });
        // Drain stderr without publishing process output, which can include configuration details.
        child.stderr?.on('data', () => {});
        child.once('error', () => finish(new Error('OpenCode server could not be started')));
        child.once('exit', (code) => finish(new Error('OpenCode server exited during startup (code ' + String(code) + ')')));
      });
      console.log('[board-opencode-provider] local server ready at ' + this.endpoint);
    } catch (error) {
      await stopServer(child);
      this.server = null;
      this.endpoint = null;
      throw error;
    }
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      if (this.starting) await this.starting.catch(() => {});
      for (const pending of this.pendingSetups) pending.abort();
      const sessions = [...this.sessions];
      this.sessions.clear();
      await Promise.allSettled(sessions.map(async session => {
        await session.abort();
        await session.destroy();
      }));
      if (this.server) await stopServer(this.server);
      this.server = null;
      this.endpoint = null;
    })().finally(() => { this.stopping = null; });
    return this.stopping;
  }

  async createSession(config: BoardOpenCodeSessionConfig): Promise<AgentSession> {
    if (!this.endpoint || this.stopping) throw new Error('OpenCode provider is not started or is stopping');
    const endpoint = this.endpoint;
    const lifetime = new AbortController();
    this.pendingSetups.add(lifetime);
    const requestBudget = timeoutMs(config.requestTimeoutMs,
      timeoutMs(this.options.requestTimeoutMs ?? process.env.AGENT_TIMEOUT_MS));
    let controlFailure: OpenCodeTransportFailure | undefined;
    let promptFailure: OpenCodeTransportFailure | undefined;
    const transport = createOpenCodeHttpFetch(endpoint, {
      timeoutMs: requestBudget,
      onFailure: report => {
        if (report.operation === 'prompt') promptFailure = report;
        else if (report.operation === 'control') controlFailure = report;
      },
    });
    const client = createOpencodeClient({
      baseUrl: endpoint,
      directory: config.workingDirectory,
      fetch: transport,
    });
    const emit = (type: AgentEvent['type'], content: string, metadata?: AgentEvent['metadata']) => {
      config.onEvent({ id: randomUUID(), contextId: config.contextId, type, content, timestamp: Date.now(), ...(metadata ? { metadata } : {}) });
    };
    const failed = (error: unknown, fallback = 'OpenCode request failed', operation: 'prompt' | 'control' = 'control'): AgentResult => {
      const lastFailure = operation === 'prompt' ? promptFailure : controlFailure;
      const code = lastFailure?.code || safeNetworkCode(error);
      const message = lastFailure
        ? 'OpenCode ' + lastFailure.operation + ' failed (' + code + ', ' + lastFailure.phase + ', ' + lastFailure.elapsedMs + ' ms).'
        : fallback + ' (' + code + ').';
      emit('error', message, {
        agentType: 'opencode', error: code,
        ...(lastFailure ? { duration: lastFailure.elapsedMs, transport: { ...lastFailure } } : {}),
      } as AgentEvent['metadata']);
      return { status: 'failed', error: message };
    };
    let sessionId: string;
    try {
      if (config.resumeSessionId) {
        const resumed = await client.session.get({
          path: { id: config.resumeSessionId }, signal: lifetime.signal,
        });
        if (resumed.data) sessionId = resumed.data.id;
        else if (resumed.response.status === 404) {
          const created = await client.session.create({ body: { title: config.contextId }, signal: lifetime.signal });
          if (!created.data) throw new Error('OpenCode did not create a session');
          sessionId = created.data.id;
        } else throw new Error('OpenCode could not resume the session');
      } else {
        const created = await client.session.create({ body: { title: config.contextId }, signal: lifetime.signal });
        if (!created.data) throw new Error('OpenCode did not create a session');
        sessionId = created.data.id;
      }
    } catch (error) {
      if (lifetime.signal.aborted || this.stopping) { this.pendingSetups.delete(lifetime); throw new Error('OpenCode session setup was cancelled'); }
      const result = failed(error, 'OpenCode session setup failed');
      lifetime.abort();
      this.pendingSetups.delete(lifetime);
      throw new Error(result.error);
    }

    let destroyed = false, destroyPromise: Promise<void> | null = null;
    let busy = false, firstPrompt = true;
    const seenParts = new Set<string>();
    const emittedText = new Map<string, string>();
    const reconcileText = (id: string | undefined, text: string) => {
      const previous = id ? emittedText.get(id) || '' : '';
      if (text === previous) return;
      if (id) emittedText.set(id, text);
      if (text.startsWith(previous)) emit('output', text.slice(previous.length));
      else emit('output', text, { replace: true });
    };
    const streamController = new AbortController();
    let streamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let streamDone: Promise<void> = Promise.resolve();

    // The installed SDK's event.subscribe uses global fetch even when a custom
    // fetch is configured. Read SSE here so it shares the bounded HTTP transport.
    const streamUrl = new URL(endpoint + '/event');
    streamUrl.searchParams.set('directory', config.workingDirectory);
    const streamSetup = new AbortController();
    const streamSetupTimer = setTimeout(() => streamSetup.abort(),
      Math.min(timeoutMs(this.options.streamSetupTimeoutMs, 5000), requestBudget));
    try {
      const response = await transport(streamUrl, { signal: AbortSignal.any([streamController.signal, lifetime.signal, streamSetup.signal]), headers: { accept: 'text/event-stream' } });
      clearTimeout(streamSetupTimer);
      if (!response.ok || !response.body) throw new Error('Progress stream unavailable');
      streamReader = response.body.getReader();
      streamDone = (async () => {
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          while (!destroyed) {
            const chunk = await streamReader!.read();
            if (chunk.done) break;
            buffer = (buffer + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, '\n');
            if (buffer.length > 1024 * 1024) throw new Error('Progress event exceeds size limit');
            let end: number;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
              const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
              if (!data) continue;
              let event: OpenCodeEvent;
              try { event = JSON.parse(data) as OpenCodeEvent; } catch { continue; }
              // A stream idle notification is not an authoritative execute result.
              if (event.type === 'session.idle') continue;
              if (event.type === 'session.error') {
                if (event.properties.sessionID === sessionId)
                  emit('error', 'OpenCode reported a session error.', { error: 'OPENCODE_SESSION_ERROR' });
                continue;
              }
              if (event.type === 'message.part.updated') {
                if (event.properties.part.sessionID !== sessionId) continue;
                const part = event.properties.part;
                seenParts.add(part.id);
                if (part.type === 'text') {
                  const delta = 'delta' in event.properties ? event.properties.delta : undefined;
                  const text = typeof part.text === 'string' ? part.text
                    : (emittedText.get(part.id) || '') + (typeof delta === 'string' ? delta : '');
                  reconcileText(part.id, text);
                  continue;
                }
              }
              mapOpenCodeEvent(sessionId, event, config.contextId, config.onEvent);
            }
          }
        } catch {
          if (!destroyed && !streamController.signal.aborted)
            emit('output', 'OpenCode progress stream ended; the task request is still being awaited.');
        } finally {
          streamReader?.releaseLock();
        }
      })();
    } catch {
      streamController.abort(); // also closes a non-OK response body held by the transport
      emit('output', 'OpenCode progress stream is unavailable; the final task response will still be collected.');
    } finally { clearTimeout(streamSetupTimer); }
    if (lifetime.signal.aborted || this.stopping) {
      lifetime.abort(); streamController.abort();
      this.pendingSetups.delete(lifetime);
      await client.session.delete({ path: { id: sessionId }, signal: deadlineSignal() }).catch(() => {});
      throw new Error('OpenCode session setup was cancelled');
    }
    const configuredModel = this.options.model || process.env.OPENCODE_MODEL;
    let model: { providerID: string; modelID: string } | undefined;
    if (configuredModel) {
      const [providerID, ...parts] = configuredModel.split('/');
      if (providerID && parts.join('/')) model = { providerID, modelID: parts.join('/') };
    }
    const emitFallback = (parts: Array<{ id?: string; type: string; [key: string]: unknown }>) => {
      for (const part of parts) {
        if (part.type === 'text' && typeof part.text === 'string') {
          reconcileText(part.id, part.text);
          continue;
        }
        if (part.id && seenParts.has(part.id)) continue;
        if (part.type === 'reasoning' && typeof part.text === 'string') emit('thinking', part.text);
        else if (part.type === 'tool' && part.sessionID === sessionId) {
          mapOpenCodeEvent(sessionId, { type: 'message.part.updated', properties: { part } } as unknown as OpenCodeEvent, config.contextId, config.onEvent);
        }
        else if (part.type === 'patch' && Array.isArray(part.files)) {
          for (const file of part.files) if (typeof file === 'string') emit('file_write', file, { file });
        }
      }
    };
    const execute = async (prompt: string, attachments?: AgentAttachment[]): Promise<AgentResult> => {
      if (destroyed || lifetime.signal.aborted) return { status: 'failed', error: 'OpenCode session is closed.' };
      if (busy) return { status: 'failed', error: 'OpenCode already has a request in progress; no duplicate prompt was submitted.' };
      if (attachments?.length) return { status: 'failed', error: 'OpenCode attachments are unsupported; no prompt was submitted.' };
      busy = true; promptFailure = undefined;
      try {
        const result = await client.session.prompt({
          path: { id: sessionId }, signal: lifetime.signal,
          body: {
            ...(model ? { model } : {}),
            parts: [{ type: 'text', text: prompt }],
            ...(firstPrompt && config.systemPrompt ? { system: config.systemPrompt } : {}),
          },
        });
        firstPrompt = false;
        if (!result.data) return failed(null, 'OpenCode returned no task result', 'prompt');
        const info = result.data.info;
        if (info && 'error' in info && info.error) {
          emit('error', 'OpenCode reported a model or session error.', { error: 'OPENCODE_MODEL_ERROR' });
          return { status: 'failed', error: 'OpenCode reported a model or session error.' };
        }
        emitFallback(result.data.parts as unknown as Array<{ id?: string; type: string; [key: string]: unknown }>);
        emit('complete', 'OpenCode completed the task.');
        return { status: 'complete' };
      } catch (error) {
        firstPrompt = false;
        if (lifetime.signal.aborted) return { status: 'failed', error: 'OpenCode task was cancelled.' };
        return failed(error, 'OpenCode request failed', 'prompt');
      } finally { busy = false; }
    };
    const sessions = this.sessions;
    const session: AgentSession = {
      get sessionId() { return sessionId; },
      execute,
      async send(message, attachments) {
        const result = await execute(message, attachments);
        if (result.status === 'failed') throw new Error(result.error || 'OpenCode follow-up failed');
      },
      async abort() {
        lifetime.abort();
        streamController.abort();
        await client.session.abort({ path: { id: sessionId }, signal: deadlineSignal() }).catch(() => {});
      },
      destroy() {
        if (destroyPromise) return destroyPromise;
        destroyPromise = (async () => {
          destroyed = true;
          lifetime.abort(); streamController.abort();
          if (busy) await client.session.abort({ path: { id: sessionId }, signal: deadlineSignal() }).catch(() => {});
          await boundedWait(streamDone, 2000);
          sessions.delete(session);
          await client.session.delete({ path: { id: sessionId }, signal: deadlineSignal() }).catch(() => {});
        })();
        return destroyPromise;
      },
    };
    sessions.add(session);
    this.pendingSetups.delete(lifetime);
    return session;
  }
}

async function stopServer(child: ChildProcess): Promise<void> {
  const signal = (name: NodeJS.Signals) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, name);
      else child.kill(name);
    } catch { try { child.kill(name); } catch { /* already exited */ } }
  };
  signal('SIGTERM');
  await boundedWait(
    new Promise<void>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve());
    }),
    2000,
  );
  signal('SIGKILL');
}
