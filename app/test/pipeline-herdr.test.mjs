import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createHerdrClient } from '../core/pipeline/herdr-client.mjs';
import { createHerdrRunner, createHybridPipelineControl } from '../core/pipeline/herdr-runner.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { runJobsTool } from '../core/pipeline/jobs-tool.mjs';

test('herdr-client speaks protocol 22 NDJSON over Unix socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-herdr-sock-'));
  const sock = join(dir, 'herdr.sock');
  const seen = [];
  const srv = createServer((conn) => {
    let buf = '';
    conn.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const req = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        seen.push(req);
        if (req.method === 'ping') conn.write(`${JSON.stringify({ id: req.id, result: { type: 'pong', version: '0.9.5', protocol: 22 } })}\n`);
        else if (req.method === 'session.snapshot') conn.write(`${JSON.stringify({ id: req.id, result: { type: 'session_snapshot', snapshot: { workspaces: [], tabs: [], panes: [], agents: [] } } })}\n`);
        else conn.write(`${JSON.stringify({ id: req.id, error: { code: 'bad_req', message: 'boom' } })}\n`);
      }
    });
  });
  await new Promise((r) => srv.listen(sock, r));
  try {
    const client = createHerdrClient({ socketPath: sock });
    assert.equal(client.available(), true);
    const pong = await client.ping();
    assert.equal(pong.version, '0.9.5');
    const snap = await client.snapshot();
    assert.deepEqual(snap.workspaces, []);
    await assert.rejects(() => client.call('nope', {}), /bad_req: boom/);
    assert.equal(seen.length, 3);
  } finally {
    await new Promise((r) => srv.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeEnv() {
  const calls = [];
  let snap = { workspaces: [], tabs: [], panes: [], agents: [] };
  const herdr = {
    snapshot: async () => snap,
    workspaceCreate: async (p) => {
      calls.push({ op: 'workspaceCreate', ...p });
      snap = {
        workspaces: [{ workspace_id: 'w1', label: p.label, agent_status: 'idle' }],
        tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1' }],
        panes: [{ pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1', agent: 'claude', display_agent: 'Claude', agent_status: 'idle' }],
        agents: [{ pane_id: 'w1:p1', workspace_id: 'w1', name: null, agent: 'claude', display_agent: 'Claude', agent_status: 'idle', completion_seq: 0, state_change_seq: 1 }],
      };
      return { workspace: { workspace_id: 'w1' }, tab: { tab_id: 'w1:t1' }, root_pane: { pane_id: 'w1:p1' } };
    },
    workspaceClose: async (ws) => { calls.push({ op: 'workspaceClose', ws }); snap = { workspaces: [], tabs: [], panes: [], agents: [] }; return { type: 'ok' }; },
    workspaceFocus: async (ws) => { calls.push({ op: 'workspaceFocus', ws }); return { type: 'ok' }; },
    agentStart: async (p) => { calls.push({ op: 'agentStart', ...p }); snap.agents[0].name = p.name; snap.agents[0].agent = p.kind; snap.agents[0].display_agent = p.kind; return { agent: snap.agents[0] }; },
    agentPrompt: async (target, text) => { calls.push({ op: 'agentPrompt', target, text }); return { agent: snap.agents[0] }; },
    paneRead: async (paneId, opts) => { calls.push({ op: 'paneRead', paneId, opts }); return { pane_id: paneId, text: 'Tests passed (12/12).\nReady to ship.', truncated: false }; },
    paneSendText: async (paneId, text) => { calls.push({ op: 'paneSendText', paneId, text }); return { type: 'ok' }; },
    paneSendKeys: async (paneId, keys) => { calls.push({ op: 'paneSendKeys', paneId, keys }); return { type: 'ok' }; },
  };
  const devices = {
    homeOf: () => '/home/owner',
    runCommand: async (_d, cmd) => {
      calls.push({ op: 'sh', cmd });
      if (cmd.includes('git status --porcelain')) return { ok: true, code: 0, output: ' M app/web/projects.js\n' };
      if (cmd.includes('git log --oneline')) return { ok: true, code: 0, output: 'abc1234 Update projects terminal\n' };
      if (cmd.includes('git diff --numstat')) return { ok: true, code: 0, output: '10\t2\tapp/web/projects.js\n' };
      if (cmd.includes('git ls-files --others')) return { ok: true, code: 0, output: '' };
      return { ok: true, code: 0, output: '' };
    },
  };
  const cards = [], progress = [], shipped = [], discarded = [];
  const ports = {
    projectOf: (r) => (r === '/home/owner/neon' ? 'neon' : r === '/home/owner/batch-grader' ? 'batch-grader' : null),
    isWalled: (_p, job) => (job.repo?.includes('batch-grader') ? 'student data' : null),
    checkRepo: async (r) => (r.startsWith('/home/owner/') ? null : 'bad repo'),
    shipDescribe: () => 'Merge into main and deploy.',
    worktree: {
      create: async (job) => ({ device: 'mainhost', repo: job.repo, root: `/home/owner/neon-jobs/${job.id}`, branch: `job/${job.id}`, base: 'deadbeef', baseBranch: 'main', symlinks: [], linked: ['node_modules'] }),
      discard: async (job) => { discarded.push(job.id); },
    },
    ship: async ({ job }) => { shipped.push({ id: job.id, landOnly: !!job.landOnly }); return { ok: true, text: 'Merged and deployed.' }; },
    card: async (c) => { const id = `pcard-${cards.length + 1}`; cards.push({ id, ...c }); return id; },
    progress: (job, change) => progress.push({ id: job.id, state: job.state, change }),
    report: async () => {},
  };
  return { calls, herdr, devices, ports, cards, progress, shipped, discarded, setSnap: (s) => { snap = s; }, getSnap: () => snap };
}

test('herdr-runner: stamps projectId, detects blocked/done, steers from ship card, then ships', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-herdr-run-'));
  try {
    const env = makeFakeEnv();
    const runner = createHerdrRunner({ dir, herdr: env.herdr, devices: env.devices, ports: env.ports, pollMs: 0, idleSettlePolls: 2 });
    const id = await runner.start({ lane: 'job', request: { text: 'Fix the header chip in neon', from: 'owner' } });
    await runner.settled(id);

    const job = runner.get(id);
    assert.equal(job.state, 'working');
    assert.equal(job.repo, '/home/owner/neon');
    assert.equal(job.projectId, 'neon');
    assert.equal(job.herdr.leadKind, 'claude');

    env.getSnap().agents[0].agent_status = 'working';
    await runner.pollOnce();
    env.getSnap().agents[0].agent_status = 'blocked';
    env.getSnap().agents[0].state_change_seq = 2;
    await runner.pollOnce();
    assert.equal(runner.get(id).state, 'blocked');
    assert.ok(env.progress.some((p) => p.change.type === 'herdr-blocked'));

    await runner.steer(id, { text: 'yes' });
    assert.equal(runner.get(id).state, 'working');

    env.getSnap().agents[0].agent_status = 'working';
    await runner.pollOnce();
    env.getSnap().agents[0].agent_status = 'done';
    env.getSnap().agents[0].completion_seq = 1;
    await runner.pollOnce();
    assert.equal(runner.get(id).state, 'awaiting_ship_card');
    const shipCard = env.cards.at(-1);
    assert.equal(shipCard.kind, 'ship');

    await runner.answer(id, shipCard.id, 'change', { note: 'Also add a unit test.' });
    assert.equal(runner.get(id).state, 'working');
    assert.ok(env.calls.some((c) => c.op === 'agentPrompt' && c.text === 'Also add a unit test.'));

    env.getSnap().agents[0].agent_status = 'working';
    await runner.pollOnce();
    env.getSnap().agents[0].agent_status = 'done';
    env.getSnap().agents[0].completion_seq = 2;
    await runner.pollOnce();
    await runner.answer(id, env.cards.at(-1).id, 'ship');
    assert.equal(runner.get(id).state, 'done');
    assert.equal(env.shipped.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('herdr-runner: student-data repo forces local opencode and hides from cloud chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-herdr-local-'));
  try {
    const env = makeFakeEnv();
    const runner = createHerdrRunner({ dir, herdr: env.herdr, devices: env.devices, ports: env.ports, pollMs: 0, profiles: { '/home/owner/batch-grader': { kind: 'compose', service: 'grader-engine', label: 'Batch grader' } } }); // a repo listed in this install's ship profiles
    const id = await runner.start({ lane: 'job', request: { text: 'Update rubric parser in batch-grader', from: 'owner' } });
    await runner.settled(id);

    assert.equal(runner.get(id).local, true);
    assert.equal(runner.get(id).herdr.leadKind, 'opencode');
    await assert.rejects(() => runJobsTool(runner, { action: 'read', job: id }, { local: false }), /student data/);
    const out = JSON.parse(await runJobsTool(runner, { action: 'read', job: id }, { local: true }));
    assert.match(out.output, /Tests passed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hybrid control: routes brainstorm build card into Herdr and forwards project focus', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-herdr-hybrid-'));
  try {
    const env = makeFakeEnv();
    const herdrRunner = createHerdrRunner({ dir, herdr: env.herdr, devices: env.devices, ports: env.ports, pollMs: 0 });
    let ended = false;
    const legacy = {
      get: (id) => (id === 'job-bs1' ? { id: 'job-bs1', lane: 'brainstorm', state: 'awaiting_build_card', local: false, request: { from: 'owner', text: 'idea' }, brief: { goal: 'Add widget in neon', decided: ['use CSS'], open: [] } } : null),
      endBrainstorm: async () => { ended = true; },
      list: () => [],
      status: () => [],
    };
    const hybrid = createHybridPipelineControl({ herdr: herdrRunner, legacy });
    await hybrid.answer('job-bs1', 'card-1', 'job');
    assert.equal(ended, true);
    const j = herdrRunner.list()[0];
    await herdrRunner.settled(j.id);
    const focus = await hybrid.focusWorkspace(j.id);
    assert.equal(focus.projectId, 'neon');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
