// Calls to MCP servers over HTTP. A reply is plain JSON or an event stream (the vault search answers that way).
const parseBody = (raw, type) => ((type ?? '').includes('text/event-stream') ? JSON.parse(raw.split('\n').find((l) => l.startsWith('data:')).slice(5)) : JSON.parse(raw));

async function readCall(r, name) {
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const body = typeof r.text === 'function' ? parseBody(await r.text(), r.headers?.get?.('content-type')) : await r.json();
  const res = body.result, text = res?.content?.[0]?.text ?? '';
  if (res?.isError) throw new Error(`${name}: ${text.slice(0, 160)}`);
  return text;
}

// Servers built on the official MCP SDK (the phone gateway) want a session: initialize, note the session id, send
// notifications/initialized, then make the call with that session id.
async function withSession({ url, token, fetchImpl, timeoutMs }, fn) {
  const H = { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const post = (body, extra = {}) => fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { ...H, ...extra }, body: JSON.stringify(body) });
  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'neon-shell', version: '1' } } });
  if (!init.ok) throw new Error(`initialize: HTTP ${init.status}`);
  const sid = init.headers.get('mcp-session-id'); await init.text();
  const ex = sid ? { 'mcp-session-id': sid } : {};
  await (await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, ex)).text();
  return fn((body) => post(body, ex));
}

// Returns the text of the first content item; a tool error becomes a thrown Error.
export async function mcpCall({ url, token, name, args = {}, fetchImpl = fetch, timeoutMs = 8000, session = false }) {
  if (session) return withSession({ url, token, fetchImpl, timeoutMs }, async (post) => readCall(await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }), name));
  const r = await fetchImpl(url, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return readCall(r, name);
}

// tools/list of an MCP server.
export async function mcpTools({ url, token, fetchImpl = fetch, timeoutMs = 6000, session = false }) {
  const list = async (r) => { if (!r.ok) throw new Error(`tools/list: HTTP ${r.status}`); return parseBody(await r.text(), r.headers.get('content-type')).result?.tools ?? []; };
  if (session) return withSession({ url, token, fetchImpl, timeoutMs }, async (post) => list(await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })));
  return list(await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }));
}
