import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isSecretPath, setExtraRules } from '../core/policy/policy.mjs';
import { join } from 'node:path';
import { createTokenStore, TOKEN_NAME, VALUE_MAX } from '../core/gateway/token-store.mjs';
import { createCredentials } from '../core/gateway/credentials.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { applySecretMarks } from './user-marks.mjs';

afterEach(() => setExtraRules(null));

// Settings > Tokens: the store, the `store:NAME` source in the credential broker, and the routes. Synthetic values, temp folders.
const tmp = (p = 'tokens-') => mkdtempSync(join(tmpdir(), p));
const RW = 'rw-synthetic-0123456789abcdef', GH = 'ghp_SYNTHETIC_abcdefghijklmnopqrstuvwxyz0123';
const bump = (file) => { const t = new Date(Date.now() + 5000 + Math.random() * 1000); utimesSync(file, t, t); };

function fixture() {
  const dir = tmp(), file = join(dir, 'cfg', 'tokens.json'), audit = [];
  return { dir, file, audit, store: createTokenStore({ file, audit: (e) => audit.push(e) }) };
}

test('store: a save is atomic at mode 600, the value is returned to nobody, and the audit trail names the token but never its value', () => {
  const f = fixture();
  assert.deepEqual(f.store.view().tokens, [], 'empty until something is saved');
  const v = f.store.save('railway', `  ${RW}\n`, 'workspace token', 'owner');
  assert.equal(statSync(f.file).mode & 0o777, 0o600); assert.equal(statSync(join(f.dir, 'cfg')).mode & 0o777, 0o700);
  assert.equal(f.store.get('railway'), RW, 'surrounding whitespace is trimmed');
  assert.deepEqual(v.tokens.map((t) => [t.name, t.set, t.description, t.usedBy]), [['railway', true, 'workspace token', []]]);
  assert.ok(v.tokens[0].updatedAt);
  for (const out of [JSON.stringify(v), JSON.stringify(f.store.view({ railway: ['railway-api'] })), JSON.stringify(f.audit)]) {
    assert.ok(!out.includes(RW), 'no view and no audit line carries the value'); assert.ok(!out.includes(RW.slice(-4)), 'not even the last four characters');
  }
  assert.deepEqual(f.audit.map((a) => [a.tool, a.op, a.actor, a.name, a.chars]), [['tokens', 'add', 'owner', 'railway', RW.length]]);
  f.store.save('railway', GH, undefined, 'owner');
  assert.equal(f.store.get('railway'), GH, 'pasting over a token replaces it'); assert.equal(f.store.view().tokens[0].description, 'workspace token', 'an omitted description is kept');
  assert.equal(f.audit[1].op, 'replace');
  f.store.save('railway', RW, 'renamed use', 'owner'); assert.equal(f.store.view().tokens[0].description, 'renamed use');
  const gone = f.store.remove('railway', 'owner'); assert.deepEqual([gone.tokens.length, f.store.get('railway'), f.audit.at(-1).op], [0, null, 'remove']);
  assert.throws(() => f.store.remove('railway', 'owner'), (e) => e.status === 404);
});

test('store: names and values are validated, and a refused save leaves the file exactly as it was', () => {
  const f = fixture(); f.store.save('keep-me', RW, 'x', 'owner'); const before = readFileSync(f.file, 'utf8');
  for (const name of ['', 'Upper', 'has space', 'under_score', '-lead', 'a'.repeat(41), '../x', '__proto__', 7, null]) assert.throws(() => f.store.save(name, RW, '', 'owner'), (e) => e.status === 400, String(name));
  for (const value of ['', '   ', 'short', 'x'.repeat(VALUE_MAX + 1), `${RW}\nsecond line`, `${RW}\u0000`, 42, null, undefined, {}]) assert.throws(() => f.store.save('ok', value, '', 'owner'), (e) => e.status === 400, String(value).slice(0, 12));
  assert.throws(() => f.store.save('ok', RW, 42, 'owner'), (e) => e.status === 400);
  assert.equal(readFileSync(f.file, 'utf8'), before); assert.equal(f.store.save('x'.repeat(40), 'y'.repeat(VALUE_MAX), '', 'owner').tokens.length, 2, 'the limits themselves are allowed');
  assert.equal(f.store.get('__proto__'), null); assert.equal(f.store.get('constructor'), null, 'an inherited property is never mistaken for a saved token'); assert.equal(f.store.get('nope'), null); assert.ok(TOKEN_NAME.test('a') && !TOKEN_NAME.test('A'));
  f.store.save('constructor', GH, '', 'owner'); assert.equal(f.store.get('constructor'), GH, 'a legal name that is also an object property still works as a name'); assert.equal({}.constructor, Object);
  assert.deepEqual(f.store.view().tokens.map((t) => t.name).sort(), ['constructor', 'keep-me', 'x'.repeat(40)]);
});

test('store: a file others can read is not used until it is fixed; an unreadable file is reported and never overwritten; a hand edit is picked up', () => {
  const f = fixture(); f.store.save('railway', RW, 'r', 'owner');
  chmodSync(f.file, 0o644);
  assert.equal(f.store.get('railway'), null, 'a world-readable token file is switched off'); assert.match(f.store.view().problem, /chmod 600/); assert.equal(f.store.view().tokens[0].set, false);
  f.store.save('github', GH, '', 'owner');
  assert.equal(statSync(f.file).mode & 0o777, 0o600, 'saving fixes the mode'); assert.deepEqual([f.store.get('railway'), f.store.get('github')], [RW, GH], 'and keeps what was already there');
  writeFileSync(f.file, '{ not json'); bump(f.file);
  const before = readFileSync(f.file, 'utf8');
  assert.equal(f.store.get('railway'), null); assert.match(f.store.view().problem, /not valid JSON/);
  assert.throws(() => f.store.save('x', RW, '', 'owner'), (e) => e.status === 409); assert.throws(() => f.store.remove('railway', 'owner'), (e) => e.status === 409); assert.equal(readFileSync(f.file, 'utf8'), before, 'the broken file is left for the user to look at');
  writeFileSync(f.file, JSON.stringify({ version: 1, tokens: { hand: { value: GH, description: 'typed by hand' }, 'Bad Name': { value: GH }, empty: { value: '' } } }), { mode: 0o600 }); bump(f.file);
  assert.equal(f.store.get('hand'), GH); assert.match(f.store.view().problem, /Ignored 2 unusable entries/); assert.equal(f.store.get('empty'), null);
});

// ---- the credential broker reads `store:NAME`, injects it into one command, and removes it from what comes back
function broker(tokenStore) {
  const home = tmp('tokens-home-'); mkdirSync(`${home}/proj`);
  const file = join(home, 'credentials.json');
  writeFileSync(file, JSON.stringify({
    svc: { description: 'a service CLI', cwd: '~/proj', env: { SVC_TOKEN: 'store:svc-token' }, commands: [{ run: ['svc', 'status'], tier: 'read' }] },
    'svc-api': { description: 'a graphql api', env: { TOKEN: 'store:api-token' }, api: { kind: 'graphql', url: 'https://api.example/graphql', tokenEnv: 'TOKEN' } },
    'svc-also': { env: { OTHER: 'store:svc-token' }, cwd: '~/proj', commands: [{ run: ['svc', 'whoami'], tier: 'read' }] },
  }), { mode: 0o600 });
  const ran = [], fetched = [];
  const devices = { known: () => ['neon'], runArgv: async (d, argv, o) => { ran.push({ d, argv, ...o }); return { code: 0, stdout: `token is ${o.env.SVC_TOKEN ?? o.env.OTHER}`, stderr: '' }; } };
  const fetchImpl = async (url, init) => { fetched.push({ url, init }); return { ok: true, status: 200, text: async () => `echo ${init.headers.authorization}` }; };
  return { home, ran, fetched, creds: createCredentials({ file, home, devices, tokenStore, fetchImpl }) };
}

test('broker: store:NAME is injected into the one allowed command and scrubbed from the output; a token not saved yet gets a plain, secret-free message', async () => {
  const f = fixture(), b = broker(f.store);
  assert.deepEqual(b.creds.problems(), []);
  const p = b.creds.prepare({ name: 'svc', device: 'neon', command: 'svc status', klass: 'cloud', cwd: '~/proj' });
  await assert.rejects(b.creds.exec(p), (e) => e.tool === true && /token "svc-token" has not been saved yet.*Settings > Tokens/.test(e.message) && !e.message.includes(RW));
  assert.equal(b.ran.length, 0, 'nothing runs without the token');
  f.store.save('svc-token', RW, 'for tests', 'owner');
  const r = await b.creds.exec(p);
  assert.equal(b.ran[0].env.SVC_TOKEN, RW, 'the command gets the value in its environment'); assert.ok(!b.ran[0].argv.includes(RW), 'and never on its command line');
  assert.ok(!r.text.includes(RW), 'the output is scrubbed'); assert.match(r.text, /token is /);
  const gql = () => b.creds.prepareGraphql({ query: 'query { me { id } }', klass: 'cloud', name: 'svc-api' });
  await assert.rejects(b.creds.execGraphql(gql()), (e) => e.tool === true && /api-token" has not been saved yet/.test(e.message), 'an API credential asks for its own token by name');
  f.store.save('api-token', GH, '', 'owner');
  const ok = await b.creds.execGraphql(gql());
  assert.equal(b.fetched.at(-1).init.headers.authorization, `Bearer ${GH}`); assert.ok(!ok.text.includes(GH), 'the API response is scrubbed too');
  // replacing the token takes effect on the next call, with no restart
  f.store.save('svc-token', GH, '', 'owner'); await b.creds.exec(p); assert.equal(b.ran.at(-1).env.SVC_TOKEN, GH);
  // what an assistant may learn never mentions the store or a name of one
  assert.ok(!JSON.stringify(b.creds.list('cloud')).match(/store:|svc-token|api-token|tokens\.json/));
});

test('broker: a bad store name is reported as a problem without taking the others down; storeWants lists names and users only', () => {
  const home = tmp('tokens-home-'), file = join(home, 'credentials.json');
  writeFileSync(file, JSON.stringify({ bad: { env: { X: 'store:Bad_Name' }, commands: [{ run: ['x'] }] }, good: { env: { X: 'store:good-one' }, commands: [{ run: ['x'] }] }, second: { env: { Y: 'store:good-one', Z: 'file:~/a' }, commands: [{ run: ['y'] }] } }), { mode: 0o600 });
  const creds = createCredentials({ file, home, devices: { known: () => [], runArgv: async () => ({}) }, tokenStore: createTokenStore({ file: join(home, 't.json') }) });
  assert.equal(creds.problems().length, 1); assert.match(creds.problems()[0], /bad: .*store:NAME needs a lowercase name/);
  assert.deepEqual({ ...creds.storeWants() }, { 'good-one': ['good', 'second'] });
  const none = createCredentials({ file, home, devices: { known: () => [], runArgv: async () => ({}) } }); // no store wired: a store: source fails with the plain message
  assert.ok(none.problems().length === 1);
});

// ---- over HTTP: only the signed-in person, and no response ever carries a value
async function boot() {
  const f = fixture(), wanted = { 'wanted-token': ['railway-api', 'shop-deploy'] };
  const srv = createSessionServer({ dir: tmp('tokens-srv-'), tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, ph: { user: 'owner', kind: 'phone', scope: 'phone' } }, tokenVault: { store: f.store, wanted: () => wanted } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (tok, method, path, body) => { const r = await fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }); const text = await r.text(); return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }; };
  return { f, call, close: () => srv.close() };
}

test('http: tokens are for the signed-in person only; the list marks what is wanted but missing; nothing ever carries a value; remove works', async () => {
  const { f, call, close } = await boot();
  try {
    for (const tok of ['ag', 'ph', 'nope', null]) for (const [m, p, b] of [['GET', '/settings/tokens'], ['PUT', '/settings/tokens/railway', { value: RW }], ['DELETE', '/settings/tokens/railway']]) {
      const r = await call(tok, m, p, b); assert.ok([401, 403].includes(r.status), `${tok} ${m} ${p} -> ${r.status}`);
    }
    assert.equal(f.store.get('railway'), null, 'a refused request saved nothing');
    const first = await call('ui-1', 'GET', '/settings/tokens'); assert.equal(first.status, 200);
    assert.deepEqual(first.json.tokens.map((t) => [t.name, t.set, t.usedBy]), [['wanted-token', false, ['railway-api', 'shop-deploy']]], 'a wanted token shows as missing');
    const put = await call('ui-1', 'PUT', '/settings/tokens/railway', { value: RW, description: 'workspace' }); assert.equal(put.status, 200);
    assert.deepEqual(put.json.tokens.map((t) => [t.name, t.set]), [['wanted-token', false], ['railway', true]], 'missing first, then saved');
    assert.equal(f.store.get('railway'), RW);
    for (const r of [put, await call('ui-1', 'GET', '/settings/tokens')]) { assert.ok(!r.text.includes(RW) && !r.text.includes(RW.slice(-6)), 'no response carries the value'); }
    const bad = await call('ui-1', 'PUT', '/settings/tokens/railway', { value: 'short' }); assert.equal(bad.status, 400); assert.equal(f.store.get('railway'), RW, 'a refused save changes nothing'); assert.ok(!bad.text.includes('short') || /too short/.test(bad.text));
    assert.equal((await call('ui-1', 'PUT', '/settings/tokens/Bad_Name', { value: RW })).status, 400);
    assert.equal((await call('ui-1', 'PUT', '/settings/tokens/a/b', { value: RW })).status, 404, 'extra path parts are not a token name');
    assert.equal((await call('ui-1', 'POST', '/settings/tokens/railway', { value: RW })).status, 404, 'only GET, PUT and DELETE');
    const del = await call('ui-1', 'DELETE', '/settings/tokens/railway'); assert.equal(del.status, 200); assert.equal(f.store.get('railway'), null);
    assert.equal((await call('ui-1', 'DELETE', '/settings/tokens/railway')).status, 404);
    assert.ok(f.audit.every((a) => !JSON.stringify(a).includes(RW)), 'the audit trail never holds a value');
    assert.ok(existsSync(f.file) && (statSync(f.file).mode & 0o777) === 0o600);
  } finally { close(); }
});

test('http: with no token store configured the route says so instead of failing', async () => {
  const srv = createSessionServer({ dir: tmp('tokens-srv-'), tokens: { 'ui-1': { user: 'owner', kind: 'ui' } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { const r = await fetch(`http://127.0.0.1:${srv.address().port}/settings/tokens`, { headers: { authorization: 'Bearer ui-1' } }); assert.equal(r.status, 404); } finally { srv.close(); }
});

test('wall: with opt-in secret rules configured, the token file lives inside the shell\'s secret wall, so no assistant can read it through the gateway', () => {
  applySecretMarks({ home: homedir() });
  assert.equal(isSecretPath(join(homedir(), '.config', 'neon', 'saved-tokens.json')), true);
  assert.equal(isSecretPath(join(homedir(), '.config', 'neon', 'credentials.json')), true);
});
