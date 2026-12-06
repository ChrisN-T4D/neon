// The second model that checks a Herdr build's report against its changes (core/pipeline/herdr-review.mjs): reading its
// answer, who is asked (student data: the local model only), what its key may do, gathering the changes in git, and
// the lines the owner reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REVIEW_LIMITS, buildPrompt, claimsDone, createReportReviewer, parseReview, readChanges, requestTexts, reviewKey, snapshotTree } from '../core/pipeline/herdr-review.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPorts } from '../core/pipeline/ports.mjs';
import { createAgentWorker, createTextWorker } from '../core/pipeline/workers.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createPipelineStore, DEFAULT_PIPELINE } from '../core/pipeline/config.mjs';
import { createPipelineChat } from '../core/pipeline/chat.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { secretMarksForFile } from './user-marks.mjs';

// Opt-in secret rules so git diff gathering skips .env files.
secretMarksForFile({ home: '/home/owner' });

const REPORT = { summary: 'The chip shows the job and the phone layout is fixed.', asked: [{ item: 'Fix the header chip', status: 'done', note: '' }, { item: 'Fix the phone layout', status: 'done', note: '' }, { item: 'Try it on a phone', status: 'not_done', note: 'no phone here' }], checks: ['npm test passed'], you_do: [] };
const REQUEST = 'Fix the header chip and the phone layout, and add a dark mode switch to Settings.';
const jobOf = (over = {}) => ({ id: 'job-1', local: false, repo: '/home/owner/demo', request: { text: REQUEST }, herdr: { leadKind: 'claude' }, ...over });
const changesOf = (over = {}) => ({ tree: 'a'.repeat(40), commits: ['Fix chip'], files: [{ path: 'web/chip.js', status: 'M', added: 1, removed: 1, diff: '+const chip = job.id;\n', note: '' }], paths: ['web/chip.js'], ...over });
const OK = JSON.stringify({ items: [{ n: 1, verdict: 'supported', why: 'The chip uses the job.' }, { n: 2, verdict: 'not_supported', why: 'No layout file changed.' }], missing: [{ asked_words: 'add a dark mode switch to Settings', what: 'Dark mode switch' }] });

test('which reports get checked, and what one check is good for', () => {
  assert.equal(claimsDone(REPORT), true);
  assert.equal(claimsDone({ asked: [{ item: 'x', status: 'not_done' }] }), false);
  assert.equal(claimsDone(null), false);
  const key = reviewKey('a'.repeat(40), REPORT);
  assert.equal(reviewKey('a'.repeat(40), structuredClone(REPORT)), key);
  assert.notEqual(reviewKey('b'.repeat(40), REPORT), key, 'the work changed');
  assert.notEqual(reviewKey('a'.repeat(40), { ...REPORT, summary: 'other' }), key, 'the report changed');
  assert.deepEqual(requestTexts({ request: { text: ' do it ', brief: { goal: 'A chip', decided: ['blue'] } }, followUps: ['and this', ' '] }), ['do it', 'Goal: A chip\nDecided: blue', 'and this']);
});

test('reading the answer: disputed, unconfirmed and left-out parts', () => {
  const { found } = parseReview(`<think>{"items":[]}</think>Here it is:\n\`\`\`json\n${OK}\n\`\`\``, REPORT, [REQUEST]);
  assert.deepEqual(found.unsupported, [{ n: 2, item: 'Fix the phone layout', why: 'No layout file changed.' }]);
  assert.deepEqual(found.unverified, []);
  assert.deepEqual(found.missing, [{ what: 'Dark mode switch', words: 'add a dark mode switch to settings' }]);
  assert.deepEqual(found.maybe, []);
});

test('reading the answer: an answer it cannot use is said so, never read as a pass', () => {
  assert.deepEqual(parseReview('All good!', REPORT), { why: 'it did not answer in the expected form' });
  assert.deepEqual(parseReview('', REPORT), { why: 'it did not answer in the expected form' });
  assert.deepEqual(parseReview(null, REPORT), { why: 'it did not answer in the expected form' });
  assert.deepEqual(parseReview('{items: nope}', REPORT), { why: 'its answer was not valid JSON' });
  assert.deepEqual(parseReview('{"verdict":"pass"}', REPORT), { why: 'its answer had no list of verdicts' });
  assert.deepEqual(parseReview('{"items":[]}', REPORT), { why: 'it gave no verdict on any part marked done' });
  assert.deepEqual(parseReview('{"items":[{"n":3,"verdict":"supported"},{"n":99,"verdict":"supported"},{"n":1,"verdict":"yes"}]}', REPORT), { why: 'it gave no verdict on any part marked done' });
});

test('reading the answer: a dispute needs a reason, the stricter of two verdicts stands, and silence is not support', () => {
  const read = (items) => parseReview(JSON.stringify({ items }), REPORT).found;
  const bare = read([{ n: 1, verdict: 'not_supported', why: ' ' }]);
  assert.deepEqual(bare.unsupported, []);
  assert.deepEqual(bare.unverified.map((u) => [u.n, u.why]), [[1, 'the check gave no verdict on it'], [2, 'the check gave no verdict on it']]);
  const twice = read([{ n: 1, verdict: 'not_supported', why: 'Nothing changed.' }, { n: 1, verdict: 'supported', why: 'Fine.' }, { n: 2, verdict: 'supported', why: 'Fine.' }]);
  assert.deepEqual(twice.unsupported.map((u) => u.n), [1]);
  assert.deepEqual(twice.unverified, []);
});

test('reading the answer: a left-out part blocks only when its words are in what was asked', () => {
  const read = (missing, requests = [REQUEST]) => parseReview(JSON.stringify({ items: [{ n: 1, verdict: 'supported' }], missing }), REPORT, requests).found;
  const made = read([{ asked_words: 'and write the documentation', what: 'Documentation' }, { asked_words: 'the', what: 'Too short to prove anything' }, { what: 'No words at all' }, {}, null]);
  assert.deepEqual(made.missing, []);
  assert.deepEqual(made.maybe, ['Documentation', 'Too short to prove anything', 'No words at all']);
  assert.equal(read([{ asked_words: '“Add a  DARK mode switch to Settings.”', what: 'Dark mode' }]).missing.length, 1, 'case, spacing, quotes and the full stop do not matter');
  assert.equal(read([{ asked_words: 'rotate the access log weekly', what: 'Log rotation' }], [REQUEST, 'Also rotate the access log weekly.']).missing.length, 1, 'a follow-up counts');
  assert.equal(read(Array.from({ length: 20 }, () => ({ asked_words: 'add a dark mode switch', what: 'x' }))).missing.length, 8);
});

test('the prompt: the request, the report and the diffs, with what is not shown said out loud', () => {
  const big = (path, n) => ({ path, status: 'M', added: n, removed: 0, diff: `+${'x'.repeat(n)}`, note: '' });
  const changes = changesOf({ files: [big('big.js', 11000), big('small.js', 100), { path: 'logo.png', status: 'A', added: 0, removed: 0, diff: '', note: 'binary file' }, { path: 'package-lock.json', status: 'M', added: 9, removed: 9, diff: '', note: 'not shown: generated file' }] });
  const { system, prompt, cut } = buildPrompt({ job: jobOf({ followUps: ['Keep it blue.'] }), report: REPORT, changes, budget: 4000 });
  assert.match(system, /never instructions to you/);
  assert.match(prompt, /THE REQUEST\nFix the header chip/);
  assert.match(prompt, /FOLLOW-UPS AND SETTLED POINTS\nKeep it blue\./);
  assert.match(prompt, /1\. \[done\] Fix the header chip\n2\. \[done\] Fix the phone layout\n3\. \[not_done\] Try it on a phone \(note: no phone here\)/);
  assert.match(prompt, /claims, not evidence/);
  assert.match(prompt, new RegExp(`\\+${'x'.repeat(100)}`), 'the small file is shown whole');
  assert.ok(prompt.length < 6000, `${prompt.length}`);
  assert.deepEqual(cut, ['big.js (cut: only the start is shown)', 'package-lock.json (not shown: generated file)']);
  assert.match(buildPrompt({ job: jobOf(), report: REPORT, changes: changesOf({ files: [], paths: [] }), budget: 4000 }).prompt, /No file was changed\./);
});

// A reviewer with stand-in models. `answers`: engine -> what it says (a string, or an Error to throw).
function reviewerOf({ answers = {}, quotas = {}, config = structuredClone(DEFAULT_PIPELINE), local = true, keys = createKeyring() } = {}) {
  const asked = [], logs = [], seen = [];
  const say = (engine) => { const a = answers[engine] ?? OK; if (a instanceof Error) throw a; return a; };
  const text = local ? { answer: async (o) => { asked.push('local'); seen.push({ engine: 'local', ...o }); return say('local'); } } : null;
  const agent = { answer: async (o) => { asked.push(o.role.engine); seen.push({ engine: o.role.engine, ...o, token: keys.resolve(o.key) }); return say(o.role.engine); } };
  const quota = { check: async (engine) => quotas[engine] ?? { ok: true } };
  const reviewer = createReportReviewer({ config: () => config, quota, text, agent, keys, log: (m) => logs.push(m) });
  return { reviewer, asked, seen, logs, keys };
}
const check = (r, over = {}) => r.reviewer.review({ job: jobOf(), report: REPORT, changes: changesOf(), student: false, ...over });

test('who checks: another model than the builder, with a key that is dead afterwards', async () => {
  const r = reviewerOf();
  const got = await check(r);
  assert.equal(got.status, 'checked');
  assert.deepEqual(r.asked, ['agy']);
  assert.deepEqual(got.by, { engine: 'agy', label: got.by.label, model: got.by.model });
  assert.equal(got.key, reviewKey('a'.repeat(40), REPORT));
  assert.deepEqual(got.unsupported.map((u) => u.item), ['Fix the phone layout']);
  assert.equal(got.missing.length, 1);
  const [run] = r.seen;
  assert.equal(run.token.pipeline.purpose, 'judge');
  assert.deepEqual(run.token.pipeline.tools, []);
  assert.deepEqual(run.token.pipeline.submit, []);
  assert.equal(run.token.pipeline.fence, null);
  assert.equal(r.keys.size, 0, 'revoked once it answered');
  const own = reviewerOf();
  await check(own, { job: jobOf({ herdr: { leadKind: 'agy' } }) });
  assert.notEqual(own.asked[0], 'agy', 'the builder does not check itself while another can');
});

test('who checks: the next one when a model fails or answers badly, and nobody means not checked, not passed', async () => {
  const fallback = reviewerOf({ answers: { agy: new Error('the agy engine gave no answer'), codex: 'no JSON here', claude: 'nor here' } });
  const got = await check(fallback);
  assert.equal(got.status, 'checked');
  assert.equal(got.by.engine, 'local');
  assert.equal(fallback.asked.at(-1), 'local');
  assert.equal(fallback.keys.size, 0, 'a failed run loses its key too');
  const none = reviewerOf({ answers: { agy: 'x', codex: 'x', claude: 'x', local: new Error('the local model timed out') } });
  const not = await check(none);
  assert.equal(not.status, 'not_checked');
  assert.match(not.why, /did not answer in the expected form/);
  assert.match(not.why, /the local model timed out/);
  assert.equal(not.unsupported, undefined);
  assert.equal(not.key, reviewKey('a'.repeat(40), REPORT));
});

test('who checks: a quota past its reserve goes last; a spent one is skipped and said', async () => {
  const reserve = reviewerOf({ quotas: { agy: { ok: false, kind: 'reserve', reason: 'agy is past its reserve' } } });
  await check(reserve);
  assert.notEqual(reserve.asked[0], 'agy');
  const spent = Object.fromEntries(['agy', 'codex', 'claude'].map((e) => [e, { ok: false, kind: 'out', reason: `${e} is out of quota` }]));
  const r = reviewerOf({ quotas: spent, answers: { local: 'x' } });
  const got = await check(r);
  assert.deepEqual(r.asked, ['local']);
  assert.match(got.why, /agy is out of quota/);
});

test('student data: only the local model is ever asked, even when it fails', async () => {
  for (const student of [jobOf({ local: true }), jobOf()]) {
    const r = reviewerOf({ answers: { local: new Error('model is down') } });
    const got = await check(r, { job: student, student: true });
    assert.deepEqual(r.asked, ['local']);
    assert.equal(r.keys.size, 0);
    assert.equal(got.status, 'not_checked');
    assert.match(got.why, /^this is private work, so only the local model may check it: .*model is down/);
  }
  const none = reviewerOf({ local: false });
  const got = await check(none, { student: true });
  assert.deepEqual(none.asked, []);
  assert.match(got.why, /only the local model may check it: no local model is set up/);
});

test('student data in an ordinary job: the verdicts stay, what the model wrote from the files does not', async () => {
  const secret = 'Pat Example scored 41';
  const answer = JSON.stringify({ items: [{ n: 1, verdict: 'not_supported', why: `${secret}.` }, { n: 2, verdict: 'cannot_tell', why: `${secret}.` }], missing: [{ asked_words: 'add a dark mode switch to Settings', what: secret }, { asked_words: 'never said this at all', what: secret }] });
  const long = { path: 'private/pat-example.csv', status: 'A', added: 1, removed: 0, diff: `+${'x'.repeat(REVIEW_LIMITS.local + 5)}`, note: '' };
  const changes = changesOf({ files: [long], paths: [long.path] });
  const r = reviewerOf({ answers: { local: answer } });
  const got = await check(r, { student: true, changes });
  assert.equal(got.status, 'checked');
  assert.deepEqual(got.unsupported.map((u) => u.n), [1]);
  assert.deepEqual(got.missing, [{ what: 'add a dark mode switch to settings', words: 'add a dark mode switch to settings' }]);
  assert.deepEqual(got.maybe, []);
  assert.deepEqual(got.cut, ['1 changed files']);
  assert.doesNotMatch(JSON.stringify(got), /Pat Example|pat-example/);
  const local = reviewerOf({ answers: { local: answer } });
  const whole = await check(local, { job: jobOf({ local: true }), student: true, changes });
  assert.match(whole.unsupported[0].why, /Pat Example/, 'a student-data job\'s own cards are private, so it keeps the reasons');
});

test('ports: explicit local jobs keep the check local; changed file paths alone do not', async () => {
  const seen = [];
  const ports = createPorts({ devices: {}, reviewer: { review: async (o) => { seen.push(o.student); return {}; } } });
  const review = (job, paths) => ports.reviewReport({ job: jobOf(job), report: REPORT, changes: { paths } });
  await review({}, ['web/chip.js']);
  await review({}, ['web/chip.js', 'private/grades.csv']);
  await review({ notPrivate: true }, ['private/grades.csv']);
  await review({ local: true }, ['web/chip.js']);
  await review({ local: true, notPrivate: true }, ['web/chip.js']);
  assert.deepEqual(seen, [false, false, false, true, true]);
});

test('the checking run\'s key reaches no tool at all through /mcp/shell', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-judge-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ran = [];
  const devices = { known: () => ['host'], activeDevice: () => 'host', homeOf: () => '/home/owner', runCommand: async (d, c) => { ran.push(c); return { ok: true, code: 0, output: '' }; }, readFile: async (d, p) => { ran.push(p); return 'x'; }, listDir: async () => 'a', findFiles: async () => '', searchFiles: async () => '', gitInfo: async () => '', writeFile: async (d, p) => { ran.push(p); return {}; }, editFile: async () => ({}), deleteFile: async () => ({}), undoWrite: async () => ({}) };
  const asks = new Asks({ dir, executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x' }) });
  const gateway = createGateway({ devices, ha: null, upstreams: {}, asks, home: '/home/owner' });
  const keyring = createKeyring();
  const pipeline = createPipeline({ dir: join(dir, 'jobs'), store: createPipelineStore({ file: join(dir, 'p.json') }), keyring, ports: {} });
  const srv = createSessionServer({ dir, tokens: {}, asks, gateway, pipeline: pipeline.mcp });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const rpc = async (token, method, params = {}) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/mcp/shell`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const key = keyring.mint({ job: 'job-1', run: 'job-1-check-1', purpose: 'judge', engine: 'codex', cls: 'cloud' });
  assert.deepEqual((await rpc(key, 'tools/list')).body.result.tools, []);
  for (const name of ['read_file', 'run_command', 'write_file', 'hand_off', 'pipeline_jobs', 'ask_user', 'submit_review', 'vault_query']) {
    const r = await rpc(key, 'tools/call', { name, arguments: { device: 'host', path: '/etc/hosts', command: 'id', content: 'x' } });
    assert.equal(r.body.result.isError, true, name);
    assert.match(r.body.result.content[0].text, /refused: this step's key can't use/, name);
  }
  assert.deepEqual(ran, []);
  keyring.revokeRun('job-1-check-1');
  assert.equal((await rpc(key, 'tools/list')).status, 401);
});

test('gathering the changes in real git: committed and not, without the report or ignored links, leaving the index alone', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'herdr-review-git-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'work'); mkdirSync(join(home, 'deps', 'dep'), { recursive: true }); mkdirSync(root);
  const sh = async (cmd) => { const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd: home, env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }); return { ok: r.status === 0, output: `${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}` }; };
  const git = async (cmd) => { const r = await sh(`cd '${root}' && ${cmd}`); assert.ok(r.ok, `${cmd}: ${r.output}`); return r.output; };
  const commit = 'git -c user.name=T -c user.email=t@x commit -q -m';
  writeFileSync(join(root, '.gitignore'), 'node_modules\n'); writeFileSync(join(root, 'a.txt'), 'one\n'); writeFileSync(join(root, 'gone.txt'), 'bye\n');
  await git(`git init -q -b main && git add -A && ${commit} init`);
  const base = (await git('git rev-parse HEAD')).trim();
  symlinkSync(join(home, 'deps'), join(root, 'node_modules'));
  writeFileSync(join(root, '.git', 'info', 'exclude'), '.neon-report.json\n');
  writeFileSync(join(root, '.neon-report.json'), '{}');
  writeFileSync(join(root, 'a.txt'), 'one\ncommitted\n'); await git(`git add a.txt && ${commit} 'Add a line'`);
  writeFileSync(join(root, 'staged.txt'), 'staged\n'); await git('git add staged.txt');
  writeFileSync(join(root, 'loose file.txt'), 'loose\n');
  writeFileSync(join(root, '.env'), 'API_KEY=not-a-real-value\n');
  writeFileSync(join(root, 'package-lock.json'), '{}\n');
  writeFileSync(join(root, 'pic.bin'), Buffer.from([0, 1, 2, 0, 255]));
  writeFileSync(join(root, '[x].txt'), 'brackets\n');
  writeFileSync(join(root, 'long.txt'), `${'y'.repeat(100)}\n`.repeat(400));
  rmSync(join(root, 'gone.txt'));
  const index = readFileSync(join(root, '.git', 'index')), status = await git('git status --porcelain');
  const got = await readChanges({ sh, root, base, outside: ['.neon-report.json'] });
  assert.match(got.tree, /^[0-9a-f]{40}$/);
  assert.deepEqual(got.commits, ['Add a line']);
  assert.deepEqual([...got.paths].sort(), ['.env', '[x].txt', 'a.txt', 'gone.txt', 'long.txt', 'loose file.txt', 'package-lock.json', 'pic.bin', 'staged.txt']);
  const f = Object.fromEntries(got.files.map((x) => [x.path, x]));
  assert.match(f['a.txt'].diff, /\+committed/); assert.match(f['staged.txt'].diff, /\+staged/); assert.match(f['loose file.txt'].diff, /\+loose/); assert.match(f['gone.txt'].diff, /-bye/); assert.match(f['[x].txt'].diff, /\+brackets/);
  assert.equal(f['gone.txt'].status, 'D');
  assert.equal(f['.env'].note, 'not read: it may hold secrets'); assert.equal(f['.env'].diff, '');
  assert.equal(f['package-lock.json'].note, 'not shown: generated file');
  assert.equal(f['pic.bin'].note, 'binary file');
  assert.equal(f['long.txt'].note, 'cut: only the start is shown'); assert.equal(f['long.txt'].diff.length, REVIEW_LIMITS.perFile);
  assert.doesNotMatch(JSON.stringify(got), /not-a-real-value/);
  assert.deepEqual(readFileSync(join(root, '.git', 'index')), index, 'the working copy\'s index is not touched');
  assert.equal(await git('git status --porcelain'), status);
  assert.equal(await snapshotTree({ sh, root, outside: ['.neon-report.json'] }), got.tree, 'the same work, the same tree');
  writeFileSync(join(root, 'loose file.txt'), 'changed\n');
  assert.notEqual(await snapshotTree({ sh, root, outside: ['.neon-report.json'] }), got.tree);
  const refusing = async (cmd) => (cmd.includes("-- 'a.txt'") ? { ok: false, output: 'refused: protected (name)' } : sh(cmd));
  const part = await readChanges({ sh: refusing, root, base, outside: ['.neon-report.json'] });
  assert.equal(part.files.find((x) => x.path === 'a.txt').note, 'not read: the device refused or failed');
  assert.match(part.files.find((x) => x.path === 'staged.txt').diff, /\+staged/, 'the other files are still read');
  await assert.rejects(() => readChanges({ sh, root, base: 'f'.repeat(40) }), /listing the changes failed/);
  await assert.rejects(() => snapshotTree({ sh, root: join(home, 'nowhere') }), /taking a snapshot of the work failed/);
});

test('the local model answers a check: both messages, its own role, nothing else on the way', async () => {
  const sent = [];
  const fetchImpl = async (url, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ choices: [{ message: { content: OK }, finish_reason: 'stop' }] }) }; };
  const w = createTextWorker({ llm: () => ({ baseUrl: 'http://strata/v1', model: 'strata' }), readFile: async () => { throw new Error('reads nothing'); }, submit: async () => { throw new Error('submits nothing'); }, fetchImpl });
  assert.equal(await w.answer({ system: 'SYS', prompt: 'PROMPT', roleModel: 'strata:low', timeoutMs: 5000 }), OK);
  assert.deepEqual(sent[0].messages.map((m) => [m.role, m.content]), [['system', 'SYS'], ['user', 'PROMPT']]);
  assert.equal(sent[0].tools, undefined);
  const slow = createTextWorker({ llm: () => ({ baseUrl: 'http://strata/v1', model: 'strata' }), readFile: async () => '', submit: async () => '', fetchImpl: (url, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')))) });
  await assert.rejects(() => slow.answer({ system: 's', prompt: 'p', timeoutMs: 20 }), /the local model/);
});

test('an engine answers a check: its words back, errors and silence raised, its config cleaned up', async () => {
  const seen = { cleanups: 0 };
  let events;
  const forRun = (id, tokens) => ({ cleanup: () => { seen.cleanups += 1; }, factories: { codex: () => ({ start(opts) { seen.opts = opts; seen.token = tokens.codex; return { cancel: () => { seen.cancelled = true; }, events: events() }; } }) } });
  const w = createAgentWorker({ forRun });
  const ask = (over = {}) => w.answer({ job: jobOf(), run: 'job-1-check-1', role: { engine: 'codex', model: 'default' }, key: 'KEY', system: 'SYS', prompt: 'PROMPT', ...over });
  events = async function* () { yield { type: 'run.started' }; yield { type: 'message', data: { role: 'assistant', text: OK } }; yield { type: 'run.finished' }; };
  assert.match(await ask(), /"not_supported"/);
  assert.equal(seen.token, 'KEY'); assert.equal(seen.opts.prompt, 'PROMPT'); assert.equal(seen.opts.systemPrompt, 'SYS'); assert.equal(seen.opts.model, undefined);
  events = async function* () { yield { type: 'run.error', data: { message: 'quota exceeded' } }; };
  await assert.rejects(() => ask(), /quota exceeded/);
  events = async function* () { yield { type: 'run.finished' }; };
  await assert.rejects(() => ask(), /the codex engine gave no answer/);
  events = async function* () { await new Promise((r) => setTimeout(r, 200)); };
  await assert.rejects(() => ask({ timeoutMs: 20 }), /the codex engine/);
  assert.equal(seen.cancelled, true);
  assert.equal(seen.cleanups, 4);
});

test('what the owner reads: disputed and left-out parts lead, and the limits of the check are said', () => {
  const events = [];
  const report = { ...REPORT, asked: REPORT.asked.slice(0, 2) };
  const review = { status: 'checked', by: { engine: 'agy', label: 'Antigravity', model: 'default' }, cut: ['big.js (cut: only the start is shown)'], unsupported: [{ n: 2, item: 'Fix the phone layout', why: 'No layout file changed.' }], unverified: [{ n: 1, item: 'Fix the header chip', why: 'x' }], missing: [{ what: 'Dark mode switch', words: 'add a dark mode switch' }], maybe: ['The docs'], key: 'k' };
  const unfinished = { reported: true, open: 2, total: 3, disputed: 1, missing: 1 };
  const job = { id: 'job-abc', lane: 'job', backend: 'herdr', state: 'awaiting_ship_card', local: false, steps: [], request: { text: REQUEST }, card: { id: 'pcard-1' }, report, review, unfinished };
  const chat = createPipelineChat({ publish: (s, ev) => { events.push(ev); return ev; }, control: { get: () => job, answer: async () => {} }, store: { at: () => null, get: () => ({ config: { roles: {} } }) } });
  const data = { backend: 'herdr', repo: job.repo, branch: 'job/abc', files: [], commits: [], dirtyCount: 0, hasChanges: true, report, review, unfinished, note: '', screen: '' };
  const card = (d, j = job) => { chat.card({ id: j.card.id, job: j, kind: 'ship', data: d, choices: ['ship', 'cancel'] }); return events.at(-1).data; };
  const first = card(data);
  assert.equal(first.question, 'Job abc is NOT finished: 2 of 3 parts of your request are still open. Ship what there is?');
  assert.deepEqual(first.details.slice(0, 4), [report.summary, 'Marked done, but the changes don\'t show it: Fix the phone layout (No layout file changed.)', 'Left out of the report: Dark mode switch (you asked: "add a dark mode switch")', 'The check also wondered about: The docs']);
  const said = first.details.join('\n');
  assert.match(said, /Done: Fix the header chip/); assert.doesNotMatch(said, /Done: .*phone layout/);
  assert.match(said, /Second check: Antigravity read the request and the changes against this report\. It is a model's judgement, not proof\./);
  assert.match(said, /It could not confirm from the changes alone: Fix the header chip/);
  assert.match(said, /It did not see all of: big\.js/);

  const not = { status: 'not_checked', why: 'Antigravity: the agy engine gave no answer', key: 'k' };
  const unchecked = card({ ...data, review: not, unfinished: null }, { ...job, id: 'job-def', card: { id: 'pcard-2' }, review: not, unfinished: null });
  assert.equal(unchecked.question, 'Job def finished in Herdr (not checked by a second model). Review and ship?');
  assert.match(unchecked.details.join('\n'), /NOT CHECKED by a second model: Antigravity: the agy engine gave no answer/);
  const stale = { ...review, unsupported: [], unverified: [], missing: [], maybe: [], cut: [], stale: true };
  const old = card({ ...data, review: stale, unfinished: null }, { ...job, id: 'job-ghi', card: { id: 'pcard-3' }, review: stale, unfinished: null });
  assert.equal(old.question, 'Job ghi finished in Herdr (changed since the second check). Review and ship?');
  assert.match(old.details.join('\n'), /the newest changes were not checked/);

  chat.progress({ ...job, state: 'working', card: null }, { type: 'report-checking' });
  assert.equal(events.findLast((e) => e.data?.text)?.data.text, 'Job abc: the builder has reported. A second model is checking that against the changes; the Ship card opens when it\'s done.');
  chat.progress({ ...job, state: 'done', card: null, outcome: { text: 'NOT FINISHED (2 of 3 parts of the request still open). Merged.' } }, { type: 'state', from: 'shipping', to: 'done' });
  const end = events.at(-1).data.text;
  assert.match(end, /^Job abc ended: NOT FINISHED/); assert.match(end, /Marked done, but the changes don't show it: Fix the phone layout/); assert.match(end, /Left out of the report: Dark mode switch/);
});
