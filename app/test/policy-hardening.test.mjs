import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify, policyHits, searchPatternIndexes } from '../core/policy/classify.mjs';
import { redact, needsCardToWrite } from '../core/policy/policy.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { marksForFile } from './user-marks.mjs';

// Neon does not guess what is private: these tests run as a user who listed their own private folders.
marksForFile();

const HOME = '/home/neon';
// What the gateway does for run_command: classify, then check with the folder-aware pass switched on.
const verdict = (cmd, klass = 'cloud') => { const c = classify(cmd); return policyHits(c.segs ?? [[cmd]], klass, { groups: c.groups, home: HOME })?.kind ?? null; };

test('a path written relative to the home folder or to an earlier cd is checked where it really points', () => {
  for (const cmd of ['ls .ssh', 'cd ~ && cat .ssh/config', 'cd ~ && cd .ssh && cat config', 'cd ~/shop && ls .railway-deploy', 'cd ~ && cat .claude/settings.json', 'cd ~/.config && cat gh/hosts.yml',
    'cd ~ && grep -r x .ssh', 'cd ~ && cat --file=.ssh/x', 'cd ~/proj; cd ..; ls .codex', 'cd ~/proj && cd .. && cat .aws/credentials', 'cd /home/neon/shop && ls ../.ssh']) {
    for (const klass of ['cloud', 'local']) assert.equal(verdict(cmd, klass), 'secret', `${klass}: ${cmd}`);
  }
  // path-based privacy rules are removed; private folders are not blocked by path
  assert.equal(verdict('cd ~/workspace && cat private/grades.json', 'cloud'), null);
  assert.equal(verdict('cd ~/workspace && cat private/grades.json', 'local'), null);
});

test('ordinary relative operands, patterns and later folders are still fine', () => {
  for (const cmd of ['cd ~/shop && ls', 'cd ~/proj && cat README.md src/a.js', 'cd /tmp && ls', 'cd ~/proj && cd src && ls ../docs', 'echo hello', 'ls', 'cd ~/proj && git status',
    'cd ~/workspace/app && grep -n contextTokens chat/x.mjs', "cd ~/workspace/app && git ls-files '*secret*'", "find ~/proj -name '*token*'", "find ~/proj -iname '*.env' -type f"]) assert.equal(verdict(cmd), null, cmd);
  // a cd goes back out of a protected-looking name: only the folder you end up in matters
  assert.equal(verdict('cd ~/proj/.cache-not-listed && ls'), null);
});

test('a cd that cannot be followed is refused instead of guessed', () => {
  for (const cmd of ['cd - && cat x', 'cd a b && ls', 'cd -P - && ls']) assert.equal(verdict(cmd, 'local'), 'broad', cmd);
  assert.deepEqual(policyHits([['cat', '.ssh/config']], 'cloud'), { kind: 'secret', arg: '.ssh/config' }, 'callers that pass only argv now catch a relative path as typed too: the built-in folder rules match a folder name anywhere, at the start of a path as well (the folder-aware pass already resolved it to the same verdict)');
});

test('find -name and git patterns are text; git pathspecs that read contents are not', () => {
  assert.deepEqual([...searchPatternIndexes(['find', '.', '-name', '*token*', '-type', 'f'])], [3]);
  assert.deepEqual([...searchPatternIndexes(['git', 'grep', '-n', 'token_sha256', '--', 'backend'])], [3]);
  assert.deepEqual([...searchPatternIndexes(['git', '-C', '/x', 'grep', '-e', 'a', '-e', 'b', 'file'])], [5, 7]);
  assert.deepEqual([...searchPatternIndexes(['git', 'ls-files', '*secret*', 'src/a.js'])], [2]);
  for (const cmd of ["git grep -n token_sha256 -- backend", "git -C ~/webapp grep -l require_auth -- backend", "git ls-files 'shell/test/*secret*'", "find . -name '*token*'"]) assert.equal(verdict(cmd), null, cmd);
  for (const cmd of ["git grep foo -- '*.env'", "git log -- '*token*'", "git diff -- '*secret*'", 'git grep -e foo .env', "git grep -f .env src", 'git ls-files .env', 'find . -name x -newer .ssh/id_ed25519', 'cat ~/.ssh/config']) assert.equal(verdict(cmd), 'secret', cmd);
});

test('redact masks secrets by shape and by the name beside them, and leaves look-alikes readable', () => {
  const masked = [
    ['DATABASE_URL=postgres://app:hunter2hunter2@db:5432/x', 'hunter2'], ['redis://:pw12345@cache:6379', 'pw12345'], ['MY_KEY=abcd1234abcd1234abcd', 'abcd1234'], ['OPENROUTER_API=sk-or-abcdefghijklmnopqrstuvwxyz', 'abcdefghij'],
    ['SIGNING_SECRET: 0123456789abcdef0123', '0123456789'], ['Cookie: session=abcdef0123456789; theme=dark', 'abcdef0123'], ['Set-Cookie: sid=abcdef0123456789; HttpOnly', 'abcdef0123'],
    ['Authorization: Bearer abcdefghijklmnop1234', 'abcdefghij'], ['HA_TOKEN=abcdefghijklmnopqrst', 'abcdefghij'], ['x github_pat_11ABCDEFG0123456789abcdef y', '11ABCDEFG'], ['xoxb-1234567890-abcdef', '1234567890'],
    ['AKIAABCDEFGHIJKLMNOP', 'ABCDEFGHIJ'], ['ghs_abcdefghijklmnopqrstuvwx', 'abcdefghij'], ['"password":"hunter2hunter2"', 'hunter2'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n-----END OPENSSH PRIVATE KEY-----', 'b3BlbnNz'],
  ];
  for (const [text, secret] of masked) { const r = redact(text); assert.ok(!r.includes(secret), `${text.slice(0, 40)} -> ${r}`); assert.match(r, /\*\*\*/); }
  assert.equal(redact('postgres://shop:s3cretpassw0rd@db.example:5432/shop'), 'postgres://shop:***@db.example:5432/shop', 'the host and database stay readable');
  for (const same of ['see https://example.com:8080/path@x and git@github.com:u/r.git', 'primary_key = 42', 'monkey: abcdefghijklmnop', 'regex: /-----BEGIN PRIVATE KEY-----/', 'http://host:8080/ok', 'cookie settings: none here', 'deployment 3f2a1b9c-aaaa-bbbb-cccc-1234567890ab is SUCCESS',
    'ntfyToken: Crypto.encrypt(text(body.ntfyToken, 4000))', 'haToken = process.env.HA_TOKEN', 'secretAccessKey: S3_SECRET_ACCESS_KEY!', 'landlord_password=$(openssl rand -hex 20)', 'export HARNESS_SECRETS_FILE="${TMPDIR}/secrets"', 'AUTHELIA_JWT_SECRET_FILE=/secrets/jwt_secret', 'credential_pattern="(password|secret|token)"', 'ntfyTokenSet: Boolean(realm.ntfyToken)']) assert.equal(redact(same), same, same);
});

test('redact stays fast on long unbroken input (no quadratic patterns)', () => {
  const t0 = Date.now(); for (const s of ['a'.repeat(300000), '_'.repeat(300000), 'a_'.repeat(150000), 'KEY'.repeat(100000), 'x='.repeat(150000)]) redact(s);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
});

// ---- end to end through the gateway
function world() {
  const audit = [], ran = []; let gw;
  const devices = { known: () => ['remote1', 'neon'], homeOf: () => HOME, runCommand: async (d, c) => { ran.push(c); return { ok: true, code: 0, output: `ran: ${c}\nDATABASE_URL=postgres://shop:s3cretpassw0rd@db:5432/shop` }; }, readFile: async () => '', listDir: async () => '', writeFile: async () => ({}), undoWrite: async () => ({}) };
  const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwasks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: HOME });
  return { gw, audit, ran };
}
const cloud = { user: 'claude', class: 'cloud' };

test('gateway: the relative-path escape is refused, the approved re-check refuses it too, and allowed output has URL passwords masked', async () => {
  const w = world();
  await assert.rejects(() => w.gw.call('run_command', { device: 'neon', command: 'cd ~ && cat .ssh/config' }, cloud), (e) => /is a secret/.test(e.message) && /your rule "\.ssh"/.test(e.message) && /path\/name pattern rule/.test(e.message));
  await assert.rejects(() => w.gw.call('run_command', { device: 'remote1', command: 'cd ~/shop && ls .railway-deploy' }, cloud), (e) => /is a secret/.test(e.message) && /your rule "\.railway\*"/.test(e.message) && /Settings > Gateway rules/.test(e.message));
  await assert.rejects(() => w.gw.call('list_dir', { device: 'remote1', path: '/home/neon/shop/.railway-deploy' }, cloud), (e) => /holds secrets/.test(e.message) && /your rule "\.railway\*"/.test(e.message) && /not a check of its contents/.test(e.message));
  await assert.rejects(() => w.gw.call('read_file', { device: 'remote1', path: '/home/neon/shop/token-helper.js' }, cloud), (e) => /holds secrets/.test(e.message) && /your rule "\*token\*"/.test(e.message));
  await assert.rejects(() => w.gw.executeApproved('run_command', { device: 'neon', command: 'cd ~ && rm -rf .ssh' }, cloud), /refused even with approval: secret/);
  assert.equal(w.ran.length, 0); assert.equal(w.audit.filter((e) => e.outcome === 'refused:secret').length, 2);
  const ok = await w.gw.call('run_command', { device: 'neon', command: "cd ~/proj && find . -name '*token*'" }, cloud);
  assert.match(ok.text, /ran: cd ~\/proj/); assert.ok(!ok.text.includes('s3cretpassw0rd'), ok.text); assert.match(ok.text, /shop:\*\*\*@db/);
});

test('writing into node_modules needs a card: it is code that runs as the user, with a credential in its environment when a credential run uses it', () => {
  for (const p of ['/home/neon/shop/node_modules/pg/lib/index.js', '/home/neon/x/node_modules', 'C:\\Users\\a\\node_modules\\x.js']) assert.equal(needsCardToWrite(p), true, p);
  for (const p of ['/home/neon/shop/tools/sync-products.js', '/home/neon/my_node_modules_notes.txt', '/home/neon/node_modulesx/a.txt']) assert.equal(needsCardToWrite(p), false, p);
});
