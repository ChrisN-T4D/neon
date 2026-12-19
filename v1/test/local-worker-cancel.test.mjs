import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createCoreMcpHandler } from '../src/mcp/core-server.mjs';

async function fakeBroker() {
  const log = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : null;
      log.push({ method: req.method, url: req.url, body: parsed });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'POST' && req.url === '/api/lease') {
        return res.end(JSON.stringify({ lease: { id: parsed.id } }));
      }
      if (req.method === 'DELETE') {
        return res.end(JSON.stringify({ released: true }));
      }
      return res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { log, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() };
}

const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
};

// Creates a controllable fake opencode runner whose stream stays open until cancelled or finished.
function makeControllableRunner(baseUrl) {
  let cancelled = 0;
  let pushEvent = null;
  let endStream = null;
  let started = null;
  const startedPromise = new Promise((resolve) => { started = resolve; });

  const runner = {
    id: 'opencode',
    baseUrl,
    start({ lease }) {
      const queue = [];
      let waiter = null;
      let ended = false;
      const wake = () => {
        if (waiter) {
          const r = waiter;
          waiter = null;
          r();
        }
      };
      pushEvent = (ev) => {
        if (ended) return;
        queue.push(ev);
        wake();
      };
      endStream = () => {
        if (ended) return;
        ended = true;
        wake();
      };
      started();

      const events = (async function* () {
        while (!ended || queue.length > 0) {
          if (queue.length > 0) {
            yield queue.shift();
          } else {
            await new Promise((r) => { waiter = r; });
          }
        }
      })();

      return {
        events,
        cancel() {
          cancelled += 1;
          lease?.release();
          pushEvent({ type: 'error', message: 'Stopped.' });
          pushEvent({ type: 'done' });
          endStream();
        },
      };
    },
  };

  return {
    runner,
    startedPromise,
    push: (ev) => pushEvent?.(ev),
    end: () => endStream?.(),
    get cancelled() { return cancelled; },
  };
}

test('local_worker cancels OpenCode, releases Strata lease, and stops emitting stream events when MCP caller disconnects', async () => {
  const broker = await fakeBroker();
  const fake = makeControllableRunner(broker.url);
  const mgr = new EventEmitter();
  mgr.activeRun = { engineId: 'agy' };
  const streamEvents = [];
  mgr.on('stream', (ev) => streamEvents.push(ev));

  const handler = createCoreMcpHandler({
    sessionHub: { sessions: new Map([['proj-web-shop', mgr]]) },
    registry: { list: () => [{ id: 'opencode', tier: 'local' }], createRunner: () => fake.runner },
    localModel: { baseUrl: broker.url, label: 'Strata MI50' },
  });

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    void handler(req, res, urlObj);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const ac = new AbortController();
    const fetchPromise = fetch(`http://127.0.0.1:${port}/mcp/core?scope=proj-web-shop&tier=frontier`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'local_worker', arguments: { task: 'Inventory repo', cwd: '/tmp', mode: 'opencode' } },
      }),
      signal: ac.signal,
    }).catch(() => {});

    await fake.startedPromise;
    fake.push({ type: 'thinking_delta', start: true, text: 'Reading files' });
    assert.ok(await until(() => streamEvents.some((e) => e.type === 'thinking_delta')), 'initial thinking emitted');

    // Simulate Antigravity's 3m0s MCP client timeout dropping the HTTP connection.
    const countBeforeAbort = streamEvents.length;
    ac.abort();
    await fetchPromise;

    assert.ok(await until(() => fake.cancelled >= 1), 'OpenCode runner was cancelled on client disconnect');
    assert.ok(
      await until(() => broker.log.some((r) => r.method === 'DELETE' && r.url.startsWith('/api/lease/'))),
      'Strata lease was released on client disconnect'
    );

    // Even if stray events arrive right after abort, nothing leaks onto the session stream.
    fake.push({ type: 'thinking_delta', text: 'stray thought' });
    fake.push({ type: 'tool_use', name: 'read' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(streamEvents.length, countBeforeAbort, 'no stream events emitted after client disconnect');
  } finally {
    server.close();
    broker.close();
  }
});

test('local_worker enforces a server-side timeout, cancels OpenCode, releases lease, and returns partial findings', async () => {
  const broker = await fakeBroker();
  const fake = makeControllableRunner(broker.url);
  const mgr = new EventEmitter();
  mgr.activeRun = { engineId: 'agy' };
  const streamEvents = [];
  mgr.on('stream', (ev) => streamEvents.push(ev));

  const handler = createCoreMcpHandler({
    sessionHub: { sessions: new Map([['proj-web-shop', mgr]]) },
    registry: { list: () => [{ id: 'opencode', tier: 'local' }], createRunner: () => fake.runner },
    localModel: { baseUrl: broker.url, label: 'Strata MI50' },
    localWorkerTimeoutMs: 60,
  });

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    void handler(req, res, urlObj);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const reqPromise = fetch(`http://127.0.0.1:${port}/mcp/core?scope=proj-web-shop&tier=frontier`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'local_worker', arguments: { task: 'Inventory repo', cwd: '/tmp', mode: 'opencode' } },
      }),
    }).then((r) => r.json());

    await fake.startedPromise;
    fake.push({ type: 'tool_use', name: 'read' });
    fake.push({ type: 'text_delta', text: 'Found 3 files so far.' });

    const body = await reqPromise;
    assert.equal(body.result.isError, undefined);
    const out = body.result.content[0].text;
    assert.match(out, /timed out after 1s.*tools: read/);
    assert.match(out, /Found 3 files so far\./);
    assert.doesNotMatch(out, /\[error: Stopped\.\]/);
    assert.equal(fake.cancelled, 1);
    assert.ok(
      await until(() => broker.log.some((r) => r.method === 'DELETE' && r.url.startsWith('/api/lease/'))),
      'Strata lease released on timeout'
    );
  } finally {
    server.close();
    broker.close();
  }
});

test('local_worker stops emitting stream progress if the parent session turn changes', async () => {
  const broker = await fakeBroker();
  const fake = makeControllableRunner(broker.url);
  const mgr = new EventEmitter();
  const parentRun = { engineId: 'agy' };
  mgr.activeRun = parentRun;
  const streamEvents = [];
  mgr.on('stream', (ev) => streamEvents.push(ev));

  const handler = createCoreMcpHandler({
    sessionHub: { sessions: new Map([['proj-web-shop', mgr]]) },
    registry: { list: () => [{ id: 'opencode', tier: 'local' }], createRunner: () => fake.runner },
    localModel: { baseUrl: broker.url, label: 'Strata MI50' },
  });

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    void handler(req, res, urlObj);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    const reqPromise = fetch(`http://127.0.0.1:${port}/mcp/core?scope=proj-web-shop&tier=frontier`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'local_worker', arguments: { task: 'Check files', cwd: '/tmp', mode: 'opencode' } },
      }),
    }).then((r) => r.json());

    await fake.startedPromise;
    fake.push({ type: 'thinking_delta', text: 'first' });
    assert.ok(await until(() => streamEvents.some((e) => e.type === 'thinking_delta')));

    // Parent turn ends; subsequent worker progress must not emit into the session stream.
    mgr.activeRun = null;
    const before = streamEvents.length;
    fake.push({ type: 'thinking_delta', text: 'late' });
    fake.push({ type: 'tool_use', name: 'read' });
    fake.push({ type: 'text_delta', text: 'done' });
    fake.push({ type: 'done' });
    fake.end();

    await reqPromise;
    assert.equal(streamEvents.length, before);
  } finally {
    server.close();
    broker.close();
  }
});
