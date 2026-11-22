import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createLoginController } from '../core/engines/agent.mjs';
import { enginePanelState } from '../core/engines/panel-state.mjs';

function fakeChild() {
  const p = new EventEmitter();
  p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.stdin = { value: '', write(v) { this.value += v; } }; p.pid = undefined;
  p.kill = (signal) => { p.killed = signal; p.emit('close', null, signal); return true; };
  return p;
}
async function all(controller, id) { const out = []; for await (const e of controller.events(id)) out.push(e); return out; }

test('Codex device auth sends its URL and code to the panel and becomes ready', async () => {
  let child;
  const c = createLoginController({ timeoutMs: 1000, unrefTimeout: false, spawnImpl: () => (child = fakeChild()) });
  const { id } = c.start({ engine: 'codex' });
  child.stdout.write('Open https://auth.example.test/device and enter code: ABCD-1234\n');
  child.emit('close', 0, null);
  const events = await all(c, id);
  assert.deepEqual(events, [{ type: 'device', url: 'https://auth.example.test/device', code: 'ABCD-1234' }, { type: 'done', ok: true, code: 0, signal: null }]);
});

test('Codex device auth timeout and cancel kill the child and finish the job', async () => {
  let timed;
  const timeout = createLoginController({ timeoutMs: 5, unrefTimeout: false, spawnImpl: () => (timed = fakeChild()) });
  const t = timeout.start({ engine: 'codex' });
  const tev = await all(timeout, t.id);
  assert.equal(timed.killed, 'SIGTERM'); assert.deepEqual(tev.at(-1), { type: 'done', ok: false, code: 1, signal: 'TIMEOUT' });

  let cancelled;
  const cancel = createLoginController({ timeoutMs: 1000, unrefTimeout: false, spawnImpl: () => (cancelled = fakeChild()) });
  const x = cancel.start({ engine: 'codex' });
  assert.equal(cancel.cancel(x.id), true); assert.equal(cancelled.killed, 'SIGTERM');
  assert.deepEqual(await all(cancel, x.id), [{ type: 'done', ok: false, code: 1, signal: 'CANCELLED' }]);
  assert.equal(cancel.cancel(x.id), false, 'a completed login is not left running');
});

test('OpenCode key is sent to the child but never appears in events or errors', async () => {
  const secret = 'sk-test-never-return-this'; let child; const logs = [];
  const c = createLoginController({ timeoutMs: 1000, unrefTimeout: false, log: (x) => logs.push(x), spawnImpl: () => (child = fakeChild()) });
  const { id } = c.start({ engine: 'opencode', provider: 'openai', key: secret });
  child.stderr.write(`login failed for ${secret}`); child.emit('close', 2, null);
  const events = await all(c, id); const serialized = JSON.stringify({ events, logs });
  assert.equal(child.stdin.value, `openai\n${secret}\n`); assert.doesNotMatch(serialized, new RegExp(secret)); assert.deepEqual(events, [{ type: 'done', ok: false, code: 2, signal: null }]);
});

test('engine panel fixture states include install, sign-out, cloud ready, and local-model ready', () => {
  assert.deepEqual([
    enginePanelState({ installed: false }),
    enginePanelState({ installing: true }),
    enginePanelState({ installed: true, signedIn: false }),
    enginePanelState({ installed: true, signedIn: true }),
    enginePanelState({ localModel: true, ready: true }),
  ], ['not installed', 'installing', 'signed out', 'ready', 'ready (local model)']);
});
