// A stand-in MCP server for tuning: serves the real tool definitions (copied by
// snapshot.mjs) over HTTP and answers calls from a synthetic world. Nothing real runs.
import http from 'node:http';

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const textOf = (result) => (result.content || []).map((c) => c.text ?? c.resource?.text ?? '').join('\n');
const errorResult = (text) => ({ isError: true, content: [{ type: 'text', text }] });

export async function startFakeMcp({ defs, world }) {
  const calls = [];

  async function answer(server, msg) {
    const def = defs.servers[server];
    if (msg.method === 'initialize') {
      return {
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: server, version: '1.0.0' },
        ...(def.instructions ? { instructions: def.instructions } : {}),
      };
    }
    if (msg.method === 'ping') return {};
    if (msg.method === 'tools/list') return { tools: def.tools };
    if (msg.method !== 'tools/call') return undefined;
    const { name, arguments: args = {} } = msg.params || {};
    const tool = def.tools.find((t) => t.name === name);
    let result;
    try {
      result = tool ? await world.call(server, name, args, tool) : errorResult(`Unknown tool: ${name}`);
    } catch (err) {
      result = errorResult(`Tool error: ${err.message}`);
    }
    calls.push({ server, tool: name, args, isError: Boolean(result.isError), text: textOf(result).slice(0, 400) });
    return result;
  }

  const srv = http.createServer(async (req, res) => {
    const server = req.url.split('/').filter(Boolean)[0];
    if (!Object.hasOwn(defs.servers, server)) { res.writeHead(404).end(); return; }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400).end(); return; }
    const replies = [];
    for (const msg of Array.isArray(body) ? body : [body]) {
      if (msg.id === undefined || msg.id === null) continue;
      const result = await answer(server, msg);
      replies.push(result === undefined
        ? { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }
        : { jsonrpc: '2.0', id: msg.id, result });
    }
    if (!replies.length) { res.writeHead(202).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(Array.isArray(body) ? replies : replies[0]));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return {
    calls,
    mcpConfig: Object.fromEntries(Object.keys(defs.servers).map((n) => [n, { transport: 'http', url: `${base}/${n}` }])),
    reset() { calls.length = 0; },
    close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }),
  };
}
