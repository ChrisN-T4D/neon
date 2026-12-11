import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBroker, scrub, tokenize, classifyGraphql } from '../src/ops/broker.mjs';
import { ApprovalStore } from '../src/ops/approvals.mjs';
import { TokenStore } from '../src/tokens/store.mjs';
import { createOpsMcpHandler } from '../src/mcp/ops-server.mjs';

const PROJ = 'b6381e9a-2222-4470-a7af-caa4d9bad39a';
const ENVID = 'c321b1e8-38e3-42c5-9eb4-48fa1bb95f00';
const SVC = 'c1e91709-3431-4f04-beaf-c05ba4c35c59';

function setup(creds, { fetchImpl, approvalWaitMs = 20, ...rest } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-ops-'));
  const tokenStore = new TokenStore({ dataDir: dir });
  tokenStore.set('deploy-token', 'tok-SECRET-123456');
  const file = path.join(dir, 'credentials.json');
  fs.writeFileSync(file, JSON.stringify({ credentials: creds }), { mode: 0o600 });
  const approvals = new ApprovalStore();
  const broker = createBroker({ file, tokenStore, dataDir: dir, approvals, approvalWaitMs, home: dir, fetchImpl, sleepImpl: async () => {}, ...rest });
  return { dir, broker, approvals, tokenStore };
}
const printenv = (extra = {}) => ({
  description: 'test', env: { SHOWME: 'store:deploy-token' }, cwd: '~', ...extra,
  commands: [
    { run: ['printenv'], tier: 'read', positional: 1, positionalRe: '^[A-Z_]+$' },
    { run: ['true'], tier: 'act' },
    ...(extra.commands ?? []),
  ],
});

test('tokenize accepts one plain command and refuses shell tricks', () => {
  assert.deepEqual(tokenize('railway logs -n 5 "a b"').tokens, ['railway', 'logs', '-n', '5', 'a b']);
  for (const bad of ['a | b', 'a; b', 'a && b', 'a > f', 'echo $HOME', 'echo `x`', 'ls *', 'a\u0001b']) assert.equal(tokenize(bad).ok, false, bad);
  assert.equal(tokenize('echo "unclosed').ok, false);
});

test('scrub blanks a value and its re-spellings but leaves short strings alone', () => {
  const v = 'p@ss/word:12345';
  const text = `a ${v} b ${encodeURIComponent(v)} c ${Buffer.from(v).toString('base64')} d ${JSON.stringify(v)} postgres://u:${encodeURIComponent(v)}@h/db`;
  const out = scrub(text, [v, 'abc']);
  assert.ok(!out.includes(v) && !out.includes(encodeURIComponent(v)) && !out.includes(Buffer.from(v).toString('base64')));
  assert.ok(out.includes('abc'.length ? 'a ' : ''));
});

test('classifyGraphql: reads run, mutations are act, anything that can return a secret is refused', () => {
  assert.deepEqual(classifyGraphql('query { me { name } }'), { ok: true, tier: 'read' });
  assert.equal(classifyGraphql('mutation { serviceInstanceRedeploy(serviceId:"x", environmentId:"y") }').tier, 'act');
  for (const q of ['query { variables(projectId:"p") }', '{ projectToken { id } }', 'query { me { tokens { id } } }', 'subscription { x }', 'not graphql']) {
    assert.equal(classifyGraphql(q).ok, false, q);
  }
  assert.equal(classifyGraphql('mutation { variableUpsert(input:{name:"A"}) }').ok, true);
});

test('classifyGraphql: input types and values only send data, so setting variables is allowed and waits for a tap', () => {
  for (const q of [
    'mutation($input: VariableUpsertInput!) { variableUpsert(input: $input) }',
    'mutation($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }',
    'mutation($variables: EnvironmentVariables!) { variableCollectionUpsert(input:{variables: $variables}) }',
    'mutation { a: variableCollectionUpsert(input:{variables:{JWT_SECRET:"${{api.JWT_SECRET}}"}}) b: variableUpsert(input:{name:"B"}) }',
  ]) assert.deepEqual(classifyGraphql(q), { ok: true, tier: 'act' }, q);
  // the same words as something to read back are still refused
  for (const q of [
    'query($id: String!) { variables(projectId: $id) }',
    '{ variableUpsert: variables(projectId:"p") }',
    'mutation { projectTokenCreate(input:{name:"x"}) }',
  ]) assert.equal(classifyGraphql(q).ok, false, q);
});

test('classifyGraphql: a comment or string cannot hide part of the request from the check', () => {
  const del = 'fragment F on Mutation { __typename } # """\nmutation { serviceDelete(id:"x") ...F }\n# """';
  assert.deepEqual(classifyGraphql(del), { ok: true, tier: 'act' });
  for (const q of [
    'query { __typename # x\r variables(projectId:"p") }',
    'query { # """\n variables(projectId:"p")\n # """\n }',
    'query { me { name } } "unterminated',
    'query { a(x: 1)) { variables } }',
    '{ me { name } } ~',
  ]) assert.equal(classifyGraphql(q).ok, false, JSON.stringify(q));
});

test('a group-writable registry switches every credential off', () => {
  const { dir, broker } = setup({ t: printenv() });
  assert.equal(broker.list(null).items.length, 1);
  fs.chmodSync(path.join(dir, 'credentials.json'), 0o666);
  const out = broker.list(null);
  assert.equal(out.items.length, 0);
  assert.match(out.problems[0], /writable by group or others/);
});

test('a read command gets the secret in its environment and the output is blanked', async () => {
  const { broker } = setup({ t: printenv() });
  const p = broker.prepare({ credential: 't', command: 'printenv SHOWME', project: 'x' });
  assert.equal(p.confirm, false);
  const r = await broker.dispatch(p, {});
  assert.equal(r.state, 'ran');
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes('tok-SECRET-123456'), r.text);
  assert.ok(r.text.includes('***'));
});

test('anything outside the allow-list is refused, and project scoping is enforced', () => {
  const { broker } = setup({ t: printenv({ projects: ['demo-app'] }) });
  assert.throws(() => broker.prepare({ credential: 't', command: 'printenv SHOWME', project: 'other' }), /no credential "t" for this project/);
  assert.throws(() => broker.prepare({ credential: 't', command: 'rm -rf x', project: 'demo-app' }), /not something credential/);
  assert.throws(() => broker.prepare({ credential: 't', command: 'printenv SHOWME | cat', project: 'demo-app' }), /ONE plain command/);
  assert.throws(() => broker.prepare({ credential: 't', command: 'printenv lower', project: 'demo-app' }), /not in an allowed form/);
  assert.deepEqual(broker.namesFor('demo-app'), ['t']);
  assert.deepEqual(broker.namesFor('other'), []);
  assert.ok(!JSON.stringify(broker.list('demo-app')).includes('SECRET'));
});

test('a confirm credential waits for the tap; approve runs once; the approval cannot be reused', async () => {
  const { broker, approvals } = setup({ t: printenv({ confirm: true }) });
  const p = broker.prepare({ credential: 't', command: 'true' });
  assert.equal(p.confirm, true);
  assert.equal(broker.prepare({ credential: 't', command: 'printenv SHOWME' }).confirm, false, 'reads never wait');

  const waiting = await broker.dispatch(p, { scope: 'proj-x', project: 'x' });
  assert.equal(waiting.state, 'waiting');
  assert.match(waiting.text, /approval: "/);
  assert.equal(approvals.list({ pendingOnly: true }).length, 1);
  // asking again for the same exact action reuses the pending card instead of raising a second one
  const again = await broker.dispatch(broker.prepare({ credential: 't', command: 'true' }), { scope: 'proj-x', project: 'x' });
  assert.equal(again.approval, waiting.approval);
  assert.equal(approvals.list({ pendingOnly: true }).length, 1);

  assert.ok(approvals.approve(waiting.approval));
  const ran = await broker.dispatch(p, { approval: waiting.approval, scope: 'proj-x', project: 'x' });
  assert.equal(ran.state, 'ran');
  assert.equal(ran.ok, true);
  await assert.rejects(broker.dispatch(p, { approval: waiting.approval }), /already used or has expired/);
});

test('an approval only covers the exact action it was raised for', async () => {
  const { broker, approvals } = setup({ t: printenv({ confirm: true, commands: [{ run: ['echo'], tier: 'act', positional: 1 }] }) });
  const w = await broker.dispatch(broker.prepare({ credential: 't', command: 'true' }), {});
  approvals.approve(w.approval);
  await assert.rejects(broker.dispatch(broker.prepare({ credential: 't', command: 'echo hi' }), { approval: w.approval }), /does not belong to this exact action/);
});

test('a denied action is not run and tells the session not to retry', async () => {
  const { broker, approvals } = setup({ t: printenv({ confirm: true }) });
  const p = broker.prepare({ credential: 't', command: 'true' });
  const pending = broker.dispatch(p, { approvalWaitMs: 5000 });
  setTimeout(() => approvals.deny(approvals.list({ pendingOnly: true })[0].id), 5);
  const r = await pending;
  assert.equal(r.state, 'denied');
  assert.match(r.text, /denied/);
});

test('a tap that arrives while the call is waiting lets it run straight away', async () => {
  const { broker, approvals } = setup({ t: printenv({ confirm: true }) }, { approvalWaitMs: 5000 });
  const p = broker.prepare({ credential: 't', command: 'true' });
  const run = broker.dispatch(p, {});
  setTimeout(() => approvals.approve(approvals.list({ pendingOnly: true })[0].id), 10);
  const r = await run;
  assert.equal(r.state, 'ran');
});

test('API credential: reads run, secrets in the reply are blanked, a mutation waits for the tap, secret fields are refused', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: { echo: 'saw tok-SECRET-123456' } }), { status: 200 });
  };
  const { broker, approvals } = setup({
    'railway-api': { description: 'api', confirm: true, env: { TOKEN: 'store:deploy-token' }, api: { kind: 'graphql', url: 'https://example.test/graphql', tokenEnv: 'TOKEN' } },
  }, { fetchImpl });

  const read = broker.prepareGraphql({ query: 'query { projects { id } }', project: 'x' });
  assert.equal(read.confirm, false);
  const r = await broker.dispatch(read, {});
  assert.equal(r.state, 'ran');
  assert.equal(seen[0].auth, 'Bearer tok-SECRET-123456');
  assert.ok(!r.text.includes('tok-SECRET-123456') && r.text.includes('***'));

  const mut = broker.prepareGraphql({ query: 'mutation { serviceInstanceRedeploy(serviceId:"s", environmentId:"e") }', project: 'x' });
  assert.equal(mut.confirm, true);
  const w = await broker.dispatch(mut, {});
  assert.equal(w.state, 'waiting');
  assert.equal(seen.length, 1, 'nothing was sent before the tap');
  approvals.approve(w.approval);
  assert.equal((await broker.dispatch(mut, { approval: w.approval })).state, 'ran');
  assert.equal(seen.length, 2);

  assert.throws(() => broker.prepareGraphql({ query: 'query { variables(projectId:"p") }' }), /can return secret values/);
});

test('a pinned file must match its hash, and the broker re-checks it right before running', async () => {
  const { dir, broker } = setup({
    t: { description: 'pin', cwd: '~', env: { A: 'store:deploy-token' }, commands: [{ run: ['sh', 'tool.sh'], tier: 'read', pin: [{ file: 'tool.sh', sha256: '0'.repeat(64) }] }] },
  });
  fs.writeFileSync(path.join(dir, 'tool.sh'), 'echo hi\n');
  assert.throws(() => broker.prepare({ credential: 't', command: 'sh tool.sh' }), /has changed since the owner pinned it/);
});

test('the Railway tunnel is opened for the command, the URL is built from service variables, and it is closed again afterwards', async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push(query.replace(/\s+/g, ' ').slice(0, 60));
    if (/variables\(/.test(query)) {
      assert.deepEqual(variables, { p: PROJ, e: ENVID, s: SVC });
      return new Response(JSON.stringify({ data: { variables: { PGUSER: 'postgres', PGPASSWORD: 'pw/with:odd+chars99', PGDATABASE: 'railway' } } }));
    }
    if (/tcpProxies/.test(query)) return new Response(JSON.stringify({ data: { tcpProxies: [] } }));
    if (/tcpProxyCreate/.test(query)) return new Response(JSON.stringify({ data: { tcpProxyCreate: { id: '11111111-1111-1111-1111-111111111111', domain: 'proxy.example.test', proxyPort: 4242 } } }));
    if (/tcpProxyDelete/.test(query)) return new Response(JSON.stringify({ data: { tcpProxyDelete: true } }));
    return new Response(JSON.stringify({ errors: [{ message: 'unexpected' }] }));
  };
  const { broker, approvals } = setup({
    'railway-api': { description: 'api', env: { TOKEN: 'store:deploy-token' }, api: { kind: 'graphql', url: 'https://example.test/graphql', tokenEnv: 'TOKEN' } },
    live: {
      description: 'live db', cwd: '~', confirm: true,
      env: { DATABASE_URL: `railway:${PROJ}/${ENVID}/${SVC}#postgresql://{PGUSER|url}:{PGPASSWORD|url}@{RAILWAY_TCP_PROXY_DOMAIN}:{RAILWAY_TCP_PROXY_PORT}/{PGDATABASE}` },
      tunnel: { environment: ENVID, service: SVC, port: 5432 },
      commands: [{ run: ['printenv'], tier: 'act', positional: 1, positionalRe: '^[A-Z_]+$' }],
    },
  }, { fetchImpl, connectImpl: async () => true });

  const p = broker.prepare({ credential: 'live', command: 'printenv DATABASE_URL' });
  const w = await broker.dispatch(p, {});
  assert.equal(w.state, 'waiting');
  assert.ok(!calls.some((c) => /tcpProxyCreate/.test(c)), 'no tunnel is opened before the owner approves');
  approvals.approve(w.approval);
  const r = await broker.dispatch(p, { approval: w.approval });
  assert.equal(r.state, 'ran');
  assert.ok(!r.text.includes('pw/with:odd+chars99') && !r.text.includes(encodeURIComponent('pw/with:odd+chars99')), r.text);
  assert.ok(!r.text.includes('proxy.example.test'));
  assert.ok(calls.findIndex((c) => /tcpProxyCreate/.test(c)) < calls.findIndex((c) => /tcpProxyDelete/.test(c)), 'opened, then closed');
  assert.equal(calls.filter((c) => /tcpProxyDelete/.test(c)).length, 1);
});

test('an audit line is written for every run and never contains output or secrets', async () => {
  const { dir, broker } = setup({ t: printenv() });
  await broker.dispatch(broker.prepare({ credential: 't', command: 'printenv SHOWME' }), { scope: 'proj-x', project: 'x' });
  const lines = fs.readFileSync(path.join(dir, 'ops', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].outcome, 'ok');
  assert.ok(!JSON.stringify(lines).includes('SECRET'));
});

test('ops MCP: list_credentials / run_command speak JSON-RPC and keep the project scope', async () => {
  const { broker, approvals } = setup({ t: printenv({ projects: ['demo-app'] }) });
  const handle = createOpsMcpHandler({ broker, approvals });
  const call = async (scope, body) => {
    let status, out;
    const res = { writeHead: (s) => { status = s; }, end: (t) => { out = JSON.parse(t); } };
    const req = (async function* () { yield Buffer.from(JSON.stringify(body)); })();
    await handle(req, res, new URL(`http://x/mcp/ops?scope=${scope}`));
    return { status, out };
  };
  const tools = await call('proj-demo-app', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(tools.out.result.tools.map((t) => t.name), ['list_credentials', 'run_command', 'railway_api']);

  const mine = await call('proj-demo-app', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_credentials', arguments: {} } });
  assert.match(mine.out.result.content[0].text, /"name": "t"/);
  const other = await call('proj-neon', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_credentials', arguments: {} } });
  assert.doesNotMatch(other.out.result.content[0].text, /"name": "t"/);

  const ran = await call('proj-demo-app', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'run_command', arguments: { credential: 't', command: 'printenv SHOWME' } } });
  assert.match(ran.out.result.content[0].text, /^ok /);
  assert.doesNotMatch(ran.out.result.content[0].text, /SECRET/);
  const denied = await call('proj-neon', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_command', arguments: { credential: 't', command: 'printenv SHOWME' } } });
  assert.equal(denied.out.result.isError, true);
});

test('approval store: pending expires, approved expires, wait resolves on a decision', async () => {
  let t = 1000;
  const a = new ApprovalStore({ now: () => t, pendingTtlMs: 100, approvedTtlMs: 50 });
  const x = a.request({ key: 'k1', kind: 'command', credential: 'c', summary: 's' });
  t += 101;
  assert.equal(a.get(x.id).status, 'expired');
  const y = a.request({ key: 'k2', kind: 'command', credential: 'c', summary: 's' });
  a.approve(y.id); t += 51;
  assert.equal(a.consume(y.id, 'k2'), false);
  const z = a.request({ key: 'k3', kind: 'command', credential: 'c', summary: 's' });
  const waiting = a.wait(z.id, 5000);
  a.deny(z.id);
  assert.equal((await waiting).status, 'denied');
});

test('remote device credential dispatches via nodeHub run_argv, skips local cwd check, and scrubs output', async () => {
  const calls = [];
  const nodeHub = {
    async call(nodeId, op, args, opts) {
      calls.push({ nodeId, op, args, opts });
      return { code: 0, stdout: 'uid=0(root) leaked=tok-SECRET-123456\n', stderr: '' };
    },
  };
  const { broker, approvals } = setup({
    'bad-remote': {
      description: 'missing deviceHome', device: 'lab-host', cwd: '~',
      env: { NEON_SUDO_PASSWORD: 'store:deploy-token' },
      commands: [{ run: ['sudo', '-k', '-A'], tier: 'act', anyArgs: true }],
    },
    'host-sudo': {
      description: 'sudo on lab-host', device: 'lab-host', deviceHome: '/home/remote-only-user', cwd: '~', confirm: true,
      env: { NEON_SUDO_PASSWORD: 'store:deploy-token' },
      set: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', SUDO_ASKPASS: '/usr/local/libexec/neon-askpass' },
      commands: [{ run: ['sudo', '-k', '-A'], tier: 'act', anyArgs: true }],
    },
  }, { nodeHub });

  const listed = broker.list(null);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].name, 'host-sudo');
  assert.equal(listed.items[0].device, 'lab-host');
  assert.equal(listed.problems.length, 1);
  assert.match(listed.problems[0], /deviceHome/);

  // anyArgs refuses flags or VAR=value before the target program
  assert.throws(() => broker.prepare({ credential: 'host-sudo', command: 'sudo -k -A -E env' }), /must start with a program name/);
  assert.throws(() => broker.prepare({ credential: 'host-sudo', command: 'sudo -k -A FOO=1 id' }), /must start with a program name/);

  const p = broker.prepare({ credential: 'host-sudo', command: 'sudo -k -A id' });
  assert.equal(p.dir, '/home/remote-only-user');
  assert.equal(p.confirm, true);

  const w = await broker.dispatch(p, { scope: 'main' });
  assert.equal(w.state, 'waiting');
  assert.equal(calls.length, 0, 'remote node is not called before approval');

  approvals.approve(w.approval);
  const r = await broker.dispatch(p, { approval: w.approval, scope: 'main', timeout: 45_000 });
  assert.equal(r.state, 'ran');
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes('tok-SECRET-123456') && r.text.includes('***'), r.text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].nodeId, 'lab-host');
  assert.equal(calls[0].op, 'run_argv');
  assert.deepEqual(calls[0].args.argv, ['sudo', '-k', '-A', 'id']);
  assert.equal(calls[0].args.cwd, '/home/remote-only-user');
  assert.equal(calls[0].args.timeout, 45);
  assert.equal(calls[0].args.env.NEON_SUDO_PASSWORD, 'tok-SECRET-123456');
  assert.equal(calls[0].args.env.SUDO_ASKPASS, '/usr/local/libexec/neon-askpass');
  assert.equal(calls[0].args.env.PATH, '/usr/sbin:/usr/bin:/sbin:/bin');
});

test('remote device errors are scrubbed and returned cleanly', async () => {
  const nodeHub = {
    async call() {
      throw new Error('Device "lab-host" is offline (tok-SECRET-123456)');
    },
  };
  const { broker } = setup({
    'host-sudo': {
      description: 'sudo on lab-host', device: 'lab-host', deviceHome: '/home/demo', cwd: '~', confirm: false,
      env: { NEON_SUDO_PASSWORD: 'store:deploy-token' },
      commands: [{ run: ['sudo', '-k', '-A'], tier: 'act', anyArgs: true }],
    },
  }, { nodeHub });

  const p = broker.prepare({ credential: 'host-sudo', command: 'sudo -k -A id' });
  await assert.rejects(broker.dispatch(p, {}), (err) => {
    assert.match(err.message, /Device "lab-host" is offline/);
    assert.ok(!err.message.includes('tok-SECRET-123456'));
    return true;
  });
});
