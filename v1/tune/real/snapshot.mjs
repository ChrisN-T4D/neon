// Copies what the chat page's tool servers advertise (listing only) and Railway's public schema into data/.
// Headers and tokens are used in memory and never written or printed. No tool that acts on anything is called.
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { getIntrospectionQuery } from 'graphql';
import { McpResolver } from '../../src/mcp/resolver.mjs';
import { TokenStore } from '../../src/tokens/store.mjs';
import { createOpsMcpHandler } from '../../src/mcp/ops-server.mjs';
import { createCoreMcpHandler } from '../../src/mcp/core-server.mjs';

const configDir = new URL('../../config/', import.meta.url).pathname.replace(/\/$/, '');
const dataDir = new URL('../../data', import.meta.url).pathname;
const outDir = new URL('./data/', import.meta.url).pathname;
fs.mkdirSync(outDir, { recursive: true });

const INIT = { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'neon-tune', version: '0' } };

async function rpc(url, headers, session, message) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers, ...(session.id ? { 'mcp-session-id': session.id } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    signal: AbortSignal.timeout(30000),
  });
  if (res.headers.get('mcp-session-id')) session.id = res.headers.get('mcp-session-id');
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (message.id === undefined) return null;
  const json = text.trimStart().startsWith('{') ? text : text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).find((l) => l.includes('"id"'));
  const reply = JSON.parse(json);
  if (reply.error) throw new Error(reply.error.message);
  return reply.result;
}

async function openHttp(url, headers = {}) {
  const session = {};
  const init = await rpc(url, headers, session, { id: 1, method: 'initialize', params: INIT });
  await rpc(url, headers, session, { method: 'notifications/initialized' });
  let n = 2;
  return { init, call: (method, params = {}) => rpc(url, headers, session, { id: n++, method, params }), close() {} };
}

async function openStdio({ command, args = [], env = {} }) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', (line) => {
    try { const m = JSON.parse(line); waiting.get(m.id)?.(m); } catch {}
  });
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  let n = 1;
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = n++;
    const timer = setTimeout(() => reject(new Error('timed out')), 30000);
    waiting.set(id, (m) => { clearTimeout(timer); if (m.error) reject(new Error(m.error.message)); else resolve(m.result); });
    send({ id, method, params });
  });
  const init = await call('initialize', INIT);
  send({ method: 'notifications/initialized' });
  return { init, call, close: () => child.kill() };
}

const ops = createOpsMcpHandler({ broker: null, approvals: null });
const core = createCoreMcpHandler({ sessionHub: null, registry: null, localModel: {} });
const builtin = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const handler = url.pathname === '/mcp/ops' ? ops : url.pathname === '/mcp/core' ? core : null;
  if (!handler) { res.writeHead(404); res.end(); return; }
  handler(req, res, url).catch(() => { res.writeHead(500); res.end(); });
});
await new Promise((r) => builtin.listen(0, '127.0.0.1', r));
const serverBaseUrl = `http://127.0.0.1:${builtin.address().port}`;

const resolver = new McpResolver({ configDir, tokenStore: new TokenStore({ dataDir }) });
const resolved = resolver.resolveFor({ page: 'chat', scopeId: 'main', engineTier: 'local', serverBaseUrl });
const raw = JSON.parse(fs.readFileSync(`${configDir}/mcps.json`, 'utf8'));
const rawList = raw.mcps || raw.servers || raw;
const rawById = (id) => (Array.isArray(rawList) ? rawList.find((m) => m.id === id) : rawList[id]);

const servers = {};
let memory = null;
for (const [name, entry] of Object.entries(resolved)) {
  try {
    let url = entry.url;
    if (url && url.includes('/mcp/relay/')) url = rawById(url.split('/mcp/relay/')[1].split('?')[0]).url;
    const client = url ? await openHttp(url, entry.headers || {}) : await openStdio(entry);
    const list = await client.call('tools/list');
    servers[name] = { transport: entry.transport, instructions: client.init.instructions || '', tools: list.tools };
    if (name === 'memory_read') memory = client; else client.close();
    console.log(`${name}: ${list.tools.length} tools${list.nextCursor ? ' (MORE PAGES)' : ''}, instructions ${servers[name].instructions.length} chars, outputSchema on ${list.tools.filter((t) => t.outputSchema).map((t) => t.name).join(' ') || 'none'}`);
  } catch (err) {
    console.log(`${name}: FAILED ${err.message}`);
  }
}
fs.writeFileSync(`${outDir}tool-defs.json`, JSON.stringify({ takenAt: new Date().toISOString(), servers }, null, 2));

if (memory) {
  const probes = {
    query: ['query', { searches: [{ type: 'lex', query: 'example' }], limit: 2, rerank: false }],
    badArgs: ['query', { q: 'example' }],
    missingGet: ['get', { file: 'no/such/note.md' }],
  };
  for (const [label, [tool, args]] of Object.entries(probes)) {
    try {
      const r = await memory.call('tools/call', { name: tool, arguments: args });
      const first = r.content?.[0] || {};
      console.log(`probe ${label}: keys=${Object.keys(r)} isError=${Boolean(r.isError)} types=${(r.content || []).map((c) => c.type)}`);
      console.log(`  text: ${JSON.stringify(String(first.text ?? first.resource?.text ?? '').slice(0, 260))}`);
      if (first.resource) console.log(`  resource keys: ${Object.keys(first.resource)}`);
      if (r.structuredContent) console.log(`  structured keys: ${Object.keys(r.structuredContent)}; first result keys: ${Object.keys(r.structuredContent.results?.[0] || {})}`);
    } catch (err) {
      console.log(`probe ${label}: protocol error ${err.message.slice(0, 200)}`);
    }
  }
  memory.close();
}

const res = await fetch('https://backboard.railway.com/graphql/v2', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: getIntrospectionQuery() }),
  signal: AbortSignal.timeout(60000),
});
const body = await res.json();
if (body.data?.__schema) {
  fs.writeFileSync(`${outDir}railway-schema.json`, JSON.stringify(body.data));
  console.log(`railway schema: ${body.data.__schema.types.length} types`);
} else {
  console.log(`railway schema FAILED: HTTP ${res.status} ${JSON.stringify(body.errors || body).slice(0, 200)}`);
}
builtin.close();
process.exit(0);
