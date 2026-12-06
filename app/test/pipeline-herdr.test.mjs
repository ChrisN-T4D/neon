import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createHerdrClient } from '../core/pipeline/herdr-client.mjs';
import { createHerdrRunner, createHybridPipelineControl } from '../core/pipeline/herdr-runner.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { runJobsTool } from '../core/pipeline/jobs-tool.mjs';
import { createPorts } from '../core/pipeline/ports.mjs';
import { createDevices } from '../devices/devices.mjs';
import { exec, liftOf, protectedWhy } from '../devices/agents/node/lib/base.mjs';
import { parseReport, unfinishedOf, unfinishedPrefix } from '../core/pipeline/herdr-report.mjs';

const DONE = { summary: 'The header chip now shows the right job.', asked: [{ item: 'Fix the header chip', status: 'done' }], checks: ['npm test passed'], you_do: [] };
const HALF = { summary: 'The chip is fixed; the phone layout is untouched.', asked: [{ item: 'Fix the header chip', status: 'done' }, { item: 'Check it on a phone', status: 'not_done', note: 'no phone access from here' }], checks: [], you_do: ['Open it on your phone'] };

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
  let report = ''; // the lead's .neon-report.json in its worktree
  let snap = { workspaces: [], tabs: [], panes: [], agents: [] };
  let tree = 'a'.repeat(40); // the git tree a snapshot of the work gives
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
      if (/&& head -c \d+ '\.neon-report\.json'/.test(cmd)) return { ok: true, code: 0, output: report };
      if (cmd.endsWith("rm -f '.neon-report.json'")) report = '';
      if (cmd.includes('git status --porcelain')) return { ok: true, code: 0, output: ' M app/web/projects.js\n' };
      if (cmd.includes('git log --oneline')) return { ok: true, code: 0, output: 'abc1234 Update projects terminal\n' };
      if (cmd.includes('git diff --numstat')) return { ok: true, code: 0, output: '10\t2\tapp/web/projects.js\n' };
      if (cmd.includes('git ls-files --others')) return { ok: true, code: 0, output: '' };
      // what the report check reads
      if (cmd.includes('git write-tree')) return { ok: true, code: 0, output: `${tree}\n` };
      if (cmd.includes('--name-status')) return { ok: true, code: 0, output: 'M\tapp/web/projects.js\n' };
      if (cmd.includes('--literal-pathspecs') && cmd.includes('--numstat')) return { ok: true, code: 0, output: '10\t2\tapp/web/projects.js\n' };
      if (cmd.includes('--literal-pathspecs')) return { ok: true, code: 0, output: '+const chip = job.id;\n' };
      if (cmd.includes('git log --format=%s')) return { ok: true, code: 0, output: 'Update projects terminal\n' };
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
      create: async (job) => ({ device: 'host', repo: job.repo, root: `/home/owner/neon-jobs/${job.id}`, branch: `job/${job.id}`, base: 'deadbeef', baseBranch: 'main', symlinks: [], linked: ['node_modules'] }),
      discard: async (job) => { discarded.push(job.id); },
    },
    ship: async ({ job }) => { shipped.push({ id: job.id, landOnly: !!job.landOnly }); return { ok: true, text: 'Merged and deployed.' }; },
    card: async (c) => { const id = `pcard-${cards.length + 1}`; cards.push({ id, ...c }); return id; },
    progress: (job, change) => progress.push({ id: job.id, state: job.state, change }),
    report: async () => {},
  };
  return { calls, herdr, devices, ports, cards, progress, shipped, discarded, setTree: (c) => { tree = c.repeat(40); }, setSnap: (s) => { snap = s; }, getSnap: () => snap, writeReport: (r) => { report = typeof r === 'string' ? r : JSON.stringify(r); } };
}

// One test's runner, with a started job and helpers that move its lead.
async function started(t, { reviewer = null, ...over } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'neon-herdr-report-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = makeFakeEnv();
  if (reviewer) env.ports.reviewReport = reviewer;
  const runner = createHerdrRunner({ dir, herdr: env.herdr, devices: env.devices, ports: env.ports, pollMs: 0, idleSettlePolls: 2, ...over });
  const id = await runner.start({ lane: 'job', request: { text: 'Fix the header chip in neon and check it on a phone', from: 'owner' } });
  await runner.settled(id);
  const lead = () => env.getSnap().agents[0];
  const turn = async () => { lead().agent_status = 'working'; await runner.pollOnce(); lead().agent_status = 'done'; lead().completion_seq += 1; await runner.pollOnce(); };
  const prompts = () => env.calls.filter((c) => c.op === 'agentPrompt').map((c) => c.text);
  return { dir, env, runner, id, lead, turn, prompts, job: () => runner.get(id) };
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
    env.writeReport(DONE);
    env.getSnap().agents[0].agent_status = 'done';
    env.getSnap().agents[0].completion_seq = 1;
    await runner.pollOnce();
    assert.equal(runner.get(id).state, 'awaiting_ship_card');
    const shipCard = env.cards.at(-1);
    assert.equal(shipCard.kind, 'ship');
    assert.equal(shipCard.data.report.summary, DONE.summary);
    assert.equal(shipCard.data.unfinished, null);
    assert.equal(shipCard.data.screen, '', 'the terminal is not shown when the lead reported');
    assert.deepEqual(shipCard.choices, ['ship', 'skip_ship', 'cancel']);

    await runner.answer(id, shipCard.id, 'change', { note: 'Also add a unit test.' });
    assert.equal(runner.get(id).state, 'working');
    assert.ok(env.calls.some((c) => c.op === 'agentPrompt' && c.text === 'Also add a unit test.'));

    assert.equal(runner.get(id).report, null, 'the old report went with the follow-up');
    env.getSnap().agents[0].agent_status = 'working';
    await runner.pollOnce();
    env.writeReport(DONE);
    env.getSnap().agents[0].agent_status = 'done';
    env.getSnap().agents[0].completion_seq = 2;
    await runner.pollOnce();
    await runner.answer(id, env.cards.at(-1).id, 'ship');
    assert.equal(runner.get(id).state, 'done');
    assert.equal(runner.get(id).outcome.text, 'Merged and deployed.');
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
    await assert.rejects(() => runJobsTool(runner, { action: 'read', job: id }, { local: false }), /This job is private/);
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

test('herdr-runner: the lead is told to report, and a stale report is cleared before it starts', async (t) => {
  const s = await started(t);
  assert.match(s.prompts()[0] ?? '', /\.neon-report\.json/);
  const cmds = s.env.calls.map((c) => c.cmd ?? c.op);
  const hid = cmds.findIndex((c) => c.includes('info/exclude')), dropped = cmds.findIndex((c) => c.endsWith("rm -f '.neon-report.json'"));
  assert.ok(hid >= 0 && dropped > hid && cmds.indexOf('agentStart') > dropped);
});

test('herdr-runner: a lead that stops without a report is asked once, then the card says the job is not finished', async (t) => {
  const s = await started(t);
  const before = s.prompts().length;
  await s.turn(); // for example: it hit a usage limit and just stopped
  assert.equal(s.job().state, 'working');
  assert.equal(s.env.cards.length, 0);
  assert.equal(s.prompts().length, before + 1);
  assert.match(s.prompts().at(-1), /there is no \.neon-report\.json/);
  assert.match(s.prompts().at(-1), /Fix the header chip in neon and check it on a phone/);
  await s.runner.pollOnce(); await s.runner.pollOnce(); // nothing new from the lead yet
  assert.equal(s.job().state, 'working');
  await s.turn();
  assert.equal(s.prompts().length, before + 1, 'asked only once');
  assert.equal(s.job().state, 'awaiting_ship_card');
  const card = s.env.cards.at(-1);
  assert.deepEqual(card.data.unfinished, { reported: false });
  assert.match(card.data.screen, /Tests passed/);
  assert.deepEqual(card.choices, ['finish', 'ship', 'skip_ship', 'cancel']);
  assert.equal(s.runner.status().find((j) => j.id === s.id)?.unfinished, true);
  await s.runner.answer(s.id, card.id, 'ship');
  assert.equal(s.job().state, 'done');
  assert.equal(s.job().outcome.text, 'NOT CONFIRMED FINISHED (the builder left no report). Merged and deployed.');
});

test('herdr-runner: open parts can be sent back to the lead; shipping them anyway is marked not finished', async (t) => {
  const s = await started(t);
  s.lead().agent_status = 'working'; await s.runner.pollOnce();
  s.env.writeReport(HALF); s.lead().agent_status = 'done'; s.lead().completion_seq = 1; await s.runner.pollOnce();
  let card = s.env.cards.at(-1);
  assert.deepEqual(card.data.unfinished, { reported: true, open: 1, total: 2 });
  await s.runner.answer(s.id, card.id, 'finish', { note: 'Try the emulator.' });
  assert.equal(s.job().state, 'working');
  assert.equal(s.job().unfinished, null);
  assert.match(s.prompts().at(-1), /Still open:\n- Check it on a phone \(not done: no phone access from here\)/);
  assert.match(s.prompts().at(-1), /From the person: Try the emulator\./);
  s.lead().agent_status = 'working'; await s.runner.pollOnce();
  s.env.writeReport(HALF); s.lead().agent_status = 'done'; s.lead().completion_seq = 2; await s.runner.pollOnce();
  card = s.env.cards.at(-1);
  await s.runner.answer(s.id, card.id, 'ship');
  assert.equal(s.job().state, 'done');
  assert.equal(s.job().outcome.text, 'NOT FINISHED (1 of 2 parts of the request still open). Merged and deployed.');
  assert.deepEqual(s.job().unfinished, { reported: true, open: 1, total: 2 });
});

test('herdr-runner: a report written after the card is the one shipping goes by', async (t) => {
  const s = await started(t);
  s.lead().agent_status = 'working'; await s.runner.pollOnce();
  s.env.writeReport(DONE); s.lead().agent_status = 'done'; s.lead().completion_seq = 1; await s.runner.pollOnce();
  s.env.writeReport(HALF);
  await s.runner.answer(s.id, s.env.cards.at(-1).id, 'ship');
  assert.match(s.job().outcome.text, /^NOT FINISHED \(1 of 2/);
});

test('herdr-runner: a lead that never reacts to its message does not stay working for good', async (t) => {
  const patient = await started(t);
  for (let i = 0; i < 6; i += 1) await patient.runner.pollOnce();
  assert.equal(patient.job().state, 'working');
  assert.equal(patient.prompts().length, 1);
  const s = await started(t, { quietMs: 0 });
  for (let i = 0; i < 2; i += 1) await s.runner.pollOnce();
  assert.equal(s.prompts().length, 2, 'asked for its report');
  for (let i = 0; i < 2; i += 1) await s.runner.pollOnce();
  assert.equal(s.job().state, 'awaiting_ship_card');
  assert.deepEqual(s.job().unfinished, { reported: false });
});

test('herdr report: only a well-formed report with every part done counts as finished', () => {
  const read = (r) => parseReport(typeof r === 'string' ? r : JSON.stringify(r));
  assert.equal(unfinishedOf(read(DONE).report), null);
  assert.deepEqual(unfinishedOf(read(HALF).report), { reported: true, open: 1, total: 2 });
  assert.deepEqual(unfinishedOf(read({ ...DONE, asked: [{ item: 'x', status: 'Partly', note: 'half' }] }).report), { reported: true, open: 1, total: 1 });
  for (const [bad, why] of [
    ['', /no report was written/],
    ['All done!', /not valid JSON/],
    ['[]', /not a JSON object/],
    [{ asked: DONE.asked }, /no "summary"/],
    [{ summary: 'ok', asked: [] }, /every part of the request/],
    [{ summary: 'ok', asked: [{ item: 'x', status: 'mostly' }] }, /needs a "status"/],
    [{ summary: 'ok', asked: [{ item: 'x', status: 'not_done' }] }, /no "note"/],
    ['x'.repeat(40001), /longer than/],
  ]) {
    const r = read(bad);
    assert.equal(r.report, null);
    assert.match(r.why, why);
    assert.deepEqual(unfinishedOf(r.report), { reported: false });
  }
  assert.equal(unfinishedPrefix(null), '');
});

// The same runner against a real git repo: bash stands in for the device, so the worktree, the ignored report and the commit are real.
function realRepo(t) {
  const home = mkdtempSync(join(tmpdir(), 'neon-herdr-git-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'demo'); mkdirSync(join(repo, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  const run = (cmd, cwd) => { const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd, env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }); return { ok: r.status === 0, code: r.status ?? 124, output: `${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}` }; };
  const git = (cmd, cwd = repo) => { const r = run(cmd, cwd); assert.ok(r.ok, `${cmd}: ${r.output}`); return r.output; };
  git('git init -q -b main && git -c user.name=T -c user.email=t@x add -A && git -c user.name=T -c user.email=t@x commit -q -m init');
  const devices = { homeOf: () => home, runCommand: async (_d, cmd) => run(cmd), readFile: async (_d, f) => readFileSync(f, 'utf8') };
  return { home, repo, devices, git };
}

for (const reported of [true, false]) {
  test(`herdr-runner on real git: uncommitted work beside a linked node_modules ships, ${reported ? 'and the report stays out of it' : 'also with no report at all'}`, async (t) => {
    const { home, repo, devices, git } = realRepo(t);
    const env = makeFakeEnv(), committed = [];
    const ports = { ...createPorts({ devices }), card: env.ports.card, progress: () => {}, report: async () => {}, shipDescribe: () => 'Merge into main.', isWalled: () => null, projectOf: () => null,
      ship: async ({ job }) => { committed.push(git('git show --name-only --format= HEAD', job.worktree.root).trim().split('\n')); return { ok: true, text: 'Merged.' }; } };
    const runner = createHerdrRunner({ dir: join(home, 'state'), herdr: env.herdr, devices, ports, pollMs: 0, idleSettlePolls: 1 });
    const id = await runner.start({ lane: 'job', request: { text: 'Add a second file', from: 'owner', repo } });
    await runner.settled(id);
    assert.equal(runner.get(id).state, 'working', JSON.stringify(runner.get(id).blocked ?? runner.get(id).outcome));
    const root = runner.get(id).worktree.root;
    writeFileSync(join(root, 'b.txt'), 'two\n');
    if (reported) writeFileSync(join(root, '.neon-report.json'), JSON.stringify(DONE));
    const lead = env.getSnap().agents[0];
    for (let turn = 0; turn < 2 && runner.get(id).state === 'working'; turn += 1) {
      lead.agent_status = 'working'; await runner.pollOnce();
      lead.agent_status = 'done'; lead.completion_seq += 1; await runner.pollOnce();
    }
    const card = env.cards.at(-1);
    assert.equal(card.kind, 'ship');
    assert.deepEqual(card.data.files.map((f) => f.path), ['b.txt'], 'neither the report nor node_modules counts as work');
    assert.equal(card.data.dirtyCount, 1);
    assert.equal(!!card.data.unfinished, !reported);
    await runner.answer(id, card.id, 'ship');
    assert.equal(runner.get(id).state, 'done', runner.get(id).outcome?.text ?? JSON.stringify(runner.get(id).blocked));
    assert.deepEqual(committed, [['b.txt']]);
    assert.equal(existsSync(join(root, '.neon-report.json')), reported);
    assert.equal(git('git status --porcelain').trim(), '', 'the checkout itself is untouched');
  });
}

// The runner's own git commands, sent the way live Neon sends them: createDevices, then the host node's rules for `run`
// (devices/agents/node/agent.mjs). Words such as "password" in a request must not make the node refuse a command that
// merely carries them, such as the commit made before shipping.
test('herdr-runner through the node\'s own command rules: the changes are read for the check and a request naming a password still ships', async (t) => {
  const { home, repo, git } = realRepo(t), env = makeFakeEnv(), refused = [], seen = [];
  const shell = { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1' };
  const hub = { registry: { list: () => [{ id: 'host', shell: 'linux', home }] }, online: () => true,
    call: async (_d, op, a) => {
      if (op !== 'run') throw new Error(`unexpected op ${op}`);
      const why = a.cmd.length > 8000 ? 'too long' : protectedWhy(a.cmd, liftOf(a), { command: true });
      if (why) { refused.push(`${why}: ${a.cmd.slice(0, 120)}`); throw Object.assign(new Error(`refused: protected (${why})`), { fromNode: true }); }
      return exec('bash', ['-c', a.cmd], { cwd: home, timeout: a.timeout, env: shell });
    } };
  const devices = createDevices({ home, dataDir: mkdtempSync(join(home, 'data-')), local: null, hub });
  const reviewer = { review: async ({ changes }) => { seen.push(changes); return verdict(); } };
  const ports = { ...createPorts({ devices, reviewer }), card: env.ports.card, progress: () => {}, report: async () => {}, shipDescribe: () => 'Merge into main.', isWalled: () => null, projectOf: () => null, ship: async () => ({ ok: true, text: 'Merged.' }) };
  const runner = createHerdrRunner({ dir: join(home, 'state'), herdr: env.herdr, devices, ports, pollMs: 0, idleSettlePolls: 1 });
  const id = await runner.start({ lane: 'job', request: { text: 'Add a second file and rotate the ntfy password and token', from: 'owner', repo } });
  await runner.settled(id);
  assert.equal(runner.get(id).state, 'working', JSON.stringify(runner.get(id).blocked ?? runner.get(id).outcome));
  const root = runner.get(id).worktree.root;
  writeFileSync(join(root, 'b.txt'), 'two\n');
  writeFileSync(join(root, '.neon-report.json'), JSON.stringify(DONE));
  const lead = env.getSnap().agents[0];
  lead.agent_status = 'working'; await runner.pollOnce();
  lead.agent_status = 'done'; lead.completion_seq += 1; await runner.pollOnce();
  await runner.checked(id); await runner.settled(id);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].paths, ['b.txt']);
  assert.match(seen[0].files[0].diff, /\+two/);
  const card = env.cards.at(-1);
  assert.equal(card.kind, 'ship');
  assert.equal(card.data.review?.status, 'checked', JSON.stringify(card.data.review));
  await runner.answer(id, card.id, 'ship');
  await runner.checked(id); await runner.settled(id);
  assert.equal(runner.get(id).state, 'done', runner.get(id).outcome?.text ?? JSON.stringify(runner.get(id).blocked));
  assert.equal(seen.length, 1, 'nothing changed, so shipping asks no second time');
  assert.equal(git('git status --porcelain', root).trim(), '', 'the work was committed');
  assert.deepEqual(refused, []);
});

// The second model (herdr-review.mjs), stood in for: what it answers is set per test.
const verdict = (over = {}) => ({ status: 'checked', by: { engine: 'agy', label: 'Antigravity', model: 'default' }, cut: [], unsupported: [], unverified: [], missing: [], maybe: [], ...over });
const DISPUTE = { unsupported: [{ n: 1, item: 'Fix the header chip', why: 'The change only adds a comment.' }] };
const answering = (...answers) => { const asked = []; return { asked, review: async (a) => { asked.push(a); const next = answers.length > 1 ? answers.shift() : answers[0]; if (next instanceof Error) throw next; return next; } }; };
// A check that stays running until the test answers it.
const gate = () => { const asked = []; return { asked, review: (a) => new Promise((resolve) => asked.push({ ...a, resolve })) }; };
const until = async (what) => { for (let i = 0; i < 1000; i += 1) { if (what()) return; await new Promise((r) => setImmediate(r)); } assert.fail('it never happened'); };
// The lead works, writes this report and stops.
const reports = async (s, report) => { s.lead().agent_status = 'working'; await s.runner.pollOnce(); s.env.writeReport(report); s.lead().agent_status = 'done'; s.lead().completion_seq += 1; await s.runner.pollOnce(); };

test('report check: a "done" the changes do not show is not finished, whatever the builder says', async (t) => {
  const g = gate();
  const s = await started(t, { reviewer: g.review });
  await reports(s, DONE);
  assert.equal(s.job().state, 'working');
  assert.equal(s.env.cards.length, 0, 'no card until the check answers');
  assert.ok(s.env.progress.some((p) => p.change.type === 'report-checking'));
  assert.equal(s.runner.status().find((j) => j.id === s.id).checking, true);
  await until(() => g.asked.length === 1);
  assert.deepEqual(g.asked[0].report.asked.map((a) => a.item), ['Fix the header chip']);
  assert.deepEqual(g.asked[0].changes.paths, ['app/web/projects.js']);
  assert.equal(g.asked[0].changes.files[0].diff.trim(), '+const chip = job.id;');
  await s.runner.pollOnce(); await s.runner.pollOnce(); // a lead that stays stopped neither gets a card nor a second check
  assert.equal(s.env.cards.length, 0);
  assert.equal(g.asked.length, 1);
  g.asked[0].resolve(verdict(DISPUTE));
  await s.runner.checked(s.id);
  const card = s.env.cards.at(-1);
  assert.equal(s.job().state, 'awaiting_ship_card');
  assert.equal(s.job().checking, null);
  assert.deepEqual(card.data.unfinished, { reported: true, open: 1, total: 1, disputed: 1 });
  assert.equal(card.data.review.unsupported[0].why, 'The change only adds a comment.');
  assert.deepEqual(card.choices, ['finish', 'ship', 'skip_ship', 'cancel']);
  await s.runner.answer(s.id, card.id, 'finish');
  assert.match(s.prompts().at(-1), /second check of the changes does not bear it out[^\n]*:\n- Fix the header chip: The change only adds a comment\./);
  assert.equal(s.job().review, null);
  await reports(s, DONE); // the same claim again, over unchanged work
  await until(() => g.asked.length === 2);
  g.asked[1].resolve(verdict(DISPUTE));
  await s.runner.checked(s.id);
  await s.runner.answer(s.id, s.env.cards.at(-1).id, 'ship');
  assert.equal(s.job().state, 'done');
  assert.equal(s.job().outcome.text, 'NOT FINISHED (1 of 1 parts of the request still open). Merged and deployed.');
});

test('report check: a part of the request left out of the report is not finished either', async (t) => {
  const check = answering(verdict({ missing: [{ what: 'Nothing about the phone', words: 'check it on a phone' }] }));
  const s = await started(t, { reviewer: check.review });
  await reports(s, DONE); await s.runner.checked(s.id);
  const card = s.env.cards.at(-1);
  assert.deepEqual(card.data.unfinished, { reported: true, open: 1, total: 2, missing: 1 });
  await s.runner.answer(s.id, card.id, 'finish');
  assert.match(s.prompts().at(-1), /left out of your report:\n- Nothing about the phone \(the request says: "check it on a phone"\)/);
});

test('report check: a clean result gives an ordinary card and holds for exactly that work and report', async (t) => {
  const check = answering(verdict());
  const s = await started(t, { reviewer: check.review });
  await reports(s, DONE); await s.runner.checked(s.id);
  let card = s.env.cards.at(-1);
  assert.equal(card.data.unfinished, null);
  assert.deepEqual(card.choices, ['ship', 'skip_ship', 'cancel']);
  // A pane waits for input, then the lead stops again with nothing changed: the card returns without a second run.
  const again = async () => { s.lead().agent_status = 'blocked'; await s.runner.pollOnce(); await reports(s, DONE); await s.runner.checked(s.id); };
  await again();
  assert.notEqual(s.env.cards.at(-1).id, card.id);
  assert.equal(s.env.cards.at(-1).kind, 'ship');
  assert.equal(check.asked.length, 1, 'same tree, same report');
  s.env.setTree('b');
  await again();
  assert.equal(check.asked.length, 2, 'the work changed');
  await again();
  assert.equal(check.asked.length, 2);
  await s.runner.markReady(s.id); await s.runner.checked(s.id);
  assert.equal(check.asked.length, 2, 'asking by hand does not repeat a check that answered');
  card = s.env.cards.at(-1);
  await s.runner.answer(s.id, card.id, 'ship');
  assert.equal(s.job().outcome.text, 'Merged and deployed.');
});

test('report check: nothing is claimed done, or there is no report, so no model is asked', async (t) => {
  const check = answering(verdict());
  const s = await started(t, { reviewer: check.review });
  await reports(s, { ...HALF, asked: [HALF.asked[1]] });
  assert.equal(s.job().state, 'awaiting_ship_card');
  assert.equal(s.env.cards.at(-1).data.review, null);
  await s.runner.answer(s.id, s.env.cards.at(-1).id, 'ship');
  assert.equal(check.asked.length, 0);
});

for (const [name, answer, why] of [
  ['says it could not check', { status: 'not_checked', why: 'Antigravity: no answer' }, /no answer/],
  ['fails outright', new Error('the checker crashed'), /the checker crashed/],
]) {
  test(`report check: one that ${name} does not hold the job, and nothing pretends it was checked`, async (t) => {
    const check = answering(answer);
    const s = await started(t, { reviewer: check.review });
    await reports(s, DONE); await s.runner.checked(s.id);
    const card = s.env.cards.at(-1);
    assert.equal(card.kind, 'ship');
    assert.equal(card.data.review.status, 'not_checked');
    assert.match(card.data.review.why, why);
    assert.equal(card.data.unfinished, null);
    await s.runner.markReady(s.id); await s.runner.checked(s.id);
    assert.equal(check.asked.length, 1, 'the card is still up');
    await s.runner.answer(s.id, card.id, 'ship');
    assert.equal(s.job().outcome.text, 'Merged and deployed. No second model checked this report.');
  });
}

for (const [name, act] of [
  ['the builder goes back to work', async (s) => { s.lead().agent_status = 'working'; await s.runner.pollOnce(); }],
  ['a pane waits for input', async (s) => { s.lead().agent_status = 'blocked'; await s.runner.pollOnce(); }],
  ['a message goes to the builder', async (s) => { await s.runner.steer(s.id, { text: 'Also tidy the footer' }); }],
  ['keys go to the builder', async (s) => { await s.runner.steer(s.id, { keys: ['enter'] }); }],
  ['the job is cancelled', async (s) => { await s.runner.cancel(s.id); }],
]) {
  test(`report check: it is dropped when ${name}, and its late answer opens no card`, async (t) => {
    const g = gate();
    const s = await started(t, { reviewer: g.review });
    await reports(s, DONE);
    await until(() => g.asked.length === 1);
    await act(s);
    assert.equal(g.asked[0].signal.aborted, true);
    assert.equal(s.job().checking, null);
    const cards = s.env.cards.length;
    g.asked[0].resolve(verdict());
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
    await s.runner.settled(s.id);
    assert.equal(s.env.cards.length, cards);
    assert.equal(s.job().review, null);
  });
}

test('report check: an empty message to the builder is refused and drops nothing', async (t) => {
  const g = gate();
  const s = await started(t, { reviewer: g.review });
  await reports(s, DONE);
  await until(() => g.asked.length === 1);
  await assert.rejects(() => s.runner.steer(s.id, { text: '  ' }), /Provide text or keys/);
  assert.equal(g.asked[0].signal.aborted, false);
  g.asked[0].resolve(verdict());
  await s.runner.checked(s.id);
  assert.equal(s.env.cards.at(-1).kind, 'ship');
});

test('report check: asked for by hand, the card follows the check even while a pane is busy', async (t) => {
  const g = gate();
  const s = await started(t, { reviewer: g.review });
  s.lead().agent_status = 'working'; await s.runner.pollOnce();
  s.env.writeReport(DONE);
  assert.deepEqual(await s.runner.markReady(s.id), { state: 'working', checking: true });
  await until(() => g.asked.length === 1);
  await s.runner.pollOnce();
  assert.equal(g.asked[0].signal.aborted, false);
  g.asked[0].resolve(verdict());
  await s.runner.checked(s.id);
  assert.equal(s.job().state, 'awaiting_ship_card');
  assert.equal(s.env.cards.at(-1).kind, 'ship');
});

test('report check: a workspace closed meanwhile is said on the card, which offers no sending back', async (t) => {
  const g = gate();
  const s = await started(t, { reviewer: g.review });
  await reports(s, DONE);
  await until(() => g.asked.length === 1);
  s.env.setSnap({ workspaces: [], tabs: [], panes: [], agents: [] });
  await s.runner.pollOnce();
  assert.equal(g.asked[0].signal.aborted, false);
  g.asked[0].resolve(verdict(DISPUTE));
  await s.runner.checked(s.id);
  const card = s.env.cards.at(-1);
  assert.match(card.data.note, /workspace was closed/);
  assert.deepEqual(card.choices, ['ship', 'skip_ship', 'cancel']);
});

test('report check: work that changed after the check is said to be unchecked, and what it disputed still counts', async (t) => {
  for (const [found, outcome] of [
    [{}, 'Merged and deployed. The work changed after the second check, so the newest changes were not checked.'],
    [DISPUTE, 'NOT FINISHED (1 of 1 parts of the request still open). Merged and deployed. The work changed after the second check, so the newest changes were not checked.'],
  ]) {
    const s = await started(t, { reviewer: answering(verdict(found)).review });
    await reports(s, DONE); await s.runner.checked(s.id);
    s.env.setTree('c');
    await s.runner.answer(s.id, s.env.cards.at(-1).id, 'ship');
    assert.equal(s.job().outcome.text, outcome);
  }
});

test('report check: a report rewritten after the card does not inherit the old result', async (t) => {
  const s = await started(t, { reviewer: answering(verdict()).review });
  await reports(s, DONE); await s.runner.checked(s.id);
  s.env.writeReport({ ...DONE, asked: [...DONE.asked, { item: 'And the footer', status: 'done' }] });
  await s.runner.answer(s.id, s.env.cards.at(-1).id, 'ship');
  assert.match(s.job().outcome.text, /not checked/i);
});

test('report check: a restart of Neon in the middle of one runs it again', async (t) => {
  const g = gate();
  const s = await started(t, { reviewer: g.review });
  await reports(s, DONE);
  await until(() => g.asked.length === 1);
  const check = answering(verdict(DISPUTE));
  s.env.ports.reviewReport = check.review;
  const next = createHerdrRunner({ dir: s.dir, herdr: s.env.herdr, devices: s.env.devices, ports: s.env.ports, pollMs: 0, idleSettlePolls: 2 });
  await next.resumeAll();
  assert.equal(next.get(s.id).checking, null);
  for (let i = 0; i < 3; i += 1) await next.pollOnce();
  await next.checked(s.id);
  assert.equal(check.asked.length, 1);
  assert.equal(next.get(s.id).state, 'awaiting_ship_card');
  assert.deepEqual(s.env.cards.at(-1).data.unfinished, { reported: true, open: 1, total: 1, disputed: 1 });
});

test('report check: the jobs tool says a check is running instead of claiming a card is open', async (t) => {
  const g = gate();
  const s = await started(t, { reviewer: g.review });
  const control = { get: () => s.job(), list: () => [s.job()], markReady: (id) => s.runner.markReady(id), events: () => [] };
  s.lead().agent_status = 'working'; await s.runner.pollOnce();
  s.env.writeReport(DONE);
  assert.match(await runJobsTool(control, { action: 'ready', job: s.id }, { local: true }), /second model is checking/);
  const during = JSON.parse(await runJobsTool(control, { action: 'get', job: s.id }, { local: true }));
  assert.equal(during.stateText, 'having its report checked against the changes');
  assert.equal(during.reportCheck, null);
  await until(() => g.asked.length === 1);
  g.asked[0].resolve(verdict(DISPUTE));
  await s.runner.checked(s.id);
  const after = JSON.parse(await runJobsTool(control, { action: 'get', job: s.id }, { local: true }));
  assert.equal(after.reportCheck.unsupported.length, 1);
  assert.equal(after.reportCheck.key, undefined);
  assert.equal(after.unfinished.disputed, 1);
});
