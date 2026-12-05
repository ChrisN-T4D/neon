import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';

const TOK = { ui: { user: 'owner', kind: 'ui' }, tcloud: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, tlocal: { user: 'opencode', kind: 'agent', class: 'local', scope: 'mcp-shell' } };
async function boot() {
  const srv = createSessionServer({ dir: mkdtempSync(join(tmpdir(), 'open-')), tokens: TOK });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const rpc = (tok, method, params, id = 1) => fetch(`${base}/mcp/shell`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params }) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const open = (tok, args) => rpc(tok, 'tools/call', { name: 'open_workspace', arguments: args });
  const events = async () => (await fetch(`${base}/sessions/main/tail`, { headers: { authorization: 'Bearer ui' } }).then((r) => r.json())).events.filter((e) => e.type === 'workspace.open');
  return { base, rpc, open, events, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('the tool is discoverable and speaks enough MCP for the CLIs', async () => {
  const t = await boot();
  assert.equal((await t.rpc('tcloud', 'initialize', { protocolVersion: '2025-03-26' })).body.result.serverInfo.name, 'shell');
  const tools = (await t.rpc('tcloud', 'tools/list')).body.result.tools; assert.deepEqual(tools.map((x) => x.name), ['conversation_history', 'open_workspace', 'show_diagram']); // without asks configured assert.match(tools[0].description, /5-second prompt/);
  assert.equal((await t.rpc('tcloud', 'notifications/initialized', undefined, null)).status, 202);
  t.close();
});



test('bad input is refused with a clear message and publishes nothing', async () => {
  const t = await boot();
  for (const args of [{ workspace: 'banana' }, { workspace: 'write', doc: '../../etc/passwd' }, { workspace: 'write', doc: '/abs/path.docx' }, { workspace: 'code', doc: 'Documents/a.docx' }, { workspace: 'write', card: 'p/c' }, { workspace: 'code', card: 'a b/c' }, { workspace: 'write', doc: 'x'.repeat(500) }]) {
    const r = await t.open('tcloud', args); assert.equal(r.body.result.isError, true, JSON.stringify(args).slice(0, 60));
  }
  assert.equal((await t.events()).length, 0); t.close();
});

test('who may call it: assistants only; a tool-scoped token reaches nothing else', async () => {
  const t = await boot(), h = (tok) => ({ headers: { authorization: `Bearer ${tok}` } });
  assert.equal((await t.rpc('ui', 'tools/list')).status, 403); assert.equal((await t.rpc('nope', 'tools/list')).status, 401);
  for (const path of ['/sessions', '/sessions/main/tail', '/home', '/chat/state']) assert.equal((await fetch(t.base + path, h('tcloud'))).status, 403, `${path} is closed to the tool token`);
  t.close();
});

import { buildChatRunners } from '../core/engines/runners.mjs';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';

test('every assistant has exactly one MCP server, the gateway, with its own tool-scoped token; no upstream credential is inside any CLI', () => {
  const d = mkdtempSync(join(tmpdir(), 'rcfg-')), home = join(d, 'home'); mkdirSync(join(home, '.config/opencode'), { recursive: true });
  writeFileSync(join(home, '.config/opencode/opencode.json'), JSON.stringify({ provider: { x: {} }, mcp: { registry: { type: 'remote', url: 'http://127.0.0.1:1/r', headers: { Authorization: 'Bearer UP-REGISTRY' } }, board: { type: 'remote', url: 'http://127.0.0.1:3/b', headers: { Authorization: 'Bearer UP-BOARD' } } } }));
  const tokens = { claude: 'T-CLAUDE', codex: 'T-CODEX', opencode: 'T-OPENCODE' }, cfgDir = join(d, 'cfg'), dataDir = join(d, 'data'); mkdirSync(cfgDir);
  const r = buildChatRunners({ home, dataDir, cwd: join(dataDir, 'cwd'), cfgDir, shellMcp: { url: 'http://127.0.0.1:8791/mcp/shell', tokens } });
  const claude = JSON.parse(readFileSync(join(cfgDir, 'chat-mcp.json'), 'utf8')).mcpServers, codex = readFileSync(join(dataDir, 'codex-home/config.toml'), 'utf8'), oc = JSON.parse(readFileSync(join(dataDir, 'opencode-home/opencode.json'), 'utf8'));
  assert.deepEqual(Object.keys(claude), ['shell']); assert.equal(claude.shell.headers.Authorization, 'Bearer T-CLAUDE');
  assert.deepEqual([...codex.matchAll(/^\[mcp_servers\.(\w+)\]/gm)].map((m) => m[1]), ['shell']); assert.match(codex, /Bearer T-CODEX/); assert.ok(!/T-CLAUDE|T-OPENCODE/.test(codex));
  // The whole gateway is trusted, never a list of names: a list missed tools and Codex then refused them ("requires approval").
  assert.match(codex, /^\[mcp_servers\.shell\]\n(?:[^\[\n].*\n)*default_tools_approval_mode = "approve"$/m); assert.ok(!/mcp_servers\.shell\.tools\./.test(codex));
  assert.deepEqual(Object.keys(oc.mcp), ['shell']); assert.equal(oc.mcp.shell.headers.Authorization, 'Bearer T-OPENCODE'); assert.equal(oc.tools.bash, false);
  assert.equal(oc.tools.question, false); assert.equal(oc.permission.question, 'deny'); // OpenCode's own question form hangs unseen in Neon: ask_user instead
  assert.ok(![JSON.stringify(claude), codex, JSON.stringify(oc)].some((x) => /UP-REGISTRY|UP-BOARD/.test(x)), 'no upstream credential in any CLI config');
  assert.deepEqual(r.claudeTools, ['mcp__shell']);
  assert.throws(() => buildChatRunners({ home, dataDir, cwd: join(dataDir, 'cwd'), cfgDir }), /gateway/, 'there is no way to build the assistants without the gateway');
});
