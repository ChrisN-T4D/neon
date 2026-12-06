import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHerdrRunner, createHybridPipelineControl } from '../core/pipeline/herdr-runner.mjs';
import { buildRuntimeSpec, hostGatewayUrl, hostLocalModel } from '../core/pipeline/herdr-bridge.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { defaultPipeline } from '../core/pipeline/config.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { runJobsTool } from '../core/pipeline/jobs-tool.mjs';

function makeHostDevices(home) {
  return {
    known: () => ['host'],
    homeOf: () => home,
    runCommand: async (_dev, cmd) => {
      const r = spawnSync('bash', ['-c', cmd], { cwd: home, encoding: 'utf8' });
      return { ok: r.status === 0, code: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}` };
    },
  };
}

function makeFakeHerdr() {
  const calls = [];
  let snap = { workspaces: [], tabs: [], panes: [], agents: [] };
  const herdr = {
    snapshot: async () => snap,
    workspaceCreate: async (p) => {
      calls.push({ op: 'workspaceCreate', ...p });
      snap = {
        workspaces: [{ workspace_id: 'w1', label: p.label, agent_status: 'idle' }],
        tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1' }],
        panes: [{ pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1', agent: 'shell', agent_status: 'idle' }],
        agents: [],
      };
      return { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'w1:p1' } };
    },
    workspaceClose: async (id) => { calls.push({ op: 'workspaceClose', id }); snap = { workspaces: [], tabs: [], panes: [], agents: [] }; },
    agentStart: async (p) => {
      calls.push({ op: 'agentStart', ...p });
      snap.agents = [{ pane_id: p.paneId, name: p.name, agent: p.kind, display_agent: p.kind, agent_status: 'idle', completion_seq: 1, state_change_seq: 1 }];
      return {};
    },
    agentPrompt: async (target, text) => { calls.push({ op: 'agentPrompt', target, text }); return {}; },
    paneRead: async (paneId) => ({ pane_id: paneId, text: '', truncated: false }),
    paneSendKeys: async (paneId, keys) => { calls.push({ op: 'paneSendKeys', paneId, keys }); },
    paneSendText: async (paneId, text) => { calls.push({ op: 'paneSendText', paneId, text }); },
  };
  return { herdr, calls, getSnap: () => snap, setSnap: (s) => { snap = s; } };
}

test('herdr-bridge: hostGatewayUrl and hostLocalModel translate container addresses to host loopback', () => {
  assert.equal(hostGatewayUrl({ NEON_HOST_GATEWAY_URL: 'http://127.0.0.1:9999/mcp/shell' }), 'http://127.0.0.1:9999/mcp/shell');
  assert.equal(hostGatewayUrl({ NEON_SIDE_PORT: '8898', NEON_HERDR_SOCKET: '/run/herdr.sock' }), 'http://127.0.0.1:8898/mcp/shell');
  assert.equal(hostGatewayUrl({ NEON_PORT: '8791' }), 'http://127.0.0.1:8791/mcp/shell');
  assert.deepEqual(
    hostLocalModel({ baseUrl: 'http://host.docker.internal:11400/v1', model: 'strata', apiKey: 'k' }),
    { baseUrl: 'http://127.0.0.1:11400/v1', model: 'strata', apiKey: 'k' },
  );
  assert.equal(hostLocalModel(null), null);
});

test('herdr-bridge: worker script is valid JS and enforces privacy & quota rules', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-worker-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spec = buildRuntimeSpec({
    runtimeDir: dir,
    home: dir,
    jobId: 'job-1234567890',
    jobShort: '1234567890',
    kind: 'claude',
    gatewayUrl: 'http://127.0.0.1:8898/mcp/shell',
    token: 'tok-abc',
    localModel: { baseUrl: 'http://host.docker.internal:11400/v1', model: 'strata' },
    localOnly: true,
    outOfQuota: ['codex 5h quota at 100%'],
  });
  const scriptFile = spec.files.find((f) => f.path.endsWith('/bin/neon-worker'));
  assert.ok(scriptFile);
  const full = join(dir, 'neon-worker.mjs');
  spawnSync('bash', ['-c', `cat > ${JSON.stringify(full)}`], { input: scriptFile.content });
  const syntax = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  // Privacy enforcement: localOnly refuses cloud workers
  const priv = spawnSync(process.execPath, [full, 'codex', 'hello'], { encoding: 'utf8', env: { ...process.env, HERDR_ENV: '1' } });
  assert.equal(priv.status, 2);
  assert.match(priv.stderr, /strictly local/i);
  // Worker opencode config has local model and NO gateway MCP token
  const workerCfg = JSON.parse(spec.files.find((f) => f.path.endsWith('opencode-worker.json')).content);
  assert.equal(workerCfg.model, 'local/strata');
  assert.equal(workerCfg.provider.local.options.baseURL, 'http://127.0.0.1:11400/v1');
  assert.equal(workerCfg.mcp, undefined);
});

test('herdr-runner: /fix routes directly to local opencode (Strata) with Neon gateway MCP config', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'neon-herdr-fix-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { herdr, calls } = makeFakeHerdr();
  const devices = makeHostDevices(home);
  const keyring = createKeyring();
  const ports = {
    worktree: { create: async (job) => { const root = join(home, job.id); mkdirSync(root, { recursive: true }); return { device: 'host', repo: job.repo, root, branch: `job/${job.id}`, base: 'abc', baseBranch: 'main' }; }, discard: async () => {} },
    checkRepo: async () => null,
    isWalled: () => null,
    projectOf: () => 'demo',
    card: async () => 'c1',
    progress: () => {},
    report: async () => {},
  };
  const runner = createHerdrRunner({
    dir: join(home, 'state'),
    herdr,
    devices,
    ports,
    store: { get: () => ({ config: defaultPipeline() }) },
    keyring,
    gatewayUrl: 'http://127.0.0.1:8898/mcp/shell',
    localModel: { baseUrl: 'http://host.docker.internal:11400/v1', model: 'strata' },
    pollMs: 0,
  });
  const id = await runner.start({ lane: 'fix', request: { text: 'Fix typo in README', from: 'owner', repo: join(home, 'demo') } });
  await runner.settled(id);

  const job = runner.get(id);
  assert.equal(job.herdr.leadKind, 'opencode', 'quick fixes use local fixer role (opencode/Strata)');
  assert.equal(job.herdr.hasGateway, true);
  assert.equal(job.herdr.delegation.usedLocal, true);

  const wsCall = calls.find((c) => c.op === 'workspaceCreate');
  assert.ok(wsCall.env.OPENCODE_CONFIG, 'opencode lead gets OPENCODE_CONFIG');
  assert.ok(existsSync(wsCall.env.OPENCODE_CONFIG));
  const oc = JSON.parse(readFileSync(wsCall.env.OPENCODE_CONFIG, 'utf8'));
  assert.equal(oc.model, 'local/strata');
  assert.equal(oc.provider.local.options.baseURL, 'http://127.0.0.1:11400/v1');
  assert.equal(oc.mcp.neon.url, 'http://127.0.0.1:8898/mcp/shell');
  assert.match(oc.mcp.neon.headers.Authorization, /^Bearer /);

  // Cancel cleans up runtime dir and revokes key
  const tok = oc.mcp.neon.headers.Authorization.replace(/^Bearer /, '');
  assert.ok(keyring.resolve(tok));
  await runner.cancel(id, 'done testing');
  assert.equal(keyring.resolve(tok), undefined, 'job token revoked on cancel');
  assert.equal(existsSync(wsCall.env.OPENCODE_CONFIG), false, 'runtime dir cleaned up on cancel');
});

test('herdr-runner: cloud lead gets neon-worker local playbook and tracks local Strata delegation', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'neon-herdr-cloud-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { herdr, calls, getSnap } = makeFakeHerdr();
  const devices = makeHostDevices(home);
  const keyring = createKeyring();
  const ports = {
    worktree: { create: async (job) => { const root = join(home, job.id); mkdirSync(root, { recursive: true }); return { device: 'host', repo: job.repo, root, branch: `job/${job.id}`, base: 'abc', baseBranch: 'main' }; }, discard: async () => {} },
    checkRepo: async () => null,
    isWalled: () => null,
    projectOf: () => 'demo',
    card: async () => 'c1',
    progress: () => {},
    report: async () => {},
  };
  const runner = createHerdrRunner({
    dir: join(home, 'state'),
    herdr,
    devices,
    ports,
    store: { get: () => ({ config: defaultPipeline() }) },
    keyring,
    gatewayUrl: 'http://127.0.0.1:8898/mcp/shell',
    localModel: { baseUrl: 'http://127.0.0.1:11400/v1', model: 'strata' },
    pollMs: 0,
  });
  const id = await runner.start({ lane: 'job', request: { text: 'Add widget and tests', from: 'owner', repo: join(home, 'demo') } });
  await runner.settled(id);

  const startCall = calls.find((c) => c.op === 'agentStart');
  assert.equal(startCall.kind, 'claude');
  assert.ok(startCall.args.includes('--mcp-config'));
  assert.ok(startCall.args.includes('mcp__neon__*'));

  const prompt = calls.find((c) => c.op === 'agentPrompt').text;
  assert.match(prompt, /neon-worker local/);
  assert.doesNotMatch(prompt, /run `herdr --skill`/, 'contradictory herdr --skill pointer removed');
  assert.match(prompt, /railway_api/);

  // Simulate cloud lead spawning a local Strata sibling pane
  const snap = getSnap();
  snap.panes.push({ pane_id: 'w1:p2', workspace_id: 'w1', tab_id: 'w1:t1', agent: 'opencode', agent_status: 'working' });
  snap.agents.push({ pane_id: 'w1:p2', name: `strata-${id.replace(/^job-/, '')}`, agent: 'opencode', display_agent: 'opencode', agent_status: 'working', completion_seq: 0, state_change_seq: 1 });
  await runner.pollOnce();

  const status = runner.status()[0];
  assert.equal(status.herdr.delegation.usedLocal, true);
  assert.equal(status.herdr.delegation.localWorkers.length, 1);
  const toolOut = JSON.parse(await runJobsTool(runner, { action: 'get', job: id }));
  assert.equal(toolOut.herdr.hasGateway, true);
  assert.equal(toolOut.herdr.delegation.usedLocal, true);
});

test('end-to-end: Herdr lead calls railway_api through Neon /mcp/shell, raises approval card, pauses, and resumes with result on Approve', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'neon-herdr-e2e-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dataDir = join(home, 'data');
  const { herdr, calls, getSnap } = makeFakeHerdr();
  const devices = makeHostDevices(home);
  const keyring = createKeyring();

  const railwayCalls = [];
  const credentials = {
    prepareGraphql: ({ query }) => ({ query, tier: /^\s*mutation\b/i.test(query) ? 'act' : 'read' }),
    execGraphql: async ({ query }) => {
      railwayCalls.push(query);
      return { ok: true, status: 200, text: JSON.stringify({ data: { result: query.includes('mutation') ? 'redeployed-ok' : 'projects-ok' } }) };
    },
  };
  let gateway;
  const asks = new Asks({
    dir: dataDir,
    executor: createExecutor({
      actions: {},
      ha: { todos: [] },
      extra: {
        gateway_call: {
          followUp: true,
          check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }),
          say: (o) => gateway.describe(o.tool, o.args).say,
          run: (o, _who, opts) => gateway.executeApproved(o.tool, o.args, o.caller, opts),
        },
      },
    }),
  });
  gateway = createGateway({ devices, asks, railway: true, credentials, audit: () => {} });

  const chatSent = [];
  const chatMgr = {
    status: { running: false, runners: [] },
    send: async (text) => { chatSent.push(text); return { ok: true }; },
    tick: async () => {},
  };

  let runner;
  const uiToken = 'ui-secret-token';
  const legacyStub = {
    owns: () => false,
    list: () => [],
    status: () => [],
    events: () => [],
    mcp: { keys: keyring },
  };

  // Start HTTP server first so we know its loopback port for gatewayUrl
  let hybridControl;
  const srv = createSessionServer({
    dir: dataDir,
    tokens: { [uiToken]: { user: 'owner', kind: 'ui' }, 'chat-claude': { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } },
    asks,
    gateway,
    chat: () => chatMgr,
    pipeline: {
      keys: keyring,
      control: {
        deliverApproval: (...a) => hybridControl.deliverApproval(...a),
        list: () => hybridControl?.list() ?? [],
        status: () => hybridControl?.status() ?? [],
      },
      store: { get: () => ({ config: defaultPipeline() }) },
    },
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); });
  const port = srv.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const ports = {
    worktree: { create: async (job) => { const root = join(home, job.id); mkdirSync(root, { recursive: true }); return { device: 'host', repo: job.repo, root, branch: `job/${job.id}`, base: 'abc', baseBranch: 'main' }; }, discard: async () => {} },
    checkRepo: async () => null,
    isWalled: () => null,
    projectOf: () => null,
    card: async () => 'c1',
    progress: () => {},
    report: async () => {},
  };
  runner = createHerdrRunner({
    dir: join(home, 'pipeline'),
    herdr,
    devices,
    ports,
    store: { get: () => ({ config: defaultPipeline() }) },
    keyring,
    asks,
    gatewayUrl: `${baseUrl}/mcp/shell`,
    localModel: { baseUrl: 'http://127.0.0.1:11400/v1', model: 'strata' },
    pollMs: 0,
    idleSettlePolls: 1,
  });
  hybridControl = createHybridPipelineControl({ herdr: runner, legacy: legacyStub });
  t.after(() => runner.stopPoller());

  const id = await runner.start({ lane: 'job', request: { text: 'Deploy staging on Railway', from: 'owner', repo: join(home, 'rental') } });
  await runner.settled(id);

  // Extract the minted per-job MCP token from claude-mcp.json written to host
  const startCall = calls.find((c) => c.op === 'agentStart');
  const mcpPath = startCall.args[startCall.args.indexOf('--mcp-config') + 1];
  const mcpCfg = JSON.parse(readFileSync(mcpPath, 'utf8'));
  const authHeader = mcpCfg.mcpServers.neon.headers.Authorization;

  const rpc = async (method, params = {}) => {
    const res = await fetch(`${baseUrl}/mcp/shell`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  // 1. tools/list has railway_api and ask_user, NOT hand_off or open_workspace
  const listed = (await rpc('tools/list')).tools.map((x) => x.name);
  assert.ok(listed.includes('railway_api'), 'Herdr lead gets railway_api');
  assert.ok(listed.includes('ask_user'), 'Herdr lead gets ask_user');
  assert.equal(listed.includes('hand_off'), false, 'Herdr lead cannot hand_off recursively');
  assert.equal(listed.includes('open_workspace'), false);

  // 2. Read query runs immediately with Neon's token
  const readRes = await rpc('tools/call', { name: 'railway_api', arguments: { query: '{ projects { edges { node { name } } } }' } });
  assert.equal(readRes.isError, false);
  assert.match(readRes.content[0].text, /projects-ok/);
  assert.equal(railwayCalls.length, 1);

  // 3. Mutation raises an approval card in Neon chat, pauses ONLY the Herdr job (NOT main chat!)
  const mutRes = await rpc('tools/call', { name: 'railway_api', arguments: { query: 'mutation { serviceInstanceRedeploy(serviceId: "svc-1") }' } });
  assert.equal(mutRes.isError, false);
  assert.match(mutRes.content[0].text, /approval card/i);
  assert.equal(railwayCalls.length, 1, 'mutation did not run before approval');
  await runner.settled(id);
  assert.equal(runner.get(id).state, 'awaiting_approval_card');
  assert.equal(asks.checkPaused({ user: 'claude' }), null, 'main chat claude is NOT paused by a Herdr job card');

  // Even if the Herdr lead goes idle/done while waiting for approval, pollOnce must NOT open a Ship card
  getSnap().agents[0].agent_status = 'done';
  getSnap().agents[0].completion_seq = 2;
  await runner.pollOnce();
  await runner.settled(id);
  assert.equal(runner.get(id).state, 'awaiting_approval_card', 'idle lead stays paused while Neon approval card is open');

  // 4. Owner taps Approve on the card -> Neon executes the Railway mutation and resumes the Herdr lead pane!
  const openCard = asks.open()[0];
  assert.ok(openCard);
  const ansRes = await fetch(`${baseUrl}/chat/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${uiToken}` },
    body: JSON.stringify({ askId: openCard.id, choice: 'Approve' }),
  });
  assert.equal(ansRes.status, 200);
  const ansJson = await ansRes.json();
  assert.equal(ansJson.outcome, 'done');
  assert.equal(ansJson.delivered, true);
  assert.equal(railwayCalls.length, 2, 'approved Railway mutation executed through Neon');
  assert.equal(chatSent.length, 0, 'approval follow-up went to Herdr lead, NOT main chat');

  await runner.settled(id);
  assert.equal(runner.get(id).state, 'working');
  const prompts = calls.filter((c) => c.op === 'agentPrompt');
  assert.equal(prompts.length, 2, 'lead received initial prompt + approval result prompt');
  assert.match(prompts[1].text, /Result of the action the user approved/);
  assert.match(prompts[1].text, /redeployed-ok/);
});
