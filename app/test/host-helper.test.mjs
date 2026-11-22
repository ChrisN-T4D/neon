import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { connect, createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngineControl } from '../core/engines/control.mjs';
import { ACTIONS, createHostHelper, validateHelperRequest } from '../core/engines/host-helper.mjs';

test('host helper accepts only the fixed action enum and no arguments', () => {
  for (const action of Object.keys(ACTIONS)) assert.deepEqual(validateHelperRequest({ action }), { action });
});

test('host helper rejects unknown actions, arguments, malformed input, and prototype-shaped objects', () => {
  const bad = [null, [], 'status', {}, { action: 'docker' }, { action: 'status', args: [] }, { action: 'status', path: 'compose.yaml' }, { __proto__: { action: 'status' } }];
  for (const value of bad) assert.throws(() => validateHelperRequest(value));
  assert.throws(() => validateHelperRequest(Object.assign(Object.create(null), { action: 'status' })));
});

function fakeChild(delay = 0) {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  setTimeout(() => child.emit('close', 0), delay).unref(); return child;
}

test('the real UNIX socket helper reply survives a client half-close', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-helper-')), socketPath = join(dir, 'compose.sock');
  const server = createHostHelper({ socketPath, run: () => fakeChild(300) });
  try {
    await server.listen();
    const control = createEngineControl({ home: dir, helperSocket: socketPath, helperTimeouts: { status: 1000 } });
    assert.deepEqual(await control.helper({ action: 'status' }), { ok: true, code: 0, output: '' });
  } finally { server.server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a stale socket is replaced, but a live helper keeps its socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-helper-stale-')), socketPath = join(dir, 'compose.sock');
  const stale = spawn(process.execPath, ['-e', "const {createServer}=require('node:net');createServer().listen(process.argv[1],()=>process.stdout.write('ready\\n'))", socketPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  await once(stale.stdout, 'data');
  stale.kill('SIGKILL');
  await once(stale, 'exit');
  const helper = createHostHelper({ socketPath });
  try {
    await helper.listen();
    const second = createHostHelper({ socketPath });
    await assert.rejects(second.listen(), /already in use/);
    assert.equal(helper.server.listening, true);
  } finally {
    await new Promise((resolve) => helper.server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('helper timeout resolves with a useful error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-helper-timeout-')), socketPath = join(dir, 'compose.sock');
  const server = createServer(() => {});
  try {
    await new Promise((resolve) => server.listen(socketPath, resolve));
    const control = createEngineControl({ home: dir, helperSocket: socketPath, helperTimeouts: { status: 20 } });
    assert.deepEqual(await control.helper({ action: 'status' }), { ok: false, error: 'host helper timed out' });
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a client that breaks while compose is running does not crash the helper', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-helper-broken-')), socketPath = join(dir, 'compose.sock');
  const server = createHostHelper({ socketPath, run: () => fakeChild(30) });
  try {
    await server.listen();
    await new Promise((resolve, reject) => { const client = connect(socketPath, () => { client.end('{"action":"status"}\n'); setTimeout(resolve, 60); }); client.on('error', reject); });
    assert.equal(server.server.listening, true);
  } finally { server.server.close(); rmSync(dir, { recursive: true, force: true }); }
});
