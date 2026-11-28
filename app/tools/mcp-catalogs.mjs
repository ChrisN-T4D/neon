#!/usr/bin/env node
// Build step: write the tool list of each local MCP server the workspace container offers (devices/agents/node/ops/mcp-host.mjs) to
// <dir>/<server>.json. Neon reads these at start (bin/serve.mjs, workspaceMcp): the workspace node dials in only after Neon is up, and
// one installed version's tool list does not change, so the list ships with the image that installed the server.
// A server that will not start or list is left out (Neon then logs that its catalog is unavailable); the build goes on.
//   node app/tools/mcp-catalogs.mjs /opt/neon/mcp-catalogs
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { SERVERS, createMcpClient } from '../devices/agents/node/ops/mcp-host.mjs';

const dir = process.argv[2]; if (!dir) { console.error('usage: mcp-catalogs.mjs <output dir>'); process.exit(2); }
mkdirSync(dir, { recursive: true });
const home = '/tmp/mcp-catalogs-home'; mkdirSync(home, { recursive: true });
let ok = 0;
for (const [server, s] of Object.entries(SERVERS)) {
  const c = createMcpClient({ command: s.command, args: s.args, cwd: home, env: { PATH: `/opt/engines/bin:/usr/local/bin:/usr/bin:/bin`, HOME: home, LANG: 'C.UTF-8', ...s.env, CBM_ALLOWED_ROOT: home }, timeoutMs: 120000, label: server });
  try {
    const { tools = [] } = await c.request('tools/list', {});
    const slim = tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
    writeFileSync(`${dir}/${server}.json`, `${JSON.stringify({ server, tools: slim })}\n`);
    console.log(`mcp-catalogs: ${server}: ${slim.length} tools`); ok++;
  } catch (e) { console.log(`mcp-catalogs: ${server} left out (${e.message})`); }
  finally { c.close(); }
}
rmSync(home, { recursive: true, force: true });
console.log(`mcp-catalogs: ${ok} of ${Object.keys(SERVERS).length} written to ${dir}`);
process.exit(0);
