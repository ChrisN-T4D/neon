import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createLease, ModelBusyError, brokerRoot, headerSafe } from '../src/engines/strata-lease.mjs';
import { createOpenCodeRunner } from '../src/engines/opencode.mjs';
import { createCoreMcpHandler } from '../src/mcp/core-server.mjs';

const bin = fileURLToPath(new URL('./fixtures/fake-opencode.mjs', import.meta.url));

// A stand-in for the job broker: records what it is asked and answers from `state`.
async function fakeBroker(state = {}) {
  const log = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      log.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      const json = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.method === 'POST' && req.url === '/api/lease') {
        if (state.busy) return json(429, { error: { type: 'model_busy', code: 'model_busy', active_job: 'Dream diary', estimated_wait_seconds: 42 } });
        return json(200, { lease: { id: JSON.parse(body).id } });
      }
      if (req.method === 'POST' && req.url.endsWith('/renew')) return json(state.renew || 200, { lease: {} });
      if (req.method === 'DELETE') return json(200, { released: true });
      if (req.url === '/v1/chat/completions') {
        if (state.busy) return json(429, { error: { type: 'model_busy', code: 'model_busy', lease_holder: 'Neon · OpenCode', estimated_wait_seconds: 120 } });
        return json(200, { choices: [{ message: { content: 'hello from strata' } }] });
      }
      return json(404, {});
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { log, state, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() };
}

const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); }
  return false;
};

test('the broker address is the model address without /v1', () => {
  assert.equal(brokerRoot('http://127.0.0.1:11402/v1'), 'http://127.0.0.1:11402');
  assert.equal(brokerRoot('http://127.0.0.1:11402/v1/'), 'http://127.0.0.1:11402');
});

test('a lease is taken with its own id, kept alive, and given back once', async () => {
  const broker = await fakeBroker();
  try {
    const lease = createLease({ baseUrl: broker.url, holder: 'neon-opencode', job: 'Neon · OpenCode', heartbeatMs: 20 });
    assert.equal(lease.headers['X-Deep-Lease'], lease.id);
    assert.deepEqual(await lease.ready, { leased: true });
    assert.equal(broker.log[0].body.id, lease.id);
    assert.ok(await until(() => broker.log.some((r) => r.url === `/api/lease/${lease.id}/renew`)), 'heartbeat renews the lease');
    lease.release();
    lease.release();
    assert.ok(await until(() => broker.log.some((r) => r.method === 'DELETE')));
    assert.equal(broker.log.filter((r) => r.method === 'DELETE').length, 1);
  } finally { broker.close(); }
});

test('a job label with a middle dot or other non-ASCII goes into the header as plain ASCII, and stays as written in the body', async () => {
  assert.equal(headerSafe('Neon · OpenCode'), 'Neon - OpenCode');
  assert.equal(headerSafe('Café run'), 'Caf- run');
  assert.equal(headerSafe('日本語'), '-');
  assert.equal(headerSafe(undefined), '');
  const broker = await fakeBroker();
  try {
    const lease = createLease({ baseUrl: broker.url, holder: 'neon-opencode', job: 'Neon · OpenCode', heartbeatMs: 20 });
    assert.equal(lease.headers['X-Deep-Job'], 'Neon - OpenCode');
    assert.ok(/^[\x20-\x7e]*$/.test(lease.headers['X-Deep-Job']));
    assert.deepEqual(await lease.ready, { leased: true });
    assert.equal(broker.log[0].body.job, 'Neon · OpenCode');
    lease.release();
  } finally { broker.close(); }
});

test('a busy model rejects the lease with the broker\'s answer', async () => {
  const broker = await fakeBroker({ busy: true });
  try {
    const lease = createLease({ baseUrl: broker.url, holder: 'local_worker', waitSeconds: 0 });
    await assert.rejects(lease.ready, (err) => err instanceof ModelBusyError && err.info.active_job === 'Dream diary' && /Dream diary.*42/.test(err.message));
    assert.equal(broker.log.at(-1).body.wait_seconds, 0);
    lease.release();
    assert.equal(broker.log.some((r) => r.method === 'DELETE'), false, 'nothing was held, nothing to give back');
  } finally { broker.close(); }
});

test('an endpoint that is not the broker, or is down, just means no lease', async () => {
  const plain = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));
  try {
    const lease = createLease({ baseUrl: `http://127.0.0.1:${plain.address().port}/v1`, holder: 'x' });
    assert.deepEqual(await lease.ready, { leased: false });
  } finally { plain.close(); }
  const down = createLease({ baseUrl: 'http://127.0.0.1:1/v1', holder: 'x' });
  assert.deepEqual(await down.ready, { leased: false });
});

test('releasing while still waiting gives the lease straight back if it was granted meanwhile', async () => {
  const broker = await fakeBroker();
  try {
    const lease = createLease({ baseUrl: broker.url, holder: 'x' });
    lease.release();
    await lease.ready;
    assert.equal(broker.log.filter((r) => r.method === 'POST' && r.url === '/api/lease').length <= 1, true);
  } finally { broker.close(); }
});

test('an OpenCode run puts its lease on every model request, and gives it back when the turn ends', async () => {
  const broker = await fakeBroker();
  const dump = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lease-test-')), 'config.json');
  try {
    const handle = createOpenCodeRunner({ id: 'opencode', bin, baseUrl: broker.url, label: 'Strata' }).start({
      prompt: 'Answer this diagnostic.', cwd: '/tmp', env: { FAKE_OC_DUMP_CONFIG: dump },
    });
    const events = [];
    for await (const ev of handle.events) events.push(ev);
    assert.equal(events.at(-1).type, 'done');
    const options = JSON.parse(fs.readFileSync(dump, 'utf8')).provider.local.options;
    assert.match(options.headers['X-Deep-Lease'], /^neon-[0-9a-f]{24}$/);
    assert.equal(options.headers['X-Deep-Job'], 'Neon - Strata');
    const taken = broker.log.find((r) => r.url === '/api/lease');
    assert.equal(taken.body.id, options.headers['X-Deep-Lease']);
    assert.equal(taken.body.wait_seconds, 1800, 'an engine chat waits its turn');
    assert.ok(await until(() => broker.log.some((r) => r.method === 'DELETE' && r.url.endsWith(taken.body.id))), 'lease returned');
  } finally { broker.close(); }
});

test('an engine chat that waits too long ends with a clear message instead of hanging', async () => {
  const broker = await fakeBroker({ busy: true });
  try {
    const handle = createOpenCodeRunner({ id: 'opencode', bin, baseUrl: broker.url }).start({ prompt: 'Answer this diagnostic.', cwd: '/tmp' });
    const events = [];
    for await (const ev of handle.events) events.push(ev);
    assert.match(events.find((e) => e.type === 'error').message, /busy with Dream diary/);
    assert.equal(events.at(-1).type, 'done');
  } finally { broker.close(); }
});

test('a runner with leasing switched off asks the broker for nothing', async () => {
  const broker = await fakeBroker();
  try {
    const handle = createOpenCodeRunner({ id: 'opencode', bin, baseUrl: broker.url, lease: false }).start({ prompt: 'Answer this diagnostic.', cwd: '/tmp' });
    for await (const ev of handle.events) void ev;
    assert.equal(broker.log.length, 0);
  } finally { broker.close(); }
});

// The tool a frontier model calls to hand work to the local model.
async function callLocalWorker(handler, args) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'local_worker', arguments: args } });
  const incoming = Readable.from([Buffer.from(body)]);
  let status; let text = '';
  const res = { writeHead: (s) => { status = s; }, end: (t) => { text = t; } };
  await handler(incoming, res, new URL('http://x/mcp/core?scope=main&tier=frontier'));
  assert.equal(status, 200);
  return JSON.parse(text).result;
}

test('local_worker fast text says busy at once instead of queueing, and sends the no-queue header', async () => {
  const broker = await fakeBroker({ busy: true });
  try {
    const handler = createCoreMcpHandler({ sessionHub: { sessions: new Map() }, registry: { list: () => [{ id: 'opencode', tier: 'local' }] }, localModel: { baseUrl: broker.url, model: 'strata' } });
    const result = await callLocalWorker(handler, { task: 'Summarize this.', mode: 'fast_text' });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /Local worker busy\..*Neon · OpenCode.*Do this task yourself/);
    const sent = broker.log.find((r) => r.url === '/v1/chat/completions');
    assert.equal(sent.headers['x-deep-noqueue'], '1');
  } finally { broker.close(); }
});

test('local_worker fast text still answers when the model is free', async () => {
  const broker = await fakeBroker();
  try {
    const handler = createCoreMcpHandler({ sessionHub: { sessions: new Map() }, registry: { list: () => [{ id: 'opencode', tier: 'local' }] }, localModel: { baseUrl: broker.url, model: 'strata' } });
    const result = await callLocalWorker(handler, { task: 'Summarize this.', mode: 'fast_text' });
    assert.equal(result.content[0].text, 'hello from strata');
  } finally { broker.close(); }
});

test('local_worker agent mode says busy before starting anything, and runs under a lease when free', async () => {
  for (const busy of [true, false]) {
    const broker = await fakeBroker({ busy });
    let started = 0;
    try {
      const runner = createOpenCodeRunner({ id: 'opencode', bin, baseUrl: broker.url });
      const registry = { list: () => [{ id: 'opencode', tier: 'local' }], createRunner: () => ({ ...runner, start: (opts) => { started += 1; return runner.start(opts); } }) };
      const handler = createCoreMcpHandler({ sessionHub: { sessions: new Map() }, registry, localModel: { baseUrl: broker.url } });
      const result = await callLocalWorker(handler, { task: 'Look around.', cwd: '/tmp', mode: 'opencode' });
      if (busy) {
        assert.equal(started, 0, 'no OpenCode server is started for a busy model');
        assert.match(result.content[0].text, /^Local worker busy\./);
      } else {
        assert.equal(started, 1);
        assert.match(result.content[0].text, /local_worker via opencode/);
        const taken = broker.log.find((r) => r.url === '/api/lease');
        assert.equal(taken.body.wait_seconds, 0, 'a delegated run never waits in line');
        assert.equal(taken.body.holder, 'local_worker');
        assert.ok(await until(() => broker.log.some((r) => r.method === 'DELETE')));
      }
    } finally { broker.close(); }
  }
});
