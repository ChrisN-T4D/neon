import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { CONFIG_DIR, DATA_DIR, NEON_VERSION, ROOT_DIR, loadConfig, writeJsonAtomic } from './config.mjs';
import { EngineRegistry, probeOpenAIEndpoint } from './engines/registry.mjs';
import { EngineRouter } from './engines/router.mjs';
import { McpResolver } from './mcp/resolver.mjs';
import { createCoreMcpHandler } from './mcp/core-server.mjs';
import { createRelayMcpHandler } from './mcp/relay.mjs';
import { MemoryClient } from './mcp/memory-client.mjs';
import { SessionHub } from './sessions/manager.mjs';
import { TopicStore } from './sessions/topics.mjs';
import { validateScope } from './sessions/scopes.mjs';
import { AttachmentStore } from './sessions/attachments.mjs';
import { ProjectRegistry } from './projects/registry.mjs';
import { getGitState, formatProjectStatePrompt } from './projects/state.mjs';
import { ChecklistStore } from './projects/checklist.mjs';
import { PlanStore } from './projects/plans.mjs';
import { JobManager } from './projects/jobs.mjs';
import { NodeHub } from './devices/node-hub.mjs';
import { createDeviceMcpHandler } from './devices/node-mcp.mjs';
import { APK_NAME, PC_INSTALLER_NAME, createDownloadStore, buildNodeBundle, streamDownloadFile } from './devices/downloads.mjs';
import { createPhoneHandler } from './phone/routes.mjs';
import { createVoiceControl } from './voice/voice-control.mjs';
import { createSttProxy, STT_PATH } from './voice/stt-proxy.mjs';
import { clean as cleanDictation, polish as polishDictation } from './voice/dictation.mjs';
import { createServiceProxy } from './proxy/writing.mjs';
import { createStreamProxy } from './proxy/stream.mjs';
import { createPreviewProxy } from './proxy/preview.mjs';
import { collectLabStatus } from './lab/status.mjs';
import { createQuotaCollector } from './lab/quotas.mjs';
import { createLegacyUiAdapter } from './compat/legacy-ui-api.mjs';
import { TokenStore } from './tokens/store.mjs';
import { createBroker } from './ops/broker.mjs';
import { createQuickLane } from './voice/quick-lane.mjs';
import { createSpeakService } from './voice/speak.mjs';
import { createNarrationReplies } from './voice/narration.mjs';
import { ApprovalStore } from './ops/approvals.mjs';
import { createOpsMcpHandler } from './mcp/ops-server.mjs';
import { ScheduleManager } from './schedules/manager.mjs';
import { createRegistryProbe } from './schedules/registry-probe.mjs';
import { createTasks } from './schedules/tasks.mjs';
import { createMorningBrief } from './schedules/morning-brief.mjs';
import { SYSTEM_TZ } from './schedules/cron.mjs';
import { SoulHomeStore } from './soul/store.mjs';
import { TerminalManager } from './terminal/manager.mjs';
import { resolveOidc, isLoopbackAddress, isSameOrigin } from './auth/oidc.mjs';
import { readBodyBuffer } from './http-body.mjs';

const WEB_DIR = path.join(ROOT_DIR, 'web');
const REAL_NEON_WEB = path.join(WEB_DIR, 'ui');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
};

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req); // capped; a body over the limit is a 413, not memory
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export function createNeonApp({ configDir = CONFIG_DIR, dataDir = DATA_DIR, downloadsDirs = null, port = null, host = null, oidc: explicitOidc = undefined, quotaCollector: explicitQuotaCollector = null, quotaPollMs = 5 * 60_000, speakRequest = undefined } = {}) {
  const cfg = loadConfig(configDir);
  const listenPort = port ?? cfg.neon.port ?? 8900;
  const listenHost = host ?? cfg.neon.host ?? '0.0.0.0';
  const serverBaseUrl = `http://127.0.0.1:${listenPort}`;
  const oidc =
    explicitOidc !== undefined
      ? explicitOidc
      : resolveOidc({ authConfig: cfg.neon.auth, ownerUser: cfg.neon.owner?.user || 'owner', dataDir });
  const resolvedDownloadDirs = downloadsDirs ?? [
    cfg.neon.downloadsDir,
    process.env.NEON_DOWNLOADS_DIR,
    process.env.NEON_APK_DIR,
    path.resolve(ROOT_DIR, '..', 'downloads'),
    path.join(dataDir, 'downloads'),
  ].filter(Boolean);
  const apkStore = createDownloadStore({ dirs: resolvedDownloadDirs, name: APK_NAME });
  const pcInstallerStore = createDownloadStore({ dirs: resolvedDownloadDirs, name: PC_INSTALLER_NAME });

  const tokenStore = new TokenStore({ dataDir });
  const approvals = new ApprovalStore();
  const nodeHub = new NodeHub({ dataDir, neonVersion: NEON_VERSION });
  const broker = createBroker({ file: path.join(configDir, 'credentials.json'), tokenStore, dataDir, approvals, nodeHub });
  const soulHome = new SoulHomeStore({ dataDir, configDir });
  const registry = new EngineRegistry({ configDir, localModel: cfg.neon.localModel });
  const quotaCollector = explicitQuotaCollector || createQuotaCollector();
  const tz = cfg.neon.owner?.timezone || SYSTEM_TZ;
  const router = new EngineRouter({ registry, defaults: cfg.neon.defaults, quotaCollector, tz });
  const mcpResolver = new McpResolver({ configDir, tokenStore });
  const memoryClient = new MemoryClient(cfg.neon.memory);
  const projectRegistry = new ProjectRegistry({ configDir });
  const topicStore = new TopicStore({ dataDir });
  const knownDocScopes = new Set();
  const checklists = new ChecklistStore({ dataDir });
  const plans = new PlanStore({ dataDir });
  const renderSoul = () => soulHome.renderSoul(cfg.neon.owner?.name);
  const jobs = new JobManager({ dataDir, projectRegistry, registry, router, mcpResolver, serverBaseUrl, tokenStore, broker, getSoul: renderSoul });
  const terminals = new TerminalManager({ projectRegistry });
  const handleDeviceMcp = createDeviceMcpHandler({ nodeHub, cadConfig: cfg.neon.devices?.cad });
  const serviceProxy = createServiceProxy({ writingConfig: cfg.neon.writing, moneyConfig: cfg.neon.money });
  const streamProxy = createStreamProxy({ ...(cfg.neon.office || {}), loginEnforced: Boolean(oidc) });
  const allowedSsoUsers = process.env.NEON_ALLOWED_USERS
    ? process.env.NEON_ALLOWED_USERS.split(',').map((x) => x.trim()).filter(Boolean)
    : Array.isArray(cfg.neon.auth?.allowed) && cfg.neon.auth.allowed.length
      ? cfg.neon.auth.allowed
      : [cfg.neon.owner?.user || 'owner'];
  const previewProxy = createPreviewProxy({ projectRegistry, tokenStore, allowedSsoUsers });
  const attachments = new AttachmentStore({ dataDir });
  const attachmentSweepTimer = setInterval(() => {
    try { attachments.sweep(14); } catch {}
  }, 3600_000);
  attachmentSweepTimer.unref();

  // Spoken questions: a code-picked tier loads only the tools it needs (clock, Home Assistant, weather, web search).
  const quickLaneLog = (entry) => {
    try {
      fs.mkdirSync(path.join(dataDir, 'voice'), { recursive: true });
      fs.appendFileSync(path.join(dataDir, 'voice', 'quick.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
    } catch {}
  };
  const quickLane = createQuickLane({
    localModel: cfg.neon.localModel || {},
    voice: cfg.neon.voice || {},
    homeUrl: cfg.neon.brief?.homeAssistant?.url || '',
    getToken: () => tokenStore.get(cfg.neon.brief?.homeAssistant?.tokenName || 'homeassistant'),
    getSoul: renderSoul,
    tz,
    log: quickLaneLog,
  });

  const speakService = createSpeakService({
    config: cfg.neon.voice?.tts || {},
    tokenStore,
    ...(speakRequest ? { request: speakRequest } : {}),
  });
  const narrationReplies = createNarrationReplies({ configDir, dataDir });

  const sessionHub = new SessionHub({
    dataDir,
    quickLane,
    attachments,
    tokenStore,
    broker,
    registry,
    router,
    mcpResolver,
    localModel: cfg.neon.localModel,
    serverBaseUrl,
    projectRegistry,
    ownerName: cfg.neon.owner?.name || cfg.neon.owner?.user || null,
    memoryClient,
    getSoul: renderSoul,
    getProjectContext: async (project) => {
      if (!project) return { state: '', checklist: '', plan: '' };
      const gitState = getGitState(project.path);
      const recentJobs = jobs.list(project.id);
      return {
        state: formatProjectStatePrompt(project, gitState, recentJobs),
        checklist: checklists.formatForPrompt(project.id),
        plan: plans.formatForPrompt(project.id),
      };
    },
  });

  const handleOpsMcp = createOpsMcpHandler({ broker, approvals });
  const handleCoreMcp = createCoreMcpHandler({
    sessionHub,
    registry,
    localModel: cfg.neon.localModel,
    plans,
    getSoul: renderSoul,
  });

  // SSE fanout for live desktop + mobile updates
  const sseClients = new Set();
  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try { res.write(payload); } catch { sseClients.delete(res); }
    }
  };

  const wiredScopes = new Set();
  const getWiredSession = (scopeId) => {
    const mgr = sessionHub.get(scopeId);
    if (!wiredScopes.has(scopeId)) {
      wiredScopes.add(scopeId);
      mgr.on('event', (ev) => broadcast('session_event', { scopeId, event: ev }));
      mgr.on('stream', (ev) => broadcast('stream', ev));
      mgr.on('state', (st) => broadcast('session_state', st));
    }
    return mgr;
  };

  const checkScope = (scopeId) => validateScope(scopeId, {
    topicStore,
    projectRegistry,
    knownDocScopes,
    hasSession: (id) => sessionHub.hasSession(id),
  });

  // Spoken commands are matched by code (src/voice/commands.mjs), never by a model.
  const sttProxy = createSttProxy({ getConfig: () => cfg.neon.stt });
  const voiceControl = createVoiceControl({
    projects: projectRegistry,
    runners: () => registry.list()
      .filter((e) => e.enabled !== false)
      .map((e) => {
        const s = e.status || {};
        let reason = '';
        if (!s.installed) reason = 'it is not installed on this machine';
        else if (s.auth && s.auth.loggedIn === false) reason = 'it is not signed in';
        else if (s.endpoint && !s.endpoint.ok) reason = 'its model endpoint is not reachable';
        return { id: e.id, label: e.label, klass: e.tier === 'local' ? 'local' : 'cloud', ok: Boolean(s.ready), reason };
      }),
    approvals,
    jobs,
    getSession: getWiredSession,
  });
  // Page actions from a phone command (open a tab, send, scroll) go to every open Neon page.
  const uiCommand = (cmd) => broadcast('ui.command', cmd);

  const phoneHandler = createPhoneHandler({
    phoneConfig: cfg.neon.phone,
    getWiredSession,
    resolveScope: checkScope,
    approvals,
    narrationReplies,
    voiceControl,
    uiCommand,
  });

  jobs.on('job', (job) => broadcast('job', job));
  jobs.on('job_delta', (d) => broadcast('job_delta', d));
  plans.on('plan', (payload) => broadcast('plan', payload));
  approvals.on('change', (item) => {
    broadcast('ops_approval', item);
    phoneHandler.onApprovalChange(item);
  });
  nodeHub.on('devices', (devices) => broadcast('devices', devices));

  const probeDevice = createRegistryProbe({ spec: mcpResolver.servers.lab_registry, tokenStore });
  const tasks = createTasks({ cfg, dataDir, memoryClient, projectRegistry, registry, tokenStore });
  const brief = createMorningBrief({
    cfg,
    tokenStore,
    tz,
    // What is waiting on the owner, from Neon's own records.
    waiting: async () => {
      const recent = Date.now() - 48 * 60 * 60 * 1000;
      const failedJobs = projectRegistry.list().flatMap((p) => jobs.list(p.id)
        .filter((j) => j.status === 'failed' && Date.parse(j.finishedAt) > recent)
        .map((j) => `${p.name}: ${j.title}`));
      const memory = await memoryClient.curator('status');
      return {
        approvals: approvals.list({ pendingOnly: true }).map((a) => `${a.project ? `${a.project}: ` : ''}${a.summary}`),
        jobs: failedJobs,
        notes: Array.isArray(memory.data?.pending) ? memory.data.pending.length : Number(memory.data?.pending) || 0,
      };
    },
  });
  const schedules = new ScheduleManager({ dataDir, getWiredSession, nodeHub, probeDevice, notify: phoneHandler.notify, tasks, brief, tz });

  const handleLegacyUi = createLegacyUiAdapter({
    cfg,
    registry,
    router,
    quotaCollector,
    mcpResolver,
    memoryClient,
    projectRegistry,
    checklists,
    plans,
    jobs,
    nodeHub,
    serviceProxy,
    soulHome,
    schedules,
    attachments,
    topicStore,
    knownDocScopes,
    validateScope: checkScope,
    getWiredSession,
    narrationReplies,
    sendJson,
    readJsonBody,
  });

  const handleRelayMcp = createRelayMcpHandler({ mcpResolver, tokenStore });

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    try {
      // Built-in MCP endpoints (loopback only: local engine CLIs talk to 127.0.0.1)
      if (pathname.startsWith('/mcp/')) {
        if (!isLoopbackAddress(req.socket?.remoteAddress)) {
          return sendJson(res, 403, { error: 'MCP endpoints are local only' });
        }
        if (pathname.startsWith('/mcp/relay/')) {
          return await handleRelayMcp(req, res, urlObj);
        }
        if (pathname === '/mcp/core' && method === 'POST') {
          return await handleCoreMcp(req, res, urlObj);
        }
        if (pathname === '/mcp/ops' && method === 'POST') {
          return await handleOpsMcp(req, res, urlObj);
        }
        if (pathname === '/mcp/devices' && method === 'POST') {
          return await handleDeviceMcp(req, res, urlObj);
        }
      }

      // Phone Gateway voice & approval endpoints (authenticated by phone ask_token bearer)
      if (pathname === '/phone/ask' && method === 'POST') {
        const body = await readJsonBody(req);
        return await phoneHandler.handleAsk(req, res, body);
      }
      if (pathname === '/phone/answer' && method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          return sendJson(res, 400, { ok: false, error: 'bad request' });
        }
        return await phoneHandler.handleAnswer(req, res, body);
      }

      // Windows / Linux PC Node HTTP+SSE Protocol (drop-in compatible with existing neon-pc-setup.exe)
      if (pathname === '/node/pair' && method === 'POST') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, nodeHub.pair(body));
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message });
        }
      }
      if (pathname.startsWith('/node/')) {
        const node = nodeHub.authenticate(req.headers.authorization);
        if (!node) return sendJson(res, 401, { error: 'Invalid or missing node bearer token' });
        if (pathname === '/node/hello' && method === 'POST') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, nodeHub.hello(node.id, body));
        }
        if (pathname === '/node/stream' && method === 'GET') {
          nodeHub.attachStream(node.id, req, res);
          return;
        }
        if (pathname === '/node/result' && method === 'POST') {
          const body = await readJsonBody(req);
          const found = nodeHub.handleResult(node.id, body);
          return sendJson(res, found ? 200 : 404, { ok: found });
        }
        if (pathname === '/node/event' && method === 'POST') {
          const body = await readJsonBody(req);
          nodeHub.handleEvent(node.id, body);
          return sendJson(res, 200, { ok: true });
        }
        if (pathname === '/node/update/bundle' && method === 'GET') {
          return sendJson(res, 200, buildNodeBundle());
        }
        if (pathname === '/node/update/installer' && method === 'GET') {
          const f = pcInstallerStore.open();
          if (!f) return sendJson(res, 404, { error: 'this Neon has no Windows installer (downloads/neon-pc-setup.exe)' });
          await streamDownloadFile(res, f, { contentType: 'application/octet-stream' });
          return;
        }
        return sendJson(res, 404, { error: 'Not found' });
      }

      // Authelia OIDC sign-in (/auth/login, /auth/callback, /auth/logout, /auth/me)
      if (oidc && (await oidc.handle(req, res, urlObj))) {
        return;
      }

      // Browser authentication gate (when Authelia OIDC is enabled): sign in before seeing Neon
      let authUser = null;
      if (oidc) {
        authUser = oidc.userFrom(req);
        if (!authUser) {
          const wantsHtml = method === 'GET' && String(req.headers.accept || '').includes('text/html');
          if (wantsHtml) {
            const nextTarget = `${pathname}${urlObj.search || ''}`;
            res.writeHead(302, {
              location: `/auth/login?next=${encodeURIComponent(nextTarget)}`,
              'cache-control': 'no-store',
            });
            res.end();
            return;
          }
          return sendJson(res, 401, { error: 'unauthorized', login: '/auth/login' });
        }
        if (method !== 'GET' && method !== 'HEAD' && !isSameOrigin(req)) {
          return sendJson(res, 403, { error: 'cross-origin request refused' });
        }
      }

      // Mobile-first terminal wrapper at /term/<projectId>/ + raw ttyd proxy at /term/<projectId>/raw/*
      if (pathname === '/term' || pathname === '/term/') {
        res.writeHead(302, { Location: '/term/main/' });
        res.end();
        return;
      }
      if (/^\/term\/[^/]+\/?$/.test(pathname) && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(path.join(WEB_DIR, 'term-mobile.html')).pipe(res);
        return;
      }
      if (pathname.startsWith('/term/')) {
        return await terminals.proxyHttp(req, res, urlObj);
      }

      const termKeyMatch = pathname.match(/^\/api\/terminal\/([^/]+)\/keys$/);
      if (termKeyMatch && method === 'POST') {
        const key = decodeURIComponent(termKeyMatch[1]);
        if (key !== 'main' && !projectRegistry.get(key)) {
          return sendJson(res, 404, { error: `Unknown project terminal: ${key}` });
        }
        const body = await readJsonBody(req);
        const out = await terminals.sendKeys(key, body);
        return sendJson(res, 200, out);
      }

      // Writing Workbench reverse proxy (/wb/* -> :8790)
      if (pathname === '/wb' || pathname.startsWith('/wb/')) {
        const stripped = pathname.slice(3) + (urlObj.search || '');
        return serviceProxy.proxyWriting(req, res, stripped || '/');
      }

      // GenOffice desktop stream (/office/* -> KasmVNC on loopback). Neon's sign-in gates it; the stream's own
      // password is added by the proxy.
      if (streamProxy.matches(pathname)) {
        return streamProxy.proxyHttp(req, res, urlObj);
      }

      // Same-origin Project Preview reverse proxy (/preview/<projectId>/* -> project.previewUrl)
      // Strips X-Frame-Options & frame-ancestors so local dev servers embed cleanly over HTTP/HTTPS/Tailscale.
      if (pathname.startsWith('/preview/')) {
        return previewProxy.proxyHttp(req, res, urlObj, authUser);
      }

      // Live SSE stream
      if (pathname === '/api/events' && method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write(`event: ready\ndata: ${JSON.stringify({ version: '1.0.0-alpha.1', ts: Date.now() })}\n\n`);
        sseClients.add(res);
        const ping = setInterval(() => {
          try { res.write(': ping\n\n'); } catch { clearInterval(ping); }
        }, 15_000);
        req.on('close', () => {
          clearInterval(ping);
          sseClients.delete(res);
        });
        return;
      }

      // Phone Gateway admin/status routes (signed-in browser only)
      if (pathname === '/api/phone/pair' && method === 'POST') {
        const body = await readJsonBody(req);
        return await phoneHandler.handlePair(req, res, body);
      }
      if (pathname === '/api/phone/status' && method === 'GET') {
        return await phoneHandler.handleStatus(req, res);
      }

      // App installer downloads (signed-in browser only, same contract as 0.9.15)
      if (pathname === '/api/downloads' && method === 'GET') {
        return sendJson(res, 200, { phone: apkStore.info(), pc: pcInstallerStore.info() });
      }
      if (pathname.startsWith('/downloads/') && method === 'GET') {
        const file = pathname.slice('/downloads/'.length);
        const store = file === APK_NAME ? apkStore : file === PC_INSTALLER_NAME ? pcInstallerStore : null;
        if (!store) return sendJson(res, 404, { error: 'Not found' });
        const f = store.open();
        if (!f) return sendJson(res, 404, { error: 'the installer file has not been added to this install yet' });
        await streamDownloadFile(res, f, {
          contentType: file.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream',
          filename: file,
        });
        return;
      }

      // Paired PC Devices API
      if (pathname === '/api/devices' && method === 'GET') {
        return sendJson(res, 200, { devices: nodeHub.list(), neonVersion: NEON_VERSION, maintenanceUrl: cfg.neon.maintenanceUrl || '' });
      }
      if (pathname === '/api/devices/pair' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, nodeHub.createPairingCode(body));
      }

      // Writing & Money health
      if (pathname === '/api/writing/health' && method === 'GET') {
        return sendJson(res, 200, await serviceProxy.writingHealth());
      }
      if (pathname === '/api/money/health' && method === 'GET') {
        return sendJson(res, 200, await serviceProxy.moneyHealth());
      }

      // Live Home > Lab telemetry
      if (pathname === '/api/lab' && method === 'GET') {
        const lab = await collectLabStatus({
          registry,
          router,
          nodeHub,
          memoryClient,
          serviceProxy,
          localModel: cfg.neon.localModel,
          phoneConfig: cfg.neon.phone,
          mcpServers: mcpResolver.servers,
        });
        return sendJson(res, 200, lab);
      }

      // Health
      if (pathname === '/api/health' && method === 'GET') {
        const memHealth = await memoryClient.health();
        return sendJson(res, 200, {
          ok: true,
          version: NEON_VERSION,
          port: listenPort,
          engines: registry.list(),
          router: router.snapshot(),
          devices: nodeHub.list(),
          memory: memHealth,
        });
      }

      // Engines API
      if (pathname === '/api/engines' && method === 'GET') {
        const includeModels = urlObj.searchParams.get('models') === '1';
        let modelsByEngine = undefined;
        if (includeModels) {
          const entries = await Promise.all(
            Object.keys(registry.engines).map(async (id) => [id, await registry.availableModels(id).catch(() => [])]),
          );
          modelsByEngine = Object.fromEntries(entries);
        }
        return sendJson(res, 200, {
          engines: registry.list(),
          router: router.snapshot(),
          localModel: cfg.neon.localModel || {},
          ...(modelsByEngine ? { modelsByEngine } : {}),
        });
      }
      if (pathname === '/api/engines/local' && method === 'PUT') {
        const body = await readJsonBody(req);
        cfg.neon.localModel = {
          ...(cfg.neon.localModel || {}),
          ...(body.baseUrl ? { baseUrl: String(body.baseUrl).trim() } : {}),
          ...(body.model ? { model: String(body.model).trim(), briefModel: String(body.model).trim() } : {}),
        };
        writeJsonAtomic(path.join(configDir, 'neon.json'), cfg.neon);
        if (registry.engines.opencode) {
          registry.engines.opencode.baseUrl = cfg.neon.localModel.baseUrl;
          registry.engines.opencode.model = `local/${cfg.neon.localModel.model}`;
          registry.save();
        }
        registry.localModel = cfg.neon.localModel;
        await registry.scan();
        return sendJson(res, 200, { ok: true, localModel: cfg.neon.localModel, engines: registry.list() });
      }
      if (pathname === '/api/engines/local-test' && method === 'POST') {
        const probe = await probeOpenAIEndpoint(cfg.neon.localModel?.baseUrl || 'http://127.0.0.1:11400/v1', 4000);
        return sendJson(res, 200, probe);
      }
      if (pathname === '/api/engines/scan' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await registry.scan({ registerDiscovered: Boolean(body.register) });
        return sendJson(res, 200, { ...result, engines: registry.list() });
      }
      if (pathname === '/api/engines' && method === 'POST') {
        const body = await readJsonBody(req);
        const added = registry.addEngine(body);
        await registry.scan();
        return sendJson(res, 201, { engine: added, engines: registry.list() });
      }
      const engMatch = pathname.match(/^\/api\/engines\/([^/]+)$/);
      if (engMatch && method === 'PATCH') {
        const id = decodeURIComponent(engMatch[1]);
        const body = await readJsonBody(req);
        const updated = registry.updateEngine(id, body);
        if (id === 'opencode' && typeof body.model === 'string' && body.model.trim()) {
          const bare = body.model.trim().replace(/^local\//, '');
          cfg.neon.localModel = { ...(cfg.neon.localModel || {}), model: bare, briefModel: bare };
          writeJsonAtomic(path.join(configDir, 'neon.json'), cfg.neon);
          registry.localModel = cfg.neon.localModel;
        }
        if (typeof body.baseUrl === 'string' || typeof body.enabled === 'boolean') await registry.scan();
        return sendJson(res, 200, { engine: updated });
      }

      // MCP Catalog API
      if (pathname === '/api/mcps' && method === 'GET') {
        return sendJson(res, 200, { servers: mcpResolver.listServers(), pages: mcpResolver.pages });
      }
      if (pathname === '/api/mcps' && method === 'POST') {
        const body = await readJsonBody(req);
        const added = mcpResolver.addServer(body.id, body);
        return sendJson(res, 201, { server: added });
      }

      // Ops approvals: the one-tap Approve / Deny for broker actions that change something (never returns a secret)
      if (pathname === '/api/ops/pending' && method === 'GET') {
        return sendJson(res, 200, { pending: approvals.list({ pendingOnly: true }), problems: broker.problems() });
      }
      const opsAct = pathname.match(/^\/api\/ops\/([0-9a-f]{10})\/(approve|deny)$/);
      if (opsAct && method === 'POST') {
        const item = opsAct[2] === 'approve' ? approvals.approve(opsAct[1]) : approvals.deny(opsAct[1]);
        return item ? sendJson(res, 200, { approval: item }) : sendJson(res, 404, { error: 'that approval is not waiting any more' });
      }

      // Write-only Tokens API (never returns secret values)
      if (pathname === '/api/tokens' && method === 'GET') {
        return sendJson(res, 200, { tokens: tokenStore.list() });
      }
      if (pathname === '/api/tokens' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { token: tokenStore.set(body.name, body.value) });
      }
      const tokDel = pathname.match(/^\/api\/tokens\/([^/]+)$/);
      if (tokDel && method === 'DELETE') {
        return sendJson(res, 200, tokenStore.remove(decodeURIComponent(tokDel[1])));
      }

      // Schedules API
      if (pathname === '/api/schedules' && method === 'GET') {
        return sendJson(res, 200, { schedules: schedules.list() });
      }
      if (pathname === '/api/schedules' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { schedule: schedules.add(body) });
      }
      const schMatch = pathname.match(/^\/api\/schedules\/([^/]+)(?:\/(run))?$/);
      if (schMatch) {
        const sid = decodeURIComponent(schMatch[1]);
        const sub = schMatch[2] || '';
        if (sub === 'run' && method === 'POST') {
          return sendJson(res, 200, { schedule: await schedules.runNow(sid) });
        }
        if (!sub && method === 'PATCH') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, { schedule: schedules.setPaused(sid, body.paused) });
        }
        if (!sub && method === 'DELETE') {
          return sendJson(res, 200, schedules.remove(sid));
        }
      }

      // Voice TTS API (provider-neutral: ElevenLabs -> optional self-hosted -> browser fallback)
      if (pathname === '/api/voice/speak/config' && method === 'GET') {
        return sendJson(res, 200, speakService.getPublicConfig());
      }
      if (pathname === '/api/voice/speak' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await speakService.synthesize({
          text: body?.text,
          replyId: body?.replyId,
          speed: body?.speed,
          voiceId: body?.voiceId,
          mood: body?.mood,
          stream: body?.stream === true,
        });
        if (result.ok) {
          res.writeHead(200, {
            'content-type': result.contentType || 'audio/mpeg',
            'cache-control': 'no-store',
            'x-voice-provider': result.provider,
            ...(result.stream ? { 'x-voice-sample-rate': String(result.sampleRate) } : {}),
            ...(result.budgetRemaining != null ? { 'x-voice-budget-remaining': String(result.budgetRemaining) } : {}),
          });
          // A listener who hangs up (or presses stop) closes the upstream stream too.
          if (result.stream) pipeline(result.stream, res, () => {});
          else res.end(result.audio);
          return;
        }
        return sendJson(res, result.status || 503, {
          ok: false,
          fallback: result.fallback,
          code: result.code,
          provider: result.provider,
          providerStatus: result.providerStatus,
          reason: result.reason,
          ...(result.budgetChars != null ? { budgetChars: result.budgetChars, usedChars: result.usedChars } : {}),
        });
      }

      // Dictation cleanup and spoken commands for the web mic (the phone path runs the same code in /phone/ask)
      if (pathname === '/api/voice/stt/status' && method === 'GET') return sendJson(res, 200, sttProxy.status());
      if (pathname === '/api/voice/command' && method === 'POST') {
        const body = await readJsonBody(req);
        const out = await voiceControl.handle(String(body?.text ?? ''), { source: 'web', scopeId: typeof body?.scopeId === 'string' ? body.scopeId : 'voice' });
        return sendJson(res, 200, out);
      }
      if (pathname === '/api/voice/clean' && method === 'POST') {
        const body = await readJsonBody(req);
        const raw = String(body?.text ?? '');
        const rulesText = cleanDictation(raw, { terminal: body?.terminal !== false });
        // The grammar pass uses only the local model (never a cloud engine), and only when the page asks for it.
        let result = { text: rulesText, polished: false };
        if (body?.polish === true && cfg.neon.localModel?.baseUrl) {
          result = await polishDictation(rulesText, { localModel: cfg.neon.localModel });
        }
        return sendJson(res, 200, { text: result.text, rulesText, polished: Boolean(result.polished) });
      }

      // Soul & Home Layout API
      if (pathname === '/api/soul' && method === 'GET') {
        return sendJson(res, 200, { soul: soulHome.getSoul(), layout: soulHome.getHomeLayout() });
      }
      if (pathname === '/api/soul' && method === 'PUT') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { soul: soulHome.setSoul(body.soul) });
      }

      // Memory Curator API (wired directly to live memq/qmd)
      if (pathname === '/api/memory/health' && method === 'GET') {
        return sendJson(res, 200, await memoryClient.health());
      }
      if (pathname === '/api/memory/pending' && method === 'GET') {
        const out = await memoryClient.curator('list');
        return sendJson(res, out.ok ? 200 : 502, out);
      }
      if (pathname === '/api/memory/approve' && method === 'POST') {
        const body = await readJsonBody(req);
        const out = await memoryClient.curator('approve', body);
        return sendJson(res, out.ok ? 200 : 502, out);
      }
      if (pathname === '/api/memory/file-all' && method === 'POST') {
        const out = await memoryClient.curator('file-all', {}, 120_000); // one commit, but the queue can be long
        return sendJson(res, out.ok ? 200 : 502, out);
      }
      if (pathname === '/api/memory/reject' && method === 'POST') {
        const body = await readJsonBody(req);
        const out = await memoryClient.curator('reject', body);
        return sendJson(res, out.ok ? 200 : 502, out);
      }

      // Sessions API
      const sessMatch = pathname.match(/^\/api\/sessions\/([^/]+)(?:\/(send|prefs|cancel|new))?$/);
      if (sessMatch) {
        const scopeId = checkScope(decodeURIComponent(sessMatch[1]));
        const action = sessMatch[2] || '';
        const mgr = getWiredSession(scopeId);

        if (!action && method === 'GET') {
          const activeMcps = Object.keys(
            mcpResolver.resolveFor({
              page: mgr.page,
              project: mgr.project,
              serverBaseUrl,
              scopeId,
              engineTier: mgr.state.localOnly ? 'local' : 'frontier',
              localOnly: mgr.state.localOnly,
            })
          );
          return sendJson(res, 200, {
            state: mgr.getState(),
            mcps: activeMcps,
            events: mgr.recentEvents(100),
          });
        }
        if (action === 'send' && method === 'POST') {
          const body = await readJsonBody(req);
          // Fire async so UI streams live over SSE, returning immediately or awaiting?
          // Awaiting returns the final event cleanly; SSE still streams every delta in real time!
          try {
            const result = await mgr.send(body.text, { engine: body.engine, mode: body.mode, attachments: body.attachments, delivery: body.delivery });
            return sendJson(res, 200, result);
          } catch (err) {
            return sendJson(res, err.status || 400, { error: err.message, ...(err.code ? { code: err.code } : {}) });
          }
        }
        if (action === 'prefs' && method === 'POST') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, { state: mgr.setPreferences(body) });
        }
        if (action === 'cancel' && method === 'POST') {
          return sendJson(res, 200, { cancelled: mgr.cancelActive() });
        }
        if (action === 'new' && method === 'POST') {
          return sendJson(res, 200, { state: await mgr.closeSegment('user_new') });
        }
      }

      // Projects API
      if (pathname === '/api/projects' && method === 'GET') {
        const pendingTaps = approvals.list({ pendingOnly: true });
        const list = projectRegistry.list().map((p) => ({
          ...p,
          git: getGitState(p.path),
          activeJobs: jobs.list(p.id).filter((j) => j.status === 'running').length,
          pendingApprovals: pendingTaps.filter((a) => a.project === p.id).length,
          plan: plans.summaryFor(p.id),
        }));
        return sendJson(res, 200, { projects: list });
      }
      if (pathname === '/api/projects' && method === 'POST') {
        const body = await readJsonBody(req);
        const proj = projectRegistry.add(body);
        return sendJson(res, 201, { project: proj });
      }

      const projMatch = pathname.match(/^\/api\/projects\/([^/]+)(?:\/(state|checklist|jobs|plan))?(?:\/([^/]+))?(?:\/(cancel|diff|merge|discard))?$/);
      if (projMatch) {
        const pid = decodeURIComponent(projMatch[1]);
        const sub = projMatch[2] || '';
        const itemId = projMatch[3] ? decodeURIComponent(projMatch[3]) : null;
        const jobAction = projMatch[4] || '';

        if (!sub && method === 'PATCH') {
          const body = await readJsonBody(req);
          const updated = projectRegistry.update(pid, body);
          // Refresh cached session project reference and sync localOnly default if loaded
          if (sessionHub.sessions.has(`proj-${pid}`)) {
            const projMgr = sessionHub.sessions.get(`proj-${pid}`);
            projMgr.project = updated;
            if (typeof body.localOnly === 'boolean') {
              projMgr.setPreferences({ localOnly: updated.localOnly });
            }
          }
          return sendJson(res, 200, { project: updated });
        }

        if (sub === 'state' && method === 'GET') {
          const proj = projectRegistry.get(pid);
          if (!proj) return sendJson(res, 404, { error: `Unknown project: ${pid}` });
          return sendJson(res, 200, {
            project: proj,
            git: getGitState(proj.path),
            checklist: checklists.list(pid),
            plan: plans.getCurrent(pid),
            jobs: jobs.list(pid),
          });
        }

        if (sub === 'plan') {
          const proj = projectRegistry.get(pid);
          if (!proj) return sendJson(res, 404, { error: `Unknown project: ${pid}` });
          if (!itemId && method === 'GET') {
            const doc = plans.get(pid);
            return sendJson(res, 200, {
              plan: doc.current,
              archive: doc.archive,
              git: getGitState(proj.path),
              project: proj,
            });
          }
          if (!itemId && method === 'PUT') {
            const body = await readJsonBody(req);
            const plan = plans.set(pid, { ...body, updatedBy: body.updatedBy || 'user' });
            return sendJson(res, 200, { plan });
          }
          if (!itemId && method === 'PATCH') {
            const body = await readJsonBody(req);
            const plan = (body.stepId != null || body.stepNumber != null || body.index != null)
              ? plans.updateStep(pid, { ...body, updatedBy: body.updatedBy || 'user' })
              : plans.patch(pid, { ...body, updatedBy: body.updatedBy || 'user' });
            return sendJson(res, 200, { plan });
          }
          if ((!itemId && method === 'DELETE') || (itemId === 'archive' && method === 'POST')) {
            const doc = plans.archive(pid);
            return sendJson(res, 200, { plan: doc.current, archive: doc.archive });
          }
          if (itemId === 'restore' && method === 'POST') {
            const body = await readJsonBody(req);
            const plan = plans.restore(pid, body.planId);
            return sendJson(res, 200, { plan });
          }
          if (itemId === 'approve' && method === 'POST') {
            const body = await readJsonBody(req);
            const cur = plans.getCurrent(pid);
            if (!cur) return sendJson(res, 404, { error: 'No active plan to approve' });
            const engine = body.engine || cur.engine || 'auto';
            if (engine !== 'auto' && engine !== 'local' && !registry.getSpec(engine)) return sendJson(res, 400, { error: `Unknown engine: ${engine}` });
            if (registry.getSpec(engine)?.enabled === false) return sendJson(res, 400, { error: `Engine is disabled: ${engine}` });
            const project = projectRegistry.get(pid);
            if (project?.localOnly && !['auto', 'local'].includes(engine) && registry.getSpec(engine)?.tier !== 'local') return sendJson(res, 400, { error: 'This project requires a local engine' });
            plans.patch(pid, { engine });
            const mode = body.mode === 'branch' ? 'branch' : 'chat';
            const chatPrompt = plans.formatForBuildPrompt(cur);
            if (mode === 'branch') {
              const job = jobs.start({
                projectId: pid,
                title: cur.title,
                prompt: chatPrompt,
                engine,
                inPlace: Boolean(body.inPlace),
              });
              const updated = plans.setStatus(pid, 'building', 'user');
              return sendJson(res, 200, { plan: updated, job, chatPrompt, engine });
            }
            const updated = plans.setStatus(pid, 'approved', 'user');
            return sendJson(res, 200, { plan: updated, chatPrompt, engine });
          }
        }

        if (sub === 'checklist') {
          if (method === 'GET') return sendJson(res, 200, { items: checklists.list(pid) });
          if (method === 'POST') {
            const body = await readJsonBody(req);
            return sendJson(res, 201, { item: checklists.add(pid, body.text) });
          }
          if (itemId && method === 'PATCH') {
            const body = await readJsonBody(req);
            if (typeof body.text === 'string' && body.text.trim()) {
              return sendJson(res, 200, { item: checklists.edit(pid, itemId, body.text) });
            }
            return sendJson(res, 200, { item: checklists.toggle(pid, itemId, body.done) });
          }
          if (itemId && method === 'DELETE') {
            return sendJson(res, 200, { items: checklists.remove(pid, itemId) });
          }
        }

        if (sub === 'jobs') {
          if (!itemId && method === 'GET') return sendJson(res, 200, { jobs: jobs.list(pid) });
          if (!itemId && method === 'POST') {
            const body = await readJsonBody(req);
            const job = jobs.start({
              projectId: pid,
              title: body.title,
              prompt: body.prompt,
              engine: body.engine || 'auto',
              inPlace: Boolean(body.inPlace),
            });
            return sendJson(res, 201, { job });
          }
          if (itemId && jobAction === 'cancel' && method === 'POST') {
            return sendJson(res, 200, { job: jobs.cancel(pid, itemId) });
          }
          if (itemId && jobAction === 'diff' && method === 'GET') {
            return sendJson(res, 200, jobs.diff(pid, itemId));
          }
          if (itemId && jobAction === 'merge' && method === 'POST') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, { job: jobs.merge(pid, itemId, body.commitMessage) });
          }
          if (itemId && jobAction === 'discard' && method === 'POST') {
            return sendJson(res, 200, { job: jobs.discard(pid, itemId) });
          }
        }
      }

      // Legacy Neon UI compatibility routes (/auth/me, /home, /chat/*, /sessions/*, /projects*, /pipeline/jobs*)
      if (await handleLegacyUi(req, res, urlObj, { authUser })) {
        return;
      }

      // The Ambient UI (web/ui/ambient/index.html) is the default page. The classic shell (web/ui/index.html) stays
      // at /classic as the way back, and /?bare=1 keeps serving it because the desktop tray's chat window is built on it.
      const sendClassicShell = () => {
        const htmlPath = path.join(REAL_NEON_WEB, 'index.html');
        if (!fs.existsSync(htmlPath)) return false;
        let html = fs.readFileSync(htmlPath, 'utf8');
        html = html.replace('</body>', '<script src="/v1-controls.js"></script>\n<script src="/voice-control.js"></script>\n<script src="/voice-stt.js"></script>\n</body>');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
        return true;
      };
      const sendAmbientShell = () => {
        const htmlPath = path.join(REAL_NEON_WEB, 'ambient', 'index.html');
        if (!fs.existsSync(htmlPath)) return false;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(htmlPath).pipe(res);
        return true;
      };
      if ((pathname === '/' || pathname === '/index.html') && method === 'GET') {
        const bare = urlObj.searchParams.get('bare') === '1';
        if (!bare && sendAmbientShell()) return;
        if (sendClassicShell()) return;
      }
      if ((pathname === '/classic' || pathname === '/classic/') && method === 'GET' && sendClassicShell()) {
        return;
      }
      if ((pathname === '/ambient' || pathname === '/ambient/') && method === 'GET' && sendAmbientShell()) {
        return;
      }

      if (pathname === '/settings.js' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(path.join(WEB_DIR, 'settings-v1.js')).pipe(res);
        return;
      }

      if (pathname === '/voice-control.js' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(path.join(WEB_DIR, 'voice-control.js')).pipe(res);
        return;
      }

      if (pathname === '/voice-stt.js' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(path.join(WEB_DIR, 'voice-stt.js')).pipe(res);
        return;
      }

      if (pathname === '/v1-controls.js' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(path.join(WEB_DIR, 'v1-controls.js')).pipe(res);
        return;
      }

      // Remove "Plans and goals" cleanly from Android radial nav so fan angles stay evenly balanced
      if (pathname === '/shell.js' && method === 'GET') {
        const shellPath = path.join(REAL_NEON_WEB, 'shell.js');
        if (fs.existsSync(shellPath)) {
          let js = fs.readFileSync(shellPath, 'utf8');
          js = js.replace("['plans', '⚑', 'Plans and goals'], ", '');
          res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
          res.end(js);
          return;
        }
      }

      // Neon 1.0 enhanced chat overlay (inline composer + chronological split bubbles & collapsible action groups)
      if (pathname === '/overlay.js' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(path.join(WEB_DIR, 'overlay-v1.js')).pipe(res);
        return;
      }

      // Neon 1.0 clean 5-tab Projects UI (Chat · Plan · Tasks · Preview · Terminal) + mobile left drawer
      if (pathname === '/projects.js' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        fs.createReadStream(path.join(WEB_DIR, 'projects-v1.js')).pipe(res);
        return;
      }

      // Serve the shared Neon web UI files directly from ../app/web/ (zero duplication)
      if (method === 'GET') {
        const safePath = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
        const realFull = path.join(REAL_NEON_WEB, safePath);
        if (realFull.startsWith(REAL_NEON_WEB) && fs.existsSync(realFull) && fs.statSync(realFull).isFile()) {
          const ext = path.extname(realFull);
          res.writeHead(200, {
            'content-type': MIME[ext] || 'application/octet-stream',
            'cache-control': ext === '.png' || ext === '.glb' ? 'public, max-age=3600' : 'no-store',
          });
          fs.createReadStream(realFull).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, err.status || 500, { error: err.message });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    let authUser = null;
    if (oidc) {
      authUser = oidc.userFrom(req);
      if (!authUser) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!isSameOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    if ((req.url || '').startsWith('/term')) {
      terminals.proxyUpgrade(req, socket, head);
    } else if ((req.url || '').split('?')[0] === STT_PATH) {
      sttProxy.proxyUpgrade(req, socket, head);
    } else if ((req.url || '').startsWith('/preview/')) {
      previewProxy.proxyUpgrade(req, socket, head, authUser);
    } else if (streamProxy.matches((req.url || '').split('?')[0])) {
      streamProxy.proxyUpgrade(req, socket, head);
    } else {
      socket.destroy();
    }
  });

  let quotaAbort = null;
  let quotaWarmupTimer = null;
  let quotaRefreshTimer = null;

  return {
    server,
    registry,
    router,
    quotaCollector,
    mcpResolver,
    memoryClient,
    projectRegistry,
    checklists,
    plans,
    jobs,
    nodeHub,
    tokenStore,
    broker,
    approvals,
    schedules,
    soulHome,
    terminals,
    attachments,
    sessionHub,
    speakService,
    narrationReplies,
    async start() {
      await registry.scan();
      broker.sweepTunnels().catch(() => {}); // close any database tunnel a crash left open
      schedules.start();
      if (quotaPollMs > 0) {
        quotaAbort = new AbortController();
        quotaWarmupTimer = setTimeout(() => {
          quotaWarmupTimer = null;
          router.refreshQuotas({ signal: quotaAbort?.signal }).catch(() => {});
        }, 250);
        quotaWarmupTimer.unref();
        quotaRefreshTimer = setInterval(() => {
          router.refreshQuotas({ signal: quotaAbort?.signal }).catch(() => {});
        }, quotaPollMs);
        quotaRefreshTimer.unref();
      }
      return new Promise((resolve) => {
        server.listen(listenPort, listenHost, () => {
          resolve({ port: listenPort, host: listenHost });
        });
      });
    },
    stop() {
      clearInterval(attachmentSweepTimer);
      if (quotaWarmupTimer) {
        clearTimeout(quotaWarmupTimer);
        quotaWarmupTimer = null;
      }
      if (quotaRefreshTimer) {
        clearInterval(quotaRefreshTimer);
        quotaRefreshTimer = null;
      }
      if (quotaAbort) {
        quotaAbort.abort();
        quotaAbort = null;
      }
      schedules.stop();
      terminals.stopAll();
      nodeHub.closeAll();
      speakService.close();
      for (const res of sseClients) {
        try { res.end(); } catch {}
      }
      sseClients.clear();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
