import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { DATA_DIR, ensureDir, readJson, writeJsonAtomic } from '../config.mjs';
import { getGitState } from './state.mjs';

function gitExec(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    timeout: 15_000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function slugify(text) {
  return String(text || 'task')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32) || 'task';
}

/**
 * Branch-Only Jobs Manager.
 * Runs async coding jobs directly inside the canonical project repo on a `neon/<slug>` git branch.
 * NEVER creates side repos, sibling folders, or external worktrees.
 */
export class JobManager extends EventEmitter {
  constructor({ dataDir = DATA_DIR, projectRegistry, registry, router, mcpResolver, serverBaseUrl = 'http://127.0.0.1:8900', tokenStore = null, broker = null, getSoul = null }) {
    super();
    this.dir = ensureDir(path.join(dataDir, 'jobs'));
    this.projectRegistry = projectRegistry;
    this.registry = registry;
    this.router = router;
    this.mcpResolver = mcpResolver;
    this.tokenStore = tokenStore;
    this.broker = broker;
    this.getSoul = getSoul;
    this.serverBaseUrl = serverBaseUrl;
    this.running = new Map(); // jobId -> { cancel }
    this.#reconcileOrphanedJobs();
  }

  /** On startup no child processes from a prior Neon process exist; release any stuck 'running' jobs. */
  #reconcileOrphanedJobs() {
    let files = [];
    try { files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json')); } catch { return; }
    const now = new Date().toISOString();
    for (const f of files) {
      const full = path.join(this.dir, f);
      const data = readJson(full, { jobs: [] });
      if (!Array.isArray(data.jobs)) continue;
      let changed = false;
      for (const job of data.jobs) {
        if (job && job.status === 'running') {
          job.status = 'failed';
          job.error = 'Interrupted by server restart';
          job.currentStep = 'Interrupted by server restart';
          job.finishedAt = now;
          changed = true;
        }
      }
      if (changed) writeJsonAtomic(full, { jobs: data.jobs.slice(0, 50) });
    }
  }

  #file(projectId) {
    const safe = String(projectId).replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.dir, `${safe}.json`);
  }

  list(projectId) {
    return readJson(this.#file(projectId), { jobs: [] }).jobs;
  }

  #saveList(projectId, jobs) {
    writeJsonAtomic(this.#file(projectId), { jobs: jobs.slice(0, 50) });
  }

  get(projectId, jobId) {
    return this.list(projectId).find((j) => j.id === jobId) || null;
  }

  #upsert(projectId, job) {
    const jobs = this.list(projectId);
    const idx = jobs.findIndex((j) => j.id === job.id);
    if (idx >= 0) jobs[idx] = job;
    else jobs.unshift(job);
    this.#saveList(projectId, jobs);
    this.emit('job', job);
    return job;
  }

  start({ projectId, title, prompt, engine = 'auto', inPlace = false }) {
    const project = this.projectRegistry.get(projectId);
    if (!project) throw new Error(`Unknown project: ${projectId}`);
    if (!prompt?.trim()) throw new Error('Job prompt is required');

    // Enforce single active job per canonical repo so branches never collide
    const existingActive = this.list(projectId).find((j) => j.status === 'running');
    if (existingActive) {
      throw new Error(`Project ${project.name} already has a running job (${existingActive.id}). Wait or cancel it first.`);
    }

    const gitState = getGitState(project.path);
    if (!gitState.exists || !gitState.isGit) {
      throw new Error(`Project path is not a valid git repo: ${project.path}`);
    }

    const baseBranch = gitState.branch || 'main';
    let branch = baseBranch;
    const jobId = `job-${Date.now().toString(36)}`;

    if (!inPlace) {
      if (gitState.dirtyCount > 0) {
        throw new Error(
          `Repo ${project.name} has ${gitState.dirtyCount} uncommitted changes on ${baseBranch}. ` +
          'Commit/stash them first, or start the job with "Run on current branch" enabled.'
        );
      }
      branch = `neon/${slugify(title || prompt)}-${Date.now().toString(36).slice(-4)}`;
      gitExec(project.path, ['checkout', '-b', branch]);
    }

    const pick = this.router.pick({
      requested: engine,
      page: 'projects',
      localOnly: Boolean(project.localOnly),
      prompt,
    });

    const job = {
      id: jobId,
      projectId,
      projectName: project.name,
      title: (title || prompt).trim().slice(0, 90),
      prompt: prompt.trim(),
      requestedEngine: engine || 'auto',
      engineId: pick.engineId,
      engineReason: pick.reason,
      baseBranch,
      branch,
      inPlace: Boolean(inPlace),
      status: 'running',
      currentStep: `Starting ${pick.engineId} on branch ${branch}...`,
      toolsUsed: [],
      filesChanged: [],
      log: [],
      summary: '',
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };

    this.#upsert(projectId, job);
    this.#runAsync(project, job).catch((err) => {
      job.status = 'failed';
      job.error = err.message;
      job.currentStep = `Failed: ${err.message}`;
      job.finishedAt = new Date().toISOString();
      this.#upsert(projectId, job);
    });

    return job;
  }

  async #runAsync(project, job) {
    // Ensure live plan quotas are fresh before starting an auto-routed branch job
    if (job.requestedEngine === 'auto' && !project.localOnly) {
      await this.router.refreshQuotas?.().catch(() => {});
      const freshPick = this.router.pick({
        requested: 'auto',
        page: 'projects',
        localOnly: Boolean(project.localOnly),
        prompt: job.prompt,
      });
      if (freshPick.engineId !== job.engineId) {
        job.engineId = freshPick.engineId;
        job.engineReason = freshPick.reason;
        job.currentStep = `Starting ${job.engineId} on branch ${job.branch}...`;
        this.#upsert(project.id, job);
      }
    }

    const pushLog = (line) => {
      job.log.push({ ts: new Date().toISOString(), text: String(line).slice(0, 600) });
      if (job.log.length > 120) job.log = job.log.slice(-120);
    };

    const runWithEngine = async (engineId) => {
      const runner = this.registry.createRunner(engineId);
      const mcpConfig = this.mcpResolver.resolveFor({
        page: 'projects',
        project,
        serverBaseUrl: this.serverBaseUrl,
        scopeId: `proj-${project.id}`,
        engineTier: runner.tier,
        localOnly: Boolean(project.localOnly),
      });

      const soul = this.getSoul ? String(this.getSoul() || '').trim() : '';
      const systemPrompt = [
        ...(soul ? [soul, ''] : []),
        `You are executing an approved Neon 1.0 branch job on project "${project.name}" (${project.path}).`,
        `Current git branch: ${job.branch} (base: ${job.baseBranch}).`,
        'STRICT RULES:',
        '1. Work ONLY inside this canonical repo path. NEVER create sibling repos, clones, or external worktrees.',
        '2. Execute the approved task cleanly in auto mode, run relevant checks/tests, and leave clean changes on this branch.',
        runner.tier === 'frontier'
          ? '3. ALWAYS delegate mechanical grunt work (repo scouting, large file/log summaries, boilerplate, repetitive edits, docs/tests) to the `local_worker` MCP tool, and hand whole multi-file build steps to the `build_step` MCP tool (poll `build_status` with its runId) to minimize frontier subscription usage. A queued build is not a failure—keep waiting; take a step over yourself only on a quality failure (wrong output, broken tests) after one retry.'
          : '3. You are running locally — execute the task cleanly and verify your changes.',
        '4. End with a crisp 3-5 bullet summary of what changed and what you verified.',
        ...(this.broker?.namesFor(project.id).length ? [`5. The ops tools (list_credentials, run_command) give you these credentials without holding them: ${this.broker.namesFor(project.id).join(', ')}. A deploy or push waits for the owner to tap Approve; never deploy production unless the approved task says so, and back up the database first if it migrates.`] : []),
      ].join('\n');

      const handle = runner.start({
        prompt: job.prompt,
        cwd: project.path,
        systemPrompt,
        mcpConfig,
        nativeTools: true,
        webSearch: !project.localOnly,
        env: this.tokenStore?.envFor(project.env) || {},
      });

      this.running.set(job.id, handle);
      let outputText = '';
      let rateLimited = false;
      let errMsg = null;

      try {
        for await (const ev of handle.events) {
          if (ev.type === 'tool_use') {
            job.toolsUsed.push(ev.name);
            job.currentStep = `Running ${ev.name}...`;
            pushLog(`tool: ${ev.name}`);
            this.#upsert(project.id, job);
          } else if (ev.type === 'text_delta') {
            outputText += ev.text;
            this.emit('job_delta', { jobId: job.id, projectId: project.id, text: ev.text });
          } else if (ev.type === 'error') {
            errMsg = ev.message;
            if (ev.rateLimited) rateLimited = true;
            pushLog(`error: ${ev.message}`);
          }
        }
      } finally {
        this.running.delete(job.id);
      }

      return { outputText, rateLimited, errMsg };
    };

    let res = await runWithEngine(job.engineId);
    if (res.rateLimited) {
      this.router.markRateLimited(job.engineId, res.errMsg || undefined);
      if (job.requestedEngine === 'auto' && !project.localOnly && job.toolsUsed.length === 0) {
        const nextPick = this.router.pick({
          requested: 'auto',
          page: 'projects',
          localOnly: false,
          prompt: job.prompt,
        });
        if (nextPick.engineId !== job.engineId) {
          pushLog(`${job.engineId} hit quota/rate-limit — switching to ${nextPick.engineId}`);
          job.engineId = nextPick.engineId;
          job.engineReason = 'auto_failover';
          job.currentStep = `Quota failover to ${job.engineId} on branch ${job.branch}...`;
          this.#upsert(project.id, job);
          res = await runWithEngine(job.engineId);
          if (res.rateLimited) {
            this.router.markRateLimited(job.engineId, res.errMsg || undefined);
          }
        }
      }
    }

    job.error = res.errMsg;
    const postGit = getGitState(project.path);
    job.filesChanged = postGit.dirtyFiles;
    job.summary = res.outputText.trim().slice(-4000);
    job.status = job.error ? 'failed' : 'completed';
    job.currentStep = job.error
      ? `Failed: ${job.error}`
      : `Done (${postGit.dirtyCount} changed file${postGit.dirtyCount === 1 ? '' : 's'} on ${job.branch})`;
    job.finishedAt = new Date().toISOString();
    this.router.recordUse(job.engineId);
    this.#upsert(project.id, job);
  }

  cancel(projectId, jobId) {
    const handle = this.running.get(jobId);
    const job = this.get(projectId, jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);
    if (handle) {
      handle.cancel();
      this.running.delete(jobId);
    }
    job.status = 'cancelled';
    job.currentStep = 'Cancelled by user';
    job.finishedAt = new Date().toISOString();
    return this.#upsert(projectId, job);
  }

  diff(projectId, jobId) {
    const project = this.projectRegistry.get(projectId);
    const job = this.get(projectId, jobId);
    if (!project || !job) throw new Error('Project or job not found');
    const status = gitExec(project.path, ['status', '--short']);
    let diffText = '';
    try {
      diffText = job.inPlace
        ? gitExec(project.path, ['diff'])
        : gitExec(project.path, ['diff', `${job.baseBranch}...HEAD`]);
      const workingDiff = gitExec(project.path, ['diff']);
      if (workingDiff && !diffText.includes(workingDiff)) {
        diffText = [diffText, workingDiff].filter(Boolean).join('\n\n--- Uncommitted ---\n');
      }
    } catch {
      diffText = gitExec(project.path, ['diff']);
    }
    return {
      branch: job.branch,
      baseBranch: job.baseBranch,
      status: status ? status.split('\n') : [],
      diff: diffText.slice(0, 60_000),
    };
  }

  merge(projectId, jobId, commitMessage = '') {
    const project = this.projectRegistry.get(projectId);
    const job = this.get(projectId, jobId);
    if (!project || !job) throw new Error('Project or job not found');
    if (job.status === 'running') throw new Error('Wait for job to finish before merging');

    const msg = commitMessage.trim() || `neon: ${job.title}`;
    const status = gitExec(project.path, ['status', '--short']);
    if (status) {
      gitExec(project.path, ['add', '-A']);
      gitExec(project.path, ['commit', '-m', msg]);
    }

    if (!job.inPlace && job.branch !== job.baseBranch) {
      gitExec(project.path, ['checkout', job.baseBranch]);
      gitExec(project.path, ['merge', '--no-ff', job.branch, '-m', `Merge ${job.branch}: ${job.title}`]);
      gitExec(project.path, ['branch', '-d', job.branch]);
    }

    job.status = 'merged';
    job.currentStep = `Merged into ${job.baseBranch}`;
    return this.#upsert(projectId, job);
  }

  discard(projectId, jobId) {
    const project = this.projectRegistry.get(projectId);
    const job = this.get(projectId, jobId);
    if (!project || !job) throw new Error('Project or job not found');
    if (job.status === 'running') this.cancel(projectId, jobId);

    if (!job.inPlace && job.branch !== job.baseBranch) {
      gitExec(project.path, ['reset', '--hard']);
      gitExec(project.path, ['clean', '-fd']);
      gitExec(project.path, ['checkout', job.baseBranch]);
      gitExec(project.path, ['branch', '-D', job.branch]);
    }

    job.status = 'discarded';
    job.currentStep = `Discarded branch ${job.branch}`;
    return this.#upsert(projectId, job);
  }
}
