import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ScheduleManager } from '../src/schedules/manager.mjs';
import { createRegistryProbe } from '../src/schedules/registry-probe.mjs';

const DEVICES = {
  'some-service': { overall: 'up', probes: [{ probe: 'https', ok: true }] },
  'other-service': { overall: 'down', probes: [{ probe: 'bridge', ok: false }] },
};

async function startRegistry() {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const msg = JSON.parse(raw);
      const id = msg.params.arguments.device;
      const result = DEVICES[id]
        ? { content: [{ type: 'text', text: JSON.stringify({ [id]: DEVICES[id] }) }], isError: false }
        : { content: [{ type: 'text', text: 'unknown device' }], isError: true };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('a device watch on a service that is not a paired computer is answered by the device registry', async () => {
  const registry = await startRegistry();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-watch-'));
  try {
    const schedules = new ScheduleManager({ dataDir, probeDevice: createRegistryProbe({ spec: { url: registry.url } }) });
    const run = async (target) => {
      const { id } = schedules.add({ kind: 'device', target });
      const { lastStatus, lastSnippet } = await schedules.runNow(id);
      return [lastStatus, lastSnippet];
    };
    assert.deepEqual(await run('some-service'), ['ok', 'Up']);
    assert.deepEqual(await run('other-service'), ['failing', 'down (bridge failing)']);
    assert.deepEqual(await run('nothing-by-that-name'), ['failing', 'Not a paired device or in the device registry']);
  } finally {
    registry.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a watch alerts after two misses and again when it is back, and a notice that was not delivered is sent again', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-alert-'));
  const sent = [];
  let up = false;
  let delivered = true;
  const make = () => new ScheduleManager({
    dataDir,
    probeDevice: async () => ({ ok: up, detail: up ? 'Up' : 'down' }),
    notify: async (text, urgency) => { sent.push([urgency, text]); return delivered; },
  });
  try {
    let schedules = make();
    const { id } = schedules.add({ kind: 'device', target: 'some-service', name: 'Some service up' });
    const failing = ['high', 'Some service up is failing: down.'];

    await schedules.runNow(id);
    assert.deepEqual(sent, [], 'one miss is not enough');
    delivered = false;
    await schedules.runNow(id);
    delivered = true;
    await schedules.runNow(id);
    await schedules.runNow(id);
    assert.deepEqual(sent, [failing, failing], 'the lost notice is sent again, then no more');

    schedules = make();
    await schedules.runNow(id);
    assert.equal(sent.length, 2, 'a restart does not repeat it');

    up = true;
    await schedules.runNow(id);
    await schedules.runNow(id);
    assert.deepEqual(sent.slice(2), [['normal', 'Some service up is back (Up).']]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
