// The pipeline's real ports (core/pipeline/ports.mjs) against a real git repo, and the two workers (workers.mjs).
// A local stand-in for the device runs each command with bash, so worktrees, diffs, commits and checks are real git.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createPorts } from '../core/pipeline/ports.mjs';
import { createAgentWorker, createTextWorker, parseFiles, parseVerdict } from '../core/pipeline/workers.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { buildChatRunners } from '../core/engines/runners.mjs';
import { setExtraRules } from '../core/policy/policy.mjs';
import { applySecretMarks } from './user-marks.mjs';

const bash = (cmd, cwd) => { const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd }); if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`); return r.stdout; };
function localDevices(home) {
  const wrote = [];
  return { wrote, homeOf: () => home,
    // (NODE_TEST_CONTEXT is the test runner's own: a nested `node --test` that inherits it talks to the outer runner and never finishes.)
    runCommand: async (d, cmd, { timeout = 30000 } = {}) => { const { NODE_TEST_CONTEXT, ...env } = process.env; void NODE_TEST_CONTEXT; const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', timeout, env: { ...env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }); /* no git identity anywhere: commits must still work */ return { ok: r.status === 0, code: r.status ?? 124, output: `${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}` }; },
    readFile: async (d, p) => readFileSync(p, 'utf8'),
    writeFile: async (d, p, content) => { wrote.push(p); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); return { bytes: content.length }; } };
}
// A small repo: package.json with a test script, one module, its test, and an (ignored) node_modules.
function repo(t) {
  const home = mkdtempSync(join(tmpdir(), 'pipeline-ports-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = join(home, 'demo'); mkdirSync(join(r, 'src'), { recursive: true }); mkdirSync(join(r, 'test')); mkdirSync(join(r, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(r, '.gitignore'), 'node_modules\n');
  writeFileSync(join(r, 'src/add.js'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(r, 'test/add.test.js'), "import test from 'node:test'; import assert from 'node:assert'; import { add } from '../src/add.js';\ntest('add', () => assert.equal(add(2, 3), 5));\n");
  writeFileSync(join(r, 'test/greet.test.js'), "import test from 'node:test'; import assert from 'node:assert';\ntest('greet', async () => { const { greet } = await import('../src/greet.js'); assert.equal(greet('Ada'), 'Hello, Ada!'); });\n");
  bash('git init -q -b main && git -c user.name=T -c user.email=t@x add -A && git -c user.name=T -c user.email=t@x commit -q -m init', r);
  return { home, repo: r };
}
const job = (o) => ({ id: 'job-t1', lane: 'job', local: false, ...o });

test('worktree: made from the repo\'s HEAD on its own branch, node_modules linked in and listed as a symlink; bad repos refused', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), ports = createPorts({ devices });
  const w = await ports.worktree.create(job({ repo: r }));
  assert.equal(w.root, `${home}/neon-jobs/job-t1`); assert.equal(w.branch, 'job/job-t1');
  assert.equal(w.base, bash('git rev-parse HEAD', r).trim());
  assert.ok(lstatSync(`${w.root}/node_modules`).isSymbolicLink()); assert.deepEqual(w.symlinks, ['node_modules']);
  assert.equal(bash('git branch --show-current', w.root).trim(), 'job/job-t1');
  await assert.rejects(ports.worktree.create(job({ id: 'job-t2', repo: `${r}/src` })), /is not the top folder of a git repository/);
  await assert.rejects(ports.worktree.create(job({ id: 'job-t3', repo: 'demo' })), /must be an absolute path/);
  await assert.rejects(ports.worktree.create(job({ id: 'job-t4', repo: `${home}/nope` })), /checking .* is a git repository failed/);
  await ports.worktree.discard(job({ worktree: w }));
  assert.equal(existsSync(w.root), false); assert.equal(bash('git branch --list job/job-t1', r).trim(), '');
});

test('apply, diff, commit: only the step\'s files are written and committed; leftovers are cleaned; links and other files refused', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), ports = createPorts({ devices });
  const w = await ports.worktree.create(job({ repo: r })), j = job({ repo: r, worktree: w }), step = { id: 's1', title: 'Add greet', files: ['src/greet.js'] };
  await assert.rejects(ports.apply({ job: j, step, result: { files: [{ path: 'src/add.js', content: 'x' }] } }), /refused: src\/add.js is not one of the step's files/);
  await assert.rejects(ports.apply({ job: j, step: { ...step, files: ['node_modules/dep/x.js'] }, result: { files: [{ path: 'node_modules/dep/x.js', content: 'x' }] } }), /refused/);
  await assert.rejects(ports.apply({ job: j, step: { ...step, files: ['../escape.js'] }, result: { files: [{ path: '../escape.js', content: 'x' }] } }), /refused/);
  assert.deepEqual(devices.wrote, [], 'nothing was written by the refused calls');
  await ports.apply({ job: j, step, result: { files: [{ path: 'src/greet.js', content: 'export const greet = (n) => `Hello, ${n}!`;\n' }] } });
  writeFileSync(`${w.root}/coverage.txt`, 'an artifact a check left behind\n');
  assert.deepEqual((await ports.diff({ job: j })).map((d) => [d.path, d.added, d.removed]), [['coverage.txt', 1, 0], ['src/greet.js', 1, 0]]);
  assert.match(await ports.patch({ job: j }), /\+export const greet/);
  await ports.stepPassed({ job: j, step });
  assert.deepEqual(await ports.diff({ job: j }), [], 'the worktree is back to the step\'s commit');
  assert.equal(existsSync(`${w.root}/coverage.txt`), false);
  assert.equal(bash('git show --name-only --format=%s HEAD', w.root).trim(), 'Neon job job-t1, step s1: Add greet\n\nsrc/greet.js');
  assert.equal(bash('git log -1 --format=%an', w.root).trim(), 'Neon pipeline', 'a repo with no git identity gets the pipeline\'s own');
  assert.ok(existsSync(`${w.root}/node_modules/dep`), 'the ignored node_modules link survives the clean');
  // A unified diff from a worker is checked file by file before it is applied.
  const patch = bash('git diff', (bash(`printf 'export const add = (a, b) => a + b + 0;\\n' > src/add.js`, w.root), w.root)); bash('git checkout -q -- src/add.js', w.root);
  await assert.rejects(ports.apply({ job: j, step, result: { patch } }), /the patch changes src\/add.js, which the step's list doesn't include/);
  await ports.apply({ job: j, step: { ...step, files: ['src/add.js'] }, result: { patch } });
  assert.match(readFileSync(`${w.root}/src/add.js`, 'utf8'), /a \+ b \+ 0/);
});

test('checks run in the worktree and report the exit; a command that reaches for an opt-in secret is refused before it runs', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), ports = createPorts({ devices });
  applySecretMarks({ home });
  t.after(() => setExtraRules(null));
  const w = await ports.worktree.create(job({ repo: r })), j = job({ repo: r, worktree: w });
  const { results } = await ports.checks({ job: j, checks: [{ type: 'command', run: 'node --test test/add.test.js' }, { type: 'command', run: 'node --test test/greet.test.js' }, { type: 'command', run: `cat ${home}/.ssh/id_ed25519` }] });
  assert.deepEqual(results.map((x) => x.exit), [0, 1, 126]);
  assert.match(results[1].output, /greet/); assert.match(results[2].output, /refused by Neon's walls/);
  assert.deepEqual(await ports.repoChecks(j), ['npm test']);
  assert.equal(ports.isWalled('.env', { repo: r }), 'secrets');
});

test('the text worker: files in, full files out in a fixed format, handed in with submit_result; one retry on a bad answer', async () => {
  assert.deepEqual(parseFiles('=== FILE: a.js ===\n```js\nconst a = 1;\n```\n=== END FILE ===\nSUMMARY: set a'), { files: [{ path: 'a.js', content: 'const a = 1;\n' }], summary: 'set a' });
  assert.equal(parseFiles('Sure! Here is the code.'), null);
  assert.deepEqual(parseVerdict('Looks fine. {"verdict":"pass","defects":[]}'), { verdict: 'pass', defects: [] });
  const asked = [], answers = ['Here you go!', '=== FILE: src/greet.js ===\nexport const greet = (n) => `Hello, ${n}!`;\n=== END FILE ===\nSUMMARY: added greet'];
  const fetchImpl = async (url, o) => { const body = JSON.parse(o.body); asked.push(body); return { ok: true, json: async () => ({ choices: [{ message: { content: answers.shift() }, finish_reason: 'stop' }] }) }; };
  const submitted = [];
  const w = createTextWorker({ llm: () => ({ baseUrl: 'http://strata:8085/v1/', model: 'strata' }), readFile: async (d, p) => { if (p.endsWith('greet.js')) throw new Error('no such file'); return 'x'; }, submit: async (scope, name, args) => { submitted.push({ name, args }); return 'ok'; }, fetchImpl });
  const task = { root: '/w', device: 'host', goal: 'greet', step: { id: 's1', title: 'Add greet', spec: 'greet(name)', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test' }] } };
  const res = await w.run({ job: { id: 'j' }, run: { purpose: 'work' }, task, scope: {} }).done;
  assert.deepEqual(res, { ok: true });
  assert.equal(asked.length, 2); assert.equal(asked[0].chat_template_kwargs.enable_thinking, false); assert.equal(asked[0].model, 'strata');
  assert.match(asked[0].messages[1].content, /--- src\/greet.js \(NEW\) ---/);
  assert.match(asked[1].messages.at(-1).content, /not accepted: I could not find any "=== FILE/);
  assert.deepEqual(submitted, [{ name: 'submit_result', args: { summary: 'added greet', files: [{ path: 'src/greet.js', content: 'export const greet = (n) => `Hello, ${n}!`;\n' }] } }]);
  const failing = createTextWorker({ llm: () => ({ baseUrl: 'http://s/v1', model: 'm' }), readFile: async () => 'x', submit: async () => 'ok', fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'no' }, finish_reason: 'stop' }] }) }) });
  assert.match((await failing.run({ job: { id: 'j' }, run: { purpose: 'work' }, task, scope: {} }).done).error, /could not be handed in/);
  assert.match((await failing.run({ job: { id: 'j' }, run: { purpose: 'plan' }, task, scope: {} }).done).error, /a text worker can't do a plan run/);
});

test('the agent worker: the engine starts with the run\'s key and prompt, its end or error ends the run, cancel stops it, configs are cleaned up', async () => {
  const seen = { cleanups: 0 };
  const forRun = (id, tokens) => ({ cleanup: () => { seen.cleanups += 1; }, factories: { codex: () => ({ start(opts) { seen.opts = opts; seen.token = tokens.codex; let stop; const finished = new Promise((r) => { stop = r; });
    return { cancel: () => { seen.cancelled = true; stop('cancelled'); }, events: (async function* () { yield { type: 'run.started' }; const why = await finished; if (why === 'error') yield { type: 'run.error', data: { message: 'quota exceeded' } }; yield { type: 'run.finished' }; })(), finish: stop }; } }) } });
  const w = createAgentWorker({ forRun });
  const task = { root: '/home/owner/neon-jobs/j1', device: 'host', goal: 'g', step: { id: 's1', title: 'T', spec: 'S', files: ['a.js'], checks: [{ type: 'command', run: 'npm test' }] } };
  const h = w.run({ job: { id: 'j1', local: false }, run: { id: 'run-1', purpose: 'work' }, role: { name: 'Codex coder', engine: 'codex', model: 'gpt-6-sol' }, key: 'KEY', task });
  assert.equal(seen.token, 'KEY'); assert.equal(seen.opts.model, 'gpt-6-sol'); assert.equal(seen.opts.dataClass, 'normal');
  assert.match(seen.opts.prompt, /\/home\/owner\/neon-jobs\/j1\/a.js/); assert.match(seen.opts.prompt, /Commands you may run with run_command \(device host; they run from the repo root\): npm test/);
  assert.match(seen.opts.systemPrompt, /You are the Codex coder/);
  h.cancel(); assert.deepEqual(await h.done, { ok: true }); assert.equal(seen.cancelled, true); assert.equal(seen.cleanups, 1);
  const h2 = w.run({ job: { id: 'j1', local: true }, run: { id: 'run-2', purpose: 'review' }, role: { name: 'Reviewer', engine: 'codex', model: 'default' }, key: 'K2', task: { step: task.step, summary: 's', patch: 'diff' } });
  assert.equal(seen.opts.model, undefined, '"default" passes no model flag'); assert.equal(seen.opts.dataClass, 'student');
  seen.opts = null; h2.cancel(); await h2.done;
  assert.throws(() => w.run({ job: { id: 'j' }, run: { id: 'r', purpose: 'work' }, role: { engine: 'local' }, key: 'k', task }), /no agent runner for the local engine/);
});

test('end to end on a real repo: a hand-written 2-step plan, Strata (stand-in) writes, Neon checks in git, Codex (stand-in) reviews, Claude (stand-in) signs off', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), dir = join(home, 'state');
  const keyring = createKeyring(); let pipeline;
  const strata = ['=== FILE: src/greet.js ===\nexport const greet = (n) => `Hello, ${n}!`;\n=== END FILE ===\nSUMMARY: added greet(name)', '=== FILE: README.md ===\n# demo\n\n`greet(name)` says hello.\n=== END FILE ===\nSUMMARY: documented greet'];
  const text = createTextWorker({ llm: () => ({ baseUrl: 'http://strata/v1', model: 'strata' }), readFile: devices.readFile, submit: (s, n, a) => pipeline.mcp.submit(s, n, a), fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: strata.shift() }, finish_reason: 'stop' }] }) }) });
  // Cloud engines stand-in: each run hands in through its own key, the way a real engine would through /mcp/shell.
  const engineRuns = [];
  const forRun = (id, tokens) => ({ cleanup: () => {}, factories: Object.fromEntries(['claude-code', 'codex', 'agy'].map((rid) => [rid, () => ({ start(opts) {
    const key = tokens[rid === 'claude-code' ? 'claude' : rid], scope = keyring.resolve(key).pipeline; engineRuns.push({ rid, purpose: scope.purpose, prompt: opts.prompt });
    const events = (async function* () {
      if (scope.purpose === 'review') { assert.match(opts.prompt, /\+export const greet/); await pipeline.mcp.submit(scope, 'submit_review', { verdict: 'pass', defects: [] }); }
      if (scope.purpose === 'accept') { assert.match(opts.prompt, /read the files in \/.*\/neon-jobs\/job-[a-f0-9]+, not in \/.*\/demo/); await pipeline.mcp.submit(scope, 'submit_acceptance', { accept: true, reasons: 'greet works and is documented' }); }
      yield { type: 'run.finished' };
    })(); return { events, cancel() {} }; } })])) });
  const cards = [];
  const ports = createPorts({ devices, text, agent: createAgentWorker({ forRun }), cards: (c) => { cards.push(c); } });
  pipeline = createPipeline({ dir, store: createPipelineStore({ file: join(home, 'pipeline.json') }), keyring, ports });
  ports.bind(pipeline);
  const id = await pipeline.start({ lane: 'job', request: { text: 'add greet' }, plan: { goal: 'Add greet(name) and document it', repo: r, ship: { profile: 'demo' },
    steps: [{ id: 's1', kind: 'code1', title: 'Add greet', spec: 'export greet(name) returning "Hello, <name>!"', files: ['src/greet.js'], checks: [{ type: 'command', run: 'node --test test/greet.test.js' }] },
      { id: 's2', kind: 'docs', title: 'Document greet', spec: 'A README line about greet', files: ['README.md'], depends_on: ['s1'], checks: [{ type: 'nonempty' }] }],
    final_checks: [{ type: 'command', run: 'npm test' }] } });
  await pipeline.settled(id);
  assert.equal(pipeline.get(id).state, 'awaiting_plan_card'); assert.equal(cards[0].kind, 'plan');
  await pipeline.answer(id, cards[0].id, 'approve');
  await pipeline.settled(id); assert.equal(pipeline.get(id).card.kind, 'permissions'); await pipeline.answer(id, pipeline.get(id).card.id, 'approve'); // every job: its permissions card
  for (let i = 0; i < 50 && !['done', 'failed', 'blocked', 'stopped'].includes(pipeline.get(id).state); i++) { await pipeline.settled(id); await new Promise((res) => setTimeout(res, 20)); }
  const j = pipeline.get(id);
  assert.equal(j.state, 'done', JSON.stringify({ state: j.state, blocked: j.blocked, events: pipeline.events(id).slice(-5) }));
  assert.deepEqual(engineRuns.map((e) => [e.rid, e.purpose]), [['agy', 'review'], ['claude-code', 'accept']], 'Strata\'s step went to Antigravity for review; Claude signed off');
  const root = j.worktree.root;
  assert.equal(bash('git log --format=%s main..HEAD', root).trim(), 'Neon job ' + id + ', step s2: Document greet\nNeon job ' + id + ', step s1: Add greet');
  assert.equal(bash('git show --name-only --format= HEAD~1', root).trim(), 'src/greet.js');
  assert.equal(bash('git status --porcelain', root).trim(), '');
  assert.match(j.outcome.text, new RegExp(`Committed on branch job/${id}`));
  assert.equal(bash('git status --porcelain', r).trim(), '', 'the real checkout was never touched');
});

test('a pipeline run\'s Codex config trusts the gateway on that run\'s own key, and is removed with the run', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'pipeline-forrun-')); t.after(() => rmSync(d, { recursive: true, force: true }));
  const home = join(d, 'home'), cfgDir = join(d, 'cfg'), dataDir = join(d, 'data'); mkdirSync(home); mkdirSync(cfgDir);
  const r = buildChatRunners({ home, dataDir, cwd: join(dataDir, 'cwd'), cfgDir, shellMcp: { url: 'http://127.0.0.1:8791/mcp/shell', tokens: { claude: 'A', codex: 'B', opencode: 'C' } } });
  const { cleanup } = r.forRun('run-7', { claude: 'K', codex: 'K', opencode: 'K', qwen: 'K', agy: 'K', directlocal: 'K' });
  const toml = readFileSync(join(dataDir, 'pipeline-runs/run-7/codex/config.toml'), 'utf8');
  assert.match(toml, /^default_tools_approval_mode = "approve"$/m); // what the key may call is the gateway's scope check (routes/mcp.mjs)
  assert.match(toml, /Bearer K/);
  assert.ok(!/Bearer K/.test(readFileSync(join(dataDir, 'codex-home/config.toml'), 'utf8')), 'the main chat\'s Codex never gets a run\'s key');
  cleanup();
  assert.equal(existsSync(join(dataDir, 'pipeline-runs/run-7')), false); assert.equal(existsSync(join(cfgDir, 'chat-mcp-run-run-7.json')), false);
});

test('checkRepo: the top of a git repo with a commit passes; everything else says what to use instead', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), ports = createPorts({ devices });
  assert.equal(await ports.checkRepo(r), null); assert.equal(await ports.checkRepo(`${r}/`), null);
  assert.match(await ports.checkRepo(`${r}/src`), new RegExp(`folder inside the git repository ${r}, not its top folder\\. .*set repo to ${r}, give every file from there \\(src/\\.\\.\\.\\)`));
  assert.doesNotMatch(await ports.checkRepo(`${r}/src`), /isn't committed/, 'src is committed');
  mkdirSync(join(r, 'sso')); writeFileSync(join(r, 'sso/apply.sh'), 'echo hi\n');
  assert.match(await ports.checkRepo(`${r}/sso`), /sso\/ isn't committed in .*New files there are fine; read existing ones from/);
  assert.match(await ports.checkRepo(`${home}/nope`), /doesn't exist on host/);
  mkdirSync(join(home, 'plain'));
  assert.match(await ports.checkRepo(`${home}/plain`), /isn't inside a git repository/);
  mkdirSync(join(home, 'empty')); bash('git init -q', join(home, 'empty'));
  assert.match(await ports.checkRepo(`${home}/empty`), /has no commits yet/);
  assert.match(await ports.checkRepo('demo'), /must be an absolute path/);
  assert.match(await ports.checkRepo(`${home}/neon-jobs/job-x`), /one of Neon's job working copies/);
});

test('checkCommands: a check whose program isn\'t installed is caught before the card; paths in the copy and shell words are left alone', async (t) => {
  const { home, repo: r } = repo(t), ports = createPorts({ devices: localDevices(home) });
  assert.deepEqual(await ports.checkCommands(['node --test', 'cd src && npm test', 'sh -c \'! grep -r x .\'', './node_modules/.bin/vitest run', 'FOO=1 node x.js']), []);
  const errs = await ports.checkCommands(['no-such-program-xyz --flag', 'no-such-program-xyz again']);
  assert.equal(errs.length, 1); assert.match(errs[0], /`no-such-program-xyz` isn't installed on host, so the check `no-such-program-xyz --flag` could only fail \(exit 127\)/);
  // A folder passed to `node --test` (even without trailing "/") is caught against the repo before the plan card is shown.
  const dirErrs = await ports.checkCommands(['node --test test', 'node --test test/add.test.js', `node --test 'test/*.test.js'`], r);
  assert.equal(dirErrs.length, 1); assert.match(dirErrs[0], /cannot take a folder \(test\) on Node 22.*node --test 'test\/\*\.test\.mjs'/);
});

test('trailing-slash node_modules/ in .gitignore: linked node_modules symlink stays out of diff/patch, survives step clean, and symlink patches report the real reason', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), ports = createPorts({ devices });
  writeFileSync(join(r, '.gitignore'), 'node_modules/\n');
  bash('git -c user.name=T -c user.email=t@x commit -q -am "trailing slash gitignore"', r);
  const w = await ports.worktree.create(job({ repo: r })), j = job({ repo: r, worktree: w }), step = { id: 's1', title: 'Add greet', files: ['src/greet.js'] };
  assert.deepEqual(w.linked, ['node_modules']);
  await ports.apply({ job: j, step, result: { files: [{ path: 'src/greet.js', content: 'export const greet = (n) => `Hello, ${n}!`;\n' }] } });
  writeFileSync(`${w.root}/coverage.txt`, 'leftover\n');
  assert.deepEqual((await ports.diff({ job: j })).map((d) => d.path), ['coverage.txt', 'src/greet.js']);
  assert.doesNotMatch(await ports.patch({ job: j }), /node_modules/);
  assert.doesNotMatch(bash('git status --porcelain', w.root), /^A\s+node_modules/m);
  await ports.stepPassed({ job: j, step });
  assert.deepEqual(await ports.diff({ job: j }), []);
  assert.equal(existsSync(`${w.root}/coverage.txt`), false);
  assert.ok(lstatSync(`${w.root}/node_modules`).isSymbolicLink(), 'node_modules symlink survives git clean even with trailing-slash .gitignore');
  assert.ok(existsSync(`${w.root}/node_modules/dep`));
  const symPatch = `diff --git a/node_modules b/node_modules\ndeleted file mode 120000\n--- a/node_modules\n+++ /dev/null\n@@ -1 +0,0 @@\n-${r}/node_modules\n\\ No newline at end of file\n`;
  await assert.rejects(
    ports.apply({ job: j, step: { ...step, files: ['src/greet.js', 'node_modules'] }, result: { patch: symPatch } }),
    /goes through a symlink in the worktree/,
  );
});

test('apply: a patch the agent already wrote into the copy itself is not applied twice', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), ports = createPorts({ devices });
  const w = await ports.worktree.create(job({ repo: r })), j = job({ repo: r, worktree: w }), step = { id: 's1', title: 'x', files: ['src/add.js'] };
  writeFileSync(join(w.root, 'src/add.js'), 'export const add = (a, b) => a + b + 0;\n');
  const patch = bash('git diff', w.root);
  await ports.apply({ job: j, step, result: { patch } });
  assert.equal(readFileSync(join(w.root, 'src/add.js'), 'utf8'), 'export const add = (a, b) => a + b + 0;\n');
  bash('git checkout -q -- src/add.js', w.root);
  await ports.apply({ job: j, step, result: { patch } });
  assert.equal(readFileSync(join(w.root, 'src/add.js'), 'utf8'), 'export const add = (a, b) => a + b + 0;\n', 'a patch not yet there is applied as before');
});

test('a step\'s commit never trips the device\'s name rule: its message goes in as octal escapes (job-b37d458dc6 was stuck on "step ntfy-token")', async () => {
  const { protectedWhy } = await import('../devices/agents/node/lib/base.mjs');
  const root = '/home/owner/neon-jobs/job-b37d458dc6', cmds = [];
  const devices = { homeOf: () => '/home/owner', runCommand: async (d, cmd, o = {}) => { cmds.push({ cmd, lift: o.lift ?? null }); return { ok: true, code: 0, output: /git diff --numstat/.test(cmd) ? '3\t1\twebapps/src/ChangePasswordForm.js\n' : '' }; } };
  const ports = createPorts({ devices, text: { run() {} }, agent: { run() {} } });
  const job = { id: 'job-b37d458dc6', lane: 'job', repo: '/home/owner/r', worktree: { root, repo: '/home/owner/r' }, grant: { lift: ['webapps/src/ChangePasswordForm.js'] } };
  await ports.stepPassed({ job, step: { id: 'ntfy-token', title: 'ntfy access token end to end', files: ['webapps/src/ChangePasswordForm.js'] } });
  const commit = cmds.find((c) => c.cmd.includes('git commit'));
  assert.deepEqual(commit.lift, { root, paths: ['webapps/src/ChangePasswordForm.js'] }, 'the command carries the job\'s lift for the file it adds');
  assert.equal(protectedWhy(commit.cmd, commit.lift, { command: true }), null, 'the device lets it through');
  assert.ok(!/token/i.test(commit.cmd), 'the step name isn\'t spelled out anywhere in the command');
  const octal = commit.cmd.match(/-m "\$\(printf '([\\0-7]+)'\)"/)[1];
  assert.equal(spawnSync('sh', ['-c', `printf '${octal}'`], { encoding: 'utf8' }).stdout, 'Neon job job-b37d458dc6, step ntfy-token: ntfy access token end to end', 'and git gets the message as written');
});

test('the permissions card\'s push check: can this machine reach the upstream with its login; nothing to check without one', async () => {
  const { createShipper } = await import('../core/pipeline/ship.mjs');
  let reach = true; const seen = [];
  const devices = { runCommand: async (d, cmd) => { seen.push(cmd); if (/branch --show-current/.test(cmd)) return { ok: true, code: 0, output: 'main' }; if (/config 'branch\.main\.remote'/.test(cmd)) return { ok: true, code: 0, output: cmd.includes('/home/owner/norem') ? '' : 'origin' }; if (/ls-remote/.test(cmd)) return reach ? { ok: true, code: 0, output: '' } : { ok: false, code: 128, output: '\n[stderr]\ngit@github.com: Permission denied (publickey).' }; return { ok: true, code: 0, output: '' }; } };
  const sh = createShipper({ devices });
  const job = (repo, ship = { profile: 'x' }) => ({ id: 'job-1', lane: 'job', repo, plan: { ship } });
  assert.deepEqual(await sh.pushAccess(job('/home/owner/demo')), { ok: true, text: 'origin answers with this machine\'s login (main)' });
  assert.match(seen.find((c) => /ls-remote/.test(c)), /GIT_TERMINAL_PROMPT=0 .*BatchMode=yes.*timeout 30 git -C '\/home\/owner\/demo' ls-remote --heads 'origin'/, 'it never waits on a password prompt');
  reach = false;
  const bad = await sh.pushAccess(job('/home/owner/demo'));
  assert.equal(bad.ok, false); assert.match(bad.text, /^origin can't be reached with this machine's login: .*Permission denied \(publickey\)/);
  assert.equal(await sh.pushAccess(job('/home/owner/demo', { profile: 'x', push: false })), null, 'a plan that doesn\'t push has nothing to check');
  assert.deepEqual(await sh.pushAccess(job('/home/owner/norem')), { ok: true, text: 'main doesn\'t track a remote branch, so the job won\'t push' });
});

test('trailing-slash node_modules/ in .gitignore: linked node_modules symlink stays out of diff/patch, survives step clean, and symlink patches report the real reason', async (t) => {
  const { home, repo: r } = repo(t), devices = localDevices(home), ports = createPorts({ devices });
  writeFileSync(join(r, '.gitignore'), 'node_modules/\n');
  bash('git -c user.name=T -c user.email=t@x commit -q -am "trailing slash gitignore"', r);
  const w = await ports.worktree.create(job({ repo: r })), j = job({ repo: r, worktree: w }), step = { id: 's1', title: 'Add greet', files: ['src/greet.js'] };
  assert.deepEqual(w.linked, ['node_modules']);
  await ports.apply({ job: j, step, result: { files: [{ path: 'src/greet.js', content: 'export const greet = (n) => `Hello, ${n}!`;\n' }] } });
  writeFileSync(`${w.root}/coverage.txt`, 'leftover\n');
  assert.deepEqual((await ports.diff({ job: j })).map((d) => d.path), ['coverage.txt', 'src/greet.js']);
  assert.doesNotMatch(await ports.patch({ job: j }), /node_modules/);
  assert.doesNotMatch(bash('git status --porcelain', w.root), /^A\s+node_modules/m);
  await ports.stepPassed({ job: j, step });
  assert.deepEqual(await ports.diff({ job: j }), []);
  assert.equal(existsSync(`${w.root}/coverage.txt`), false);
  assert.ok(lstatSync(`${w.root}/node_modules`).isSymbolicLink(), 'node_modules symlink survives git clean even with trailing-slash .gitignore');
  assert.ok(existsSync(`${w.root}/node_modules/dep`));
  const symPatch = `diff --git a/node_modules b/node_modules\ndeleted file mode 120000\n--- a/node_modules\n+++ /dev/null\n@@ -1 +0,0 @@\n-${r}/node_modules\n\\ No newline at end of file\n`;
  await assert.rejects(
    ports.apply({ job: j, step: { ...step, files: ['src/greet.js', 'node_modules'] }, result: { patch: symPatch } }),
    /goes through a symlink in the worktree/,
  );
});
