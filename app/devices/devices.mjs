import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, renameSync, statSync, chmodSync, readdirSync, unlinkSync, rmSync } from 'node:fs';
import { dirname, join, resolve, win32, posix } from 'node:path';
import { classify, shq, render } from '../core/policy/classify.mjs';
import { classifyPs } from '../core/policy/classify-ps.mjs';
import { createHash } from 'node:crypto';
import { hideList, needsCardToWrite, normalize, redact } from '../core/policy/policy.mjs';

const pexec = promisify(execFile);
const SANDBOX = new URL('../core/engines/runners/sandbox.sh', import.meta.url).pathname;
const ISO = new URL('../core/engines/runners/sandbox-iso.sh', import.meta.url).pathname;
const WS_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_OUT = 60000, MAX_READ = 200000;
const bad = (m, status = 400) => Object.assign(new Error(m), { status, tool: true });
// commands that read FILES run inside the sandbox on neon (so hidden paths really are hidden); the rest need the user's systemd/docker sockets
const FILE_READERS = new Set(['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'ls', 'stat', 'file', 'du', 'tree', 'wc', 'sort', 'uniq', 'cut', 'tr', 'jq', 'diff', 'md5sum', 'sha256sum', 'git', 'column', 'nl', 'realpath', 'readlink', 'basename', 'dirname', 'echo']);

// sandboxNodes { offline, online }: in Docker the sandbox is its own pair of containers (no network / network after approval). Every sandbox_* call goes there,
// whatever device was named, and those two nodes are not devices of their own. local: null means there is no local device (the workspace is a node).
export function createDevices({ home, dataDir, local = 'neon', remotes = {}, hub = null, sandboxNodes = null, run: customRun = null, spawnImpl = spawn, now = () => new Date() }) {
  // execFile leaves the child's stdin pipe open, so a command that reads stdin (codex exec, opencode run, python input(), and anything over ssh, which forwards it) would wait
  // until the timeout killed it. Nothing here ever feeds an execFile child, so its stdin is closed at once (audit F20). Calls that do have input go through spawn (sshWithInput).
  const run = customRun ?? ((cmd, args, opts) => { const p = pexec(cmd, args, opts); try { p.child.stdin?.on('error', () => {}); p.child.stdin?.end(); } catch {} return p; });
  const undoFile = join(dataDir, 'undo.json'); let undo = existsSync(undoFile) ? JSON.parse(readFileSync(undoFile, 'utf8')) : {};
  const saveUndo = () => { const keep = Object.entries(undo).slice(-300); undo = Object.fromEntries(keep); writeFileSync(undoFile, JSON.stringify(undo)); };
  // A device is reached locally (neon), through a paired NODE when one is connected, or over ssh. Nodes are preferred: the device holds its own
  // limits and the shell needs no credentials for it.
  const nodeList = () => (hub ? hub.registry.list() : []);
  const nodeOf = (d) => nodeList().find((n) => n.id === d) ?? null;
  const hidden = new Set(sandboxNodes ? [sandboxNodes.offline, sandboxNodes.online] : []);
  const known = () => [...new Set([local, ...Object.keys(remotes), ...nodeList().map((n) => n.id)])].filter((d) => d && !hidden.has(d));
  const useNode = (d) => { if (d === local || !nodeOf(d)) return false; return hub.online(d) || !remotes[d]; }; // offline with no other route: calls fail with a clear message
  const nodeCall = async (d, op, args, timeoutMs = 60000) => { try { return await hub.call(d, op, args, { timeoutMs }); } catch (e) { if (e.nodeOffline || e.timeout) throw bad(`${d} is not answering: ${e.message}`); if (e.fromNode) throw bad(e.message); throw e; } };
  const via = (d) => (d === local ? 'local' : useNode(d) ? 'node' : remotes[d] ? 'ssh' : 'none');
  const classifyFor = (d, cmd) => (useNode(d) && nodeOf(d).shell === 'powershell' ? classifyPs(cmd) : classify(cmd));
  const homeOf = (d) => (useNode(d) && nodeOf(d).home) || home;
  // Absolute path + whether a write there is "safe" (inside the person's own non-hidden folders). Windows nodes use Windows rules.
  const pathInfo = (d, p) => {
    if (typeof p !== 'string' || !p) return { abs: null };
    if (useNode(d) && nodeOf(d).shell === 'powershell') {
      if (!/^[A-Za-z]:[\\/]/.test(p)) return { abs: null }; const abs = win32.normalize(p), h = homeOf(d).replace(/[\\/]+$/, '');
      const inHome = abs.toLowerCase().startsWith(`${h.toLowerCase()}\\`), rel = inHome ? abs.slice(h.length + 1) : '', first = rel.split('\\')[0].toLowerCase();
      return { abs, win: true, safeWrite: inHome && !first.startsWith('.') && first !== 'appdata' && !/(^|\\)\.git(\\|$)/i.test(rel) && !needsCardToWrite(abs) };
    }
    if (!p.startsWith('/')) return { abs: null }; const abs = posix.normalize(p), h = homeOf(d);
    return { abs, safeWrite: abs.startsWith(`${h}/`) && !abs.slice(h.length + 1).startsWith('.') && !abs.includes('/.git/') && !abs.startsWith(`${h}/.neon/`) && !needsCardToWrite(abs) };
  };
  const dev = (d) => { if (!known().includes(d)) throw bad(`unknown device '${d}'. Available now: ${known().join(', ')}`); return d; };
  const isLocal = (d) => d === local;
  // execFile cannot feed stdin, so a call with `input` (file contents, the sandbox script) goes through spawn. A test may inject `run` instead.
  const sshWithInput = (args, input, timeout) => new Promise((resolve, reject) => {
    const p = spawnImpl('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] }); let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(Object.assign(new Error('ssh timed out'), { stdout: out, stderr: err, code: 124 })); }, timeout);
    p.stdout.on('data', (d) => { if (out.length < MAX_OUT * 4) out += d; }); p.stderr.on('data', (d) => { if (err.length < 8000) err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code ? reject(Object.assign(new Error(`ssh exit ${code}`), { stdout: out, stderr: err, code })) : resolve({ stdout: out, stderr: err }); });
    p.stdin.on('error', () => {}); p.stdin.end(input);
  });
  const ssh = (d, remoteCmd, opts = {}) => {
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', remotes[d], remoteCmd];
    if (opts.input !== undefined && !customRun) return sshWithInput(args, opts.input, opts.timeout ?? 30000);
    return run('ssh', args, { timeout: opts.timeout ?? 30000, maxBuffer: MAX_OUT * 4, ...(opts.input !== undefined ? { input: opts.input } : {}) });
  };
  const cap = (s) => { s = redact(String(s ?? '')); return s.length > MAX_OUT ? `${s.slice(0, MAX_OUT)}\n… output cut at ${MAX_OUT} characters` : s; };

  // ---- commands
  // Unattended work (policy/elevation.mjs, the `unattended` scope) may run a command that would otherwise need a card, but ONLY in Neon's own workspace container (the
  // Docker node named `workspace`, which holds none of Neon's secrets): never on the host, a paired PC, over ssh, or in a non-Docker install, where there is no such wall.
  const canRunUnattended = (d) => !local && d === 'workspace' && useNode(d);
  // classified: the result of classify(); klass: caller class for the hide list; approved risky commands run as typed.
  // unattendedUntil: the grant's deadline (ms). It is checked again HERE, right before the command goes out, and the command's own timeout is cut to the time left.
  // lift: a pipeline job's approved exceptions to the node's name rule ({ root, paths }, devices/agents/node/lib/base.mjs); only a node reads it.
  async function runCommand(d, cmd, { classified, klass = 'cloud', approved = false, unattendedUntil = null, timeout = 30000, lift = null } = {}) {
    dev(d); const c = classified ?? classifyFor(d, cmd);
    const t0 = Date.now();
    if (unattendedUntil !== null) {
      if (!canRunUnattended(d) || !Number.isFinite(unattendedUntil) || unattendedUntil <= Date.now()) throw bad('unattended authorization is expired or unavailable on this device');
      const remaining = unattendedUntil - Date.now();
      if (remaining < 1000) throw bad('unattended authorization expired before execution');
      approved = true; timeout = Math.min(timeout, remaining); // the node branch below runs it exactly as typed, with the shortened timeout
    }
    if (useNode(d)) {
      if (c.tier === 'risky' && !approved) throw bad('this needs approval');
      const text = c.tier === 'risky' || nodeOf(d).shell === 'powershell' || !c.segs ? cmd : render(groupsOf(c));
      try { const r = await nodeCall(d, 'run', { cmd: text, timeout: Math.round(timeout / 1000), ...(lift ? { lift } : {}) }, timeout + 15000); return { ok: r.code === 0, code: r.code, output: cap(`${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`), ms: Date.now() - t0 }; }
      catch (e) { if (e.tool) throw e; return { ok: false, code: 1, output: cap(String(e.message)), ms: Date.now() - t0 }; }
    }
    try {
      let r;
      if (c.tier === 'risky') {
        if (!approved) throw bad('this needs approval');
        r = isLocal(d) ? await run('bash', ['-c', cmd], { timeout, maxBuffer: MAX_OUT * 4, cwd: home }) : await ssh(d, cmd, { timeout });
      } else if (!isLocal(d)) {
        r = await ssh(d, render(groupsOf(c)), { timeout });
      } else {
        r = await runLocalGroups(groupsOf(c), klass, timeout);
      }
      return { ok: true, code: 0, output: cap(`${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`), ms: Date.now() - t0 };
    } catch (e) {
      if (e.tool) throw e;
      return { ok: false, code: e.code ?? 1, output: cap(`${e.stdout ?? ''}${e.stderr ?? e.message ?? ''}`), ms: Date.now() - t0 };
    }
  }
  // neon: no shell at all for read/safe commands. Each command is an argv; file-reading ones run in the sandbox. `;` `&&` `||` are handled here
  // (not by a shell), `cd` just moves the working folder for the commands after it, and the only redirects that exist are 2>&1 and sending
  // output to /dev/null, done with a fixed `exec "$@"` wrapper that takes the argv as arguments (nothing the model wrote is ever parsed by a shell).
  const groupsOf = (c) => c.groups ?? [{ op: null, pipes: c.segs.map((argv) => ({ argv, redir: {} })) }];
  const untilde = (w) => (w === '~' ? home : w.startsWith('~/') ? `${home}/${w.slice(2)}` : w);
  async function runLocalGroups(groups, klass, timeout) {
    let cwd = home, out = '', err = '', code = 0;
    for (const g of groups) {
      if (g.op === '&&' && code !== 0) continue; if (g.op === '||' && code === 0) continue;
      const first = g.pipes[0].argv;
      if (g.pipes.length === 1 && first[0] === 'cd') {
        const t = resolve(cwd, untilde(first[1] ?? '~'));
        if (existsSync(t) && statSync(t).isDirectory()) { cwd = t; code = 0; } else { err += `cd: ${first[1]}: no such directory\n`; code = 1; }
        continue;
      }
      try { const r = await runLocalPipeline(g.pipes, klass, timeout, cwd); out += r.stdout ?? ''; err += r.stderr ?? ''; code = 0; }
      catch (e) { if (e.tool) throw e; out += e.stdout ?? ''; err += e.stderr ?? e.message ?? ''; code = e.code ?? 1; }
    }
    if (code !== 0) throw Object.assign(new Error(`exit ${code}`), { stdout: out, stderr: err, code });
    return { stdout: out, stderr: err };
  }
  function runLocalPipeline(pipes, klass, timeout, cwd = home) {
    return new Promise((resolvePipe, reject) => {
      const hides = hideList({ home, klass }).flatMap((h) => ['--hide', h]);
      const procs = pipes.map(({ argv: raw, redir = {} }) => {
        const argv = raw.map(untilde);
        const fwd = [redir.merge ? '2>&1' : '', redir.errNull ? '2>/dev/null' : '', redir.outNull ? '>/dev/null' : ''].filter(Boolean).join(' ');
        const wrapped = fwd ? ['sh', '-c', `exec "$@" ${fwd}`, 'sh', ...argv] : argv;
        const sandboxed = FILE_READERS.has(argv[0]);
        const [bin, ...args] = sandboxed ? ['sh', SANDBOX, '--cwd', cwd, '--keep-home', ...hides, '--', ...wrapped] : wrapped;
        return spawnImpl(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: `/usr/local/bin:/usr/bin:/bin:${home}/.local/bin`, HOME: home, LANG: 'C.UTF-8', XDG_RUNTIME_DIR: `/run/user/${process.getuid?.() ?? 1000}` } });
      });
      // A consumer that exits early (`... | head -1`) closes its stdin while the producer is still writing: that EPIPE is expected, never fatal (audit F28).
      procs.forEach((p) => { p.stdin?.on('error', () => {}); p.stdout?.on('error', () => {}); p.stderr?.on('error', () => {}); });
      procs.forEach((p, i) => { if (i < procs.length - 1) p.stdout.pipe(procs[i + 1].stdin); });
      procs[0].stdin.end();
      let out = '', err = '', done = false; const last = procs.at(-1);
      last.stdout.on('data', (d) => { if (out.length < MAX_OUT * 2) out += d; }); procs.forEach((p) => p.stderr.on('data', (d) => { if (err.length < 8000) err += d; }));
      const timer = setTimeout(() => { procs.forEach((p) => p.kill('SIGKILL')); if (!done) { done = true; reject(Object.assign(new Error('timed out'), { stdout: out, stderr: `${err}\n[timed out after ${timeout / 1000}s]`, code: 124 })); } }, timeout);
      last.on('close', (code) => { clearTimeout(timer); if (done) return; done = true; (code ? reject : resolvePipe)(code ? Object.assign(new Error(`exit ${code}`), { stdout: out, stderr: err, code }) : { stdout: out, stderr: err }); });
      procs.forEach((p) => p.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); reject(Object.assign(e, { stdout: out, stderr: err })); } }));
    });
  }

  // One program, no shell, with extra environment the gateway injected (a credential from gateway/credentials.mjs). The assistant never sees
  // `env`; the caller strips the values from the output. neon only: a credential never travels over ssh or to a node. Always resolves with the raw output.
  function runArgv(d, argv, { env = {}, cwd = home, timeout = 30000 } = {}) {
    dev(d);
    if (useNode(d) && !local) { // Docker: the workspace container is the only place commands run; the env travels for this one run only
      if (!Array.isArray(argv) || !argv.length || argv.some((x) => typeof x !== 'string')) throw bad('runArgv needs a list of strings');
      return nodeCall(d, 'run_argv', { argv, env, cwd, timeout: Math.round(timeout / 1000) }, timeout + 15000).then((r) => ({ code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }), (e) => ({ code: 1, stdout: '', stderr: String(e.message) }));
    }
    if (!isLocal(d)) throw bad(`credentials only run on ${local}`);
    if (!Array.isArray(argv) || !argv.length || argv.some((x) => typeof x !== 'string')) throw bad('runArgv needs a list of strings');
    return new Promise((resolveRun) => {
      const p = spawnImpl(argv[0], argv.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: `/usr/local/bin:/usr/bin:/bin:${home}/.local/bin`, HOME: home, LANG: 'C.UTF-8', XDG_RUNTIME_DIR: `/run/user/${process.getuid?.() ?? 1000}`, ...env } });
      let out = '', err = '', done = false;
      const finish = (code, note = '') => { if (done) return; done = true; clearTimeout(timer); resolveRun({ code, stdout: out, stderr: `${err}${note}` }); };
      const timer = setTimeout(() => { p.kill('SIGKILL'); finish(124, `\n[stopped after ${Math.round(timeout / 1000)}s]`); }, timeout);
      p.stdout.on('data', (c) => { if (out.length < MAX_OUT * 2) out += c; }); p.stderr.on('data', (c) => { if (err.length < 16000) err += c; });
      p.on('error', (e) => finish(127, `${argv[0]}: ${e.code ?? 'could not start'}`)); p.on('close', (code) => finish(code ?? 1));
    });
  }

  // ---- files
  const sliceLines = (text, { startLine = null, endLine = null, lineNumbers = null } = {}) => {
    const s = startLine != null ? Math.max(1, Math.trunc(Number(startLine))) : null;
    const e = endLine != null ? Math.max(1, Math.trunc(Number(endLine))) : null;
    const ranged = s != null || e != null;
    if (!ranged && !lineNumbers) return text;
    const lines = text.split('\n'), total = lines.length, from = s ? Math.min(s, total) : 1, to = e ? Math.min(Math.max(e, from), total) : total;
    const num = lineNumbers ?? ranged, body = lines.slice(from - 1, to).map((l, i) => (num ? `${from + i}: ${l}` : l)).join('\n');
    return ranged ? `${body}\n[lines ${from}-${to} of ${total}]` : body;
  };
  async function readFile(d, path, { lift = null, startLine = null, endLine = null, lineNumbers = null } = {}) {
    dev(d);
    if (useNode(d)) return cap((await nodeCall(d, 'read_file', { path, ...(lift ? { lift } : {}), ...(startLine != null ? { start_line: startLine } : {}), ...(endLine != null ? { end_line: endLine } : {}), ...(lineNumbers != null ? { line_numbers: lineNumbers } : {}) })).text);
    const p = normalize(path);
    if (isLocal(d)) { const st = statSync(p); if (!st.isFile()) throw bad('not a file'); if (st.size > MAX_READ) throw bad(`file is ${st.size} bytes; the limit is ${MAX_READ}. Use run_command with head/tail/grep`); return cap(sliceLines(readFileSync(p, 'utf8'), { startLine, endLine, lineNumbers })); }
    const r = await ssh(d, `test -f ${shq(p)} && wc -c < ${shq(p)} | tr -d ' ' && head -c ${MAX_READ} ${shq(p)}`).catch((e) => { throw bad(`could not read ${p} on ${d}: ${String(e.stderr || e.message).slice(0, 120)}`); });
    return cap(sliceLines(r.stdout.replace(/^\d+\n?/, ''), { startLine, endLine, lineNumbers }));
  }
  async function listDir(d, path, { lift = null } = {}) {
    dev(d); if (useNode(d)) return cap((await nodeCall(d, 'list_dir', { path, ...(lift ? { lift } : {}) })).text); const p = normalize(path);
    if (isLocal(d)) return readdirSync(p, { withFileTypes: true }).slice(0, 500).map((e) => { let size = ''; try { size = e.isFile() ? statSync(join(p, e.name)).size : ''; } catch {} return `${e.isDirectory() ? 'd' : '-'} ${String(size).padStart(9)} ${e.name}`; }).join('\n');
    return cap((await ssh(d, `ls -la --time-style=long-iso -- ${shq(p)} | head -500`)).stdout);
  }
  const globMatch = (rel, glob) => {
    if (!glob) return true;
    const g = String(glob).replace(/\\/g, '/').replace(/^\.\//, '');
    let re = '^';
    for (let i = 0; i < g.length; i += 1) {
      if (g[i] === '*' && g[i + 1] === '*') { re += g[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += g[i + 2] === '/' ? 2 : 1; }
      else if (g[i] === '*') re += '[^/]*';
      else if (g[i] === '?') re += '[^/]';
      else if (/[.+^${}()|[\]\\]/.test(g[i])) re += `\\${g[i]}`;
      else re += g[i];
    }
    const rx = new RegExp(`${re}$`), base = rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
    return g.includes('/') ? rx.test(rel) : rx.test(base) || rx.test(rel);
  };
  const walkLocal = (root, maxDepth, onFile) => {
    let n = 0, stop = false;
    const walk = (dir, relBase, depth) => {
      if (stop || depth > maxDepth) return;
      let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (stop || e.isSymbolicLink()) continue;
        const full = join(dir, e.name), rel = relBase ? `${relBase}/${e.name}` : e.name;
        if (e.isDirectory()) { if (e.name === '.git' || e.name === 'node_modules') continue; walk(full, rel, depth + 1); }
        else if (e.isFile()) { n += 1; if (onFile(full, rel) === false || n >= 5000) { stop = true; return; } }
      }
    };
    walk(root, '', 0);
  };
  async function findFiles(d, path, { glob = null, maxDepth = 8, maxResults = 200, lift = null } = {}) {
    dev(d);
    if (useNode(d)) return cap((await nodeCall(d, 'find_files', { path, ...(glob ? { glob } : {}), max_depth: maxDepth, max_results: maxResults, ...(lift ? { lift } : {}) })).text);
    const p = normalize(path), lim = Math.min(Math.max(Number(maxResults) || 200, 1), 500), dep = Math.min(Math.max(Number(maxDepth) || 8, 1), 20);
    if (isLocal(d)) {
      const out = []; let trunc = false;
      walkLocal(p, dep, (_f, rel) => { if (!globMatch(rel, glob)) return true; if (out.length >= lim) { trunc = true; return false; } out.push(rel); return true; });
      return cap(out.length ? `${out.join('\n')}${trunc ? `\n… stopped at ${lim} matches` : ''}` : '(no matching files)');
    }
    const r = await ssh(d, `cd ${shq(p)} && find . -maxdepth ${dep} \\( -name .git -o -name node_modules \\) -prune -o -type f -print | sed 's|^\\./||' | sort | head -${lim}`);
    const lines = r.stdout.split('\n').filter((l) => l && globMatch(l, glob));
    return cap(lines.length ? lines.join('\n') : '(no matching files)');
  }
  async function searchFiles(d, path, { pattern, glob = null, fixed = false, ignoreCase = false, maxResults = 80, lift = null } = {}) {
    dev(d);
    if (typeof pattern !== 'string' || !pattern.length || pattern.length > 500) throw bad('pattern must be 1-500 characters');
    if (useNode(d)) return cap((await nodeCall(d, 'search_files', { path, pattern, ...(glob ? { glob } : {}), ...(fixed ? { fixed: true } : {}), ...(ignoreCase ? { ignore_case: true } : {}), max_results: maxResults, ...(lift ? { lift } : {}) })).text);
    const p = normalize(path), lim = Math.min(Math.max(Number(maxResults) || 80, 1), 200);
    let re = null; if (!fixed) { try { re = new RegExp(pattern, ignoreCase ? 'i' : ''); } catch (e) { throw bad(`invalid regex pattern: ${e.message}`); } }
    if (isLocal(d)) {
      const needle = ignoreCase ? pattern.toLowerCase() : pattern, out = []; let trunc = false;
      const scan = (full, rel) => {
        if (glob && !globMatch(rel, glob)) return true;
        let st; try { st = statSync(full); } catch { return true; }
        if (!st.isFile() || st.size > 512_000) return true;
        let buf; try { buf = readFileSync(full); } catch { return true; }
        if (buf.subarray(0, 4096).includes(0)) return true;
        const lines = buf.toString('utf8').split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i], hit = re ? re.test(line) : (ignoreCase ? line.toLowerCase().includes(needle) : line.includes(needle));
          if (!hit) continue;
          if (out.length >= lim) { trunc = true; return false; }
          out.push(`${rel}:${i + 1}: ${line.length > 300 ? `${line.slice(0, 300)}…` : line}`);
        }
        return true;
      };
      const st = statSync(p);
      if (st.isFile()) scan(p, p.split('/').pop()); else walkLocal(p, 12, scan);
      return cap(out.length ? `${out.join('\n')}${trunc ? `\n… stopped at ${lim} matches` : ''}` : '(no matches)');
    }
    const flags = `${fixed ? '-F ' : ''}${ignoreCase ? '-i ' : ''}`;
    const r = await ssh(d, `cd ${shq(p)} && grep -rnI ${flags}--exclude-dir=.git --exclude-dir=node_modules -- ${shq(pattern)} . | sed 's|^\\./||' | head -${lim} || true`);
    return cap(r.stdout.trim() || '(no matches)');
  }
  async function gitInfo(d, repo, { action, target = null, path = null, stat = false, limit = 20, lift = null } = {}) {
    dev(d);
    if (!['status', 'diff', 'log', 'show', 'ls_files'].includes(action)) throw bad('action must be status, diff, log, show or ls_files');
    const SAFE_REF = /^[A-Za-z0-9_./@^~:-]{1,120}$/;
    if (target && (String(target).startsWith('-') || !SAFE_REF.test(String(target)))) throw bad(`invalid git target "${target}"`);
    if (path && (String(path).startsWith('/') || String(path).startsWith('-') || String(path).includes('\\') || String(path).split('/').some((s) => s === '..' || s === ''))) throw bad(`invalid relative path "${path}"`);
    if (useNode(d)) return cap((await nodeCall(d, 'git_info', { repo, action, ...(target ? { target } : {}), ...(path ? { path } : {}), ...(stat ? { stat: true } : {}), limit, ...(lift ? { lift } : {}) })).text);
    const rpath = normalize(repo), lim = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const excl = ['.', ':(exclude)*.env', ':(exclude)*.env.*', ':(exclude)*.pem', ':(exclude)*.key'];
    const argv = action === 'status' ? ['status', '--short', '--branch', ...(path ? ['--', path] : [])]
      : action === 'diff' ? ['diff', '--no-ext-diff', ...(stat ? ['--stat'] : []), ...(target ? [target] : []), '--', ...(path ? [path] : excl)]
      : action === 'log' ? ['log', '--oneline', `-n${lim}`, ...(target ? [target] : []), ...(path ? ['--', path] : [])]
      : action === 'show' ? ['show', '--no-ext-diff', ...(stat ? ['--stat'] : []), target || 'HEAD', '--', ...(path ? [path] : excl)]
      : target ? ['ls-tree', '-r', '--name-only', target, ...(path ? ['--', path] : [])] : ['ls-files', ...(path ? ['--', path] : [])];
    if (isLocal(d)) { const r = await run('git', ['-C', rpath, ...argv], { timeout: 15000, maxBuffer: MAX_OUT * 4 }); return cap(r.stdout || '(empty)'); }
    const r = await ssh(d, `git -C ${shq(rpath)} ${argv.map(shq).join(' ')}`);
    return cap(r.stdout || '(empty)');
  }
  // Write with a backup of whatever was there. Returns an undo id.
  async function writeFile(d, path, content, { by = 'neon', lift = null } = {}) {
    dev(d);
    if (useNode(d)) { const r = await nodeCall(d, 'write_file', { path, content, ...(lift ? { lift } : {}) }), id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; undo[id] = { id, device: d, path, node: true, nodeUndo: r.undoId, backedUp: !!r.backedUp, at: now().toISOString(), by }; saveUndo(); return { undoId: id, backedUp: r.backedUp, bytes: r.bytes }; }
    const p = normalize(path); if (typeof content !== 'string' || content.length > 1_000_000) throw bad('content must be text under 1 MB');
    const stamp = now().toISOString().replace(/[-:T]/g, '').slice(0, 14), id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const bdir = `${home}/.neon/backups/${stamp}-${id}`, bpath = `${bdir}${p}`;
    let backup = null;
    if (isLocal(d)) {
      if (existsSync(p)) { mkdirSync(dirname(bpath), { recursive: true }); copyFileSync(p, bpath); backup = bpath; }
      // An existing file keeps its mode: the temp file is private (600) until it takes the old file's mode, so rewriting a 600 file (credentials.json, which the broker ignores
      // if group- or world-readable) never leaves it, even for a moment, readable by anyone else. A new file gets the default mode as before.
      mkdirSync(dirname(p), { recursive: true }); const tmp = `${p}.neon-tmp-${process.pid}`, old = existsSync(p) ? statSync(p) : null;
      writeFileSync(tmp, content, old ? { mode: 0o600 } : undefined); if (old) chmodSync(tmp, old.mode & 0o7777); renameSync(tmp, p);
    } else {
      const script = `set -e; p=${shq(p)}; if [ -e "$p" ]; then mkdir -p ${shq(dirname(bpath))} && cp -p "$p" ${shq(bpath)} && echo BACKUP; fi; mkdir -p ${shq(dirname(p))}; cat > "$p.neon-tmp" && mv "$p.neon-tmp" "$p"`;
      const r = await ssh(d, script, { input: content }); if (/BACKUP/.test(r.stdout)) backup = bpath;
    }
    undo[id] = { id, device: d, path: p, backup, at: now().toISOString(), by }; saveUndo();
    return { undoId: id, backedUp: !!backup, bytes: Buffer.byteLength(content) };
  }
  // Surgical search/replace edit with a backup of whatever was there. Returns an undo id and replacement count.
  async function editFile(d, path, oldText, newText, { replaceAll = false, by = 'neon', lift = null } = {}) {
    dev(d);
    if (typeof oldText !== 'string' || !oldText.length) throw bad('old_text must be a non-empty string');
    if (typeof newText !== 'string') throw bad('new_text must be a string');
    if (useNode(d)) {
      const r = await nodeCall(d, 'edit_file', { path, old_text: oldText, new_text: newText, ...(replaceAll ? { replace_all: true } : {}), ...(lift ? { lift } : {}) });
      const id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      undo[id] = { id, device: d, path, node: true, nodeUndo: r.undoId, backedUp: !!r.backedUp, at: now().toISOString(), by }; saveUndo();
      return { undoId: id, backedUp: r.backedUp, bytes: r.bytes, replacements: r.replacements };
    }
    const p = normalize(path);
    let cur;
    if (isLocal(d)) {
      if (!existsSync(p)) throw bad(`file not found: ${p}`);
      const st = statSync(p); if (!st.isFile()) throw bad('not a file');
      if (st.size > 1_000_000) throw bad(`file is ${st.size} bytes; the limit is 1000000`);
      cur = readFileSync(p, 'utf8');
    } else {
      const r = await ssh(d, `test -f ${shq(p)} && cat ${shq(p)}`).catch((e) => { throw bad(`could not read ${p} on ${d}: ${String(e.stderr || e.message).slice(0, 120)}`); });
      cur = r.stdout;
    }
    const parts = cur.split(oldText), count = parts.length - 1;
    if (count === 0) throw bad('old_text was not found in the file (check exact text and whitespace)');
    if (count > 1 && !replaceAll) throw bad(`old_text matched ${count} places in the file; include more surrounding context to make it unique, or set replace_all: true`);
    const updated = replaceAll ? parts.join(newText) : cur.slice(0, parts[0].length) + newText + cur.slice(parts[0].length + oldText.length);
    const w = await writeFile(d, p, updated, { by, lift });
    return { ...w, replacements: replaceAll ? count : 1 };
  }
  async function deleteFile(d, path, { by = 'neon', lift = null } = {}) {
    dev(d);
    if (useNode(d)) {
      const r = await nodeCall(d, 'delete_file', { path, ...(lift ? { lift } : {}) });
      const id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      undo[id] = { id, device: d, path, node: true, nodeUndo: r.undoId, backedUp: !!r.backedUp, at: now().toISOString(), by }; saveUndo();
      return { undoId: id, backedUp: !!r.backedUp, deleted: r.deleted ?? path };
    }
    const p = normalize(path);
    const stamp = now().toISOString().replace(/[-:T]/g, '').slice(0, 14), id = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const bdir = `${home}/.neon/backups/${stamp}-${id}`, bpath = `${bdir}${p}`;
    let backup = null;
    if (isLocal(d)) {
      if (!existsSync(p)) throw bad(`file not found: ${p}`);
      if (!statSync(p).isFile()) throw bad('not a file (delete_file removes files only, never folders)');
      mkdirSync(dirname(bpath), { recursive: true }); copyFileSync(p, bpath); backup = bpath;
      unlinkSync(p);
    } else {
      await ssh(d, `set -e; p=${shq(p)}; test -f "$p"; mkdir -p ${shq(dirname(bpath))} && cp -p "$p" ${shq(bpath)} && rm -f "$p"`);
      backup = bpath;
    }
    undo[id] = { id, device: d, path: p, backup, at: now().toISOString(), by }; saveUndo();
    return { undoId: id, backedUp: !!backup, deleted: p };
  }
  async function undoWrite(id) {
    const u = undo[id]; if (!u) throw bad('unknown undo id'); if (u.done) throw bad('already undone');
    if (u.node) { await nodeCall(u.device, 'undo', { undoId: u.nodeUndo }); u.done = true; saveUndo(); return { restored: u.path, from: u.backedUp ? 'the backup on the device' : '(it did not exist before, so it was removed)' }; }
    if (isLocal(u.device)) { if (u.backup) { copyFileSync(u.backup, u.path); } else if (existsSync(u.path)) unlinkSync(u.path); }
    else await ssh(u.device, u.backup ? `cp -p ${shq(u.backup)} ${shq(u.path)}` : `rm -f ${shq(u.path)}`);
    u.done = true; saveUndo(); return { restored: u.path, from: u.backup ?? '(it did not exist before, so it was removed)' };
  }

  const activeDevice = () => hub?.activeNode()?.id ?? null;
  const presenceSummary = () => hub?.presenceSummary() ?? null;
  const nodeOp = (d, op, args, timeoutMs) => { dev(d); if (!useNode(d)) throw bad(`${d} is not a connected node`); return nodeCall(d, op, args, timeoutMs); };

  // ---- desktop control of a device with the Neon node + its desktop bridge
  const hasCap = (d, cap) => !!(useNode(d) && nodeOf(d)?.caps?.includes(cap));
  async function desktop(d, argv) { dev(d); if (!hasCap(d, 'desktop')) throw bad(`${d} has no desktop control (it needs the Neon node and the desktop bridge)`); return (await nodeCall(d, 'desktop', { argv }, 100000)).text; }

  // ---- sandbox: an isolated scratch workspace per name on each Linux node (see runner/sandbox-iso.sh). Nothing in it reaches anything real.
  const wsDir = (ws) => { if (!WS_NAME.test(ws ?? '')) throw bad('workspace name must be 1-40 characters: lowercase letters, digits, hyphens'); return `${home}/.neon/sandboxes/${ws}`; };
  const inWs = (ws, rel) => { const base = wsDir(ws); if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.split('/').includes('..') || /[\u0000-\u001f]/.test(rel) || rel.length > 300) throw bad('path must be relative to the workspace, without ..'); return `${base}/${rel}`; };
  const isoHash = createHash('sha256').update(readFileSync(ISO)).digest('hex').slice(0, 12), shipped = new Set();
  async function ensureIso(d) { // remote nodes get the script once per process
    if (isLocal(d) || shipped.has(d)) return;
    await ssh(d, `mkdir -p ~/.neon/bin && cat > ~/.neon/bin/sandbox-iso-${isoHash}.sh && chmod 755 ~/.neon/bin/sandbox-iso-${isoHash}.sh`, { input: readFileSync(ISO, 'utf8') }); shipped.add(d);
  }
  const sbNode = (network = false) => {
    const id = network ? sandboxNodes.online : sandboxNodes.offline;
    if (!hub?.online(id)) throw bad(`the ${network ? 'networked ' : ''}sandbox container (${id}) is not connected; check that it is running (./neon status)`);
    return id;
  };
  const sbCall = (network, op, args, timeoutMs = 60000) => hub.call(sbNode(network), op, args, { timeoutMs }).catch((e) => { throw e.tool ? e : bad(String(e.message)); });
  async function sandboxRun(d, ws, command, { network = false, timeout = 120 } = {}) {
    if (sandboxNodes) { const secs = Math.min(Math.max(Number(timeout) || 120, 1), 600), t0 = Date.now(); const r = await sbCall(!!network, 'sandbox_run', { workspace: ws, command, timeout: secs }, (secs + 30) * 1000); return { ok: r.code === 0, code: r.code, output: cap(`${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`), ms: Date.now() - t0 }; }
    dev(d);
    if (useNode(d)) { const secs = Math.min(Math.max(Number(timeout) || 120, 1), 600), t0 = Date.now(); try { const r = await nodeCall(d, 'sandbox_run', { workspace: ws, command, network, timeout: secs }, (secs + 30) * 1000); return { ok: r.code === 0, code: r.code, output: cap(`${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`), ms: Date.now() - t0 }; } catch (e) { if (e.tool && !/not answering/.test(e.message)) throw e; return { ok: false, code: 1, output: cap(String(e.message)), ms: Date.now() - t0 }; } }
    const dir = wsDir(ws); if (typeof command !== 'string' || !command.trim() || command.length > 8000) throw bad('command must be 1-8000 characters');
    const secs = Math.min(Math.max(Number(timeout) || 120, 1), 600), t0 = Date.now();
    try {
      let r;
      if (isLocal(d)) { mkdirSync(dir, { recursive: true }); r = await run('sh', [ISO, dir, network ? '1' : '0', String(secs), '--', command], { timeout: (secs + 10) * 1000, maxBuffer: MAX_OUT * 4, cwd: home, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8' } }); }
      else { await ensureIso(d); r = await ssh(d, `mkdir -p ${shq(dir)} && sh ~/.neon/bin/sandbox-iso-${isoHash}.sh ${shq(dir)} ${network ? 1 : 0} ${secs} -- ${shq(command)}`, { timeout: (secs + 15) * 1000 }); }
      return { ok: true, code: 0, output: cap(`${r.stdout ?? ''}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`), ms: Date.now() - t0 };
    } catch (e) { return { ok: false, code: e.code ?? 1, output: cap(`${e.stdout ?? ''}${e.stderr ?? e.message ?? ''}${e.killed || e.signal === 'SIGKILL' ? `\n[stopped after ${secs}s]` : ''}`), ms: Date.now() - t0 }; }
  }
  async function sandboxPut(d, ws, rel, content) {
    if (sandboxNodes) return sbCall(false, 'sandbox_put', { workspace: ws, path: rel, content });
    dev(d); if (useNode(d)) return nodeCall(d, 'sandbox_put', { workspace: ws, path: rel, content });
    const p = inWs(ws, rel); if (typeof content !== 'string' || content.length > 1_000_000) throw bad('content must be text under 1 MB');
    if (isLocal(d)) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); } else await ssh(d, `mkdir -p ${shq(dirname(p))} && cat > ${shq(p)}`, { input: content });
    return { bytes: Buffer.byteLength(content) };
  }
  async function sandboxGet(d, ws, rel) {
    if (sandboxNodes) return cap((await sbCall(false, 'sandbox_get', { workspace: ws, path: rel })).text);
    dev(d); if (useNode(d)) return cap((await nodeCall(d, 'sandbox_get', { workspace: ws, path: rel })).text);
    const p = inWs(ws, rel);
    if (isLocal(d)) { const st = statSync(p); if (!st.isFile()) throw bad('not a file'); if (st.size > MAX_READ) throw bad(`file is ${st.size} bytes; the limit is ${MAX_READ}`); return cap(readFileSync(p, 'utf8')); }
    return cap((await ssh(d, `head -c ${MAX_READ} ${shq(p)}`).catch((e) => { throw bad(`no such file in the workspace: ${rel}`); })).stdout);
  }
  async function sandboxList(d, ws) {
    if (sandboxNodes) return cap((await sbCall(false, 'sandbox_list', { workspace: ws })).text);
    dev(d); if (useNode(d)) return cap((await nodeCall(d, 'sandbox_list', { workspace: ws })).text);
    const dir = wsDir(ws);
    if (isLocal(d)) { if (!existsSync(dir)) return '(empty: the workspace has not been used yet)'; const out = []; const walk = (p, depth) => { for (const e of readdirSync(p, { withFileTypes: true })) { const full = join(p, e.name); out.push(`${e.isDirectory() ? 'd' : '-'} ${full.slice(dir.length + 1)}${e.isFile() ? `  (${statSync(full).size} bytes)` : ''}`); if (e.isDirectory() && depth < 3 && out.length < 300) walk(full, depth + 1); } }; walk(dir, 0); return out.join('\n') || '(empty)'; }
    return cap((await ssh(d, `test -d ${shq(dir)} && find ${shq(dir)} -maxdepth 4 -printf '%y %P (%s bytes)\\n' | head -300 || echo '(empty: the workspace has not been used yet)'`)).stdout);
  }
  async function sandboxClean(d, ws) { if (sandboxNodes) { await sbCall(false, 'sandbox_clean', { workspace: ws }); return { removed: ws }; } dev(d); if (useNode(d)) { await nodeCall(d, 'sandbox_clean', { workspace: ws }); return { removed: ws }; } const dir = wsDir(ws); if (isLocal(d)) rmSync(dir, { recursive: true, force: true }); else await ssh(d, `rm -rf ${shq(dir)}`); return { removed: ws }; }
  // Housekeeping: workspaces untouched for `hours` are removed on every node (fixed commands; nothing model-controlled).
  async function sandboxSweep(hours = 24) {
    const removed = [];
    if (sandboxNodes) { try { await sbCall(false, 'sandbox_sweep', { hours }, 20000); } catch {} return removed; }
    for (const d of known()) {
      try {
        if (useNode(d)) { await hub.call(d, 'sandbox_sweep', { hours }, { timeoutMs: 20000 }); continue; }
        if (isLocal(d)) { const base = `${home}/.neon/sandboxes`; if (!existsSync(base)) continue; for (const e of readdirSync(base)) { const p = join(base, e); if (Date.now() - statSync(p).mtimeMs > hours * 3600e3) { rmSync(p, { recursive: true, force: true }); removed.push(`${d}:${e}`); } } }
        else await ssh(d, `find ~/.neon/sandboxes -mindepth 1 -maxdepth 1 -mmin +${Math.round(hours * 60)} -exec rm -rf {} + 2>/dev/null; true`);
      } catch {}
    }
    return removed;
  }
  async function nodeProbe(d) {
    dev(d);
    if (useNode(d)) { const i = await nodeCall(d, 'info', {}, 40000), t = i.toolchain ?? {}; return `${i.os} (${sandboxNodes ? `sandbox via its own container${hub?.online(sandboxNodes.offline) ? '' : ' (not connected)'}` : i.sandbox === 'none' ? 'no sandbox' : `sandbox via ${i.sandbox}`})\npython=${t.python ?? 'missing'}\nnode=${t.node ?? 'missing'}\ngit=${t.git ?? 'missing'}\ngcc=${t.gcc ?? 'n/a'}\n?`; }
    const probe = 'uname -sr; for t in python3 node git gcc; do printf "%s=" $t; ($t --version 2>&1 | head -1) || echo missing; done; df -h /home | tail -1 | tr -s " " | cut -d" " -f4';
    const r = isLocal(d) ? await run('sh', ['-c', probe], { timeout: 10000 }) : await ssh(d, probe, { timeout: 15000 });
    return cap(r.stdout);
  }
  return { known, canRunUnattended, runCommand, runArgv, readFile, listDir, findFiles, searchFiles, gitInfo, writeFile, editFile, deleteFile, undoWrite, undoInfo: (id) => undo[id] ?? null, sandboxRun, sandboxPut, sandboxGet, sandboxList, sandboxClean, sandboxSweep, nodeProbe, classifyFor, pathInfo, homeOf, via, nodeOf, hasCap, desktop, activeDevice, presenceSummary, nodeOp };
}
