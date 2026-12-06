import { policyHits, tokenize } from '../../policy/classify.mjs';
import { isCredentialRegistry, redact, explainSecretHit } from '../../policy/policy.mjs';
import { dropPrivate } from '../../policy/overrides.mjs';
import { bad } from '../util.mjs';
import { isDeploy } from '../connection-perms.mjs';

// A pipeline run's lift: the exact paths its job's permissions card let past the node's name rule, in that job's copy only (core/pipeline/permissions.mjs).
const liftOf = (caller) => caller.pipeline?.lift ?? null;

export function register({ projectGrants = null, devices, asks, home, credentials, elevation, autoReview, workbench, add, approve, askFirst, cls, credRun, dev, infoOf, log, pathRules, policyDiagnostic, withStudentCard }) {
  // ---- devices
  add('run_command', 'Run a shell command on a device (see list_nodes; usually neon, the container). Looking at things, pipelines, ; && || chains, ~/, 2>&1 and >/dev/null, small reversible changes (git add/commit, git pull --ff-only, restarting a user service or container) and a project\'s tests or build run directly; anything else, or anything using redirects into files, $( ), variables or globs, becomes an approval card showing the exact command. Starting a program or opening a file on a Windows PC (PowerShell Start-Process) goes through here too, as a card, in any mode. Never reads secrets; data the user marked private is off limits unless you are the private (local) model. Output is capped and secrets in it are redacted. To USE a service credential (Railway, a database, GitHub) without seeing it, pass `credential` (see list_credentials): the shell injects the secret and runs that one allow-listed command, and changes ask the user first.',
    { device: dev, command: { type: 'string', description: 'One command, a pipeline, or a short chain with ; && ||. No redirects into files, substitutions, variables or globs unless you want an approval card. With `credential`: exactly one plain command.' }, reason: { type: 'string' }, credential: { type: 'string', description: 'Name of a credential from list_credentials. Optional.' }, cwd: { type: 'string', description: 'Folder to run in (only with a credential that does not fix its own folder).' } }, ['device', 'command'],
    async (a, caller) => {
      if (a.credential) return credRun(a, caller);
      const d = a.device; devices.known().includes(d) || bad(`unknown device '${d}'. Available: ${devices.known().join(', ')}`);
      const c = cls(d, a.command);
      const hits = policyHits(c.segs ?? [tokenize(a.command).tokens?.filter((x) => typeof x === 'string') ?? [a.command]], caller.class, { groups: c.groups, home: devices.homeOf?.(d) ?? home, lift: liftOf(caller) });
      if (hits?.kind === 'student') { const r = await approve(caller, 'run_command', { device: d, command: a.command, reason: a.reason, studentOverride: true, studentTarget: hits.arg }, null); log(caller, 'run_command', 'student-override', `${d}: ${a.command}`, 'asked', { askId: r.ev.id }); return { text: `That touches ${hits.arg}, which matched a private-data rule. I put an override card in front of the user; their approval is the override. ${r.text}`, ev: r.ev }; }
      if (hits) {
        log(caller, 'run_command', 'refused', `${d}: ${a.command}`, `refused:${hits.kind}`);
        const matched = hits.kind === 'secret' ? explainSecretHit(hits.path ?? hits.arg, hits.by) : [];
        const why = matched.length ? ` Matched ${matched.join(', ')} (a path/name pattern rule, not a check of its contents).` : '';
        const diagnostic = policyDiagnostic(hits.kind, matched);
        bad((hits.kind === 'secret' && hits.by === 'text' ? `refused: the command text "${String(hits.arg).slice(0, 120)}" matches a secret-name pattern${matched.length ? ` (${matched.join(', ')})` : ' (".env" or ".ssh" written in an argument)'}. It is a text check, not a protected file. An admin elevation with scope "secrets" lifts it; scope "code" does not. Secrets are never read through the gateway.` : hits.kind === 'secret' ? `refused: ${hits.arg} is a secret.${why} Secrets are never read through the gateway; if this is not a secret the user can exempt it in Settings > Gateway rules.${credentials ? ' To USE a service credential without reading it, call list_credentials and pass `credential` to run_command.' : ''}` : hits.kind === 'site' ? `refused: ${String(hits.arg).slice(0, 160)} is on the user's own Nextcloud, whose web pages they keep for the private (local) model. Use nc_ls / nc_cat: they work folder by folder.` : hits.kind === 'broad' ? `refused: ${hits.arg}. Name the folder you want, or use search_files / find_files: they work from any folder and leave private files out.` : `refused: that touches private data (${hits.arg}), which only the private (local) model may use. Ask the user to switch to Private mode.`) + diagnostic);
      }
      // A pipeline run's command: the fence (core/pipeline/fence.mjs) already let through only a command the user approved on the job's plan card, rewritten
      // to run in the job's worktree. The walls above still applied; it runs as approved, with no card.
      if (caller.pipeline) {
        if (caller.forceAsk) return askFirst(caller, 'run_command', { device: d, command: a.command, reason: a.reason }, `${d}: ${a.command}`);
        const r = await devices.runCommand(d, a.command, { classified: c, klass: caller.class, approved: true, timeout: 600000, lift: liftOf(caller) }); log(caller, 'run_command', 'job-grant', `${d}: ${a.command}`, r.ok ? 'ok' : `exit ${r.code}`); return { text: redact(`${r.ok ? '' : `[exit ${r.code}]\n`}${r.output || '(no output)'}`) };
      }
      // A project grant (core/projects/grants.mjs): in a project's own conversation, with the owner's grant on, a command that would need a card runs
      // without one when every path it names is inside that project's repo and it isn't a hard rule (push, deploy, delete, database, service...).
      // The walls above already passed; anything else falls through to the card below.
      if (c.tier === 'risky' && caller.projectSession && projectGrants) {
        const cov = projectGrants.covers(caller, d, a.command, a.cwd ?? null, c);
        if (cov?.ok) {
          const r = await devices.runCommand(d, a.command, { classified: c, klass: caller.class, approved: true, timeout: 600000 });
          log(caller, 'run_command', 'project-grant', `${d}: ${a.command}`, r.ok ? 'ok' : `exit ${r.code}`, { project: cov.project.id });
          return { text: redact(`[Ran under the ${cov.project.name} repo grant: no card.]\n${r.ok ? '' : `[exit ${r.code}]\n`}${r.output || '(no output)'}`) };
        }
      }
      // Unattended work (the Admin elevation scope with a deadline): a command that would need a card runs without one, but ONLY in Neon's workspace container
      // (devices.canRunUnattended; every other device keeps its card), never a push or deploy, and never for a tool the user marked always-ask (forceAsk).
      // The walls above (secrets, private data) already passed, and the device runner checks the deadline again right before the command goes out.
      const deploy = isDeploy(a.command);
      if (c.tier === 'risky' && !deploy && !caller.forceAsk && elevation?.active('unattended') && devices.canRunUnattended?.(d)) {
        const until = Date.parse(elevation.status().until);
        const r = await devices.runCommand(d, a.command, { classified: c, klass: caller.class, unattendedUntil: until, timeout: 60000 });
        log(caller, 'run_command', 'unattended', `${d}: ${a.command}`, r.ok ? 'ok' : `exit ${r.code}`, { authorizedUntil: new Date(until).toISOString() });
        return { text: redact(`${r.ok ? '' : `[exit ${r.code}]\n`}${r.output || '(no output)'}`) };
      }
      if (c.tier !== 'risky' && caller.forceAsk) return askFirst(caller, 'run_command', { device: d, command: a.command, reason: a.reason }, `${d}: ${a.command}`);
      if (c.tier === 'risky') {
        // Auto Review LIVE (gateway/auto-review.mjs): the walls above already passed; the reviewer may let a low-risk command run without a card. Any doubt = the card.
        let live = null;
        if (autoReview?.mode?.() === 'live' && asks && !caller.forceAsk && !caller.noAsk) {
          const readScript = async (p) => { const n = pathRules(p, caller, d); return devices.readFile(d, n); }; // same walls as read_file (a private path throws for cloud: no auto)
          try { live = await autoReview.decide({ device: d, command: a.command, reason: a.reason, why: c.why, klass: caller.class, segs: c.segs, readScript }); } catch { live = null; }
          if (live?.allow) {
            const again = policyHits(c.segs ?? [[a.command]], caller.class, { groups: c.groups, home: devices.homeOf?.(d) ?? home }); if (again) bad(`refused: ${again.kind}`);
            const r = await devices.runCommand(d, a.command, { classified: c, klass: caller.class, approved: true, timeout: 60000 });
            log(caller, 'run_command', 'auto-approved', `${d}: ${a.command}`, r.ok ? 'ok' : `exit ${r.code}`, { review: { risk: live.review.risk, effect: live.review.effect } });
            return { text: redact(`[Auto-approved by the reviewer (low risk: ${live.review.effect || 'no change described'}). No card was shown; the user sees it in the Auto Review report and can turn this off.]\n${r.ok ? '' : `[exit ${r.code}]\n`}${r.output || '(no output)'}`) };
          }
        }
        const r = await approve(caller, 'run_command', { device: d, command: a.command, reason: a.reason }, null); log(caller, 'run_command', 'risky', `${d}: ${a.command}`, 'asked', { askId: r.ev.id, ...(live ? { review: live.reason } : {}) });
        try { if (live) autoReview.record(r.ev.id, { device: d, command: a.command, why: c.why, klass: caller.class }, live.review, live.reason); else autoReview?.submit({ askId: r.ev.id, device: d, command: a.command, reason: a.reason, why: c.why, klass: caller.class }); } catch { /* never affects the card */ }
        return { text: r.text, ev: r.ev }; }
      const r = await devices.runCommand(d, a.command, { classified: c, klass: caller.class });
      log(caller, 'run_command', c.tier, `${d}: ${a.command}`, r.ok ? 'ok' : `exit ${r.code}`);
      return { text: redact(`${r.ok ? '' : `[exit ${r.code}]\n`}${r.output || '(no output)'}`) };
    });
  add('read_file', 'Read a text file on a device (up to 200 KB). Optional start_line/end_line (1-based inclusive) reads a slice with line numbers; line_numbers: true numbers every line. Secrets and, for cloud models, data the user marked private are refused.',
    { device: dev, path: { type: 'string' }, start_line: { type: 'integer', minimum: 1, description: 'First line to read (1-based, inclusive). Optional.' }, end_line: { type: 'integer', minimum: 1, description: 'Last line to read (1-based, inclusive). Optional.' }, line_numbers: { type: 'boolean', description: 'Prefix each line with its 1-based line number (default true when start_line/end_line is given).' } }, ['device', 'path'],
    withStudentCard('read_file', async (a, caller) => {
      const n = pathRules(a.path, caller, a.device);
      if (caller.forceAsk) return askFirst(caller, 'read_file', { device: a.device, path: n, ...(a.start_line != null ? { start_line: a.start_line } : {}), ...(a.end_line != null ? { end_line: a.end_line } : {}), ...(a.line_numbers != null ? { line_numbers: a.line_numbers } : {}) }, `${a.device}:${n}`);
      const opts = { lift: liftOf(caller), ...(a.start_line != null ? { startLine: a.start_line } : {}), ...(a.end_line != null ? { endLine: a.end_line } : {}), ...(a.line_numbers != null ? { lineNumbers: a.line_numbers } : {}) };
      const t = await devices.readFile(a.device, n, opts);
      log(caller, 'read_file', 'read', `${a.device}:${n}`, 'ok');
      return { text: isCredentialRegistry(n) ? t : redact(t) };
    }));
  add('list_dir', 'List a folder on a device (one level).', { device: dev, path: { type: 'string' } }, ['device', 'path'],
    withStudentCard('list_dir', async (a, caller) => { const n = pathRules(a.path, caller, a.device); if (caller.forceAsk) return askFirst(caller, 'list_dir', { device: a.device, path: n }, `${a.device}:${n}`); const t = await devices.listDir(a.device, n, { lift: liftOf(caller) }); log(caller, 'list_dir', 'read', `${a.device}:${n}`, 'ok'); return { text: redact(t) }; }));
  add('find_files', 'Recursively find files under a folder on a device (skips .git, node_modules, symlinks, and protected paths). Supports glob patterns like "*.test.mjs" or "railway/**".',
    { device: dev, path: { type: 'string' }, glob: { type: 'string', description: 'Optional glob filter (e.g. "*.ts", "**/*.test.mjs", "src/**").' }, max_depth: { type: 'integer', minimum: 1, maximum: 20 }, max_results: { type: 'integer', minimum: 1, maximum: 500 } }, ['device', 'path'],
    withStudentCard('find_files', async (a, caller) => {
      const n = pathRules(a.path, caller, a.device);
      if (caller.forceAsk) return askFirst(caller, 'find_files', { device: a.device, path: n, ...(a.glob ? { glob: a.glob } : {}) }, `${a.device}:${n}`);
      const t = await devices.findFiles(a.device, n, { glob: a.glob, maxDepth: a.max_depth, maxResults: a.max_results, lift: liftOf(caller) });
      log(caller, 'find_files', 'read', `${a.device}:${n}${a.glob ? ` (${a.glob})` : ''}`, 'ok');
      return { text: redact(dropPrivate(t, n, caller.class, 'find')) };
    }));
  add('search_files', 'Search text or regex matches across files in a folder (or one file) on a device. Skips .git, node_modules, binary files, and protected paths. Returns path:line: text.',
    { device: dev, path: { type: 'string' }, pattern: { type: 'string', description: 'Regex or literal text to search for.' }, glob: { type: 'string', description: 'Optional filename/path glob filter (e.g. "*.mjs").' }, fixed: { type: 'boolean', description: 'Treat pattern as literal text instead of regex.' }, ignore_case: { type: 'boolean', description: 'Case-insensitive match.' }, max_results: { type: 'integer', minimum: 1, maximum: 200 } }, ['device', 'path', 'pattern'],
    withStudentCard('search_files', async (a, caller) => {
      const n = pathRules(a.path, caller, a.device);
      if (caller.forceAsk) return askFirst(caller, 'search_files', { device: a.device, path: n, pattern: a.pattern, ...(a.glob ? { glob: a.glob } : {}) }, `${a.device}:${n}`);
      const t = await devices.searchFiles(a.device, n, { pattern: a.pattern, glob: a.glob, fixed: !!a.fixed, ignoreCase: !!a.ignore_case, maxResults: a.max_results, lift: liftOf(caller) });
      log(caller, 'search_files', 'read', `${a.device}:${n} /${String(a.pattern).slice(0, 60)}/`, 'ok');
      return { text: redact(dropPrivate(t, n, caller.class, 'search')) };
    }));
  add('git_info', 'Read-only git inspection of a repo or worktree on a device: status, diff, log, show, or ls_files. Never modifies the repository; excludes secret files and redacts output.',
    { device: dev, repo: { type: 'string', description: 'Absolute path of the git repo or worktree.' }, action: { type: 'string', enum: ['status', 'diff', 'log', 'show', 'ls_files'] }, target: { type: 'string', description: 'Optional commit, branch, or range (e.g. HEAD~1, b276b1a, main..HEAD).' }, path: { type: 'string', description: 'Optional relative path inside the repo to narrow the output.' }, stat: { type: 'boolean', description: 'For diff/show: show --stat summary only.' }, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'For log: max commits (default 20).' } }, ['device', 'repo', 'action'],
    withStudentCard('git_info', async (a, caller) => {
      const r = pathRules(a.repo, caller, a.device);
      if (a.path) pathRules(`${r.replace(/\/+$/, '')}/${String(a.path).replace(/^\/+/, '')}`, caller, a.device);
      if (caller.forceAsk) return askFirst(caller, 'git_info', { device: a.device, repo: r, action: a.action, ...(a.target ? { target: a.target } : {}), ...(a.path ? { path: a.path } : {}) }, `${a.device}:${r} (${a.action})`);
      const t = await devices.gitInfo(a.device, r, { action: a.action, target: a.target, path: a.path, stat: !!a.stat, limit: a.limit, lift: liftOf(caller) });
      log(caller, 'git_info', 'read', `${a.device}:${r} ${a.action}${a.target ? ` ${a.target}` : ''}`, 'ok');
      return { text: redact(t) };
    }));
  // A paired PC has its own settings and refuses what they turn off, whatever a card says. Ask it first, so no one approves a write that cannot happen. Any trouble asking (a container
  // device has no settings, the PC is offline) means: go on as before and let the write report its own error.
  const writeOff = async (d) => {
    let r; try { r = await devices.nodeOp?.(d, 'settings_get', {}, 8000); } catch { return null; }
    if (!r || typeof r !== 'object') return null;
    if (r.error) return `${d}'s own settings file is broken (${String(r.error).slice(0, 120)}), so it allows nothing until that is fixed on that machine. No approval card can change that.`;
    if (r.settings?.permissions?.writeFiles === false) return `${d}'s own settings turn off "Write files", and only the owner can switch that on, in the Neon node settings on that machine. No approval card can change that, so do not ask for one. The workspace device can write: put the file under workspace:/home/neon/workspace (a design mockup goes in workspace:/home/neon/workspace/mockups/<name>.html, then open_workspace with workspace mockup and that name).`;
    return null;
  };
  add('write_file', 'Write a text file on a device. Inside the user\'s non-hidden home folders this runs directly and keeps a backup (use undo_change with the returned id to restore it). Anywhere else (system folders, dot-folders, services, config) it becomes an approval card, and so does anything that would later run as code: this workbench repo (the shell, node agent, workbench), package.json, Makefile, conftest.py and shell scripts.',
    { device: dev, path: { type: 'string' }, content: { type: 'string' }, reason: { type: 'string' } }, ['device', 'path', 'content'],
    async (a, caller) => {
      let n; try { n = pathRules(a.path, caller, a.device); } catch (e) { if (e.studentRule) { if (typeof a.content !== 'string' || a.content.length > 100000) bad('content must be text under 100 KB for an override card'); const r = await approve(caller, 'write_file', { device: a.device, path: a.path, content: a.content, reason: a.reason, studentOverride: true }, null); log(caller, 'write_file', 'student-override', `${a.device}:${a.path}`, 'asked', { askId: r.ev.id }); return { text: `That path matched a private-data rule; the user's approval on the card is the override. ${r.text}`, ev: r.ev }; } throw e; }
      devices.known().includes(a.device) || bad(`unknown device '${a.device}'`);
      if (typeof a.content !== 'string' || a.content.length > 1_000_000) bad('content must be text under 1 MB');
      const safe = infoOf(a.device, n).safeWrite;
      // A pipeline run writes only files the user approved on the job's plan card, inside its worktree (the fence checked that), so it needs no card here.
      if (caller.pipeline && caller.forceAsk) return askFirst(caller, 'write_file', { device: a.device, path: n, content: a.content, reason: a.reason }, `${a.device}:${n}`);
      if (!caller.pipeline && ((!safe && !elevation?.active('unattended')) || caller.forceAsk)) { const off = await writeOff(a.device); if (off) bad(off); if (a.content.length > 100000) bad('that location needs approval and the content is over 100 KB; write a smaller file or ask the user'); const r = await approve(caller, 'write_file', { device: a.device, path: n, content: a.content, reason: a.reason }, null); log(caller, 'write_file', 'risky', `${a.device}:${n}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
      const w = await devices.writeFile(a.device, n, a.content, { by: caller.user, lift: liftOf(caller) }); log(caller, 'write_file', 'safe', `${a.device}:${n}`, 'ok', { undoId: w.undoId });
      return { text: `Wrote ${w.bytes} bytes to ${a.device}:${n}. ${w.backedUp ? 'The previous version is backed up.' : 'It is a new file.'} To undo: undo_change with id ${w.undoId}.` };
    });
  add('edit_file', 'Edit part of an existing text file on a device by replacing an exact snippet (old_text -> new_text), without rewriting the whole file. Keeps a backup (use undo_change with the returned id to restore it). Same path rules and approval cards as write_file.',
    { device: dev, path: { type: 'string' }, old_text: { type: 'string', description: 'Exact text currently in the file to replace (must be unique unless replace_all is true)' }, new_text: { type: 'string', description: 'Replacement text' }, replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' }, reason: { type: 'string' } }, ['device', 'path', 'old_text', 'new_text'],
    async (a, caller) => {
      if (typeof a.old_text !== 'string' || !a.old_text.length || a.old_text.length > 500_000) bad('old_text must be a non-empty string under 500 KB');
      if (typeof a.new_text !== 'string' || a.new_text.length > 500_000) bad('new_text must be a string under 500 KB');
      let n; try { n = pathRules(a.path, caller, a.device); } catch (e) { if (e.studentRule) { if (a.old_text.length + a.new_text.length > 100000) bad('edit must be under 100 KB for an override card'); const r = await approve(caller, 'edit_file', { device: a.device, path: a.path, old_text: a.old_text, new_text: a.new_text, replace_all: !!a.replace_all, reason: a.reason, studentOverride: true }, null); log(caller, 'edit_file', 'student-override', `${a.device}:${a.path}`, 'asked', { askId: r.ev.id }); return { text: `That path matched a private-data rule; the user's approval on the card is the override. ${r.text}`, ev: r.ev }; } throw e; }
      devices.known().includes(a.device) || bad(`unknown device '${a.device}'`);
      const safe = infoOf(a.device, n).safeWrite;
      if (caller.pipeline && caller.forceAsk) return askFirst(caller, 'edit_file', { device: a.device, path: n, old_text: a.old_text, new_text: a.new_text, replace_all: !!a.replace_all, reason: a.reason }, `${a.device}:${n}`);
      if (!caller.pipeline && ((!safe && !elevation?.active('unattended')) || caller.forceAsk)) { const off = await writeOff(a.device); if (off) bad(off); if (a.old_text.length + a.new_text.length > 100000) bad('that location needs approval and the edit is over 100 KB; make a smaller edit or ask the user'); const r = await approve(caller, 'edit_file', { device: a.device, path: n, old_text: a.old_text, new_text: a.new_text, replace_all: !!a.replace_all, reason: a.reason }, null); log(caller, 'edit_file', 'risky', `${a.device}:${n}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
      const w = await devices.editFile(a.device, n, a.old_text, a.new_text, { replaceAll: !!a.replace_all, by: caller.user, lift: liftOf(caller) }); log(caller, 'edit_file', 'safe', `${a.device}:${n}`, 'ok', { undoId: w.undoId });
      return { text: `Edited ${a.device}:${n} (${w.replacements} replacement${w.replacements === 1 ? '' : 's'}, ${w.bytes} bytes). The previous version is backed up. To undo: undo_change with id ${w.undoId}.` };
    });
  add('delete_file', 'Delete a single file on a device (never a folder). Keeps a backup first (use undo_change with the returned id to restore it). Same path rules and approval cards as write_file.',
    { device: dev, path: { type: 'string' }, reason: { type: 'string' } }, ['device', 'path'],
    async (a, caller) => {
      let n; try { n = pathRules(a.path, caller, a.device); } catch (e) { if (e.studentRule) { const r = await approve(caller, 'delete_file', { device: a.device, path: a.path, reason: a.reason, studentOverride: true }, null); log(caller, 'delete_file', 'student-override', `${a.device}:${a.path}`, 'asked', { askId: r.ev.id }); return { text: `That path matched a private-data rule; the user's approval on the card is the override. ${r.text}`, ev: r.ev }; } throw e; }
      devices.known().includes(a.device) || bad(`unknown device '${a.device}'`);
      const safe = infoOf(a.device, n).safeWrite;
      if (caller.pipeline && caller.forceAsk) return askFirst(caller, 'delete_file', { device: a.device, path: n, reason: a.reason }, `${a.device}:${n}`);
      if (!caller.pipeline && ((!safe && !elevation?.active('unattended')) || caller.forceAsk)) { const off = await writeOff(a.device); if (off) bad(off); const r = await approve(caller, 'delete_file', { device: a.device, path: n, reason: a.reason }, null); log(caller, 'delete_file', 'risky', `${a.device}:${n}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
      const w = await devices.deleteFile(a.device, n, { by: caller.user, lift: liftOf(caller) }); log(caller, 'delete_file', 'safe', `${a.device}:${n}`, 'ok', { undoId: w.undoId });
      return { text: `Deleted ${a.device}:${n}. Backed up first; to restore: undo_change with id ${w.undoId}.` };
    });
  add('undo_change', 'Undo a write_file by its undo id (restores the backup, or removes a file that was new).', { undoId: { type: 'string' } }, ['undoId'],
    async (a, caller) => { const r = await devices.undoWrite(String(a.undoId)); log(caller, 'undo_change', 'safe', String(a.undoId), 'ok'); return { text: `Restored ${r.restored} from ${r.from}.` }; });

}
