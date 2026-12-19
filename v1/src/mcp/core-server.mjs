import { selectLocalEngine } from '../engines/local-routing.mjs';
/**
 * Built-in Streamable HTTP JSON-RPC 2.0 MCP server mounted at POST /mcp/core.
 * Exposes:
 *  - conversation_history: full-fidelity search/pagination over this session's JSONL log
 *  - local_worker: offload grunt work (summaries, grep/triage, boilerplate, single-file edits)
 *                  to the configured local model via OpenCode CLI or direct OpenAI-compatible HTTP
 *  - project_plan: read/propose/update the active project's first-class Plan card (on Projects scopes)
 *  - build_step / build_status / build_cancel: delegate an approved plan's build steps to the local model
 *                  as detached agentic runs the frontier engine polls and reviews (frontier tiers only)
 */
import { createLease, readBusy, busyMessage, ModelBusyError } from '../engines/strata-lease.mjs';
import { readBodyBuffer } from '../http-body.mjs';

// The local model does one thing at a time. A frontier model that asks for it while it is busy is told to carry on itself
// rather than wait: its own tokens are cheaper than a stalled turn.
const busyForCaller = (info) => `Local worker busy. ${busyMessage(info)} Do this task yourself now instead of waiting or retrying.`;

// Keep delegated OpenCode runs under MCP client timeouts (e.g. Antigravity's 3m0s deadline) so partial findings return cleanly
// instead of the transport timing out mid-run.
const LOCAL_WORKER_OPENCODE_TIMEOUT_MS = 150_000;

// Build steps are whole agentic runs, far longer than any MCP client tolerates in one call, so build_step starts a
// detached run on the local model and returns a run id; the caller polls build_status (which can block briefly so
// polling stays cheap). A build that is merely queued is never a failure and never tells the caller to do it itself:
// it waits for the local model. Only quality failures are the caller's to escalate.
const BUILD_STEP_TIMEOUT_MS = 20 * 60 * 1000;
const BUILD_LEASE_WAIT_SECONDS = 1500; // just under strata-lease's 1800 s cap
const BUILD_STATUS_MAX_WAIT_SECONDS = 90; // stays under every frontier MCP client deadline we know of
const BUILD_HISTORY_KEEP = 50;

export function createCoreMcpHandler({
  sessionHub,
  registry,
  localModel = {},
  plans = null,
  getSoul = null,
  localWorkerTimeoutMs = LOCAL_WORKER_OPENCODE_TIMEOUT_MS,
  buildStepTimeoutMs = BUILD_STEP_TIMEOUT_MS,
  buildLeaseWaitSeconds = BUILD_LEASE_WAIT_SECONDS,
  buildStatusMaxWaitSeconds = BUILD_STATUS_MAX_WAIT_SECONDS,
}) {
  const localLabel = localModel.label || 'Local Worker';
  const localLoads = new Map();
  function reserveLocal({ task, engine = 'auto', privateOnly = false, taskType = null }) {
    const selected = selectLocalEngine(registry, { requested: engine, task, taskType, privateOnly, loads: localLoads, driver: 'opencode' });
    localLoads.set(selected.engineId, (localLoads.get(selected.engineId) || 0) + 1);
    return { ...selected, release: () => localLoads.set(selected.engineId, Math.max(0, (localLoads.get(selected.engineId) || 0) - 1)) };
  }
  function assignedLocal(projectId) {
    const id = plans?.getCurrent?.(projectId)?.engine;
    return registry.getSpec?.(id)?.tier === 'local' ? id : null;
  }

  const baseTools = [
    {
      name: 'conversation_history',
      description: 'Search or paginate earlier messages in this conversation across segment rollovers.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional case-insensitive substring to filter messages' },
          fromSeq: { type: 'integer', description: 'Optional minimum event sequence number' },
          offset: { type: 'integer', description: 'Pagination offset (default 0)' },
          maxChars: { type: 'integer', description: 'Max characters to return (1000..24000, default 8000)' },
        },
      },
    },
  ];

  const projectPlanTool = {
    name: 'project_plan',
    description:
      'Read, propose, update, or archive the active project\'s Plan card in the Projects UI. ' +
      'Call action="propose" whenever proposing a plan in Plan-First mode, action="update_step" ' +
      'as you work through steps, and action="set_status" to mark building/attention/paused/done.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'propose', 'update_step', 'set_status', 'archive'],
          description: 'Plan operation to perform',
        },
        title: { type: 'string', description: 'Short plan title (required for propose)' },
        summary: { type: 'string', description: 'Concise 1-3 sentence plan summary' },
        steps: {
          type: 'array',
          description: 'Ordered list of concrete steps (strings or { text, status } objects)',
          items: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  text: { type: 'string' },
                  status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'skipped'] },
                },
                required: ['text'],
              },
            ],
          },
        },
        openQuestions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional open questions or decisions waiting on the user',
        },
        status: {
          type: 'string',
          enum: ['draft', 'approved', 'building', 'attention', 'paused', 'done'],
          description: 'Plan status (propose defaults to "draft"). "attention" shows Needs you on the project: set it when you are blocked waiting on the user. "paused" shows Paused: set it when work is on hold; set "building" again to resume.',
        },
        stepNumber: {
          type: 'integer',
          description: '1-based step number to update (for action="update_step")',
        },
        stepId: {
          type: 'string',
          description: 'Optional step id to update (for action="update_step")',
        },
        stepStatus: {
          type: 'string',
          enum: ['pending', 'in_progress', 'done', 'skipped'],
          description: 'New step status (for action="update_step")',
        },
        done: {
          type: 'boolean',
          description: 'Shorthand boolean for step completion (for action="update_step")',
        },
        stepText: {
          type: 'string',
          description: 'Optional updated wording for a step',
        },
      },
      required: ['action'],
    },
  };

  const localWorkerTool = {
    name: 'local_worker',
    description:
      'Delegate mechanical grunt work to the local model (via OpenCode CLI or direct local OpenAI endpoint) ' +
      'to save frontier subscription quota. Great for summarizing files, searching/triaging logs, ' +
      'generating boilerplate, or performing well-scoped single-file edits.',
    inputSchema: {
      type: 'object',
      properties: {
        engine: { type: 'string', description: 'Configured local engine id, or auto to route by availability, task fit and load' },
        task: { type: 'string', description: 'Clear, self-contained task description for the local worker' },
        cwd: { type: 'string', description: 'Optional working directory (uses OpenCode CLI when provided)' },
        mode: {
          type: 'string',
          enum: ['auto', 'opencode', 'fast_text'],
          description: 'auto (default): uses opencode when cwd is provided, fast_text otherwise',
        },
      },
      required: ['task'],
    },
  };

  const buildStepTool = {
    name: 'build_step',
    description:
      'Execute ONE step of an approved plan on the local model as a full agentic build run (edits files, runs ' +
      'checks/tests inside the repo). Use this for every build step instead of editing files yourself: you stay the ' +
      'orchestrator, the local model does the building. Returns immediately with a runId; poll build_status with ' +
      'that runId (pass waitSeconds so each poll blocks a little and polling stays cheap). A queued build is NOT a ' +
      'failure - keep waiting. Review the finished result, then check the step off with project_plan.',
    inputSchema: {
      type: 'object',
      properties: {
        step: {
          type: 'string',
          description:
            'The plan step text plus any context the local model needs (files involved, constraints, the checks ' +
            'or tests to run). Must be self-contained: the builder sees only this and the repo.',
        },
        cwd: { type: 'string', description: 'Repo directory (defaults to the active project\'s canonical path)' },
        engine: { type: 'string', description: 'Configured local engine id; defaults to the plan assignment or automatic local routing' },
        stepId: { type: 'string', description: 'Optional plan step id, for correlation' },
      },
      required: ['step'],
    },
  };

  const buildStatusTool = {
    name: 'build_status',
    description:
      'Check a build started with build_step: its status (queued/running/done/failed/timeout/cancelled), files ' +
      'changed, check failures, and the local model\'s final report. Without a runId, lists this session\'s builds. ' +
      'Pass waitSeconds (0-90) to block briefly until the build changes state, so polling does not burn requests.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'The runId returned by build_step (omit to list this session\'s builds)' },
        waitSeconds: { type: 'integer', description: 'Block up to this many seconds for a state change (default 30, max 90)' },
      },
    },
  };

  const buildCancelTool = {
    name: 'build_cancel',
    description: 'Cancel a queued or running build started with build_step (e.g. when the local model is derailing).',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'The runId to cancel' },
      },
      required: ['runId'],
    },
  };

  async function runFastText(task, signal = null, engineId = 'opencode') {
    const spec = registry.getSpec?.(engineId) || {};
    const baseUrl = (spec.baseUrl || localModel.baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/$/, '');
    const model = (spec.model || localModel.model || 'default').replace(/^local\//, '');
    const soul = getSoul ? String(getSoul() || '').trim() : '';
    const systemContent = [
      soul,
      'You are a concise, accurate local worker executing a delegated subtask. Return direct results without fluff.',
    ].filter(Boolean).join('\n\n');
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => ctrl.abort(), 90_000);
    timer.unref?.();
    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        // X-Deep-NoQueue: answer "busy" at once instead of queueing behind whatever the model is doing.
        headers: { 'content-type': 'application/json', 'X-Deep-NoQueue': '1', 'X-Deep-Job': 'local_worker (fast text)' },
        body: JSON.stringify({
          model,
          chat_template_kwargs: { enable_thinking: false },
          messages: [
            { role: 'system', content: systemContent },
            { role: 'user', content: task },
          ],
          temperature: 0.2,
        }),
        signal: ctrl.signal,
      });
      const busy = await readBusy(res);
      if (busy) return busyForCaller(busy);
      if (!res.ok) throw new Error(`local model HTTP ${res.status}`);
      const data = await res.json();
      return data?.choices?.[0]?.message?.content || '(empty response)';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async function runOpenCodeWorker(task, cwd, emitProgress, { signal = null, timeoutMs = localWorkerTimeoutMs, engineId = 'opencode' } = {}) {
    if (signal?.aborted) return '';
    const runner = registry.createRunner(engineId);
    const soul = getSoul ? String(getSoul() || '').trim() : '';
    const systemPrompt = [
      soul,
      'Execute this delegated subtask accurately inside the current repo. Do NOT create sibling repos or external worktrees. Return a concise summary of what you found or changed.',
    ].filter(Boolean).join('\n\n');
    // Reserve the local model for the whole run, or say at once that it is busy.
    const lease = createLease({ baseUrl: runner.baseUrl || localModel.baseUrl, holder: 'local_worker', job: 'local_worker (agent run)', waitSeconds: 0 });
    const onLeaseAbort = () => lease.release();
    signal?.addEventListener('abort', onLeaseAbort, { once: true });
    try {
      await lease.ready;
    } catch (err) {
      lease.release();
      if (signal?.aborted) return '';
      if (err instanceof ModelBusyError) return busyForCaller(err.info);
      throw err;
    } finally {
      signal?.removeEventListener('abort', onLeaseAbort);
    }
    if (signal?.aborted) {
      lease.release();
      return '';
    }
    let run;
    try {
      run = runner.start({
        prompt: task,
        cwd: cwd || process.cwd(),
        systemPrompt,
        mcpConfig: {},
        lease,
      });
    } catch (err) {
      lease.release();
      throw err;
    }
    let text = '';
    const tools = [];
    let cancelled = false;
    let timedOut = false;
    const cancelRun = () => {
      try { run.cancel?.(); } catch {}
    };
    const onAbort = () => {
      cancelled = true;
      cancelRun();
      lease.release();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const deadlineMs = Number(timeoutMs);
    const deadline = deadlineMs > 0
      ? setTimeout(() => {
        if (cancelled) return;
        timedOut = true;
        cancelRun();
      }, deadlineMs)
      : null;
    deadline?.unref?.();
    try {
      for await (const ev of run.events) {
        if (cancelled || signal?.aborted) break;
        if (ev.type === 'text_delta') text += ev.text;
        if (ev.type === 'tool_use' && !timedOut) {
          tools.push(ev.name);
          if (emitProgress) emitProgress({ type: 'tool_use', name: `${localLabel} · ${ev.name}` });
        }
        if (ev.type === 'thinking_delta' && !timedOut && emitProgress) {
          emitProgress({ type: 'thinking_delta', text: ev.start ? `[${localLabel}] ${ev.text.replace(/^\n+/, '')}` : ev.text });
        }
        if (ev.type === 'error' && !timedOut) text += `\n[error: ${ev.message}]`;
      }
    } finally {
      if (deadline) clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      if (cancelled || signal?.aborted) cancelRun();
      lease.release(); // the runner releases it too; this covers a caller that stops reading early
    }
    if (cancelled || signal?.aborted) return '';
    const toolNote = tools.length ? ` | tools: ${tools.slice(0, 12).join(', ')}` : '';
    if (timedOut) {
      const secs = Math.max(1, Math.round(deadlineMs / 1000));
      const partial = text.trim();
      return `[local_worker via ${engineId} | timed out after ${secs}s${toolNote}]\n`
        + (partial
          ? `Partial findings before timeout (continue the rest yourself):\n${partial}`
          : 'Local worker ran out of time before finishing. Do the remaining work yourself directly.');
    }
    const header = `[local_worker via ${engineId}${toolNote}]\n`;
    return header + (text.trim() || '(no output)');
  }

  // ---- build delegation: approved-plan steps run on the local model as detached agentic runs ----
  const buildRuns = new Map(); // runId -> record
  const buildWaiters = new Map(); // runId -> Set<resolve> for build_status waiters
  let buildSeq = 0;

  const emitBuild = (rec, ev) => {
    const mgr = sessionHub.sessions.get(rec.scope);
    if (!mgr) return;
    // No parentRun gate here on purpose: builds outlive the turn that started them, and the owner should be able to
    // watch the local builder work from the session stream even when no turn is active.
    try { mgr.emit('stream', { ...ev, scopeId: rec.scope, engineId: rec.engineId }); } catch {}
  };

  const notifyBuildWaiters = (rec) => {
    const set = buildWaiters.get(rec.id);
    if (!set) return;
    buildWaiters.delete(rec.id);
    for (const w of set) w();
  };

  const setBuildStatus = (rec, status, patch = {}) => {
    Object.assign(rec, patch, { status });
    if (status !== 'queued' && status !== 'running') rec.endedAt = Date.now();
    notifyBuildWaiters(rec);
  };

  const waitForBuildChange = (rec, ms) => new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      buildWaiters.get(rec.id)?.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    let set = buildWaiters.get(rec.id);
    if (!set) { set = new Set(); buildWaiters.set(rec.id, set); }
    set.add(finish);
  });

  const pruneBuildRuns = () => {
    if (buildRuns.size <= BUILD_HISTORY_KEEP) return;
    const byStart = [...buildRuns.values()].sort((a, b) => a.startedAt - b.startedAt);
    for (const rec of byStart.slice(0, buildRuns.size - BUILD_HISTORY_KEEP)) {
      if (rec.status !== 'queued' && rec.status !== 'running') buildRuns.delete(rec.id);
    }
  };

  const fmtDur = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
  };

  // Fact-based report for the orchestrator: what changed, what failed, what the builder said. Quality judgment
  // (retry vs take over) belongs to the frontier engine, per the escalation rule in its prompt.
  const buildReport = (rec) => {
    const end = rec.endedAt || Date.now();
    const elapsed = fmtDur(end - rec.startedAt);
    const head = `[build ${rec.id} | ${rec.status}${rec.failureKind ? ` | ${rec.failureKind}` : ''} | ${elapsed}]\n`;
    const stepLine = `engine: ${rec.engineId} (${rec.routingReason})\nstep: ${rec.stepLabel}\ncwd: ${rec.cwd}`;
    if (rec.status === 'queued' || rec.status === 'running') {
      const progress = rec.status === 'running' && rec.tools.length ? `\nprogress: ${rec.tools.length} tool calls so far (${rec.tools.slice(-5).join(', ')})` : '';
      return head + stepLine
        + '\nThe build is waiting for the local model\'s turn. Queueing is NOT a failure: keep waiting and poll '
        + 'build_status again. Do not take over the step because of a queue.' + progress;
    }
    let body = head + stepLine;
    if (rec.files.length) body += `\nfiles changed (${rec.files.length}):\n` + rec.files.map((f) => `  - ${f}`).join('\n');
    if (rec.toolErrors) body += `\nchecks: ${rec.toolErrors} tool failure${rec.toolErrors === 1 ? '' : 's'}${rec.lastError ? ` (last: ${rec.lastError})` : ''}`;
    if (rec.error) body += `\nerrors: ${rec.error}`;
    if (rec.status === 'done') {
      body += '\n--- local model report ---\n' + (rec.text.trim() || '(no final report)');
      body += '\nReview the result. If it is wrong, incomplete, or breaks checks, that is a quality failure: retry once '
        + 'with corrected instructions or take over the step. Otherwise check the step off with project_plan.';
    } else if (rec.status === 'timeout') {
      body += '\n--- partial report ---\n' + (rec.text.trim() || '(nothing recorded before the timeout)');
      body += `\nThe step ran past the build time budget (${fmtDur(buildStepTimeoutMs)}), so work may be incomplete. `
        + 'That is a quality-shaped failure: retry once with a tighter step, or take over. Files changed above may '
        + 'still be on disk - inspect them before retrying.';
    } else if (rec.status === 'failed' && rec.failureKind === 'busy') {
      body += '\nThe local model stayed busy past the queue wait. This is NOT a quality failure: do not take over. '
        + 'Retry build_step later (or tell the owner the local model is saturated).';
    } else if (rec.status === 'failed') {
      body += '\nThe run errored before doing the work. Retry build_step once; if it errors again, take over the step.';
    } else if (rec.status === 'cancelled') {
      body += '\nThis build was cancelled.';
    }
    return body;
  };

  // Extract a file path from a tool_use input defensively (opencode edit/write use filePath; some use path/file).
  const filePathFromInput = (input) => {
    let obj = input;
    if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch { return null; } }
    if (!obj || typeof obj !== 'object') return null;
    const p = obj.filePath || obj.path || obj.file;
    return typeof p === 'string' && p ? p : null;
  };

  async function runBuild(rec) {
    const runner = registry.createRunner(rec.engineId);
    const soul = getSoul ? String(getSoul() || '').trim() : '';
    const systemPrompt = [
      soul,
      'You are the build executor working inside the project repo on ONE approved plan step. Follow the step exactly '
      + 'and do not expand scope. Work only inside this repo. Run the checks or tests that cover what you changed and '
      + 'report real results, never pretend. End your reply with a short report: files changed, commands and checks run '
      + 'with pass/fail, and anything left undone.',
    ].filter(Boolean).join('\n\n');
    // Reserve the local model for the whole run, waiting in the queue for up to BUILD_LEASE_WAIT_SECONDS.
    const lease = createLease({
      baseUrl: runner.baseUrl || localModel.baseUrl,
      holder: 'build_step',
      job: `build_step (${rec.stepLabel})`,
      waitSeconds: buildLeaseWaitSeconds,
    });
    rec.lease = lease; // a cancel while queued releases the pending lease request through this
    try {
      await lease.ready;
    } catch (err) {
      lease.release();
      if (rec.status === 'cancelled') return;
      if (err instanceof ModelBusyError) {
        setBuildStatus(rec, 'failed', { failureKind: 'busy', error: err.message });
        return;
      }
      setBuildStatus(rec, 'failed', { failureKind: 'error', error: String(err?.message || err) });
      return;
    }
    if (rec.status === 'cancelled') {
      lease.release();
      return;
    }
    setBuildStatus(rec, 'running');
    emitBuild(rec, { type: 'tool_use', name: `${localLabel} · build: ${rec.stepLabel}` });
    let run;
    try {
      run = runner.start({
        prompt: rec.step,
        cwd: rec.cwd,
        systemPrompt,
        mcpConfig: {},
        nativeTools: true,
        lease,
      });
    } catch (err) {
      lease.release();
      if (rec.status === 'cancelled') return;
      setBuildStatus(rec, 'failed', { failureKind: 'error', error: String(err?.message || err) });
      return;
    }
    rec.cancel = () => { try { run.cancel?.(); } catch {} };
    if (rec.status === 'cancelled') { // cancelled in the window between queueing and the runner starting
      try { run.cancel?.(); } catch {}
      lease.release();
      rec.cancel = null;
      return;
    }
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      try { run.cancel?.(); } catch {}
    }, buildStepTimeoutMs);
    deadline.unref?.();
    try {
      for await (const ev of run.events) {
        if (rec.status === 'cancelled') break;
        if (ev.type === 'tool_use') {
          rec.tools.push(ev.name);
          const p = filePathFromInput(ev.input);
          if (p && !rec.files.includes(p)) rec.files.push(p);
          emitBuild(rec, { type: 'tool_use', name: `${localLabel} · ${ev.name}` });
        }
        if (ev.type === 'tool_result' && ev.isError) {
          rec.toolErrors += 1;
          rec.lastError = String(ev.output || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        }
        if (ev.type === 'error') rec.error = (rec.error ? `${rec.error}\n` : '') + String(ev.message || '').slice(0, 300);
        if (ev.type === 'text_delta') rec.text += ev.text;
        if (ev.type === 'done' && ev.text) rec.text = ev.text;
        if (ev.type === 'thinking_delta') {
          emitBuild(rec, { type: 'thinking_delta', text: ev.start ? `[${localLabel} build] ${ev.text.replace(/^\n+/, '')}` : ev.text });
        }
      }
    } catch (err) {
      rec.error = (rec.error ? `${rec.error}\n` : '') + String(err?.message || err).slice(0, 300);
    } finally {
      clearTimeout(deadline);
      lease.release(); // the runner releases it too; this covers a cancelled or broken run
      rec.cancel = null;
    }
    if (rec.status === 'cancelled') return;
    if (timedOut) return setBuildStatus(rec, 'timeout');
    return setBuildStatus(rec, rec.error && !rec.text.trim() ? 'failed' : 'done', rec.error && !rec.text.trim() ? { failureKind: 'error' } : {});
  }

  return async function handleCoreMcp(req, res, urlObj) {
    const scope = urlObj.searchParams.get('scope') || 'main';
    const tier = urlObj.searchParams.get('tier') || 'frontier';

    let raw;
    try {
      raw = await readBodyBuffer(req);
    } catch (err) {
      res.writeHead(err.status || 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: err.message } }));
      return;
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    const { id = null, method, params = {} } = body;
    const reply = (result) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    };
    const fail = (code, message) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }));
    };

    if (method === 'initialize') {
      return reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'neon-core', version: '1.0.0' },
      });
    }

    if (method === 'notifications/initialized' || method === 'ping') {
      return reply({});
    }

    const projectIdFromScope = scope.startsWith('proj-') ? scope.slice(5) : null;

    if (method === 'tools/list') {
      const tools = [...baseTools];
      if (plans && projectIdFromScope) tools.push(projectPlanTool);
      if (tier !== 'local') tools.push(localWorkerTool, buildStepTool, buildStatusTool, buildCancelTool);
      const locals = (registry.list?.() || []).filter((e) => e.tier === 'local' && e.enabled !== false);
      for (let i = 0; i < tools.length; i++) {
        if (['local_worker', 'build_step'].includes(tools[i].name)) tools[i] = { ...tools[i], description: tools[i].description + ` Available local workers: ${locals.map((e) => `${e.id} (${e.label || e.id}${e.model ? `; ${e.model}` : ''})`).join(', ') || 'none'}. Omit engine to honor a local plan assignment or route automatically.` };
      }

      return reply({ tools });
    }

    if (method === 'tools/call') {
      const name = params.name;
      const args = params.arguments || {};

      try {
        if (name === 'conversation_history') {
          const mgr = sessionHub.get(scope);
          const out = mgr.queryHistory({
            query: args.query,
            fromSeq: args.fromSeq,
            offset: args.offset,
            maxChars: args.maxChars,
            includePrivate: tier === 'local',
          });
          return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
        }

        if (name === 'project_plan') {
          if (!plans) return fail(-32601, 'Plan store is not enabled');
          if (!projectIdFromScope) return fail(-32602, 'project_plan is only available inside a project scope');
          if (args.projectId && String(args.projectId) !== projectIdFromScope) {
            return fail(-32602, 'project_plan is bound to this project scope and cannot access another project');
          }
          const pid = projectIdFromScope;
          const action = String(args.action || 'get');
          const mgr = sessionHub.sessions.get(scope);
          const actor = mgr?.activeRun?.engineId || 'agent';

          if (action === 'get') {
            const doc = plans.get(pid);
            return reply({ content: [{ type: 'text', text: JSON.stringify(doc, null, 2) }] });
          }
          if (action === 'propose') {
            if (!args.title) return fail(-32602, 'title is required for action="propose"');
            const plan = plans.set(pid, {
              title: args.title,
              summary: args.summary || '',
              steps: Array.isArray(args.steps) ? args.steps : [],
              openQuestions: Array.isArray(args.openQuestions) ? args.openQuestions : [],
              status: args.status || 'draft',
              updatedBy: actor,
            });
            return reply({ content: [{ type: 'text', text: JSON.stringify({ ok: true, plan }, null, 2) }] });
          }
          if (action === 'update_step') {
            const plan = plans.updateStep(pid, {
              stepId: args.stepId || null,
              stepNumber: args.stepNumber ?? null,
              index: args.stepIndex ?? null,
              status: args.stepStatus || (['pending', 'in_progress', 'done', 'skipped'].includes(args.status) ? args.status : null),
              done: typeof args.done === 'boolean' ? args.done : null,
              text: args.stepText ?? null,
              updatedBy: actor,
            });
            return reply({ content: [{ type: 'text', text: JSON.stringify({ ok: true, plan }, null, 2) }] });
          }
          if (action === 'set_status') {
            if (!args.status) return fail(-32602, 'status is required for action="set_status"');
            const plan = plans.setStatus(pid, args.status, actor);
            return reply({ content: [{ type: 'text', text: JSON.stringify({ ok: true, plan }, null, 2) }] });
          }
          if (action === 'archive') {
            const doc = plans.archive(pid);
            return reply({ content: [{ type: 'text', text: JSON.stringify({ ok: true, archived: doc.archive.length }, null, 2) }] });
          }
          return fail(-32602, `Unknown project_plan action: ${action}`);
        }

        if (name === 'local_worker') {
          if (!args.task) return fail(-32602, 'task is required');
          const mode = args.mode || 'auto';
          const useOpenCode = mode === 'opencode' || (mode === 'auto' && Boolean(args.cwd));
          const mgr = sessionHub.sessions.get(scope);
          const assignment = reserveLocal({ task: args.task, engine: assignedLocal(projectIdFromScope) || args.engine || 'auto', privateOnly: !!(mgr?.state?.localOnly || mgr?.project?.localOnly || mgr?.activeRun?.privacy?.private), taskType: useOpenCode ? null : 'text' });
          const parentRun = mgr?.activeRun || null;
          const callCtrl = new AbortController();
          const onClose = () => {
            if (!res.writableEnded) callCtrl.abort();
          };
          res.on?.('close', onClose);
          const taskLabel = String(args.task).replace(/\s+/g, ' ').trim().slice(0, 80);
          const emitProgress = (ev) => {
            if (!mgr || callCtrl.signal.aborted) return;
            if (parentRun && mgr.activeRun !== parentRun) return;
            mgr.emit('stream', { ...ev, scopeId: scope, engineId: assignment.engineId });
          };

          emitProgress({ type: 'tool_use', name: `${localLabel} → ${taskLabel}` });
          try {
            const output = useOpenCode
              ? await runOpenCodeWorker(args.task, args.cwd, emitProgress, { signal: callCtrl.signal, engineId: assignment.engineId })
              : await runFastText(args.task, callCtrl.signal, assignment.engineId);
            if (callCtrl.signal.aborted) return;
            emitProgress({ type: 'tool_result', id: localLabel, isError: false, output: output.slice(0, 200) });
            return reply({ content: [{ type: 'text', text: output }] });
          } catch (err) {
            if (callCtrl.signal.aborted) return;
            emitProgress({ type: 'tool_result', id: localLabel, isError: true, output: err.message });
            throw err;
          } finally {
            assignment.release();
            res.off?.('close', onClose) ?? res.removeListener?.('close', onClose);
          }
        }

        if (name === 'build_step') {
          if (tier === 'local') return fail(-32602, 'build_step is not available to the local engine');
          if (!args.step) return fail(-32602, 'step is required');
          const mgr = sessionHub.sessions.get(scope);
          const cwd = args.cwd ? String(args.cwd) : (mgr?.project?.path || process.cwd());
          const assignment = reserveLocal({ task: args.step, taskType: 'code', engine: assignedLocal(projectIdFromScope) || args.engine || 'auto', privateOnly: !!(mgr?.state?.localOnly || mgr?.project?.localOnly || mgr?.activeRun?.privacy?.private) });
          const rec = {
            engineId: assignment.engineId,
            routingReason: assignment.reason,
            id: `build-${Date.now().toString(36)}-${++buildSeq}`,
            scope,
            projectId: projectIdFromScope,
            cwd,
            stepLabel: String(args.step).replace(/\s+/g, ' ').trim().slice(0, 80),
            step: String(args.step),
            stepId: args.stepId || null,
            status: 'queued',
            failureKind: null,
            startedAt: Date.now(),
            endedAt: null,
            files: [],
            tools: [],
            toolErrors: 0,
            lastError: '',
            text: '',
            error: '',
            cancel: null,
          };
          buildRuns.set(rec.id, rec);
          pruneBuildRuns();
          void runBuild(rec).finally(() => assignment.release()).catch((err) => {
            if (rec.status !== 'cancelled') setBuildStatus(rec, 'failed', { failureKind: 'error', error: String(err?.message || err) });
          });
          return reply({
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: true,
                runId: rec.id,
                engineId: rec.engineId,
                routingReason: rec.routingReason,
                status: rec.status,
                cwd,
                note: 'Build started on the local model. Poll build_status with this runId (pass waitSeconds so '
                  + 'polling stays cheap). Queueing is not a failure: keep waiting. When it is done, review the '
                  + 'report, then check the step off with project_plan.',
              }, null, 2),
            }],
          });
        }

        if (name === 'build_status') {
          const runId = args.runId ? String(args.runId) : null;
          if (!runId) {
            const list = [...buildRuns.values()].filter((r) => r.scope === scope).sort((a, b) => a.startedAt - b.startedAt);
            if (!list.length) return reply({ content: [{ type: 'text', text: 'No builds have been started in this session.' }] });
            const lines = list.slice(-10).map((r) => {
              const end = r.endedAt || Date.now();
              return `- ${r.id}: ${r.status}${r.failureKind ? ` (${r.failureKind})` : ''} ${fmtDur(end - r.startedAt)} — ${r.stepLabel}`;
            });
            return reply({ content: [{ type: 'text', text: `Builds in this session:\n${lines.join('\n')}\nUse build_status with a runId for the full report.` }] });
          }
          const rec = buildRuns.get(runId);
          if (!rec) return fail(-32602, `Unknown build runId: ${runId}`);
          if (rec.scope !== scope) return fail(-32602, 'That build belongs to another session');
          if ((rec.status === 'queued' || rec.status === 'running') && Number(args.waitSeconds) !== 0) {
            const secs = Math.max(0, Math.min(Number(args.waitSeconds) || 30, buildStatusMaxWaitSeconds));
            if (secs > 0) await waitForBuildChange(rec, secs * 1000);
          }
          return reply({ content: [{ type: 'text', text: buildReport(rec) }] });
        }

        if (name === 'build_cancel') {
          if (tier === 'local') return fail(-32602, 'build_cancel is not available to the local engine');
          const rec = buildRuns.get(args.runId ? String(args.runId) : '');
          if (!rec) return fail(-32602, `Unknown build runId: ${args.runId}`);
          if (rec.scope !== scope) return fail(-32602, 'That build belongs to another session');
          if (rec.status !== 'queued' && rec.status !== 'running') {
            return reply({ content: [{ type: 'text', text: `Build ${rec.id} is already ${rec.status}; nothing to cancel.` }] });
          }
          const wasQueued = rec.status === 'queued';
          setBuildStatus(rec, 'cancelled');
          rec.lease?.release(); // aborts a lease request still waiting in the queue
          if (!wasQueued) rec.cancel?.();
          return reply({ content: [{ type: 'text', text: `Build ${rec.id} cancelled.` }] });
        }

        return fail(-32601, `Unknown tool: ${name}`);
      } catch (err) {
        return reply({
          isError: true,
          content: [{ type: 'text', text: `Tool error: ${err.message}` }],
        });
      }
    }

    return fail(-32601, `Unknown method: ${method}`);
  };
}
