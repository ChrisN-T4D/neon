// Container-side counterpart to host-relay: loopback listeners only, each
// forwarding to its corresponding fixed UNIX socket.
import { createServer, connect } from 'node:net';
import { join } from 'node:path';

// The container's loopback ports, one per host destination of the same name (see host-relay.mjs RELAY_TARGETS).
export const CONTAINER_PORTS = Object.freeze({ board: 18952, registry: 18953, workbench: 18790 });

export async function startContainerRelay({ dir, targets }) {
  const servers = [];
  try {
    for (const [name, port] of Object.entries(targets)) {
      if (!/^[a-z][a-z0-9-]*$/.test(name) || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid relay target');
      const path = join(dir, name + '.sock');
      const server = createServer((client) => {
        const target = connect(path);
        client.on('error', () => target.destroy());
        target.on('error', () => client.destroy());
        client.pipe(target); target.pipe(client);
      });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
      servers.push(server);
    }
    return servers;
  } catch (e) {
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
    throw e;
  }
}
