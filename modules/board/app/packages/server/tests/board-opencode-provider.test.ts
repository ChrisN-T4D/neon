import test from 'node:test';
import assert from 'node:assert/strict';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AgentEvent } from '@codewithdan/agent-sdk-core';
import { BoardOpenCodeProvider } from '../src/services/board-opencode-provider.js';

const id = 'session-fixture';
const textPart = (text: string, partId = 'text-fixture', sessionID = id) => ({ id: partId, sessionID, type: 'text', text });
const result = (text = 'done') => ({ info: { id: 'message-fixture', sessionID: id }, parts: [textPart(text)] });
function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
}
interface Hooks {
  create?: (req: IncomingMessage, res: ServerResponse) => void;
  event?: (res: ServerResponse) => void;
  prompt?: (body: any, res: ServerResponse) => void;
  streamSetupTimeoutMs?: number;
}
async function fixture(hooks: Hooks = {}) {
  const events: ServerResponse[] = [], requests: Array<{ method: string; path: string; directory: string | null; header: string | undefined }> = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => { const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms); timers.add(timer); };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://fixture');
    requests.push({ method: req.method || '', path: url.pathname, directory: url.searchParams.get('directory'), header: req.headers['x-opencode-directory'] as string | undefined });
    if (url.pathname === '/session' && req.method === 'POST') {
      if (hooks.create) hooks.create(req, res); else json(res, { id });
    } else if (url.pathname === '/event') {
      events.push(res);
      if (hooks.event) hooks.event(res);
      else { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': ready\n\n'); }
    } else if (url.pathname === '/session/' + id + '/message') {
      let data = ''; req.setEncoding('utf8'); req.on('data', chunk => { data += chunk; });
      req.on('end', () => {
        if (hooks.prompt) hooks.prompt(JSON.parse(data), res);
        else json(res, result());
      });
    } else if (url.pathname === '/session/' + id + '/abort') json(res, true);
    else if (url.pathname === '/session/' + id && req.method === 'DELETE') json(res, true);
    else json(res, { id });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const provider = new BoardOpenCodeProvider({ baseUrl, model: 'synthetic/test-model', streamSetupTimeoutMs: hooks.streamSetupTimeoutMs });
  const output: AgentEvent[] = [];
  const config = { contextId: 'synthetic-card', workingDirectory: '/synthetic/source with spaces', systemPrompt: 'Synthetic instructions', onEvent: (event: AgentEvent) => output.push(event) };
  await provider.start();
  return {
    provider, output, config, events, requests, later,
    async session(timeout = 2000) { return provider.createSession({ ...config, requestTimeoutMs: timeout }); },
    async close() {
      await provider.stop();
      for (const timer of timers) clearTimeout(timer);
      for (const event of events) event.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
function frame(part: ReturnType<typeof textPart>) {
  return 'data: ' + JSON.stringify({ type: 'message.part.updated', properties: { part } }) + '\r\n\r\n';
}
const prose = (events: AgentEvent[]) => events.filter(event => event.type === 'output').map(event => event.content).join('');

test('provider scopes create, prompt, SSE and cleanup to the explicit working directory', async () => {
  let body: any;
  const f = await fixture({ prompt: (value, res) => { body = value; json(res, result()); } });
  try {
    const session = await f.session();
    assert.equal((await session.execute('Synthetic task')).status, 'complete');
    assert.deepEqual(body.model, { providerID: 'synthetic', modelID: 'test-model' });
    assert.equal(body.system, 'Synthetic instructions');
    await session.destroy(); await session.destroy();
    const stream = f.requests.find(r => r.path === '/event')!;
    assert.equal(stream.directory, f.config.workingDirectory);
    for (const req of f.requests.filter(r => r.method !== 'GET'))
      assert.equal(decodeURIComponent(req.header || ''), f.config.workingDirectory);
    assert.equal(f.requests.filter(r => r.method === 'DELETE').length, 1);
    assert.equal(f.output.filter(e => e.type === 'complete').length, 1);
  } finally { await f.close(); }
});

test('final HTTP text reconciles partial SSE output, even with CRLF split between chunks', async () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  f = await fixture({ prompt: (_body, res) => {
    const value = frame(textPart('partial'));
    const split = value.indexOf('\r') + 1;
    f.events[0].write(value.slice(0, split));
    f.later(() => f.events[0].write(value.slice(split)), 10);
    f.later(() => json(res, result('partial and final')), 40);
  } });
  try {
    const session = await f.session();
    assert.equal((await session.execute('Synthetic task')).status, 'complete');
    assert.equal(prose(f.output), 'partial and final');
    assert.deepEqual(f.output.filter(e => e.type === 'output').map(e => e.content), ['partial', ' and final']);
  } finally { await f.close(); }
});

test('final HTTP parts do not duplicate already streamed full text or expose other sessions', async () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  f = await fixture({ prompt: (_body, res) => {
    f.events[0].write(frame(textPart('foreign-marker', 'foreign', 'other-session')));
    f.events[0].write(frame(textPart('done')));
    f.later(() => json(res, result('done')), 30);
  } });
  try {
    const session = await f.session();
    assert.equal((await session.execute('Synthetic task')).status, 'complete');
    assert.equal(prose(f.output), 'done');
    assert.ok(!JSON.stringify(f.output).includes('foreign-marker'));
  } finally { await f.close(); }
});

test('SSE setup is bounded without imposing its setup deadline on an established stream', async () => {
  const f = await fixture({ event: () => {} });
  try {
    const began = Date.now();
    const session = await f.session(80);
    assert.ok(Date.now() - began < 2000);
    assert.equal((await session.execute('Synthetic task')).status, 'complete');
    assert.match(prose(f.output), /progress stream is unavailable/);
    assert.ok(prose(f.output).endsWith('done'));
  } finally { await f.close(); }
});

test('prompt timeout keeps phase/code/duration and never retries or publishes request content', async () => {
  const f = await fixture({ prompt: () => {} });
  try {
    const session = await f.session(100);
    const response = await session.execute('private-prompt-marker');
    assert.equal(response.status, 'failed');
    const failure = f.output.find(e => e.type === 'error')!;
    const diagnostic = (failure.metadata as any).transport;
    assert.equal(diagnostic.operation, 'prompt');
    assert.equal(diagnostic.code, 'REQUEST_TIMEOUT');
    assert.ok(diagnostic.elapsedMs >= 50);
    assert.ok(['headers', 'body', 'connect'].includes(diagnostic.phase));
    assert.equal(f.requests.filter(r => r.path.endsWith('/message')).length, 1);
    assert.ok(!JSON.stringify(f.output).includes('private-prompt-marker'));
    assert.ok(!failure.content.includes('not running'));
  } finally { await f.close(); }
});

test('busy, unsupported-attachment and closed follow-ups fail without submitting another prompt', async () => {
  let respond: ServerResponse | undefined;
  const f = await fixture({ prompt: (_body, res) => { respond = res; } });
  try {
    const session = await f.session();
    const pending = session.execute('Synthetic task');
    for (let n = 0; n < 100 && !respond; n++) await new Promise(resolve => setTimeout(resolve, 2));
    assert.ok(respond);
    await assert.rejects(() => session.send('duplicate'), /already has a request/);
    json(respond!, result());
    assert.equal((await pending).status, 'complete');
    await assert.rejects(() => session.send('attachment', [{ type: 'file', path: '/synthetic.png' }]), /attachments are unsupported/);
    await session.destroy();
    await assert.rejects(() => session.send('closed'), /closed/);
    assert.equal(f.requests.filter(r => r.path.endsWith('/message')).length, 1);
  } finally { await f.close(); }
});

test('abort cancels the in-flight prompt and sends one server abort request', async () => {
  let started = false;
  const f = await fixture({ prompt: () => { started = true; } });
  try {
    const session = await f.session();
    const pending = session.execute('Synthetic task');
    for (let n = 0; n < 100 && !started; n++) await new Promise(resolve => setTimeout(resolve, 2));
    await session.abort();
    assert.equal((await pending).status, 'failed');
    assert.equal(f.requests.filter(r => r.path.endsWith('/abort')).length, 1);
    assert.equal(f.output.filter(e => e.type === 'complete').length, 0);
  } finally { await f.close(); }
});

test('stop cancels pending session creation instead of leaving an untracked setup', async () => {
  let started = false;
  const f = await fixture({ create: () => { started = true; } });
  try {
    const pending = f.session();
    const rejected = assert.rejects(pending, /setup failed|cancelled/i);
    for (let n = 0; n < 100 && !started; n++) await new Promise(resolve => setTimeout(resolve, 2));
    await f.provider.stop();
    await rejected;
    await assert.rejects(() => f.provider.createSession(f.config), /not started/);
  } finally { await f.close(); }
});

test('model/session errors use fixed diagnostics instead of raw external messages', async () => {
  const f = await fixture({ prompt: (_body, res) => json(res, {
    info: { id: 'message', sessionID: id, error: { name: 'APIError', data: { message: 'sensitive-provider-marker' } } },
    parts: [],
  }) });
  try {
    const session = await f.session();
    assert.equal((await session.execute('Synthetic task')).status, 'failed');
    assert.ok(!JSON.stringify(f.output).includes('sensitive-provider-marker'));
    assert.ok(f.output.some(e => e.type === 'error' && e.metadata?.error === 'OPENCODE_MODEL_ERROR'));
  } finally { await f.close(); }
});


test('the short SSE header deadline is cleared once headers arrive', async () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  f = await fixture({ streamSetupTimeoutMs: 25, prompt: (_body, res) => {
    f.later(() => f.events[0].write(frame(textPart('late stream text'))), 70);
    f.later(() => json(res, result('late stream text and final')), 100);
  } });
  try {
    const session = await f.session(1000);
    assert.equal((await session.execute('Synthetic task')).status, 'complete');
    assert.deepEqual(f.output.filter(e => e.type === 'output').map(e => e.content), ['late stream text', ' and final']);
  } finally { await f.close(); }
});
