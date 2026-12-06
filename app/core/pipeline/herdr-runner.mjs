// Herdr-backed build runner for Neon (/job, /fix, hand_off, and builds from /brainstorm).
//
// Each job runs in its own isolated git worktree (~/neon-jobs/<id>, branch job/<id>) inside a dedicated Herdr workspace.
// Inside the worktree the lead agent (Claude by default; OpenCode/Strata only for private repos) has full native CLI
// tools and Herdr CLI access to spawn, monitor and steer worker panes without cold restarts. Neon watches Herdr's live
// pane states over the Unix socket, updates Projects + header chip, notifies chat when a pane is blocked or finished, and
// puts up the Review & Ship card when the work is ready so Neon's existing ship.mjs handles safe merge, push, deploy and rollback.
import { HOST_DEVICE, HOST_HOME } from '../config/host.mjs';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { DEFAULT_PROFILES } from './ship.mjs';
import { commitCmd } from './ports.mjs';
import { redact } from '../policy/policy.mjs';
import { ENGINES } from './config.mjs';
import { CONTEXT_CAP, CLAUDE_COMPACT_WINDOW } from '../engines/context-cap.mjs';
import { REPORT_FILE, REPORT_LIMIT, disputedItems, itemLine, openItems, parseReport, reportRules, unfinishedOf, unfinishedPrefix } from './herdr-report.mjs';
import { claimsDone, readChanges, reviewKey, snapshotTree } from './herdr-review.mjs';
import { buildRuntimeSpec, delegationGuide, gatewayGuide } from './herdr-bridge.mjs';

export const HERDR_FINAL = Object.freeze(['done', 'failed', 'cancelled', 'stopped']);
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const stdout = (r) => String(r?.output ?? '').split('\n[stderr]\n')[0];
const head = (s, n = 160) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const tail = (s, n = 1500) => { const t = String(s ?? '').trim(); return t.length > n ? `…${t.slice(-n)}` : t; };
const short = (id) => String(id).replace(/^job-/, '');
const cleanLines = (s, maxLines = 18) => String(s ?? '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-maxLines).join('\n');

const LEAD_CONFIG = {
  claude: { kind: 'claude', args: ['--permission-mode', 'auto', '--autocompact', String(CLAUDE_COMPACT_WINDOW)] },
  codex: { kind: 'codex', args: ['-c', `model_auto_compact_token_limit=${CONTEXT_CAP}`] },
  opencode: { kind: 'opencode', args: [] },
  agy: { kind: 'agy', args: [] },
  qwen: { kind: 'qwen', args: [] },
};

// The pipeline role's model, for the CLIs that take --model with the names Settings > Pipeline offers.
const modelArgs = (engine, model) => (['claude', 'codex', 'agy'].includes(engine) && model && model !== 'default' ? ['--model', model] : []);

function leadPrompt(job, { out = [], cfg = null, hasGateway = false, hasLocalModel = false, leadKind = 'claude' } = {}) {
  const brief = job.request?.brief;
  const briefLines = brief
    ? `\n\nSettled in brainstorm:\n- Goal: ${brief.goal ?? ''}${brief.decided?.length ? `\n- Decided:\n${brief.decided.map((d) => `  - ${d}`).join('\n')}` : ''}${brief.open?.length ? `\n- Open:\n${brief.open.map((o) => `  - ${o}`).join('\n')}` : ''}`
    : '';
  const delegation = `\n${delegationGuide({ cfg, localOnly: !!job.local, leadKind, hasLocalModel, out })}`;
  const laneNote = job.lane === 'fix'
    ? '\n- This was started as a quick fix: keep the change focused and minimal unless a broader fix is clearly needed.'
    : '';
  const gwBlock = gatewayGuide({ hasGateway });
  const finishRule = hasGateway
    ? `- Do NOT merge into ${job.worktree.baseBranch || 'main'} yourself, and do NOT bypass Neon approvals with a personal CLI login or raw \`git push\`: Neon's Ship card handles merge, push, and rollback of code changes, and Neon's MCP gateway tools handle approval-gated external/Railway actions.`
    : `- Do NOT merge into ${job.worktree.baseBranch || 'main'}, do NOT git push, and do NOT deploy: Neon will show the diff on a Ship card and handle merge, push, deploy, and rollback after approval.`;
  return `You are the lead builder for Neon job ${short(job.id)}.

Request: ${job.request.text}${briefLines}

Working environment:
- Isolated git worktree: ${job.worktree.root}
- Git branch: ${job.worktree.branch} (branched from ${job.worktree.baseBranch || 'HEAD'} in ${job.repo})
- You have full local CLI tools here: read, search, edit, run tests, and build freely inside this worktree.${laneNote}${delegation}${gwBlock}

Finishing rules:
- Run the relevant tests/checks before finishing.
- Commit all finished changes cleanly on branch ${job.worktree.branch}.
${finishRule}

${reportRules()}`;
}

const wholeRequest = (job) => `Request: ${tail(job.request?.text, 4000)}`;

// Sent once, by code, when a lead stops without a usable report.
const nudgePrompt = (job, why) => `Neon: you stopped, but ${why === 'no report was written' ? `there is no ${REPORT_FILE}` : `Neon cannot use ${REPORT_FILE} (${why})`}.
If part of the request is still unfinished and you can do it now, do it. If you are waiting on the person or something is stopping you, do not guess: say so in the report.

${wholeRequest(job)}

${reportRules()}`;

// Sent when the person sends an unfinished job back from its card.
function finishPrompt(job, note) {
  const open = openItems(job.report), disputed = disputedItems(job.review, job.report), missing = job.review?.missing ?? [];
  const found = [
    open.length ? `Still open:\n${open.map((a) => `- ${itemLine(a)}`).join('\n')}` : '',
    disputed.length ? `Marked done, but a second check of the changes does not bear it out (if it is wrong, say where in the changes the work is):\n${disputed.map((d) => `- ${d.item}: ${d.why}`).join('\n')}` : '',
    missing.length ? `Asked for, but left out of your report:\n${missing.map((m) => `- ${m.what} (the request says: "${m.words}")`).join('\n')}` : '',
  ].filter(Boolean);
  const left = found.length ? found.join('\n') : 'You stopped without saying what is done. Carry on until the request is carried out.';
  return `Neon: this job is not finished.
${left}${note ? `\nFrom the person: ${note}` : ''}

${wholeRequest(job)}

Do the open parts now. If something truly cannot be done from here, say exactly which tool, access or permission is missing.

${reportRules()}`;
}

// After a finished job's outcome, when the second check does not stand behind it. No item text, for the same reason as the prefix.
const checkSuffix = (r) => (r?.status === 'not_checked' ? ' No second model checked this report.' : r?.stale ? ' The work changed after the second check, so the newest changes were not checked.' : '');

export function createHerdrRunner({
  dir,
  herdr,
  devices,
  device = HOST_DEVICE,
  ports,
  store = null,
  profiles = DEFAULT_PROFILES,
  keyring = null,
  asks = null,
  gatewayUrl = null,
  localModel = null,
  sessionFor = null,
  pollMs = 3000,
  idleSettlePolls = 2,
  quietMs = 5 * 60000, // a lead that never visibly reacts to a message is treated as stopped after this
  now = () => Date.now(),
  newId = (p) => `${p}-${randomBytes(5).toString('hex')}`,
  log = () => {},
}) {
  mkdirSync(dir, { recursive: true });
  const jobs = new Map();
  const tails = new Map();
  const checks = new Map(); // job id -> { ac, done }: the second-model check of its report that is running now
  let pollTimer = null;
  let polling = false;
  let repoCache = { at: 0, list: [] };

  const iso = () => new Date(now()).toISOString();
  const home = () => devices?.homeOf?.(device) ?? HOST_HOME;
  const jdir = (job) => `${dir}/${job.id}`;
  const save = (job) => {
    job.updatedAt = iso();
    mkdirSync(jdir(job), { recursive: true });
    writeFileSync(`${jdir(job)}/state.json.tmp`, JSON.stringify(job, null, 1), { mode: 0o600 });
    renameSync(`${jdir(job)}/state.json.tmp`, `${jdir(job)}/state.json`);
  };
  const event = (job, type, data = {}) => {
    mkdirSync(jdir(job), { recursive: true });
    appendFileSync(`${jdir(job)}/events.jsonl`, `${JSON.stringify({ at: iso(), lane: job.lane, state: job.state, backend: 'herdr', type, ...data })}\n`, { mode: 0o600 });
  };
  const snapshot = (job) => JSON.parse(JSON.stringify(job));
  const tell = (job, change) => { try { ports.progress?.(snapshot(job), change); } catch (e) { log(`herdr ${job.id}: progress failed: ${e.message}`); } };
  const to = (job, state, reason, data = {}) => {
    const from = job.state;
    job.state = state;
    event(job, 'state', { from, to: state, reason, ...data });
    save(job);
    log(`herdr ${job.id}: ${from} -> ${state} (${reason})`);
    tell(job, { type: 'state', from, to: state });
  };
  const toModel = (text) => Object.assign(new Error(text), { toModel: true });

  const enqueue = (id, fn) => {
    const job = jobs.get(id);
    const t = (tails.get(id) ?? Promise.resolve()).then(async () => {
      try { return await fn(); }
      catch (e) {
        if (e?.toModel) throw e;
        log(`herdr ${id}: ${e.stack ?? e}`);
        if (job && !HERDR_FINAL.includes(job.state)) {
          try { await failOrBlock(job, `Herdr hit an error: ${e.message}`); } catch (e2) { log(`herdr ${id}: error handler failed: ${e2.message}`); }
        }
      }
    });
    tails.set(id, t.catch(() => {}));
    return t;
  };

  const sh = (cmd, timeout = 120000) => devices.runCommand(device, cmd, { approved: true, timeout });

  async function discoverRepos() {
    if (now() - repoCache.at < 60000 && repoCache.list.length) return repoCache.list;
    const found = new Map();
    for (const [path, p] of Object.entries(profiles)) {
      if (path === '*') continue; // the default for unlisted repos, not a repo
      found.set(path, { path, label: p.label ?? basename(path), name: basename(path) });
    }
    try {
      const r = await sh(`for d in ${q(home())}/*/ ; do [ -e "\${d}.git" ] && printf '%s\\n' "\${d%/}"; done; true`, 15000);
      if (r.ok) {
        for (const line of stdout(r).split('\n').map((l) => l.trim()).filter(Boolean)) {
          if (basename(line).startsWith('neon-jobs')) continue;
          if (!found.has(line)) found.set(line, { path: line, label: basename(line), name: basename(line) });
        }
      }
    } catch {}
    repoCache = { at: now(), list: [...found.values()] };
    return repoCache.list;
  }

  async function resolveRepo(request) {
    const explicit = String(request?.repo ?? '').trim().replace(/^~\//, `${home()}/`).replace(/\/+$/, '');
    if (explicit) {
      const bad = await ports.checkRepo?.(explicit);
      if (!bad) return { repo: explicit };
      return { repo: null, error: bad, candidates: await discoverRepos() };
    }
    const text = `${request?.text ?? ''} ${request?.brief?.goal ?? ''}`;
    const pathHit = text.match(/(?:~|\/home\/[A-Za-z0-9._-]+)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*/);
    if (pathHit) {
      const cand = pathHit[0].replace(/^~\//, `${home()}/`).replace(/\/+$/, '');
      const bad = await ports.checkRepo?.(cand);
      if (!bad) return { repo: cand };
    }
    const repos = await discoverRepos();
    const lower = text.toLowerCase();
    const hits = repos.filter((r) => {
      const names = [...new Set([r.name.toLowerCase(), r.label.toLowerCase()])].filter((n) => n.length >= 3);
      return names.some((n) => new RegExp(`(^|[^a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i').test(lower));
    });
    if (hits.length === 1) {
      const bad = await ports.checkRepo?.(hits[0].path);
      if (!bad) return { repo: hits[0].path };
    }
    return { repo: null, candidates: repos };
  }

  // Who leads a build:
  // - Private jobs always run locally on opencode (Strata).
  // - Quick fixes (/fix) route to the configured fixer role first (opencode / local Strata by default) so smaller work uses
  //   the local GPU instead of spending cloud quota, falling back to fixer.fallback / orchestrator only when unavailable.
  // - Full jobs lead with the orchestrator (usually cloud) and delegate smaller subtasks to local Strata via `neon-worker local`.
  // Returns { kind, args, engine, why (null unless it moved), out: [engines with nothing left] }, or { none: reason, out }.
  async function pickLead(job) {
    const lead = (engine, model) => ({ kind: LEAD_CONFIG[engine].kind, args: [...LEAD_CONFIG[engine].args, ...modelArgs(engine, model)], engine });
    if (job.local) return { ...lead('opencode'), why: null, out: [] };
    const cfg = store?.get?.()?.config, roles = cfg?.roles ?? {};
    const orch = LEAD_CONFIG[roles.orchestrator?.engine] ? roles.orchestrator : { engine: 'claude', model: '' };
    const fixer = job.lane === 'fix' && LEAD_CONFIG[roles.fixer?.engine] ? roles.fixer : null;
    const primary = fixer ?? orch;
    const candidates = [];
    const order = fixer
      ? [fixer, roles[fixer.fallback], orch, roles[orch.fallback], ...Object.values(roles).filter((x) => ENGINES[x.engine]?.cls === 'cloud')]
      : [orch, roles[orch.fallback], ...Object.values(roles).filter((x) => ENGINES[x.engine]?.cls === 'cloud')];
    for (const r of order) {
      if (r && LEAD_CONFIG[r.engine] && !candidates.some((c) => c.engine === r.engine)) candidates.push(r);
    }
    const seen = [];
    for (const r of candidates) {
      let st = { ok: true };
      try { st = (await ports.quota?.check?.(r.engine, { model: r.model, reserve: cfg?.quota })) ?? st; } catch (e) { log(`herdr ${job.id}: quota check for ${r.engine} failed: ${e.message}`); }
      seen.push({ r, st });
      if (st.ok) break;
    }
    const out = seen.filter((x) => !x.st.ok && x.st.kind !== 'reserve').map((x) => x.st.reason);
    const chosen = seen.find((x) => x.st.ok) ?? seen.find((x) => x.st.kind === 'reserve');
    if (!chosen) return { none: seen.map((x) => x.st.reason).join('; '), out };
    return { ...lead(chosen.r.engine, chosen.r.model), why: chosen.r.engine === primary.engine ? null : seen[0].st.reason, wanted: primary.engine, out };
  }

  async function raise(job, kind, data, choices) {
    const id = await ports.card({ job: snapshot(job), kind, data, choices });
    job.card = { id, kind, data, choices, at: iso() };
    event(job, 'card', { kind, card: id });
    save(job);
    return id;
  }

  async function failOrBlock(job, reason) {
    abandonCheck(job);
    job.blocked = { reason };
    to(job, 'blocked', reason);
    await raise(job, 'blocked', { reason, lane: job.lane, backend: 'herdr', whole: true }, ['retry', 'cancel']);
  }

  async function writeHostFile(filePath, content, mode = '0600') {
    const b64 = Buffer.from(String(content), 'utf8').toString('base64');
    const dirPath = filePath.replace(/\/[^/]+$/, '');
    let r = await sh(`mkdir -p ${q(dirPath)} && : > ${q(filePath)} && chmod ${mode} ${q(filePath)}`, 30000);
    if (!r.ok) throw new Error(`preparing ${filePath} failed: ${tail(r.output, 200)}`);
    for (let i = 0; i < b64.length; i += 4000) {
      const chunk = b64.slice(i, i + 4000);
      r = await sh(`printf %s ${q(chunk)} | base64 -d >> ${q(filePath)}`, 30000);
      if (!r.ok) throw new Error(`writing ${filePath} failed: ${tail(r.output, 200)}`);
    }
    await sh(`chmod ${mode} ${q(filePath)}`, 15000);
  }

  async function setupRuntime(job, lead, leadName) {
    const runtimeDir = `${home()}/neon-jobs/_runtime/${job.id}`;
    const targetSession = sessionFor?.(snapshot(job)) ?? (job.projectId ? `project:${job.projectId}` : 'main');
    const isLocalLead = !!job.local || lead.kind === 'opencode';
    let token = null;
    if (keyring?.mintHerdr && gatewayUrl) {
      keyring.revokeJob?.(job.id);
      token = keyring.mintHerdr({
        job: job.id,
        engine: lead.engine || lead.kind,
        cls: isLocalLead ? 'local' : 'cloud',
        session: targetSession,
        projectSession: targetSession.startsWith('project:') ? targetSession : null,
        leadName,
      });
    }
    const spec = buildRuntimeSpec({
      runtimeDir,
      home: home(),
      jobId: job.id,
      jobShort: short(job.id),
      kind: lead.kind,
      gatewayUrl: token ? gatewayUrl : null,
      token,
      localModel,
      localOnly: !!job.local,
      outOfQuota: lead.out ?? [],
    });
    try {
      await sh(`mkdir -p ${q(runtimeDir)} && chmod 700 ${q(runtimeDir)}`, 30000);
      for (const f of spec.files) await writeHostFile(f.path, f.content, f.mode);
      if (spec.codexOverlay) {
        const d = spec.codexOverlay, h = home();
        await sh(`mkdir -p ${q(d)} && chmod 700 ${q(d)} && { [ -e ${q(`${h}/.codex/auth.json`)} ] && ln -sf ${q(`${h}/.codex/auth.json`)} ${q(`${d}/auth.json`)} || true; } && { [ -f ${q(`${h}/.codex/config.toml`)} ] && cat ${q(`${h}/.codex/config.toml`)} ${q(`${d}/neon-mcp.toml`)} > ${q(`${d}/config.toml`)} || cp ${q(`${d}/neon-mcp.toml`)} ${q(`${d}/config.toml`)}; } && chmod 600 ${q(`${d}/config.toml`)}`, 30000);
      }
      return { runtimeDir, ...spec };
    } catch (e) {
      log(`herdr ${job.id}: runtime setup skipped (${e.message})`);
      if (token) keyring?.revokeJob?.(job.id);
      return { runtimeDir: null, env: {}, leadArgs: [], hasGateway: false, hasLocalModel: false };
    }
  }

  async function cleanupRuntime(job) {
    keyring?.revokeJob?.(job.id);
    const dirPath = job.herdr?.runtimeDir;
    if (!dirPath) return;
    job.herdr.runtimeDir = null;
    try { await sh(`rm -rf ${q(dirPath)}`, 30000); } catch (e) { log(`herdr ${job.id}: runtime cleanup ignored: ${e.message}`); }
  }

  async function closeWorkspace(job) {
    const ws = job.herdr?.workspaceId;
    if (ws) {
      try { await herdr.workspaceClose(ws); } catch (e) { log(`herdr ${job.id}: workspaceClose(${ws}) ignored: ${e.message}`); }
      job.herdr.closedAt = iso();
    }
    await cleanupRuntime(job);
  }

  // in the worktree but never part of the work: the folders linked in from the checkout, and the lead's report
  const outside = (job) => [...(Array.isArray(job.worktree.linked) ? job.worktree.linked : []), REPORT_FILE];
  const workSpecs = (job) => ['.', ...outside(job).map((p) => `:!/${p}`)].map(q).join(' ');

  // The repo's own info/exclude keeps the report out of every commit, including the lead's.
  async function hideReport(job) {
    const line = `/${REPORT_FILE}`;
    const r = await sh(`cd ${q(job.worktree.root)} && f=$(git rev-parse --git-path info/exclude) && mkdir -p "$(dirname "$f")" && { grep -qxF ${q(line)} "$f" 2>/dev/null || printf '\\n%s\\n' ${q(line)} >> "$f"; }`);
    if (!r.ok) log(`herdr ${job.id}: could not hide ${REPORT_FILE} from git: ${tail(r.output, 300)}`);
  }

  // -> { report, why }. Throws when the device did not answer, so that is never mistaken for an empty report.
  async function readReport(job) {
    if (!job.worktree?.root) return parseReport('');
    const r = await sh(`cd ${q(job.worktree.root)} && head -c ${REPORT_LIMIT * 4} ${q(REPORT_FILE)} 2>/dev/null || true`);
    if (!r.ok) throw new Error(`reading the builder's report failed: ${tail(r.output, 300)}`);
    return parseReport(stdout(r));
  }

  async function dropReport(job) {
    if (!job.worktree?.root) return;
    const r = await sh(`cd ${q(job.worktree.root)} && rm -f ${q(REPORT_FILE)}`);
    if (!r.ok) throw new Error(`removing the old report failed: ${tail(r.output, 300)}`);
  }

  async function inspectWorktree(job) {
    const root = job.worktree.root;
    const specs = workSpecs(job);
    const st = await sh(`cd ${q(root)} && git status --porcelain -- ${specs}`);
    const dirty = stdout(st).split('\n').filter((l) => l.trim());
    const logRes = await sh(`git -C ${q(root)} log --oneline ${q(job.worktree.base)}..HEAD`);
    const commits = stdout(logRes).split('\n').map((l) => l.trim()).filter(Boolean);
    const diffRes = await sh(`cd ${q(root)} && git diff --numstat --no-renames ${q(job.worktree.base)} -- ${specs}`);
    const files = stdout(diffRes).split('\n').map((l) => l.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)).filter(Boolean)
      .map(([, a, r, path]) => ({ path, added: a === '-' ? 0 : Number(a), removed: r === '-' ? 0 : Number(r) }));
    const untrackedRes = await sh(`cd ${q(root)} && git ls-files --others --exclude-standard -- ${specs}`);
    for (const p of stdout(untrackedRes).split('\n').map((l) => l.trim()).filter(Boolean)) {
      if (!files.some((f) => f.path === p)) files.push({ path: p, added: 0, removed: 0, untracked: true });
    }
    return { files, commits, dirtyCount: dirty.length, hasChanges: files.length > 0 || commits.length > 0 || dirty.length > 0 };
  }

  async function commitPendingInWorktree(job) {
    const root = job.worktree.root;
    const st = await sh(`cd ${q(root)} && git status --porcelain -- ${workSpecs(job)}`);
    if (!stdout(st).trim()) return false;
    const msg = `Neon job ${short(job.id)}: ${head(job.request.text, 100)}`;
    // Stage everything, then take the outside paths back out: `git add` fails when an exclude pathspec names an ignored path.
    const r = await sh(`cd ${q(root)} && git add -A -- . && git reset -q -- ${outside(job).map(q).join(' ')} && ${commitCmd(msg)}`);
    if (!r.ok) throw new Error(`committing pending worktree edits failed: ${tail(r.output, 300)}`);
    return true;
  }

  async function waitForLeadReady(job, paneId, kind) {
    let acceptedTrust = false;
    const deadline = now() + 30000;
    while (now() < deadline) {
      const snap = await herdr.snapshot().catch(() => null);
      const ag = snap?.agents?.find((a) => a.pane_id === paneId) ?? snap?.panes?.find((p) => p.pane_id === paneId);
      const st = ag?.agent_status ?? 'unknown';
      if (st === 'idle' || st === 'done') return;
      if (kind === 'claude' && !acceptedTrust && (st === 'blocked' || st === 'unknown')) {
        const read = await herdr.paneRead(paneId, { lines: 25 }).catch(() => null);
        const txt = read?.text ?? '';
        if (txt.includes('Yes, I trust this folder') && txt.includes('No, exit')) {
          acceptedTrust = true;
          await herdr.paneSendKeys(paneId, ['down', 'enter']).catch(() => {});
        } else if (txt.includes('Yes, I trust this folder')) {
          acceptedTrust = true;
          await herdr.paneSendKeys(paneId, ['enter']).catch(() => {});
        }
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
  }

  async function launchHerdr(job, repo) {
    const wall = ports.isWalled?.('', { ...job, repo }) ?? null;
    if (wall === 'secrets') return finish(job, 'failed', `${repo} is behind the secrets wall.`);
    if (wall === 'student data' && !job.local && !job.privacyAsked && ports.mayReopen?.(repo)) {
      // The repo's path matches the owner's private-data list, so the owner is asked once before the job is moved to local models.
      job.privacyAsked = true; job.repo = repo; job.projectId = job.projectId || (ports.projectOf?.(repo) ?? null);
      to(job, 'awaiting_private_card', `${repo} matches the private-data rules`);
      await raise(job, 'private', { repo, goal: job.request.text }, ['local', 'once', 'always', 'cancel']);
      return;
    }
    if (wall === 'student data' && !job.local) {
      job.local = true;
      event(job, 'local', { why: `${repo} matches your private-data list` });
      tell(job, { type: 'went-local', repo });
    }
    job.repo = repo;
    job.projectId = job.projectId || (ports.projectOf?.(repo) ?? null);
    job.plan = { goal: job.request.text, repo, ship: { profile: basename(repo) }, final_checks: [], version: 1 };
    to(job, 'starting', `creating worktree and Herdr workspace for ${repo}`);

    if (!job.worktree) job.worktree = await ports.worktree.create(snapshot(job));
    await hideReport(job);
    await dropReport(job); // nothing left from the base branch or an earlier lead may speak for this one
    job.report = null;
    job.unfinished = null;
    abandonCheck(job);
    job.review = null;
    const lead = await pickLead(job);
    if (lead.none) return failOrBlock(job, `Every engine that could lead this build is out of quota (${lead.none}). Retry after a reset.`);
    const label = `job-${short(job.id)}`;
    const leadName = `lead-${short(job.id).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 12)}`;
    const rt = await setupRuntime(job, lead, leadName);
    const created = await herdr.workspaceCreate({ cwd: job.worktree.root, label, ...(Object.keys(rt.env).length ? { env: rt.env } : {}), focus: false });
    const workspaceId = created.workspace.workspace_id;
    const paneId = created.root_pane.pane_id;
    job.herdr = {
      workspaceId,
      label,
      leadPaneId: paneId,
      leadName,
      leadKind: lead.kind,
      runtimeDir: rt.runtimeDir,
      hasGateway: !!rt.hasGateway,
      hasLocalModel: !!rt.hasLocalModel,
      delegation: { localWorkers: [], cloudWorkers: [], usedLocal: lead.kind === 'opencode' },
      panes: [{ paneId, name: leadName, agent: lead.kind, status: 'starting', title: label }],
      sawWorking: false,
      idlePolls: 0,
      lastCompletionSeq: null,
      blockedSeq: null,
    };
    job.pendingAsk = null;
    save(job);

    await herdr.agentStart({ name: leadName, kind: lead.kind, paneId, args: [...lead.args, ...rt.leadArgs], timeoutMs: 60000 });
    await waitForLeadReady(job, paneId, lead.kind);
    await herdr.agentPrompt(leadName, leadPrompt(job, {
      out: lead.out,
      cfg: store?.get?.()?.config ?? null,
      hasGateway: !!rt.hasGateway,
      hasLocalModel: !!rt.hasLocalModel,
      leadKind: lead.kind,
    }));
    if (lead.why) { event(job, 'lead-switched', { from: lead.wanted, to: lead.engine, why: lead.why }); tell(job, { type: 'lead-switched', from: ENGINES[lead.wanted]?.label ?? lead.wanted, to: ENGINES[lead.engine]?.label ?? lead.engine, why: lead.why }); }
    job.herdr.promptedAt = iso();
    to(job, 'working', `Herdr lead (${lead.kind}) started in ${job.worktree.root}`);
    ensurePoller();
  }

  // The lead has stopped. Without a usable report it is asked once, by code, to carry on or to write one; after that the
  // person gets the card, which says the job is not finished.
  async function leadStopped(job) {
    const read = await readReport(job).catch(() => null); // unread: presentShipCard tries again and says so
    if (read && !read.report && !job.herdr.nudgedAt && job.herdr.leadName) {
      try {
        await hideReport(job);
        await herdr.agentPrompt(job.herdr.leadName, nudgePrompt(job, read.why));
        job.herdr.nudgedAt = job.herdr.askedAt = iso();
        job.herdr.sawWorking = false;
        job.herdr.idlePolls = 0;
        event(job, 'report-asked', { why: read.why });
        save(job);
        return;
      } catch (e) { log(`herdr ${job.id}: asking for the report failed: ${e.message}`); }
    }
    return presentShipCard(job, { read });
  }

  // The work moved on (or the job ended) while its report was being checked: that run's answer is no longer wanted.
  function abandonCheck(job) {
    checks.get(job.id)?.ac.abort();
    checks.delete(job.id);
    job.checking = null;
  }

  const treeKey = async (job, report) => reviewKey(await snapshotTree({ sh, root: job.worktree.root, outside: outside(job) }), report);

  // -> the second check that goes with this report (null when there is nothing to check), or undefined when one has to run first.
  // A check holds for exactly the work and report it saw. checked: one has just answered, so none is started again from here.
  async function reviewFor(job, report, { checked, manual }) {
    if (!ports.reviewReport || !claimsDone(report)) return null; // nothing is claimed done, so there is nothing to dispute
    if (checked && !job.review.key) return job.review; // it failed before it saw the work
    let key;
    try { key = await treeKey(job, report); }
    catch (e) { return checked ? { ...job.review, stale: true } : { status: 'not_checked', why: head(redact(e.message), 500), key: null }; }
    if (job.review?.key === key && (checked || !(manual && job.review.status === 'not_checked'))) return job.review; // asking by hand tries a failed one again
    return checked ? { ...job.review, stale: true } : undefined;
  }

  // A second model reads the changes against the report (herdr-review.mjs). That can take minutes, so it runs outside the job's
  // queue: the job stays "working" with no card, and the answer comes back through the queue, which then shows the card.
  function startCheck(job, report, opts) {
    if (job.card) {
      const old = job.card.id;
      job.card = null;
      tell(job, { type: 'card-retired', card: old, why: 'Checking the report first.' });
    }
    job.blocked = null;
    job.review = null;
    job.checking = { at: iso(), ...opts };
    const run = { ac: new AbortController() };
    checks.set(job.id, run);
    to(job, 'working', 'checking the report against the changes');
    tell(job, { type: 'report-checking' }); // a check can take minutes: say why no card is up yet
    const shot = snapshot(job);
    run.done = (async () => {
      let result, key = null;
      try {
        const changes = await readChanges({ sh, root: shot.worktree.root, repo: shot.repo, base: shot.worktree.base, outside: outside(shot) });
        key = reviewKey(changes.tree, report);
        result = { ...(await ports.reviewReport({ job: shot, report, changes, signal: run.ac.signal })), key };
      } catch (e) { result = { status: 'not_checked', why: head(redact(String(e?.message ?? e)), 500), key }; }
      await enqueue(job.id, async () => {
        if (checks.get(job.id) !== run) return; // abandoned
        checks.delete(job.id);
        const { at, ...asked } = job.checking;
        job.checking = null;
        job.review = result;
        event(job, 'report-checked', { status: result.status, by: result.by?.engine, unsupported: result.unsupported?.length, missing: result.missing?.length, why: result.why });
        await presentShipCard(job, { ...asked, checked: true });
      });
    })().catch((e) => log(`herdr ${job.id}: report check failed: ${e.stack ?? e}`));
    ensurePoller();
  }

  async function presentShipCard(job, { note = '', manual = false, read = null, closed = false, checked = false } = {}) {
    if (job.state === 'awaiting_ship_card' && job.card) return;
    if (checks.has(job.id)) { // the card comes when the check answers; keep what this call knew
      job.checking = { ...job.checking, ...(note ? { note } : {}), manual: job.checking.manual || manual, closed: job.checking.closed || closed };
      save(job);
      return;
    }
    const wt = await inspectWorktree(job);
    let got = read;
    if (!got) {
      try { got = await readReport(job); }
      catch (e) { got = { report: null }; note = [note, e.message].filter(Boolean).join(' '); } // not confirmed, so not finished
    }
    const { report } = got;
    const review = await reviewFor(job, report, { checked, manual });
    job.report = report;
    if (review === undefined) { job.unfinished = unfinishedOf(report); return startCheck(job, report, { note, manual, closed }); }
    job.review = review;
    job.unfinished = unfinishedOf(report, review);
    let screen = ''; // the terminal is shown only when the lead gave no account of its own
    if (!report && !job.local && !closed && job.herdr?.leadPaneId) {
      try {
        const out = await herdr.paneRead(job.herdr.leadPaneId, { lines: 60 });
        screen = cleanLines(redact(out?.text ?? ''), 6);
      } catch {}
    }
    job.herdr.lastDiff = wt;
    const why = manual ? 'ready for review (requested)'
      : !job.unfinished ? 'Herdr lead finished'
        : !job.unfinished.reported ? 'Herdr lead stopped without a report'
          : job.unfinished.disputed || job.unfinished.missing ? 'the report check found parts not done' : 'Herdr lead stopped with parts not done';
    to(job, 'awaiting_ship_card', why);
    const shipText = ports.shipDescribe?.(snapshot(job)) ?? null;
    const canFinish = !!job.unfinished && !closed && !job.herdr.closedAt && !!job.herdr.leadName && !!job.herdr.workspaceId;
    await raise(job, 'ship', {
      backend: 'herdr',
      repo: job.repo,
      branch: job.worktree?.branch,
      files: wt.files,
      commits: wt.commits,
      dirtyCount: wt.dirtyCount,
      hasChanges: wt.hasChanges,
      report,
      review,
      unfinished: job.unfinished,
      note,
      screen: screen ? tail(screen, 600) : '',
      ship: job.plan?.ship ?? { profile: basename(job.repo ?? '') },
      shipText,
    }, [...(canFinish ? ['finish'] : []), ...(wt.hasChanges ? ['ship', 'skip_ship'] : []), 'cancel']);
  }

  async function shipJob(job) {
    to(job, 'shipping', 'approved');
    job.op = { name: 'ship' };
    save(job);
    let r;
    try {
      if (job.worktree) { // read again: this is what the outcome and the project's checklist go by
        const { report } = await readReport(job);
        job.report = report;
        if (job.review?.key) {
          const same = await treeKey(job, report).then((key) => key === job.review.key, () => false);
          if (!same) job.review = { ...job.review, stale: true }; // what it disputed still counts
        } else if (!job.review && ports.reviewReport && claimsDone(report)) job.review = { status: 'not_checked', why: 'the report changed after the card was shown', key: null };
        job.unfinished = unfinishedOf(report, job.review);
      }
      await commitPendingInWorktree(job);
      await closeWorkspace(job);
      r = await ports.ship({ job: snapshot(job) });
    } catch (e) {
      job.op = null;
      return failOrBlock(job, `Shipping stopped before anything changed: ${e.message}`);
    }
    job.landed = !!r.landed; // the work reached the checkout's branch (the project's checklist ticks its task only then)
    if (r.swap) {
      job.op = { name: 'neon-swap', swap: r.swap, text: r.text };
      event(job, 'neon-restart', { image: r.swap.image, rollback: r.swap.rollback });
      save(job);
      try { await ports.restartNeon(r.swap); }
      catch (e) { job.op = null; return finish(job, 'failed', `Shipping stopped: ${r.text}; restarting Neon failed (${e.message}).`); }
      return;
    }
    job.op = null;
    save(job);
    return r.ok ? finish(job, 'done', r.text ?? 'Shipped.') : finish(job, 'failed', `Shipping failed: ${r.text ?? 'no details'}`);
  }

  async function finish(job, state, text) {
    abandonCheck(job);
    await cleanupRuntime(job);
    job.op = null;
    job.card = null;
    job.blocked = null;
    job.pendingAsk = null;
    job.outcome = { status: state, text: state === 'done' ? `${unfinishedPrefix(job.unfinished)}${text}${checkSuffix(job.review)}` : text, at: iso() };
    to(job, state, job.outcome.text);
    try { await ports.report?.(snapshot(job)); } catch (e) { log(`herdr ${job.id}: report failed: ${e.message}`); }
    maybeStopPoller();
  }

  const needsPoll = () => [...jobs.values()].some((j) => j.herdr?.workspaceId && ['working', 'blocked', 'awaiting_approval_card', 'awaiting_ship_card'].includes(j.state));
  function ensurePoller() {
    if (pollTimer || !pollMs) return;
    pollTimer = setInterval(() => { pollOnce().catch((e) => log(`herdr poll: ${e.message}`)); }, pollMs);
    pollTimer.unref?.();
  }
  function maybeStopPoller() {
    if (pollTimer && !needsPoll()) { clearInterval(pollTimer); pollTimer = null; }
  }

  async function pollOnce() {
    if (polling || !needsPoll()) { maybeStopPoller(); return; }
    polling = true;
    try {
      const snap = await herdr.snapshot();
      const wsById = new Map((snap.workspaces ?? []).map((w) => [w.workspace_id, w]));
      const panesByWs = new Map();
      for (const p of snap.panes ?? []) {
        const list = panesByWs.get(p.workspace_id) ?? [];
        list.push(p);
        panesByWs.set(p.workspace_id, list);
      }
      const agentByPane = new Map((snap.agents ?? []).map((a) => [a.pane_id, a]));

      for (const job of [...jobs.values()]) {
        if (!job.herdr?.workspaceId || !['working', 'blocked', 'awaiting_approval_card', 'awaiting_ship_card'].includes(job.state)) continue;
        await enqueue(job.id, async () => {
          if (!['working', 'blocked', 'awaiting_approval_card', 'awaiting_ship_card'].includes(job.state)) return;
          const ws = wsById.get(job.herdr.workspaceId);
          if (job.checking && !ws) { // the card the check leads to says so
            job.herdr.panes = [];
            Object.assign(job.checking, { closed: true, note: 'Herdr workspace was closed; changes remain on the job branch.' });
            return;
          }
          if (!ws) {
            if (job.state === 'awaiting_ship_card') { job.herdr.panes = []; return; }
            const wt = job.worktree ? await inspectWorktree(job).catch(() => ({ hasChanges: false })) : { hasChanges: false };
            if (wt.hasChanges) return presentShipCard(job, { note: 'Herdr workspace was closed; changes remain on the job branch.', closed: true });
            return finish(job, 'cancelled', 'Herdr workspace was closed with no changes.');
          }
          const rawPanes = panesByWs.get(ws.workspace_id) ?? [];
          const panes = rawPanes.map((p) => {
            const ag = agentByPane.get(p.pane_id);
            return {
              paneId: p.pane_id,
              name: ag?.name ?? p.label ?? null,
              agent: ag?.display_agent ?? ag?.agent ?? p.display_agent ?? p.agent ?? 'shell',
              status: ag?.agent_status ?? p.agent_status ?? 'unknown',
              title: p.terminal_title_stripped || p.title || p.label || null,
              completionSeq: ag?.completion_seq ?? null,
              stateChangeSeq: ag?.state_change_seq ?? 0,
            };
          });
          job.herdr.panes = panes;
          job.herdr.lastPollAt = iso();
          // Record any delegated sibling panes so the owner can see whether local Strata pulled its weight.
          const del = job.herdr.delegation ?? (job.herdr.delegation = { localWorkers: [], cloudWorkers: [], usedLocal: job.herdr.leadKind === 'opencode' });
          for (const p of panes) {
            if (p.paneId === job.herdr.leadPaneId || (p.name && p.name === job.herdr.leadName)) continue;
            const kind = String(p.agent ?? '').toLowerCase();
            if (!kind || kind === 'shell') continue;
            const label = p.name || `${kind}:${p.paneId}`;
            if (kind.includes('opencode') || /^strata-/i.test(String(p.name ?? ''))) {
              if (!del.localWorkers.includes(label)) del.localWorkers.push(label);
              del.usedLocal = true;
            } else if (!del.cloudWorkers.includes(label)) {
              del.cloudWorkers.push(label);
            }
          }

          if (job.state === 'awaiting_approval_card' || job.pendingAsk) {
            // Waiting for the owner's decision on a Neon approval card: never mistake the paused lead for finished.
            job.herdr.idlePolls = 0;
            return;
          }

          const blocked = panes.find((p) => p.status === 'blocked');
          const working = panes.some((p) => p.status === 'working');
          const lead = panes.find((p) => p.paneId === job.herdr.leadPaneId || p.name === job.herdr.leadName) ?? panes[0];

          if (working) {
            job.herdr.sawWorking = true;
            job.herdr.idlePolls = 0;
          }

          if (job.checking) {
            if (job.checking.manual || !(blocked || working)) return; // nothing to decide until the check answers
            event(job, 'report-check-dropped', { why: blocked ? 'a pane is waiting for input' : 'a pane is working again' });
            abandonCheck(job);
            save(job);
          }

          if (blocked) {
            const seqKey = `${blocked.paneId}:${blocked.stateChangeSeq}`;
            if (job.state !== 'blocked' || job.herdr.blockedSeq !== seqKey) {
              job.herdr.blockedSeq = seqKey;
              let snippet = '';
              if (!job.local) {
                try { snippet = cleanLines(redact((await herdr.paneRead(blocked.paneId, { lines: 30 }))?.text ?? ''), 8); } catch {}
              }
              job.blocked = { reason: `${blocked.agent} (${blocked.name ?? blocked.paneId}) is waiting for input in Herdr`, paneId: blocked.paneId, snippet };
              if (job.state === 'awaiting_ship_card' && job.card) {
                const oldCard = job.card.id;
                job.card = null;
                tell(job, { type: 'card-retired', card: oldCard, why: 'Agent is waiting in Herdr.' });
              }
              to(job, 'blocked', job.blocked.reason);
              tell(job, { type: 'herdr-blocked', pane: blocked, snippet });
            }
            return;
          }

          if (job.state === 'blocked') {
            job.blocked = null;
            job.herdr.blockedSeq = null;
            to(job, 'working', 'Herdr pane unblocked');
            return;
          }

          if (job.state === 'working' && lead) {
            const stopped = lead.status === 'done' || lead.status === 'idle';
            const newCompletion = lead.completionSeq != null && lead.completionSeq !== job.herdr.lastCompletionSeq;
            const reacted = job.herdr.sawWorking || (lead.status === 'done' && newCompletion);
            // a lost or instantly refused message must not leave the job "working" for good
            const quiet = !reacted && now() - Date.parse(job.herdr.askedAt ?? job.herdr.promptedAt ?? job.createdAt) >= quietMs;
            if (stopped && !working && (reacted || quiet)) {
              job.herdr.idlePolls = (job.herdr.idlePolls ?? 0) + 1;
              if ((lead.status === 'done' && newCompletion) || job.herdr.idlePolls >= idleSettlePolls) {
                job.herdr.lastCompletionSeq = lead.completionSeq ?? job.herdr.lastCompletionSeq;
                job.herdr.idlePolls = 0;
                return leadStopped(job);
              }
            } else {
              job.herdr.idlePolls = 0;
            }
          }
        });
      }
    } finally {
      polling = false;
      maybeStopPoller();
    }
  }

  // Watch Neon's approval cards (asks.mjs): when a Herdr lead triggers a Neon approval card (e.g. railway_api mutation),
  // pause idle-completion detection until the owner answers and deliverApproval() sends the result back to the lead pane.
  const unwatchAsks = asks?.watch?.({
    raised(h) {
      if (!h?.herdrJob || !jobs.has(h.herdrJob)) return;
      enqueue(h.herdrJob, async () => {
        const job = jobs.get(h.herdrJob);
        if (!job || HERDR_FINAL.includes(job.state)) return;
        job.pendingAsk = { askId: h.askId, kind: h.kind, at: iso() };
        if (job.herdr) job.herdr.idlePolls = 0;
        to(job, 'awaiting_approval_card', `waiting on Neon ${h.kind} card (${h.askId})`);
      }).catch((e) => log(`herdr ${h.herdrJob}: ask raised handler failed: ${e.message}`));
    },
  }) ?? null;

  async function deliverApproval(jobId, { askId = null, outcome = 'answered', text = '' } = {}) {
    if (!jobs.has(jobId)) return false;
    return enqueue(jobId, async () => {
      const job = jobs.get(jobId);
      if (!job || HERDR_FINAL.includes(job.state) || !job.herdr?.leadName) return false;
      const target = job.herdr.leadName;
      const msg = String(text ?? '').trim() || `[Neon approval card ${askId ?? ''} settled: ${outcome}. Continue.]`;
      job.pendingAsk = null;
      job.blocked = null;
      if (job.herdr) {
        job.herdr.sawWorking = false;
        job.herdr.idlePolls = 0;
        job.herdr.blockedSeq = null;
        job.herdr.askedAt = iso();
      }
      await herdr.agentPrompt(target, msg);
      event(job, 'approval-delivered', { askId, outcome, target });
      to(job, 'working', `Neon approval card ${outcome}; resumed Herdr lead`);
      ensurePoller();
      return true;
    });
  }

  for (const id of existsSync(dir) ? readdirSync(dir) : []) {
    const f = `${dir}/${id}/state.json`;
    if (!existsSync(f)) continue;
    try {
      const job = JSON.parse(readFileSync(f, 'utf8'));
      if (job.backend === 'herdr') jobs.set(job.id, job);
    } catch (e) { log(`herdr: could not read ${f}: ${e.message}`); }
  }

  function statusOf(job) {
    const panes = job.herdr?.panes ?? [];
    const blockedPane = panes.find((p) => p.status === 'blocked') ?? null;
    const activeCount = panes.filter((p) => p.status === 'working').length;
    return {
      id: job.id,
      lane: job.lane,
      backend: 'herdr',
      projectId: job.projectId ?? null,
      state: job.state,
      local: !!job.local,
      title: head(job.plan?.goal ?? job.request?.text, 160),
      repo: job.repo ?? null,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      run: ['working', 'starting', 'blocked', 'awaiting_approval_card'].includes(job.state)
        ? { purpose: 'herdr', role: 'Lead', engine: job.herdr?.leadKind ?? 'herdr', local: !!job.local || job.herdr?.leadKind === 'opencode', model: null, startedAt: job.herdr?.promptedAt ?? job.createdAt, calls: panes.length, lastTool: job.state === 'awaiting_approval_card' ? 'waiting for Neon approval' : job.checking ? 'checking the report' : blockedPane ? `${blockedPane.agent} blocked` : activeCount ? `${activeCount} working` : 'idle', lastAt: job.herdr?.lastPollAt ?? job.updatedAt }
        : null,
      herdr: job.herdr ? { workspaceId: job.herdr.workspaceId, label: job.herdr.label, leadKind: job.herdr.leadKind, hasGateway: !!job.herdr.hasGateway, delegation: job.herdr.delegation ?? null, panes } : null,
      steps: { done: 0, total: 0, current: null },
      planTries: 0,
      op: job.op?.name ?? null,
      card: job.card ? { kind: job.card.kind } : null,
      blocked: job.blocked?.reason ?? null,
      outcome: job.outcome ?? null,
      unfinished: !!job.unfinished && ['awaiting_ship_card', 'shipping', 'done'].includes(job.state),
      checking: !!job.checking && job.state === 'working',
      plan: null,
      canCancel: !HERDR_FINAL.includes(job.state),
    };
  }

  // said: the person's own words in this message; the report check holds the builder to those too.
  async function doSteer(job, { text = '', pane = null, keys = null } = {}, said = text) {
    if (HERDR_FINAL.includes(job.state)) throw toModel(`Job ${short(job.id)} has already ended (${job.state}).`);
    const target = pane || job.blocked?.paneId || job.herdr?.leadName || job.herdr?.leadPaneId;
    if (!target) throw toModel(`Job ${short(job.id)} has no Herdr pane yet.`);

    if (Array.isArray(keys) && keys.length) {
      abandonCheck(job); // anything sent to the builder may change the work, so a check running on it is dropped
      await herdr.paneSendKeys(pane || job.blocked?.paneId || job.herdr.leadPaneId, keys);
      event(job, 'steer-keys', { target, keys });
    } else {
      const msg = String(text ?? '').trim();
      if (!msg) throw toModel('Provide text or keys to send to Herdr.');
      abandonCheck(job);
      await dropReport(job); // an earlier report must not speak for what is asked now
      job.report = null;
      job.unfinished = null;
      job.review = null;
      if (job.herdr) job.herdr.nudgedAt = null;
      const isBlocked = (job.herdr?.panes ?? []).some((p) => (p.paneId === target || p.name === target) && p.status === 'blocked');
      if (isBlocked) {
        const pid = (job.herdr?.panes ?? []).find((p) => p.paneId === target || p.name === target)?.paneId ?? job.herdr.leadPaneId;
        await herdr.paneSendText(pid, msg);
        await herdr.paneSendKeys(pid, ['enter']);
      } else {
        await herdr.agentPrompt(target, msg);
      }
      event(job, 'steer', { target, text: head(msg, 300) });
      const words = String(said ?? '').trim();
      if (words) job.followUps = [...(job.followUps ?? []), words.slice(0, 4000)].slice(-20);
    }
    if (job.card) {
      const oldCard = job.card.id;
      job.card = null;
      tell(job, { type: 'card-retired', card: oldCard, why: 'Sent follow-up to Herdr.' });
    }
    job.blocked = null;
    if (job.herdr) { job.herdr.sawWorking = false; job.herdr.idlePolls = 0; job.herdr.blockedSeq = null; job.herdr.askedAt = iso(); }
    to(job, 'working', 'steered from chat');
    ensurePoller();
    return { state: job.state, target };
  }

  async function settled(id) { let t; do { t = tails.get(id); await t; await new Promise((r) => setImmediate(r)); } while (t !== tails.get(id)); }

  return {
    owns: (jobId) => jobs.has(jobId),
    async start({ lane = 'job', request, local = false, projectId = null }) {
      const job = {
        id: newId('job'),
        backend: 'herdr',
        lane: lane === 'fix' ? 'fix' : 'job',
        state: 'new',
        createdAt: iso(),
        local: !!local,
        projectId: projectId ?? null,
        request: {
          text: String(request?.text ?? ''),
          from: request?.from ?? 'owner',
          ...(request?.repo ? { repo: String(request.repo) } : {}),
          ...(request?.brief ? { brief: request.brief } : {}),
          ...(request?.task ? { task: String(request.task).slice(0, 500) } : {}), // the checklist line this build is for
        },
        repo: null,
        plan: null,
        steps: [],
        worktree: null,
        herdr: null,
        card: null,
        blocked: null,
        op: null,
        outcome: null,
        report: null, // the lead's own account of what it did (herdr-report.mjs)
        unfinished: null,
        followUps: [], // what the person asked after the request
        review: null, // a second model's check of the report (herdr-review.mjs)
        checking: null, // set while that check runs
      };
      jobs.set(job.id, job);
      event(job, 'created', { lane: job.lane });
      save(job);

      await enqueue(job.id, async () => {
        const res = await resolveRepo(job.request);
        if (res.repo) return launchHerdr(job, res.repo);
        to(job, 'awaiting_repo_card', res.error ? `repo check failed: ${res.error}` : 'repo not specified');
        const top = (res.candidates ?? []).slice(0, 6);
        await raise(job, 'repo', {
          goal: job.request.text,
          error: res.error ?? null,
          repos: top,
        }, [...top.map((r) => r.path), 'cancel']);
      });
      return job.id;
    },

    async answer(jobId, cardId, choice, { note = '' } = {}) {
      return enqueue(jobId, async () => {
        const job = jobs.get(jobId);
        if (!job || !job.card || job.card.id !== cardId) throw toModel('That card is no longer current.');
        const kind = job.card.kind;
        job.card = null;
        event(job, 'answer', { kind, choice, note: note ? tail(note, 500) : undefined });
        save(job);

        if (kind === 'private') {
          if (choice === 'cancel') return finish(job, 'cancelled', 'Cancelled before starting.');
          if (choice === 'always') ports.reopen(job.repo);
          if (choice === 'once' || choice === 'always') { job.notPrivate = true; event(job, 'not-private', { repo: job.repo, always: choice === 'always' }); }
          return launchHerdr(job, job.repo); // 'local': still behind the wall and already asked, so it goes local
        }

        if (kind === 'repo') {
          if (choice === 'cancel') return finish(job, 'cancelled', 'Cancelled before starting.');
          const picked = String(choice === 'custom' ? note : choice).trim().replace(/^~\//, `${home()}/`).replace(/\/+$/, '');
          const bad = await ports.checkRepo?.(picked);
          if (bad) {
            const cands = (await discoverRepos()).slice(0, 6);
            await raise(job, 'repo', { goal: job.request.text, error: bad, repos: cands }, [...cands.map((r) => r.path), 'cancel']);
            return;
          }
          return launchHerdr(job, picked);
        }

        if (kind === 'ship') {
          if (choice === 'cancel') {
            await closeWorkspace(job);
            if (job.worktree) await ports.worktree.discard(snapshot(job));
            return finish(job, 'cancelled', 'Discarded; Herdr workspace closed and worktree removed.');
          }
          if (choice === 'change') {
            const msg = String(note ?? '').trim();
            if (!msg) throw toModel('Say what should change.');
            await doSteer(job, { text: msg });
            return;
          }
          if (choice === 'finish') {
            const said = String(note ?? '').trim();
            await doSteer(job, { text: finishPrompt(job, said) }, said);
            return;
          }
          job.landOnly = choice === 'skip_ship';
          return shipJob(job);
        }

        if (kind === 'blocked') {
          if (choice === 'cancel') {
            await closeWorkspace(job);
            if (job.worktree) await ports.worktree.discard(snapshot(job));
            return finish(job, 'cancelled', `Cancelled while blocked: ${job.blocked?.reason ?? ''}`);
          }
          if (note && job.herdr?.leadPaneId) {
            await doSteer(job, { text: note, pane: job.blocked?.paneId });
            return;
          }
          if (job.repo && !job.herdr?.workspaceId) return launchHerdr(job, job.repo);
          if (job.state === 'blocked' && job.worktree) return presentShipCard(job, { manual: true });
        }
      });
    },

    async resendCard(jobId) {
      return enqueue(jobId, async () => {
        const job = jobs.get(jobId);
        if (!job || !job.card) throw toModel(`Job ${short(jobId)} has no open card.`);
        const c = job.card;
        job.card = null;
        tell(job, { type: 'card-retired', card: c.id, why: 'Re-sent below.' });
        await raise(job, c.kind, c.data ?? {}, c.choices);
        return { kind: c.kind };
      });
    },

    async readPane(jobId, { pane = null, lines = 100 } = {}) {
      const job = jobs.get(jobId);
      if (!job) throw toModel(`There is no job ${short(jobId)}.`);
      const target = pane || job.blocked?.paneId || job.herdr?.leadPaneId;
      if (!target) throw toModel(`Job ${short(jobId)} has no active Herdr pane.`);
      const read = await herdr.paneRead(target, { lines: Math.max(10, Math.min(400, Number(lines) || 100)) });
      return { paneId: read.pane_id, text: redact(read.text ?? ''), truncated: !!read.truncated, panes: job.herdr?.panes ?? [] };
    },

    async steer(jobId, opts = {}) {
      return enqueue(jobId, async () => {
        const job = jobs.get(jobId);
        if (!job) throw toModel(`There is no job ${short(jobId)}.`);
        return doSteer(job, opts);
      });
    },

    async markReady(jobId) {
      return enqueue(jobId, async () => {
        const job = jobs.get(jobId);
        if (!job) throw toModel(`There is no job ${short(jobId)}.`);
        if (HERDR_FINAL.includes(job.state)) throw toModel(`Job ${short(jobId)} has already ended (${job.state}).`);
        if (!job.worktree) throw toModel(`Job ${short(jobId)} has no worktree yet.`);
        await presentShipCard(job, { manual: true });
        return { state: job.state, ...(job.checking ? { checking: true } : {}) }; // checking: the card follows the report check
      });
    },

    async focusWorkspace(jobId) {
      const job = jobs.get(jobId);
      if (!job?.herdr?.workspaceId) throw toModel(`Job ${short(jobId)} has no active Herdr workspace.`);
      await herdr.workspaceFocus(job.herdr.workspaceId);
      return { ok: true, workspaceId: job.herdr.workspaceId, projectId: job.projectId ?? null };
    },

    async cancel(jobId, why = 'Cancelled.') {
      return enqueue(jobId, async () => {
        const job = jobs.get(jobId);
        if (!job || HERDR_FINAL.includes(job.state)) return;
        abandonCheck(job);
        await closeWorkspace(job);
        if (job.worktree) await ports.worktree.discard(snapshot(job));
        return finish(job, 'cancelled', why);
      });
    },

    async resumeAll() {
      for (const job of jobs.values()) {
        if (HERDR_FINAL.includes(job.state)) continue;
        await enqueue(job.id, async () => {
          event(job, 'resumed', {});
          if (job.op?.name === 'neon-swap') {
            const { swap, text } = job.op;
            const v = await ports.verifyNeon(swap);
            job.op = null;
            return v.ok ? finish(job, 'done', `Shipped: ${text}; Neon restarted on the new image and is running.`) : finish(job, 'failed', `Shipping failed: ${text}; ${v.text}.`);
          }
          if (job.op?.name === 'ship' || job.state === 'shipping') {
            return failOrBlock(job, 'Neon restarted while shipping. Check the target before retrying.');
          }
          if (job.checking) { // that run ended with the old process; the poller finds the stopped lead and checks again
            job.checking = null;
            if (!job.herdr?.workspaceId) return failOrBlock(job, 'Neon restarted while the report was being checked.');
            Object.assign(job.herdr, { sawWorking: true, idlePolls: 0 });
            save(job);
          }
          if (job.card) {
            const c = job.card;
            job.card = null;
            tell(job, { type: 'card-retired', card: c.id });
            return raise(job, c.kind, c.data ?? {}, c.choices);
          }
          if (job.state === 'awaiting_approval_card') {
            const open = job.pendingAsk?.askId && asks?.peek?.(job.pendingAsk.askId)?.status === 'open';
            if (!open) {
              job.pendingAsk = null;
              to(job, 'working', 'Neon restarted after approval card settled');
            }
          }
          if (job.herdr?.workspaceId && ['working', 'blocked', 'awaiting_approval_card'].includes(job.state)) ensurePoller();
        });
      }
      if (needsPoll()) ensurePoller();
    },

    deliverApproval,
    pollOnce,
    stopPoller: () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } unwatchAsks?.(); },
    get: (id) => (jobs.has(id) ? snapshot(jobs.get(id)) : null),
    list: () => [...jobs.values()].map(snapshot),
    status: ({ endedWithinMs = 15 * 60000 } = {}) => [...jobs.values()]
      .filter((j) => j.state !== 'new' && (!HERDR_FINAL.includes(j.state) || now() - Date.parse(j.outcome?.at ?? j.updatedAt ?? 0) < endedWithinMs))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(statusOf),
    events: (id) => { const f = `${dir}/${id}/events.jsonl`; return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; },
    settled, // the job's queue is empty; a report check may still be running
    async checked(id) { do { await checks.get(id)?.done; await settled(id); } while (checks.has(id)); }, // also past any report check
  };
}

// Unified pipeline controller: /job, /fix, hand_off, and builds from /brainstorm run on Herdr;
// /brainstorm threads and any legacy (non-Herdr) jobs stay on the existing pipelineRunner.
export function createHybridPipelineControl({ herdr, legacy }) {
  const byId = (id) => (herdr.owns(id) ? herdr : legacy);
  return {
    herdr,
    legacy,
    async start(opts = {}) {
      const lane = opts.lane ?? 'job';
      if (lane === 'brainstorm' || opts.plan) return legacy.start(opts);
      return herdr.start(opts);
    },
    async answer(jobId, cardId, choice, opts = {}) {
      if (herdr.owns(jobId)) return herdr.answer(jobId, cardId, choice, opts);
      const job = legacy.get(jobId);
      if (job?.lane === 'brainstorm' && job.state === 'awaiting_build_card' && (choice === 'build' || choice === 'job')) {
        const brief = job.brief;
        await legacy.endBrainstorm(jobId, 'Moved to Herdr.');
        await herdr.start({
          lane: choice === 'build' ? 'fix' : 'job',
          request: { text: brief?.goal ?? job.request?.text ?? '', brief, from: job.request?.from ?? 'owner' },
          local: !!job.local,
        });
        return;
      }
      return legacy.answer(jobId, cardId, choice, opts);
    },
    replan: (jobId, opts = {}) => (herdr.owns(jobId) ? herdr.steer(jobId, { text: opts.note ?? '' }) : legacy.replan(jobId, opts)),
    restart: async (jobId, opts = {}) => {
      if (!herdr.owns(jobId)) return legacy.restart(jobId, opts);
      const old = herdr.get(jobId);
      if (!old) throw Object.assign(new Error(`There is no job ${short(jobId)}.`), { toModel: true });
      const text = opts.note ? `${old.request.text}\n\nNote for retry: ${opts.note}` : old.request.text;
      return herdr.start({ lane: old.lane, request: { ...old.request, text, ...(old.repo ? { repo: old.repo } : {}) }, local: !!old.local, projectId: old.projectId ?? null });
    },
    resendCard: (jobId, opts) => byId(jobId).resendCard(jobId, opts),
    retry: (jobId, opts) => (herdr.owns(jobId) ? herdr.steer(jobId, { text: opts?.note ?? 'continue' }) : legacy.retry(jobId, opts)),
    quotas: (...a) => legacy.quotas?.(...a),
    readPane: (jobId, opts) => herdr.readPane(jobId, opts),
    steer: (jobId, opts) => herdr.steer(jobId, opts),
    deliverApproval: (jobId, opts) => (herdr.owns(jobId) ? herdr.deliverApproval(jobId, opts) : false),
    markReady: (jobId) => herdr.markReady(jobId),
    focusWorkspace: (jobId) => herdr.focusWorkspace(jobId),
    cancel: (jobId, why) => byId(jobId).cancel(jobId, why),
    get: (jobId) => byId(jobId).get(jobId),
    events: (jobId) => byId(jobId).events(jobId),
    settled: (jobId) => byId(jobId).settled(jobId),
    list: () => [...herdr.list(), ...legacy.list()],
    status: (opts) => [...herdr.status(opts), ...legacy.status(opts)].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    resumeAll: () => Promise.all([herdr.resumeAll(), legacy.resumeAll()]),
    tick: () => legacy.tick(),
    activity: (...a) => legacy.activity(...a),
    submit: (...a) => legacy.submit(...a),
    thinkerKey: (...a) => legacy.thinkerKey(...a),
    thinkTurn: (...a) => legacy.thinkTurn(...a),
    thinkEnded: (...a) => legacy.thinkEnded(...a),
    consultKey: (...a) => legacy.consultKey(...a),
    revokeRun: (...a) => legacy.revokeRun(...a),
    markLocal: (...a) => legacy.markLocal(...a),
    endBrainstorm: (...a) => legacy.endBrainstorm(...a),
    mcp: legacy.mcp,
  };
}
