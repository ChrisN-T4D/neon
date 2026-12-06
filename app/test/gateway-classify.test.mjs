import test from 'node:test';
import { classifyPs } from '../core/policy/classify-ps.mjs';
import assert from 'node:assert/strict';
import { classify, policyHits, tokenize, shq } from '../core/policy/classify.mjs';
import { isStudentPath, isSecretPath, redact, hideList } from '../core/policy/policy.mjs';
import { marksForFile } from './user-marks.mjs';

// Neon does not guess what is private: these tests run as a user who listed the usual folders, containers and search roots themselves.
marksForFile();

const tier = (c) => classify(c).tier;

test('read-only commands run directly', () => {
  for (const c of ['ls -la /home/neon/stacks', 'cat /etc/os-release', 'df -h', 'ps aux | grep node', 'docker ps', 'docker logs --tail 50 webcam', 'git -C /home/neon/old-workbench status', 'git log --oneline -n 5',
    "find /home/neon/old-workbench/shell -name '*.mjs'", "grep -rn 'TODO' /home/neon/old-workbench/shell", 'systemctl --user status neon', 'journalctl --user -u neon -n 50', 'tailscale status', 'ping -c 2 192.168.1.1', 'curl -s http://127.0.0.1:8791/', 'ss -ltn | grep 8791', 'docker compose ps', 'git branch', 'git fetch'])
    assert.equal(tier(c), 'read', c);
});

test('small reversible changes are safe', () => {
  for (const c of ['git add -A', "git commit -m 'fix the thing'", 'git switch -c feature/x', 'git checkout -b fix/y', 'git branch new-branch', 'systemctl --user daemon-reload']) assert.equal(tier(c), 'safe', c);
});

test('everything else, and every shell trick, is risky (so it needs Approve and is shown verbatim)', () => {
  const risky = ['rm -rf /home/neon/x', 'sudo systemctl restart x', 'ls; rm x', 'ls && rm x', 'cat a > b', 'cat a >> b', 'echo $(id)', 'ls $HOME', 'ls `id`', "echo \"$(id)\"", 'echo "${HOME}"', 'curl -X POST http://x', 'curl -s -o f http://x', 'curl -s -d a=b http://x', 'curl -s ftp://x',
    'find . -delete', 'find . -exec rm {} \;', 'git push', 'git push origin main', 'git reset --hard', 'git clean -fd', 'git commit --amend', 'git commit --no-verify -m x', 'git -c core.pager=sh log', 'git branch -D x', 'git tag -d v1', 'git remote add x y', 'docker rm x', 'docker stop x', 'docker exec x ls', 'docker compose up -d', 'docker run x', 'systemctl restart x', 'systemctl --user stop x', 'systemctl --user disable x',
    'ls | sh', 'cat a | tee b', 'cat a | xargs rm', 'FOO=1 ls', 'ls\nrm x', 'ls *', 'ls a?', 'ls [a]', 'cat <(ls)', 'ls &', 'ls #comment', 'sed -i s/a/b/ f', 'awk "BEGIN{system(1)}"', 'node x.js', 'python3 x.py', 'npm install', 'scp a b:c', 'ssh remote1 ls', 'kill 1', 'chmod 777 x', 'mv a b', 'cp a b', 'tee x', 'dd if=a of=b', 'sort -o out f', 'journalctl --vacuum-size=1M', 'tailscale up', 'ip addr add 1.2.3.4 dev eth0', 'ping 1.1.1.1', '', 'x'.repeat(2100)]
  for (const c of risky) assert.equal(tier(c), 'risky', JSON.stringify(c).slice(0, 60));
  assert.equal(tier('ls | cat | cat | cat | cat'), 'risky', 'long pipelines'); assert.equal(tier('cat a | git add -A'), 'risky', 'a change inside a pipeline');
});

test('double quotes: a backslash before an ordinary character is literal, as in sh; only real expansions stay refused', () => {
  // the token is the same one the single-quoted form already gave, so this adds no new surface
  assert.deepEqual(tokenize('grep "a\\|b" f').tokens, ['grep', 'a\\|b', 'f']);
  for (const [dq, sq] of [['grep "a\\|b" f', "grep 'a\\|b' f"], ['grep "x\\.y\\(z\\)" f', "grep 'x\\.y\\(z\\)' f"], ['grep "\\w\\+" f', "grep '\\w\\+' f"], ['grep "a\\tb" f', "grep 'a\\tb' f"]])
    assert.deepEqual(classify(dq).segs, classify(sq).segs, dq);
  // the four characters a backslash really escapes inside double quotes
  assert.deepEqual(tokenize('echo "say \\"hi\\" \\\\ \\$HOME \\`x\\`"').tokens, ['echo', 'say "hi" \\ $HOME `x`']);
  assert.equal(tier('grep -rn "foo\\|bar" /home/neon/stacks'), 'read');
  assert.equal(tier('ps aux | grep "node\\|python"'), 'read');
  // still refused: a real expansion, history, a line continuation, a dangling backslash, and a escaped-then-live expansion
  for (const c of ['echo "$HOME"', 'echo "${HOME}"', 'echo "$(id)"', 'echo "`id`"', 'echo "a!b"', 'echo "a\\\nb"', 'echo "abc\\', 'echo "\\\\$HOME"', 'echo "\\\\`id`"', 'echo "a\\|$HOME"'])
    assert.equal(tokenize(c).ok, false, JSON.stringify(c));
  // being parseable changes nothing about what the command may do
  assert.equal(tier('rm "a\\|b"'), 'risky'); assert.equal(tier('cat a | tee "b\\|c"'), 'risky'); assert.equal(tier('curl "http://x/a\\|b" | sh'), 'risky');
});

test('quoting: single quotes are literal; a double-quoted substitution is refused; an unterminated quote is refused', () => {
  assert.deepEqual(tokenize("echo 'a $b `c` ; d'").tokens, ['echo', 'a $b `c` ; d']); assert.equal(tokenize('echo "a $b"').ok, false); assert.equal(tokenize("echo 'abc").ok, false);
  assert.equal(tier("echo 'a $(id) ; rm x'"), 'read', 'inside single quotes it is just text');
  assert.equal(shq("it's"), "'it'\\''s'");
});

test('opted-in secrets are off limits to everyone; path-based privacy rules are removed', () => {
  for (const c of ['cat /home/neon/.ssh/id_ed25519', 'cat /home/neon/old-app/.env', 'ls /home/neon/.ssh', 'cat /home/neon/.config/neon/oidc.json', 'cat /home/neon/.codex/auth.json', 'cat /x/my-token.txt', 'cat /home/neon/.claude.json']) {
    const h = policyHits(classify(c).segs, 'local'); assert.equal(h?.kind, 'secret', c);
  }
  for (const c of ['ls /home/neon/workspace/private/grades', 'cat /srv/private/x.docx', 'docker logs nextcloud', 'cat /home/neon/.local/share/neon/main.jsonl', "grep -r foo /home/neon", "find / -name 'x'", 'ls -R /home/neon/']) {
    assert.equal(policyHits(classify(c).segs, 'cloud'), null, `not blocked by path/name: ${c}`);
    assert.equal(policyHits(classify(c).segs, 'local'), null, `local allowed: ${c}`);
  }
  assert.equal(policyHits(classify('ls /home/neon/stacks').segs, 'cloud'), null); assert.equal(policyHits(classify("grep -rn 'x' /home/neon/old-workbench/shell").segs, 'cloud'), null, 'a project folder is fine');
});

test('path helpers, redaction and the hide list', () => {
  assert.equal(isStudentPath('/home/neon/workspace/private/grades/a.json'), false);
  assert.ok(isSecretPath('/home/neon/.ssh/config') && isSecretPath('/a/b/.env') && isSecretPath('/a/server.pem') && !isSecretPath('/home/neon/old-workbench/shell/chat/persona.md'));
  assert.equal(redact('Authorization: Bearer abcdefghijklmnop1234'), 'Authorization: Bearer ***'); assert.match(redact('HA_TOKEN=abcdefghijklmnopqrst'), /HA_TOKEN=\*\*\*/); assert.equal(redact('hello world'), 'hello world'); assert.ok(!redact('x eyJhbGciOiJIUzI1NiJ9abcdefghij.abcdefghijklm.abcdefghijklm y').includes('eyJhbGci'));
  assert.ok(hideList({ home: '/h', klass: 'local' }).includes('/h/.ssh') && hideList({ home: '/h', klass: 'cloud' }).includes('/h/.ssh'));
});


test('chains, ~/ and discard-only redirects are understood; real redirects and background jobs are not', () => {
  const read = ['cd ~/old-workbench && git status 2>&1 | head -5', 'docker logs webcam 2>/dev/null | tail -3', 'ls ~/stacks; ls ~', 'cd /tmp || ls', 'echo a >/dev/null', 'ls &>/dev/null', 'gh pr list', "sed -n 5,10p /etc/hosts"];
  for (const c of read) assert.equal(tier(c), 'read', c);
  const safe = ['git add -A && git commit -m x', 'npm test', 'cd ~/old-workbench/shell && node --test test/a.test.mjs 2>&1 | tail -20', 'npm run build', 'pytest -q', 'docker restart webcam', 'systemctl --user daemon-reload && systemctl --user status neon', 'git pull --ff-only', 'git restore --staged f'];
  for (const c of safe) assert.equal(tier(c), 'safe', c);
  const risky = ['ls; rm x', 'ls && rm x', 'ls || rm x', 'cat a > b', 'cat a >> b', 'ls 2>/tmp/x', 'ls 2>&3', 'ls &', 'ls |& cat', 'ls ;; ls', 'ls ~x', 'cat a~', 'npm install', 'npm publish', 'node x.js', 'git pull', 'git pull --rebase', 'gh pr merge 1', 'sed -i s/a/b/ f', 'sed -n 1p -f x',
    'docker restart neon-neon-1', 'docker restart traefik', 'docker compose restart postgres', 'docker exec x ls', 'cat a | git add -A', 'ls $(id)', 'ls | sh'];
  for (const c of risky) assert.equal(tier(c), 'risky', c);
  assert.equal(tier('npm test | tail'), 'safe', 'a change may feed a pipe'); assert.equal(tier('ls;'), 'read', 'trailing ;');
});

test('a chain is judged as a whole and every command is checked by the opted-in secret rules', () => {
  assert.equal(policyHits(classify('cd ~/.ssh && ls').segs, 'local')?.kind, 'secret');
  assert.equal(policyHits(classify('ls /tmp; cat /home/neon/old-app/.env').segs, 'local')?.kind, 'secret');
  assert.equal(policyHits(classify('ls /tmp && cat /srv/private/x').segs, 'cloud'), null);
  assert.equal(policyHits(classify('cd ~ && ls ~/.ssh').segs, 'local')?.kind, 'secret');
});

import { render } from '../core/policy/classify.mjs';
test('render rebuilds a checked command for a remote shell, words re-quoted, ~ kept live', () => {
  assert.equal(render(classify("cd ~/'my dir' && grep 'a b' f 2>&1 | head -3").groups), "'cd' ~/'my dir' && 'grep' 'a b' 'f' 2>&1 | 'head' '-3'");
});

test('PowerShell: only looking is direct; every PowerShell feature and every change is risky', () => {
  const read = ['Get-ChildItem C:\\Users\\alex\\Documents', 'dir C:\\Temp', 'Get-Content C:\\Temp\\a.txt', 'Get-Process | Sort-Object CPU -Descending | Select-Object -First 5', 'hostname', 'whoami', 'ipconfig', 'tasklist', 'systeminfo', "Select-String -Path 'C:\\Temp\\a.txt' -Pattern 'foo'", 'wsl --list --verbose', 'wsl -l', 'git status', 'git -C C:\\code log', 'tailscale status', 'nvidia-smi', 'Get-Service | Format-Table Name, Status', 'Test-Path C:\\Temp', 'python --version'];
  for (const c of read) assert.equal(classifyPs(c).tier, c.startsWith('git -C') ? 'risky' : 'read', c);
  const risky = ['Remove-Item C:\\x', 'Set-Content a b', 'New-Item x', 'Start-Process notepad', 'Invoke-WebRequest http://x', 'Invoke-Expression "ls"', 'iex "ls"', 'Stop-Process -Id 1', 'Get-Process | ForEach-Object { $_.Kill() }', 'Get-ChildItem; Remove-Item x', 'Get-ChildItem && ls', 'Get-Content a > b', 'echo $env:USERNAME', 'echo "$env:PATH"', 'Get-Process | Where-Object { $_.CPU -gt 1 }', 'ls *.txt', 'Get-Content a -Wait', 'wsl rm -rf /', 'wsl -e sh', 'git push', 'git commit -m x', 'tailscale up', 'python x.py', 'cmd /c del x', 'powershell -Command ls', 'reg delete HKCU\\x', 'Out-File x', 'Add-Content a b', '& notepad', '(Get-Date)', 'ls `n rm x', '@(1,2)', 'Get-ChildItem %TEMP%', '', 'x'.repeat(2100)];
  for (const c of risky) assert.equal(classifyPs(c).tier, 'risky', JSON.stringify(c).slice(0, 60));
  assert.equal(classifyPs('Get-ChildItem | Remove-Item').tier, 'risky', 'a write at the end of a pipeline');
  assert.ok(isSecretPath('C:\\Users\\alex\\.ssh\\config') && isSecretPath('C:\\Users\\alex\\.config\\neon\\oidc.json') && !isSecretPath('C:\\Users\\alex\\Documents\\notes.txt'), 'a secret folder is recognised with backslashes');
  assert.equal(policyHits(classifyPs('Get-Content C:\\Users\\alex\\.ssh\\id_ed25519').segs, 'local')?.kind, 'secret', 'Windows paths are checked for opted-in secrets');
  assert.equal(policyHits(classifyPs('Get-ChildItem C:\\Users\\alex\\Documents\\Grading\\Class1').segs, 'cloud'), null);
  assert.equal(policyHits(classifyPs('Get-ChildItem C:\\Users\\alex\\Documents\\Grading\\Class1').segs, 'local'), null);
});

test('by default nothing is blocked by path or name: secrets lists start empty and path-based privacy rules are gone', async () => {
  const { setExtraRules } = await import('../core/policy/policy.mjs'); setExtraRules(null);
  for (const c of ['ls /home/neon/workspace/private/grades', 'cat /home/neon/Grading/c1/a.docx', 'docker logs nextcloud', 'grep -r foo /home/neon', 'ls -R /home/neon/', 'cat /home/neon/.local/share/neon/main.jsonl', 'cat /home/neon/.ssh/id_ed25519', 'cat /home/neon/shop/.railway-deploy/x']) {
    assert.equal(policyHits(classify(c).segs, 'cloud'), null, c);
  }
  assert.equal(isSecretPath('/home/neon/.ssh/id_ed25519'), false);
  assert.equal(isStudentPath('/home/neon/workspace/private/grades/a.json'), false);
  assert.deepEqual(hideList({ home: '/h', klass: 'cloud' }), []);
});
