import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionServer } from '../core/server/server.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { createPersonaStore, validatePersona, PERSONA_MAX } from '../core/chat/persona-store.mjs';
import { createRulesStore, DEFAULTS, SPEC } from '../core/policy/rules-store.mjs';
import { describeLogic, describeTools } from '../core/policy/rules-describe.mjs';
import { setExtraRules, isSecretPath } from '../core/policy/policy.mjs';

// Settings > Gateway rules and Soul over HTTP, and the soul reaching the engine. Synthetic text, temp folders, a fake engine.
const tmp = (p = 'settings-rules-') => mkdtempSync(join(tmpdir(), p));
const BUILTIN_SOUL = 'You are Neon, a test assistant with a built-in soul that is comfortably longer than the minimum.\nRules that do not bend\n- Be honest.\n';
afterEach(() => setExtraRules(null));

function personaFixture() {
  const dir = tmp(), defaultFile = join(dir, 'persona.md'), file = join(dir, 'custom', 'persona.md'), audit = [];
  writeFileSync(defaultFile, BUILTIN_SOUL);
  return { dir, defaultFile, file, audit, store: createPersonaStore({ defaultFile, file, audit: (e) => audit.push(e) }) };
}

test('the soul: built-in until saved; a save is atomic at mode 600, keeps the previous copy, and is audited without its text', () => {
  const f = personaFixture();
  assert.deepEqual([f.store.read().source, f.store.text()], ['default', BUILTIN_SOUL]);
  const mine = 'You are Neon. The user wants it short.\r\nNever use exclamation marks anywhere at all in a reply.\r\n\r\n\r\n';
  const r = f.store.save(mine, 'owner');
  assert.equal(r.source, 'custom'); assert.equal(r.text, 'You are Neon. The user wants it short.\nNever use exclamation marks anywhere at all in a reply.\n', 'CRLF becomes LF and trailing blank lines are trimmed');
  assert.equal(f.store.text(), r.text); assert.equal(statSync(f.file).mode & 0o777, 0o600); assert.equal(r.defaultText, BUILTIN_SOUL, 'the built-in text is still there to go back to');
  assert.ok(!existsSync(`${f.file}.prev`)); f.store.save(`${r.text}\nMore words that make this a different soul than before.`, 'owner'); assert.equal(readFileSync(`${f.file}.prev`, 'utf8'), r.text);
  assert.deepEqual(f.audit.map((a) => [a.tool, a.op, a.actor]), [['persona', 'save', 'owner'], ['persona', 'save', 'owner']]); assert.ok(f.audit[0].sha256.length === 12 && f.audit[0].chars > 0); assert.ok(!JSON.stringify(f.audit).includes('exclamation'));
  const back = f.store.reset('owner'); assert.deepEqual([back.source, back.text, existsSync(f.file)], ['default', BUILTIN_SOUL, false]);
});

test('the soul: too short, too long or NUL is refused with the file untouched; a bad file on disk is reported and the built-in one applies; a hand edit is picked up', () => {
  const f = personaFixture(); f.store.save('A soul that is long enough to be accepted by the store, for sure.', 'owner'); const before = readFileSync(f.file, 'utf8');
  for (const bad of ['short', '   \n  ', 'x'.repeat(PERSONA_MAX + 1), `${'y'.repeat(60)}\u0000`, 42, null]) assert.throws(() => f.store.save(bad, 'owner'), (e) => e.status === 400 && e.errors.length > 0, String(bad).slice(0, 12));
  assert.equal(readFileSync(f.file, 'utf8'), before); assert.equal(validatePersona('x'.repeat(PERSONA_MAX)).ok, true, 'the limit itself is allowed');
  writeFileSync(f.file, 'tiny'); const t = new Date(Date.now() + 5000); utimesSync(f.file, t, t);
  const r = f.store.read(); assert.equal(r.source, 'default'); assert.equal(r.text, BUILTIN_SOUL); assert.match(r.problem, /was not used.*too short/);
  writeFileSync(f.file, 'Edited by hand in the file, and still comfortably long enough to be used.'); const t2 = new Date(Date.now() + 9000); utimesSync(f.file, t2, t2);
  assert.equal(f.store.read().source, 'custom'); assert.match(f.store.text(), /^Edited by hand/);
});

// ---- over HTTP, with a fake engine: the soul reaches the next turn and nothing but the signed-in person can change anything
async function boot() {
  const pf = personaFixture(), rulesFile = join(tmp(), 'gateway-rules.json'), rulesAudit = [], starts = [];
  const rules = createRulesStore({ file: rulesFile, home: '/home/tester', audit: (e) => rulesAudit.push(e) });
  const fake = () => ({ id: 'claude-code', klass: 'cloud', supportsSteer: true, start(opts) {
    starts.push(opts); return { events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: 'claude-code', thread: 't' } }; yield { v: 1, type: 'message', data: { role: 'assistant', text: 'ok' } }; yield { v: 1, type: 'run.finished', data: { reason: 'done' } }; })(), steer() {}, cancel() {} };
  } });
  const dir = tmp('settings-rules-srv-');
  const srv = createSessionServer({ dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, ag: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, ph: { user: 'owner', kind: 'phone', scope: 'phone' } }, webDir: new URL('../web/', import.meta.url).pathname,
    gatewayRules: { store: rules, logic: () => describeLogic(), tools: () => describeTools([{ name: 'run_command', description: 'Run a command.', server: 'built-in', rule: false }, { name: 'todo_add', description: 'Add a to-do.', server: 'built-in', rule: false }]) },
    persona: { store: pf.store },
    chat: ({ publish, history }) => new ChatManager({ publish, history, runnerFactories: { 'claude-code': fake }, runnerInfo: [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }], defaultRunner: 'claude-code', persona: () => pf.store.text(), dir, cwd: dir }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (tok, method, path, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }).then(async (r) => ({ status: r.status, type: r.headers.get('content-type'), body: await r.json().catch(() => ({})) }));
  const settle = () => new Promise((r) => setTimeout(r, 80));
  return { srv, call, starts, settle, pf, rules, rulesFile, rulesAudit, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('Settings routes are for the signed-in person only: an assistant token, a phone token and no token can neither read nor change rules or the soul', async () => {
  const t = await boot();
  for (const [method, path, body] of [['GET', '/settings/gateway'], ['PUT', '/settings/gateway', { secretPaths: ['~/x-secret'] }], ['POST', '/settings/gateway/reset'], ['GET', '/settings/persona'], ['PUT', '/settings/persona', { text: 'x'.repeat(80) }], ['POST', '/settings/persona/reset']]) {
    assert.equal((await t.call('ag', method, path, body)).status, 403, `agent ${method} ${path}`); assert.equal((await t.call('ph', method, path, body)).status, 403, `phone ${method} ${path}`); assert.ok([401, 302, 403].includes((await t.call(null, method, path, body)).status), `no token ${method} ${path}`);
  }
  assert.equal(existsSync(t.rulesFile), false, 'nothing was written'); assert.equal(t.pf.store.read().source, 'default');
  t.close();
});

test('Settings > Gateway rules over HTTP: the view is every wall as a list with its built-in lines, a bad save is explained and changes nothing, a good save stores only the changes and applies at once, reset restores the built-ins', async () => {
  const t = await boot(), SP = (v, k) => v.lists.find((l) => l.key === k);
  const v = (await t.call('ui-1', 'GET', '/settings/gateway')).body;
  assert.deepEqual([v.source, v.problem], ['none', null]); assert.deepEqual(v.sections.map((s) => s.id), ['secrets', 'student', 'writes', 'commands', 'guards', 'tools', 'sandbox']); assert.deepEqual(v.guards.map((g) => g.id), ['shells', 'privilege', 'interpreters', 'runners', 'remote', 'destructive']); assert.ok(v.guards[0].words.includes('bash') && v.guards[1].words.includes('sudo') && v.guards[4].words.includes('ssh') && v.guards.every((g) => g.why), 'each guard names its commands and why'); assert.deepEqual(SP(v, 'guardsLifted').lines, [], 'every guard starts on'); assert.deepEqual(v.logic.map((s) => s.id), ['judging', 'flags', 'writes', 'always']); assert.deepEqual(v.tools.map((x) => x.name), ['run_command', 'todo_add']);
  assert.equal(v.lists.length, SPEC.length); assert.deepEqual([SP(v, 'secretPaths').lines, SP(v, 'secretPaths').added, SP(v, 'secretPaths').removed], [DEFAULTS.secretPaths, [], []], 'the secret list is pre-filled with what is in force');
  assert.ok(SP(v, 'secretFileNames').lines.includes('*token*') && SP(v, 'readCommands').lines.includes('grep') && SP(v, 'studentPaths').lines[0].startsWith('re:') && SP(v, 'secretExceptions').lines.length === 0);
  const bad = await t.call('ui-1', 'PUT', '/settings/gateway', { lists: { secretPaths: ['*', '~/fine/folder'], commandAllow: ['bash -c x'] } });
  assert.equal(bad.status, 400); assert.equal(bad.body.errors.length, 2); assert.match(bad.body.errors.join(' '), /too broad.*bash -c x/s); assert.equal(existsSync(t.rulesFile), false);
  const lists = { secretPaths: [...DEFAULTS.secretPaths.filter((x) => x !== '.kube'), '/home/tester/Documents/taxes'], secretFileNames: DEFAULTS.secretFileNames.filter((x) => x !== '*token*'), commandAsk: ['git push'], toolAsk: ['todo_add'] };
  const good = await t.call('ui-1', 'PUT', '/settings/gateway', { version: 2, lists });
  assert.equal(good.status, 200); assert.equal(good.body.source, 'local'); assert.deepEqual([SP(good.body, 'toolAsk').lines, SP(good.body, 'secretPaths').added, SP(good.body, 'secretPaths').removed, SP(good.body, 'secretFileNames').removed], [['todo_add'], ['/home/tester/Documents/taxes'], ['.kube'], ['*token*']]);
  assert.deepEqual(JSON.parse(readFileSync(t.rulesFile, 'utf8')).lists.secretFileNames, { add: [], remove: ['*token*'] }, 'only the difference from the built-ins is on disk'); assert.equal(Object.keys(JSON.parse(readFileSync(t.rulesFile, 'utf8')).lists).includes('studentPaths'), false);
  assert.equal(isSecretPath('/home/tester/Documents/taxes/a.pdf'), true, 'the save reached the policy with no restart'); assert.equal(isSecretPath('/home/tester/.kube/config'), false, 'a removed built-in is gone at once'); assert.equal(isSecretPath('/home/tester/docs/tokens.md'), false); assert.equal(isSecretPath('/home/tester/.ssh/id_rsa'), true); assert.equal(statSync(t.rulesFile).mode & 0o777, 0o600);
  assert.deepEqual(t.rulesAudit.map((a) => [a.op, a.actor]), [['save', 'owner']]); assert.ok(!JSON.stringify(t.rulesAudit).includes('taxes'));
  assert.equal(SP((await t.call('ui-1', 'GET', '/settings/gateway')).body, 'commandAsk').lines[0], 'git push', 'and it is what the next view shows');
  const blocked = await t.call('ui-1', 'PUT', '/settings/gateway', { version: 2, lists: { readCommands: [...DEFAULTS.readCommands, 'bash'] } }); assert.equal(blocked.status, 400); assert.match(blocked.body.errors[0], /"bash" is guarded \("Shells and command wrappers"\).*Command guards/);
  const lift = await t.call('ui-1', 'PUT', '/settings/gateway', { version: 2, lists: { guardsLifted: ['shells'], readCommands: [...DEFAULTS.readCommands, 'bash'] } }); assert.equal(lift.status, 200); assert.deepEqual([SP(lift.body, 'guardsLifted').lines, SP(lift.body, 'readCommands').added], [['shells'], ['bash']]);
  await t.call('ui-1', 'PUT', '/settings/gateway', { version: 2, lists: { secretPaths: [...DEFAULTS.secretPaths.filter((x) => x !== '.kube'), '/home/tester/Documents/taxes'], secretFileNames: DEFAULTS.secretFileNames.filter((x) => x !== '*token*'), commandAsk: ['git push'], toolAsk: ['todo_add'] } }); // back to the earlier state for the checks below
  const chk = await t.call('ui-1', 'GET', `/settings/gateway/check?path=${encodeURIComponent('/home/tester/Documents/taxes/a.pdf')}`);
  assert.equal(chk.status, 200); assert.deepEqual([chk.body.secret.blocked, chk.body.secret.rules], [true, ['your rule "/home/tester/Documents/taxes"']]);
  const kube = (await t.call('ui-1', 'GET', `/settings/gateway/check?path=${encodeURIComponent('/home/tester/.ssh/id_rsa')}`)).body; assert.deepEqual(kube.secret.rules, ['built-in ".ssh"', 'built-in "id_*"']);
  assert.equal((await t.call('ui-1', 'PUT', '/settings/gateway', { version: 2, lists: { secretPaths: [...DEFAULTS.secretPaths, '/home/tester/Documents/taxes'], secretExceptions: ['/home/tester/Documents/taxes/public'] } })).status, 200);
  const ex = (await t.call('ui-1', 'GET', `/settings/gateway/check?path=${encodeURIComponent('/home/tester/Documents/taxes/public/x.md')}`)).body; assert.deepEqual([ex.secret.blocked, ex.secret.exemptedBy], [false, 'your rule "/home/tester/Documents/taxes/public"']);
  assert.equal(isSecretPath('/home/tester/.kube/config'), true, 'a save replaces the whole delta: the lists it did not send are the built-in lines again');
  assert.equal((await t.call('ui-1', 'GET', '/settings/gateway/check')).status, 400, 'a path is required'); assert.equal((await t.call('ag', 'GET', '/settings/gateway/check?path=/x/y')).status, 403, 'an assistant cannot ask what its walls are');
  await t.call('ui-1', 'PUT', '/settings/gateway', { version: 2, lists: { commandAsk: ['git push'], toolAsk: ['todo_add'] } });
  const reset = await t.call('ui-1', 'POST', '/settings/gateway/reset'); assert.equal(reset.status, 200); assert.deepEqual([reset.body.source, SP(reset.body, 'secretPaths').added, SP(reset.body, 'commandAsk').lines], ['none', [], []]); assert.equal(isSecretPath('/home/tester/Documents/taxes/a.pdf'), false, 'reset removes every rule of yours'); assert.equal(isSecretPath('/home/tester/.kube/config'), true, 'and every built-in is back');
  t.close();
});

test('Settings > Soul over HTTP: edit, see it in the very next engine start, refuse a bad one, reset to the built-in', async () => {
  const t = await boot();
  const v = (await t.call('ui-1', 'GET', '/settings/persona')).body;
  assert.deepEqual([v.source, v.text, v.defaultText, v.min, v.max, v.problem], ['default', BUILTIN_SOUL, BUILTIN_SOUL, 40, 24000, null]);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'hello' })).status, 202); await t.settle(); assert.ok(t.starts[0].systemPrompt.startsWith(BUILTIN_SOUL.trimEnd()), 'the built-in soul leads the first turn');
  const mine = 'You are Neon. This soul was edited in Settings and says: speak in short sentences only.';
  const saved = await t.call('ui-1', 'PUT', '/settings/persona', { text: mine }); assert.equal(saved.status, 200); assert.deepEqual([saved.body.source, saved.body.text], ['custom', `${mine}\n`]);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'again' })).status, 202); await t.settle();
  assert.ok(t.starts.at(-1).systemPrompt.startsWith(mine), 'the next turn is given the edited soul, with no restart'); assert.doesNotMatch(t.starts.at(-1).systemPrompt, /built-in soul/);
  const refused = await t.call('ui-1', 'PUT', '/settings/persona', { text: 'too short' }); assert.equal(refused.status, 400); assert.match(refused.body.errors[0], /too short/); assert.equal((await t.call('ui-1', 'GET', '/settings/persona')).body.text, `${mine}\n`, 'a refused save changes nothing');
  const reset = await t.call('ui-1', 'POST', '/settings/persona/reset'); assert.deepEqual([reset.status, reset.body.source, reset.body.text], [200, 'default', BUILTIN_SOUL]);
  assert.equal((await t.call('ui-1', 'POST', '/chat/send', { text: 'third' })).status, 202); await t.settle(); assert.ok(t.starts.at(-1).systemPrompt.startsWith(BUILTIN_SOUL.trimEnd()));
  t.close();
});

test('the page serves the new script to the signed-in person and index.html loads it after settings.js', async () => {
  const t = await boot();
  const r = await fetch(`${t.srv.address() && `http://127.0.0.1:${t.srv.address().port}`}/settings-rules.js`, { headers: { authorization: 'Bearer ui-1' } });
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); assert.match(await r.text(), /neonSettings/);
  const anon = await fetch(`http://127.0.0.1:${t.srv.address().port}/settings-rules.js`, { redirect: 'manual' }); assert.ok([401, 302].includes(anon.status), 'not served to nobody');
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'); assert.ok(html.indexOf('/settings.js') > 0 && html.indexOf('/settings.js') < html.indexOf('/settings-rules.js'), 'settings.js first: it creates window.neonSettings');
  t.close();
});
