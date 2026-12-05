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
  return { calls, herdr, devices, ports, cards, progress, shipped, discarded, setSnap: (s) => { snap = s; }, getSnap: () => snap, writeReport: (r) => { report = typeof r === 'string' ? r : JSON.stringify(r); } };
}

// One test's runner, with a started job and helpers that move its lead.
async function started(t, over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'neon-herdr-report-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = makeFakeEnv();
  const runner = createHerdrRunner({ dir, herdr: env.herdr, devices: env.devices, ports: env.ports, pollMs: 0, idleSettlePolls: 2, ...over });
  const id = await runner.start({ lane: 'job', request: { text: 'Fix the header chip in neon and check it on a phone', from: 'owner' } });
  await runner.settled(id);
  const lead = () => env.getSnap().agents[0];
  const turn = async () => { lead().agent_status = 'working'; await runner.pollOnce(); lead().agent_status = 'done'; lead().completion_seq += 1; await runner.pollOnce(); };
  const prompts = () => env.calls.filter((c) => c.op === 'agentPrompt').map((c) => c.text);
  return { env, runner, id, lead, turn, prompts, job: () => runner.get(id) };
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
