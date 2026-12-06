import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as live from '../core/policy/policy.mjs';
import * as liveC from '../core/policy/classify.mjs';
import * as old from './fixtures/legacy-policy.mjs';
import * as oldC from './fixtures/legacy-classify.mjs';
import { DEFAULTS, SPEC, compileLists } from '../core/policy/wall-lists.mjs';
import { createRulesStore } from '../core/policy/rules-store.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMarks } from './user-marks.mjs';

// The walls became editable lists that start as the built-in rules. This holds the pre-filled defaults to the ORIGINAL hard-coded walls (a frozen copy in test/fixtures):
// across ~14,000 path spellings and ~170 commands, nothing the original refused is allowed now, and the only differences are the two deliberate tightenings
// (matching is case-insensitive, and a folder rule also matches a path that STARTS with the folder) plus the recursion check that now sees `grep -rn`.
// 2026-12-05: Neon no longer guesses what is private, so the private-data lists start empty. The comparison runs as a user who listed the original guesses themselves (test/user-marks.mjs): the wall for
// listed folders, addresses, containers and search roots must still behave like the original. The secret lists are unchanged.
afterEach(() => live.setExtraRules(null));
// The portable build dropped the lab-only entries (the original lab's tools, its grading folders and its services) and added the container's own paths.
// Those are the ONLY places the defaults may differ from the frozen original: LAB inputs may be looser, NEW inputs may be stricter. Everything else must match exactly.
const LAB = /old-workbench|memq|board-mcp|old-secrets|registry-mcp|pcdo|omnigent|\.neon-node|agent-bridge|oldapp|old-app|grad(er|ing)|submission|nextcloud|canvas|\.record\.json|batch|workbench|keyrings/i;
const NEW = /^\/run\/secrets|\.local[\\/]share[\\/]neon|(^|[\\/])private([\\/]|$)|^\/opt\/neon|\.config[\\/]neon/i;

const roots = ['/home/neon', '/home/neon/projects/app', '/srv/x', '/root', 'C:\\Users\\user', '~', ''];
const mids = ['', '.ssh', '.gnupg', '.config/gh', '.config/other', '.config/memq', '.codex', '.claude', '.claude/projects/x/memory', '.aws', '.kube', '.docker', '.docker/config.json', '.railway', '.railway-deploy', '.local/share/opencode', '.local/share/keyrings', '.local/share/applications', 'agent-bridge', 'Agent-Bridge', '.neon-node', 'old-workbench', 'old-workbench/data', 'old-workbench/shell/data', 'old-workbench/shell/data/codex-home', 'old-workbench/shell/data/uploads/main', 'old-workbench/shell/gateway', 'Grading/c1', 'grading', 'students', 'student/work', 'student work', 'student_data', 'studentwork', 'students data', 'student-submissions', 'submissions', 'Submission', 'Nextcloud', 'nextcloud/docs', 'canvas import', 'canvasimport', 'batch-grader', 'grader-engine', 'node_modules/x', 'projects/student-portal', 'docs', 'tokens', 'my-token-notes', 'Documents', '.git', '.neon/backups', '.SSH', 'Assistant-Workbench/Data'];
const leaves = ['', 'config', 'id_rsa', 'id_ed25519', '.env', '.env.local', '.env.example', 'prod.env', 'server.pem', 'x.key', 'api-token.md', 'tokens.json', 'secret.txt', 'credentials.json', 'my-credential-file', 'password.txt', 'auth.json', '.netrc', '.git-credentials', '.claude.json', '.npmrc', '.pypirc', 'vault.kdbx', 'package.json', 'Makefile', 'deploy.sh', 'run.ps1', 'a.bat', 'setup.py', 'README.md', 'app.js', 'a.record.json', 'nodes.json', 'main.jsonl', 'student-portal.js', 'process.env', 'x.ENV'];
const probes = []; for (const r of roots) for (const m of mids) for (const l of leaves) { const sep = r.includes('\\') ? '\\' : '/'; probes.push([r, m, l].filter(Boolean).join(sep).replace(/\//g, sep)); }
const isAbs = (p) => p.startsWith('/') || p.startsWith('C:') || p.startsWith('~');

test('the opted-in secret lists and write-card defaults match the original walls; path-based privacy rules are removed', () => {
  applyMarks({ home: '/home/neon' });
  const stricter = []; let looser = 0;
  for (const f of ['isSecretPath', 'looksSecret', 'needsCardToWrite']) for (const p of probes) {
    const a = !!old[f](p), b = !!live[f](p);
    if (a && !b && !LAB.test(p)) { looser++; assert.fail(`${f} ${p}: the original refused it and the opted-in secret list does not`); }
    if (!a && b && !NEW.test(p)) stricter.push({ f, p });
  }
  assert.equal(looser, 0); assert.ok(probes.length > 13000);
  const unexplained = stricter.filter(({ p }) => isAbs(p) && !/[A-Z]/.test(p.replace(/^C:\\Users\\user/, '').replace(/Makefile|README|\.ENV/g, '')));
  assert.deepEqual(unexplained, [], 'every absolute path that is newly refused differs from the original only by letter case');
  assert.ok(stricter.length > 0 && stricter.length < probes.length * 0.1, `the tightenings are a small set (${stricter.length})`);
  // Path-based privacy predicates are always false; hideList hides only opted-in secret folders.
  assert.equal(live.isStudentPath('/home/neon/Grading/c1/a.docx'), false);
  assert.equal(live.looksStudent('/home/neon/.local/share/neon/main.jsonl'), false);
  assert.equal(live.looksStudentUrl('https://host/nextcloud/x'), false);
  const now = live.hideList({ home: '/home/neon', klass: 'local' }), was = old.hideList({ home: '/home/neon', klass: 'local' });
  for (const x of was) if (!LAB.test(x)) assert.ok(now.includes(x), `hideList still hides ${x}`);
  for (const x of now) if (!was.includes(x)) assert.ok(NEW.test(x), `hideList: ${x} is one of the container's own paths`);
});

const names = ['grader-engine', 'nextcloud', 'webcam', 'oldapp', 'traefik', 'postgres-db', 'myapp', 'authelia', 'batch-x', 'Workbench', '-t'];
const tpl = ['ls', 'ls -la /tmp', 'cat /etc/hostname', 'cat ~/.ssh/config', 'cat ~/.env', 'cat notes.md', 'git status', 'git log --oneline', 'git push', 'git push --force', 'git commit -m x', 'git commit --amend', 'git add .', 'git -C /x push', 'git pull --ff-only', 'git pull', 'git branch -D x', 'git tag -l', 'git stash', 'docker ps', 'docker ps -a', 'docker restart NAME', 'docker start NAME', 'docker stop NAME', 'docker logs NAME', 'docker exec NAME ls', 'docker compose ps', 'docker compose restart NAME', 'docker compose up -d', 'docker compose logs NAME', 'docker rm NAME', 'docker network ls', 'systemctl --user restart workbench', 'systemctl --user restart neon', 'systemctl --user restart workbench.service', 'systemctl --user daemon-reload', 'systemctl --user stop workbench', 'systemctl status ssh', 'systemctl restart ssh', 'systemctl --user status workbench', 'journalctl -u x', 'journalctl --vacuum-size=1M', 'tailscale status', 'tailscale up', 'npm test', 'npm run build', 'npm install', 'node --test', 'node x.js', 'pytest -q', 'python3 -m py_compile x.py', 'find . -name x', 'find . -delete', 'sed -n 1,5p x', 'sed -i s/a/b/ x', 'sort -o out in', 'sort x', 'rg x', 'rg --pre cat x', 'tree', 'tree -o out', 'diff a b', 'curl -s https://x.org', 'curl -X POST https://x.org', 'ping -c 1 x', 'ask27b "hi"', 'ask27b "hi" file', 'echo hi', 'echo hi > f', 'ls | grep x', 'ls && git status', 'rm -rf x', 'sudo ls', 'bash -c ls', 'grep -rn foo /', 'grep -rn foo /home', 'grep -rn foo /home/neon/', 'grep -rn foo /home/neon/projects', 'grep -r foo /home/neon', 'grep -R foo /home', 'rg x /srv', 'du -sh /mnt', 'tree /data', 'find /data -name x', 'ls -R /home/', 'cd ~ && cat .ssh/config', 'cd ~/.ssh && cat config', 'cd /tmp && cat x', 'cat Grading/x', 'cat /home/neon/Grading/x', 'cat /home/neon/students/a.docx', 'cat process.env', 'ls ~/.neon/x', 'npm test ~/.neon/x'];
const cmds = []; for (const t of tpl) { if (t.includes('NAME')) for (const n of names) cmds.push(t.replace('NAME', n)); else cmds.push(t); }

test('the pre-filled command lists classify exactly like the original, and opted-in secret hits still match', () => {
  applyMarks({ home: '/home/neon' });
  const verdict = (c, cl, mod) => { const x = mod.classify(c), hit = mod.policyHits(x.segs ?? [[c]], cl, { groups: x.groups, home: '/home/neon' }); return { tier: x.tier, why: x.why, hit: hit ? `${hit.kind}:${hit.arg}` : null }; };
  for (const c of cmds) for (const cl of ['cloud', 'local']) {
    if (LAB.test(c)) continue;
    const a = verdict(c, cl, oldC), b = verdict(c, cl, liveC);
    assert.deepEqual([b.tier, b.why], [a.tier, a.why], `tier of ${c}`);
    // Path/container/broad-search privacy walls are removed; secret hits still match under opted-in secret marks.
    if (a.hit?.startsWith('secret:')) assert.equal(b.hit, a.hit, `secret hit of ${c} (${cl})`);
    else assert.equal(b.hit, null, `no path-privacy or broad-root hit for ${c} (${cl})`);
  }
  const strip = (x) => ({ ...x, dockerNever: undefined, userUnits: undefined, systemctlUserUnits: undefined }); assert.deepEqual(strip(liveC.describeClassifier()), strip(oldC.describeClassifier()), 'the command lists in force are the original ones');
  assert.deepEqual(liveC.describeClassifier().dockerNever.split('|').sort(), 'authelia|mariadb|mysql|neon|nextcloud|postgres|redis|traefik'.split('|'));
});

test('with no saved file the shell applies empty secret lists (opt-in only), and every list in the spec has a default that compiles', () => {
  const store = createRulesStore({ file: join(mkdtempSync(join(tmpdir(), 'wd-')), 'none.json'), home: '/home/neon', apply: live.setExtraRules });
  store.read(); const r = compileLists({}, { home: '/home/neon' }); assert.equal(r.ok, true, r.errors.join(' '));
  assert.equal(live.getExtraRules().secret.length, 0);
  assert.equal(live.getExtraRules().secretNames.length, 0);
  assert.equal(live.getExtraRules().secretArgText.length, 0);
  assert.equal(live.getExtraRules().hideSecret.length, 0);
  assert.deepEqual(SPEC.filter((s) => !s.defaults.length).map((s) => s.key).sort(), ['commandAllow', 'commandAsk', 'guardsLifted', 'sandboxHideSecret', 'secretArgText', 'secretExceptions', 'secretFileNames', 'secretPaths', 'systemctlUserUnits', 'toolAsk'], 'secret and overlay lists start empty');
  for (const p of probes.slice(0, 3000)) assert.equal(live.isSecretPath(p), false, `default empty: ${p}`);
});
