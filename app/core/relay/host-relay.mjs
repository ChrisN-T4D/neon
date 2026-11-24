// Host-side relay for the side Neon instance. Each private UNIX socket is
// bound to one fixed loopback service; clients cannot choose a destination.
// The Writing workbench (8790) is one of them because it accepts the assistants' document delegation only from a loopback caller: through this
// relay the Neon container is one (it connects to the workbench from this machine's own loopback), and nothing else on the network is.
import { createServer, connect } from 'node:net';
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The fixed destinations (each is a service on this machine's own loopback): the existing Job Board, the lab registry and the Writing workbench.
export const RELAY_TARGETS = Object.freeze({ board: 8952, registry: 8953, workbench: 8790 });

export async function startRelay({ dir, targets, mode = 0o600 }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw new Error('relay directory must be private and owned by the relay user');
  const servers = [];
  try {
    for (const [name, port] of Object.entries(targets)) {
      if (!/^[a-z][a-z0-9-]*$/.test(name) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid relay target');
      const path = join(dir, name + '.sock');
      // Never unlink an existing path: a running relay or an unexpected file
      // must be investigated rather than silently replaced.
      try { lstatSync(path); throw new Error('relay path already exists: ' + path); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      const server = createServer((client) => {
        const target = connect({ host: '127.0.0.1', port });
        client.on('error', () => target.destroy());
        target.on('error', () => client.destroy());
        client.pipe(target); target.pipe(client);
      });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
      servers.push(server);
      chmodSync(path, mode);
    }
    return servers;
  } catch (e) {
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.env.NEON_RELAY_DIR || '/run/user/1000/neon-relay';
  startRelay({ dir, targets: { ...RELAY_TARGETS } })
    .then((servers) => {
      const stop = () => { for (const server of servers) server.close(); };
      process.once('SIGTERM', stop); process.once('SIGINT', stop);
      console.log('Neon relay listening on private sockets');
    })
    .catch((e) => { console.error('Neon relay failed:', e.message); process.exitCode = 1; });
}
