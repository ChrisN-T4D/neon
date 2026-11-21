import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createOpenCodeHttpFetch } from '../src/services/opencode-http-transport.js';

type Failure = {
  code: string;
  phase: string;
  elapsedMs: number;
  operation: string;
  endpoint: string;
};

async function fixture(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  return {
    server,
    base,
    async close() {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    },
  };
}

function checkSafeReport(report: Failure, base: string) {
  assert.deepEqual(Object.keys(report).sort(), ['code', 'phase', 'elapsedMs', 'operation', 'endpoint'].sort());
  assert.equal(report.endpoint, base);
  assert.ok(Number.isFinite(report.elapsedMs) && report.elapsedMs >= 0);
}

test('delayed prompt completes within its explicit budget and preserves request/JSON response', async () => {
  let received = '';
  const f = await fixture(async (req, res) => {
    for await (const chunk of req) received += String(chunk);
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-synthetic-response': 'yes' });
      res.end(JSON.stringify({ ok: true }));
    }, 120);
  });
  const reports: Failure[] = [];
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 1000, controlTimeoutMs: 25, onFailure: report => reports.push(report) });
    const response = await fetcher(f.base + '/session/synthetic/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parts: [{ type: 'text', text: 'synthetic request' }] }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-synthetic-response'), 'yes');
    assert.deepEqual(await response.json(), { ok: true });
    assert.match(received, /synthetic request/);
    assert.deepEqual(reports, []);
  } finally { await f.close(); }
});

test('prompt deadline reports a header timeout rather than claiming the server is down', async () => {
  const f = await fixture((_req, _res) => { /* hold response until the request budget expires */ });
  const reports: Failure[] = [];
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 40, onFailure: report => reports.push(report) });
    await assert.rejects(fetcher(f.base + '/session/synthetic/message', { method: 'POST', body: '{}' }));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].code, 'REQUEST_TIMEOUT');
    assert.equal(reports[0].phase, 'headers');
    assert.equal(reports[0].operation, 'prompt');
    checkSafeReport(reports[0], f.base);
    assert.ok(reports[0].elapsedMs < 1000);
  } finally { await f.close(); }
});

test('connection refusal preserves its distinct cause code', async () => {
  const f = await fixture((_req, res) => res.end('unused'));
  await f.close();
  const reports: Failure[] = [];
  const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 1000, onFailure: report => reports.push(report) });
  await assert.rejects(fetcher(f.base + '/session'));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].code, 'ECONNREFUSED');
  assert.notEqual(reports[0].code, 'REQUEST_TIMEOUT');
  checkSafeReport(reports[0], f.base);
});

test('caller cancellation stops the request promptly and records cancellation separately', async () => {
  const f = await fixture((_req, _res) => {});
  const reports: Failure[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30);
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 1000, onFailure: report => reports.push(report) });
    await assert.rejects(fetcher(new Request(f.base + '/session/synthetic/message', {
      method: 'POST', body: '{}', signal: controller.signal,
    })));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].code, 'ABORTED');
    assert.ok(reports[0].elapsedMs < 500);
    checkSafeReport(reports[0], f.base);
  } finally { clearTimeout(timer); await f.close(); }
});

test('streamed event data remains readable across separate server writes', async () => {
  const f = await fixture((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"step":1}\n\n');
    setTimeout(() => res.end('data: {"step":2}\n\n'), 35);
  });
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 1000 });
    const response = await fetcher(f.base + '/event');
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    assert.ok(response.body);
    assert.equal(await response.text(), 'data: {"step":1}\n\ndata: {"step":2}\n\n');
  } finally { await f.close(); }
});

test('a stalled body respects the same request budget and records body phase', async () => {
  const f = await fixture((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"partial":true}\n\n');
  });
  const reports: Failure[] = [];
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 70, onFailure: report => reports.push(report) });
    const response = await fetcher(f.base + '/event');
    await assert.rejects(response.text());
    assert.equal(reports.length, 1);
    assert.equal(reports[0].code, 'REQUEST_TIMEOUT');
    assert.equal(reports[0].phase, 'body');
    assert.equal(reports[0].operation, 'events');
    checkSafeReport(reports[0], f.base);
  } finally { await f.close(); }
});

test('cross-origin requests are rejected before either server receives data', async () => {
  let permittedHits = 0, otherHits = 0;
  const permitted = await fixture((_req, res) => { permittedHits++; res.end('permitted'); });
  const other = await fixture((_req, res) => { otherHits++; res.end('other'); });
  try {
    const fetcher = createOpenCodeHttpFetch(permitted.base, { timeoutMs: 1000 });
    await assert.rejects(fetcher(other.base + '/session/synthetic/message', { method: 'POST', body: 'must not be sent' }));
    assert.equal(permittedHits, 0);
    assert.equal(otherHits, 0);
  } finally { await permitted.close(); await other.close(); }
});

test('failure metadata excludes prompt content, authorization, query data and session identifiers', async () => {
  const f = await fixture((_req, _res) => {});
  const reports: Failure[] = [];
  const marker = 'synthetic-private-request-marker';
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 35, onFailure: report => reports.push(report) });
    await assert.rejects(fetcher(f.base + '/session/private-session-marker/message?private-query-marker=yes', {
      method: 'POST',
      headers: { authorization: 'Bearer synthetic-auth-marker' },
      body: JSON.stringify({ text: marker }),
    }));
    assert.equal(reports.length, 1);
    checkSafeReport(reports[0], f.base);
    const text = JSON.stringify(reports[0]);
    for (const privateValue of [marker, 'synthetic-auth-marker', 'private-session-marker', 'private-query-marker', 'authorization']) {
      assert.ok(!text.includes(privateValue), privateValue + ' was exposed in transport metadata');
    }
  } finally { await f.close(); }
});

test('control requests have their shorter configured deadline without shortening prompt requests', async () => {
  const f = await fixture((_req, res) => setTimeout(() => res.end('{}'), 100));
  const reports: Failure[] = [];
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 1000, controlTimeoutMs: 30, onFailure: report => reports.push(report) });
    await assert.rejects(fetcher(f.base + '/session'));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].code, 'REQUEST_TIMEOUT');
    assert.equal(reports[0].operation, 'control');
    const response = await fetcher(f.base + '/session/synthetic/message', { method: 'POST', body: '{}' });
    assert.equal(await response.text(), '{}');
    assert.equal(reports.length, 1);
  } finally { await f.close(); }
});


async function eventually(predicate: () => boolean, message: string) {
  const deadline = Date.now() + 1000;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), message);
}

test('an early completed response cancels an unfinished streaming upload and releases its socket', async () => {
  let uploadCanceled = false, connectionClosed = false;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(encoder.encode('synthetic first upload chunk')); },
    pull() { return new Promise<void>(() => {}); },
    cancel() { uploadCanceled = true; },
  });
  const f = await fixture((req, res) => {
    req.on('error', () => {});
    req.socket.once('close', () => { connectionClosed = true; });
    req.once('data', () => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('early response');
    });
  });
  const reports: Failure[] = [];
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 1500, onFailure: report => reports.push(report) });
    const request = new Request(f.base + '/session/synthetic/message', {
      method: 'POST', body, duplex: 'half',
    } as RequestInit);
    const response = await fetcher(request);
    assert.equal(await response.text(), 'early response');
    await eventually(() => uploadCanceled, 'the source upload must be canceled after an early response');
    await eventually(() => connectionClosed, 'an unfinished outgoing request must not retain its connection');
    assert.deepEqual(reports, [], 'normal early-response cleanup must not create a failure event');
  } finally { await f.close(); }
});

test('canceling the Response body reports ABORTED once and closes the server connection', async () => {
  let connectionClosed = false;
  const f = await fixture((req, res) => {
    req.on('error', () => {});
    req.socket.once('close', () => { connectionClosed = true; });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"synthetic":"pending"}\n\n');
  });
  const reports: Failure[] = [];
  try {
    const fetcher = createOpenCodeHttpFetch(f.base, { timeoutMs: 1500, onFailure: report => reports.push(report) });
    const response = await fetcher(f.base + '/event');
    assert.ok(response.body);
    await response.body.cancel('synthetic caller cancellation');
    await eventually(() => connectionClosed, 'canceling a Response body must close its connection');
    assert.equal(reports.length, 1);
    assert.equal(reports[0].code, 'ABORTED');
    assert.equal(reports[0].phase, 'body');
    assert.equal(reports[0].operation, 'events');
    checkSafeReport(reports[0], f.base);
    assert.ok(!JSON.stringify(reports[0]).includes('synthetic caller cancellation'));
  } finally { await f.close(); }
});
