import os from 'node:os';
import { getGitState, formatProjectStatePrompt } from '../projects/state.mjs';
import { collectLabStatus } from '../lab/status.mjs';
import { createQuotaCollector } from '../lab/quotas.mjs';
import { LIMITS as attachmentLimits } from '../sessions/attachments.mjs';
import { suggestTopic } from '../sessions/topics.mjs';
import { documentSessionId, validateScope as defaultValidateScope } from '../sessions/scopes.mjs';
import { createToolNarrator, createNarrationReplies, NARRATION_DEFAULTS } from '../voice/narration.mjs';

function partOfDay() {
  const h = new Date().getHours();
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  return 'evening';
}

function mapStoredEvent(ev, ownerUser = 'owner') {
  const base = {
    seq: ev.seq,
    at: ev.ts || new Date().toISOString(),
    actor: { id: ev.engine || (ev.type === 'user' ? ownerUser : 'neon') },
  };
  if (ev.type === 'ask.question' || ev.type === 'ask.answer') return { ...base, type: ev.type, data: ev.data };
  if (ev.type === 'user') {
    return {
      ...base,
      type: 'message',
      data: {
        role: 'user',
        text: ev.text || '',
        ...(ev.steered ? { steered: true } : {}),
        ...(Array.isArray(ev.attachments) && ev.attachments.length ? { attachments: ev.attachments } : {}),
      },
    };
  }
  if (ev.type === 'assistant') {
    return {
      ...base,
      type: 'message',
      data: {
        role: 'assistant',
        text: ev.text || '',
        runId: ev.runId,
        error: ev.error || null,
        ...(Array.isArray(ev.blocks) && ev.blocks.length ? { blocks: ev.blocks } : {}),
        ...(Array.isArray(ev.tools) && ev.tools.length ? { tools: ev.tools } : {}),
        ...(ev.route && typeof ev.route === 'object' ? { route: ev.route } : {}),
      },
    };
  }
  if (ev.type === 'segment_rollover') {
    return {
      ...base,
      type: 'session.segment',
      data: { action: 'start', brief: ev.briefText ? { text: ev.briefText, openQuestions: [] } : null },
    };
  }
  return { ...base, type: 'message', data: { role: 'assistant', text: ev.text || '' } };
}

function mapJobToLegacy(j) {
  const stateMap = {
    running: 'executing',
    completed: 'done',
    merged: 'done',
    discarded: 'cancelled',
    cancelled: 'cancelled',
    failed: 'failed',
  };
  const stepState = j.status === 'running' ? 'running' : j.status === 'failed' ? 'failed' : 'passed';
  return {
    id: j.id,
    projectId: j.projectId,
    repo: j.projectId,
    lane: 'job',
    state: stateMap[j.status] || j.status,
    backend: 'neon1-branch',
    branch: j.branch,
    baseBranch: j.baseBranch,
    inPlace: Boolean(j.inPlace),
    engineId: j.engineId,
    rawStatus: j.status,
    request: { text: j.title || j.prompt },
    reportSummary: j.summary || j.currentStep || '',
    steps: [
      { title: `${j.engineId} on ${j.branch}: ${j.currentStep || j.status}`, state: stepState },
    ],
    outcome: j.summary ? { text: j.summary } : null,
    updatedAt: j.finishedAt || j.startedAt || new Date().toISOString(),
  };
}

export function createLegacyUiAdapter({
  cfg,
  registry,
  router,
  quotaCollector: sharedQuotaCollector = null,
  mcpResolver,
  memoryClient,
  projectRegistry,
  checklists,
  plans = null,
  jobs,
  nodeHub,
  serviceProxy,
  soulHome,
  schedules = null,
  attachments = null,
  topicStore,
  knownDocScopes = new Set(),
  validateScope = null,
  getWiredSession,
  narrationReplies = null,
  sendJson,
  readJsonBody,
}) {
  const sharedNarrationReplies = narrationReplies || createNarrationReplies();
  const ownerUser = cfg.neon.owner?.user || os.userInfo().username || 'owner';
  const ownerName = cfg.neon.owner?.name || ownerUser;
  const hostName = os.hostname();
  const localLabel = cfg.neon.localModel?.label || 'Local Model';
  const quotaCollector = sharedQuotaCollector || createQuotaCollector();
  const pausedBuiltins = new Set();

  // Per-session SSE client sets for `/sessions/:id/stream`
  const sessionStreams = new Map(); // scopeId -> Set<res>
  const hookedScopes = new Set();
  const readCursors = new Map(); // scopeId -> seq
  const jobLastState = new Map(); // jobId -> { status, step }
  const JOB_STATE_CAP = 200;
  const JOB_TERMINAL = ['completed', 'failed', 'merged', 'discarded', 'cancelled'];
  // Remember a job's last state, and once there are more than JOB_STATE_CAP entries drop the oldest finished ones.
  // A job that is still running is never dropped: losing it would post a second "Started branch job" message.
  function rememberJobState(jobId, next) {
    jobLastState.delete(jobId);
    jobLastState.set(jobId, next);
    for (const [id, st] of jobLastState) {
      if (jobLastState.size <= JOB_STATE_CAP) break;
      if (id !== jobId && JOB_TERMINAL.includes(st.status)) jobLastState.delete(id);
    }
  }
  const streamSeqState = new Map(); // scopeId -> { base, sub }
  const toolNamesByScope = new Map(); // scopeId -> Map<toolUseId, toolName>
  const explicitPickByScope = new Map(); // scopeId -> boolean
  const checkScope = validateScope || ((id) => defaultValidateScope(id, { topicStore, projectRegistry, knownDocScopes }));

  function nextStreamSeq(scopeId, baseSeq) {
    const base = Math.floor(Number(baseSeq) || 0);
    let cur = streamSeqState.get(scopeId);
    if (!cur || cur.base !== base) {
      cur = { base, sub: 0 };
      streamSeqState.set(scopeId, cur);
    }
    cur.sub = Math.min(999999, cur.sub + 1);
    return base + cur.sub / 1_000_000;
  }

  // Bridge async Branch Job lifecycle directly into Project Chat's event log & live SSE stream!
  jobs.on('job', (job) => {
    const scopeId = `proj-${job.projectId}`;
    const prev = jobLastState.get(job.id);
    const next = { status: job.status, step: job.currentStep };
    rememberJobState(job.id, next);

    const mgr = ensureHooked(scopeId);
    const now = new Date().toISOString();
    const isPrivate = Boolean(mgr.state.localOnly || projectRegistry.get(job.projectId)?.localOnly);
    const privacy = isPrivate ? { private: true } : {};

    // Status transition -> append durable message into proj-<id> chat log so both user & next turn see it
    if (!prev && job.status === 'running') {
      const ev = mgr.store.append({
        type: 'assistant',
        engine: job.engineId,
        text: `▶ Started branch job "${job.title}" on \`${job.branch}\` (${job.engineId}). Watch live progress above.`,
        ...privacy,
      });
      mgr.emit('event', ev);
      return;
    }

    if (prev && prev.status === 'running' && job.status === 'running' && prev.step !== job.currentStep) {
      emitSse(scopeId, 'tool.call', {
        seq: nextStreamSeq(scopeId, mgr.store.seq),
        at: now,
        actor: { id: job.engineId },
        type: 'tool.call',
        data: { tool: `Job (${job.engineId}) · ${job.currentStep}` },
      });
      return;
    }

    if (prev?.status !== job.status && JOB_TERMINAL.includes(job.status)) {
      const icon = job.status === 'completed' || job.status === 'merged' ? '✓' : job.status === 'failed' ? '✗' : '•';
      const files = Array.isArray(job.filesChanged) && job.filesChanged.length
        ? `\nChanged files (${job.filesChanged.length}): ${job.filesChanged.slice(0, 8).join(', ')}`
        : '';
      const summary = job.summary ? `\n\n${job.summary.slice(0, 1200)}` : '';
      const hint = job.status === 'completed' ? '\n\nUse Diff / Merge / Discard in the job banner above.' : '';
      const ev = mgr.store.append({
        type: 'assistant',
        engine: job.engineId,
        text: `${icon} Branch job "${job.title}" (${job.branch}) — ${job.status}: ${job.currentStep || ''}${files}${summary}${hint}`,
        ...privacy,
      });
      mgr.emit('event', ev);
    }
  });

  function emitSse(scopeId, eventName, payload) {
    const clients = sessionStreams.get(scopeId);
    if (!clients || !clients.size) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) {
      try { res.write(frame); } catch { clients.delete(res); }
    }
  }

  function ensureHooked(scopeId) {
    const mgr = getWiredSession(scopeId);
    if (hookedScopes.has(scopeId)) return mgr;
    hookedScopes.add(scopeId);

    mgr.on('event', (ev) => {
      const mapped = mapStoredEvent(ev, ownerUser);
      emitSse(scopeId, mapped.type, mapped);
    });

    const narrator = createToolNarrator({ replies: sharedNarrationReplies });
    let pauseTimer = null;
    const clearPause = () => {
      if (pauseTimer) {
        clearTimeout(pauseTimer);
        pauseTimer = null;
      }
    };

    mgr.on('stream', (ev) => {
      const now = new Date().toISOString();
      const actor = { id: ev.engineId || 'neon' };
      const seq = nextStreamSeq(scopeId, ev.seq || mgr.store.seq);
      if (!toolNamesByScope.has(scopeId)) toolNamesByScope.set(scopeId, new Map());
      const toolMap = toolNamesByScope.get(scopeId);

      if (ev.type === 'run_start') {
        toolMap.clear();
        narrator.reset();
        clearPause();
        pauseTimer = setTimeout(() => {
          pauseTimer = null;
          const aside = narrator.onPause();
          if (aside) {
            emitSse(scopeId, 'voice.aside', {
              seq: nextStreamSeq(scopeId, mgr.store.seq),
              at: new Date().toISOString(),
              actor,
              type: 'voice.aside',
              data: { text: aside.text, category: aside.category, tool: '' },
            });
          }
        }, NARRATION_DEFAULTS.pauseMs);
        pauseTimer.unref?.();
        const spec = registry.getSpec(ev.engineId);
        const klass = spec?.tier === 'local' ? 'local' : 'cloud';
        emitSse(scopeId, 'run.started', {
          seq,
          at: now,
          actor,
          type: 'run.started',
          data: {
            runner: ev.engineId,
            runId: ev.runId,
            capabilities: ev.capabilities,
            role: ev.mode || 'plan_first',
            engine: spec?.label || ev.engineId,
            model: spec?.model || ev.engineId,
            class: klass,
            klass,
            notice: ev.notice || (ev.reason ? `${ev.engineId} (${ev.reason})` : ''),
            // The same facts, separate and in words, for UIs that show why an engine was chosen.
            reason: ev.reason || '',
            routeNotice: ev.notice || '',
          },
        });
      } else if (ev.type === 'text_delta') {
        if (String(ev.text || '').trim()) {
          clearPause();
          narrator.noteText(ev.text);
        }
        emitSse(scopeId, 'message.delta', { seq, at: now, actor, type: 'message.delta', data: { text: ev.text, runId: ev.runId, blockId: ev.blockId, start: ev.start } });
      } else if (ev.type === 'thinking_delta') {
        emitSse(scopeId, 'thought.delta', { seq, at: now, actor, type: 'thought.delta', data: { text: ev.text, runId: ev.runId, blockId: ev.blockId, start: ev.start } });
      } else if (ev.type === 'tool_use') {
        if (ev.id && ev.name) toolMap.set(ev.id, ev.name);
        emitSse(scopeId, 'tool.call', { seq, at: now, actor, type: 'tool.call', data: { tool: ev.name || 'tool', id: ev.id, runId: ev.runId, parentId: ev.parentId, input: ev.input } });
        const aside = narrator.onTool(ev.name || 'tool');
        if (aside) {
          clearPause();
          emitSse(scopeId, 'voice.aside', {
            seq: nextStreamSeq(scopeId, ev.seq || mgr.store.seq),
            at: now,
            actor,
            type: 'voice.aside',
            data: { text: aside.text, category: aside.category, tool: aside.tool },
          });
        }
      } else if (ev.type === 'tool_result') {
        const toolName = (ev.id && toolMap.get(ev.id)) || ev.name || 'tool';
        emitSse(scopeId, 'tool.result', { seq, at: now, actor, type: 'tool.result', data: { tool: toolName, id: ev.id, runId: ev.runId, ok: ev.status === 'incomplete' ? null : !ev.isError, status: ev.status, input: ev.input, output: ev.output } });
      } else if (ev.type === 'run_end') {
        clearPause();
        toolMap.clear(); // the run is over; its tool-use names are not needed until the next run
        const cancelled = ev.error === 'Stopped.';
        if (ev.error && !cancelled) {
          emitSse(scopeId, 'run.error', { seq: nextStreamSeq(scopeId, ev.seq || mgr.store.seq), at: now, actor, type: 'run.error', data: { message: ev.error } });
        }
        emitSse(scopeId, 'run.finished', { seq: nextStreamSeq(scopeId, ev.seq || mgr.store.seq), at: now, actor, type: 'run.finished', data: { runId: ev.runId, reason: cancelled ? 'cancelled' : ev.error ? 'error' : 'completed' } });
      }
    });

    return mgr;
  }

  function scopeFromQuery(urlObj, body = {}, user = ownerUser) {
    const project = urlObj.searchParams.get('project') || body.project || '';
    if (project) {
      if (!projectRegistry.get(project)) {
        throw Object.assign(new Error(`Unknown project: ${project}`), { status: 404 });
      }
      return `proj-${project}`;
    }
    const doc = urlObj.searchParams.get('document') || body.document?.path || '';
    if (doc) {
      const id = documentSessionId(user, doc);
      knownDocScopes.add(id);
      return id;
    }
    if (urlObj.searchParams.get('money') === '1' || body.money === true) return 'money';
    const conversation = urlObj.searchParams.get('conversation') || body.conversation || '';
    if (conversation) {
      if (conversation === 'voice' || conversation === 'money') return conversation;
      return topicStore.conversation(conversation).id;
    }
    return 'main';
  }

  function pickForScope(scopeId) {
    const mgr = ensureHooked(scopeId);
    const runner = mgr.getState().preferredEngine || 'auto';
    const explicit = explicitPickByScope.has(scopeId) ? explicitPickByScope.get(scopeId) : runner !== 'auto';
    return { runner, explicit };
  }

  function buildNextPayload(pid) {
    const items = checklists.list(pid);
    const projectJobs = jobs.list(pid);
    const activeJob = projectJobs.find((j) => j.status === 'running');
    return {
      file: `neon1/checklists/${pid}.json`,
      exists: true,
      now: activeJob ? `${activeJob.title} (${activeJob.engineId} on ${activeJob.branch})` : '',
      goal: projectRegistry.get(pid)?.description || '',
      canBuild: true,
      buildNote: 'Runs on a neon/<slug> git branch inside this canonical repo (zero side repos).',
      tasks: items.filter((i) => !i.done).map((i, idx) => ({ id: i.id, section: 'Tasks', n: idx, text: i.text, done: false, depth: 0 })),
      later: [],
      done: items.filter((i) => i.done).map((i, idx) => ({ id: i.id, section: 'Done', n: idx, text: i.text, done: true })),
      plan: [],
      recent: projectJobs.slice(0, 5).map((j) => `[${j.status}] ${j.title} (${j.branch})`),
      builds: projectJobs
        .filter((j) => j.status === 'running' || j.status === 'completed')
        .map((j) => ({ task: j.title, jobId: j.id, state: j.status === 'running' ? 'executing' : 'done' })),
    };
  }

  return async function handleLegacyRoute(req, res, urlObj, { authUser = null } = {}) {
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';
    const currentUser = authUser?.user || ownerUser;

    // 1. Auth & UI Config
    if (pathname === '/auth/me' && method === 'GET') {
      sendJson(res, 200, { user: ownerUser, name: ownerName });
      return true;
    }
    if (pathname === '/auth/logout' && method === 'GET') {
      res.writeHead(302, { Location: '/' });
      res.end();
      return true;
    }
    if (pathname === '/ui-config.js' && method === 'GET') {
      const js = `window.NEON_UI = ${JSON.stringify({
        writing: Boolean(cfg.neon.writing?.url),
        office: Boolean(cfg.neon.office?.url),
        boardUrl: '',
        moneyMattersUrl: cfg.neon.money?.url || '',
        rentalUrl: '',
        cad: false,
      })};\n`;
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(js);
      return true;
    }

    // 2. Home feed (maps real live Lab telemetry directly into app.js + home-cards.js + lab-card.js)
    if (pathname === '/home' && method === 'GET') {
      const [lab, pendingMem] = await Promise.all([
        collectLabStatus({
          registry,
          router,
          nodeHub,
          memoryClient,
          serviceProxy,
          localModel: cfg.neon.localModel,
          phoneConfig: cfg.neon.phone,
          mcpServers: mcpResolver.servers,
        }),
        memoryClient.curator('list').catch(() => ({ ok: false })),
      ]);

      const quotas = await quotaCollector.collectAll(lab.engines).catch(() => ({ clis: [] }));

      const memItems = pendingMem.data?.items || pendingMem.data?.pending || [];
      const needsYou = memItems.slice(0, 5).map((m) => ({
        kind: 'memory',
        title: `Memory proposal: ${m.title || m.id}`,
        link: '#/settings/memory',
      }));

      const allJobs = projectRegistry.list().flatMap((p) => jobs.list(p.id));
      const running = allJobs
        .filter((j) => j.status === 'running')
        .map((j) => ({ title: j.title, agent: j.engineId, project: j.projectName || j.projectId, done: 0, of: 1 }));

      const localHostLower = (lab.host.hostname || hostName).toLowerCase();
      const gpuNote = lab.gpu
        ? ` · GPU ${lab.gpu.vramUsedGb}/${lab.gpu.vramTotalGb} GB${lab.gpu.tempC != null ? ` ${lab.gpu.tempC}°C` : ''}`
        : '';
      const devices = [
        {
          id: lab.host.hostname || hostName,
          status: 'up',
          paired: false,
          platform: 'linux',
          detail: `RAM ${lab.host.memUsedGb}/${lab.host.memTotalGb} GB · Load ${lab.host.loadAvg[0]} · Disk ${lab.host.disk?.pct || '?'}${gpuNote}`,
          lastSeen: lab.ts,
          offers: ['local-llm', 'memq', 'qmd', 'terminal'],
        },
        ...lab.devices
          .filter((d) => d.id.toLowerCase() !== localHostLower)
          .map((d) => ({
            id: d.id,
            status: d.online ? 'up' : 'down',
            paired: true,
            via: 'node',
            platform: d.platform || 'unknown',
            connection: d.online ? 'connected' : 'disconnected',
            lastSeen: d.lastSeen ? new Date(d.lastSeen).toISOString() : null,
            detail: d.presence?.app ? `Active: ${d.presence.app}` : (d.meta?.os || d.hostname || null),
            offers: Array.isArray(d.meta?.caps) && d.meta.caps.length ? d.meta.caps : ['control'],
            engines: d.online
              ? (Array.isArray(d.models) && d.models.length
                ? [{ engine: 'local', state: 'available', models: d.models.map((m) => ({ id: typeof m === 'string' ? m : m.id })) }]
                : [])
              : null,
          })),
      ];

      const builtinWatches = lab.services.map((s) => {
        const paused = pausedBuiltins.has(s.id);
        return {
          id: s.id,
          name: s.label,
          kind: 'http',
          target: s.detail || s.id,
          status: paused ? 'paused' : (s.ok ? 'ok' : 'failing'),
          paused,
          builtin: true,
          detail: paused ? 'Paused' : (s.ok ? 'Connected' : 'Unreachable'),
          lastRun: lab.ts,
        };
      });

      const userWatches = schedules
        ? schedules.listWatches().map((w) => ({
          id: w.id,
          name: w.name,
          kind: w.kind,
          target: w.target,
          status: w.paused ? 'paused' : (w.lastStatus === 'ok' ? 'ok' : w.lastStatus === 'failing' ? 'failing' : 'pending'),
          paused: Boolean(w.paused),
          builtin: false,
          detail: w.lastSnippet || '',
          lastRun: w.lastRunAt || null,
        }))
        : [];

      const watches = [...builtinWatches, ...userWatches];

      const activeModels = lab.localLlm.models?.length ? lab.localLlm.models.join(', ') : (cfg.neon.localModel?.model || 'local');
      const busy = (lab.gpu?.busyPct ?? 0) > 15;
      const slotPhase = !lab.localLlm.ok
        ? 'unavailable'
        : [
          lab.gpu?.tempC != null ? `${lab.gpu.tempC}°C` : null,
          lab.gpu?.busyPct != null ? `${lab.gpu.busyPct}% GPU` : null,
          activeModels,
        ].filter(Boolean).join(' · ');

      const slots = [
        {
          id: 'local-gpu',
          label: `${localLabel} (${activeModels})`,
          model: activeModels,
          node: lab.host.hostname || hostName,
          state: lab.localLlm.ok ? (busy ? 'running' : 'idle') : 'unknown',
          phase: slotPhase,
          running: lab.localLlm.ok ? (busy ? 1 : 0) : null,
          capacity: 1,
          waiting: lab.localLlm.ok ? 0 : null,
          vram: lab.gpu
            ? {
              usedMiB: Math.round(lab.gpu.vramUsedGb * 1024),
              totalMiB: Math.round(lab.gpu.vramTotalGb * 1024),
              name: lab.gpu.tempC != null ? `${lab.gpu.tempC}°C` : 'Local GPU',
            }
            : null,
          checkedAt: lab.ts,
        },
      ];

      const svcById = new Map(lab.services.map((s) => [s.id, s]));
      const anyNodeUp = lab.devices.some((d) => d.online && d.id.toLowerCase() !== localHostLower);
      const addons = [
        {
          label: 'Memory',
          on: Boolean(svcById.get('memq')?.ok && svcById.get('qmd')?.ok),
          note: 'memq + qmd semantic vault',
        },
        {
          label: 'Phone',
          on: Boolean(svcById.get('phone')?.ok),
          note: svcById.get('phone')?.detail || 'Phone gateway',
        },
        {
          label: 'Writing',
          on: Boolean(svcById.get('writing')?.ok),
          note: 'Writing Workbench & Grader',
        },
        ...(svcById.has('money') ? [{
          label: 'Money',
          on: Boolean(svcById.get('money')?.ok),
          note: 'Read-only finance glance',
        }] : []),
        ...(svcById.has('blender') ? [{
          label: 'Blender',
          on: Boolean(svcById.get('blender')?.ok),
          note: '3D scene MCP bridge',
        }] : []),
        {
          label: 'PC Node',
          on: anyNodeUp,
          note: anyNodeUp ? 'Paired device connected' : 'No paired PC currently online',
        },
      ];

      const mainSess = ensureHooked('main');
      const gapSeconds = mainSess.state.lastSpokeAt
        ? Math.max(0, Math.round((Date.now() - mainSess.state.lastSpokeAt) / 1000))
        : null;

      sendJson(res, 200, {
        generatedAt: lab.ts,
        refreshing: false,
        greeting: { partOfDay: partOfDay(), gapSeconds },
        problems: [],
        needsYou,
        running,
        otherSessions: { items: [], counts: {} },
        inProgress: [],
        whereWasI: [],
        upcoming: { overdue: 0, items: [] },
        done: { total: allJobs.filter((j) => j.status === 'merged' || j.status === 'completed').length, weekTotal: 0, window: { label: 'Last 24 h' }, strip: [], counts: {}, cards: [] },
        devices,
        watches,
        slots,
        quotas,
        addons,
        money: null,
        goals: null,
      });
      return true;
    }

    // Lab card watch controls (/settings/jobs)
    if (pathname === '/settings/jobs' && method === 'POST' && schedules) {
      const body = await readJsonBody(req);
      const item = schedules.add({
        name: body.name,
        kind: body.kind || 'http',
        target: body.target,
        everyMin: body.everyMin || 5,
      });
      // Probe immediately so the card shows a live result right away
      await schedules.runNow(item.id).catch(() => {});
      sendJson(res, 201, { job: item });
      return true;
    }
    const watchPauseMatch = pathname.match(/^\/settings\/jobs\/([^/]+)\/pause$/);
    if (watchPauseMatch && method === 'POST') {
      const id = decodeURIComponent(watchPauseMatch[1]);
      const body = await readJsonBody(req);
      const paused = Boolean(body.paused);
      if (schedules && schedules.list().some((x) => x.id === id)) {
        const item = schedules.setPaused(id, paused);
        sendJson(res, 200, { job: item });
        return true;
      }
      if (paused) pausedBuiltins.add(id);
      else pausedBuiltins.delete(id);
      sendJson(res, 200, { id, paused });
      return true;
    }
    const watchDelMatch = pathname.match(/^\/settings\/jobs\/([^/]+)$/);
    if (watchDelMatch && method === 'DELETE' && schedules) {
      const id = decodeURIComponent(watchDelMatch[1]);
      sendJson(res, 200, schedules.remove(id));
      return true;
    }

    if (pathname === '/home/layout') {
      if (method === 'GET') {
        sendJson(res, 200, soulHome.getHomeLayout());
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        sendJson(res, 200, soulHome.setHomeLayout(body));
        return true;
      }
    }
    if (pathname === '/home/layout/reset' && method === 'POST') {
      sendJson(res, 200, soulHome.resetHomeLayout());
      return true;
    }
    if (pathname === '/elevation' || pathname === '/plans') {
      sendJson(res, 404, { error: 'not enabled in Neon 1.0' });
      return true;
    }

    // Topic categories organize Chat conversations; the original main history remains in General.
    if (pathname === '/chat/topics' && method === 'GET') {
      sendJson(res, 200, topicStore.list());
      return true;
    }
    if (pathname === '/chat/topics' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { category: topicStore.createCategory(body.name) });
      return true;
    }
    const topicItemMatch = pathname.match(/^\/chat\/topics\/([^/]+)$/);
    if (topicItemMatch && topicItemMatch[1] !== 'suggest') {
      const catId = decodeURIComponent(topicItemMatch[1]);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { category: topicStore.renameCategory(catId, body.name) });
        return true;
      }
      if (method === 'DELETE') {
        sendJson(res, 200, topicStore.deleteCategory(catId));
        return true;
      }
    }
    if (pathname === '/chat/conversations' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, { conversation: topicStore.createConversation(body.categoryId) });
      return true;
    }
    const convItemMatch = pathname.match(/^\/chat\/conversations\/([^/]+)$/);
    if (convItemMatch && method === 'PATCH') {
      const convId = decodeURIComponent(convItemMatch[1]);
      const body = await readJsonBody(req);
      let conversation = topicStore.conversation(convId);
      if (typeof body.title === 'string') {
        conversation = topicStore.renameConversation(convId, body.title);
      }
      if (typeof body.categoryId === 'string') {
        conversation = topicStore.setCategory(convId, body.categoryId);
      }
      sendJson(res, 200, { conversation });
      return true;
    }
    const categoryMatch = pathname.match(/^\/chat\/conversations\/([^/]+)\/category$/);
    if (categoryMatch && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { conversation: topicStore.setCategory(decodeURIComponent(categoryMatch[1]), body.categoryId) });
      return true;
    }
    if (pathname === '/chat/topics/suggest' && method === 'POST') {
      const body = await readJsonBody(req);
      const category = await suggestTopic(body.text, topicStore.list().categories, cfg.neon.localModel);
      sendJson(res, 200, { category });
      return true;
    }

    // 3. Chat & Sessions contract for overlay.js
    if (pathname === '/chat/state' && method === 'GET') {
      const scopeId = scopeFromQuery(urlObj, {}, currentUser);
      const mgr = ensureHooked(scopeId);
      const st = mgr.getState();
      const runners = registry.list()
        .filter((e) => e.enabled !== false)
        .map((e) => {
          const s = e.status || {};
          let reason = '';
          if (!s.installed) reason = 'not installed on this machine';
          else if (s.auth && s.auth.loggedIn === false) reason = 'not signed in — run `claude auth login`';
          else if (s.endpoint && !s.endpoint.ok) reason = `model endpoint unreachable (${s.endpoint.error})`;
          return {
            id: e.id,
            label: e.label,
            klass: e.tier === 'local' ? 'local' : 'cloud',
            ok: Boolean(s.ready),
            reason,
            note: s.version || '',
            capabilities: e.capabilities,
          };
        });
      const autoId = router.pick({ requested: 'auto', page: mgr.page, localOnly: st.localOnly, prompt: '' }).engineId;
      const curId = st.activeEngine || (st.localOnly ? router.localEngine : st.preferredEngine === 'auto' ? autoId : st.preferredEngine);
      const curSpec = registry.getSpec(curId) || registry.list()[0];
      sendJson(res, 200, {
        session: scopeId,
        kind: st.kind,
        running: st.busy,
        runner: curId,
        mode: st.mode,
        localOnly: st.localOnly,
        current: {
          role: st.mode,
          engine: curSpec?.label || curId,
          model: curSpec?.model || curId,
          class: curSpec?.tier === 'local' ? 'local' : 'cloud',
          capabilities: runners.find((r) => r.id === curId)?.capabilities,
        },
        lastRun: {
          runner: curId,
          role: st.mode,
          model: curSpec?.model || curId,
          class: curSpec?.tier === 'local' ? 'local' : 'cloud',
          capabilities: runners.find((r) => r.id === curId)?.capabilities,
        },
        runners,
        pick: pickForScope(scopeId),
      });
      return true;
    }

    if (pathname === '/chat/pick') {
      if (method === 'GET') {
        const scopeId = scopeFromQuery(urlObj, {}, currentUser);
        sendJson(res, 200, { pick: pickForScope(scopeId) });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const scopeId = scopeFromQuery(urlObj, body, currentUser);
        const runner = body.runner || 'auto';
        const explicit = Boolean(body.explicit);
        explicitPickByScope.set(scopeId, explicit);
        ensureHooked(scopeId).setPreferences({ preferredEngine: runner });
        sendJson(res, 200, { pick: { runner, explicit } });
        return true;
      }
    }

    if (pathname === '/chat/commands' && method === 'GET') {
      sendJson(res, 200, {
        neon: [
          { name: 'new', args: '', about: 'Start a fresh segment (preserves rolling brief)' },
          { name: 'local', args: '[on|off]', about: `Toggle Local-Only (${localLabel}) mode` },
        ],
        engines: {},
      });
      return true;
    }

    if (pathname === '/chat/upload' && method === 'POST') {
      if (!attachments) {
        sendJson(res, 404, { error: 'attachments not configured' });
        return true;
      }
      const cap = Math.max(attachmentLimits.image, attachmentLimits.pdf, attachmentLimits.docx, attachmentLimits.text) + 1024;
      const tooBig = { error: `That file is too large: the most Neon takes is ${Math.round(cap / 1048576)} MB (5 MB for an image).` };
      if (Number(req.headers['content-length'] ?? 0) > cap) {
        req.resume();
        sendJson(res, 413, tooBig);
        return true;
      }
      const chunks = [];
      let total = 0;
      for await (const c of req) {
        total += c.length;
        if (total <= cap) chunks.push(c);
      }
      if (total > cap) {
        sendJson(res, 413, tooBig);
        return true;
      }
      try {
        const scopeId = scopeFromQuery(urlObj, {}, currentUser);
        const saved = attachments.save({
          bytes: Buffer.concat(chunks),
          name: urlObj.searchParams.get('name') || 'file',
          session: scopeId,
          user: currentUser,
        });
        sendJson(res, 201, saved);
      } catch (err) {
        sendJson(res, err.status || 500, { error: err.message });
      }
      return true;
    }

    const attMatch = pathname.match(/^\/chat\/attachment\/([^/]+)$/);
    if (attMatch) {
      if (!attachments) {
        sendJson(res, 404, { error: 'attachments not configured' });
        return true;
      }
      const attId = decodeURIComponent(attMatch[1]);
      const m = attachments.get(attId);
      if (!m || (m.user && m.user !== currentUser)) {
        sendJson(res, 404, { error: 'That upload is gone.' });
        return true;
      }
      if (urlObj.searchParams.has('conversation') || urlObj.searchParams.has('project') || urlObj.searchParams.has('document') || urlObj.searchParams.has('money')) {
        const expectedScope = scopeFromQuery(urlObj, {}, currentUser);
        if (m.session !== expectedScope) {
          sendJson(res, 404, { error: 'That upload belongs to another conversation.' });
          return true;
        }
      }
      if (method === 'GET') {
        const inline = m.kind === 'image';
        const bytes = attachments.read(m);
        res.writeHead(200, {
          'content-type': m.mime === 'text/plain' ? 'text/plain; charset=utf-8' : m.mime,
          'content-length': bytes.length,
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
          'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${m.name.replace(/"/g, '')}"`,
        });
        res.end(bytes);
        return true;
      }
      try {
        if (method === 'POST') {
          const body = await readJsonBody(req);
          sendJson(res, 200, attachments.mark(m.id, { student: body.student }));
          return true;
        }
        if (method === 'DELETE') {
          sendJson(res, 200, { removed: attachments.discard(m.id) });
          return true;
        }
      } catch (err) {
        sendJson(res, err.status || 500, { error: err.message });
        return true;
      }
    }

    if (pathname === '/chat/answer' && method === 'POST') {
      const body = await readJsonBody(req);
      try {
        const mgr = ensureHooked(scopeFromQuery(urlObj, body, currentUser));
        sendJson(res, 200, await mgr.answerAsk(body.askId, body));
      } catch (err) { sendJson(res, err.status || 400, { error: err.message }); }
      return true;
    }

    if (pathname === '/chat/send' && method === 'POST') {
      const body = await readJsonBody(req);
      const scopeId = scopeFromQuery(urlObj, body, currentUser);
      const mgr = ensureHooked(scopeId);
      const runner = body.runner || undefined;
      const attIds = Array.isArray(body.attachments) ? body.attachments : [];
      let prepared;
      try {
        prepared = mgr.prepareSend(body.text, { engine: runner, mode: body.mode, attachments: attIds });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.message, ...(err.code ? { code: err.code } : {}) });
        return true;
      }
      if (scopeId.startsWith('chat-') && !prepared.slash) topicStore.titleFromFirstMessage(scopeId, body.text);
      const opts = { engine: runner, mode: body.mode, attachments: attIds, prepared, delivery: body.delivery };
      // A message sent during a turn is answered here. If it is refused, the running turn must not be reported as failed.
      if (!prepared.slash && mgr.getState().busy) {
        try {
          const result = await mgr.send(body.text, opts);
          sendJson(res, 200, { ok: true, ...(result.steered ? { steered: true, delivery: result.delivery } : {}) });
        } catch (err) {
          sendJson(res, err.status || 500, { error: err.message, ...(err.code ? { code: err.code } : {}) });
        }
        return true;
      }
      // Fire asynchronously so overlay.js receives immediate { ok: true } and streams SSE cleanly!
      mgr.send(body.text, opts).catch((err) => {
        emitSse(scopeId, 'run.error', {
          seq: nextStreamSeq(scopeId, mgr.store.seq),
          at: new Date().toISOString(),
          actor: { id: 'neon' },
          type: 'run.error',
          data: { message: err.message },
        });
        emitSse(scopeId, 'run.finished', { seq: nextStreamSeq(scopeId, mgr.store.seq), at: new Date().toISOString(), actor: { id: 'neon' }, type: 'run.finished', data: {} });
      });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (pathname === '/chat/cancel' && method === 'POST') {
      const scopeId = scopeFromQuery(urlObj, {}, currentUser);
      const cancelled = ensureHooked(scopeId).cancelActive();
      sendJson(res, 200, { ok: true, cancelled });
      return true;
    }

    if (pathname === '/chat/recover' && method === 'POST') {
      const scopeId = scopeFromQuery(urlObj, {}, currentUser);
      await ensureHooked(scopeId).closeSegment('recover');
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (pathname === '/sessions' && method === 'GET') {
      const ids = [...new Set([
        'main',
        ...topicStore.list().conversations.map((c) => c.id),
        'voice',
        'money',
      ])];
      const list = ids.map((id) => {
        const mgr = ensureHooked(id);
        const cursor = readCursors.has(id) ? readCursors.get(id) : mgr.store.seq;
        return { session: id, unread: Math.max(0, mgr.store.seq - cursor) };
      });
      sendJson(res, 200, list);
      return true;
    }

    const sessTailMatch = pathname.match(/^\/sessions\/([^/]+)\/(tail|stream|read)$/);
    if (sessTailMatch) {
      const scopeId = checkScope(decodeURIComponent(sessTailMatch[1]));
      const action = sessTailMatch[2];
      const mgr = ensureHooked(scopeId);

      if (action === 'tail' && method === 'GET') {
        const n = Math.min(500, Math.max(10, Number(urlObj.searchParams.get('n')) || 200));
        const events = mgr.recentEvents(n).map((e) => mapStoredEvent(e, currentUser));
        sendJson(res, 200, { events });
        return true;
      }

      if (action === 'read' && method === 'POST') {
        const body = await readJsonBody(req);
        readCursors.set(scopeId, Math.floor(Number(body.upTo) || mgr.store.seq));
        sendJson(res, 200, { unread: 0 });
        return true;
      }

      if (action === 'stream' && method === 'GET') {
        const since = Math.floor(Number(urlObj.searchParams.get('since')) || 0);
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        // Replay any missed events since `since`
        if (since > 0) {
          for (const ev of mgr.store.readSince(since)) {
            const mapped = mapStoredEvent(ev, currentUser);
            res.write(`event: ${mapped.type}\ndata: ${JSON.stringify(mapped)}\n\n`);
          }
        }
        if (!sessionStreams.has(scopeId)) sessionStreams.set(scopeId, new Set());
        sessionStreams.get(scopeId).add(res);
        const ping = setInterval(() => {
          try { res.write(': ping\n\n'); } catch { clearInterval(ping); }
        }, 15_000);
        req.on('close', () => {
          clearInterval(ping);
          sessionStreams.get(scopeId)?.delete(res);
        });
        return true;
      }
    }

    // 4. Projects & Branch-Only Jobs contract for projects.js
    if (pathname === '/projects' && method === 'GET') {
      const list = projectRegistry.list().map((p) => ({
        id: p.id,
        name: p.name,
        aliases: [p.id, p.name.toLowerCase()],
        status: p.status || 'active',
        local: Boolean(p.localOnly),
        mcps: p.mcps || [],
        previewUrl: p.previewUrl || '',
        description: p.description || '',
        home: { device: hostName, path: p.path },
        git: getGitState(p.path),
        activeJobs: jobs.list(p.id).filter((j) => j.status === 'running').length,
        plan: plans ? plans.summaryFor(p.id) : null,
        worktrees: [],
        otherRepos: [],
        folders: [],
        mockups: [],
      }));
      sendJson(res, 200, { projects: list });
      return true;
    }

    const projRoute = pathname.match(/^\/projects\/([^/]+)(?:\/(state|next|preview|grant|worktrees))?$/);
    if (projRoute) {
      const pid = decodeURIComponent(projRoute[1]);
      const sub = projRoute[2] || '';
      const proj = projectRegistry.get(pid);
      if (!proj) {
        sendJson(res, 404, { error: `Unknown project: ${pid}` });
        return true;
      }

      if (!sub && method === 'PATCH') {
        const body = await readJsonBody(req);
        const patch = {};
        if (typeof body.local === 'boolean') patch.localOnly = body.local;
        if (typeof body.localOnly === 'boolean') patch.localOnly = body.localOnly;
        if (Array.isArray(body.mcps)) patch.mcps = body.mcps;
        if (typeof body.previewUrl === 'string') patch.previewUrl = body.previewUrl;
        const updated = projectRegistry.update(pid, patch);
        ensureHooked(`proj-${pid}`).setPreferences({ localOnly: updated.localOnly });
        sendJson(res, 200, { project: updated });
        return true;
      }

      if (sub === 'state' && method === 'GET') {
        const gitState = getGitState(proj.path);
        sendJson(res, 200, { text: formatProjectStatePrompt(proj, gitState, jobs.list(pid)) });
        return true;
      }

      if (sub === 'worktrees' && method === 'POST') {
        sendJson(res, 200, { ok: true, worktrees: [] });
        return true;
      }

      if (sub === 'grant') {
        // Neon 1.0 runs CLIs natively in auto mode — no time-boxed approval grants needed
        sendJson(res, 404, { error: 'Not needed in Neon 1.0 (CLIs run in auto mode)' });
        return true;
      }

      if (sub === 'preview' && method === 'GET') {
        sendJson(res, 200, { diagram: null, show: null, mockups: [], blocked: {}, previewUrl: proj.previewUrl || '' });
        return true;
      }

      if (sub === 'next') {
        if (method === 'GET') {
          sendJson(res, 200, buildNextPayload(pid));
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const action = body.action;
          const items = checklists.list(pid);
          const findItem = () => {
            if (body.ref?.id) return items.find((i) => i.id === body.ref.id);
            if (body.ref?.text) return items.find((i) => i.text === body.ref.text);
            return null;
          };

          if (action === 'add' && body.text) {
            checklists.add(pid, body.text);
          } else if (action === 'tick') {
            const it = findItem();
            if (it) checklists.toggle(pid, it.id, body.done);
          } else if (action === 'edit' && body.text) {
            const it = findItem();
            if (it) checklists.edit(pid, it.id, body.text);
          } else if (action === 'remove') {
            const it = findItem();
            if (it) checklists.remove(pid, it.id);
          } else if (action === 'build') {
            const taskText = body.ref?.text || body.text;
            if (taskText) {
              jobs.start({ projectId: pid, title: taskText, prompt: taskText, engine: 'auto' });
            }
          }
          sendJson(res, 200, buildNextPayload(pid));
          return true;
        }
      }
    }

    // 5. Pipeline jobs contract (backed cleanly by branch-only JobManager!)
    if (pathname === '/pipeline/jobs' && method === 'GET') {
      const all = projectRegistry.list().flatMap((p) => jobs.list(p.id).map(mapJobToLegacy));
      sendJson(res, 200, { jobs: all });
      return true;
    }
    if (pathname === '/pipeline/jobs/status' && method === 'GET') {
      const runningCount = projectRegistry.list().reduce((acc, p) => acc + jobs.list(p.id).filter((j) => j.status === 'running').length, 0);
      sendJson(res, 200, { running: runningCount, total: runningCount });
      return true;
    }
    const jobCancelMatch = pathname.match(/^\/pipeline\/jobs\/([^/]+)\/cancel$/);
    if (jobCancelMatch && method === 'POST') {
      const jid = decodeURIComponent(jobCancelMatch[1]);
      for (const p of projectRegistry.list()) {
        if (jobs.get(p.id, jid)) {
          sendJson(res, 200, { job: mapJobToLegacy(jobs.cancel(p.id, jid)) });
          return true;
        }
      }
      sendJson(res, 404, { error: 'Job not found' });
      return true;
    }

    return false;
  };
}
