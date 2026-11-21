import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { kindOf } from '../core/gateway/catalog.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';

const TOOLS = [
  { name: 'get_accounts', description: 'List the accounts and balances.\nMore detail.', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { limit: { type: 'number' } } } },
  { name: 'search_transactions', description: 'Search transactions by text.', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
  { name: 'create_transaction', description: 'Create a transaction.', annotations: { readOnlyHint: false }, inputSchema: { type: 'object', properties: { amount: { type: 'number' } } } },
  { name: 'mystery_tool', description: 'No annotations at all.', inputSchema: { type: 'object', properties: {} } },
  { name: 'delete_account', description: 'Delete an account.', annotations: { readOnlyHint: false, destructiveHint: true }, inputSchema: { type: 'object', properties: {} } },
  { name: 'purge_stuff', description: 'Removes things.', annotations: { destructiveHint: true }, inputSchema: { type: 'object', properties: {} } },
];

function mcpServer(onCall) {
  return createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { const m = JSON.parse(b); if (m.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    const reply = (result) => { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'S' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); };
    if (m.method === 'initialize') return reply({ protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 't', version: '1' } });
    onCall({ auth: req.headers.authorization, name: m.params?.name, args: m.params?.arguments }); reply({ content: [{ type: 'text', text: `${m.params.name} done` }] }); }); });
}

async function setup({ signedIn = true } = {}) {
  const calls = [], srv = mcpServer((c) => calls.push(c)); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const state = { signedIn }, cfg = { url: `http://127.0.0.1:${srv.address().port}/mcp`, token: async () => (state.signedIn ? 'BEARER-1' : null), session: true, loginHint: 'run oauth-login', timeoutMs: 5000 };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwcat-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!gw.needsApproval(a.tool)) throw Object.assign(new Error('no'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; }, say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, asks, home: '/home/neon', upstreams: {}, catalogs: { moneymatter: { prefix: 'mm', label: 'Money Matters', askNote: 'Needs the user\'s approval because it changes Money Matters data.', cfg, tools: TOOLS } } });
  return { gw, calls, state, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };

test('kindOf: read-only runs, everything else asks, anything that deletes is blocked', () => {
  assert.deepEqual(TOOLS.map(kindOf), ['read', 'read', 'ask', 'ask', 'blocked', 'blocked']);
  assert.equal(kindOf({ name: 'bulk_delete_transactions', annotations: { readOnlyHint: true } }), 'blocked', 'a delete in the name is blocked even if it claims to be read-only');
  assert.equal(kindOf({ name: 'get_deleted_items', annotations: { readOnlyHint: true } }), 'read', 'only "delete" as a word counts, not any substring');
});

test('catalog: three tools stand in for the whole server, and nothing is listed that could delete', async (t) => {
  const { gw, close } = await setup(); t.after(close);
  const names = gw.describeTools().map((t) => t.name).filter((n) => n.startsWith('mm_'));
  assert.deepEqual(names.sort(), ['mm_call', 'mm_describe', 'mm_find']);
  assert.ok(gw.describeTools().every((t) => t.name !== 'get_accounts'), 'the upstream tools are not registered one by one');
  const all = (await gw.call('mm_find', {}, cloud)).text;
  assert.match(all, /READ.*get_accounts.*search_transactions/); assert.match(all, /ASK.*create_transaction.*mystery_tool/); assert.ok(!/delete_account|purge_stuff/.test(all), 'blocked tools are not even listed');
  const q = (await gw.call('mm_find', { query: 'Transaction' }, local)).text;
  assert.match(q, /search_transactions \[read\] Search transactions by text\./); assert.match(q, /create_transaction \[ask\]/); assert.ok(!/get_accounts/.test(q));
  assert.match((await gw.call('mm_find', { query: 'zzz' }, cloud)).text, /No Money Matters tool matches/);
  const d = JSON.parse((await gw.call('mm_describe', { tool: 'create_transaction' }, cloud)).text); assert.equal(d.name, 'create_transaction'); assert.match(d.kind, /needs the user/); assert.deepEqual(d.inputSchema.properties.amount, { type: 'number' });
  await assert.rejects(() => gw.call('mm_describe', { tool: 'delete_account' }, cloud), /deletes data/);
  await assert.rejects(() => gw.call('mm_describe', { tool: 'nope' }, cloud), /no tool "nope".*mm_find/);
});

test('catalog: a read runs at once with the bearer token for cloud and private engines; a change raises a card, does nothing, then runs once approved', async (t) => {
  const { gw, calls, close } = await setup(); t.after(close);
  for (const c of [cloud, local]) assert.equal((await gw.call('mm_call', { tool: 'get_accounts', args: { limit: 5 } }, c)).text, 'get_accounts done');
  assert.deepEqual(calls.map((c) => c.name), ['get_accounts', 'get_accounts']); assert.equal(calls[0].auth, 'Bearer BEARER-1'); assert.deepEqual(calls[0].args, { limit: 5 });

  for (const [t, who] of [['create_transaction', cloud], ['mystery_tool', { user: 'codex', class: 'cloud' }]]) { // the gateway pauses a caller while its card is open, so one card each
    const before = calls.length, r = await gw.call('mm_call', { tool: t, args: { amount: 12 }, reason: 'The user asked' }, who);
    assert.ok(r.ev, `${t}: a card was raised`); assert.match(r.text, /approval/i); assert.equal(calls.length, before, `${t}: nothing reached Money Matters yet`);
  }
  const say = gw.describe('mm_call', { tool: 'create_transaction', args: { amount: 12 } }).say;
  assert.match(say[0], /Money Matters: create_transaction\(\{"amount":12\}\)/); assert.match(say[1], /Create a transaction/); assert.match(say.at(-1), /changes Money Matters data/);
  assert.equal(gw.needsApproval('mm_call'), true); assert.equal(gw.needsApproval('mm_find'), false);
  const out = await gw.executeApproved('mm_call', { tool: 'create_transaction', args: { amount: 12 } }, cloud);
  assert.match(out, /^Done\.\ncreate_transaction done/); assert.equal(calls.at(-1).name, 'create_transaction'); assert.equal(calls.at(-1).auth, 'Bearer BEARER-1');
});

test('catalog: deleting tools and unknown names are refused, both when asked and when "approved"; args must be an object', async (t) => {
  const { gw, calls, close } = await setup(); t.after(close);
  for (const t of ['delete_account', 'purge_stuff']) {
    await assert.rejects(() => gw.call('mm_call', { tool: t, args: {} }, cloud), /deletes data/);
    await assert.rejects(() => gw.executeApproved('mm_call', { tool: t, args: {} }, cloud), /deletes data/, 'an approved card for a deleting tool still does not run');
  }
  await assert.rejects(() => gw.call('mm_call', { tool: 'nope' }, cloud), /no tool "nope"/);
  await assert.rejects(() => gw.executeApproved('mm_call', { tool: '__proto__' }, cloud), /no tool/);
  await assert.rejects(() => gw.call('mm_call', { tool: 'get_accounts', args: [1] }, cloud), /args must be an object/);
  assert.equal(calls.length, 0);
});

test('catalog: when nobody is signed in the call says so plainly and nothing is sent; with no tools the catalog adds no tools at all', async (t) => {
  const { gw, calls, state, close } = await setup({ signedIn: false }); t.after(close);
  await assert.rejects(() => gw.call('mm_call', { tool: 'get_accounts' }, cloud), /not signed in.*run oauth-login/); assert.equal(calls.length, 0);
  state.signedIn = true; assert.equal((await gw.call('mm_call', { tool: 'get_accounts' }, cloud)).text, 'get_accounts done');
  const empty = createGateway({ devices: { known: () => ['neon'] }, ha: null, asks: null, home: '/home/neon', upstreams: {}, catalogs: { moneymatter: { prefix: 'mm', label: 'Money Matters', askNote: 'x', cfg: {}, tools: [] } } });
  assert.ok(!empty.describeTools().some((t) => t.name.startsWith('mm_')));
});
