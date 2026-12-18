/**
 * Built-in Streamable HTTP JSON-RPC 2.0 MCP server mounted at POST /mcp/core.
 * Exposes:
 *  - conversation_history: full-fidelity search/pagination over this session's JSONL log
 *  - local_worker: offload grunt work (summaries, grep/triage, boilerplate, single-file edits)
 *                  to the configured local model via OpenCode CLI or direct OpenAI-compatible HTTP
 *  - project_plan: read/propose/update the active project's first-class Plan card (on Projects scopes)
 */
import { createLease, readBusy, busyMessage, ModelBusyError } from '../engines/strata-lease.mjs';
import { readBodyBuffer } from '../http-body.mjs';

// The local model does one thing at a time. A frontier model that asks for it while it is busy is told to carry on itself
// rather than wait: its own tokens are cheaper than a stalled turn.
const busyForCaller = (info) => `Local worker busy. ${busyMessage(info)} Do this task yourself now instead of waiting or retrying.`;

// Keep delegated OpenCode runs under MCP client timeouts (e.g. Antigravity's 3m0s deadline) so partial findings return cleanly
// instead of the transport timing out mid-run.
const LOCAL_WORKER_OPENCODE_TIMEOUT_MS = 150_000;

export function createCoreMcpHandler({ sessionHub, registry, localModel = {}, plans = null, getSoul = null, localWorkerTimeoutMs = LOCAL_WORKER_OPENCODE_TIMEOUT_MS }) {
  const localLabel = localModel.label || 'Local Worker';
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

  async function runFastText(task, signal = null) {
    const baseUrl = (localModel.baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/$/, '');
    const model = localModel.model || 'default';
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

  async function runOpenCodeWorker(task, cwd, emitProgress, { signal = null, timeoutMs = localWorkerTimeoutMs } = {}) {
    if (signal?.aborted) return '';
    const runner = registry.createRunner('opencode');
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
      return `[local_worker via opencode | timed out after ${secs}s${toolNote}]\n`
        + (partial
          ? `Partial findings before timeout (continue the rest yourself):\n${partial}`
          : 'Local worker ran out of time before finishing. Do the remaining work yourself directly.');
    }
    const header = `[local_worker via opencode${toolNote}]\n`;
    return header + (text.trim() || '(no output)');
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
      if (tier !== 'local') tools.push(localWorkerTool);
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
            mgr.emit('stream', { ...ev, scopeId: scope, engineId: 'opencode' });
          };

          emitProgress({ type: 'tool_use', name: `${localLabel} → ${taskLabel}` });
          try {
            const output = useOpenCode
              ? await runOpenCodeWorker(args.task, args.cwd, emitProgress, { signal: callCtrl.signal })
              : await runFastText(args.task, callCtrl.signal);
            if (callCtrl.signal.aborted) return;
            emitProgress({ type: 'tool_result', id: localLabel, isError: false, output: output.slice(0, 200) });
            return reply({ content: [{ type: 'text', text: output }] });
          } catch (err) {
            if (callCtrl.signal.aborted) return;
            emitProgress({ type: 'tool_result', id: localLabel, isError: true, output: err.message });
            throw err;
          } finally {
            res.off?.('close', onClose) ?? res.removeListener?.('close', onClose);
          }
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
