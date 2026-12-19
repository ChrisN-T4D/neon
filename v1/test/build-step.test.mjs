import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createCoreMcpHandler } from '../src/mcp/core-server.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(10);
  }
  return false;
};

// A fake broker for the Strata lease. `busy` makes every lease request answer 429 model_busy at once.
async function fakeBroker({ busy = false } = {}) {
  const log = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      log.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      if (busy && req.method === 'POST' && req.url === '/api/lease') {
        res.writeHead(429, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 'model_busy', active_job: 'chat turn', estimated_wait_seconds: 45 } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'POST' && req.url === '/api/lease') return res.end(JSON.stringify({ lease: { id: JSON.parse(body).id } }));
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { log, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() };
}

// Creates a controllable fake opencode runner whose stream stays open until cancelled or finished.
function makeControllableRunner(baseUrl) {
  let cancelled = 0;
  let pushEvent = null;
  let endStream = null;
  let started = null;
  let startArgs = null;
  const startedPromise = new Promise((resolve) => { started = resolve; });

  const runner = {
    id: 'opencode',
    baseUrl,
    start(args) {
      startArgs = args;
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
          args.lease?.release();
          pushEvent({ type: 'error', message: 'Stopped.' });
          pushEvent({ type: 'done', text: '' });
          endStream();
        },
      };
    },
  };

  return {
    runner,
    startedPromise,
    get startArgs() { return startArgs; },
    push: (ev) => pushEvent?.(ev),
    end: () => endStream?.(),
    get cancelled() { return cancelled; },
  };
}

// A fake runner that replays a fixed event list and ends.
function makeReplayRunner(events, baseUrl) {
  let startArgs = null;
  return {
    runner: {
      id: 'opencode',
      baseUrl,
      start(args) {
        startArgs = args;
        const stream = (async function* () {
          for (const ev of events) {
            await sleep(5);
            yield ev;
          }
        })();
        return { events: stream, cancel() {} };
      },
    },
    get startArgs() { return startArgs; },
  };
}

function makeSetup({ fake, localModel, handlerOpts = {}, mgrExtras = {} }) {
  const mgr = new EventEmitter();
  mgr.project = { id: 'demo', name: 'Demo', path: '/repo/demo', ...(mgrExtras.project || {}) };
  mgr.activeRun = null;
  const streamEvents = [];
  mgr.on('stream', (ev) => streamEvents.push(ev));
  const sessions = new Map([['proj-demo', mgr]]);
  const handler = createCoreMcpHandler({
    sessionHub: { sessions, get: (scope) => sessions.get(scope) || null },
    registry: { list: () => [{ id: 'opencode', tier: 'local' }], createRunner: () => fake.runner },
    localModel: localModel || { baseUrl: 'http://127.0.0.1:1/v1', label: 'Strata MI50' },
    ...handlerOpts,
  });
  const server = http.createServer((req, res) => {
    void handler(req, res, new URL(req.url, 'http://127.0.0.1'));
  });
  return { mgr, streamEvents, sessions, handler, server };
}

async function callMcp(server, method, params, { scope = 'proj-demo', tier = 'frontier' } = {}) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp/core?scope=${scope}&tier=${tier}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return res.json();
}

const startBuild = async (server, step = 'Add a Frame directly setting per project') => {
  const out = await callMcp(server, 'tools/call', { name: 'build_step', arguments: { step } });
  assert.equal(out.error, undefined, `build_step failed: ${JSON.stringify(out)}`);
  const payload = JSON.parse(out.result.content[0].text);
  assert.ok(payload.runId, 'build_step returned a runId');
  return payload;
};

const pollStatus = async (server, runId) => {
  const out = await callMcp(server, 'tools/call', { name: 'build_status', arguments: { runId, waitSeconds: 0 } });
  return out.result.content[0].text;
};

test('delegated builds honor a second local plan assignment and distribute automatic work', async () => {
  const first = makeControllableRunner();
  const second = makeControllableRunner();
  const specs = [
    { id: 'mi50', tier: 'local', driver: 'opencode' },
    { id: 'pc', tier: 'local', driver: 'opencode' },
  ];
  const selected = [];
  let planEngine = 'pc';
  const registry = {
    list: () => specs,
    getSpec: (id) => specs.find((e) => e.id === id),
    createRunner: (id) => { selected.push(id); return id === 'pc' ? second.runner : first.runner; },
  };
  const { server } = makeSetup({ fake: first, handlerOpts: {
    registry, plans: { getCurrent: () => ({ engine: planEngine }) },
  } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const pinned = await startBuild(server);
    assert.equal(pinned.engineId, 'pc');
    await second.startedPromise;
    planEngine = 'auto';
    const routed = await startBuild(server);
    assert.equal(routed.engineId, 'mi50');
    await first.startedPromise;
    assert.deepEqual(selected, ['pc', 'mi50']);
    assert.match(await pollStatus(server, pinned.runId), /engine: pc/);
  } finally {
    first.end();
    second.end();
    server.close();
  }
});

test('build tools are listed for frontier tiers only', async () => {
  const fake = makeReplayRunner([], undefined);
  const { server } = makeSetup({ fake });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const frontier = await callMcp(server, 'tools/list', {});
    const names = frontier.result.tools.map((t) => t.name);
    for (const want of ['build_step', 'build_status', 'build_cancel', 'local_worker']) {
      assert.ok(names.includes(want), `frontier tools include ${want}`);
    }
    const local = await callMcp(server, 'tools/list', {}, { tier: 'local' });
    const localNames = local.result.tools.map((t) => t.name);
    for (const want of ['build_step', 'build_status', 'build_cancel']) {
      assert.ok(!localNames.includes(want), `local tools exclude ${want}`);
    }
  } finally {
    server.close();
  }
});

test('build_step runs detached, collects files/checks/report, and build_status renders them', async () => {
  const fake = makeReplayRunner([
    { type: 'session', threadId: 'oc-1' },
    { type: 'tool_use', id: 't1', name: 'edit', input: { filePath: '/repo/demo/src/frame.mjs' } },
    { type: 'tool_use', id: 't2', name: 'bash', input: { command: 'node --test test/frame.test.mjs' } },
    { type: 'tool_result', id: 't2', isError: true, output: 'Error: expected 200, got 404' },
    { type: 'done', threadId: 'oc-1', text: 'Changed src/frame.mjs; the new test fails with a 404 on /preview/.' },
  ]);
  const { server, streamEvents } = makeSetup({ fake });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const started = await startBuild(server);
    assert.equal(started.status, 'queued');
    assert.ok(started.note.includes('build_status'));

    await fake.startedPromise;
    assert.ok(await until(async () => (await pollStatus(server, started.runId)).includes('done'), 3000), 'build reaches done');

    // Default cwd came from the session's project path.
    assert.equal(fake.startArgs.cwd, '/repo/demo');
    assert.equal(fake.startArgs.nativeTools, true);
    assert.ok(fake.startArgs.systemPrompt.includes('ONE approved plan step'));

    const report = await pollStatus(server, started.runId);
    assert.ok(report.includes('files changed (1)'), `report lists files: ${report}`);
    assert.ok(report.includes('/repo/demo/src/frame.mjs'));
    assert.ok(report.includes('1 tool failure'), 'report counts check failures');
    assert.ok(report.includes('expected 200, got 404'), 'report shows the last failure');
    assert.ok(report.includes('the new test fails with a 404'), 'report includes the local model report');
    assert.ok(report.includes('project_plan'), 'report points at plan check-off');

    // Progress reached the session stream so the owner can watch it.
    assert.ok(await until(() => streamEvents.some((e) => e.type === 'tool_use' && String(e.name).includes('edit')), 1000), 'build progress streamed');

    // build_status without a runId lists the build.
    const list = await callMcp(server, 'tools/call', { name: 'build_status', arguments: {} });
    assert.ok(list.result.content[0].text.includes(started.runId), 'build listed without runId');
  } finally {
    server.close();
  }
});

test('build_cancel stops a running build and the report says so', async () => {
  const fake = makeControllableRunner(undefined);
  const { server } = makeSetup({ fake });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const started = await startBuild(server);
    await fake.startedPromise;
    fake.push({ type: 'tool_use', id: 't1', name: 'read', input: {} });

    const cancelled = await callMcp(server, 'tools/call', { name: 'build_cancel', arguments: { runId: started.runId } });
    assert.ok(cancelled.result.content[0].text.includes('cancelled'));
    assert.ok(await until(() => fake.cancelled >= 1), 'runner cancelled');

    assert.ok(await until(async () => (await pollStatus(server, started.runId)).includes('cancelled'), 2000), 'status becomes cancelled');
    // Cancelling again is a no-op message, not an error.
    const again = await callMcp(server, 'tools/call', { name: 'build_cancel', arguments: { runId: started.runId } });
    assert.ok(again.result.content[0].text.includes('nothing to cancel'));
  } finally {
    server.close();
  }
});

test('build_step times out into a timeout report with partial results', async () => {
  const fake = makeControllableRunner(undefined);
  const { server } = makeSetup({ fake, handlerOpts: { buildStepTimeoutMs: 150 } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const started = await startBuild(server);
    await fake.startedPromise;
    fake.push({ type: 'tool_use', id: 't1', name: 'edit', input: { filePath: '/repo/demo/src/a.mjs' } });
    fake.push({ type: 'text_delta', text: 'Halfway through the change. ' });

    assert.ok(await until(async () => (await pollStatus(server, started.runId)).includes('timeout'), 4000), 'status becomes timeout');
    const report = await pollStatus(server, started.runId);
    assert.ok(report.includes('/repo/demo/src/a.mjs'), 'timeout report keeps files changed so far');
    assert.ok(report.includes('Halfway through'), 'timeout report keeps partial text');
    assert.ok(fake.cancelled >= 1, 'runner cancelled on timeout');
  } finally {
    server.close();
  }
});

test('a busy local model queues the build and the report says queueing is not a failure', async () => {
  const broker = await fakeBroker({ busy: true });
  const fake = makeReplayRunner([], broker.url);
  const { server } = makeSetup({ fake, localModel: { baseUrl: broker.url, label: 'Strata MI50' } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const started = await startBuild(server);
    assert.ok(await until(async () => (await pollStatus(server, started.runId)).includes('failed | busy'), 3000), 'build fails as busy');
    const report = await pollStatus(server, started.runId);
    assert.ok(report.includes('NOT a quality failure'), 'busy report tells the caller not to take over');
    assert.ok(report.includes('do not take over'), 'busy report says do not take over');
    assert.ok(broker.log.some((r) => r.method === 'POST' && r.url === '/api/lease'), 'lease was requested');
    assert.equal(fake.startArgs, null, 'runner never started while the model was busy');
  } finally {
    server.close();
    broker.close();
  }
});

test('build_status refuses runIds from another session', async () => {
  const fake = makeReplayRunner([], undefined);
  const { server } = makeSetup({ fake });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const started = await startBuild(server);
    const out = await callMcp(server, 'tools/call', { name: 'build_status', arguments: { runId: started.runId } }, { scope: 'proj-other' });
    assert.equal(out.error?.code, -32602);
    assert.ok(out.error.message.includes('another session'));
  } finally {
    server.close();
  }
});
