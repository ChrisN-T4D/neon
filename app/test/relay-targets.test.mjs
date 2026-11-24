// The relay's fixed destinations. The Writing workbench is one of them because it accepts the assistants' document delegation only from a loopback caller
// (src/neon-bridge.mjs, neonBridgeClass): through the relay the Neon container connects to it from the workbench machine's own loopback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RELAY_TARGETS } from '../core/relay/host-relay.mjs';
import { CONTAINER_PORTS } from '../core/relay/container-relay.mjs';

test('every host destination has a container port of the same name, and only those', () => {
  assert.deepEqual(Object.keys(CONTAINER_PORTS).sort(), Object.keys(RELAY_TARGETS).sort());
  assert.deepEqual(Object.keys(RELAY_TARGETS).sort(), ['board', 'registry', 'workbench']);
});
test('destinations are fixed numbers on the host and distinct, unprivileged ports in the container', () => {
  assert.deepEqual({ ...RELAY_TARGETS }, { board: 8952, registry: 8953, workbench: 8790 });
  const ports = Object.values(CONTAINER_PORTS); assert.equal(new Set(ports).size, ports.length);
  for (const p of ports) assert.ok(Number.isInteger(p) && p >= 1024 && p < 65536, String(p));
  for (const [name, p] of Object.entries(CONTAINER_PORTS)) assert.ok(!Object.values(RELAY_TARGETS).includes(p), `${name}'s container port is not also a host destination`);
  assert.throws(() => { RELAY_TARGETS.shell = 22; }, TypeError, 'the table cannot be extended at run time');
  assert.equal(Object.isFrozen(RELAY_TARGETS) && Object.isFrozen(CONTAINER_PORTS), true);
});
