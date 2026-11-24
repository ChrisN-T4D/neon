import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import { createSlots, parseQueue } from '../core/engines/slots.mjs';

let clock = 1000;
const now = () => clock;
const advance = (ms) => { clock += ms; };
const BROKER = { baseUrl: 'http://broker.test:9/v1' };
const json = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const down = async () => { throw new Error('ECONNREFUSED'); };

// A fake broker: fns.queue / fns.models answer by URL suffix; calls counts the requests.
function makeBroker(fns) {
  const calls = { queue: 0, models: 0 };
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/queue')) { calls.queue++; return fns.queue(); }
    if (url.endsWith('/v1/models')) { calls.models++; return fns.models(); }
    throw new Error('unexpected url');
  };
  return { fetchImpl, calls };
}

// A fake node hub: reports() is what the slots read, subscribe() is the change feed.
function makeNodes() {
  const reports = [];
  const fns = new Set();
  return {
    reports: () => reports,
    subscribe: (fn) => { fns.add(fn); return () => fns.delete(fn); },
    addReport: (r) => { reports.push(r); for (const fn of fns) fn(); },
    clear: () => { reports.length = 0; for (const fn of fns) fn(); },
    poke: () => { for (const fn of fns) fn(); },
    get size() { return fns.size; },
  };
}
const report = (over = {}) => ({ id: 'pc', hostname: 'pc.local', online: true, at: now(), models: [{ id: 'm1', engine: 'ollama', endpoint: 'Ollama :11434', concurrency: 2, running: 1, loaded: true }], ...over });

describe('parseQueue', () => {
  test('object lanes', () => {
    const p = parseQueue({ lanes: { a: { active: [1], queued: [2, 3], concurrency: 2 } } });
    assert.equal(p.lanes[0].name, 'a');
    assert.equal(p.lanes[0].running, 1);
    assert.equal(p.lanes[0].waiting, 2);
    assert.equal(p.lanes[0].concurrency, 2);
  });
  test('array lanes and plain counts', () => {
    const p = parseQueue({ paused: true, lanes: [{ id: 'x', running: [], waiting: 3 }, { name: 'y', running: 2, waiting: 0 }] });
    assert.equal(p.paused, true);
    assert.deepEqual(p.lanes.map((l) => [l.name, l.running, l.waiting]), [['x', 0, 3], ['y', 2, 0]]);
  });
  test('something that is not a queue', () => {
    assert.equal(parseQueue('x'), null);
    assert.equal(parseQueue({}), null);
    assert.equal(parseQueue(null), null);
  });
  test('vram in the queue document', () => {
    assert.deepEqual(parseQueue({ lanes: {}, vram: { name: 'GPU', used_mib: 10, total_mib: 100 } }).vram, { name: 'GPU', usedMiB: 10, totalMiB: 100 });
    assert.equal(parseQueue({ lanes: {}, vram: { used: 'x' } }).vram, null);
  });
});

describe('local broker slots', () => {
  test('nothing configured: an empty list, not a broken one', async () => {
    const slots = createSlots({ now });
    assert.deepEqual(await slots.refresh(), []);
    assert.deepEqual(slots.list(), []);
    assert.deepEqual(await slots.read(), []);
  });

  test('each lane becomes a slot and a lane with a job is running; a model with no lane is not a slot of its own', async () => {
    const { fetchImpl } = makeBroker({
      queue: json({ paused: false, lanes: { alpha: { active: [{ phase: 'generating' }], queued: [1, 2], concurrency: 2 }, beta: { active: [], queued: [] } } }),
      models: json({ data: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }),
    });
    const slots = createSlots({ broker: BROKER, fetchImpl, now });
    const byId = Object.fromEntries((await slots.refresh()).map((s) => [s.id, s]));
    assert.deepEqual(Object.keys(byId), ['local:alpha', 'local:beta'], 'gamma is a model the broker serves, with no lane: not capacity, so not listed');
    const a = byId['local:alpha'];
    assert.deepEqual([a.state, a.running, a.waiting, a.capacity, a.phase, a.source, a.kind, a.node], ['running', 1, 2, 2, 'generating', 'broker-queue', 'local', null]);
    assert.equal(a.host, 'broker.test');
    assert.equal(new Date(a.checkedAt).getTime(), 1000);
    const b = byId['local:beta'];
    assert.deepEqual([b.state, b.capacity, b.phase], ['idle', 1, 'idle']);
    assert.ok(!byId['local:gamma']);
  });

  test('queueUrl: a job queue on another port is read for the lanes, while the model list still comes from the base URL', async () => {
    // The lab's models are served on one port and its job queue is on another: without queueUrl the models show "no queue information".
    const asked = [];
    const fetchImpl = async (url) => {
      asked.push(url);
      if (url === 'http://broker.test:9002/api/queue') return json({ paused: false, lanes: { alpha: { active: [{ phase: 'generating' }], queued: [1], concurrency: 1 } } })();
      if (url === 'http://broker.test:9/v1/models') return json({ data: [{ id: 'alpha' }, { id: 'gamma' }] })();
      return { ok: false, status: 404, json: async () => ({}) };   // the base URL has no /api/queue of its own
    };
    const slots = createSlots({ broker: { ...BROKER, queueUrl: 'http://broker.test:9002/api/queue' }, fetchImpl, now });
    const byId = Object.fromEntries((await slots.refresh()).map((s) => [s.id, s]));
    assert.deepEqual([byId['local:alpha'].state, byId['local:alpha'].running, byId['local:alpha'].waiting, byId['local:alpha'].source], ['running', 1, 1, 'broker-queue']);
    assert.ok(!byId['local:gamma'], 'a model with no lane is not a slot of its own');
    assert.ok(asked.includes('http://broker.test:9002/api/queue') && !asked.includes('http://broker.test:9/api/queue'), `asked: ${asked.join(', ')}`);
    // and without it the old behaviour is unchanged
    const plain = createSlots({ broker: BROKER, fetchImpl: async (u) => { asked.push(u); return { ok: false, status: 404, json: async () => ({}) }; }, now });
    await plain.refresh(); assert.ok(asked.includes('http://broker.test:9/api/queue'));
  });

  describe('a GPU the broker watches (localModel.gpu)', () => {
    const GPU = { url: 'http://broker.test:9002/api/gpu', name: 'RTX 3060', host: 'gpuhost' };
    const gpuDoc = (over = {}) => ({ gpu: { total_mib: 12288, used_mib: 2920, free_mib: 9124, utilization_percent: 25, temperature_c: 50 }, active_workload: 'none', ...over });
    const world = (state) => async (url) => {
      if (url.endsWith('/api/queue')) return json({ paused: false, lanes: { '4b': { active: [], queued: [], concurrency: 2 } } })();
      if (url.endsWith('/v1/models')) return json({ data: [{ id: '4b' }] })();
      if (url === GPU.url) { if (state.gpu === 'down') throw new Error('ECONNREFUSED'); return json(state.gpu)(); }
      throw new Error('unexpected url ' + url);
    };

    test('one row of its own: the 3060\'s memory, where it lives, and idle with its load', async () => {
      const slots = createSlots({ broker: { ...BROKER, gpu: GPU }, fetchImpl: world({ gpu: gpuDoc() }), now });
      const list = await slots.refresh(); const g = list.find((x) => x.kind === 'gpu');
      assert.ok(g, 'the list has a gpu row'); assert.equal(list.filter((x) => x.kind === 'local').length, 1, 'the model rows are still there');
      assert.deepEqual([g.id, g.label, g.host, g.node, g.state, g.running, g.waiting, g.source], ['gpu:rtx-3060', 'RTX 3060 (gpuhost)', 'gpuhost', null, 'idle', 0, 0, 'broker-gpu']);
      assert.deepEqual(g.vram, { name: 'RTX 3060', usedMiB: 2920, totalMiB: 12288 }); assert.equal(g.phase, 'idle, 25% load, 50 C');
      assert.ok(!list.find((x) => x.kind === 'local').vram, 'the models are not given the 3060\'s memory (they do not run on it)');
    });

    test('a foreground workload on it is "running", named in the phase', async () => {
      const slots = createSlots({ broker: { ...BROKER, gpu: GPU }, fetchImpl: world({ gpu: gpuDoc({ active_workload: 'imagegen' }) }), now });
      const g = (await slots.refresh()).find((x) => x.kind === 'gpu');
      assert.deepEqual([g.state, g.running, g.phase], ['running', 1, 'imagegen']);
    });

    test('when the GPU agent stops answering the row stays, unknown, with what was last seen; it never empties the list', async () => {
      const st = { gpu: gpuDoc() }, slots = createSlots({ broker: { ...BROKER, gpu: GPU }, fetchImpl: world(st), now });
      await slots.refresh(); st.gpu = 'down'; advance(30000);
      const g = (await slots.refresh()).find((x) => x.kind === 'gpu');
      assert.deepEqual([g.state, g.phase, g.vram.usedMiB], ['unknown', 'GPU agent not answering', 2920]);
      const never = createSlots({ broker: { ...BROKER, gpu: GPU }, fetchImpl: world({ gpu: 'down' }), now });
      const n = (await never.refresh()).find((x) => x.kind === 'gpu'); assert.deepEqual([n.state, n.phase, n.vram], ['unknown', 'GPU agent not answering', undefined]);
    });

    test('it does not depend on the queue: a broker with no queue and no model list still shows the GPU, and one with no gpu config has no gpu row', async () => {
      const slots = createSlots({ broker: { ...BROKER, gpu: GPU }, fetchImpl: async (u) => { if (u === GPU.url) return json(gpuDoc())(); throw new Error('down'); }, now });
      assert.ok((await slots.refresh()).some((x) => x.kind === 'gpu'));
      const plain = createSlots({ broker: BROKER, fetchImpl: world({ gpu: gpuDoc() }), now });
      assert.ok(!(await plain.refresh()).some((x) => x.kind === 'gpu'));
    });

    test('a document with no memory figures is not a GPU row\'s data (unknown, not zeros)', async () => {
      const slots = createSlots({ broker: { ...BROKER, gpu: GPU }, fetchImpl: world({ gpu: { active_workload: 'none' } }), now });
      const g = (await slots.refresh()).find((x) => x.kind === 'gpu'); assert.deepEqual([g.state, g.vram], ['unknown', undefined]);
    });
  });

  test('lanes stay when the queue stops answering for a moment, and the models still do not turn into slots', async () => {
    let queueUp = true;
    const { fetchImpl } = makeBroker({ queue: async () => (queueUp ? { ok: true, status: 200, json: async () => ({ lanes: { '27b': { active: [], queued: [], concurrency: 1 } } }) } : { ok: false, status: 503, json: async () => ({}) }), models: json({ data: [{ id: '27b' }, { id: 'deep' }, { id: 'embed' }] }) });
    const slots = createSlots({ broker: BROKER, fetchImpl, now });
    assert.deepEqual((await slots.refresh()).map((s) => s.id), ['local:27b']);
    queueUp = false; advance(30000);
    const after = await slots.refresh();
    assert.deepEqual(after.map((s) => [s.id, s.state]), [['local:27b', 'unknown']], 'the lane that was seen stays, as unknown; deep and embed are still not slots');
  });

  test('a broker with no queue at all still shows its models (nothing else to show)', async () => {
    const { fetchImpl } = makeBroker({ queue: async () => ({ ok: false, status: 404, json: async () => ({}) }), models: json({ data: [{ id: 'deep' }, { id: 'embed' }] }) });
    const list = await createSlots({ broker: BROKER, fetchImpl, now }).refresh();
    assert.deepEqual(list.map((s) => [s.id, s.state]), [['local:deep', 'unknown'], ['local:embed', 'unknown']]);
  });

  test('a slot flips to running while a job runs, and back', async () => {
    let queue = { lanes: { '4b': { active: [], queued: [], concurrency: 2 } } };
    const { fetchImpl } = makeBroker({ queue: async () => ({ ok: true, json: async () => queue }), models: json({ data: [{ id: '4b' }] }) });
    const slots = createSlots({ broker: BROKER, fetchImpl, now });
    assert.equal((await slots.refresh())[0].state, 'idle');
    queue = { lanes: { '4b': { active: [{}, {}], queued: [{}], concurrency: 2 } } };
    const [s] = await slots.refresh();
    assert.deepEqual([s.state, s.running, s.waiting, s.capacity], ['running', 2, 1, 2]);
    queue = { lanes: { '4b': { active: [], queued: [], concurrency: 2 } } };
    assert.equal((await slots.refresh())[0].state, 'idle');
  });

  test('a paused broker says so while idle; vram from the queue reaches every slot', async () => {
    const { fetchImpl } = makeBroker({ queue: json({ paused: true, lanes: { a: {} }, vram: { name: 'GPU', usedMiB: 5, totalMiB: 10 } }), models: down });
    const [s] = await createSlots({ broker: BROKER, fetchImpl, now }).refresh();
    assert.deepEqual([s.state, s.phase, s.vram], ['idle', 'paused', { name: 'GPU', usedMiB: 5, totalMiB: 10 }]);
  });

  test('queue missing (a plain OpenAI server): models are slots with unknown state', async () => {
    const { fetchImpl } = makeBroker({ queue: async () => ({ ok: false, status: 404 }), models: json({ data: [{ id: 'm1' }] }) });
    const [s] = await createSlots({ broker: BROKER, fetchImpl, now }).refresh();
    assert.deepEqual([s.id, s.state, s.source], ['local:m1', 'unknown', 'broker-models']);
  });

  test('only the queue answering still gives its lanes', async () => {
    const { fetchImpl } = makeBroker({ queue: json({ lanes: { solo: { active: [], queued: [] } } }), models: down });
    const list = await createSlots({ broker: BROKER, fetchImpl, now }).refresh();
    assert.equal(list.length, 1);
    assert.deepEqual([list[0].id, list[0].state, list[0].source], ['local:solo', 'idle', 'broker-queue']);
  });

  test('broker down: empty at first, unknown (not gone) once seen, running again when it returns', async () => {
    let fail = true;
    const { fetchImpl } = makeBroker({
      queue: async () => (fail ? down() : { ok: true, json: async () => ({ lanes: { m1: { active: [1], queued: [] } } }) }),
      models: async () => (fail ? down() : { ok: true, json: async () => ({ data: [{ id: 'm1' }] }) }),
    });
    const slots = createSlots({ broker: BROKER, fetchImpl, now });
    assert.deepEqual(await slots.refresh(), []);
    fail = false;
    assert.equal((await slots.refresh())[0].state, 'running');
    fail = true;
    const list = await slots.refresh();
    assert.equal(list.length, 1);
    assert.deepEqual([list[0].id, list[0].state, list[0].phase, list[0].running, list[0].waiting], ['local:m1', 'unknown', 'broker not answering', 0, 0]);
    fail = false;
    assert.equal((await slots.refresh())[0].state, 'running');
  });

  test('garbage from the broker never throws', async () => {
    const { fetchImpl } = makeBroker({ queue: async () => ({ ok: true, json: async () => { throw new Error('not json'); } }), models: json('nope') });
    assert.deepEqual(await createSlots({ broker: BROKER, fetchImpl, now }).refresh(), []);
  });

  test('the broker api key is sent', async () => {
    let seen; const fetchImpl = async (url, o) => { seen = o.headers; throw new Error('x'); };
    await createSlots({ broker: { ...BROKER, apiKey: 'k' }, fetchImpl, now }).refresh();
    assert.equal(seen.authorization, 'Bearer k');
  });

  test('read() probes only when the last probe is older than maxAgeMs', async () => {
    const { fetchImpl, calls } = makeBroker({ queue: json({ lanes: {} }), models: json({ data: [{ id: 'm1' }] }) });
    const slots = createSlots({ broker: BROKER, fetchImpl, now });
    await slots.read({ maxAgeMs: 1000 });
    await slots.read({ maxAgeMs: 1000 });
    assert.equal(calls.queue, 1);
    advance(2000);
    await slots.read({ maxAgeMs: 1000 });
    assert.equal(calls.queue, 2);
  });

  test('refreshes at the same moment share one probe', async () => {
    const { fetchImpl, calls } = makeBroker({ queue: json({ lanes: {} }), models: json({ data: [] }) });
    const slots = createSlots({ broker: BROKER, fetchImpl, now });
    await Promise.all([slots.refresh(), slots.refresh(), slots.read({ maxAgeMs: 0 })]);
    assert.equal(calls.queue, 1);
  });
});

describe('node slots', () => {
  test('a reported model is a slot with its capacity, running count and vram', () => {
    const nodes = makeNodes(), slots = createSlots({ nodes, now });
    nodes.addReport(report({ models: [{ id: 'm1', engine: 'ollama', endpoint: 'Ollama :11434', concurrency: 2, running: 1, loaded: true, vram: { usedMiB: 100, totalMiB: 200, name: 'RTX' } }] }));
    const [s] = slots.list();
    assert.deepEqual([s.id, s.kind, s.node, s.host, s.state, s.running, s.capacity, s.source], ['node:pc:ollama:m1', 'node', 'pc', 'pc.local', 'running', 1, 2, 'node-report']);
    assert.deepEqual(s.vram, { usedMiB: 100, totalMiB: 200, name: 'RTX' });
  });

  test('two engines give two slots; a report that goes away takes its slots with it', () => {
    const nodes = makeNodes(), slots = createSlots({ nodes, now });
    nodes.addReport(report({ models: [
      { id: 'm1', engine: 'ollama', endpoint: 'a', concurrency: 2, running: 1, loaded: true },
      { id: 'm2', engine: 'llamacpp', endpoint: 'b', concurrency: 1, running: 0, loaded: true }] }));
    assert.deepEqual(slots.list().map((s) => [s.id, s.state]), [['node:pc:ollama:m1', 'running'], ['node:pc:llamacpp:m2', 'idle']]);
    nodes.clear();
    assert.deepEqual(slots.list(), []);
  });

  test('a node that disconnects is unknown, not running and not gone', () => {
    const nodes = makeNodes(), slots = createSlots({ nodes, now });
    nodes.addReport(report({ online: false }));
    const [s] = slots.list();
    assert.deepEqual([s.state, s.phase, s.running, s.capacity], ['unknown', 'node offline', 0, 2]);
  });

  test('an online node whose report is too old is unknown', () => {
    const nodes = makeNodes(), slots = createSlots({ nodes, now, staleMs: 60000 });
    nodes.addReport(report({ at: now() - 70000 }));
    assert.deepEqual([slots.list()[0].state, slots.list()[0].phase], ['unknown', 'report stale']);
  });

  test('an empty engine report keeps known identities unavailable, never idle or busy', () => {
    const nodes = makeNodes(), slots = createSlots({ nodes, now });
    nodes.addReport(report({ available: false }));
    const [s] = slots.list();
    assert.deepEqual([s.state, s.phase, s.running, s.waiting], ['unknown', 'engine unavailable', 0, 0]);
  });

  test('an initial empty engine report creates no phantom slot', () => {
    const nodes = makeNodes(), slots = createSlots({ nodes, now });
    nodes.addReport(report({ models: [], available: false }));
    assert.deepEqual(slots.list(), []);
  });

  test('a hub that throws gives an empty list, not an exception', () => {
    const nodes = makeNodes(), slots = createSlots({ nodes, now });
    nodes.addReport(report());
    assert.equal(slots.list().length, 1);
    nodes.reports = () => { throw new Error('boom'); };
    assert.deepEqual(slots.list(), []);
  });

  test('local and node slots are listed together, local first', async () => {
    const { fetchImpl } = makeBroker({ queue: json({ lanes: { alpha: {} } }), models: down });
    const nodes = makeNodes(); nodes.addReport(report());
    const list = await createSlots({ broker: BROKER, fetchImpl, nodes, now }).refresh();
    assert.deepEqual(list.map((s) => s.kind), ['local', 'node']);
  });
});

describe('labels and change feed', () => {
  test('config labels override by slot id or bare model id; the default node label names the node', async () => {
    const { fetchImpl } = makeBroker({ queue: json({ lanes: { alpha: {}, beta: {} } }), models: down });
    const nodes = makeNodes(); nodes.addReport(report({ models: [{ id: 'm1', engine: 'ollama', endpoint: 'a', concurrency: 1, running: 0 }, { id: 'm2', engine: 'ollama', endpoint: 'a', concurrency: 1, running: 0 }] }));
    const labels = () => ({ alpha: 'Fast lane', 'node:pc:ollama:m1': 'PC model' });
    const byId = Object.fromEntries((await createSlots({ broker: BROKER, fetchImpl, nodes, now, labels }).refresh()).map((s) => [s.id, s.label]));
    assert.deepEqual(byId, { 'local:alpha': 'Fast lane', 'local:beta': 'beta', 'node:pc:ollama:m1': 'PC model', 'node:pc:ollama:m2': 'm2 @ pc' });
  });

  test('a labels function that throws falls back to the defaults', async () => {
    const nodes = makeNodes(); nodes.addReport(report());
    assert.equal(createSlots({ nodes, now, labels: () => { throw new Error('x'); } }).list()[0].label, 'm1 @ pc');
  });

  test('a node event reaches onChange once; an unchanged poke does not; stop() unsubscribes', async () => {
    const nodes = makeNodes(); let calls = 0, last = null;
    const slots = createSlots({ nodes, now, intervalMs: 1e9 });
    slots.start();
    slots.onChange((l) => { calls++; last = l; });
    assert.equal(nodes.size, 1);
    nodes.addReport(report());
    assert.equal(calls, 1);
    assert.equal(last[0].id, 'node:pc:ollama:m1');
    nodes.poke();
    assert.equal(calls, 1);
    nodes.reports()[0].online = false; nodes.poke();
    assert.equal(calls, 2);
    assert.equal(last[0].state, 'unknown');
    slots.stop();
    assert.equal(nodes.size, 0);
    nodes.addReport(report({ id: 'pc2' }));
    assert.equal(calls, 2);
  });

  test('a listener that throws does not break the others', async () => {
    const nodes = makeNodes(); let got = 0;
    const slots = createSlots({ nodes, now, intervalMs: 1e9 });
    slots.start(); slots.onChange(() => { throw new Error('bad listener'); }); slots.onChange(() => { got++; });
    nodes.addReport(report());
    assert.equal(got, 1);
    slots.stop();
  });
});
