import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compilePathPattern, compileNamePattern, compileRegexLine, parsePrefix, validateRules, createRulesStore, loadCompiledRules, LIST_KEYS, DEFAULTS, SPEC, GUARDS, MAX_ITEMS } from '../core/policy/rules-store.mjs';
import { NEVER_ALLOW } from '../core/policy/wall-lists.mjs';
import { setExtraRules, getExtraRules, isSecretPath, isStudentPath, needsCardToWrite, hideList, looksSecret, looksStudentUrl, explainPath } from '../core/policy/policy.mjs';
import { classify, policyHits } from '../core/policy/classify.mjs';
import { describeLogic, describeTools } from '../core/policy/rules-describe.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';

// The walls are lists that start as the built-in rules; a save stores only what the user added to a list and removed from it. Synthetic paths and names only. The policy keeps
// module-level state (the active walls), so every test starts and ends with the built-in ones.
const HOME = '/home/tester';
const tmp = () => mkdtempSync(join(tmpdir(), 'gwrules-'));
// d({ key: [lines to add] }, { key: [built-in lines to remove] }) -> the stored delta form
const d = (adds = {}, removes = {}) => Object.fromEntries([...new Set([...Object.keys(adds), ...Object.keys(removes)])].map((k) => [k, { add: adds[k] ?? [], remove: removes[k] ?? [] }]));
const apply = (delta) => { const v = validateRules({ delta }, { home: HOME }); assert.deepEqual(v.errors, []); setExtraRules(v.compiled); return v; };
afterEach(() => setExtraRules(null));
// the built-in text rule for `.env`, taken from the defaults so a test that removes it keeps working when the rule is reworded
const ENV_TEXT_RULE = DEFAULTS.secretArgText.find((l) => l.includes('.env'));

// 2026-11-19: `sed -i 's/process.env.MEMBERSHIP_CENTS || 2900/.../' server.js` was refused as "a secret" and a `code` elevation did not lift it (only `secrets` lifts text rules), which stalled a billing change.
// The text rule is for `.env` as a FILE or FOLDER name; source code that reads environment variables is not a secret.
test('the .env text rule refuses .env files and folders, not source code that mentions process.env', () => {
  for (const a of ['.env', '.env.local', './.env', '/home/tester/app/.env', '~/app/.env.production', '--file=.env', 'cat .env | head', '/app/dir.env/readme.md', 'prod.env']) assert.equal(looksSecret(a), true, `still refused: ${a}`);
  for (const a of ['s/process.env.MEMBERSHIP_CENTS || 2900/process.env.MEMBERSHIP_CENTS || 10000/', 'process.env.PORT', 'import.meta.env.VITE_X', 'console.log(process.env.HOME)', 'Object.keys(process.env)']) assert.equal(looksSecret(a), false, `source text, allowed: ${a}`);
  const edit = classify(`cd ~/shop-recurring && sed -i 's/process.env.MEMBERSHIP_CENTS || 2900/process.env.MEMBERSHIP_CENTS || 10000/' server.js`);
  assert.equal(policyHits(edit.segs, 'cloud', { groups: edit.groups, home: HOME }), null, 'the price edit is no longer refused as a secret');
  assert.equal(policyHits(classify('cat .env').segs, 'cloud')?.kind, 'secret', 'reading a real .env file still is');
  assert.equal(policyHits(classify('cat ~/shop/.env.local').segs, 'cloud')?.kind, 'secret');
});

test('path patterns: folder and everything under it, a bare name anywhere, wildcards stay inside a folder name unless **', () => {
  const m = (pat, path) => compilePathPattern(pat, HOME).regex.test(path);
  assert.ok(m('~/Documents/taxes', '/home/tester/Documents/taxes') && m('~/Documents/taxes', '/home/tester/Documents/taxes/2025/a.pdf'));
  assert.ok(!m('~/Documents/taxes', '/home/tester/Documents/taxes2/a.pdf') && !m('~/Documents/taxes', '/home/tester/Documents/mytaxes') && !m('~/Documents/taxes', '/other/home/tester/Documents/taxes'));
  assert.ok(m('*.pfx', '/x/y/cert.pfx') && m('*.pfx', 'CERT.PFX') && !m('*.pfx', '/x/y/cert.pfx.txt'));
  assert.ok(m('taxes', '/a/taxes/b') && m('taxes', 'taxes') && !m('taxes', '/a/mytaxes/b'));
  assert.ok(m('/srv/backups/**', '/srv/backups/a/b/c') && !m('/srv/backups/**', '/srv/other/a'));
  assert.ok(m('~/a/*/secret', '/home/tester/a/x/secret/f') && !m('~/a/*/secret', '/home/tester/a/x/y/secret'));
  assert.ok(m('~/notes (old)/[x]', '/home/tester/notes (old)/[x]/f') && !m('~/notes (old)/[x]', '/home/tester/notes old/x'), 'regex characters in a path are literal');
  assert.ok(m('C:\\Users\\x\\vault', 'C:/Users/x/vault/a.txt'), 'a Windows path is read with / separators');
  assert.equal(compilePathPattern('~/Documents/taxes', HOME).literal, 'Documents/taxes');
  assert.equal(compilePathPattern('~/Documents/*', HOME).literal, null); assert.equal(compilePathPattern('/srv/backups', HOME).literal, null, 'only a plain path inside the home folder can be hidden from the sandbox');
});

test('patterns that would match everything, escape the folder or run away are refused; re: lines are checked too', () => {
  for (const bad of ['', '   ', '*', '**', '/', '/*', 'ab', '~/..', '~/../etc/passwd', 'a/../bbb', 'x\u0001yzw', 'q'.repeat(301), '*a*b*c*d*e*f*g*h*i*xyz', '**a**b**c**xyz']) assert.ok(compilePathPattern(bad, HOME).error, `path: ${JSON.stringify(bad).slice(0, 30)}`);
  assert.ok(!compilePathPattern('abc', HOME).error, 'three plain characters is enough');
  for (const bad of ['', '.*', '.', '/', 'x*', '(a+)+$', '(.*)*x', '[unclosed', 'a'.repeat(301), 'x\u0000y']) assert.ok(compileRegexLine(bad).error, `regex: ${JSON.stringify(bad).slice(0, 20)}`);
  assert.ok(compileRegexLine('(^|/)grading(/|$)').regex.test('/a/Grading/b') && !compileRegexLine('(^|/)grading(/|$)').error);
  for (const bad of ['a/b.pem', '*', 'ab', '', '*a*b*c*d*e*f*g*xyz']) assert.ok(compileNamePattern(bad).error, `name: ${bad}`);
  const n = (pat, name) => compileNamePattern(pat).regex.test(name); assert.ok(n('*.pem', 'a.PEM') && n('.env.*', '.env.local') && !n('.env.*', '.env') && n('id_*', 'id_rsa') && !n('*.pem', 'x.pem.bak'), 'a name pattern is anchored at both ends');
  for (const [k, spec] of SPEC.map((x) => [x.key, x])) if (['path', 'name', 'text'].includes(spec.kind)) for (const line of DEFAULTS[k]) if (line.startsWith('re:')) assert.ok(!compileRegexLine(line.slice(3)).error, `the built-in regex passes its own checks: ${line.slice(0, 40)}`);
});

test('command prefixes: plain words only; run-without-asking needs two words and never a shell, interpreter or destructive command', () => {
  assert.deepEqual(parsePrefix('  git   push ').words, ['git', 'push']);
  for (const bad of ['', 'git push; rm x', "git 'push'", 'echo $HOME', 'a | b', 'git push > x', 'one two three four five six seven']) assert.ok(parsePrefix(bad).error, bad);
  assert.deepEqual(parsePrefix('docker compose restart', { forAllow: true }).words, ['docker', 'compose', 'restart']);
  assert.ok(!parsePrefix('git push', { forAllow: true }).error);
  for (const bad of ['bash -c x', 'sudo systemctl restart x', 'rm -rf', '/usr/bin/python3 x.py', 'node --eval', 'env FOO=1', 'ssh host', 'find . -delete', 'docker', 'ask27b']) assert.ok(parsePrefix(bad, { forAllow: true }).error, bad);
  assert.ok(!parsePrefix('bash -c x').error && !parsePrefix('rm -rf').error, 'but an ALWAYS-ASK rule may name anything');
  assert.ok(!parsePrefix('bash -c x', { forAllow: true, lifted: new Set(['shells']) }).error && parsePrefix('ssh host', { forAllow: true, lifted: new Set(['shells']) }).error, 'lifting one guard lifts only that one');
});

test('validateRules: lists (everything you want in force) or delta (what is stored); names the bad line; the guard stops a shell on the read list', () => {
  const none = validateRules({ lists: {} }, { home: HOME }); assert.deepEqual([none.ok, none.delta], [true, {}], 'saying nothing changes nothing: every list is the built-in list');
  const same = validateRules({ lists: { secretPaths: [...DEFAULTS.secretPaths], toolAsk: [] } }, { home: HOME }); assert.deepEqual(same.delta, {}, 'sending the built-in lines back stores nothing');
  const v = validateRules({ lists: { secretPaths: [...DEFAULTS.secretPaths.filter((x) => x !== '.aws'), ' ~/Documents/taxes ', '~/documents/TAXES', '', '# a comment'], commandAsk: ['git push'] } }, { home: HOME });
  assert.ok(v.ok); assert.deepEqual(v.delta, { secretPaths: { add: ['~/Documents/taxes'], remove: ['.aws'] }, commandAsk: { add: ['git push'], remove: [] } }, 'trimmed, comment and blank dropped, a case-insensitive duplicate dropped, and only the change is kept');
  assert.equal(validateRules({ delta: { secretPaths: { add: ['~/x-folder'], remove: ['.SSH', 'not-a-built-in'] } } }, { home: HOME }).lists.secretPaths.includes('.ssh'), false, 'a remove matches a built-in line without regard to case; an unknown one is ignored');
  const bad = validateRules({ lists: { secretPaths: ['*', '~/fine/path'], readCommands: [...DEFAULTS.readCommands, 'bash', 'lsusb'], toolAsk: ['Not A Tool'], secretFileNames: ['a/b'], broadSearchRoots: ['relative'], sandboxHideSecret: ['../x', '/abs'], nope: [], studentPaths: 'text' } }, { home: HOME });
  assert.equal(bad.ok, false); const e = bad.errors.join('\n');
  for (const re of [/Secret folders and paths: "\*" is too broad/, /Read-only commands.*"bash" is guarded \("Shells and command wrappers"\)/, /Tools that always ask: "Not A Tool"/, /Secret file names: "a\/b" is a file name pattern/, /Search roots.*"relative" is not an absolute path/, /Folders hidden from every sandboxed command: "\.\.\/x"/, /"\/abs"/, /Unknown list "nope"/, /Private data paths: must be a list of text lines/]) assert.match(e, re);
  assert.ok(!/lsusb/.test(e), 'a harmless new command is accepted');
  assert.equal(validateRules({ lists: { readCommands: [...DEFAULTS.readCommands, 'lsusb'] } }, { home: HOME }).ok, true);
  assert.equal(validateRules({ lists: {}, delta: {} }).ok, false); assert.equal(validateRules({ lists: { secretPaths: Array.from({ length: MAX_ITEMS + 1 }, (_, i) => `~/folder-${i}`) } }, { home: HOME }).ok, false);
  assert.equal(validateRules(null).ok, false); assert.equal(validateRules([]).ok, false); assert.equal(validateRules({ surprise: 1 }).ok, false);
  assert.deepEqual(LIST_KEYS, SPEC.map((x) => x.key)); assert.ok(DEFAULTS.secretPaths.includes('.ssh') && DEFAULTS.readCommands.includes('grep') && DEFAULTS.toolAsk.length === 0);
});

test('the store: saves only the delta atomically at mode 600, keeps the previous version, applies at once, and logs counts but never the rules', () => {
  const dir = tmp(), file = join(dir, 'gateway-rules.json'), applied = [], audit = [];
  const s = createRulesStore({ file, home: HOME, apply: (c) => applied.push(c), audit: (e) => audit.push(e) });
  assert.deepEqual([s.read().source, s.read().problem], ['none', null]); assert.equal(applied.length, 1); assert.ok(applied[0].secret.length >= DEFAULTS.secretPaths.length, 'with no file the built-in walls are what is applied');
  const r = s.save({ delta: d({ secretPaths: ['~/Documents/taxes'], commandAsk: ['git push'] }, { secretPaths: ['.aws'] }) }, 'owner');
  assert.equal(r.source, 'local'); assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 2, lists: { secretPaths: { add: ['~/Documents/taxes'], remove: ['.aws'] }, commandAsk: { add: ['git push'], remove: [] } } }, 'only what differs from the built-ins is stored');
  assert.ok(applied.at(-1).secretExempt.length === 0 && applied.at(-1).commandAsk[0].text === 'git push'); assert.ok(!existsSync(`${file}.prev`), 'nothing to back up on the first save');
  s.save({ delta: d({ secretPaths: ['~/Documents/other'] }) }, 'owner'); assert.deepEqual(JSON.parse(readFileSync(`${file}.prev`, 'utf8')).lists.secretPaths.add, ['~/Documents/taxes'], 'the previous version is kept');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).lists.secretPaths, { add: ['~/Documents/other'], remove: [] }, 'a save replaces the whole delta: lists not sent are the built-in lines again');
  const before = readFileSync(file, 'utf8');
  assert.throws(() => s.save({ lists: { secretPaths: ['*'] } }, 'owner'), (e) => e.status === 400 && /too broad/.test(e.errors[0])); assert.equal(readFileSync(file, 'utf8'), before, 'a refused save changes nothing');
  assert.deepEqual(audit.map((a) => [a.tool, a.op, a.actor]), [['gateway_rules', 'save', 'owner'], ['gateway_rules', 'save', 'owner']]); assert.deepEqual(audit[0].changed, { secretPaths: { add: 1, remove: 1 }, commandAsk: { add: 1, remove: 0 } }); assert.ok(!JSON.stringify(audit).includes('taxes') && !JSON.stringify(audit).includes('.aws'), 'the audit holds counts, not rule text');
  s.reset('owner'); assert.equal(existsSync(file), false); assert.equal(s.read().source, 'none'); assert.ok(applied.at(-1).secret.length >= DEFAULTS.secretPaths.length); assert.ok(existsSync(`${file}.prev`));
});

test('the store view: every list with its lines in force, its built-in lines and what differs', () => {
  const file = join(tmp(), 'gateway-rules.json'), s = createRulesStore({ file, home: HOME, apply: () => {} });
  const v0 = s.view(); assert.equal(v0.lists.length, SPEC.length); assert.deepEqual(v0.sections.map((x) => x.id), ['secrets', 'student', 'writes', 'commands', 'guards', 'tools', 'sandbox']);
  const sp0 = v0.lists.find((l) => l.key === 'secretPaths'); assert.deepEqual([sp0.lines, sp0.defaults, sp0.added, sp0.removed], [DEFAULTS.secretPaths, DEFAULTS.secretPaths, [], []]);
  s.save({ lists: { secretPaths: [...DEFAULTS.secretPaths.filter((x) => x !== '.aws'), '~/vault-x'], toolAsk: ['todo_add'] } }, 'owner');
  const v1 = s.view(), sp = v1.lists.find((l) => l.key === 'secretPaths'), ta = v1.lists.find((l) => l.key === 'toolAsk');
  assert.deepEqual([sp.added, sp.removed, sp.lines.includes('.aws'), sp.lines.at(-1)], [['~/vault-x'], ['.aws'], false, '~/vault-x']); assert.deepEqual([ta.lines, ta.defaults, ta.added], [['todo_add'], [], ['todo_add']]);
  assert.equal(v1.lists.find((l) => l.key === 'secretFileNames').added.length, 0, 'a list he did not touch is the built-in list');
});

test('the store: a hand edit applies on the next refresh; a corrupt or invalid file is reported, never trusted, and the built-in walls apply; a version 1 file is read as additions', () => {
  const dir = tmp(), file = join(dir, 'gateway-rules.json'), applied = [];
  const s = createRulesStore({ file, home: HOME, apply: (c) => applied.push(c) });
  writeFileSync(file, JSON.stringify({ version: 2, lists: { secretPaths: { add: ['~/vault'] } } })); const n = applied.length; s.refresh(); assert.equal(applied.length, n + 1); assert.ok(s.read().lists.secretPaths.includes('~/vault'));
  s.refresh(); assert.equal(applied.length, n + 1, 'no change, no re-apply');
  writeFileSync(file, '{not json'); utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000)); assert.match(s.read().problem, /could not be read/); assert.deepEqual(s.read().delta, {}); assert.ok(applied.at(-1).secret.length >= DEFAULTS.secretPaths.length, 'the built-in walls apply');
  writeFileSync(file, JSON.stringify({ version: 2, lists: { secretPaths: { add: ['*'] } } })); utimesSync(file, new Date(Date.now() + 9000), new Date(Date.now() + 9000)); assert.match(s.read().problem, /were not used.*too broad/);
  setExtraRules(applied.at(-1)); assert.ok(isSecretPath('/home/tester/.ssh/id_ed25519'), 'the built-in wall is untouched by a bad file');
  writeFileSync(file, JSON.stringify({ version: 1, secretPaths: ['~/legacy-vault'], commandAsk: ['git push'] })); utimesSync(file, new Date(Date.now() + 12000), new Date(Date.now() + 12000));
  assert.equal(s.read().problem, null); assert.deepEqual([s.read().delta.secretPaths.add, s.read().delta.secretPaths.remove, s.read().delta.commandAsk.add], [['~/legacy-vault'], [], ['git push']], 'an old additive file keeps working');
});

// ---- editing the built-in walls themselves (the user, 2026-11-13: "the soul and boundaries/rules sections edit the built in walls and tune them")
test('secret folders: add yours, remove a built-in one; a typed ~/ path is caught; the file-name rules still apply to what is left', () => {
  assert.equal(policyHits(classify('cat /home/tester/.kube/config').segs, 'cloud')?.kind, 'secret', 'built-in');
  apply(d({ secretPaths: ['~/Documents/taxes', '*.pfx'] }, { secretPaths: ['.kube'] }));
  assert.ok(isSecretPath('/home/tester/Documents/taxes/a.pdf') && isSecretPath('/x/cert.pfx') && !isSecretPath('/home/tester/Documents/other/a.pdf') && !isSecretPath('/home/tester/Documents/taxes-notes.md'));
  assert.equal(isSecretPath('/home/tester/.kube/config'), false, 'the removed built-in folder is no longer a wall'); assert.equal(isSecretPath('/home/tester/.ssh/id_rsa'), true, 'the others are');
  assert.equal(isSecretPath('/home/tester/.kube/api-token.txt'), true, 'a file inside it still meets the file-name rules');
  for (const klass of ['cloud', 'local']) { assert.equal(policyHits(classify('cat /home/tester/Documents/taxes/a.pdf').segs, klass)?.kind, 'secret', klass); assert.equal(policyHits(classify('cat ~/Documents/taxes/a.pdf').segs, klass)?.kind, 'secret', `~ form, ${klass}`); assert.equal(policyHits(classify('cat /home/tester/.kube/config').segs, klass), null); }
  const cd = classify('cd ~/Documents && cat taxes/a.pdf'); assert.equal(policyHits(cd.segs, 'cloud', { groups: cd.groups, home: HOME })?.kind, 'secret', 'a relative operand after cd is resolved and checked');
  setExtraRules(null); assert.equal(isSecretPath('/home/tester/.kube/config'), true, 'back to the built-in wall');
});

test('secret file names and argument text: remove the over-broad built-in rules and the false positives go, the rest stay', () => {
  for (const p of ['/home/tester/docs/tokens.md', '/home/tester/src/contextTokens.js', '/home/tester/notes/my-credentials-howto.md']) assert.equal(isSecretPath(p), true, `built-in: ${p}`);
  assert.equal(policyHits(classify('grep -c x /home/tester/src/contextTokens.js').segs, 'cloud')?.kind, 'secret');
  assert.equal(policyHits(classify('cat /app/dir.env/readme.md').segs, 'cloud')?.kind, 'secret', 'the .env text heuristic catches a folder that merely ends in .env');
  apply(d({}, { secretFileNames: ['*token*', '*credential*'], secretArgText: [ENV_TEXT_RULE] }));
  assert.equal(policyHits(classify('cat /app/dir.env/readme.md').segs, 'cloud'), null, 'removing only the text heuristic frees it');
  for (const p of ['/home/tester/docs/tokens.md', '/home/tester/src/contextTokens.js', '/home/tester/notes/my-credentials-howto.md']) assert.equal(isSecretPath(p), false, p);
  assert.equal(policyHits(classify('grep -c x /home/tester/src/contextTokens.js').segs, 'cloud'), null);
  assert.equal(isSecretPath('/home/tester/app/.env'), true, 'a real .env is still a secret by its file name'); assert.equal(isSecretPath('/home/tester/notes/secret-plans.md'), true, '*secret* is still there'); assert.equal(isSecretPath('/home/tester/x/server.pem'), true);
  assert.equal(policyHits(classify('cat process.env').segs, 'cloud')?.kind, 'secret', 'process.env is still caught by the *.env FILE NAME rule: the lists are independent');
  apply(d({}, { secretFileNames: ['*.env'], secretArgText: [ENV_TEXT_RULE] })); assert.equal(policyHits(classify('cat process.env').segs, 'cloud'), null, 'remove that one too and it passes'); assert.equal(looksSecret('process.env'), false); assert.equal(looksSecret('/home/tester/app/.env'), true, 'a real .env still matches .env');
  apply(d({ secretFileNames: ['*.pfx', 're:^vault-.*\\.json$'] })); assert.ok(isSecretPath('/x/cert.pfx') && isSecretPath('/x/Vault-main.json') && !isSecretPath('/x/vault-main.txt'));
});

test('student data: edit the patterns, containers, web words and search roots; exceptions narrow the guess; none of it touches a secret', () => {
  assert.equal(isStudentPath('/home/tester/private/class1/a.docx'), true, 'built-in guess');
  assert.equal(isStudentPath('/home/tester/.local/share/neon/x'), true); assert.equal(policyHits(classify('docker logs nextcloud').segs, 'cloud')?.kind, 'student'); assert.equal(looksStudentUrl('http://host/nextcloud/doc'), true); assert.equal(policyHits(classify('grep -rn x /home/neon').segs, 'cloud')?.kind, 'broad');
  apply(d({ studentPaths: ['~/Documents/advising'], studentExceptions: ['~/private/public-notes', '.ssh'], studentContainers: ['webcam'], studentUrlText: ['portal'], broadSearchRoots: ['/opt'] }, { studentPaths: [String.raw`re:\.local[\\/]share[\\/]neon([\\/]|$)`], studentContainers: ['nextcloud'], studentUrlText: ['nextcloud'], broadSearchRoots: ['/home/neon'] }));
  assert.ok(isStudentPath('/home/tester/Documents/advising/x.docx') && isStudentPath('/home/tester/private/class1/a.docx')); assert.equal(isStudentPath('/home/tester/.local/share/neon/x'), false, 'a removed built-in pattern is gone');
  assert.equal(isStudentPath('/home/tester/private/public-notes/a.md'), false, 'the exception beats the built-in guess');
  assert.equal(policyHits(classify('cat /home/tester/Documents/advising/x.docx').segs, 'cloud')?.kind, 'student'); assert.equal(policyHits(classify('cat /home/tester/Documents/advising/x.docx').segs, 'local'), null);
  assert.equal(policyHits(classify('docker logs nextcloud').segs, 'cloud'), null); assert.equal(policyHits(classify('docker logs webcam').segs, 'cloud')?.kind, 'student');
  assert.equal(looksStudentUrl('http://host/nextcloud/doc'), false); assert.equal(looksStudentUrl('http://host/portal/x'), true);
  assert.equal(policyHits(classify('grep -rn x /home/neon').segs, 'cloud'), null); assert.equal(policyHits(classify('grep -rn x /opt/').segs, 'cloud')?.kind, 'broad'); assert.equal(policyHits(classify('grep -rn x /').segs, 'cloud')?.kind, 'broad');
  assert.equal(isSecretPath('/home/tester/.ssh/id_rsa'), true, 'a student exception cannot unlock a secret'); assert.equal(policyHits(classify('cat /home/tester/.ssh/id_rsa').segs, 'local')?.kind, 'secret');
});

test('write cards: edit the folders and the file names that always ask', () => {
  assert.equal(needsCardToWrite('/home/tester/Documents/syllabi/a.md'), false); assert.ok(needsCardToWrite('/opt/neon/app/a.mjs') && needsCardToWrite('/home/tester/p/deploy.sh') && needsCardToWrite('/home/tester/p/node_modules/x/y.js'));
  apply(d({ writeCardPaths: ['~/Documents/syllabi'], writeCardFileNames: ['*.tf'] }, { writeCardPaths: ['node_modules'], writeCardFileNames: ['*.sh'] }));
  assert.ok(needsCardToWrite('/home/tester/Documents/syllabi/a.md') && needsCardToWrite('/home/tester/p/main.tf') && needsCardToWrite('/opt/neon/x.mjs') && needsCardToWrite('/home/tester/p/package.json'));
  assert.ok(!needsCardToWrite('/home/tester/Documents/notes/a.md') && !needsCardToWrite('/home/tester/p/node_modules/x/y.js') && !needsCardToWrite('/home/tester/p/deploy.sh'), 'removed built-ins are gone');
});

test('commands: edit the lists that run without asking; a harmless command can be added, a shell cannot; removing a command makes it ask', () => {
  assert.equal(classify('grep x f').tier, 'read'); assert.equal(classify('lsusb').tier, 'risky'); assert.equal(classify('git status').tier, 'read'); assert.equal(classify('docker restart traefik').tier, 'risky'); assert.equal(classify('docker restart webcam').tier, 'safe'); assert.equal(classify('systemctl --user restart neon').tier, 'risky');
  assert.equal(classify('docker ps').tier, 'read'); assert.equal(classify('systemctl status ssh').tier, 'read');
  apply(d({ readCommands: ['lsusb'], gitReadSubcommands: ['grep'], dockerReadSubcommands: ['events'], systemctlReadSubcommands: ['is-system-running'], systemctlUserUnits: ['neon'], systemctlSafeSubcommands: ['stop'], dockerNeverRestart: ['webcam'] },
    { readCommands: ['grep'], gitReadSubcommands: ['status'], dockerNeverRestart: ['traefik'], dockerReadSubcommands: ['ps'], systemctlReadSubcommands: ['status'] }));
  assert.equal(classify('lsusb').tier, 'read', 'an added command runs without asking'); assert.equal(classify('grep x f').tier, 'risky', 'a removed one asks'); assert.equal(classify('ls | grep x').tier, 'risky', 'inside a pipeline too');
  assert.equal(classify('git status').tier, 'risky'); assert.equal(classify('git grep foo').tier, 'read'); assert.equal(classify('docker restart traefik').tier, 'safe', 'no longer on the never list'); assert.equal(classify('docker restart webcam').tier, 'risky', 'newly on it');
  assert.equal(classify('docker events').tier, 'read'); assert.equal(classify('docker ps').tier, 'risky'); assert.equal(classify('systemctl is-system-running').tier, 'read'); assert.equal(classify('systemctl status ssh').tier, 'risky');
  assert.equal(classify('systemctl --user restart neon').tier, 'safe'); assert.equal(classify('systemctl --user stop neon').tier, 'safe');
  setExtraRules(null); assert.equal(classify('grep x f').tier, 'read');
});

test('secret exceptions: lift the wall for one path, built-in or yours, by every spelling (absolute, ~/, after a cd), and leave the rest of the folder walled', () => {
  assert.equal(policyHits(classify('cat /home/tester/.ssh/config').segs, 'cloud')?.kind, 'secret', 'walled by default');
  apply(d({ secretExceptions: ['~/.ssh/config', '~/projects/app/.env'] }));
  for (const p of ['/home/tester/.ssh/config', '~/.ssh/config', '/home/tester/projects/app/.env']) { assert.equal(isSecretPath(p), false, p); assert.equal(looksSecret(p), false, `looksSecret ${p}`); }
  assert.equal(isSecretPath('/home/tester/.ssh/id_ed25519'), true, 'the rest of ~/.ssh is still walled'); assert.equal(isSecretPath('/home/tester/projects/other/.env'), true, 'and another project\'s .env');
  for (const klass of ['cloud', 'local']) { assert.equal(policyHits(classify('cat /home/tester/.ssh/config').segs, klass), null, klass); assert.equal(policyHits(classify('cat ~/.ssh/config').segs, klass), null, `~ form, ${klass}`); }
  const cd = classify('cd ~/projects/app && cat .env'); assert.equal(policyHits(cd.segs, 'cloud', { groups: cd.groups, home: HOME }), null, 'a relative operand after cd resolves to the exempt path');
  assert.equal(policyHits(classify('cat ~/.ssh/id_ed25519').segs, 'cloud')?.kind, 'secret'); const cd2 = classify('cd ~/.ssh && cat id_ed25519'); assert.equal(policyHits(cd2.segs, 'cloud', { groups: cd2.groups, home: HOME })?.kind, 'secret');
  const rel = (cmd) => { const x = classify(cmd); return policyHits(x.segs, 'cloud', { groups: x.groups, home: HOME })?.kind ?? 'allowed'; };
  assert.deepEqual(['cat .env', 'cd ~/projects/other && cat .env', 'cd ~/projects/app && cat ../other/.env', 'cd ~/projects/app && cat id_rsa'].map(rel), ['secret', 'secret', 'secret', 'secret'], 'a relative operand outside the exempt path is still refused');
  setExtraRules(null); assert.equal(isSecretPath('/home/tester/.ssh/config'), true, 'remove the exception and the wall is back');
});

test('a secret exception beats your own secret rules too, but only for what it matches', () => {
  apply(d({ secretPaths: ['~/Documents/taxes'], secretExceptions: ['~/Documents/taxes/public'] }));
  assert.equal(isSecretPath('/home/tester/Documents/taxes/2025/a.pdf'), true); assert.equal(isSecretPath('/home/tester/Documents/taxes/public/summary.md'), false); assert.equal(isSecretPath('/home/tester/Documents/taxes/public-notes.md'), true, 'a neighbor with a similar name is not exempt');
  assert.equal(policyHits(classify('cat ~/Documents/taxes/public/x.md').segs, 'cloud'), null);
});

test('the sandbox hide lists are lists too: unhide a folder, hide another; an exempt folder (or all of it) is unhidden; one file inside leaves the folder hidden', () => {
  const hidden = (klass = 'local') => hideList({ home: HOME, klass });
  assert.ok(hidden().includes('/home/tester/.config/gh') && hidden().includes('/home/tester/.ssh') && !hidden().includes('/home/tester/.local/share/neon') && hidden('cloud').includes('/home/tester/.local/share/neon'));
  apply(d({ sandboxHideSecret: ['Documents/taxes'], sandboxHideStudent: ['Documents/advising'] }, { sandboxHideSecret: ['.gnupg'], sandboxHideStudent: ['workspace/private'] }));
  assert.ok(hidden().includes('/home/tester/Documents/taxes') && !hidden().includes('/home/tester/.gnupg') && hidden('cloud').includes('/home/tester/Documents/advising') && !hidden('cloud').includes('/home/tester/workspace/private') && !hidden().includes('/home/tester/Documents/advising'));
  apply(d({ secretExceptions: ['~/.config/gh'] })); assert.ok(!hidden().includes('/home/tester/.config/gh') && !hidden('cloud').includes('/home/tester/.config/gh') && hidden().includes('/home/tester/.ssh'), 'the exempt folder is visible, the others are not');
  apply(d({ secretExceptions: ['~/.ssh/**'] })); assert.ok(!hidden().includes('/home/tester/.ssh'), 'an exemption for everything under it unhides the folder');
  apply(d({ secretExceptions: ['~/.ssh/config'] })); assert.ok(hidden().includes('/home/tester/.ssh'), 'one file inside: the folder stays hidden (read_file and the Claude gate honor it; a sandboxed command cannot see it)');
  apply(d({ secretPaths: ['~/Documents/taxes'], secretExceptions: ['~/Documents/taxes'] })); assert.ok(!hidden().includes('/home/tester/Documents/taxes'), 'a plain home path you add to the secret folders is hidden too, unless exempt');
  apply(d({ secretPaths: ['~/Documents/taxes', '*.pfx'], studentPaths: ['~/Documents/advising'] })); assert.ok(hidden().includes('/home/tester/Documents/taxes') && !hidden().includes('/home/tester/Documents/advising') && hidden('cloud').includes('/home/tester/Documents/advising') && ![...hidden(), ...hidden('cloud')].some((p) => p.includes('pfx')), 'a wildcard rule is enforced by the policy, not by hiding');
});

test('command rules: an always-ask prefix wins (even through flags, chains and a path to the command); a run-without-asking prefix lifts only "not on the safe list"', () => {
  assert.equal(classify('docker compose ps').tier, 'read'); assert.equal(classify('docker compose down').tier, 'risky');
  apply(d({ commandAsk: ['git push', 'docker compose'] }));
  for (const cmd of ['git push origin main', 'git -C /x push', 'cd ~/repo && git push', 'docker compose ps', '/usr/bin/git push']) { const c = classify(cmd); assert.equal(c.tier, 'risky', cmd); assert.match(c.why, /your gateway rule "(git push|docker compose)" always asks first/, cmd); }
  assert.equal(classify('git status').tier, 'read'); assert.equal(classify('docker ps').tier, 'read');
  apply(d({ commandAllow: ['docker compose down'] }));
  for (const cmd of ['docker compose down', 'docker compose down -v', 'docker compose down | tail -n 3']) assert.equal(classify(cmd).tier, 'safe', cmd);
  for (const cmd of ['docker compose up', 'docker rm x', 'docker compose', 'tail x | docker compose down', 'docker compose down > /tmp/x', 'docker compose down $(id)']) assert.equal(classify(cmd).tier, 'risky', cmd);
  assert.equal(policyHits(classify('docker compose down /home/tester/.ssh/id_rsa').segs, 'cloud')?.kind, 'secret', 'a pre-approved command still meets the secret wall');
  apply(d({ commandAllow: ['docker compose down'], commandAsk: ['docker compose down'] })); assert.equal(classify('docker compose down').tier, 'risky', 'ask beats allow');
});

test('"Check a path" says what the walls say, names each rule as built-in or yours, and agrees with the real predicates on every path', () => {
  apply(d({ secretPaths: ['~/Documents/taxes'], secretExceptions: ['~/.ssh/config'], studentPaths: ['~/Documents/advising'], studentExceptions: ['~/private/public-notes'], writeCardPaths: ['~/Documents/syllabi'] }));
  const e = explainPath('~/.ssh/config');
  assert.deepEqual([e.path, e.secret.blocked, e.secret.exemptedBy, e.secret.rules], ['/home/tester/.ssh/config', false, 'your rule "~/.ssh/config"', ['built-in ".ssh"']]);
  assert.deepEqual(explainPath('/home/tester/.ssh/id_rsa').secret.rules, ['built-in ".ssh"', 'built-in "id_*"']); assert.deepEqual(explainPath('/home/tester/Documents/taxes/a.pdf').secret.rules, ['your rule "~/Documents/taxes"']);
  assert.deepEqual(explainPath('/home/tester/proj/package.json').writeCard.rules, ['built-in "package.json"']); assert.deepEqual(explainPath('~/Documents/syllabi/a.md').writeCard.rules, ['your rule "~/Documents/syllabi"']);
  assert.equal(explainPath('/home/tester/private/public-notes/a.md').student.exemptedBy, 'your rule "~/private/public-notes"'); assert.match(explainPath('/home/tester/Grading/c1/a.docx').student.rules[0], /^built-in "re:/);
  for (const p of ['/home/tester/.ssh/config', '/home/tester/.ssh/id_rsa', '~/.ssh/config', '/home/tester/Documents/taxes/a.pdf', '/home/tester/notes/api-token.md', '/home/tester/.env', '/home/tester/proj/.env.example', '/home/tester/Grading/c1/a.docx', '/home/tester/Grading/public-notes/x', '/home/tester/Documents/advising/y', '/home/tester/proj/package.json', '/home/tester/Documents/syllabi/s.md', '/home/tester/Documents/plain.md', '/home/tester/old-workbench/shell/a.mjs', 'C:\\Users\\x\\.ssh\\config']) {
    const x = explainPath(p); assert.equal(x.secret.blocked, isSecretPath(p), `secret ${p}`); assert.equal(x.student.blocked, isStudentPath(p), `student ${p}`); assert.equal(x.writeCard.needsCard, needsCardToWrite(p), `write ${p}`);
  }
});



test('the read-only notes describe logic that lives in the code, and the tool list says how each tool behaves and which ones you marked', () => {
  const b = describeLogic(); assert.deepEqual(b.map((s) => s.id), ['judging', 'flags', 'writes', 'always']); assert.ok(b.every((s) => s.items.length && s.blurb && s.who));
  assert.ok(b.find((s) => s.id === 'always').items.some((x) => /redaction/i.test(x)) && b.find((s) => s.id === 'flags').items.some((x) => /--amend/.test(x)));
  apply(d({ toolAsk: ['todo_add'] }));
  const rows = describeTools([{ name: 'run_command', description: 'Run a shell command on a device. More words that go on.', server: 'built-in' }, { name: 'ha_turn_on', description: 'Turn on a light.', server: 'homeassistant', approveIf: 'garage|door', tier: 'safe' }, { name: 'phone_read_notifications', description: 'x', server: 'phone', tier: 'confirm', localOnly: true }, { name: 'todo_add', description: 'Add a to-do.', server: 'built-in', rule: true }]);
  const t = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.match(t.run_command.how, /small safe changes run; anything else asks/); assert.match(t.ha_turn_on.how, /Asks when it touches doors/); assert.match(t.phone_read_notifications.how, /Private model only\. The phone asks for a tap/);
  assert.equal(t.todo_add.rule, true); assert.equal(t.run_command.summary, 'Run a shell command on a device.'); assert.deepEqual(rows.map((r) => r.name), [...rows.map((r) => r.name)].sort());
});

// ---- the gateway: a tool marked "always ask" shows a card first, runs when approved, and never loops
function world() {
  const audit = [], ranWith = [];
  const devices = { known: () => ['remote1', 'neon'], runCommand: async (d, c, o) => { ranWith.push({ d, c, o }); return { ok: true, code: 0, output: `ran: ${c}` }; }, readFile: async () => 'x', listDir: async () => 'a', writeFile: async () => ({}), undoWrite: async () => ({}) };
  const ran = []; const scheduler = { list: () => { ran.push('schedule_list'); return []; } };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwrasks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!(['run_command', 'write_file', 'read_file', 'list_dir'].includes(a.tool) || gw.needsApproval(a.tool))) throw Object.assign(new Error('not an action that can be approved'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; },
    say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: '/home/neon', scheduler });
  return { gw, asks, audit, ranWith, ran };
}
const cloud = { user: 'claude', class: 'cloud' };

test('a tool marked "always ask" shows a card before it runs; approving runs it once; an unmarked tool and the shell\'s own clock are unaffected', async () => {
  const w = world();
  assert.match((await w.gw.call('schedule_list', {}, cloud)).text, /Nothing is scheduled/); assert.deepEqual(w.ran, ['schedule_list'], 'runs straight away with no rule');
  apply(d({ toolAsk: ['schedule_list'] }));
  assert.equal(w.gw.needsApproval('schedule_list'), true); assert.equal(w.gw.needsApproval('schedule_add'), false); assert.equal(w.gw.needsApproval('no_such_tool'), false);
  const r = await w.gw.call('schedule_list', {}, cloud);
  assert.ok(r.ev, 'a card was raised'); assert.equal(w.ran.length, 1, 'and the tool did not run'); assert.match(r.text, /End your turn/); assert.equal(w.audit.at(-1).tier, 'rule-ask');
  assert.match(r.ev.data.details.join('\n'), /your gateway rules say this tool always asks first/);
  w.asks.release('claude-code');
  const ok = await w.asks.answer(r.ev.id, { choice: 'Approve' }, 'owner');
  assert.deepEqual(w.ran, ['schedule_list', 'schedule_list'], 'approving ran it exactly once more'); assert.match(ok.followUp, /Done\.\nNothing is scheduled/); assert.equal(w.audit.at(-1).tier, 'approved');
  w.asks.release('claude-code'); const sched = await w.gw.call('schedule_list', {}, { user: 'scheduler', class: 'local' }); assert.ok(!sched.ev, 'the shell\'s own clock is exempt'); assert.equal(w.ran.length, 3);
  setExtraRules(null); w.asks.release('claude-code'); assert.ok(!(await w.gw.call('schedule_list', {}, cloud)).ev, 'removing the rule removes the card');
});

test('a refusal caused only by argument TEXT says so, and which elevation scope lifts it; a real secret path keeps the plain message', async () => {
  const w = world();
  await assert.rejects(() => w.gw.call('run_command', { device: 'remote1', command: 'echo "see .env please"' }, cloud), (e) => /secret-name pattern/.test(e.message) && /not a protected file/.test(e.message) && /scope "secrets" lifts it; scope "code" does not/.test(e.message) && !/is a secret\./.test(e.message), 'text-only match');
  await assert.rejects(() => w.gw.call('run_command', { device: 'remote1', command: 'cat /home/neon/.ssh/id_ed25519' }, cloud), /refused: .* is a secret\./, 'a real credential path keeps the plain message');
  assert.deepEqual(policyHits([['cat', '.ssh/config']], 'cloud'), { kind: 'secret', arg: '.ssh/config' }, 'a path match carries no `by` marker');
  assert.deepEqual(policyHits([['echo', 'see .env please']], 'cloud'), { kind: 'secret', arg: 'see .env please', by: 'text' });
});

test('always-ask on run_command: even a plain read asks, the card says why, and approval still passes the secret wall', async () => {
  const w = world(); apply(d({ toolAsk: ['run_command'] }));
  const r = await w.gw.call('run_command', { device: 'remote1', command: 'ls /home/neon' }, cloud);
  assert.ok(r.ev && w.ranWith.length === 0); assert.match(r.ev.data.details.join('\n'), /your gateway rules say run_command always asks first/);
  w.asks.release('claude-code'); await w.asks.answer(r.ev.id, { choice: 'Approve' }, 'owner'); assert.equal(w.ranWith.length, 1); assert.equal(w.ranWith[0].c, 'ls /home/neon');
  w.asks.release('claude-code');
  await assert.rejects(() => w.gw.call('run_command', { device: 'remote1', command: 'cat /home/neon/.ssh/id_ed25519' }, cloud), /refused: .* is a secret/, 'the secret wall answers before any card');
  assert.equal(w.asks.open().length, 0, 'and no card was raised for it');
});

test('always-ask on read_file, list_dir and write_file: their own walls answer first, then a card, then it runs once', async () => {
  const w = world(); apply(d({ toolAsk: ['read_file', 'list_dir', 'write_file'] }));
  for (const [tool, args] of [['read_file', { device: 'remote1', path: '/home/neon/.ssh/id_ed25519' }], ['list_dir', { device: 'remote1', path: '/home/neon/.ssh' }], ['write_file', { device: 'remote1', path: '/home/neon/.ssh/x', content: 'x' }]]) await assert.rejects(() => w.gw.call(tool, args, cloud), /holds secrets/, `${tool}: a secret is refused, not asked about`);
  assert.equal(w.asks.open().length, 0);
  const r = await w.gw.call('read_file', { device: 'remote1', path: '/home/neon/projects/a.txt' }, cloud);
  assert.ok(r.ev && /Read remote1:\/home\/neon\/projects\/a\.txt/.test(r.ev.data.question), 'an ordinary read now asks'); assert.equal(w.audit.at(-1).tier, 'rule-ask');
  w.asks.release('claude-code'); assert.match((await w.asks.answer(r.ev.id, { choice: 'Approve' }, 'owner')).followUp, /approved \("Read remote1:\/home\/neon\/projects\/a\.txt"\)\]\nx$/, 'approving returns the file text once');
  w.asks.release('claude-code'); const wr = await w.gw.call('write_file', { device: 'remote1', path: '/home/neon/projects/notes.md', content: 'hello' }, cloud);
  assert.ok(wr.ev, 'a write that would run straight away now asks'); w.asks.release('claude-code');
  const sw = await w.gw.call('read_file', { device: 'remote1', path: '/home/neon/Grading/c1/a.docx' }, cloud); assert.ok(sw.ev && /student-data/.test(sw.ev.data.details.join(' ') + sw.text), 'a student path still gets the override card, not a plain one');
});

test('a card for an always-ask tool can never be used to read a Nextcloud student folder as a cloud engine', async () => {
  const w = world(); const seen = []; const gw = createGateway({ devices: { known: () => ['neon'] }, ha: null, upstreams: {}, asks: w.asks, audit: () => {}, home: '/home/neon', nextcloud: { ls: async (p) => { seen.push(p); return 'listing'; }, cat: async (p) => { seen.push(p); return 'text'; } } });
  await assert.rejects(() => gw.executeApproved('nc_cat', { path: '/Private/c1/a.txt' }, cloud), /marked as student data/); assert.deepEqual(seen, []);
  assert.match(await gw.executeApproved('nc_cat', { path: '/Private/c1/a.txt', studentOverride: true }, cloud), /text/, 'a real override card still works'); assert.match(await gw.executeApproved('nc_ls', { path: '/Documents' }, cloud), /listing/);
  assert.match(await gw.executeApproved('nc_cat', { path: '/Private/c1/a.txt' }, { user: 'opencode', class: 'local' }), /text/, 'and the private model may');
});

test('describeTools lists every gateway tool with its source and whether your rule marks it', () => {
  const w = world(); apply(d({ toolAsk: ['run_command'] }));
  const rows = w.gw.describeTools(), names = rows.map((r) => r.name);
  assert.ok(names.includes('run_command') && names.includes('write_file') && names.includes('schedule_list'));
  assert.equal(rows.find((r) => r.name === 'run_command').rule, true); assert.equal(rows.find((r) => r.name === 'write_file').rule, false); assert.ok(rows.every((r) => r.server === 'built-in'));
  assert.deepEqual(getExtraRules().toolAsk, ['run_command']);
});

// ---- command guards (the user, 2026-11-13: a switch per guard, usually off)
test('command guards: each starts on and blocks its own commands on both command lists; lifting one lifts only that one; the walls and the shell-feature check still apply', () => {
  assert.deepEqual(GUARDS.map((g) => g.id), ['shells', 'privilege', 'interpreters', 'runners', 'remote', 'destructive']); assert.equal(NEVER_ALLOW.size, 82, 'the same 82 commands the guard covered before it was split into switches');
  assert.ok(DEFAULTS.readCommands.every((w) => !NEVER_ALLOW.has(w)), 'no built-in read command is guarded, so a guard never blocks a built-in line');
  for (const g of GUARDS) {
    const w = g.words[0], r = validateRules({ lists: { readCommands: [...DEFAULTS.readCommands, w] } }, { home: HOME }), a = validateRules({ lists: { commandAllow: [`${w} x`] } }, { home: HOME });
    assert.ok(!r.ok && r.errors[0].includes(`("${g.title}")`) && /Command guards/.test(r.errors[0]), `read list: ${w} is blocked by "${g.title}"`); assert.ok(!a.ok && a.errors[0].includes(`("${g.title}")`), `run-without-asking list: ${w} x`);
    assert.ok(validateRules({ lists: { guardsLifted: [g.id], readCommands: [...DEFAULTS.readCommands, w], commandAllow: [`${w} x`] } }, { home: HOME }).ok, `lifted: ${w} is accepted`);
  }
  const shellsOnly = (extra) => validateRules({ lists: { guardsLifted: ['shells'], ...extra } }, { home: HOME });
  assert.ok(shellsOnly({ readCommands: [...DEFAULTS.readCommands, 'bash'] }).ok); for (const other of ['sudo', 'python3', 'find', 'ssh', 'rm']) assert.ok(!shellsOnly({ readCommands: [...DEFAULTS.readCommands, other] }).ok, `${other} is still guarded when only the shells guard is lifted`);
  const v = validateRules({ lists: { guardsLifted: ['shells', 'remote'], readCommands: [...DEFAULTS.readCommands, 'bash'] } }, { home: HOME }); assert.deepEqual(v.delta.guardsLifted, { add: ['shells', 'remote'], remove: [] }, 'a lifted guard is stored like any edit'); assert.deepEqual([...v.compiled.guardsLifted], ['shells', 'remote']);
  assert.deepEqual([...validateRules({ lists: {} }, { home: HOME }).compiled.guardsLifted], [], 'every guard is on by default'); assert.match(validateRules({ lists: { guardsLifted: ['everything'] } }, { home: HOME }).errors[0], /"everything" is not a guard/);
  // what lifting does, end to end
  apply(d({ guardsLifted: ['shells'], readCommands: ['bash'] })); assert.equal(classify('bash -c ls').tier, 'read', 'a listed shell runs without a card');
  const cs = classify("bash -c 'cat /home/tester/.ssh/id_rsa'"); assert.equal(policyHits(cs.segs, 'cloud')?.kind, 'secret', 'but the secret wall still reads its arguments'); assert.equal(classify('bash -c "$(id)"').tier, 'risky', 'and a shell feature still makes the whole command ask'); assert.equal(classify('ls | bash -c ls').tier, 'read');
  apply(d({ guardsLifted: ['privilege'], commandAllow: ['sudo systemctl restart foo'] })); assert.equal(classify('sudo systemctl restart foo').tier, 'safe'); assert.equal(classify('sudo systemctl restart bar').tier, 'risky', 'only that prefix'); assert.equal(classify('sudo rm -rf x').tier, 'risky');
  assert.ok(validateRules({ lists: { guardsLifted: ['privilege'], commandAllow: ['sudo'] } }, { home: HOME }).errors[0].includes('at least two words'), 'a one-word prefix is still refused: the two-word rule is separate from the guards');
  // the documented trade of lifting "runners": find and sed already run in safe forms; listing them replaces the flag checks
  assert.equal(classify('find . -delete').tier, 'risky'); apply(d({ guardsLifted: ['runners'], readCommands: ['find'] })); assert.equal(classify('find . -delete').tier, 'read', 'listing find replaces its -exec/-delete check (the screen says so)');
  // turning a guard back on while a line depends on it is refused with the reason, and a built-in line is never blocked
  const back = validateRules({ lists: { readCommands: [...DEFAULTS.readCommands, 'bash'] } }, { home: HOME }); assert.equal(back.ok, false); assert.equal(validateRules({ lists: { readCommands: [...DEFAULTS.readCommands] } }, { home: HOME }).ok, true);
});
