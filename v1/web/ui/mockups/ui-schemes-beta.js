// Neon Ambient UI — Beta-Readiness & Parity Modules (Steps 2–8)
// Modular builders and state helpers imported by ui-schemes-app.js.

import { buildProjectSidebar, orderedProjects, recentProjects } from './project-sidebar.js';

export const ENGINE_OPTIONS = [
  { id: 'auto',     label: 'Auto · Neon',         short: 'Auto',     sub: 'Frontier for plans, Quick Lane for checks', kind: 'run' },
  { id: 'frontier', label: 'Frontier · High',     short: 'Frontier', sub: 'Deep reasoning, architecture, and tricky fixes', kind: 'accent' },
  { id: 'quick',    label: 'Quick Lane',          short: 'Quick',    sub: 'Low-latency everyday replies and lookups', kind: 'plan' },
  { id: 'local',    label: 'Strata MI50 · Local', short: 'Local',    sub: 'Private 32 GB VRAM local GPU — never leaves LAN', kind: 'need' },
];

export const SETTINGS_TABS = [
  { id: 'engines',   ico: '⚡', label: 'Engines',           sub: 'Routing, fallbacks & diagnostics' },
  { id: 'devices',   ico: '📱', label: 'Devices & pairing', sub: 'Phone, host & GPU nodes' },
  { id: 'memory',    ico: '◈', label: 'Memory inbox',      sub: 'Curator review & QMD index' },
  { id: 'mcps',      ico: '◫', label: 'MCPs',              sub: 'Tool servers & bridges' },
  { id: 'tokens',    ico: '🔑', label: 'Tokens',            sub: 'Masked vault & rotation' },
  { id: 'schedules', ico: '⏱', label: 'Schedules',         sub: 'Recurring watches & crons' },
  { id: 'soul',      ico: '✦', label: 'Soul & Home',       sub: 'Voice, cards & 3D sanctuary' },
];

export const WORKBENCH_GROUPS = [
  {
    label: 'Build & Preview',
    items: [
      { id: 'previews', ico: '◈', label: 'Live Previews',    short: 'Previews', sub: 'Dev servers · hot reload', note: 'Active local & LAN previews inside unified Neon chrome — test changes without juggling browser tabs.' },
      { id: 'mockups',  ico: '◫', label: 'UI Mockups',       short: 'Mockups',  sub: 'Schemes · 3D sanctuary',   note: 'Interactive layout mockups, component previews, and Neon 3D stage experiments.' },
      { id: 'dev-env',  ico: '⌘', label: 'Dev Environments', short: 'Dev Env',  sub: 'Code · Strata · Blender',  note: 'Live workspaces, local worker nodes, and host bridges managed from one place.' },
    ],
  },
  {
    label: 'Docs & Work',
    items: [
      { id: 'genoffice', ico: '✎', label: 'GenOffice',     short: 'GenOffice', sub: 'Docs · Writing · Grading', note: 'Unified GenOffice suite — Writing and Grading are folded directly into GenOffice with Nextcloud ~/Writing mounted.' },
      { id: 'money',     ico: '◎', label: 'Money Matters', short: 'Money',     sub: 'Finance · SSO frame',      note: 'Embedded finance dashboard and accounts workspace (SSO protected).' },
    ],
  },
  {
    label: 'Systems',
    items: [
      { id: 'terminal', ico: '▸', label: 'Host Terminals', short: 'Terminal', sub: 'Primary · Ops · GPU node', note: 'Direct interactive host shells inheriting unified Neon theme tokens with zero mismatched chrome.' },
    ],
  },
];

export function initBetaState(appState) {
  // Step 2: Trust, Stall Recovery & Approval Safety
  appState.runSteps = [
    { label: 'Inspecting workspace git status & branch state', status: 'done' },
    { label: 'Running layout & contrast parity checks', status: 'active' },
    { label: 'Preparing structured summary & diff preview', status: 'pending' },
  ];
  appState.runStepIdx = 1;
  appState.runHeartbeatAt = null;
  appState.runStalled = false;
  appState.runStallReason = '';
  appState.simulateNextSendFail = false;
  appState.sseReconnectAttempt = 1;
  appState.authReauthOpen = false;
  appState.signedOut = false;
  appState.activityDrawerOpen = false;
  appState.activityFilter = 'all';
  appState.activityLog = [
    { id: 'act-1', time: '2m ago',  kind: 'runs',      title: 'Kyutai STT latency check passed', detail: '257 ms end-of-speech on GPU node (54% VRAM)', page: 'home' },
    { id: 'act-2', time: '6m ago',  kind: 'runs',      title: 'Phone voice catch-up synced', detail: 'HomeBase 3 armed home · 182 entities online', page: 'chat', threadId: 't-voice-phone' },
    { id: 'act-3', time: '14m ago', kind: 'approvals', title: '3 memory notes proposed by curator', detail: 'Waiting in Memory inbox (vault/neon)', page: 'settings', settingsTab: 'memory' },
    { id: 'act-4', time: '22m ago', kind: 'runs',      title: 'Branch job neon/job-ambient-parity ready', detail: '6 files changed · awaiting merge review in Projects', page: 'projects', projectId: 'neon' },
    { id: 'act-5', time: '41m ago', kind: 'system',    title: 'OIDC session refreshed via Authelia', detail: 'alex@example.com · valid 12h', page: 'settings', settingsTab: 'devices' },
    { id: 'act-6', time: '1h ago',  kind: 'approvals', title: 'Approved voice v4 Turbo rollout', detail: 'Applied to Android 1.0.2 staging build', page: 'projects', projectId: 'neon' },
  ];

  // Enrich Needs You items with command/diff inspect data and decision state
  const needExtras = {
    n1: {
      inspectType: 'command',
      inspectTitle: 'Release command · android-release-1.0.2',
      inspectContent:
        '$ ./gradlew assembleRelease && apksigner verify app-release.apk\n' +
        'SHA-256: 9f4c2b81e7a0...38d1 (verified)\n' +
        '$ scp app-release.apk server:/srv/neon/downloads/neon-1.0.2.apk\n' +
        'Target: 1 paired Android device (Pixel · 1.0.1 -> 1.0.2)',
    },
    n2: {
      inspectType: 'diff',
      inspectTitle: 'Proposed diff · vault/neon/ambient-sanctuary.md',
      inspectContent:
        '--- vault/neon/ambient-sanctuary.md\n' +
        '+++ vault/neon/ambient-sanctuary.md\n' +
        '@@ -14,2 +14,5 @@\n' +
        ' - Default mode on Home/Chat is Neon present (36.5/63.5 split).\n' +
        '+- Top-bar toggle reads "Neon present" / "Neon hidden" (v39/v44).\n' +
        '+- Draggable desktop divider persists Sanctuary / Work / Full presets.\n' +
        '+- Local worker (Strata MI50) handles mechanical scouting first.',
    },
    n3: {
      inspectType: 'command',
      inspectTitle: 'Watch retry · host-gpu nightly-snapshot',
      inspectContent:
        '$ systemctl restart neon-backup-nas.mount\n' +
        '$ restic -r sftp:nas:/backups/gpu backup /srv/neon --tag nightly\n' +
        'Last error: mount.nfs timed out after 30s (NAS woke 4s later)',
    },
    n4: {
      inspectType: 'diff',
      inspectTitle: 'Email preview · Tenant HVAC Notice (Rental)',
      inspectContent:
        'To: tenants@oakridge-unit-2.example\n' +
        'Subject: Spring HVAC Maintenance Window\n' +
        '--- draft\n' +
        '+Hi Alex & Jordan,\n' +
        '+Our seasonal HVAC inspection is set for Tuesday between 10 AM and 12 PM.\n' +
        '+Reply here if another window works better this week.\n' +
        '+— Alex',
    },
  };
  appState.needs.forEach((n) => {
    const extra = needExtras[n.id];
    if (extra) Object.assign(n, extra);
    n.decision = null;
    n.snoozedUntil = null;
  });

  // Step 3: Full Settings Parity & Account Chrome
  appState.activeSettingsTab = 'engines';
  appState.accountMenuOpen = false;
  appState.firstRunOnboarding = false;
  appState.firstRunStep = 1;
  appState.pairingCode = '482-917';
  appState.userIdentity = {
    name: 'Alex',
    email: 'alex@example.com',
    initials: 'A',
    provider: 'Authelia OIDC',
    sessionAge: 'Signed in 41m ago',
  };
  appState.settingsData = {
    engineRoles: [
      { id: 'chat',   role: 'Primary Chat',      engine: 'Auto · Neon',         fallback: 'Quick Lane -> Strata MI50', latency: '420 ms', status: 'Healthy', kind: 'run' },
      { id: 'plan',   role: 'Plan & Deep Work',  engine: 'Frontier · High',     fallback: 'Auto · Neon',               latency: '1.1 s',  status: 'Healthy', kind: 'accent' },
      { id: 'worker', role: 'Local Grunt Worker',engine: 'Strata MI50 · OpenCode',fallback: 'None (LAN only)',          latency: '185 ms', status: 'Standby', kind: 'plan' },
      { id: 'stt',    role: 'Streaming STT',     engine: 'Kyutai 1B · GPU Node',fallback: 'Browser WebSpeech',         latency: '257 ms', status: 'Live',    kind: 'run' },
    ],
    devices: [
      { id: 'dev-phone', name: 'Alex’s Phone (Android 1.0.2)', kind: 'Phone',  host: 'ws://neon.lan:8900/phone', status: 'Online',  lastSeen: 'Active now',    battery: '82%' },
      { id: 'dev-server',  name: 'Primary Host (server)',           kind: 'Server', host: 'neon.lan:8900',            status: 'Online',  lastSeen: 'Up 19d 4h',     battery: 'AC' },
      { id: 'dev-gpu',   name: 'Strata GPU Node (MI50)',        kind: 'Worker', host: 'gpu.lan:11434',           status: 'Standby', lastSeen: '2m ago · 46°C', battery: '54% VRAM' },
      { id: 'dev-pc',    name: 'Workstation PC Node',           kind: 'Bridge', host: 'pc_node · Blender MCP',          status: 'Online',  lastSeen: '5m ago',        battery: 'AC' },
    ],
    memoryInbox: [
      { id: 'mem-1', wing: 'vault/neon',   room: 'ui-architecture', title: 'Ambient top-bar toggle uses "Neon present" / "Neon hidden"', snippet: 'Confirmed by Alex on Dec 17: replace "Voice Work" phrasing everywhere.', confidence: '98%', status: 'pending' },
      { id: 'mem-2', wing: 'vault/neon',   room: 'voice-pipeline',  title: 'Kyutai 1B streaming STT runs at ~257 ms on local GPU box', snippet: 'Measured across 14 live phone turns with zero buffer drops.', confidence: '95%', status: 'pending' },
      { id: 'mem-3', wing: 'vault/home',   room: 'security',        title: 'HomeBase 3 stays armed_home during weekday work hours', snippet: '182 entities synced via local Eufy + Home Assistant bridge.', confidence: '91%', status: 'pending' },
    ],
    qmdStats: { chunks: 1248, files: 142, lastIndexed: '14m ago', status: 'Synced' },
    mcps: [
      { id: 'mcp-core',   name: 'neon_core',    scope: 'Built-in', tools: 3,  enabled: true,  status: 'Connected', detail: 'conversation_history, project_plan, local_worker' },
      { id: 'mcp-memr',   name: 'memory_read',  scope: 'QMD HTTP', tools: 4,  enabled: true,  status: 'Connected', detail: 'Unified semantic memory query & multi_get on :8995' },
      { id: 'mcp-memw',   name: 'memory_write', scope: 'MemQ',     tools: 2,  enabled: true,  status: 'Connected', detail: 'memory_propose & memory_pending curator queue' },
      { id: 'mcp-ops',    name: 'ops',          scope: 'Broker',   tools: 3,  enabled: true,  status: 'Connected', detail: 'Credential-injected railway-api, github, sudo with approval gate' },
      { id: 'mcp-blend',  name: 'blender',      scope: 'Project',  tools: 20, enabled: true,  status: 'Connected', detail: '3D viewport, rig inspection & GLB export bridge' },
      { id: 'mcp-pc',     name: 'pc_node',      scope: 'Project',  tools: 6,  enabled: true,  status: 'Connected', detail: 'Remote workstation file & process helper' },
      { id: 'mcp-ha',     name: 'home_assistant',scope: 'Home',    tools: 9,  enabled: false, status: 'Paused',    detail: 'HA + Eufy entity inspection & guarded controls' },
    ],
    tokens: [
      { id: 'tok-1', name: 'ELEVENLABS_API_KEY',    masked: 'sk_••••••••••••8f2a', scope: 'Voice TTS',    rotated: '12d ago', status: 'Active' },
      { id: 'tok-2', name: 'GITHUB_TOKEN',          masked: 'ghp_•••••••••••3c91', scope: 'Ops · Push',   rotated: '24d ago', status: 'Active' },
      { id: 'tok-3', name: 'RAILWAY_API_TOKEN',     masked: 'rw_••••••••••••7d04', scope: 'Ops · Deploy', rotated: '19d ago', status: 'Active' },
      { id: 'tok-4', name: 'HOME_ASSISTANT_TOKEN',  masked: 'eyJ••••••••••••41be', scope: 'Home Watch',   rotated: '31d ago', status: 'Active' },
    ],
    schedules: [
      { id: 'sch-1', name: 'Morning HomeBase & Door Check', cron: '0 7 * * *',   nextRun: 'Tomorrow 7:00 AM', enabled: true,  lastStatus: 'OK · 0 alerts' },
      { id: 'sch-2', name: 'Nightly GPU Backup Watch',      cron: '30 2 * * *',  nextRun: 'Tonight 2:30 AM',  enabled: true,  lastStatus: 'Timed out (18m ago)' },
      { id: 'sch-3', name: 'Memory Inbox Digest',           cron: '0 18 * * 1-5',nextRun: 'Today 6:00 PM',    enabled: true,  lastStatus: 'OK · 3 proposed' },
      { id: 'sch-4', name: 'Weekly Dependency Security Scan',cron: '0 9 * * 0',  nextRun: 'Sun 9:00 AM',      enabled: false, lastStatus: 'Paused' },
    ],
  };

  // Step 4: Full Projects & Branch-Job Loop
  appState.projectTab = 'plan'; // 'plan' | 'chat' | 'checklist' | 'branch' | 'settings'
  appState.newProjectOpen = false;
  const projectExtras = {
    neon: {
      repoPath: '/home/user/neon',
      previewUrl: 'http://neon.lan:8900/mockups/ui-schemes.html',
      localOnly: false,
      planStatus: 'building',
      openQuestions: [
        'Keep Sanctuary 36/64 as the default desktop split on Home and Chat?',
      ],
      chatMessages: [
        { id: 'pm-n1', role: 'me', text: 'Make sure the beta mockup covers all 7 Settings tabs and mobile terminal copy.' },
        { id: 'pm-n2', role: 'neon', engine: 'Auto · Neon', meta: 'Project · Neon', text: 'On it. All 7 Settings tabs, draggable split presets, and the 1-tap mobile terminal copy sheet are scoped into the active plan.' },
      ],
      branchJob: {
        id: 'job-20261217-beta',
        branch: 'beta-readiness',
        base: 'main',
        status: 'ready', // 'running' | 'ready' | 'merged' | 'discarded' | 'cancelled'
        startedAgo: '14m ago',
        filesChanged: 4,
        insertions: 682,
        deletions: 44,
        steps: [
          { text: 'Checkpoint dirty working tree & create branch', done: true },
          { text: 'Build trust, Settings parity, Projects & Chat UX', done: true },
          { text: 'Verify Desktop, Tablet & Mobile on preview server', done: false },
        ],
        diff:
          'diff --git a/v1/web/ui/mockups/ui-schemes-app.js b/v1/web/ui/mockups/ui-schemes-app.js\n' +
          '@@ -4238,6 +4238,14 @@ function renderAmbientDesktop() {\n' +
          '-  title: "Voice Work mode",\n' +
          '+  title: "Hide Neon for full-width workspace (Neon hidden)",\n' +
          '+  buildSplitPresetsBar(),\n' +
          '+  buildAccountIdentityChip(),\n' +
          'diff --git a/v1/web/ui/mockups/ui-schemes-stage.js b/v1/web/ui/mockups/ui-schemes-stage.js\n' +
          '@@ -355,2 +355,9 @@ export class NeonSpatialStage {\n' +
          '+  document.addEventListener("visibilitychange", () => this._syncLoopState());\n' +
          '+  // Stops requestAnimationFrame loop completely while tab is hidden',
      },
    },
    rental: {
      repoPath: '/home/user/rental',
      previewUrl: 'http://localhost:8912',
      localOnly: true,
      planStatus: 'draft',
      openQuestions: [
        'Should the HVAC inspection window be Tuesday 10 AM–12 PM or Wednesday 2 PM–4 PM?',
      ],
      chatMessages: [
        { id: 'pm-r1', role: 'me', text: 'Keep all tenant drafts local-only and never send without my tap.' },
        { id: 'pm-r2', role: 'neon', engine: 'Private · Local GPU', privateOnly: true, meta: 'Project · Rental', text: 'Locked to Local-only mode. The HVAC notice stays in Needs You until you tap Approve.' },
      ],
      branchJob: {
        id: 'job-20261216-hvac',
        branch: 'neon/tenant-notice-spring',
        base: 'main',
        status: 'ready',
        startedAgo: '2h ago',
        filesChanged: 2,
        insertions: 48,
        deletions: 12,
        steps: [
          { text: 'Update spring HVAC inspection template', done: true },
          { text: 'Await owner approval before sending', done: false },
        ],
        diff:
          'diff --git a/notices/spring-hvac.md b/notices/spring-hvac.md\n' +
          '@@ -1,3 +1,5 @@\n' +
          '-Scheduled for March.\n' +
          '+Scheduled for Tuesday 10:00 AM – 12:00 PM.\n' +
          '+Reply directly to reschedule.',
      },
    },
    homelab: {
      repoPath: '/home/user/homelab',
      previewUrl: 'http://neon.lan:8123',
      localOnly: true,
      planStatus: 'draft',
      openQuestions: ['Expose Eufy camera snapshots in Home Lab card or keep text-only status?'],
      chatMessages: [
        { id: 'pm-h1', role: 'neon', engine: 'Private · Local GPU', privateOnly: true, meta: 'Project · Home Lab', text: 'Kyutai STT is steady at 257 ms. Ready to wire the Home Assistant + Eufy MCP bridge when you approve.' },
      ],
      branchJob: null,
    },
    writing: {
      repoPath: '/home/user/Writing',
      previewUrl: 'http://localhost:6901',
      localOnly: false,
      planStatus: 'archived',
      openQuestions: [],
      chatMessages: [
        { id: 'pm-w1', role: 'neon', engine: 'Auto · Neon', meta: 'Project · Writing Suite', text: 'GenOffice KasmVNC stream and Nextcloud ~/Writing mount are active inside Workbench.' },
      ],
      branchJob: null,
    },
  };
  appState.projects.forEach((p) => {
    const extra = projectExtras[p.id] || {
      repoPath: `/home/user/${p.id}`,
      previewUrl: '',
      localOnly: false,
      planStatus: 'draft',
      openQuestions: [],
      chatMessages: [],
      branchJob: null,
    };
    Object.assign(p, extra);
  });

  // Step 5: Chat Ergonomics, Mode Controls & Attachments UX
  appState.chatMode = 'plan'; // 'plan' | 'build'
  appState.selectedEngine = 'auto'; // 'auto' | 'frontier' | 'quick' | 'local'
  appState.contextPct = 68;
  appState.editingMsgId = null;
  appState.editingMsgText = '';
  appState.lightboxAttachment = null;
  appState.chatDragOver = false;
  appState.chatScrolledUp = false;

  // Add a realistic syntax-highlighted code block + image preview to t-ambient for immediate inspection
  const ambientThread = appState.threads.find((t) => t.id === 't-ambient');
  if (ambientThread && ambientThread.messages[1]) {
    ambientThread.messages[1].codeBlocks = [
      {
        id: 'cb-1',
        lang: 'js',
        filename: 'v1/web/ui/mockups/ui-schemes-stage.js',
        code:
          '// Pause WebGL completely while browser tab is hidden\n' +
          'document.addEventListener("visibilitychange", () => {\n' +
          '  if (document.hidden) {\n' +
          '    this.renderer.setAnimationLoop(null);\n' +
          '  } else {\n' +
          '    this._prevTime = performance.now();\n' +
          '    this.renderer.setAnimationLoop((now) => this._tick(now));\n' +
          '  }\n' +
          '});',
      },
    ];
    ambientThread.messages[1].attachmentObjects = [
      {
        id: 'att-seed-1',
        name: 'sanctuary-split-preview.png',
        kind: 'image',
        size: '384 KB',
        status: 'ready',
        previewUrl: makeSamplePreviewDataUrl('Tech Sanctuary · 36/64 Split', '#0f172a', '#22d3ee'),
      },
    ];
  }
  // Keep appState.messages synced to active thread
  const activeTh = appState.threads.find((t) => t.id === appState.activeThread);
  if (activeTh) appState.messages = activeTh.messages;

  // Step 6: Real Search (⌘K) & Thread Hygiene
  appState.cmdShowStage = false;
  appState.cmdSelectedIdx = 0;
  appState.threadFilter = 'all'; // 'all' | 'unread' | 'pinned' | 'archived'
  appState.threadSearch = '';
  appState.renamingThreadId = null;
  appState.highlightMsgId = null;
  appState.vaultNotes = [
    { id: 'v1', path: 'vault/neon/ambient-sanctuary.md', wing: 'Neon', title: 'Ambient Tech Sanctuary layout & presence rules', snippet: 'Home & Chat default to Neon present (36.5/64); Projects & Workbench step out to Neon hidden full-width.' },
    { id: 'v2', path: 'vault/neon/voice-v4-turbo.md',    wing: 'Neon', title: 'Phone voice loop: Kyutai 1B STT + v4 Turbo pacer', snippet: '257 ms end-of-speech latency on local GPU node; spoken head 2–4 sentences before <<<DETAIL>>>.' },
    { id: 'v3', path: 'vault/home/homebase-schedule.md', wing: 'Home', title: 'HomeBase 3 & Eufy sensor baseline', snippet: '182 entities online across door sensors and cameras; armed_home during daytime.' },
    { id: 'v4', path: 'vault/rental/hvac-checklist.md',  wing: 'Rental', title: 'Seasonal HVAC inspection notice template', snippet: 'Always require explicit owner approval before sending any tenant notice.' },
  ];
  const threadExtras = {
    't-ambient':     { pinned: true,  archived: false, unread: 0 },
    't-voice-phone': { pinned: false, archived: false, unread: 1 },
    't-rental':      { pinned: false, archived: false, unread: 2 },
    't-apk':         { pinned: false, archived: false, unread: 0 },
    't-gpu':         { pinned: false, archived: false, unread: 0 },
  };
  appState.threads.forEach((th) => {
    Object.assign(th, threadExtras[th.id] || { pinned: false, archived: false, unread: 0 });
  });

  // Step 7: Draggable Desktop Split, Workbench Reply Drawer & Persistent Workspace State
  appState.desktopSplitPct = 36.5;
  appState.desktopSplitPreset = 'sanctuary'; // 'sanctuary' | 'work' | 'full'
  appState.replyDrawerOpen = false;
  appState.replyDrawerMessages = [];
  appState.workbenchScrollTop = {};
  appState.homeCardsScrollTop = 0;
  appState.bentoScrollTop = 0;
  appState.mobileScrollTop = {};
  appState.genOfficeDraft = 'Spring HVAC Maintenance Checklist\n\n1. Inspect heat pump condenser coils and condensate drain.\n2. Replace 20x25x4 MERV-11 air filter.\n3. Verify smart thermostat schedule and backup battery.';
  appState.previewUrlInput = 'http://neon.lan:8900/mockups/ui-schemes.html';
  appState.terminalSessions = {
    'host-primary': {
      label: 'Primary host (local)',
      lines: [
        'neon@host:~/neon$ systemctl is-active neon1.service',
        'active',
        'neon@host:~/neon$ git status -sb',
        '## beta-readiness',
        'neon@host:~/neon$ curl -sI http://127.0.0.1:8900/health | head -n 1',
        'HTTP/1.1 200 OK',
        'neon@host:~/neon$ # Session buffer persists across tab switches.',
      ],
      input: '',
    },
    'host-ops': {
      label: 'Ops node',
      lines: [
        'neon@ops:~$ uptime',
        ' 08:14:22 up 19 days,  4:12,  1 user,  load average: 0.14, 0.19, 0.16',
        'neon@ops:~$ docker ps --format "table {{.Names}}\\t{{.Status}}"',
        'NAMES         STATUS',
        'nextcloud     Up 19 days (healthy)',
        'genoffice     Up 19 days (healthy)',
        'authelia      Up 19 days (healthy)',
      ],
      input: '',
    },
    'gpu-node': {
      label: 'GPU node',
      lines: [
        'neon@gpu:~$ rocm-smi --showmemuse --showtemp',
        'GPU[0] : Temp: 46.0c | VRAM%: 54% | Model: Strata MI50 standby',
        'neon@gpu:~$ kyutai-stt --status',
        'streaming_ws: listening :8765 · avg_eos: 257ms · drops: 0',
      ],
      input: '',
    },
  };

  // Step 8: Mobile Parity, Mobile Terminal Copy & WebGL Hygiene
  appState.mobileThreadSheetOpen = false;
  appState.mobileHomeCustomizeOpen = false;
  appState.mobileTermCaptureOpen = false;
  appState.mobileTermModifiers = { ctrl: false, alt: false };
  appState.mobileKeyboardOpen = false;
  appState.reducedMotionOverride = null; // null = system preference
}

export function makeSamplePreviewDataUrl(title, bg = '#0f172a', accent = '#22d3ee') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg}"/>
        <stop offset="100%" stop-color="#1e293b"/>
      </linearGradient>
    </defs>
    <rect width="640" height="360" fill="url(#g)"/>
    <rect x="24" y="24" width="210" height="312" rx="16" fill="rgba(255,255,255,0.06)" stroke="rgba(148,163,184,0.28)"/>
    <rect x="252" y="24" width="364" height="312" rx="16" fill="rgba(15,23,42,0.55)" stroke="${accent}" stroke-opacity="0.45"/>
    <circle cx="434" cy="180" r="72" fill="${accent}" fill-opacity="0.16" stroke="${accent}" stroke-opacity="0.6"/>
    <text x="434" y="186" text-anchor="middle" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="16" font-weight="600">${title}</text>
    <text x="44" y="64" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="13">Ambient UI Preview Capture</text>
    <rect x="44" y="86" width="170" height="44" rx="10" fill="rgba(255,255,255,0.07)"/>
    <rect x="44" y="142" width="170" height="68" rx="10" fill="rgba(255,255,255,0.05)"/>
    <rect x="44" y="222" width="170" height="90" rx="10" fill="rgba(255,255,255,0.05)"/>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function logActivity(appState, { kind = 'runs', title, detail = '', page = null, projectId = null, threadId = null, settingsTab = null }) {
  appState.activityLog.unshift({
    id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    time: 'Just now',
    kind,
    title,
    detail,
    page,
    projectId,
    threadId,
    settingsTab,
  });
  if (appState.activityLog.length > 40) appState.activityLog.length = 40;
}

// ============================================================================
// STEP 2: TRUST, STALL RECOVERY & APPROVAL SAFETY
// ============================================================================

export function triggerSimulatedStall(ctx, reason = 'No tool heartbeat for 32s while running layout checks') {
  const { appState, stage, setPersonaLine, pushToast, renderApp } = ctx;
  appState.neonState = 'working';
  if (!appState.runStartedAt) appState.runStartedAt = Date.now() - 32000;
  appState.runHeartbeatAt = Date.now() - 32000;
  appState.runStalled = true;
  appState.runStallReason = reason;
  stage.setState('needs-you');
  setPersonaLine('Run appears stalled — you can Retry, Switch engine, or Reset safely.');
  logActivity(appState, { kind: 'system', title: 'Run heartbeat stalled (32s silent)', detail: reason, page: appState.page });
  pushToast({ text: 'Run stalled — choose Retry, Switch engine, or Reset.', kind: 'need', durationMs: 4500 });
  renderApp();
}

export function recoverStalledRun(ctx, action) {
  const { appState, stage, syncRunTimerForState, setPersonaLine, pushToast, renderApp } = ctx;
  appState.runStalled = false;
  appState.runStallMenuOpen = false;
  appState.runStallReason = '';
  if (action === 'retry') {
    appState.runHeartbeatAt = Date.now();
    appState.runStartedAt = Date.now();
    appState.neonState = 'working';
    syncRunTimerForState('working', 'Retrying layout & contrast checks');
    stage.setState('working');
    setPersonaLine('Retrying the stalled step with a fresh heartbeat.');
    logActivity(appState, { kind: 'runs', title: 'Retried stalled run', detail: `Engine: ${getEngineMeta(appState.selectedEngine).label}` });
    pushToast({ text: 'Run retried — fresh tool heartbeat active.', kind: 'run', durationMs: 3600 });
  } else if (action === 'switch') {
    const nextEngine = appState.selectedEngine === 'local' ? 'frontier' : 'local';
    appState.selectedEngine = nextEngine;
    const meta = getEngineMeta(nextEngine);
    appState.runHeartbeatAt = Date.now();
    appState.runStartedAt = Date.now();
    appState.neonState = 'working';
    syncRunTimerForState('working', `Resumed on ${meta.label}`);
    stage.setState('working');
    setPersonaLine(`Switched engine to ${meta.label} and resumed the run.`);
    logActivity(appState, { kind: 'runs', title: `Switched stalled run to ${meta.label}`, detail: 'Resumed at step 2/3' });
    pushToast({ text: `Switched to ${meta.label} and resumed.`, kind: 'run', durationMs: 4000 });
  } else {
    appState.neonState = 'idle';
    syncRunTimerForState('idle');
    stage.setState('idle');
    setPersonaLine('Stalled run reset cleanly. Ready for your next prompt.');
    logActivity(appState, { kind: 'system', title: 'Reset stalled run', detail: 'Returned workspace to idle' });
    pushToast({ text: 'Stalled run cancelled and reset.', kind: 'info', durationMs: 3200 });
  }
  renderApp();
}

export function getEngineMeta(engineId) {
  return ENGINE_OPTIONS.find((e) => e.id === engineId) || ENGINE_OPTIONS[0];
}

export function buildLiveRunBar(ctx, { mobile = false } = {}) {
  const { h, appState, getRunProgressLabel, bargeInStop } = ctx;
  const isBusy = appState.neonState === 'working' || appState.neonState === 'thinking';
  if (!isBusy && !appState.runStalled) return null;

  // A real run may not have reported a tool yet, so there can be no steps at all.
  const activeStep = appState.runSteps[appState.runStepIdx] || appState.runSteps[0] || { label: appState.runActivity || 'Working' };
  const stepNum = Math.min(appState.runStepIdx + 1, appState.runSteps.length);
  const eng = getEngineMeta(appState.selectedEngine);
  const hbSec = appState.runHeartbeatAt ? Math.max(0, Math.floor((Date.now() - appState.runHeartbeatAt) / 1000)) : 1;

  if (appState.runStalled) {
    return h('div', {
      class: `live-run-bar stalled ${mobile ? 'mobile' : ''}`.trim(),
      'data-live-run-bar': 'stalled',
      role: 'alert',
    },
      h('div', { class: 'live-run-main' },
        h('span', { class: 'u-dot need' }),
        h('strong', { text: `Stalled · ${eng.short}` }),
        h('span', { class: 'live-run-step', text: appState.runStallReason || `No heartbeat for ${Math.max(30, hbSec)}s on "${activeStep.label}"` }),
      ),
      h('div', { class: 'live-run-actions' },
        h('button', { class: 'u-btn sm pri', type: 'button', 'data-stall-retry': 'true', text: 'Retry', onclick: () => recoverStalledRun(ctx, 'retry') }),
        h('button', { class: 'u-btn sm', type: 'button', 'data-stall-switch': 'true', text: 'Switch engine', onclick: () => recoverStalledRun(ctx, 'switch') }),
        h('button', { class: 'u-btn sm need', type: 'button', 'data-stall-reset': 'true', text: 'Reset', onclick: () => recoverStalledRun(ctx, 'reset') }),
      ),
    );
  }

  return h('div', {
    class: `live-run-bar active ${mobile ? 'mobile' : ''}`.trim(),
    'data-live-run-bar': 'active',
    role: 'status',
  },
    h('div', { class: 'live-run-main' },
      h('span', { class: 'u-dot run pulse' }),
      h('strong', { text: appState.runSteps.length ? `Step ${stepNum}/${appState.runSteps.length}` : eng.short }),
      h('span', { class: 'live-run-step', 'data-run-step-label': 'true', text: activeStep.label }),
      h('span', { class: 'live-run-meta', 'data-run-elapsed': 'true', text: getRunProgressLabel() || 'Working… 1s' }),
      h('span', { class: 'live-run-hb', 'data-run-heartbeat': 'true', text: `heartbeat ${hbSec}s ago` }),
    ),
    h('div', { class: 'live-run-actions' },
      !mobile
        ? h('button', {
            class: 'u-btn sm',
            type: 'button',
            title: 'Simulate a 30s silent timeout to test stall recovery',
            'data-sim-stall': 'true',
            text: 'Simulate stall',
            onclick: () => triggerSimulatedStall(ctx),
          })
        : null,
      h('button', {
        class: 'u-btn sm stop',
        type: 'button',
        text: '■ Stop',
        onclick: () => bargeInStop(),
      }),
    ),
  );
}

// The run indicator as a chip inside the top banner (live mode, desktop and tablet) instead of the full-width strip
// under it. The phone has no banner and keeps the strip; the sandbox keeps its strip and its Simulate button too.
// Null when there is nothing to say: idle, or stalled — the stalled strip still owns Retry / Switch / Reset.
// The recovery menu closes on a click outside the chip or Escape. One pair of document listeners, wired the first time a
// stalled chip is drawn; they read the latest ctx because the chip is rebuilt on every redraw.
let stallMenuWired = false;
let stallMenuCtx = null;
function wireStallMenuDismiss() {
  if (stallMenuWired || typeof document === 'undefined') return;
  stallMenuWired = true;
  const close = () => {
    const c = stallMenuCtx;
    if (!c || !c.appState.runStallMenuOpen) return;
    c.appState.runStallMenuOpen = false;
    c.renderApp();
  };
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.run-chip')) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}

export function buildRunChip(ctx) {
  const { h, appState, getRunProgressLabel, formatElapsed, bargeInStop, renderApp } = ctx;
  const isBusy = appState.neonState === 'working' || appState.neonState === 'thinking';
  if (!isBusy && !appState.runStalled) return null;

  const activeStep = appState.runSteps[appState.runStepIdx] || appState.runSteps[0] || { label: appState.runActivity || 'Working' };
  const eng = getEngineMeta(appState.selectedEngine);
  const stepLabel = activeStep.label || eng.short;
  const hbSec = appState.runHeartbeatAt ? Math.max(0, Math.floor((Date.now() - appState.runHeartbeatAt) / 1000)) : 1;
  const elapsedMs = appState.runStartedAt ? Date.now() - appState.runStartedAt : 0;

  if (appState.runStalled) {
    stallMenuCtx = ctx;
    wireStallMenuDismiss();
    const menuOpen = Boolean(appState.runStallMenuOpen);
    const recover = (action) => () => recoverStalledRun(ctx, action);
    return h('div', {
      class: 'run-chip stalled',
      role: 'alert',
      'aria-label': `Run stalled on ${eng.short}`,
      'data-run-chip': 'stalled',
      tabindex: '0',
    },
      h('span', { class: 'u-dot need' }),
      h('span', { class: 'run-chip-stall-label' }, 'Stalled', h('span', { class: 'run-chip-stall-eng', text: ` · ${eng.short}` })),
      h('button', {
        class: 'u-btn run-chip-menu-btn',
        type: 'button',
        'data-stall-menu': 'true',
        'aria-haspopup': 'menu',
        'aria-expanded': String(menuOpen),
        'aria-label': 'Recovery options',
        text: '▾',
        onclick: () => { appState.runStallMenuOpen = !appState.runStallMenuOpen; renderApp(); },
      }),
      menuOpen
        ? h('div', { class: 'run-chip-menu', role: 'menu', 'data-stall-menu-panel': 'true' },
            h('button', { class: 'u-btn sm pri', type: 'button', role: 'menuitem', 'data-stall-retry': 'true', text: 'Retry', onclick: recover('retry') }),
            h('button', { class: 'u-btn sm', type: 'button', role: 'menuitem', 'data-stall-switch': 'true', text: 'Switch engine', onclick: recover('switch') }),
            h('button', { class: 'u-btn sm need', type: 'button', role: 'menuitem', 'data-stall-reset': 'true', text: 'Reset', onclick: recover('reset') }),
          )
        : // The why, on hover or focus; hidden while the menu is open so the two never overlap. The 1s updater leaves it alone.
          h('div', { class: 'run-chip-tip' },
            h('span', { class: 'run-chip-tip-eng', text: `Stalled · ${eng.short}` }),
            h('span', { class: 'run-chip-tip-meta', text: appState.runStallReason || `No heartbeat for ${Math.max(30, hbSec)}s on "${stepLabel}"` }),
          ),
    );
  }

  return h('div', {
    class: 'run-chip',
    role: 'status',
    'data-run-chip': 'active',
    tabindex: '0',
  },
    h('span', { class: 'u-dot run pulse' }),
    h('span', { class: 'run-chip-step', 'data-run-step-label': 'true', text: stepLabel }),
    h('span', { class: 'run-chip-clock', 'data-run-clock': 'true', text: formatElapsed(elapsedMs) }),
    h('button', {
      class: 'u-btn run-chip-stop',
      type: 'button',
      'aria-label': 'Stop',
      text: '■',
      onclick: () => bargeInStop(),
    }),
    // Hover or keyboard focus opens the whole line the strip used to carry. The 1s updater keeps these current.
    h('div', { class: 'run-chip-tip' },
      h('span', { class: 'run-chip-tip-eng', text: eng.short }),
      h('span', { class: 'run-chip-tip-step', 'data-run-step-label': 'true', text: stepLabel }),
      h('span', { class: 'run-chip-tip-meta', 'data-run-elapsed': 'true', text: getRunProgressLabel() || 'Working… 1s' }),
      h('span', { class: 'run-chip-tip-meta', 'data-run-heartbeat': 'true', text: `heartbeat ${hbSec}s ago` }),
    ),
  );
}

export function buildEnhancedDegradedBar(ctx) {
  const { h, appState, pushToast, renderApp } = ctx;
  const n = appState.degradedNotice;
  if (!n) return null;

  const isAuth = n.id === 'auth401';
  const isSse = n.id === 'sse';

  return h('div', {
    class: `degraded-notice-bar kind-${n.kind}`.trim(),
    'data-degraded-notice': n.id,
    role: 'status',
  },
    h('span', { class: `u-dot ${n.kind === 'need' ? 'need' : 'run'}` }),
    h('strong', { text: isSse ? `${n.title} (attempt ${appState.sseReconnectAttempt}/5)` : n.title }),
    h('span', { class: 'degraded-notice-detail', text: n.detail }),
    isAuth
      ? h('button', {
          class: 'u-btn sm need',
          type: 'button',
          'data-reauth-open': 'true',
          text: 'Sign in again',
          onclick: () => {
            appState.authReauthOpen = true;
            renderApp();
          },
        })
      : h('button', {
          class: 'u-btn sm pri',
          type: 'button',
          text: isSse ? 'Reconnect now' : 'Retry',
          onclick: () => {
            appState.degradedNotice = null;
            appState.sseReconnectAttempt = 1;
            logActivity(appState, { kind: 'system', title: isSse ? 'SSE stream reconnected' : `Recovered ${n.title}`, detail: 'Live sync healthy' });
            pushToast({ text: isSse ? 'Live SSE stream reconnected.' : 'Connection restored — primary path active.', kind: 'run', durationMs: 3600 });
            renderApp();
          },
        }),
    h('button', {
      class: 'degraded-notice-dismiss',
      type: 'button',
      'aria-label': 'Dismiss notice',
      text: '×',
      onclick: () => { appState.degradedNotice = null; renderApp(); },
    }),
  );
}

export function denyNeedItem(ctx, item, sourceEl = null) {
  const { appState, stage, syncRunTimerForState, reactTo, setPersonaLine, pushToast, renderApp, isNeonOffscreen } = ctx;
  if (!item || item.done) return;
  if (item.live && ctx.live?.home) { ctx.live.home.decide(item, 'deny', sourceEl); return; }
  item.done = true;
  item.decision = 'denied';
  const rem = appState.needs.filter((n) => !n.done).length;
  const nextState = rem === 0 ? 'idle' : 'needs-you';
  syncRunTimerForState(nextState);
  const msg = `Denied "${item.title}". Nothing executed.`;
  appState.ambientWhisperReply = msg;
  logActivity(appState, { kind: 'approvals', title: `Denied: ${item.title}`, detail: item.meta, page: 'home' });
  if (sourceEl && !isNeonOffscreen()) reactTo(sourceEl, 'inspect', msg, nextState);
  else {
    appState.neonState = nextState;
    stage.setState(nextState);
    setPersonaLine(msg);
  }
  pushToast({
    text: `Denied: ${item.title}`,
    detail: 'Action rejected — 5s to undo',
    kind: 'info',
    durationMs: 5000,
    undo: () => {
      item.done = false;
      item.decision = null;
      appState.neonState = 'needs-you';
      stage.setState('needs-you');
      renderApp();
    },
  });
}

export function snoozeNeedItem(ctx, item, sourceEl = null) {
  const { appState, stage, syncRunTimerForState, reactTo, setPersonaLine, pushToast, renderApp, isNeonOffscreen } = ctx;
  if (!item || item.done) return;
  if (item.live) { pushToast({ text: 'Snooze is not available for this item.', detail: 'Approve or deny it, or leave it waiting.', kind: 'info', durationMs: 3500 }); return; }
  item.done = true;
  item.decision = 'snoozed';
  item.snoozedUntil = '1h';
  const rem = appState.needs.filter((n) => !n.done).length;
  const nextState = rem === 0 ? 'idle' : 'needs-you';
  syncRunTimerForState(nextState);
  const msg = `Snoozed "${item.title}" for 1 hour.`;
  appState.ambientWhisperReply = msg;
  logActivity(appState, { kind: 'approvals', title: `Snoozed (1h): ${item.title}`, detail: item.meta, page: 'home' });
  if (sourceEl && !isNeonOffscreen()) reactTo(sourceEl, 'poke', msg, nextState);
  else {
    appState.neonState = nextState;
    stage.setState(nextState);
    setPersonaLine(msg);
  }
  pushToast({
    text: `Snoozed 1h: ${item.title}`,
    detail: 'Will resurface automatically',
    kind: 'info',
    durationMs: 5000,
    undo: () => {
      item.done = false;
      item.decision = null;
      item.snoozedUntil = null;
      appState.neonState = 'needs-you';
      stage.setState('needs-you');
      renderApp();
    },
  });
}

export function buildDiffOrCommandBlock(ctx, { title, type = 'command', content }) {
  const { h, pushToast } = ctx;
  const lines = String(content || '').split('\n');
  return h('div', { class: 'inspect-code-box', 'data-inspect-type': type },
    h('div', { class: 'inspect-code-head' },
      h('span', { class: 'inspect-code-title', text: title }),
      h('button', {
        class: 'msg-action-btn',
        type: 'button',
        text: 'Copy',
        onclick: (e) => {
          e.stopPropagation();
          try { navigator.clipboard?.writeText(content)?.catch?.(() => {}); } catch {}
          pushToast({ text: 'Copied inspection snippet.', kind: 'info', durationMs: 2200 });
        },
      }),
    ),
    h('pre', { class: 'inspect-code-pre' },
      lines.map((line) => {
        const cls = line.startsWith('+') && !line.startsWith('+++')
          ? 'diff-add'
          : (line.startsWith('-') && !line.startsWith('---')
              ? 'diff-del'
              : (line.startsWith('@@') || line.startsWith('diff ') ? 'diff-meta' : ''));
        return h('div', { class: `inspect-line ${cls}`.trim(), text: line });
      }),
    ),
  );
}

export function buildActivityDrawer(ctx) {
  const { h, appState, setPage, renderApp } = ctx;
  if (!appState.activityDrawerOpen) return null;

  const filters = [
    { id: 'all', label: 'All' },
    { id: 'approvals', label: 'Approvals' },
    { id: 'runs', label: 'Runs' },
    { id: 'system', label: 'System' },
  ];
  const entries = appState.activityFilter === 'all'
    ? appState.activityLog
    : appState.activityLog.filter((e) => e.kind === appState.activityFilter);

  return h('div', {
    class: 'side-drawer-backdrop',
    'data-activity-drawer': 'true',
    onclick: (e) => {
      if (e.target === e.currentTarget) {
        appState.activityDrawerOpen = false;
        renderApp();
      }
    },
  },
    h('aside', { class: 'side-drawer-panel', role: 'dialog', 'aria-label': 'Recent Activity' },
      h('div', { class: 'side-drawer-head' },
        h('div', null,
          h('strong', { text: 'Recent Activity' }),
          h('span', { class: 'side-drawer-sub', text: `${appState.activityLog.length} events · live audit trail` }),
        ),
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          text: 'Close',
          onclick: () => { appState.activityDrawerOpen = false; renderApp(); },
        }),
      ),
      h('div', { class: 'needs-filter-row' },
        filters.map((f) =>
          h('button', {
            class: `needs-filter-chip ${appState.activityFilter === f.id ? 'on' : ''}`.trim(),
            type: 'button',
            text: f.label,
            onclick: () => { appState.activityFilter = f.id; renderApp(); },
          }),
        ),
      ),
      h('div', { class: 'side-drawer-list' },
        entries.length === 0
          ? h('div', { class: 'u-empty-state' }, h('p', { text: 'No events in this filter yet.' }))
          : entries.map((ev) =>
              h('div', {
                class: `u-row ${ev.page ? 'clickable' : ''}`.trim(),
                onclick: () => {
                  if (!ev.page) return;
                  appState.activityDrawerOpen = false;
                  if (ev.projectId) appState.activeProject = ev.projectId;
                  if (ev.settingsTab) appState.activeSettingsTab = ev.settingsTab;
                  if (ev.threadId) {
                    const th = appState.threads.find((t) => t.id === ev.threadId);
                    if (th) { appState.activeThread = th.id; appState.messages = th.messages; }
                  }
                  setPage(ev.page);
                },
              },
                h('span', { class: `u-dot ${ev.kind === 'approvals' ? 'need' : (ev.kind === 'system' ? 'plan' : 'run')}` }),
                h('div', { class: 'u-row-main' },
                  h('div', { class: 'u-row-title', text: ev.title }),
                  h('div', { class: 'u-row-sub', text: `${ev.time} · ${ev.detail}` }),
                ),
              ),
            ),
      ),
    ),
  );
}

export function buildReauthModal(ctx) {
  const { h, appState, pushToast, renderApp } = ctx;
  if (!appState.authReauthOpen && !appState.signedOut) return null;

  return h('div', {
    class: 'cmd-palette-backdrop',
    'data-reauth-modal': 'true',
    onclick: (e) => {
      if (e.target === e.currentTarget && !appState.signedOut) {
        appState.authReauthOpen = false;
        renderApp();
      }
    },
  },
    h('div', { class: 'reauth-dialog', role: 'dialog', 'aria-label': 'Sign in to Neon' },
      h('div', { class: 'reauth-badge' },
        h('div', { class: 'orbital-logo', text: 'N' }),
        h('div', null,
          h('strong', { text: appState.signedOut ? 'Signed out of Neon' : 'Session expired (401)' }),
          h('p', { text: appState.signedOut ? 'Your Authelia OIDC session was cleared safely.' : 'Re-authenticate with Authelia to resume live SSE streaming and approvals.' }),
        ),
      ),
      h('div', { class: 'reauth-meta' },
        h('div', { text: `Account: ${appState.userIdentity.email}` }),
        h('div', { text: `Host: neon.lan:8900 · ${appState.userIdentity.provider}` }),
      ),
      h('div', { class: 'reauth-actions' },
        h('button', {
          class: 'u-btn pri',
          type: 'button',
          'data-reauth-submit': 'true',
          text: 'Sign in with Authelia SSO',
          onclick: () => {
            appState.authReauthOpen = false;
            appState.signedOut = false;
            if (appState.degradedNotice?.id === 'auth401') appState.degradedNotice = null;
            appState.userIdentity.sessionAge = 'Signed in just now';
            logActivity(appState, { kind: 'system', title: 'Signed in via Authelia OIDC', detail: 'Session restored · SSE stream active' });
            pushToast({ text: 'Signed back in — live session restored.', kind: 'run', durationMs: 3600 });
            renderApp();
          },
        }),
        !appState.signedOut
          ? h('button', {
              class: 'u-btn',
              type: 'button',
              text: 'Stay offline',
              onclick: () => { appState.authReauthOpen = false; renderApp(); },
            })
          : null,
      ),
    ),
  );
}


// ============================================================================
// STEP 3: FULL SETTINGS PARITY (7 TABS), ACCOUNT CHROME & FIRST-RUN ONBOARDING
// ============================================================================

export function buildAccountIdentityChip(ctx, { mobile = false } = {}) {
  const { h, appState, setPage, renderApp, pushToast, openShortcutSheet } = ctx;
  const user = appState.userIdentity;

  return h('div', { class: `account-chip-wrap ${mobile ? 'mobile' : ''}`.trim() },
    h('button', {
      class: `account-identity-chip ${appState.accountMenuOpen ? 'on' : ''}`.trim(),
      type: 'button',
      'data-account-chip': 'true',
      title: `${user.name}${user.email ? ` (${user.email})` : ''}${user.provider ? ` · ${user.provider}` : ''}`,
      onclick: (e) => {
        e.stopPropagation();
        appState.accountMenuOpen = !appState.accountMenuOpen;
        renderApp();
      },
    },
      h('span', { class: 'account-avatar', text: user.initials }),
      !mobile ? h('span', { class: 'account-name', text: user.name }) : null,
    ),
    appState.accountMenuOpen
      ? h('div', { class: 'account-popover', 'data-account-menu': 'true', role: 'menu' },
          h('div', { class: 'account-popover-head' },
            h('span', { class: 'account-avatar lg', text: user.initials }),
            h('div', null,
              h('div', { class: 'account-pop-name', text: user.name }),
              [user.email, user.provider].filter(Boolean).length
                ? h('div', { class: 'account-pop-sub', text: [user.email, user.provider].filter(Boolean).join(' · ') })
                : null,
              user.sessionAge ? h('div', { class: 'account-pop-sub', text: user.sessionAge }) : null,
            ),
          ),
          h('button', {
            class: 'account-pop-item',
            type: 'button',
            'data-activity-btn': 'true',
            text: '◷ Recent activity',
            onclick: () => {
              appState.accountMenuOpen = false;
              appState.activityDrawerOpen = true;
              renderApp();
            },
          }),
          h('button', {
            class: 'account-pop-item',
            type: 'button',
            'data-shortcuts-btn': 'true',
            text: '⌨ Keyboard & voice shortcuts',
            onclick: () => {
              appState.accountMenuOpen = false;
              renderApp();
              openShortcutSheet();
            },
          }),
          h('button', {
            class: 'account-pop-item',
            type: 'button',
            text: '📱 Devices & pairing',
            onclick: () => {
              appState.accountMenuOpen = false;
              appState.activeSettingsTab = 'devices';
              setPage('settings');
            },
          }),
          h('button', {
            class: 'account-pop-item',
            type: 'button',
            'data-preview-firstrun': 'true',
            text: appState.firstRunOnboarding ? '✓ Exit first-run preview' : '✦ Preview first-run empty state',
            onclick: () => {
              appState.accountMenuOpen = false;
              appState.firstRunOnboarding = !appState.firstRunOnboarding;
              appState.firstRunStep = 1;
              if (appState.firstRunOnboarding) setPage('home');
              else renderApp();
            },
          }),
          window.NEON_AMBIENT_LIVE
            ? h('a', { class: 'account-pop-item', href: '/classic', 'data-classic-link': 'true', text: '↩ Classic view' })
            : null,
          h('button', {
            class: 'account-pop-item danger',
            type: 'button',
            'data-signout-btn': 'true',
            text: '⎋ Sign out',
            onclick: () => {
              if (window.NEON_AMBIENT_LIVE) { location.href = '/auth/logout'; return; } // a real sign-out; the demo one only opens the sample dialog
              appState.accountMenuOpen = false;
              appState.signedOut = true;
              logActivity(appState, { kind: 'system', title: 'Signed out', detail: 'Authelia session cleared' });
              pushToast({ text: 'Signed out of Neon.', kind: 'info', durationMs: 3000 });
              renderApp();
            },
          }),
        )
      : null,
  );
}

export function buildFirstRunOnboarding(ctx, { mobile = false } = {}) {
  const { h, appState, pushToast, renderApp } = ctx;
  if (!appState.firstRunOnboarding) return null;

  const steps = [
    { num: 1, title: 'Verify primary engine', desc: 'Auto · Neon routes plans to Frontier and mechanical grunt work to Strata MI50.' },
    { num: 2, title: 'Pair your phone or node', desc: 'Enter the 6-digit pairing code in the Neon Android app or host tray.' },
    { num: 3, title: 'Choose voice & privacy defaults', desc: 'Start in Plan-First mode with Headphones voice route.' },
  ];
  const cur = appState.firstRunStep || 1;

  return h('section', { class: `u-card firstrun-card ${mobile ? 'mobile' : ''}`.trim(), 'data-firstrun-empty': 'true' },
    h('div', { class: 'u-card-head' },
      h('span', { class: 'u-dot run' }),
      h('span', { class: 'u-card-title', text: 'Welcome to Neon · First-Run Setup' }),
      h('span', { class: 'u-pill accent', text: `Step ${cur} of 3` }),
    ),
    h('div', { class: 'u-card-body' },
      h('p', { class: 'firstrun-lead', text: 'No paired devices detected yet. Connect one device or finish setup to jump straight into your workspace.' }),
      h('div', { class: 'firstrun-steps' },
        steps.map((s) =>
          h('button', {
            class: `firstrun-step-btn ${cur === s.num ? 'on' : ''} ${cur > s.num ? 'done' : ''}`.trim(),
            type: 'button',
            onclick: () => { appState.firstRunStep = s.num; renderApp(); },
          },
            h('span', { class: 'firstrun-step-num', text: cur > s.num ? '✓' : String(s.num) }),
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: s.title }),
              h('div', { class: 'u-row-sub', text: s.desc }),
            ),
          ),
        ),
      ),
      cur === 2
        ? h('div', { class: 'pairing-code-box' },
            h('div', null,
              h('div', { class: 'pairing-label', text: '6-digit device pairing code' }),
              h('div', { class: 'pairing-code', text: appState.pairingCode }),
              h('div', { class: 'u-row-sub', text: 'Expires in 9m · LAN host neon.lan:8900' }),
            ),
            h('button', {
              class: 'u-btn sm pri',
              type: 'button',
              text: 'Simulate phone paired',
              onclick: () => {
                appState.firstRunStep = 3;
                logActivity(appState, { kind: 'system', title: 'Paired Alex’s Phone (Android 1.0.2)', detail: `Code ${appState.pairingCode} confirmed` });
                pushToast({ text: 'Phone paired successfully.', kind: 'run', durationMs: 3200 });
                renderApp();
              },
            }),
          )
        : null,
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' } },
        cur < 3
          ? h('button', {
              class: 'u-btn pri',
              type: 'button',
              text: 'Continue →',
              onclick: () => { appState.firstRunStep = cur + 1; renderApp(); },
            })
          : h('button', {
              class: 'u-btn pri',
              type: 'button',
              'data-firstrun-finish': 'true',
              text: 'Finish setup & open Home',
              onclick: () => {
                appState.firstRunOnboarding = false;
                pushToast({ text: 'Setup complete — welcome home.', kind: 'run', durationMs: 3200 });
                renderApp();
              },
            }),
        h('button', {
          class: 'u-btn',
          type: 'button',
          text: 'Skip preview',
          onclick: () => { appState.firstRunOnboarding = false; renderApp(); },
        }),
      ),
    ),
  );
}

function buildSettingsTabContent(ctx, tabId, { mobile = false } = {}) {
  const {
    h, appState, renderApp, pushToast, setDegradedNotice, setModel,
    triggerPortalEntrance, triggerPortalExit, cycleVoiceRoute, openShortcutSheet, setPage,
  } = ctx;
  const sd = appState.settingsData;

  // Live mode: every tab but the soul one is built from the real server data (see ambient/live-settings.js).
  if (ctx.live?.settings && tabId !== 'soul') return ctx.live.settings.buildTab(ctx, tabId);

  if (tabId === 'engines') {
    return h('div', { class: 'settings-pane-stack' },
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' },
          h('strong', { text: 'Engine Routing & Fallback Order' }),
          h('span', { class: 'u-pill run', text: '4 paths ready' }),
        ),
        sd.engineRoles.map((row) =>
          h('div', {
            class: 'u-row clickable',
            onclick: () => {
              const idx = ENGINE_OPTIONS.findIndex((e) => e.label === row.engine);
              const next = ENGINE_OPTIONS[(idx + 1) % ENGINE_OPTIONS.length];
              row.engine = next.label;
              logActivity(appState, { kind: 'system', title: `Updated ${row.role} engine`, detail: `Now using ${next.label}`, page: 'settings', settingsTab: 'engines' });
              pushToast({ text: `${row.role} → ${next.label}`, kind: 'info', durationMs: 2600 });
              renderApp();
            },
          },
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: row.role }),
              h('div', { class: 'u-row-sub', text: `${row.engine} · Fallback: ${row.fallback}` }),
            ),
            h('span', { class: `u-pill ${row.kind}`, text: `${row.status} · ${row.latency}` }),
          ),
        ),
      ),
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' },
          h('strong', { text: 'Trust, Stall & Degraded-State Simulator' }),
          h('span', { class: 'u-pill plan', text: 'Beta diagnostics' }),
        ),
        h('p', { class: 'u-row-sub', style: { margin: '0 0 8px' }, text: 'Trigger live beta failure banners and stall recovery states without breaking the session.' }),
        h('div', { class: 'diag-btn-grid' },
          h('button', {
            class: `u-btn sm ${appState.runStalled ? 'need' : ''}`.trim(),
            type: 'button',
            'data-diag-stall': 'true',
            text: 'Silent Stall',
            onclick: () => triggerSimulatedStall(ctx),
          }),
          h('button', {
            class: `u-btn sm ${appState.degradedNotice?.id === 'sse' ? 'need' : ''}`.trim(),
            type: 'button',
            'data-diag-sse': 'true',
            text: 'SSE Reconnect',
            onclick: () => setDegradedNotice('sse'),
          }),
          h('button', {
            class: `u-btn sm ${appState.degradedNotice?.id === 'auth401' ? 'need' : ''}`.trim(),
            type: 'button',
            'data-diag-401': 'true',
            text: '401 Re-auth',
            onclick: () => setDegradedNotice('auth401'),
          }),
          h('button', {
            class: `u-btn sm ${appState.simulateNextSendFail ? 'need' : ''}`.trim(),
            type: 'button',
            'data-diag-failsend': 'true',
            text: appState.simulateNextSendFail ? 'Next send will fail ✓' : 'Fail next send',
            onclick: () => {
              appState.simulateNextSendFail = !appState.simulateNextSendFail;
              pushToast({ text: appState.simulateNextSendFail ? 'Next chat send will simulate a drop with Retry.' : 'Send failure simulation cleared.', kind: 'info', durationMs: 3200 });
              renderApp();
            },
          }),
          h('button', { class: `u-btn sm ${appState.degradedNotice?.id === 'stt' ? 'need' : ''}`.trim(), type: 'button', text: 'STT Fallback', onclick: () => setDegradedNotice('stt') }),
          h('button', { class: `u-btn sm ${appState.degradedNotice?.id === 'tts' ? 'need' : ''}`.trim(), type: 'button', text: 'TTS Fallback', onclick: () => setDegradedNotice('tts') }),
          h('button', { class: `u-btn sm ${appState.degradedNotice?.id === 'node' ? 'need' : ''}`.trim(), type: 'button', text: 'Node Offline', onclick: () => setDegradedNotice('node') }),
          h('button', {
            class: 'u-btn sm',
            type: 'button',
            text: 'Clear all',
            onclick: () => {
              appState.runStalled = false;
              appState.simulateNextSendFail = false;
              setDegradedNotice(null);
            },
          }),
        ),
      ),
    );
  }

  if (tabId === 'devices') {
    return h('div', { class: 'settings-pane-stack' },
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' },
          h('strong', { text: 'Paired Devices & Nodes' }),
          h('button', {
            class: 'u-btn sm pri',
            type: 'button',
            'data-settings-firstrun': 'true',
            text: 'Preview first-run state',
            onclick: () => { appState.firstRunOnboarding = true; appState.firstRunStep = 1; setPage('home'); },
          }),
        ),
        sd.devices.map((d) =>
          h('div', { class: 'u-row' },
            h('span', { class: `u-dot ${d.status === 'Online' ? 'run' : 'plan'}` }),
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: d.name }),
              h('div', { class: 'u-row-sub', text: `${d.kind} · ${d.host} · ${d.lastSeen} · ${d.battery}` }),
            ),
            h('span', { class: `u-pill ${d.status === 'Online' ? 'run' : 'plan'}`, text: d.status }),
          ),
        ),
      ),
      h('div', { class: 'pairing-code-box' },
        h('div', null,
          h('div', { class: 'pairing-label', text: 'Pair a new device' }),
          h('div', { class: 'pairing-code', text: appState.pairingCode }),
          h('div', { class: 'u-row-sub', text: 'Enter this 6-digit code in the Neon Android app or desktop tray agent.' }),
        ),
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          text: 'New code',
          onclick: () => {
            const a = 100 + Math.floor(Math.random() * 899);
            const b = 100 + Math.floor(Math.random() * 899);
            appState.pairingCode = `${a}-${b}`;
            pushToast({ text: `Generated fresh pairing code ${appState.pairingCode}.`, kind: 'info', durationMs: 2800 });
            renderApp();
          },
        }),
      ),
    );
  }

  if (tabId === 'memory') {
    const pendingMem = sd.memoryInbox.filter((m) => m.status === 'pending');
    return h('div', { class: 'settings-pane-stack' },
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' },
          h('strong', { text: `Memory Inbox (${pendingMem.length} proposed)` }),
          h('button', {
            class: 'u-btn sm',
            type: 'button',
            text: `Re-index QMD (${sd.qmdStats.chunks} chunks)`,
            onclick: () => {
              sd.qmdStats.lastIndexed = 'Just now';
              sd.qmdStats.chunks += 3;
              logActivity(appState, { kind: 'system', title: 'QMD memory vault re-indexed', detail: `${sd.qmdStats.chunks} chunks across ${sd.qmdStats.files} files` });
              pushToast({ text: `QMD synced · ${sd.qmdStats.chunks} chunks indexed.`, kind: 'run', durationMs: 3000 });
              renderApp();
            },
          }),
        ),
        pendingMem.length === 0
          ? h('div', { class: 'u-empty-state' },
              h('p', { text: 'Memory inbox is clear. All proposed notes reviewed.' }),
              h('button', {
                class: 'u-btn sm',
                type: 'button',
                text: 'Restore sample proposals',
                onclick: () => { sd.memoryInbox.forEach((m) => { m.status = 'pending'; }); renderApp(); },
              }),
            )
          : pendingMem.map((note) =>
              h('div', { class: 'u-row-wrap open' },
                h('div', { class: 'u-row' },
                  h('div', { class: 'u-row-main' },
                    h('div', { class: 'u-row-title', text: note.title }),
                    h('div', { class: 'u-row-sub', text: `${note.wing} / ${note.room} · confidence ${note.confidence}` }),
                  ),
                  h('div', { style: { display: 'flex', gap: '4px' } },
                    h('button', {
                      class: 'u-btn sm pri',
                      type: 'button',
                      text: 'Approve',
                      onclick: () => {
                        note.status = 'approved';
                        logActivity(appState, { kind: 'approvals', title: `Approved memory: ${note.title}`, detail: `${note.wing}/${note.room}` });
                        pushToast({
                          text: 'Saved to unified memory vault.',
                          kind: 'run',
                          durationMs: 5000,
                          undo: () => { note.status = 'pending'; renderApp(); },
                        });
                      },
                    }),
                    h('button', {
                      class: 'u-btn sm',
                      type: 'button',
                      text: 'Reject',
                      onclick: () => {
                        note.status = 'rejected';
                        pushToast({
                          text: 'Rejected memory proposal.',
                          kind: 'info',
                          durationMs: 5000,
                          undo: () => { note.status = 'pending'; renderApp(); },
                        });
                      },
                    }),
                  ),
                ),
                h('div', { class: 'u-row-expand' }, h('p', { text: note.snippet })),
              ),
            ),
      ),
    );
  }

  if (tabId === 'mcps') {
    return h('div', { class: 'settings-pane-stack' },
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' },
          h('strong', { text: 'MCP Tool Servers' }),
          h('span', { class: 'u-pill run', text: `${sd.mcps.filter((m) => m.enabled).length}/${sd.mcps.length} active` }),
        ),
        sd.mcps.map((srv) =>
          h('div', { class: 'u-row' },
            h('span', { class: `u-dot ${srv.enabled ? 'run' : 'plan'}` }),
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: `${srv.name} · ${srv.tools} tools` }),
              h('div', { class: 'u-row-sub', text: `${srv.scope} — ${srv.detail}` }),
            ),
            h('button', {
              class: `u-btn sm ${srv.enabled ? 'pri' : ''}`.trim(),
              type: 'button',
              text: srv.enabled ? 'Enabled' : 'Paused',
              onclick: () => {
                srv.enabled = !srv.enabled;
                srv.status = srv.enabled ? 'Connected' : 'Paused';
                logActivity(appState, { kind: 'system', title: `${srv.enabled ? 'Enabled' : 'Paused'} MCP ${srv.name}`, detail: `${srv.tools} tools` });
                pushToast({ text: `MCP ${srv.name} ${srv.enabled ? 'connected' : 'paused'}.`, kind: 'info', durationMs: 2600 });
                renderApp();
              },
            }),
          ),
        ),
      ),
    );
  }

  if (tabId === 'tokens') {
    return h('div', { class: 'settings-pane-stack' },
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' },
          h('strong', { text: 'Secret & Token Vault (Masked)' }),
          h('span', { class: 'u-pill accent', text: 'Broker-injected · never printed' }),
        ),
        sd.tokens.map((tok) =>
          h('div', { class: 'u-row' },
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: tok.name }),
              h('div', { class: 'u-row-sub', text: `${tok.masked} · ${tok.scope} · rotated ${tok.rotated}` }),
            ),
            h('div', { style: { display: 'flex', gap: '4px' } },
              h('button', {
                class: 'u-btn sm',
                type: 'button',
                text: 'Rotate',
                onclick: () => {
                  const hex = Math.floor(1000 + Math.random() * 8999).toString(16);
                  tok.masked = `${tok.masked.slice(0, 4)}••••••••••${hex}`;
                  tok.rotated = 'Just now';
                  logActivity(appState, { kind: 'system', title: `Rotated token ${tok.name}`, detail: `Scope: ${tok.scope}` });
                  pushToast({ text: `Rotated ${tok.name} cleanly.`, kind: 'run', durationMs: 3000 });
                  renderApp();
                },
              }),
              h('button', {
                class: 'u-btn sm need',
                type: 'button',
                text: 'Revoke',
                onclick: () => {
                  const idx = sd.tokens.indexOf(tok);
                  sd.tokens = sd.tokens.filter((x) => x.id !== tok.id);
                  pushToast({
                    text: `Revoked ${tok.name}.`,
                    kind: 'need',
                    durationMs: 5000,
                    undo: () => { sd.tokens.splice(idx, 0, tok); renderApp(); },
                  });
                },
              }),
            ),
          ),
        ),
      ),
    );
  }

  if (tabId === 'schedules') {
    return h('div', { class: 'settings-pane-stack' },
      h('div', { class: 'settings-subcard' },
        h('div', { class: 'settings-subhead' },
          h('strong', { text: 'Schedules & Background Watches' }),
          h('span', { class: 'u-pill run', text: `${sd.schedules.filter((s) => s.enabled).length} active` }),
        ),
        sd.schedules.map((sch) =>
          h('div', { class: 'u-row' },
            h('span', { class: `u-dot ${sch.enabled ? 'run' : 'plan'}` }),
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: sch.name }),
              h('div', { class: 'u-row-sub', text: `${sch.cron} · Next: ${sch.nextRun} · Last: ${sch.lastStatus}` }),
            ),
            h('div', { style: { display: 'flex', gap: '4px' } },
              h('button', {
                class: 'u-btn sm',
                type: 'button',
                text: 'Run now',
                onclick: () => {
                  sch.lastStatus = 'Ran just now · OK';
                  logActivity(appState, { kind: 'runs', title: `Triggered schedule: ${sch.name}`, detail: sch.cron });
                  pushToast({ text: `Ran "${sch.name}" — status OK.`, kind: 'run', durationMs: 3000 });
                  renderApp();
                },
              }),
              h('button', {
                class: `u-btn sm ${sch.enabled ? 'pri' : ''}`.trim(),
                type: 'button',
                text: sch.enabled ? 'On' : 'Paused',
                onclick: () => { sch.enabled = !sch.enabled; renderApp(); },
              }),
            ),
          ),
        ),
      ),
    );
  }

  // 'soul' — Soul, Voice, Home cards & 3D Tech Sanctuary controls
  const reducedNow = appState.reducedMotionOverride !== null
    ? appState.reducedMotionOverride
    : ctx.stage.reducedMotion;
  const liveSettings = ctx.live?.settings || null;
  return h('div', { class: 'settings-pane-stack' },
    liveSettings ? liveSettings.buildSoulCard(ctx) : null,
    h('div', { class: 'settings-subcard' },
      h('div', { class: 'settings-subhead' },
        h('strong', { text: 'Soul, Voice & Default Mode' }),
        h('span', { class: 'u-pill accent', text: 'Neon · Plan-First' }),
      ),
      h('div', { class: 'u-row clickable', onclick: (e) => cycleVoiceRoute(e.currentTarget) },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Spoken Replies Route' }),
          h('div', { class: 'u-row-sub', text: liveSettings ? `Spoken replies · ${appState.voiceMode}` : `ElevenLabs v4 Turbo · ${appState.voiceMode} · 250 wpm pacer` }),
        ),
        h('span', { class: `u-pill ${appState.voiceMode === 'Muted' ? 'paused' : 'run'}`, text: appState.voiceMode }),
      ),
      h('div', {
        class: 'u-row clickable',
        onclick: () => {
          appState.chatMode = appState.chatMode === 'plan' ? 'build' : 'plan';
          pushToast({ text: `Default chat mode: ${appState.chatMode === 'plan' ? 'Plan-First' : 'Build'}.`, kind: 'info', durationMs: 2600 });
          renderApp();
        },
      },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Default Operating Mode' }),
          h('div', { class: 'u-row-sub', text: 'Plan-First proposes steps before edits; Build executes right away.' }),
        ),
        h('span', { class: 'u-pill accent', text: appState.chatMode === 'plan' ? 'Plan-First' : 'Build' }),
      ),
      h('div', { class: 'u-row clickable', onclick: () => openShortcutSheet() },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Keyboard & Spoken Shortcuts' }),
          h('div', { class: 'u-row-sub', text: 'Press ? anytime to view hotkeys and deterministic spoken commands' }),
        ),
        h('span', { class: 'u-pill accent', text: '?' }),
      ),
    ),
    h('div', { class: 'settings-subcard' },
      h('div', { class: 'settings-subhead' },
        h('strong', { text: '3D Tech Sanctuary & Motion Hygiene' }),
        h('span', { class: 'u-pill plan', text: appState.model === '2d' ? '2D Low-Power' : '3D WebGL' }),
      ),
      h('div', { class: 'u-row' },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Portal Entrance & Exit' }),
          h('div', { class: 'u-row-sub', text: 'Blender v39 entrance & v44 exit choreography' }),
        ),
        h('div', { style: { display: 'flex', gap: '4px' } },
          h('button', { class: 'u-btn sm pri', type: 'button', text: 'Enter', onclick: () => triggerPortalEntrance() }),
          h('button', { class: 'u-btn sm', type: 'button', text: 'Exit', onclick: () => triggerPortalExit() }),
        ),
      ),
      h('div', { class: 'u-row' },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: '3D Avatar Rig' }),
          h('div', { class: 'u-row-sub', text: 'Switch rig or drop to zero-GPU 2D sprite' }),
        ),
        h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } },
          [['ambientPortal', 'Portal'], ['mixamo65', 'Mixamo65'], ['v72', 'v72'], ['2d', '2D']].map(([id, lbl]) =>
            h('button', {
              class: `u-btn sm ${appState.model === id ? 'pri' : ''}`,
              type: 'button',
              text: lbl,
              onclick: () => setModel(id, true),
            }),
          ),
        ),
      ),
      h('div', { class: 'u-row' },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Reduced Motion Fallback' }),
          h('div', { class: 'u-row-sub', text: 'Mirrors prefers-reduced-motion: calms camera float, transitions & switches to 2D' }),
        ),
        h('button', {
          class: `u-btn sm ${reducedNow ? 'pri' : ''}`.trim(),
          type: 'button',
          'data-reduced-motion-toggle': 'true',
          text: reducedNow ? 'On (Calm)' : 'Off',
          onclick: () => {
            const next = !reducedNow;
            appState.reducedMotionOverride = next;
            ctx.stage.setReducedMotion?.(next);
            document.documentElement.classList.toggle('reduced-motion', next);
            if (next && appState.model !== '2d') setModel('2d', false);
            else if (!next && appState.model === '2d' && !appState.userPickedModel) setModel('ambientPortal', false);
            else renderApp();
          },
        }),
      ),
    ),
    mobile && !liveSettings
      ? h('div', { class: 'settings-subcard' },
          h('div', { class: 'settings-subhead' },
            h('strong', { text: `Account · ${appState.userIdentity.email}` }),
            h('button', {
              class: 'u-btn sm need',
              type: 'button',
              text: 'Sign out',
              onclick: () => { appState.signedOut = true; renderApp(); },
            }),
          ),
        )
      : null,
  );
}

export function buildFullSettingsPage(ctx) {
  const { h, appState, cardAttrs, renderApp } = ctx;
  const activeTab = SETTINGS_TABS.find((t) => t.id === appState.activeSettingsTab) || SETTINGS_TABS[0];

  return h('section', cardAttrs('settings-full', 'var(--mood-2)', 'settings-hub-card'),
    h('div', { class: 'settings-hub' },
      h('aside', { class: 'settings-nav', role: 'tablist', 'aria-label': 'Settings sections' },
        SETTINGS_TABS.map((t) =>
          h('button', {
            class: `settings-nav-item ${activeTab.id === t.id ? 'on' : ''}`.trim(),
            type: 'button',
            role: 'tab',
            'aria-selected': activeTab.id === t.id ? 'true' : 'false',
            'data-settings-tab': t.id,
            onclick: () => { appState.activeSettingsTab = t.id; renderApp(); },
          },
            h('span', { class: 'settings-nav-ico', text: t.ico }),
            h('span', { class: 'settings-nav-meta' },
              h('span', { class: 'settings-nav-title', text: t.label }),
              h('span', { class: 'settings-nav-sub', text: t.sub }),
            ),
          ),
        ),
      ),
      h('div', { class: 'settings-stage' },
        h('div', { class: 'settings-stage-head' },
          h('div', null,
            h('h3', { text: activeTab.label }),
            h('p', { text: activeTab.sub }),
          ),
          h('span', { class: 'u-pill accent', text: `${SETTINGS_TABS.indexOf(activeTab) + 1} / ${SETTINGS_TABS.length}` }),
        ),
        buildSettingsTabContent(ctx, activeTab.id, { mobile: false }),
      ),
    ),
  );
}

export function buildMobileFullSettingsBody(ctx) {
  const { h, appState, stage, renderApp } = ctx;
  const activeTab = SETTINGS_TABS.find((t) => t.id === appState.activeSettingsTab) || SETTINGS_TABS[0];

  const pills = h('div', { class: 'mob-seg-pills scrollable', role: 'tablist', 'aria-label': 'Mobile settings tabs' },
    SETTINGS_TABS.map((t) =>
      h('button', {
        class: `mob-seg-btn ${activeTab.id === t.id ? 'on' : ''}`.trim(),
        type: 'button',
        'data-settings-tab': t.id,
        text: t.label,
        onclick: () => {
          appState.activeSettingsTab = t.id;
          stage.directTo(0, 0.25, 'inspect');
          renderApp();
        },
      }),
    ),
  );

  const body = h('div', { class: 'mob-content' },
    pills,
    h('section', { class: 'mob-spot-card' },
      buildSettingsTabContent(ctx, activeTab.id, { mobile: true }),
    ),
  );
  return { el: body, scrollEl: body };
}


// ============================================================================
// STEP 4: FULL PROJECTS & BRANCH-JOB LOOP (DESKTOP + MOBILE)
// ============================================================================

const PROJECT_TABS = [
  { id: 'plan',      label: 'Plan' },
  { id: 'chat',      label: 'Chat' },
  { id: 'checklist', label: 'Checklist' },
  { id: 'branch',    label: 'Branch Job' },
  { id: 'settings',  label: 'Settings' },
];

function startBranchJobForProject(ctx, proj) {
  const { appState, pushToast, renderApp } = ctx;
  const slug = proj.id.replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  proj.status = 'building';
  proj.statusLabel = 'Building';
  proj.planStatus = 'building';
  proj.branchJob = {
    id: `job-${Date.now().toString().slice(-6)}`,
    branch: `neon/job-${slug}-pass`,
    base: 'main',
    status: 'running',
    startedAgo: 'Just now',
    filesChanged: 3,
    insertions: 142,
    deletions: 19,
    steps: [
      { text: `Created isolated branch neon/job-${slug}-pass`, done: true },
      { text: 'Applying approved plan steps on branch', done: false },
      { text: 'Running verification & preparing diff preview', done: false },
    ],
    diff:
      `diff --git a/src/${slug}/index.mjs b/src/${slug}/index.mjs\n` +
      '@@ -10,4 +10,9 @@\n' +
      ' export function init() {\n' +
      '-  return { ready: false };\n' +
      '+  return { ready: true, branchJob: true };\n' +
      ' }',
  };
  logActivity(appState, { kind: 'runs', title: `Started branch job on ${proj.name}`, detail: proj.branchJob.branch, page: 'projects', projectId: proj.id });
  pushToast({ text: `Branch job started on ${proj.branchJob.branch}.`, kind: 'run', durationMs: 3600 });
  renderApp();
}

export function buildNewProjectModal(ctx) {
  const { h, appState, pushToast, renderApp } = ctx;
  if (!appState.newProjectOpen) return null;

  const nameInput = h('input', { type: 'text', class: 'beta-input', placeholder: 'e.g., Smart Greenhouse', value: '' });
  const pathInput = h('input', { type: 'text', class: 'beta-input', placeholder: '/home/user/greenhouse', value: '' });
  const urlInput = h('input', { type: 'text', class: 'beta-input', placeholder: 'http://localhost:8920', value: '' });
  let localOnly = false;
  const localToggle = h('input', { type: 'checkbox', onchange: (e) => { localOnly = e.target.checked; } });

  const createProject = () => {
    const name = nameInput.value.trim();
    if (!name) {
      pushToast({ text: 'Give the project a short name first.', kind: 'need', durationMs: 2600 });
      return;
    }
    if (ctx.live) {
      ctx.live.projects.createProject({
        name,
        path: pathInput.value.trim(),
        previewUrl: urlInput.value.trim(),
        localOnly,
      });
      return;
    }
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `proj-${Date.now()}`;
    const proj = {
      id,
      name,
      branch: 'main · clean',
      status: 'plan',
      statusLabel: 'Plan',
      planStatus: 'draft',
      summary: `New workspace at ${pathInput.value.trim() || `/home/user/${id}`}. Ready for Plan-First scoping.`,
      repoPath: pathInput.value.trim() || `/home/user/${id}`,
      previewUrl: urlInput.value.trim(),
      localOnly,
      openQuestions: ['What is the first concrete milestone for this project?'],
      steps: [
        { id: `${id}-1`, text: 'Scope initial architecture and verification criteria', done: false, active: true },
      ],
      chatMessages: [
        { id: `pm-${id}-1`, role: 'neon', engine: localOnly ? 'Private · Local GPU' : 'Auto · Neon', privateOnly: localOnly, meta: `Project · ${name}`, text: `Created ${name}. Tell me the goal and I’ll draft a plan.` },
      ],
      branchJob: null,
    };
    appState.projects.unshift(proj);
    appState.activeProject = proj.id;
    appState.projectFilter = 'all';
    appState.projectTab = 'plan';
    appState.newProjectOpen = false;
    logActivity(appState, { kind: 'runs', title: `Created project ${name}`, detail: proj.repoPath, page: 'projects', projectId: proj.id });
    pushToast({ text: `Created project "${name}".`, kind: 'run', durationMs: 3200 });
    renderApp();
  };

  return h('div', {
    class: 'cmd-palette-backdrop',
    'data-new-project-modal': 'true',
    onclick: (e) => { if (e.target === e.currentTarget) { appState.newProjectOpen = false; renderApp(); } },
  },
    h('div', { class: 'reauth-dialog', role: 'dialog', 'aria-label': 'Create New Project' },
      h('div', { class: 'side-drawer-head' },
        h('strong', { text: 'New Project' }),
        h('button', { class: 'u-btn sm', type: 'button', text: 'Close', onclick: () => { appState.newProjectOpen = false; renderApp(); } }),
      ),
      h('div', { class: 'beta-form-grid' },
        h('label', { class: 'beta-field' }, h('span', { text: 'Project name' }), nameInput),
        h('label', { class: 'beta-field' }, h('span', { text: 'Canonical repo path' }), pathInput),
        h('label', { class: 'beta-field' }, h('span', { text: 'Preview URL (optional)' }), urlInput),
        h('label', { class: 'beta-check-row' }, localToggle, h('span', { text: 'Local-only (lock to Strata MI50 GPU, never send to cloud)' })),
      ),
      h('div', { class: 'reauth-actions' },
        h('button', { class: 'u-btn pri', type: 'button', 'data-create-project-submit': 'true', text: 'Create project', onclick: createProject }),
        h('button', { class: 'u-btn', type: 'button', text: 'Cancel', onclick: () => { appState.newProjectOpen = false; renderApp(); } }),
      ),
    ),
  );
}

export function buildLiveOpsApprovals(ctx, current) {
  const { h, live } = ctx;
  if (!live || !current?.opsApprovals?.length) return null;
  return h('div', { class: 'live-ops-card', 'data-proj-ops-approvals': current.id },
    h('div', { class: 'proj-sec-label', text: `Needs your approval (${current.opsApprovals.length})` }),
    current.opsApprovals.map((a) =>
      h('div', { class: 'live-ops-row', 'data-ops-approval-id': a.id },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: a.summary || a.credential || 'Pending ops action' }),
          a.command ? h('div', { class: 'u-row-sub live-mono', text: a.command }) : null,
        ),
        h('div', { class: 'proj-action-row' },
          h('button', {
            class: 'u-btn sm pri',
            type: 'button',
            'data-ops-approve': a.id,
            text: 'Approve',
            onclick: () => live.projects.approveOps(a.id),
          }),
          h('button', {
            class: 'u-btn sm need',
            type: 'button',
            'data-ops-deny': a.id,
            text: 'Deny',
            onclick: () => live.projects.denyOps(a.id),
          }),
        ),
      ),
    ),
  );
}

function buildLivePlanEditor(ctx, current) {
  const { h, appState, renderApp, live } = ctx;
  const plan = current.plan;
  const titleInput = h('input', {
    type: 'text',
    class: 'beta-input sm',
    'data-plan-edit-title': 'true',
    placeholder: 'Short plan title',
    value: plan?.title || '',
  });
  const statusSelect = h('select', {
    class: 'beta-input sm',
    'data-plan-edit-status': 'true',
  },
    ['draft', 'approved', 'building', 'attention', 'paused', 'done'].map((st) =>
      h('option', { value: st, selected: (plan?.status || 'draft') === st, text: st }),
    ),
  );
  const summaryInput = h('textarea', {
    class: 'beta-input sm live-textarea',
    rows: 3,
    'data-plan-edit-summary': 'true',
    placeholder: '1-3 sentence plan summary',
  });
  summaryInput.value = plan?.summary || '';
  const stepsInput = h('textarea', {
    class: 'beta-input sm live-textarea',
    rows: 6,
    'data-plan-edit-steps': 'true',
    placeholder: 'One step per line (prefix with [x] done, [~] in progress, [-] skipped)',
  });
  stepsInput.value = live.projects.formatPlanStepsText(plan?.steps || []);
  const questionsInput = h('textarea', {
    class: 'beta-input sm live-textarea',
    rows: 2,
    'data-plan-edit-questions': 'true',
    placeholder: 'Open questions (one per line, optional)',
  });
  questionsInput.value = (plan?.openQuestions || []).join('\n');

  const save = () => {
    const steps = live.projects.parsePlanStepsText(stepsInput.value);
    const openQuestions = questionsInput.value.split('\n').map((s) => s.trim()).filter(Boolean);
    live.projects.savePlan(current.id, {
      title: titleInput.value.trim(),
      status: statusSelect.value,
      summary: summaryInput.value.trim(),
      steps,
      openQuestions,
    });
  };

  return h('div', { class: 'proj-tab-stack live-plan-editor', 'data-plan-editor': current.id },
    h('div', { class: 'proj-sec-label', text: plan ? `Edit plan · ${current.name}` : `New plan · ${current.name}` }),
    h('div', { class: 'beta-form-grid' },
      h('label', { class: 'beta-field' }, h('span', { text: 'Title' }), titleInput),
      h('label', { class: 'beta-field' }, h('span', { text: 'Status' }), statusSelect),
      h('label', { class: 'beta-field' }, h('span', { text: 'Summary' }), summaryInput),
      h('label', { class: 'beta-field' }, h('span', { text: 'Steps (one per line)' }), stepsInput),
      h('label', { class: 'beta-field' }, h('span', { text: 'Open questions (one per line)' }), questionsInput),
    ),
    h('div', { class: 'proj-action-row' },
      h('button', { class: 'u-btn sm pri', type: 'button', 'data-plan-save': 'true', text: 'Save plan', onclick: save }),
      h('button', { class: 'u-btn sm', type: 'button', text: 'Cancel', onclick: () => { appState.editingPlanFor = null; renderApp(); } }),
    ),
  );
}

function buildLivePlanArchive(ctx, current) {
  const { h, live } = ctx;
  if (!live || !current.planArchive?.length) return null;
  return h('details', { class: 'live-archive-details', 'data-plan-archive-list': current.id },
    h('summary', { text: `Archived plans (${current.planArchive.length})` }),
    h('div', { class: 'live-archive-list' },
      current.planArchive.map((ap) =>
        h('div', { class: 'live-archive-row' },
          h('div', { class: 'u-row-main' },
            h('div', { class: 'u-row-title', text: ap.title || 'Untitled plan' }),
            h('div', { class: 'u-row-sub', text: `${ap.status || 'archived'}${Array.isArray(ap.steps) ? ` · ${ap.steps.length} steps` : ''}` }),
          ),
          h('button', {
            class: 'u-btn sm',
            type: 'button',
            'data-plan-restore': ap.id,
            text: 'Restore',
            onclick: () => live.projects.restorePlan(current.id, ap.id),
          }),
        ),
      ),
    ),
  );
}

function buildLiveGitFooter(ctx, current) {
  const { h, appState, renderApp, live } = ctx;
  if (!live || !current.git) return null;
  const g = current.git;
  const dirtyOpen = Boolean(appState.expandedRows[`git-dirty:${current.id}`]);
  return h('div', { class: 'live-git-footer', 'data-proj-git-footer': current.id },
    h('div', { class: 'live-git-row' },
      h('span', { class: 'u-pill', text: current.branch }),
      g.dirtyCount > 0
        ? h('button', {
            class: 'u-btn sm',
            type: 'button',
            text: dirtyOpen ? 'Hide files' : `${g.dirtyCount} changed`,
            onclick: () => { appState.expandedRows[`git-dirty:${current.id}`] = !dirtyOpen; renderApp(); },
          })
        : null,
      g.lastCommit ? h('span', { class: 'u-row-sub live-git-commit', text: g.lastCommit }) : null,
      h('button', {
        class: 'u-btn sm',
        type: 'button',
        title: 'Refresh project state',
        'data-proj-refresh': current.id,
        text: '↻',
        onclick: () => live.projects.loadProject(current.id, { force: true }),
      }),
    ),
    dirtyOpen && Array.isArray(g.dirtyFiles) && g.dirtyFiles.length
      ? h('pre', { class: 'live-git-files', text: g.dirtyFiles.join('\n') })
      : null,
  );
}

function buildProjectTabContent(ctx, current, { mobile = false, tab: tabOverride = null } = {}) {
  const { h, appState, renderApp, pushToast, setPage, nextMsgId, buildMessageBubble, live } = ctx;
  const tab = tabOverride || appState.projectTab || 'plan';
  const opsCard = buildLiveOpsApprovals(ctx, current);

  if (tab === 'plan') {
    if (live && appState.editingPlanFor === current.id) {
      return h('div', { class: 'proj-tab-stack' }, opsCard, buildLivePlanEditor(ctx, current));
    }

    if (live && !current.plan) {
      return h('div', { class: 'proj-tab-stack', 'data-plan-panel': 'empty' },
        opsCard,
        h('div', { class: 'u-empty-state' },
          h('p', { text: `No active plan for ${current.name} yet.` }),
          h('button', {
            class: 'u-btn sm pri',
            type: 'button',
            'data-plan-new': current.id,
            text: '+ New Plan',
            onclick: () => { appState.editingPlanFor = current.id; renderApp(); },
          }),
        ),
        buildLivePlanArchive(ctx, current),
        buildLiveGitFooter(ctx, current),
      );
    }

    const isArchived = !live && current.planStatus === 'archived';
    const planEngine = appState.planEngineDrafts?.[current.id] || current.plan?.engine || 'auto';
    const enginePicker = live ? h('select', { class: 'beta-input sm live-select', 'aria-label': 'Model for this plan', 'data-plan-engine': current.id, onchange: (event) => {
      appState.planEngineDrafts ||= {};
      appState.planEngineDrafts[current.id] = event.target.value;
    } }, [
      h('option', { value: 'auto', text: 'Auto · router chooses', selected: planEngine === 'auto' }),
      ...(live.projects.engineOptions?.(current.id) || []).map((e) => h('option', { value: e.id, text: `${e.label || e.id}${e.model ? ` · ${e.model}` : ''}`, selected: planEngine === e.id })),
      ...(!['auto', 'local'].includes(planEngine) && !(live.projects.engineOptions?.(current.id) || []).some((e) => e.id === planEngine) ? [h('option', { value: planEngine, text: `${planEngine} · unavailable`, selected: true, disabled: true })] : []),
      ...(planEngine === 'local' ? [h('option', { value: 'local', text: 'Auto · local workers only', selected: true })] : []),
    ]) : null;
    const selectedPlanEngine = () => enginePicker?.value || planEngine;
    const qInput = h('input', {
      type: 'text',
      class: 'beta-input sm',
      placeholder: 'Answer open question and append to plan…',
    });

    const totalSteps = (current.steps || []).length;
    const doneSteps = (current.steps || []).filter((s) => s.done).length;
    const bannerTitle = live && current.plan?.title
      ? current.plan.title
      : `Plan status: ${(current.planStatus || 'draft').toUpperCase()}`;
    const bannerMeta = live && current.plan
      ? `${(current.planStatus || 'draft').toUpperCase()} · ${doneSteps}/${totalSteps} steps${current.planUpdatedBy ? ` · by ${current.planUpdatedBy}` : ''}`
      : '';

    return h('div', { class: 'proj-tab-stack', 'data-plan-panel': current.planStatus || 'draft' },
      opsCard,
      h('div', { class: 'proj-plan-banner' },
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { class: 'u-row-title', text: bannerTitle }),
          bannerMeta ? h('div', { class: 'u-row-sub live-plan-meta', text: bannerMeta }) : null,
          current.summary ? h('div', { class: 'u-row-sub', text: current.summary }) : null,
        ),
        current.localOnly ? h('span', { class: 'u-pill need', text: 'Local-only' }) : null,
      ),
      current.openQuestions && current.openQuestions.length > 0
        ? h('div', { class: 'proj-open-questions' },
            h('div', { class: 'proj-sec-label', text: `Open questions (${current.openQuestions.length})` }),
            current.openQuestions.map((q, idx) =>
              h('div', { class: 'proj-q-row' },
                h('span', { text: q }),
                h('button', {
                  class: 'u-btn sm',
                  type: 'button',
                  text: 'Resolve',
                  onclick: () => {
                    if (live) { live.projects.resolveQuestion(current.id, idx); return; }
                    const removed = current.openQuestions.splice(idx, 1)[0];
                    pushToast({
                      text: 'Resolved open question.',
                      kind: 'run',
                      durationMs: 4500,
                      undo: () => { current.openQuestions.splice(idx, 0, removed); renderApp(); },
                    });
                  },
                }),
              ),
            ),
            h('div', { class: 'proj-inline-add' },
              qInput,
              h('button', {
                class: 'u-btn sm pri',
                type: 'button',
                text: 'Reply',
                onclick: () => {
                  const ans = qInput.value.trim();
                  if (!ans) return;
                  if (live) {
                    qInput.value = '';
                    live.projects.replyQuestion(current.id, ans);
                    return;
                  }
                  current.chatMessages.push({ id: nextMsgId(), role: 'me', text: ans });
                  current.chatMessages.push({ id: nextMsgId(), role: 'neon', engine: current.localOnly ? 'Private · Local GPU' : 'Auto · Neon', meta: `Plan · ${current.name}`, text: `Recorded your decision ("${ans}") and cleared the open question.` });
                  current.openQuestions = [];
                  qInput.value = '';
                  pushToast({ text: 'Answer recorded in project plan & chat.', kind: 'run', durationMs: 3000 });
                  renderApp();
                },
              }),
            ),
          )
        : null,
      h('div', { class: 'proj-action-row' },
        !isArchived ? enginePicker : null,
        !isArchived
          ? h('button', {
              class: 'u-btn sm pri',
              type: 'button',
              'data-plan-approve': current.id,
              text: live
                ? (current.planStatus === 'approved' || current.planStatus === 'building' ? 'Rebuild in Chat' : 'Approve & Build')
                : (current.planStatus === 'approved' ? '✓ Approved' : 'Approve Plan'),
              onclick: () => {
                if (live) { live.projects.approvePlan(current.id, { mode: 'chat', engine: selectedPlanEngine() }); return; }
                current.planStatus = 'approved';
                current.status = 'building';
                current.statusLabel = 'Approved';
                logActivity(appState, { kind: 'approvals', title: `Approved plan for ${current.name}`, detail: `${current.steps.length} steps`, page: 'projects', projectId: current.id });
                pushToast({ text: `Approved plan for ${current.name}.`, kind: 'run', durationMs: 3200 });
                renderApp();
              },
            })
          : null,
        !isArchived
          ? h('button', {
              class: 'u-btn sm',
              type: 'button',
              'data-plan-build-branch': current.id,
              text: 'Build on Branch',
              onclick: () => {
                if (live) { live.projects.approvePlan(current.id, { mode: 'branch', engine: selectedPlanEngine() }); return; }
                appState.projectTab = 'branch';
                startBranchJobForProject(ctx, current);
              },
            })
          : null,
        live
          ? h('button', {
              class: 'u-btn sm',
              type: 'button',
              'data-plan-edit': current.id,
              text: 'Edit',
              onclick: () => { appState.editingPlanFor = current.id; renderApp(); },
            })
          : null,
        !isArchived
          ? h('button', {
              class: 'u-btn sm',
              type: 'button',
              'data-plan-archive': current.id,
              text: 'Archive Plan',
              onclick: () => {
                if (live) {
                  live.projects.archivePlan(current.id);
                  return;
                }
                const prevStatus = current.planStatus;
                current.planStatus = 'archived';
                current.status = 'paused';
                current.statusLabel = 'Archived';
                pushToast({
                  text: `Archived plan for ${current.name}.`,
                  kind: 'info',
                  durationMs: 5000,
                  undo: () => { current.planStatus = prevStatus; current.statusLabel = 'Plan'; renderApp(); },
                });
              },
            })
          : h('button', {
              class: 'u-btn sm pri',
              type: 'button',
              'data-plan-restore': current.id,
              text: 'Restore Plan',
              onclick: () => {
                current.planStatus = 'draft';
                current.status = 'plan';
                current.statusLabel = 'Plan';
                pushToast({ text: `Restored plan for ${current.name}.`, kind: 'run', durationMs: 3000 });
                renderApp();
              },
            }),
      ),
      h('div', { class: 'proj-steps-preview' },
        (current.steps || []).map((step, idx) =>
          h('div', {
            class: `plan-step-row ${step.done ? 'done' : ''} ${step.active && !step.done ? 'active' : ''}`.trim(),
            onclick: () => {
              if (live) { live.projects.togglePlanStep(current.id, step, idx); return; }
              const prev = step.done;
              step.done = !step.done;
              pushToast({
                text: step.done ? `Completed: ${step.text}` : `Reopened: ${step.text}`,
                kind: 'run',
                durationMs: 4500,
                undo: () => { step.done = prev; renderApp(); },
              });
            },
          },
            h('span', { class: 'step-chk', text: step.done ? '✓' : (step.status === 'in_progress' ? '~' : (step.status === 'skipped' ? '–' : '')) }),
            h('span', { class: 'step-txt', style: { flex: 1, fontSize: '0.82rem' }, text: step.text }),
          ),
        ),
      ),
      buildLivePlanArchive(ctx, current),
      buildLiveGitFooter(ctx, current),
    );
  }

  if (tab === 'chat') {
    const msgs = current.chatMessages || [];
    const drafts = appState.projectChatDrafts || (appState.projectChatDrafts = {});
    const projBusy = Boolean(live && live.projects.isChatRunning(current.id));
    const input = h('input', {
      type: 'text',
      class: 'beta-input sm',
      'data-proj-chat-input': current.id,
      value: drafts[current.id] || '',
      placeholder: projBusy
        ? `Steer Neon in Project · ${current.name}…`
        : `Message Neon in Project · ${current.name}…`,
      oninput: (e) => { drafts[current.id] = e.target.value; },
      onkeydown: (e) => {
        if (e.key === 'Enter' && input.value.trim()) {
          e.preventDefault();
          sendProjectChat();
        }
      },
    });
    const sendProjectChat = () => {
      const txt = input.value.trim();
      if (!txt) return;
      input.value = '';
      drafts[current.id] = '';
      if (live) {
        live.projects.sendChat(current.id, txt);
        return;
      }
      msgs.push({ id: nextMsgId(), role: 'me', text: txt, privateOnly: current.localOnly });
      msgs.push({
        id: nextMsgId(),
        role: 'neon',
        engine: current.localOnly ? 'Private · Local GPU' : getEngineMeta(appState.selectedEngine).label,
        privateOnly: current.localOnly,
        meta: `Project · ${current.name}`,
        text: `Scoped to ${current.name} (${current.repoPath}): noted "${txt}" and synced with the project checklist.`,
      });
      logActivity(appState, { kind: 'runs', title: `Project chat in ${current.name}`, detail: txt.slice(0, 60), page: 'projects', projectId: current.id });
      renderApp();
    };
    return h('div', { class: 'proj-chat-wrap', 'data-project-chat': current.id },
      opsCard,
      h('div', { class: 'proj-chat-feed' },
        msgs.length === 0
          ? h('div', { class: 'u-empty-state' }, h('p', { text: `No scoped messages in ${current.name} yet.` }))
          : msgs.map((m) => buildMessageBubble(m)),
      ),
      h('div', { class: 'proj-inline-add' },
        input,
        projBusy
          ? h('button', {
              class: 'u-btn sm need',
              type: 'button',
              'data-proj-chat-stop': 'true',
              text: 'Stop',
              onclick: () => live.projects.cancelChat(current.id),
            })
          : null,
        h('button', {
          class: 'u-btn sm pri',
          type: 'button',
          'data-proj-chat-send': 'true',
          text: projBusy ? (appState.deliveryMode === 'queue' ? 'Queue' : 'Steer') : 'Send',
          onclick: sendProjectChat,
        }),
      ),
    );
  }

  if (tab === 'checklist') {
    const items = live ? (current.checklist || []) : (current.steps || []);
    // Both kinds of field keep what is typed in a draft store: the page is rebuilt whenever anything changes, and a field
    // that holds its text only in the DOM comes back empty. Focus and cursor are restored through data-keep.
    const cDrafts = appState.checklistDrafts || (appState.checklistDrafts = {});
    const newKey = `new:${current.id}`;
    const newStepInput = h('input', {
      type: 'text',
      class: 'beta-input sm',
      placeholder: 'Add a checklist step…',
      value: cDrafts[newKey] || '',
      'data-keep': `checklist:${newKey}`,
      oninput: (e) => { cDrafts[newKey] = e.target.value; },
      onkeydown: (e) => {
        if (e.key === 'Enter' && newStepInput.value.trim()) {
          e.preventDefault();
          addStep();
        }
      },
    });
    const addStep = () => {
      const txt = newStepInput.value.trim();
      if (!txt) return;
      newStepInput.value = '';
      delete cDrafts[newKey];
      if (live) {
        live.projects.addChecklistItem(current.id, txt);
        return;
      }
      current.steps.push({ id: `st-${Date.now()}`, text: txt, done: false });
      pushToast({ text: `Added step to ${current.name}.`, kind: 'run', durationMs: 2600 });
      renderApp();
    };
    return h('div', { class: 'proj-tab-stack', 'data-project-checklist': current.id },
      opsCard,
      items.length === 0 && live
        ? h('div', { class: 'u-empty-state' }, h('p', { text: `No checklist items for ${current.name} yet.` }))
        : items.map((step, idx) =>
            h('div', { class: `plan-step-row editable ${step.done ? 'done' : ''}`.trim() },
              h('button', {
                class: 'step-chk-btn',
                type: 'button',
                text: step.done ? '✓' : '',
                onclick: () => {
                  if (live) { live.projects.toggleChecklistItem(current.id, step); return; }
                  step.done = !step.done;
                  renderApp();
                },
              }),
              h('input', {
                type: 'text',
                class: 'step-edit-input',
                value: cDrafts[`edit:${current.id}:${step.id}`] !== undefined ? cDrafts[`edit:${current.id}:${step.id}`] : step.text,
                'data-keep': `checklist:edit:${current.id}:${step.id}`,
                'aria-label': 'Edit checklist step',
                oninput: (e) => { cDrafts[`edit:${current.id}:${step.id}`] = e.target.value; },
                onkeydown: (e) => {
                  if (e.key === 'Escape') {
                    delete cDrafts[`edit:${current.id}:${step.id}`];
                    e.target.value = step.text;
                    e.target.blur();
                  } else if (e.key === 'Enter') {
                    e.target.blur();
                  }
                },
                // Save when the person leaves the field. Not "change": a redraw hands the new field its text from the draft,
                // so the browser sees no change since focus and never fires it. A redraw that removes the field is not leaving.
                onblur: (e) => {
                  if (appState.redrawing) return;
                  const val = e.target.value.trim();
                  delete cDrafts[`edit:${current.id}:${step.id}`];
                  if (!val) { e.target.value = step.text; return; }
                  if (val === step.text) return;
                  if (live) { live.projects.editChecklistItem(current.id, step, val); return; }
                  step.text = val;
                  renderApp();
                },
              }),
              h('div', { class: 'step-edit-actions' },
                live && !step.done
                  ? h('button', {
                      class: 'u-btn sm',
                      type: 'button',
                      'data-checklist-build': step.id,
                      title: 'Start branch job for this task',
                      text: 'Build',
                      onclick: () => live.projects.buildChecklistItem(current.id, step),
                    })
                  : null,
                !live && idx > 0
                  ? h('button', {
                      class: 'msg-action-btn',
                      type: 'button',
                      title: 'Move up',
                      text: '↑',
                      onclick: () => {
                        const tmp = current.steps[idx - 1];
                        current.steps[idx - 1] = step;
                        current.steps[idx] = tmp;
                        renderApp();
                      },
                    })
                  : null,
                h('button', {
                  class: 'msg-action-btn',
                  type: 'button',
                  title: 'Delete step',
                  text: '×',
                  onclick: () => {
                    if (live) { live.projects.deleteChecklistItem(current.id, step); return; }
                    current.steps.splice(idx, 1);
                    pushToast({
                      text: 'Removed checklist step.',
                      kind: 'info',
                      durationMs: 4500,
                      undo: () => { current.steps.splice(idx, 0, step); renderApp(); },
                    });
                  },
                }),
              ),
            ),
          ),
      h('div', { class: 'proj-inline-add' },
        newStepInput,
        h('button', { class: 'u-btn sm pri', type: 'button', 'data-add-step-btn': 'true', text: '+ Add step', onclick: addStep }),
      ),
    );
  }

  if (tab === 'branch') {
    const job = current.branchJob;
    const showNewForm = Boolean(live && (appState.newJobFormFor === current.id || !job));

    if (showNewForm) {
      const titleInput = h('input', { type: 'text', class: 'beta-input sm', placeholder: 'Short job title (optional)' });
      const promptInput = h('textarea', { class: 'beta-input sm live-textarea', rows: 3, 'data-job-prompt-input': 'true', placeholder: 'Describe the task to build on a neon/<slug> branch…' });
      let inPlace = false;
      const inPlaceToggle = h('input', { type: 'checkbox', onchange: (e) => { inPlace = e.target.checked; } });
      return h('div', { class: 'proj-tab-stack', 'data-branch-panel': 'empty' },
        opsCard,
        h('div', { class: 'u-empty-state live-job-starter' },
          h('p', { text: job ? `Start another branch job on ${current.name}.` : `No branch job running on ${current.name} yet.` }),
          current.plan
            ? h('button', {
                class: 'u-btn sm pri',
                type: 'button',
                'data-start-branch-job': 'true',
                text: `Start from Plan: ${current.plan.title}`,
                onclick: () => live.projects.approvePlan(current.id, { mode: 'branch', inPlace }),
              })
            : null,
        ),
        h('div', { class: 'beta-form-grid' },
          h('label', { class: 'beta-field' }, h('span', { text: 'Job title' }), titleInput),
          h('label', { class: 'beta-field' }, h('span', { text: 'Task prompt' }), promptInput),
          h('label', { class: 'beta-check-row' }, inPlaceToggle, h('span', { text: 'Run on current branch (in-place, allows uncommitted files)' })),
        ),
        h('div', { class: 'proj-action-row' },
          h('button', {
            class: 'u-btn sm pri',
            type: 'button',
            'data-start-custom-job': 'true',
            text: 'Start branch job',
            onclick: () => live.projects.startJob(current.id, { title: titleInput.value.trim(), prompt: promptInput.value.trim(), engine: 'auto', inPlace }),
          }),
          job
            ? h('button', {
                class: 'u-btn sm',
                type: 'button',
                text: 'Back to job',
                onclick: () => { appState.newJobFormFor = null; renderApp(); },
              })
            : null,
        ),
      );
    }

    if (!job) {
      return h('div', { class: 'u-empty-state', 'data-branch-panel': 'empty' },
        h('p', { text: `No branch job running on ${current.name} yet.` }),
        h('button', {
          class: 'u-btn pri',
          type: 'button',
          'data-start-branch-job': 'true',
          text: 'Start branch job from Plan',
          onclick: () => startBranchJobForProject(ctx, current),
        }),
      );
    }
    const statusMap = {
      running:   { label: 'Running',         pill: 'run' },
      ready:     { label: 'Ready to merge',  pill: 'need' },
      failed:    { label: 'Failed',          pill: 'need' },
      merged:    { label: `Merged to ${job.base || 'main'}`, pill: 'run' },
      discarded: { label: 'Discarded',       pill: 'paused' },
      cancelled: { label: 'Cancelled',       pill: 'paused' },
    };
    const sm = statusMap[job.status] || statusMap.ready;
    const jobSub = live
      ? [job.title, job.engineId, `started ${job.startedAgo}`, `${job.filesChanged} file${job.filesChanged === 1 ? '' : 's'}${job.diffLoaded ? ` (+${job.insertions} / -${job.deletions})` : ''}`].filter(Boolean).join(' · ')
      : `${job.id} · started ${job.startedAgo} · ${job.filesChanged} files (+${job.insertions} / -${job.deletions})`;

    const jobSwitcher = live && (current.jobs || []).length > 1
      ? h('div', { class: 'live-job-switcher' },
          current.jobs.slice(0, 6).map((j) =>
            h('button', {
              class: `u-pill ${j.id === job.id ? 'accent' : ''}`.trim(),
              type: 'button',
              style: { cursor: 'pointer' },
              text: `${j.branch} (${j.status})`,
              onclick: () => live.projects.selectJob(current.id, j.id),
            }),
          ),
        )
      : null;

    return h('div', { class: 'proj-tab-stack', 'data-branch-panel': job.status },
      opsCard,
      jobSwitcher,
      h('div', { class: 'proj-plan-banner' },
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { class: 'u-row-title', text: `${job.branch} → ${job.base}` }),
          h('div', { class: 'u-row-sub', text: jobSub }),
        ),
        h('span', { class: `u-pill ${sm.pill}`, text: sm.label }),
      ),
      job.error
        ? h('div', { class: 'live-job-error', text: `Error: ${job.error}` })
        : null,
      (job.steps || []).length
        ? h('div', { class: 'proj-steps-preview' },
            job.steps.map((st) =>
              h('div', { class: `plan-step-row ${st.done ? 'done' : ''}`.trim() },
                h('span', { class: 'step-chk', text: st.done ? '✓' : '…' }),
                h('span', { class: 'step-txt', style: { fontSize: '0.8rem' }, text: st.text }),
              ),
            ),
          )
        : null,
      live && job.status === 'running' && job.streamText
        ? h('pre', { class: 'live-job-stream', text: job.streamText.slice(-1200) })
        : null,
      live && job.summary
        ? h('div', { class: 'live-job-summary' },
            h('div', { class: 'proj-sec-label', text: 'Job summary' }),
            h('pre', { class: 'live-job-summary-text', text: job.summary }),
          )
        : null,
      job.diff
        ? buildDiffOrCommandBlock(ctx, {
            title: `Branch diff · ${job.branch}`,
            type: 'diff',
            content: job.diff,
          })
        : (live
            ? h('div', { class: 'u-row-sub', text: job.diffLoading ? 'Loading branch diff…' : 'No uncommitted or branch diff to show.' })
            : null),
      h('div', { class: 'proj-action-row' },
        job.status === 'running'
          ? [
              !live
                ? h('button', {
                    class: 'u-btn sm pri',
                    type: 'button',
                    text: 'Mark ready to review',
                    onclick: () => {
                      job.status = 'ready';
                      job.steps.forEach((s) => { s.done = true; });
                      renderApp();
                    },
                  })
                : null,
              h('button', {
                class: 'u-btn sm need',
                type: 'button',
                'data-branch-cancel': 'true',
                text: 'Cancel job',
                onclick: () => {
                  if (live) { live.projects.cancelJob(current.id, job.id); return; }
                  job.status = 'cancelled';
                  logActivity(appState, { kind: 'runs', title: `Cancelled branch job ${job.branch}`, detail: current.name });
                  pushToast({ text: `Cancelled ${job.branch}.`, kind: 'info', durationMs: 3200 });
                  renderApp();
                },
              }),
            ]
          : null,
        job.status === 'ready'
          ? [
              live
                ? h('button', {
                    class: 'u-btn sm',
                    type: 'button',
                    'data-branch-diff-refresh': 'true',
                    text: 'Refresh diff',
                    onclick: () => live.projects.refreshDiff(current.id, job.id),
                  })
                : null,
              h('button', {
                class: 'u-btn sm pri',
                type: 'button',
                'data-branch-merge': 'true',
                text: `Merge to ${job.base || 'main'}`,
                onclick: () => {
                  if (live) {
                    if (!window.confirm(`Merge ${job.branch} into ${job.base || 'main'}?`)) return;
                    live.projects.mergeJob(current.id, job.id);
                    return;
                  }
                  job.status = 'merged';
                  current.status = 'plan';
                  current.statusLabel = 'Merged';
                  logActivity(appState, { kind: 'approvals', title: `Merged ${job.branch} into main`, detail: `${job.filesChanged} files`, page: 'projects', projectId: current.id });
                  pushToast({
                    text: `Merged ${job.branch} into ${job.base}.`,
                    kind: 'run',
                    durationMs: 5000,
                    undo: () => { job.status = 'ready'; current.statusLabel = 'Building'; renderApp(); },
                  });
                },
              }),
              h('button', {
                class: 'u-btn sm need',
                type: 'button',
                'data-branch-discard': 'true',
                text: 'Discard branch',
                onclick: () => {
                  if (live) {
                    if (!window.confirm(`Discard branch ${job.branch} and reset uncommitted changes?`)) return;
                    live.projects.discardJob(current.id, job.id);
                    return;
                  }
                  job.status = 'discarded';
                  logActivity(appState, { kind: 'system', title: `Discarded branch ${job.branch}`, detail: current.name });
                  pushToast({
                    text: `Discarded ${job.branch}.`,
                    kind: 'info',
                    durationMs: 5000,
                    undo: () => { job.status = 'ready'; renderApp(); },
                  });
                },
              }),
            ]
          : null,
        (job.status === 'merged' || job.status === 'discarded' || job.status === 'cancelled' || job.status === 'failed')
          ? h('button', {
              class: 'u-btn sm pri',
              type: 'button',
              'data-new-branch-job': 'true',
              text: 'Start new branch job',
              onclick: () => {
                if (live) { appState.newJobFormFor = current.id; renderApp(); return; }
                startBranchJobForProject(ctx, current);
              },
            })
          : null,
      ),
    );
  }

  // 'settings' — Preview URL editor, Repo path & Local-only toggle
  const urlField = h('input', {
    type: 'url',
    class: 'beta-input sm',
    value: current.previewUrl || '',
    placeholder: 'http://neon.lan:8900',
    'data-preview-url-input': current.id,
  });

  return h('div', { class: 'proj-tab-stack', 'data-project-settings': current.id },
    opsCard,
    h('div', { class: 'settings-subcard' },
      h('div', { class: 'u-row' },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Canonical Repo Path' }),
          h('div', { class: 'u-row-sub', text: current.repoPath }),
        ),
        h('span', { class: 'u-pill', text: current.branch }),
      ),
      live && current.mcps?.length
        ? h('div', { class: 'u-row' },
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: 'Project MCPs' }),
              h('div', { class: 'u-row-sub', text: current.mcps.join(', ') }),
            ),
          )
        : null,
      h('div', { class: 'proj-url-editor' },
        h('label', { class: 'beta-field' },
          h('span', { text: 'Preview URL' }),
          h('div', { class: 'proj-inline-add' },
            urlField,
            h('button', {
              class: 'u-btn sm pri',
              type: 'button',
              'data-save-preview-url': 'true',
              text: 'Save URL',
              onclick: () => {
                if (live) { live.projects.savePreviewUrl(current.id, urlField.value.trim()); return; }
                current.previewUrl = urlField.value.trim();
                appState.previewUrlInput = current.previewUrl || appState.previewUrlInput;
                pushToast({ text: `Saved Preview URL for ${current.name}.`, kind: 'run', durationMs: 2800 });
                renderApp();
              },
            }),
            current.previewUrl
              ? h('button', {
                  class: 'u-btn sm',
                  type: 'button',
                  text: live ? 'Open Preview ↗' : 'Open Preview',
                  onclick: () => {
                    if (live) {
                      window.open(`/preview/${encodeURIComponent(current.id)}`, '_blank', 'noopener');
                      return;
                    }
                    appState.previewUrlInput = current.previewUrl;
                    appState.activeWorkbench = 'previews';
                    setPage('workbench');
                  },
                })
              : null,
          ),
        ),
      ),
      h('div', {
        class: 'u-row clickable',
        onclick: () => {
          if (live) { live.projects.toggleLocalOnly(current.id); return; }
          current.localOnly = !current.localOnly;
          logActivity(appState, { kind: 'system', title: `${current.name} Local-only ${current.localOnly ? 'ON' : 'OFF'}`, detail: current.localOnly ? 'Locked to Strata MI50 GPU' : 'Auto routing enabled' });
          pushToast({ text: `${current.name}: Local-only ${current.localOnly ? 'enabled' : 'disabled'}.`, kind: 'info', durationMs: 2800 });
          renderApp();
        },
      },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Local-only Privacy Lock' }),
          h('div', { class: 'u-row-sub', text: 'Keep all code, prompts, and branch jobs strictly on local Strata MI50 GPU.' }),
        ),
        h('span', { class: `u-pill ${current.localOnly ? 'need' : ''}`.trim(), 'data-local-only-pill': current.id, text: current.localOnly ? 'Local-only ON' : 'Standard' }),
      ),
    ),
  );
}

// The three-card Projects page folds the project list into a thin rail. The choice is kept in this browser;
// until it is made, a tablet starts folded and a desktop starts open.
const PROJECTS_RAIL_KEY = 'neon.ambient.projects-list';

function projectsListCollapsed(appState) {
  if (typeof appState.projectsListCollapsed === 'boolean') return appState.projectsListCollapsed;
  let saved = null;
  try { saved = localStorage.getItem(PROJECTS_RAIL_KEY); } catch { /* storage blocked */ }
  if (saved === 'collapsed') return true;
  if (saved === 'open') return false;
  return appState.device === 'tablet';
}

function setProjectsListCollapsed(appState, collapsed) {
  appState.projectsListCollapsed = collapsed;
  try { localStorage.setItem(PROJECTS_RAIL_KEY, collapsed ? 'collapsed' : 'open'); } catch { /* storage blocked */ }
}

export function buildFullProjectsPage(ctx) {
  const { h, appState, cardAttrs, makeCardHead, reactTo, renderApp, setPage } = ctx;
  // Live desktop and tablet: list, chat and detail side by side. The phone and the sandbox keep the two-card page.
  const threeUp = Boolean(ctx.live && ctx.buildProjectChatCard && appState.device !== 'mobile');
  const collapsed = threeUp && projectsListCollapsed(appState);
  const detailTabs = threeUp ? PROJECT_TABS.filter((t) => t.id !== 'chat') : PROJECT_TABS;
  // The chat has its own card in the three-card page, so a leftover 'chat' tab from the phone shows the plan.
  const detailTab = threeUp && appState.projectTab === 'chat' ? 'plan' : (appState.projectTab || 'plan');
  const filters = [
    { id: 'all', label: `All (${appState.projects.length})` },
    { id: 'needs', label: 'Needs you' },
    { id: 'building', label: 'Building' },
    { id: 'plan', label: 'Plan' },
    { id: 'paused', label: 'Paused' },
  ];

  const filtered = appState.projects.filter((p) => appState.projectFilter === 'all' || p.status === appState.projectFilter);
  const current = appState.projects.find((p) => p.id === appState.activeProject) || appState.projects[0];

  const newProjectBtn = h('button', {
    class: 'card-action-btn',
    type: 'button',
    'data-new-project-btn': 'true',
    text: '+ New',
    onclick: () => { appState.newProjectOpen = true; renderApp(); },
  });

  const leftCard = h('section', cardAttrs('proj-list', 'var(--plan)', 'projects-sidebar-card'),
    makeCardHead({
      cardId: 'proj-list',
      title: 'Projects',
      pillText: `${filtered.length}`,
      extraRight: threeUp
        ? h('span', { class: 'proj-list-head-actions' }, newProjectBtn, h('button', {
            class: 'card-action-btn',
            type: 'button',
            'data-projects-list-toggle': 'collapse',
            title: 'Collapse the project list into a sidebar',
            'aria-label': 'Collapse the project list',
            text: '‹ Hide',
            onclick: () => {
              if (appState.expandedCard === 'proj-list') appState.expandedCard = null;
              setProjectsListCollapsed(appState, true);
              renderApp();
            },
          }))
        : newProjectBtn,
    }),
    h('div', { class: 'kanban-filter' },
      filters.map((f) =>
        h('button', {
          class: `u-pill ${appState.projectFilter === f.id ? 'accent' : ''}`,
          type: 'button',
          style: { cursor: 'pointer' },
          text: f.label,
          onclick: (e) => {
            appState.projectFilter = f.id;
            reactTo(e.currentTarget, 'inspect', `Filtering projects by "${f.label}".`);
            renderApp();
          },
        }),
      ),
    ),
    h('div', { class: 'u-card-body' }, buildProjectSidebar(ctx, current)),
  );

  const detailCard = !current
    ? h('section', cardAttrs('proj-detail', 'var(--plan)'),
        makeCardHead({ cardId: 'proj-detail', title: 'Projects', pillText: 'Empty' }),
        h('div', { class: 'u-card-body' },
          h('div', { class: 'u-empty-state' },
            h('p', { text: 'No projects registered yet.' }),
            h('button', { class: 'u-btn sm pri', type: 'button', text: '+ New project', onclick: () => { appState.newProjectOpen = true; renderApp(); } }),
          ),
        ),
      )
    : (() => {
        const curKind = current.status === 'needs' ? 'need' : (current.status === 'building' ? 'run' : current.status);
        return h('section', cardAttrs('proj-detail', current.status === 'needs' ? 'var(--need)' : 'var(--run)'),
          makeCardHead({
            cardId: 'proj-detail',
            dotKind: curKind,
            title: current.name,
            pillText: current.statusLabel,
            pillKind: curKind,
            extraRight: h('button', {
              class: 'card-action-btn',
              type: 'button',
              text: ctx.live ? 'Terminal ↗' : 'Terminal ▸',
              onclick: () => {
                if (ctx.live) {
                  window.open(`/term/${encodeURIComponent(current.id)}/`, '_blank', 'noopener');
                  return;
                }
                appState.activeWorkbench = 'terminal';
                setPage('workbench');
              },
            }),
          }),
          h('div', { class: 'proj-subtabs', role: 'tablist', 'aria-label': 'Project views' },
            detailTabs.map((t) =>
              h('button', {
                class: `proj-subtab-btn ${detailTab === t.id ? 'on' : ''}`.trim(),
                type: 'button',
                role: 'tab',
                'aria-selected': detailTab === t.id ? 'true' : 'false',
                'data-project-tab': t.id,
                onclick: () => { appState.projectTab = t.id; renderApp(); },
              },
                h('span', { text: t.label }),
                t.id === 'branch' && current.branchJob
                  ? h('span', { class: `u-dot ${current.branchJob.status === 'ready' || current.branchJob.status === 'failed' ? 'need' : 'run'}` })
                  : null,
              ),
            ),
          ),
          h('div', { class: 'u-card-body' },
            buildProjectTabContent(ctx, current, { mobile: false, tab: detailTab }),
          ),
        );
      })();

  if (threeUp && current) {
    const railCard = h('section', cardAttrs('proj-list', 'var(--plan)', 'proj-rail-card'),
      h('button', {
        class: 'card-action-btn proj-rail-expand',
        type: 'button',
        'data-projects-list-toggle': 'expand',
        title: 'Show the project list',
        'aria-label': 'Expand the project list',
        text: '☰',
        onclick: () => { setProjectsListCollapsed(appState, false); renderApp(); },
      }),
      h('button', {
        class: 'card-action-btn proj-rail-new',
        type: 'button',
        'data-new-project-btn': 'true',
        title: 'New project',
        'aria-label': 'New project',
        text: '+',
        onclick: () => { appState.newProjectOpen = true; renderApp(); },
      }),
      h('div', { class: 'proj-rail-dots' },
        (appState.projectOrganization?.view === 'recent' ? recentProjects(filtered, appState.projectOrganization) : orderedProjects(filtered, appState.projectOrganization)).map((p) => {
          const pillKind = p.status === 'needs' ? 'need' : (p.status === 'building' ? 'run' : p.status);
          return h('button', {
            class: `proj-rail-dot ${current.id === p.id ? 'on' : ''}`.trim(),
            type: 'button',
            'data-rail-project': p.id,
            title: `${p.name} (${p.statusLabel})`,
            'aria-label': `${p.name}, ${p.statusLabel}`,
            onclick: (e) => {
              appState.activeProject = p.id;
              reactTo(e.currentTarget, p.status === 'needs' ? 'alert' : 'inspect', `Switched to ${p.name} (${p.statusLabel}).`);
              renderApp();
            },
          },
            h('span', { class: 'proj-rail-initial', text: (p.name || '?').trim().charAt(0).toUpperCase() }),
            h('span', { class: `u-dot ${pillKind}` }),
          );
        }),
      ),
    );
    return h('div', { class: `projects-layout three-up ${collapsed ? 'list-collapsed' : ''}`.trim(), 'data-projects-layout': 'three-up' },
      collapsed ? railCard : leftCard,
      ctx.buildProjectChatCard(current),
      detailCard,
    );
  }

  const wantLeft = appState.ambientSide === 'left';
  return wantLeft
    ? h('div', { class: 'projects-layout side-left' }, leftCard, detailCard)
    : h('div', { class: 'projects-layout side-right' }, detailCard, leftCard);
}

export function buildMobileFullProjectsBody(ctx) {
  const { h, appState, stage, renderApp } = ctx;
  const current = appState.projects.find((p) => p.id === appState.activeProject) || appState.projects[0];
  if (!current) {
    const emptyBody = h('div', { class: 'mob-content' },
      h('section', { class: 'mob-spot-card' },
        h('div', { class: 'u-empty-state' },
          h('p', { text: 'No projects registered yet.' }),
          h('button', { class: 'u-btn sm pri', type: 'button', 'data-new-project-btn': 'true', text: '+ New project', onclick: () => { appState.newProjectOpen = true; renderApp(); } }),
        ),
      ),
    );
    return { el: emptyBody, scrollEl: emptyBody };
  }
  const curKind = current.status === 'needs' ? 'need' : (current.status === 'building' ? 'run' : current.status);

  const head = h('div', { class: 'mob-proj-head' },
    h('button', {
      class: 'mob-proj-picker-btn',
      type: 'button',
      onclick: () => {
        appState.mobileProjectPickerOpen = !appState.mobileProjectPickerOpen;
        stage.directTo(0, 0.2, 'present');
        renderApp();
      },
    },
      h('span', { class: `u-dot ${curKind}` }),
      h('span', { text: current.name }),
      h('span', { style: { color: 'var(--muted)', fontSize: '0.78rem' }, text: appState.mobileProjectPickerOpen ? '▴' : '▾' }),
    ),
    h('span', { class: `u-pill ${curKind}`, text: current.statusLabel }),
    h('button', {
      class: 'u-btn sm',
      type: 'button',
      style: { marginLeft: 'auto' },
      'data-new-project-btn': 'true',
      text: '+ New',
      onclick: () => { appState.newProjectOpen = true; renderApp(); },
    }),
  );

  const dropdown = appState.mobileProjectPickerOpen
    ? h('div', { class: 'mob-proj-dropdown' },
        appState.projects.map((p) => {
          const pk = p.status === 'needs' ? 'need' : (p.status === 'building' ? 'run' : p.status);
          return h('div', {
            class: 'mob-clean-row',
            style: p.id === current.id ? { borderColor: 'var(--border-hi)', background: 'rgba(255,255,255,0.07)' } : null,
            onclick: () => {
              appState.activeProject = p.id;
              appState.mobileProjectPickerOpen = false;
              stage.directTo(0, 0.28, p.status === 'needs' ? 'alert' : 'present');
              renderApp();
            },
          },
            h('span', { class: `u-dot ${pk}` }),
            h('div', { class: 'mob-clean-row-main' },
              h('div', { class: 'mob-clean-row-title', text: p.name }),
              h('div', { class: 'mob-clean-row-sub', text: p.branch }),
            ),
            h('span', { class: `u-pill ${pk}`, text: p.statusLabel }),
          );
        }),
      )
    : null;

  const tabs = h('div', { class: 'mob-seg-pills scrollable' },
    PROJECT_TABS.map((t) =>
      h('button', {
        class: `mob-seg-btn ${appState.projectTab === t.id ? 'on' : ''}`.trim(),
        type: 'button',
        'data-project-tab': t.id,
        text: t.label,
        onclick: () => { appState.projectTab = t.id; renderApp(); },
      }),
    ),
  );

  const body = h('div', { class: 'mob-content' },
    head,
    dropdown,
    tabs,
    h('section', { class: 'mob-spot-card' },
      buildProjectTabContent(ctx, current, { mobile: true }),
    ),
  );
  return { el: body, scrollEl: body };
}


// ============================================================================
// STEP 5: CHAT ERGONOMICS, MODE CONTROLS & ATTACHMENTS UX
// ============================================================================

export function runCompactContext(ctx) {
  const { appState, nextMsgId, pushToast, setPersonaLine, renderApp } = ctx;
  const before = appState.contextPct;
  appState.contextPct = 18;
  appState.messages.push({
    id: nextMsgId(),
    role: 'system-compact',
    text: `Compacted earlier turns (${before}% → 18% context used). Key decisions and active plan preserved.`,
  });
  logActivity(appState, { kind: 'system', title: `Compacted chat context (${before}% → 18%)`, detail: 'Older turns summarized cleanly', page: 'chat' });
  setPersonaLine(`Compacted context from ${before}% down to 18%. Plenty of headroom now.`);
  pushToast({ text: `Context compacted (${before}% → 18%).`, kind: 'run', durationMs: 3400 });
  renderApp();
}

// Plan-First / Build and the engine choice are set from the controls bar and from the composer's ⋯ menu,
// so both go through these two.
export function setChatMode(ctx, mode) {
  const { appState, pushToast, renderApp } = ctx;
  appState.chatMode = mode;
  if (mode === 'plan') pushToast({ text: 'Plan-First mode active.', kind: 'info', durationMs: 2200 });
  else pushToast({ text: 'Build mode active — Neon executes directly.', kind: 'run', durationMs: 2200 });
  renderApp();
}

export function setChatEngine(ctx, engineId) {
  const { appState, pushToast, renderApp } = ctx;
  appState.selectedEngine = engineId;
  appState.privateMode = engineId === 'local';
  pushToast({ text: `Engine switched to ${getEngineMeta(engineId).label}.`, kind: 'info', durationMs: 2600 });
  renderApp();
}

export function buildChatControlsBar(ctx, { mobile = false } = {}) {
  const { h, appState, pushToast, renderApp } = ctx;
  const pct = appState.contextPct;
  const highCtx = pct >= 75;
  const effectiveEngine = appState.privateMode ? 'local' : appState.selectedEngine;

  return h('div', { class: `chat-controls-bar ${mobile ? 'mobile' : ''}`.trim(), 'data-chat-controls': 'true' },
    // Plan-First vs Build mode toggle
    h('div', { class: 'chat-mode-seg', role: 'group', 'aria-label': 'Operating mode' },
      h('button', {
        class: `chat-mode-btn ${appState.chatMode === 'plan' ? 'on' : ''}`.trim(),
        type: 'button',
        'data-chat-mode': 'plan',
        title: 'Plan-First: propose steps and confirm before edits',
        text: 'Plan-First',
        onclick: () => setChatMode(ctx, 'plan'),
      }),
      h('button', {
        class: `chat-mode-btn ${appState.chatMode === 'build' ? 'on' : ''}`.trim(),
        type: 'button',
        'data-chat-mode': 'build',
        title: 'Build mode: execute changes directly',
        text: 'Build',
        onclick: () => setChatMode(ctx, 'build'),
      }),
    ),
    // Engine picker
    h('select', {
      class: 'chat-engine-select',
      'aria-label': 'Chat engine',
      'data-engine-picker': 'true',
      onchange: (e) => setChatEngine(ctx, e.target.value),
    },
      ENGINE_OPTIONS.map((eng) =>
        h('option', {
          value: eng.id,
          selected: effectiveEngine === eng.id ? 'selected' : null,
          text: mobile ? eng.short : eng.label,
        }),
      ),
    ),
    // Context-pressure /compact pill
    h('button', {
      class: `ctx-pressure-pill ${highCtx ? 'high' : ''}`.trim(),
      type: 'button',
      'data-compact-btn': 'true',
      title: `Context window ${pct}% used — click to run /compact`,
      onclick: () => runCompactContext(ctx),
    },
      h('span', { class: 'ctx-meter' }, h('i', { style: { width: `${Math.min(100, pct)}%` } })),
      h('span', { text: highCtx ? `${pct}% · /compact` : `${pct}% ctx` }),
    ),
  );
}

// Safe DOM-based syntax highlighting (no innerHTML)
const CODE_TOKEN_RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|export|import|from|class|async|await|try|catch|true|false|null|undefined|new|this)\b|\b\d+(?:\.\d+)?\b)/g;

function highlightCodeLine(h, line) {
  const parts = [];
  let last = 0;
  let m;
  CODE_TOKEN_RE.lastIndex = 0;
  while ((m = CODE_TOKEN_RE.exec(line)) !== null) {
    if (m.index > last) parts.push(line.slice(last, m.index));
    const tok = m[0];
    let cls = 'tok-kw';
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'tok-com';
    else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) cls = 'tok-str';
    else if (/^\d/.test(tok)) cls = 'tok-num';
    parts.push(h('span', { class: cls, text: tok }));
    last = m.index + tok.length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

export function buildSyntaxCodeBlock(ctx, block) {
  const { h, appState, pushToast, renderApp } = ctx;
  const copied = appState.copiedMsgId === `code:${block.id}`;
  const lines = String(block.code || '').split('\n');

  return h('div', { class: 'syntax-code-card', 'data-code-block': block.id },
    h('div', { class: 'syntax-code-head' },
      h('span', { class: 'syntax-code-lang', text: block.lang || 'code' }),
      block.filename ? h('span', { class: 'syntax-code-file', text: block.filename }) : null,
      h('button', {
        class: 'msg-action-btn',
        type: 'button',
        'data-copy-code': block.id,
        text: copied ? '✓ Copied' : 'Copy code',
        onclick: () => {
          try { navigator.clipboard?.writeText(block.code)?.catch?.(() => {}); } catch {}
          appState.copiedMsgId = `code:${block.id}`;
          pushToast({ text: `Copied ${block.filename || block.lang || 'code'} block.`, kind: 'info', durationMs: 2200 });
          setTimeout(() => {
            if (appState.copiedMsgId === `code:${block.id}`) {
              appState.copiedMsgId = null;
              renderApp();
            }
          }, 1800);
          renderApp();
        },
      }),
    ),
    h('pre', { class: 'syntax-code-pre' },
      lines.map((line) => h('div', { class: 'syntax-code-line' }, ...highlightCodeLine(h, line))),
    ),
  );
}

export function regenerateNeonMessage(ctx, msg) {
  const { appState, pushToast, renderApp } = ctx;
  const ver = (msg.regenVersion || 1) + 1;
  msg.regenVersion = ver;
  const eng = getEngineMeta(appState.privateMode ? 'local' : appState.selectedEngine);
  msg.engine = eng.label;
  msg.meta = `Regenerated v${ver} · ${appState.chatMode === 'plan' ? 'Plan-First' : 'Build'}`;
  const baseText = msg.origText || msg.text;
  msg.origText = baseText;
  msg.text = `${baseText} (Refined v${ver} via ${eng.short} — tightened wording and verified references.)`;
  logActivity(appState, { kind: 'runs', title: `Regenerated reply (v${ver})`, detail: `Engine: ${eng.label}`, page: 'chat' });
  pushToast({ text: `Regenerated reply v${ver} with ${eng.short}.`, kind: 'run', durationMs: 2800 });
  renderApp();
}

export function saveEditedUserMessage(ctx, msg, newText) {
  const { appState, nextMsgId, pushToast, renderApp } = ctx;
  const trimmed = String(newText || '').trim();
  if (!trimmed) return;
  msg.text = trimmed;
  msg.edited = true;
  appState.editingMsgId = null;
  appState.editingMsgText = '';
  const idx = appState.messages.indexOf(msg);
  if (idx >= 0) {
    const next = appState.messages[idx + 1];
    const eng = getEngineMeta(appState.privateMode ? 'local' : appState.selectedEngine);
    const updatedReply = `Updated response for your edited prompt ("${trimmed.slice(0, 64)}${trimmed.length > 64 ? '…' : ''}") in ${appState.chatMode === 'plan' ? 'Plan-First' : 'Build'} mode.`;
    if (next && next.role === 'neon') {
      next.text = updatedReply;
      next.engine = eng.label;
      next.meta = `Resent · ${eng.short}`;
    } else {
      appState.messages.splice(idx + 1, 0, {
        id: nextMsgId(),
        role: 'neon',
        engine: eng.label,
        meta: `Resent · ${eng.short}`,
        text: updatedReply,
      });
    }
  }
  logActivity(appState, { kind: 'runs', title: 'Edited & resent message', detail: trimmed.slice(0, 60), page: 'chat' });
  pushToast({ text: 'Edited message and resent cleanly.', kind: 'run', durationMs: 3000 });
  renderApp();
}

export function queueAttachmentWithProgress(ctx, { name, kind = 'image', size = '280 KB', previewUrl = null, simulateError = false }) {
  const { appState, pushToast, renderApp } = ctx;
  const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
  const item = {
    id,
    name,
    kind,
    size,
    status: 'uploading',
    progress: 18,
    error: '',
    previewUrl: previewUrl || (kind === 'image' ? makeSamplePreviewDataUrl(name, '#0f172a', '#38bdf8') : null),
  };
  appState.attachments.push(item);
  renderApp();

  setTimeout(() => {
    if (!appState.attachments.includes(item)) return;
    item.progress = 68;
    renderApp();
  }, 220);

  setTimeout(() => {
    if (!appState.attachments.includes(item)) return;
    if (simulateError) {
      item.status = 'error';
      item.progress = 0;
      item.error = 'Upload failed · Exceeds 25 MB limit';
      pushToast({ text: `${name}: ${item.error}`, kind: 'need', durationMs: 4200 });
    } else {
      item.status = 'ready';
      item.progress = 100;
    }
    renderApp();
  }, 540);
}

export function retryFailedAttachment(ctx, att) {
  const { appState, pushToast, renderApp } = ctx;
  att.status = 'uploading';
  att.progress = 35;
  att.error = '';
  renderApp();
  setTimeout(() => {
    if (!appState.attachments.includes(att)) return;
    att.status = 'ready';
    att.progress = 100;
    pushToast({ text: `Uploaded ${att.name}.`, kind: 'run', durationMs: 2600 });
    renderApp();
  }, 380);
}

export function buildImageLightbox(ctx) {
  const { h, appState, renderApp } = ctx;
  const att = appState.lightboxAttachment;
  if (!att) return null;

  return h('div', {
    class: 'cmd-palette-backdrop lightbox-backdrop',
    'data-image-lightbox': 'true',
    onclick: (e) => {
      if (e.target === e.currentTarget) {
        appState.lightboxAttachment = null;
        renderApp();
      }
    },
  },
    h('div', { class: 'lightbox-dialog', role: 'dialog', 'aria-label': `Preview ${att.name}` },
      h('div', { class: 'lightbox-head' },
        h('div', null,
          h('strong', { text: att.name }),
          h('span', { class: 'side-drawer-sub', text: `${att.size || 'Image'} · Click outside or press Esc to close` }),
        ),
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          text: 'Close',
          onclick: () => { appState.lightboxAttachment = null; renderApp(); },
        }),
      ),
      h('img', {
        class: 'lightbox-img',
        src: att.previewUrl || makeSamplePreviewDataUrl(att.name),
        alt: att.name,
      }),
    ),
  );
}


// ============================================================================
// STEP 6: REAL SEARCH (⌘K) & THREAD HYGIENE
// ============================================================================

export function getUnreadThreadTotal(appState) {
  return appState.threads
    .filter((t) => !t.archived)
    .reduce((sum, t) => sum + (t.unread || 0), 0);
}

export function selectThread(ctx, th, { highlightMsgId = null } = {}) {
  const { appState, setPage, renderApp } = ctx;
  if (!th) return;
  th.unread = 0;
  appState.activeThread = th.id;
  appState.messages = th.messages;
  appState.highlightMsgId = highlightMsgId || null;
  if (appState.page !== 'chat') {
    setPage('chat');
  } else {
    renderApp();
  }
  if (highlightMsgId) {
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-msg-id="${highlightMsgId}"]`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    setTimeout(() => {
      if (appState.highlightMsgId === highlightMsgId) {
        appState.highlightMsgId = null;
        renderApp();
      }
    }, 3200);
  }
}

export function getFilteredThreads(appState) {
  const f = appState.threadFilter || 'all';
  const q = (appState.threadSearch || '').trim().toLowerCase();
  const list = appState.threads.filter((th) => {
    if (f === 'archived') {
      if (!th.archived) return false;
    } else {
      if (th.archived) return false;
      if (f === 'unread' && !(th.unread > 0)) return false;
      if (f === 'pinned' && !th.pinned) return false;
    }
    if (!q) return true;
    const hay = `${th.title} ${th.preview || ''} ${(th.messages || []).map((m) => m.text).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });
  return list.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
}

export function buildThreadHygieneList(ctx, { compact = false, onSelect = null } = {}) {
  const { h, appState, pushToast, renderApp } = ctx;
  const filters = [
    { id: 'all', label: 'All' },
    { id: 'unread', label: `Unread (${getUnreadThreadTotal(appState)})` },
    { id: 'pinned', label: 'Pinned' },
    { id: 'archived', label: 'Archived' },
  ];
  const visible = getFilteredThreads(appState);

  return h('div', { class: `thread-hygiene-wrap ${compact ? 'compact' : ''}`.trim(), 'data-thread-hygiene': 'true' },
    h('div', { class: 'thread-filter-bar' },
      h('input', {
        type: 'search',
        class: 'beta-input sm thread-search-inp',
        placeholder: 'Filter threads…',
        value: appState.threadSearch || '',
        oninput: (e) => {
          appState.threadSearch = e.target.value;
          renderApp();
        },
      }),
      h('div', { class: 'needs-filter-row' },
        filters.map((f) =>
          h('button', {
            class: `needs-filter-chip ${appState.threadFilter === f.id ? 'on' : ''}`.trim(),
            type: 'button',
            'data-thread-filter': f.id,
            text: f.label,
            onclick: () => { appState.threadFilter = f.id; renderApp(); },
          }),
        ),
      ),
    ),
    h('div', { class: 'thread-list-scroll' },
      visible.length === 0
        ? h('div', { class: 'u-empty-state' },
            h('p', { text: appState.threadFilter === 'archived' ? 'No archived threads.' : 'No threads match this filter.' }),
            appState.threadFilter !== 'all' || appState.threadSearch
              ? h('button', {
                  class: 'u-btn sm',
                  type: 'button',
                  text: 'Reset filter',
                  onclick: () => { appState.threadFilter = 'all'; appState.threadSearch = ''; renderApp(); },
                })
              : null,
          )
        : visible.map((th) => {
            const isActive = appState.activeThread === th.id;
            const isRenaming = appState.renamingThreadId === th.id;
            return h('div', {
              class: `u-row clickable chat-thread-row ${isActive ? 'active' : ''} ${th.pinned ? 'is-pinned' : ''}`.trim(),
              'data-thread-id': th.id,
              onclick: () => {
                if (isRenaming) return;
                selectThread(ctx, th);
                if (onSelect) onSelect(th);
              },
            },
              h('div', { class: 'u-row-main' },
                isRenaming
                  ? h('input', {
                      type: 'text',
                      class: 'beta-input sm',
                      value: th.title,
                      'data-rename-input': th.id,
                      onclick: (e) => e.stopPropagation(),
                      onkeydown: (e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          th.title = e.target.value.trim() || th.title;
                          appState.renamingThreadId = null;
                          pushToast({ text: `Renamed thread to "${th.title}".`, kind: 'info', durationMs: 2400 });
                          renderApp();
                        } else if (e.key === 'Escape') {
                          appState.renamingThreadId = null;
                          renderApp();
                        }
                      },
                      onblur: (e) => {
                        th.title = e.target.value.trim() || th.title;
                        appState.renamingThreadId = null;
                        renderApp();
                      },
                    })
                  : h('div', { class: 'u-row-title-line' },
                      th.pinned ? h('span', { class: 'thread-pin-ico', title: 'Pinned', text: '📌' }) : null,
                      h('span', { class: 'u-row-title', text: th.title }),
                      th.unread > 0 ? h('span', { class: 'thread-unread-badge', 'data-unread-badge': th.id, text: String(th.unread) }) : null,
                    ),
                h('div', { class: 'u-row-sub', text: `${th.time} · ${th.preview}` }),
              ),
              h('div', { class: 'thread-row-actions', onclick: (e) => e.stopPropagation() },
                h('button', {
                  class: `msg-action-btn ${th.pinned ? 'on' : ''}`.trim(),
                  type: 'button',
                  title: th.pinned ? 'Unpin thread' : 'Pin thread',
                  'data-thread-pin': th.id,
                  text: th.pinned ? 'Unpin' : 'Pin',
                  onclick: () => { th.pinned = !th.pinned; renderApp(); },
                }),
                h('button', {
                  class: 'msg-action-btn',
                  type: 'button',
                  title: 'Rename thread',
                  'data-thread-rename': th.id,
                  text: '✎',
                  onclick: () => {
                    appState.renamingThreadId = th.id;
                    renderApp();
                    requestAnimationFrame(() => {
                      const inp = document.querySelector(`[data-rename-input="${th.id}"]`);
                      if (inp) { inp.focus(); inp.select(); }
                    });
                  },
                }),
                h('button', {
                  class: 'msg-action-btn',
                  type: 'button',
                  title: th.archived ? 'Restore from archive' : 'Archive thread',
                  'data-thread-archive': th.id,
                  text: th.archived ? 'Restore' : 'Archive',
                  onclick: () => {
                    const prev = th.archived;
                    th.archived = !th.archived;
                    pushToast({
                      text: th.archived ? `Archived "${th.title}".` : `Restored "${th.title}".`,
                      kind: 'info',
                      durationMs: 4500,
                      undo: () => { th.archived = prev; renderApp(); },
                    });
                  },
                }),
                h('button', {
                  class: 'msg-action-btn danger',
                  type: 'button',
                  title: 'Delete thread',
                  'data-thread-delete': th.id,
                  text: '×',
                  onclick: () => {
                    const idx = appState.threads.indexOf(th);
                    if (idx < 0) return;
                    appState.threads.splice(idx, 1);
                    if (appState.activeThread === th.id && appState.threads.length > 0) {
                      appState.activeThread = appState.threads[0].id;
                      appState.messages = appState.threads[0].messages;
                    }
                    pushToast({
                      text: `Deleted "${th.title}".`,
                      kind: 'need',
                      durationMs: 5000,
                      undo: () => {
                        appState.threads.splice(idx, 0, th);
                        renderApp();
                      },
                    });
                  },
                }),
              ),
            );
          }),
    ),
  );
}

export function getRealSearchItems(ctx, stageItems = []) {
  const { appState, setPage, startFreshThread, approveNeedItem, openShortcutSheet } = ctx;
  const items = [];

  // 1. Chat Transcripts (threads + individual messages)
  appState.threads.forEach((th) => {
    items.push({
      group: 'Chat Transcripts',
      tier: 'primary',
      title: th.title,
      sub: `${th.scopeLabel || 'Chat'} · ${th.preview || ''}`,
      searchText: `${th.title} ${th.preview || ''} ${th.scopeLabel || ''}`,
      badge: th.unread > 0 ? `${th.unread} new` : 'Thread',
      run: () => selectThread(ctx, th),
    });
    (th.messages || []).forEach((m) => {
      if (!m.text || m.role === 'system-compact') return;
      items.push({
        group: 'Chat Transcripts',
        tier: 'primary',
        title: `${th.title}: "${m.text.slice(0, 68)}${m.text.length > 68 ? '…' : ''}"`,
        sub: `${m.role === 'me' ? 'Alex' : (m.engine || 'Neon')} · Jump to turn`,
        searchText: `${th.title} ${m.text} ${m.meta || ''}`,
        badge: 'Message',
        run: () => selectThread(ctx, th, { highlightMsgId: m.id }),
      });
    });
  });

  // 2. Memory & Vault Notes
  (appState.vaultNotes || []).forEach((v) => {
    items.push({
      group: 'Memory & Vault',
      tier: 'primary',
      title: v.title,
      sub: `${v.path} · ${v.snippet}`,
      searchText: `${v.title} ${v.path} ${v.wing} ${v.snippet}`,
      badge: v.wing,
      run: () => {
        appState.activeSettingsTab = 'memory';
        setPage('settings');
      },
    });
  });
  (appState.settingsData?.memoryInbox || []).forEach((m) => {
    items.push({
      group: 'Memory & Vault',
      tier: 'primary',
      title: `[Inbox] ${m.title}`,
      sub: `${m.wing}/${m.room} · ${m.snippet}`,
      searchText: `${m.title} ${m.wing} ${m.room} ${m.snippet}`,
      badge: m.status === 'pending' ? 'Review' : m.status,
      run: () => {
        appState.activeSettingsTab = 'memory';
        setPage('settings');
      },
    });
  });

  // 3. Projects & Plans
  appState.projects.forEach((p) => {
    items.push({
      group: 'Projects & Plans',
      tier: 'primary',
      title: `Project · ${p.name}`,
      sub: `${p.statusLabel} · ${p.branch} · ${p.summary}`,
      searchText: `${p.name} ${p.branch} ${p.summary} ${(p.steps || []).map((s) => s.text).join(' ')}`,
      badge: p.statusLabel,
      run: () => {
        appState.activeProject = p.id;
        appState.projectTab = 'plan';
        setPage('projects');
      },
    });
    if (p.branchJob) {
      items.push({
        group: 'Projects & Plans',
        tier: 'primary',
        title: `Branch Job · ${p.name} (${p.branchJob.branch})`,
        sub: `${p.branchJob.status} · ${p.branchJob.filesChanged} files changed`,
        searchText: `branch job diff merge ${p.name} ${p.branchJob.branch}`,
        badge: 'Branch',
        run: () => {
          appState.activeProject = p.id;
          appState.projectTab = 'branch';
          setPage('projects');
        },
      });
    }
  });

  // 4. Settings (all 7 tabs)
  SETTINGS_TABS.forEach((t) => {
    items.push({
      group: 'Settings',
      tier: 'primary',
      title: `Settings · ${t.label}`,
      sub: t.sub,
      searchText: `settings ${t.id} ${t.label} ${t.sub}`,
      badge: t.ico,
      run: () => {
        appState.activeSettingsTab = t.id;
        setPage('settings');
      },
    });
  });

  // 5. Actions & Navigation
  const pending = appState.needs.filter((n) => !n.done);
  items.push(
    { group: 'Actions', tier: 'primary', title: 'New Chat Thread', sub: 'Start a fresh conversation (/new)', searchText: 'new chat thread fresh', badge: '+ New', run: () => startFreshThread() },
    { group: 'Actions', tier: 'primary', title: 'Compact Chat Context (/compact)', sub: `Current usage: ${appState.contextPct}%`, searchText: 'compact context tokens memory', badge: `${appState.contextPct}%`, run: () => runCompactContext(ctx) },
    { group: 'Actions', tier: 'primary', title: 'Open Recent Activity Drawer', sub: `${appState.activityLog.length} recent events`, searchText: 'activity audit log history recent', badge: '◷', run: () => { appState.activityDrawerOpen = true; ctx.renderApp(); } },
    { group: 'Actions', tier: 'primary', title: 'Keyboard & Spoken Shortcuts', sub: 'View hotkeys and voice commands (?)', searchText: 'shortcuts help hotkeys voice', badge: '?', run: () => openShortcutSheet() },
  );
  if (pending.length) {
    items.push({
      group: 'Actions',
      tier: 'primary',
      title: `Approve "${pending[0].title}"`,
      sub: `${pending.length} pending in Needs you`,
      searchText: `approve need ${pending[0].title}`,
      badge: 'Approve',
      run: () => approveNeedItem(pending[0]),
    });
  }

  // 6. Stage (3D Sanctuary) — secondary group
  stageItems.forEach((st) => {
    items.push({
      ...st,
      group: 'Stage · 3D Sanctuary',
      tier: 'stage',
      searchText: `stage 3d sanctuary avatar ${st.group} ${st.title} ${st.sub}`,
    });
  });

  return items;
}

export function buildRealCommandPalette(ctx, stageItems = []) {
  const { h, appState, getShortcutLabel, setPage, setPersonaLine, stage, renderApp } = ctx;
  if (!appState.cmdPaletteOpen) return null;

  const close = () => {
    appState.cmdPaletteOpen = false;
    appState.cmdQuery = '';
    appState.cmdSelectedIdx = 0;
    renderApp();
  };

  const runCustomAsk = (text) => {
    appState.cmdPaletteOpen = false;
    appState.cmdQuery = '';
    ctx.submitComposerPrompt(text);
    setPage('chat');
  };

  const getMatches = (rawQ) => {
    const q = (rawQ || '').trim().toLowerCase();
    const all = getRealSearchItems(ctx, stageItems);
    if (!q) {
      const primary = all.filter((it) => it.tier === 'primary');
      // Curated default mix: 2 transcripts, 2 vault notes, 2 projects, 2 settings, 2 actions
      const picked = [];
      const counts = {};
      for (const it of primary) {
        counts[it.group] = (counts[it.group] || 0) + 1;
        if (counts[it.group] <= 2) picked.push(it);
        if (picked.length >= 10) break;
      }
      if (appState.cmdShowStage) {
        picked.push(...all.filter((it) => it.tier === 'stage'));
      }
      return picked;
    }
    const primaryHits = all.filter((it) => it.tier === 'primary' && `${it.group} ${it.title} ${it.sub} ${it.searchText || ''}`.toLowerCase().includes(q));
    const stageHits = all.filter((it) => it.tier === 'stage' && `${it.group} ${it.title} ${it.sub} ${it.searchText || ''}`.toLowerCase().includes(q));
    return [...primaryHits.slice(0, 12), ...stageHits.slice(0, 6)];
  };

  const renderList = (container) => {
    const curQ = appState.cmdQuery.trim();
    const matches = getMatches(curQ);
    if (appState.cmdSelectedIdx >= matches.length) appState.cmdSelectedIdx = 0;

    const nodes = [];
    let lastGroup = '';
    matches.forEach((it, idx) => {
      if (it.group !== lastGroup) {
        lastGroup = it.group;
        nodes.push(h('div', { class: `cmd-group-head ${it.tier === 'stage' ? 'stage' : ''}`.trim(), text: it.group }));
      }
      nodes.push(
        h('button', {
          class: `cmd-item ${idx === appState.cmdSelectedIdx ? 'selected' : ''}`.trim(),
          type: 'button',
          'data-cmd-group': it.group,
          onclick: () => {
            appState.cmdPaletteOpen = false;
            appState.cmdQuery = '';
            it.run();
          },
        },
          h('div', { class: 'u-row-main' },
            h('div', { class: 'u-row-title', text: it.title }),
            h('div', { class: 'u-row-sub', text: it.sub }),
          ),
          h('span', { class: `u-pill ${it.tier === 'stage' ? 'plan' : 'accent'}`, text: it.badge }),
        ),
      );
    });

    if (!curQ) {
      nodes.push(
        h('button', {
          class: 'cmd-stage-toggle',
          type: 'button',
          'data-toggle-stage-group': 'true',
          text: appState.cmdShowStage ? '▴ Hide Stage & 3D Sanctuary actions' : `▾ Show Stage & 3D Sanctuary actions (${stageItems.length})`,
          onclick: () => {
            appState.cmdShowStage = !appState.cmdShowStage;
            renderList(container);
          },
        }),
      );
    }

    if (curQ) {
      nodes.push(
        h('button', {
          class: 'cmd-item',
          type: 'button',
          onclick: () => runCustomAsk(curQ),
        },
          h('div', { class: 'u-row-main' },
            h('div', { class: 'u-row-title', text: `Ask Neon: "${curQ}"` }),
            h('div', { class: 'u-row-sub', text: 'Send directly to Chat with live response' }),
          ),
          h('span', { class: 'u-pill run', text: 'Send' }),
        ),
      );
    }

    container.replaceChildren(...nodes);
  };

  const listEl = h('div', { id: 'cmd-palette-list', class: 'cmd-palette-list' });
  const input = h('input', {
    id: 'cmd-palette-input',
    type: 'text',
    value: appState.cmdQuery,
    placeholder: `Search chats, memory vault, projects, settings… (${getShortcutLabel()})`,
    oninput: (e) => {
      appState.cmdQuery = e.target.value;
      appState.cmdSelectedIdx = 0;
      renderList(listEl);
    },
    onkeydown: (e) => {
      const matches = getMatches(input.value);
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (matches.length) {
          appState.cmdSelectedIdx = (appState.cmdSelectedIdx + 1) % matches.length;
          renderList(listEl);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (matches.length) {
          appState.cmdSelectedIdx = (appState.cmdSelectedIdx - 1 + matches.length) % matches.length;
          renderList(listEl);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = matches[appState.cmdSelectedIdx] || matches[0];
        if (chosen) {
          appState.cmdPaletteOpen = false;
          appState.cmdQuery = '';
          chosen.run();
        } else if (input.value.trim()) {
          runCustomAsk(input.value.trim());
        }
      }
    },
  });

  renderList(listEl);

  return h('div', {
    class: 'cmd-palette-backdrop',
    'data-cmd-palette': 'true',
    onclick: (e) => { if (e.target === e.currentTarget) close(); },
  },
    h('div', { class: 'cmd-palette-dialog', role: 'dialog', 'aria-label': 'Neon Search & Command Palette' },
      h('div', { class: 'cmd-palette-head' },
        h('span', { class: 'studio-dot' }),
        input,
        h('button', { class: 'u-btn sm', type: 'button', text: 'Esc', onclick: close }),
      ),
      listEl,
    ),
  );
}


// ============================================================================
// STEP 7: DRAGGABLE DESKTOP SPLIT, WORKBENCH REPLY DRAWER & PERSISTENT STATE
// ============================================================================

export function applyDesktopSplitPreset(ctx, preset) {
  const { appState, transitionPresenceTo, renderApp, pushToast, stage } = ctx;
  appState.desktopSplitPreset = preset;
  if (preset === 'sanctuary') {
    appState.desktopSplitPct = 36.5;
    appState.presenceOverride = 'avatar';
    transitionPresenceTo('avatar', { reason: 'Sanctuary 36/64 split — Neon centered in her room.' });
  } else if (preset === 'work') {
    appState.desktopSplitPct = 68;
    appState.presenceOverride = 'avatar';
    transitionPresenceTo('avatar', { reason: 'Work 68/32 split — wider workspace with Neon beside you.' });
  } else {
    appState.desktopSplitPreset = 'full';
    appState.presenceOverride = 'voice';
    transitionPresenceTo('voice', { reason: 'Full-width 100/0 — Neon hidden while you focus.' });
    pushToast({ text: 'Layout: Full-width (100/0 · Neon hidden)', kind: 'info', durationMs: 2200 });
  }
  renderApp();
  requestAnimationFrame(() => stage._resize?.());
}

export function buildDraggableSplitDivider(ctx) {
  const { h, appState, stage } = ctx;

  let dragging = false;

  // Two arrows on the handle snap the divider either way. Hiding Neon is the
  // Hide Neon button's job, so there is no third "full width" control here.
  const nudge = (preset, glyph, label) => h('button', {
    class: 'split-nudge',
    type: 'button',
    title: label,
    'aria-label': label,
    'data-split-preset': preset,
    text: glyph,
    onpointerdown: (e) => e.stopPropagation(),
    ondblclick: (e) => e.stopPropagation(),
    onclick: (e) => { e.stopPropagation(); applyDesktopSplitPreset(ctx, preset); },
  });
  const moreNeon = nudge('sanctuary', '‹', 'Give Neon more room');
  const moreWork = nudge('work', '›', 'Give the workspace more room');
  const syncNudges = () => {
    const pct = appState.desktopSplitPct || 36.5;
    moreNeon.disabled = pct <= 36.5;
    moreWork.disabled = pct >= 68;
  };
  syncNudges();

  const divider = h('div', {
    class: 'ambient-split-divider',
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-label': 'Drag to resize workspace and Tech Sanctuary split',
    'aria-valuenow': String(Math.round(appState.desktopSplitPct || 36.5)),
    tabindex: '0',
    'data-split-divider': 'true',
    title: 'Drag to resize · Double-click to switch sizes',
    ondblclick: () => {
      const next = appState.desktopSplitPct >= 54 ? 'sanctuary' : 'work';
      applyDesktopSplitPreset(ctx, next);
    },
    onkeydown: (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const delta = e.key === 'ArrowLeft' ? -4 : 4;
        appState.desktopSplitPct = Math.max(26, Math.min(76, (appState.desktopSplitPct || 36.5) + delta));
        appState.desktopSplitPreset = appState.desktopSplitPct >= 54 ? 'work' : 'sanctuary';
        const splitEl = divider.parentElement;
        if (splitEl) splitEl.style.setProperty('--ambient-left-pct', `${appState.desktopSplitPct}%`);
        syncNudges();
        stage._resize?.();
      }
    },
    onpointerdown: (e) => {
      const splitEl = divider.parentElement;
      if (!splitEl) return;
      dragging = true;
      divider.classList.add('dragging');
      divider.setPointerCapture?.(e.pointerId);
      const rect = splitEl.getBoundingClientRect();
      const onMove = (ev) => {
        if (!dragging || !rect.width) return;
        const pct = Math.max(26, Math.min(76, ((ev.clientX - rect.left) / rect.width) * 100));
        appState.desktopSplitPct = Math.round(pct * 10) / 10;
        appState.desktopSplitPreset = pct >= 54 ? 'work' : 'sanctuary';
        splitEl.style.setProperty('--ambient-left-pct', `${appState.desktopSplitPct}%`);
        divider.setAttribute('aria-valuenow', String(Math.round(appState.desktopSplitPct)));
        stage._resize?.();
      };
      const onUp = (ev) => {
        if (!dragging) return;
        dragging = false;
        divider.classList.remove('dragging');
        divider.releasePointerCapture?.(ev.pointerId);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        ctx.renderApp();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
  },
    moreNeon,
    h('span', { class: 'ambient-split-grip', 'aria-hidden': 'true' }),
    moreWork,
  );

  return divider;
}

export function buildWhisperReplyDrawer(ctx) {
  const { h, appState, buildMessageBubble, setPage, nextMsgId, renderApp } = ctx;
  if (!appState.replyDrawerOpen) return null;

  const msgs = appState.replyDrawerMessages || [];
  const inp = h('input', {
    type: 'text',
    class: 'beta-input sm',
    placeholder: 'Follow up right here without leaving Workbench…',
    onkeydown: (e) => {
      if (e.key === 'Enter' && inp.value.trim()) {
        e.preventDefault();
        sendFollowUp();
      }
    },
  });
  const sendFollowUp = () => {
    const txt = inp.value.trim();
    if (!txt) return;
    const eng = getEngineMeta(appState.privateMode ? 'local' : appState.selectedEngine);
    msgs.push({ id: nextMsgId(), role: 'me', text: txt, privateOnly: appState.privateMode });
    msgs.push({
      id: nextMsgId(),
      role: 'neon',
      engine: eng.label,
      privateOnly: appState.privateMode,
      meta: `Drawer · ${appState.page}`,
      text: `Handled "${txt}" right alongside your ${appState.page} view without interrupting your session.`,
    });
    inp.value = '';
    renderApp();
  };

  return h('aside', {
    class: 'whisper-reply-drawer',
    role: 'complementary',
    'aria-label': 'Neon Reply Drawer',
    'data-reply-drawer': 'true',
  },
    h('div', { class: 'side-drawer-head' },
      h('div', null,
        h('strong', { text: 'Neon Reply Drawer' }),
        h('span', { class: 'side-drawer-sub', text: `Staying on ${appState.page} · full structured reply` }),
      ),
      h('div', { style: { display: 'flex', gap: '4px' } },
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          text: 'Open in Chat ↗',
          onclick: () => {
            appState.replyDrawerOpen = false;
            setPage('chat');
          },
        }),
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          text: '×',
          'aria-label': 'Close reply drawer',
          onclick: () => { appState.replyDrawerOpen = false; renderApp(); },
        }),
      ),
    ),
    h('div', { class: 'reply-drawer-feed' },
      msgs.length === 0
        ? h('div', { class: 'u-empty-state' }, h('p', { text: 'Ask Neon from the bottom bar and replies will appear here.' }))
        : msgs.map((m) => buildMessageBubble(m)),
    ),
    h('div', { class: 'reply-drawer-foot' },
      inp,
      h('button', { class: 'u-btn sm pri', type: 'button', text: 'Send', onclick: sendFollowUp }),
    ),
  );
}

export function runTerminalCommand(ctx, hostId, rawCmd) {
  const { appState, renderApp } = ctx;
  const cmd = String(rawCmd || '').trim();
  const sess = appState.terminalSessions[hostId] || appState.terminalSessions['host-primary'];
  if (!sess || !cmd) return;
  const prompt = hostId === 'host-ops' ? 'neon@ops:~$ ' : (hostId === 'gpu-node' ? 'neon@gpu:~$ ' : 'neon@host:~/neon$ ');
  if (cmd === 'clear') {
    sess.lines = [`${prompt}# buffer cleared`];
    sess.input = '';
    renderApp();
    return;
  }
  sess.lines.push(`${prompt}${cmd}`);
  if (cmd === 'help') {
    sess.lines.push('Mock shell commands: git status, uptime, ls, health, rocm-smi, clear');
  } else if (cmd.startsWith('git')) {
    sess.lines.push('## beta-readiness', ' M v1/web/ui/mockups/ui-schemes-app.js', ' A v1/web/ui/mockups/ui-schemes-beta.js');
  } else if (cmd === 'uptime') {
    sess.lines.push(' 08:19:04 up 19 days,  4:17,  1 user,  load average: 0.12, 0.16, 0.15');
  } else if (cmd === 'ls') {
    sess.lines.push('ui-schemes.html  ui-schemes.css  ui-schemes-app.js  ui-schemes-beta.js  ui-schemes-stage.js');
  } else if (cmd.includes('health')) {
    sess.lines.push('{"ok":true,"host":"server","port":8900,"stt":"257ms"}');
  } else if (cmd.includes('rocm')) {
    sess.lines.push('GPU[0] : Temp: 46.0c | VRAM%: 54% | Strata MI50 Ready');
  } else {
    sess.lines.push(`ok · ran "${cmd}" (persisted in ${sess.label} session)`);
  }
  sess.input = '';
  renderApp();
}

export function buildPersistentWorkbenchPage(ctx) {
  const { h, appState, cardAttrs, reactTo, renderApp, pushToast, live } = ctx;
  const wb = live?.workbench || null; // live mode: real tools instead of the sample ones
  const allItems = WORKBENCH_GROUPS.flatMap((g) => g.items);
  const normalizedId = (appState.activeWorkbench === 'office' || appState.activeWorkbench === 'writing')
    ? 'genoffice'
    : appState.activeWorkbench;
  const active = allItems.find((a) => a.id === normalizedId) || allItems[0];

  const renderToolStage = () => {
    if (active.id === 'previews') {
      const previews = [
        { name: 'Neon Web Preview', url: 'http://neon.lan:8900/mockups/ui-schemes.html', state: 'Live · 200 OK', detail: 'Ambient Presence + Tech Sanctuary 3D preview running on primary host.' },
        { name: 'Rental Listing Staging', url: 'http://localhost:8912', state: 'Ready', detail: 'Draft property page and tenant intake flow.' },
        { name: 'GenOffice Web Stream', url: 'http://localhost:6901', state: 'Connected', detail: 'KasmVNC desktop stream with WebDAV ~/Writing mount.' },
      ];
      const urlInp = h('input', {
        type: 'url',
        class: 'beta-input sm wb-url-input',
        value: appState.previewUrlInput,
        'aria-label': 'Active preview URL',
        onchange: (e) => { appState.previewUrlInput = e.target.value.trim() || appState.previewUrlInput; },
      });
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { class: 'wb-preview-bar' },
          h('span', { class: 'u-dot run' }),
          urlInp,
          h('button', {
            class: 'u-btn sm',
            type: 'button',
            text: 'Reload',
            onclick: () => pushToast({ text: `Refreshed preview ${appState.previewUrlInput}`, kind: 'info', durationMs: 2200 }),
          }),
        ),
        h('div', { class: 'wb-surface-grid' },
          previews.map((p) =>
            h('div', {
              class: `wb-tile clickable ${appState.previewUrlInput === p.url ? 'active' : ''}`.trim(),
              onclick: () => { appState.previewUrlInput = p.url; renderApp(); },
            },
              h('div', { class: 'wb-tile-top' },
                h('strong', { text: p.name }),
                h('span', { class: 'u-pill run', text: p.state }),
              ),
              h('code', { style: { fontSize: '0.71rem', color: 'var(--mood-1)' }, text: p.url }),
              h('p', { text: p.detail }),
            ),
          ),
        ),
      );
    }

    if (active.id === 'mockups') {
      const mocks = [
        { name: 'Tech Sanctuary + Draggable Split', tag: 'Active', detail: 'Drag the divider or tap its arrows to resize. Hide Neon gives the workspace the full width.' },
        { name: 'Mobile Director + Capture Sheet', tag: 'Synced', detail: 'Unified mobile tabs, keyboard stage collapse, and 1-tap terminal text capture.' },
        { name: 'Avatar Motion & Portal Clips', tag: '6 clips', detail: 'v39 entrance, v44 straight exit, attentive idle, listening, thinking, and walk.' },
      ];
      return h('div', { class: 'wb-surface-grid' },
        mocks.map((m) =>
          h('div', { class: 'wb-tile' },
            h('div', { class: 'wb-tile-top' },
              h('strong', { text: m.name }),
              h('span', { class: 'u-pill plan', text: m.tag }),
            ),
            h('p', { text: m.detail }),
          ),
        ),
      );
    }

    if (active.id === 'dev-env') {
      const envs = [
        { name: 'Neon Core Repo (/home/user/neon)', status: 'beta-readiness', detail: 'Node 22 + Express + Three.js preview server on primary host.' },
        { name: 'Local GPU Worker (Strata MI50)', status: 'Standby', detail: 'OpenCode CLI local worker for repo scouting and mechanical edits.' },
        { name: 'Workstation Blender MCP Bridge', status: 'Linked', detail: 'Remote rig inspection, animation baking, and GLB export pipeline.' },
      ];
      return h('div', { class: 'wb-surface-grid' },
        envs.map((env) =>
          h('div', { class: 'wb-tile' },
            h('div', { class: 'wb-tile-top' },
              h('strong', { text: env.name }),
              h('span', { class: 'u-pill run', text: env.status }),
            ),
            h('p', { text: env.detail }),
          ),
        ),
      );
    }

    if (active.id === 'genoffice') {
      const subTabs = [
        { id: 'writing', label: 'Writing', desc: 'Drafts, essays, and long-form notes synced directly to Nextcloud ~/Writing.' },
        { id: 'grading', label: 'Grading', desc: 'Rubric templates, feedback drafts, and batch document review inside GenOffice.' },
        { id: 'docs',    label: 'Documents & Sheets', desc: 'Full LibreOffice / GenOffice KasmVNC suite for DOCX, spreadsheets, and PDFs.' },
      ];
      const curSub = subTabs.find((s) => s.id === appState.activeGenOfficeTab) || subTabs[0];
      const draftArea = h('textarea', {
        class: 'wb-draft-editor',
        rows: '5',
        'data-genoffice-draft': 'true',
        'aria-label': 'Persistent GenOffice draft editor',
        oninput: (e) => { appState.genOfficeDraft = e.target.value; },
      });
      draftArea.value = appState.genOfficeDraft;

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { class: 'wb-subtab-row' },
          subTabs.map((st) =>
            h('button', {
              class: `u-btn sm ${curSub.id === st.id ? 'pri' : ''}`,
              type: 'button',
              text: st.label,
              onclick: () => { appState.activeGenOfficeTab = st.id; renderApp(); },
            }),
          ),
          h('span', { class: 'u-pill run', style: { marginLeft: 'auto' }, text: 'Session state persisted' }),
        ),
        h('div', { class: 'wb-tile' },
          h('div', { class: 'wb-tile-top' },
            h('strong', { text: `GenOffice · ${curSub.label}` }),
            h('span', { class: 'u-pill accent', text: 'Nextcloud ~/Writing' }),
          ),
          h('p', { text: curSub.desc }),
          draftArea,
        ),
      );
    }

    if (active.id === 'terminal') {
      const hostIds = Object.keys(appState.terminalSessions);
      const curHostId = appState.terminalSessions[appState.activeTerminalHost] ? appState.activeTerminalHost : hostIds[0];
      const sess = appState.terminalSessions[curHostId];
      const cmdInp = h('input', {
        type: 'text',
        class: 'wb-term-cmd-input',
        placeholder: 'Type command (git status, uptime, ls, health, clear) and press Enter…',
        value: sess.input || '',
        'data-wb-term-input': curHostId,
        oninput: (e) => { sess.input = e.target.value; },
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            runTerminalCommand(ctx, curHostId, cmdInp.value);
          }
        },
      });
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h('div', { class: 'wb-subtab-row' },
          hostIds.map((hid) =>
            h('button', {
              class: `u-btn sm ${curHostId === hid ? 'pri' : ''}`,
              type: 'button',
              'data-term-host': hid,
              text: appState.terminalSessions[hid].label,
              onclick: () => { appState.activeTerminalHost = hid; renderApp(); },
            }),
          ),
          h('span', { class: 'u-pill run', style: { marginLeft: 'auto' }, text: 'Buffer preserved' }),
        ),
        h('pre', { class: 'wb-terminal-box', 'data-wb-term-output': curHostId, text: sess.lines.join('\n') }),
        h('div', { class: 'wb-term-cmd-row' },
          h('span', { class: 'wb-term-prompt', text: '$' }),
          cmdInp,
          h('button', { class: 'u-btn sm pri', type: 'button', text: 'Run', onclick: () => runTerminalCommand(ctx, curHostId, cmdInp.value) }),
        ),
      );
    }

    return h('div', { class: 'wb-surface-grid' },
      h('div', { class: 'wb-tile' },
        h('div', { class: 'wb-tile-top' },
          h('strong', { text: 'Money Matters · Embedded SSO Frame' }),
          h('span', { class: 'u-pill run', text: 'Protected' }),
        ),
        h('p', { text: 'Accounts, budgets, and monthly cashflow inside the same unified Neon chrome.' }),
      ),
    );
  };

  const groupLabel = WORKBENCH_GROUPS.find((g) => g.items.some((i) => i.id === active.id))?.label || 'Workbench';

  // Live mode keeps the head to ONE row: the title and group pill on the left (the tool's note is their hover tooltip), and
  // the tool's own bar (project buttons, Reload, Open, the ⋯ menu) on the right, so the frame below starts higher.
  // The adapter hands the bar over through headSlot. The sandbox keeps the full two-line head.
  const noteText = wb ? wb.noteFor(active) : active.note;
  const headSlot = wb ? { bar: null } : null;
  // Built before the head so the bar exists when the head is put together.
  const toolBody = wb ? wb.render(ctx, active.id, { headSlot }) : renderToolStage();
  const stageHead = wb
    ? h('div', { class: 'wb-stage-head wb-stage-head-slim' },
        // The note is the browser's own tooltip: a drawn one would be covered by the preview frame, which sits over the page.
        h('div', { class: 'wb-stage-head-id', title: noteText || null },
          h('h3', { text: active.label }),
          h('span', { class: 'u-pill plan wb-stage-head-slim-pill', text: groupLabel }),
        ),
        headSlot.bar,
      )
    : h('div', { class: 'wb-stage-head' },
        h('div', null,
          h('h3', { text: active.label }),
          h('p', { text: noteText }),
        ),
        h('div', { class: 'wb-stage-actions' },
          h('span', { class: 'u-pill plan', text: groupLabel }),
        ),
      );

  const canvasEl = h('div', {
    class: 'wb-doc-canvas',
    'data-wb-canvas': active.id,
    onscroll: (e) => {
      appState.workbenchScrollTop[active.id] = e.currentTarget.scrollTop;
    },
  },
    stageHead,
    toolBody,
  );

  // Restore saved scroll position across tab switches
  const savedTop = appState.workbenchScrollTop[active.id];
  if (savedTop > 0) {
    requestAnimationFrame(() => { canvasEl.scrollTop = savedTop; });
  }

  return h('section', cardAttrs('workbench-main', 'var(--mood-1)', 'wb-frame-box'),
    h('div', { class: 'wb-hub' },
      h('aside', { class: 'wb-sidebar', 'aria-label': 'Workbench tools' },
        WORKBENCH_GROUPS.map((grp) =>
          h('div', { class: 'wb-group' },
            h('div', { class: 'wb-group-label', text: grp.label }),
            grp.items.map((item) =>
              h('button', {
                class: `wb-nav-item ${active.id === item.id ? 'on' : ''}`,
                type: 'button',
                'data-wb-tool': item.id,
                onclick: (e) => {
                  appState.activeWorkbench = item.id;
                  reactTo(e.currentTarget, 'work', `Switched Workbench to ${item.label}.`);
                  renderApp();
                },
              },
                h('span', { class: 'wb-nav-ico', text: item.ico }),
                h('span', { class: 'wb-nav-meta' },
                  h('span', { class: 'wb-nav-title', text: item.label }),
                  h('span', { class: 'wb-nav-sub', text: wb ? wb.subFor(item) : item.sub }),
                ),
              ),
            ),
          ),
        ),
      ),
      canvasEl,
    ),
  );
}


// ============================================================================
// STEP 8: MOBILE PARITY, MOBILE TERMINAL COPY/CAPTURE & KEYBOARD COLLAPSE
// ============================================================================

export function buildMobileChatTopBar(ctx) {
  const { h, appState, startFreshThread, renderApp } = ctx;
  const activeTh = appState.threads.find((t) => t.id === appState.activeThread) || appState.threads[0];
  const unreadTotal = getUnreadThreadTotal(appState);

  return h('div', { class: 'mob-chat-topbar', 'data-mob-chat-topbar': 'true' },
    h('button', {
      class: 'mob-thread-switcher-btn',
      type: 'button',
      'data-mob-thread-switcher': 'true',
      onclick: () => { appState.mobileThreadSheetOpen = !appState.mobileThreadSheetOpen; renderApp(); },
    },
      h('span', { class: `u-dot ${activeTh?.kind === 'need' ? 'need' : 'run'}` }),
      h('span', { class: 'mob-thread-switcher-title', text: activeTh ? activeTh.title : 'Threads' }),
      unreadTotal > 0 ? h('span', { class: 'thread-unread-badge', text: String(unreadTotal) }) : null,
      h('span', { style: { color: 'var(--muted)' }, text: appState.mobileThreadSheetOpen ? '▴' : '▾' }),
    ),
    h('button', {
      class: 'u-btn sm pri',
      type: 'button',
      'data-mob-new-thread': 'true',
      text: '+ New',
      onclick: () => startFreshThread(),
    }),
  );
}

export function buildMobileThreadSheet(ctx) {
  const { h, appState, renderApp, startFreshThread } = ctx;
  if (!appState.mobileThreadSheetOpen) return null;

  return h('div', {
    class: 'side-drawer-backdrop',
    'data-mob-thread-sheet': 'true',
    onclick: (e) => { if (e.target === e.currentTarget) { appState.mobileThreadSheetOpen = false; renderApp(); } },
  },
    h('div', { class: 'mob-bottom-sheet', role: 'dialog', 'aria-label': 'Switch Chat Thread' },
      h('div', { class: 'side-drawer-head' },
        h('strong', { text: 'Chat Threads' }),
        h('button', { class: 'u-btn sm', type: 'button', text: 'Done', onclick: () => { appState.mobileThreadSheetOpen = false; renderApp(); } }),
      ),
      h('button', {
        class: 'u-btn pri pk-new-chat',
        type: 'button',
        'data-mob-new-thread': 'true',
        text: '+ New chat',
        onclick: () => { appState.mobileThreadSheetOpen = false; startFreshThread(); },
      }),
      buildThreadHygieneList(ctx, {
        compact: true,
        onSelect: () => { appState.mobileThreadSheetOpen = false; renderApp(); },
      }),
    ),
  );
}

export function buildMobileExtraHomeTab(ctx, tabId) {
  const { h, appState, stage, setPersonaLine, pushToast, renderApp, setPage } = ctx;

  if (tabId === 'goals') {
    return h('section', { class: 'mob-spot-card', 'data-mob-home-panel': 'goals' },
      h('div', { class: 'mob-spot-kicker' },
        h('span', { text: 'Active Goals' }),
        h('span', { class: 'u-pill accent', text: `${appState.goals.length} tracked` }),
      ),
      h('div', { class: 'mob-list-clean' },
        appState.goals.map((g) =>
          h('div', { class: 'mob-goal-row' },
            h('div', { class: 'mob-goal-top' },
              h('strong', { text: g.title }),
              h('span', { class: 'u-pill run', text: `${g.pct}%` }),
            ),
            h('div', { class: 'u-row-sub', text: g.meta }),
            h('div', { class: 'meter-track' }, h('i', { style: { width: `${g.pct}%` } })),
          ),
        ),
      ),
    );
  }

  if (tabId === 'money') {
    const rev = appState.moneyRevealed;
    const rows = [
      { k: 'Checking · Household', v: '$8,420.15', sub: 'Cleared · updated 1h ago' },
      { k: 'Rental Reserve',       v: '$14,150.00', sub: 'Spring HVAC buffer ready' },
      { k: 'Monthly Spend Pace',   v: '$2,184 / $3,200', sub: 'On track · 13d left' },
    ];
    return h('section', { class: 'mob-spot-card', 'data-mob-home-panel': 'money' },
      h('div', { class: 'mob-spot-kicker' },
        h('span', { text: 'Money Matters' }),
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          'data-mob-money-reveal': 'true',
          text: rev ? 'Hide numbers' : 'Reveal',
          onclick: () => { appState.moneyRevealed = !appState.moneyRevealed; renderApp(); },
        }),
      ),
      h('div', { class: 'mob-list-clean' },
        rows.map((r) =>
          h('div', { class: 'mob-clean-row' },
            h('div', { class: 'mob-clean-row-main' },
              h('div', { class: 'mob-clean-row-title', text: r.k }),
              h('div', { class: 'mob-clean-row-sub', text: r.sub }),
            ),
            h('span', { class: `money-val ${rev ? '' : 'blurred'}`.trim(), text: r.v }),
          ),
        ),
      ),
      h('div', { class: 'mob-spot-actions' },
        h('button', {
          class: 'u-btn sm pri',
          type: 'button',
          text: 'Open Money Workbench',
          onclick: () => { appState.activeWorkbench = 'money'; setPage('workbench'); },
        }),
      ),
    );
  }

  if (tabId === 'done') {
    const shipped = [
      { t: 'Today', title: 'Renamed Voice Work → Neon present / hidden', sub: 'Branch beta-readiness · commit 61295d8' },
      { t: 'Yesterday', title: 'Voice control & Kyutai 1B STT proxy', sub: '257 ms streaming latency · 0 drops' },
      { t: 'Dec 13', title: 'Unified GenOffice (Writing + Grading)', sub: 'Nextcloud ~/Writing mounted cleanly' },
    ];
    return h('section', { class: 'mob-spot-card', 'data-mob-home-panel': 'done' },
      h('div', { class: 'mob-spot-kicker' },
        h('span', { text: 'Shipped & Done' }),
        h('span', { class: 'u-pill run', text: `${shipped.length} recent` }),
      ),
      h('div', { class: 'mob-list-clean' },
        shipped.map((s) =>
          h('div', {
            class: 'mob-clean-row',
            onclick: () => {
              stage.directTo(0, 0.25, 'approve');
              setPersonaLine(`Shipped: ${s.title}`);
              pushToast({ text: s.title, kind: 'run', durationMs: 2400 });
            },
          },
            h('span', { class: 'u-pill', text: s.t }),
            h('div', { class: 'mob-clean-row-main' },
              h('div', { class: 'mob-clean-row-title', text: s.title }),
              h('div', { class: 'mob-clean-row-sub', text: s.sub }),
            ),
          ),
        ),
      ),
    );
  }
  return null;
}

export function buildMobileTerminalCaptureSheet(ctx) {
  const { h, appState, pushToast, setPage, nextMsgId, renderApp } = ctx;
  if (!appState.mobileTermCaptureOpen) return null;

  const curHostId = appState.terminalSessions[appState.activeTerminalHost] ? appState.activeTerminalHost : 'host-primary';
  const sess = appState.terminalSessions[curHostId];
  const fullText = sess.lines.join('\n');
  const lastOutput = sess.lines.slice(-3).join('\n');

  const copyStr = (txt, label) => {
    try { navigator.clipboard?.writeText(txt)?.catch?.(() => {}); } catch {}
    pushToast({ text: `Copied ${label} to clipboard.`, kind: 'run', durationMs: 2600 });
  };

  return h('div', {
    class: 'side-drawer-backdrop',
    'data-mob-term-capture': 'true',
    onclick: (e) => { if (e.target === e.currentTarget) { appState.mobileTermCaptureOpen = false; renderApp(); } },
  },
    h('div', { class: 'mob-bottom-sheet', role: 'dialog', 'aria-label': 'Terminal Text Copy & Capture' },
      h('div', { class: 'side-drawer-head' },
        h('div', null,
          h('strong', { text: `Copy & Capture · ${sess.label}` }),
          h('span', { class: 'side-drawer-sub', text: 'Tap any line to copy or send to Neon Chat' }),
        ),
        h('button', { class: 'u-btn sm', type: 'button', text: 'Done', onclick: () => { appState.mobileTermCaptureOpen = false; renderApp(); } }),
      ),
      h('div', { class: 'proj-action-row' },
        h('button', {
          class: 'u-btn sm pri',
          type: 'button',
          'data-copy-last-output': 'true',
          text: '📋 Copy last output',
          onclick: () => copyStr(lastOutput, 'last terminal output'),
        }),
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          'data-copy-full-buffer': 'true',
          text: 'Copy full buffer',
          onclick: () => copyStr(fullText, 'full terminal buffer'),
        }),
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          text: 'Send to Chat',
          onclick: () => {
            appState.mobileTermCaptureOpen = false;
            appState.messages.push({ id: nextMsgId(), role: 'me', text: `Check this terminal output from ${sess.label}:\n${lastOutput}` });
            appState.messages.push({ id: nextMsgId(), role: 'neon', engine: 'Auto · Neon', meta: 'Terminal capture', text: `Reviewed the captured output from ${sess.label}. Everything looks healthy.` });
            setPage('chat');
          },
        }),
      ),
      h('div', { class: 'term-capture-lines' },
        sess.lines.map((line, idx) =>
          h('button', {
            class: 'term-capture-line',
            type: 'button',
            'data-capture-line': String(idx),
            onclick: () => copyStr(line, `line ${idx + 1}`),
          },
            h('span', { class: 'term-line-num', text: String(idx + 1) }),
            h('code', { text: line }),
          ),
        ),
      ),
    ),
  );
}

export function buildMobileUnifiedWorkbenchBody(ctx) {
  const { h, appState, stage, renderApp, pushToast, live } = ctx;
  const wb = live?.workbench || null;
  const allItems = WORKBENCH_GROUPS.flatMap((g) => g.items);
  const normalizedId = (appState.activeWorkbench === 'office' || appState.activeWorkbench === 'writing')
    ? 'genoffice'
    : appState.activeWorkbench;
  const active = allItems.find((a) => a.id === normalizedId) || allItems[0];

  const pills = h('div', { class: 'mob-seg-pills scrollable', role: 'tablist', 'aria-label': 'Mobile Workbench tools' },
    allItems.map((a) =>
      h('button', {
        class: `mob-seg-btn ${active.id === a.id ? 'on' : ''}`.trim(),
        type: 'button',
        'data-mob-wb-tool': a.id,
        text: a.short || a.label,
        onclick: () => {
          appState.activeWorkbench = a.id;
          stage.directTo(0, 0.25, 'work');
          renderApp();
        },
      }),
    ),
  );

  let stageBody;
  if (wb) {
    stageBody = wb.render(ctx, active.id, { mobile: true });
  } else if (active.id === 'terminal') {
    const hostIds = Object.keys(appState.terminalSessions);
    const curHostId = appState.terminalSessions[appState.activeTerminalHost] ? appState.activeTerminalHost : hostIds[0];
    const sess = appState.terminalSessions[curHostId];
    const mods = appState.mobileTermModifiers;
    const cmdInp = h('input', {
      type: 'text',
      class: 'wb-term-cmd-input',
      placeholder: 'Run command (ls, uptime, git status)…',
      value: sess.input || '',
      oninput: (e) => { sess.input = e.target.value; },
      onkeydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runTerminalCommand(ctx, curHostId, cmdInp.value);
        }
      },
    });
    stageBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      // Host switcher row
      h('div', { class: 'mob-term-hosts' },
        hostIds.map((hid) =>
          h('button', {
            class: `u-btn sm ${curHostId === hid ? 'pri' : ''}`.trim(),
            type: 'button',
            'data-mob-term-host': hid,
            text: appState.terminalSessions[hid].label.replace(' (local)', ''),
            onclick: () => { appState.activeTerminalHost = hid; renderApp(); },
          }),
        ),
      ),
      // Output buffer
      h('pre', { class: 'wb-terminal-box mob', text: sess.lines.join('\n') }),
      // Modifier bar + 1-tap Copy/Capture trigger
      h('div', { class: 'mob-term-modbar', 'data-mob-term-modbar': 'true' },
        h('button', {
          class: `mob-mod-key ${mods.ctrl ? 'on' : ''}`.trim(),
          type: 'button',
          text: 'Ctrl',
          onclick: () => { mods.ctrl = !mods.ctrl; renderApp(); },
        }),
        h('button', {
          class: `mob-mod-key ${mods.alt ? 'on' : ''}`.trim(),
          type: 'button',
          text: 'Alt',
          onclick: () => { mods.alt = !mods.alt; renderApp(); },
        }),
        h('button', { class: 'mob-mod-key', type: 'button', text: 'Esc', onclick: () => pushToast({ text: 'Sent Esc', kind: 'info', durationMs: 1400 }) }),
        h('button', { class: 'mob-mod-key', type: 'button', text: 'Tab', onclick: () => { sess.input = (sess.input || '') + 'status'; renderApp(); } }),
        h('button', { class: 'mob-mod-key', type: 'button', text: '↑', onclick: () => { sess.input = 'git status'; renderApp(); } }),
        h('button', { class: 'mob-mod-key', type: 'button', text: 'Ctrl+C', onclick: () => { sess.lines.push('^C'); renderApp(); } }),
        h('button', {
          class: 'mob-mod-key capture',
          type: 'button',
          'data-open-term-capture': 'true',
          text: '📋 Copy',
          onclick: () => { appState.mobileTermCaptureOpen = true; renderApp(); },
        }),
      ),
      h('div', { class: 'wb-term-cmd-row' },
        h('span', { class: 'wb-term-prompt', text: '$' }),
        cmdInp,
        h('button', { class: 'u-btn sm pri', type: 'button', text: 'Run', onclick: () => runTerminalCommand(ctx, curHostId, cmdInp.value) }),
      ),
    );
  } else if (active.id === 'genoffice') {
    const ta = h('textarea', {
      class: 'wb-draft-editor',
      rows: '4',
      oninput: (e) => { appState.genOfficeDraft = e.target.value; },
    });
    ta.value = appState.genOfficeDraft;
    stageBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      h('div', { class: 'u-row-sub', text: 'GenOffice Writing & Grading · Nextcloud ~/Writing mounted' }),
      ta,
    );
  } else if (active.id === 'previews') {
    stageBody = h('div', { class: 'mob-clean-row' },
      h('div', { class: 'mob-clean-row-main' },
        h('div', { class: 'mob-clean-row-title', text: 'Neon Web Preview · 200 OK' }),
        h('div', { class: 'mob-clean-row-sub', text: appState.previewUrlInput }),
      ),
      h('span', { class: 'u-pill run', text: 'Live' }),
    );
  } else {
    stageBody = h('div', { class: 'mob-clean-row' },
      h('div', { class: 'mob-clean-row-main' },
        h('div', { class: 'mob-clean-row-title', text: `${active.label} · Unified Mobile View` }),
        h('div', { class: 'mob-clean-row-sub', text: active.note }),
      ),
    );
  }

  const card = h('section', { class: 'mob-spot-card' },
    h('div', { class: 'mob-spot-kicker' },
      h('span', { text: active.label }),
      wb ? null : h('span', { class: 'u-pill accent', text: 'Unified' }),
    ),
    stageBody,
  );

  const body = h('div', { class: 'mob-content' }, pills, card);
  return { el: body, scrollEl: body };
}

// ============================================================================
// AMBIENT SCROLL INDICATORS (Compact Card Rail, Bento Fades & Mobile Progress)
// ============================================================================

const HOME_CARD_META = {
  needs:    { label: 'Needs you',        accent: 'var(--need)' },
  today:    { label: 'Today',            accent: 'var(--plan)' },
  inflight: { label: 'In flight',        accent: 'var(--run)' },
  goals:    { label: 'Goals',            accent: 'var(--plan)' },
  money:    { label: 'Money Matters',    accent: 'var(--mood-2)' },
  done:     { label: 'Recently shipped', accent: 'var(--mood-2)' },
  lab:      { label: 'Home Lab',         accent: 'var(--mood-1)' },
};

function flashCardTarget(cardEl) {
  if (!cardEl) return;
  cardEl.classList.remove('scroll-target-flash');
  void cardEl.offsetWidth;
  cardEl.classList.add('scroll-target-flash');
}

function enhanceHorizontalPillScroll(container) {
  if (!container) return;
  const pills = container.querySelectorAll('.mob-seg-pills');
  pills.forEach((strip) => {
    const sync = () => {
      const maxX = Math.max(0, strip.scrollWidth - strip.clientWidth);
      strip.dataset.scrollLeft = strip.scrollLeft > 4 ? 'true' : 'false';
      strip.dataset.scrollRight = maxX > 6 && strip.scrollLeft < maxX - 4 ? 'true' : 'false';
    };
    strip.addEventListener('scroll', sync, { passive: true });
    requestAnimationFrame(sync);
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (!strip.isConnected) { ro.disconnect(); return; }
        sync();
      });
      ro.observe(strip);
    }
  });
}

export function buildCompactCardsDeck(ctx, cards) {
  const { h, appState } = ctx;
  const scroller = h('div', { class: 'ambient-compact-cards', 'data-compact-scroller': 'true' }, ...cards);
  const progressFill = h('i', { class: 'compact-scroll-progress-fill' });
  const progressTop = h('div', { class: 'compact-scroll-progress-top', 'aria-hidden': 'true' }, progressFill);
  const fadeTop = h('div', { class: 'compact-scroll-fade top', 'aria-hidden': 'true' });
  const fadeBottom = h('div', { class: 'compact-scroll-fade bottom', 'aria-hidden': 'true' });
  const moreText = h('span', { class: 'compact-more-text', text: 'More below' });
  const morePill = h('button', {
    class: 'compact-more-pill',
    type: 'button',
    'data-compact-more-pill': 'true',
    'aria-label': 'Scroll to next card below',
    onclick: () => {
      const cardEls = Array.from(scroller.children).filter((el) => el.classList?.contains('u-card'));
      const foldY = scroller.scrollTop + scroller.clientHeight - 28;
      const nextCard = cardEls.find((el) => el.offsetTop >= foldY)
        || cardEls.find((el) => el.offsetTop > scroller.scrollTop + 24);
      if (nextCard) {
        scroller.scrollTo({ top: Math.max(0, nextCard.offsetTop - 6), behavior: 'smooth' });
        flashCardTarget(nextCard);
      } else {
        scroller.scrollBy({ top: Math.max(180, scroller.clientHeight * 0.7), behavior: 'smooth' });
      }
    },
  },
    h('span', { class: 'compact-more-ico', 'aria-hidden': 'true', text: '↓' }),
    moreText,
  );

  const pendingNeeds = (appState.needs || []).some((n) => !n.done);
  const cardEntries = cards.map((cardEl, idx) => {
    const id = cardEl?.dataset?.worldCard || `card-${idx}`;
    const meta = HOME_CARD_META[id] || {
      label: cardEl?.querySelector?.('.u-card-title')?.textContent?.trim() || `Card ${idx + 1}`,
      accent: 'var(--mood-1)',
    };
    const dotBtn = h('button', {
      class: `compact-rail-dot ${id === 'needs' && pendingNeeds ? 'has-alert' : ''}`.trim(),
      type: 'button',
      'data-rail-card': id,
      style: { '--dot-h': meta.accent },
      'aria-label': `Jump to ${meta.label}`,
      onclick: () => {
        scroller.scrollTo({ top: Math.max(0, cardEl.offsetTop - 6), behavior: 'smooth' });
        flashCardTarget(cardEl);
      },
    },
      h('span', { class: 'compact-rail-pip', 'aria-hidden': 'true' }),
      h('span', { class: 'compact-rail-tip', text: meta.label }),
    );
    return { id, cardEl, dotBtn };
  });

  const railThumb = h('div', { class: 'compact-rail-thumb' });
  const railTrack = h('div', { class: 'compact-rail-track', 'aria-hidden': 'true' }, railThumb);
  const showRail = cardEntries.length > 1;
  const rail = showRail
    ? h('nav', {
        class: 'compact-card-rail',
        'aria-label': 'Home cards scroll position',
        'data-compact-card-rail': 'true',
      },
        railTrack,
        h('div', { class: 'compact-rail-dots' }, cardEntries.map((e) => e.dotBtn)),
      )
    : null;

  const viewport = h('div', { class: 'compact-scroll-viewport' },
    progressTop,
    fadeTop,
    scroller,
    fadeBottom,
    morePill,
  );

  const shell = h('div', {
    class: 'compact-scroll-shell',
    'data-compact-scroll-shell': 'true',
    'data-can-scroll': 'false',
    'data-at-top': 'true',
    'data-at-bottom': 'true',
    'data-rail-hidden': showRail ? 'false' : 'true',
  }, viewport, rail);

  let scrollIdleTimer = null;

  const updateMetrics = () => {
    const scrollTop = scroller.scrollTop;
    const clientHeight = scroller.clientHeight;
    const scrollHeight = scroller.scrollHeight;
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const canScroll = maxScroll > 6;
    const atTop = scrollTop <= 4;
    const atBottom = !canScroll || scrollTop >= maxScroll - 6;

    shell.dataset.canScroll = canScroll ? 'true' : 'false';
    shell.dataset.atTop = atTop ? 'true' : 'false';
    shell.dataset.atBottom = atBottom ? 'true' : 'false';

    const pct = maxScroll > 0 ? Math.min(100, Math.max(0, (scrollTop / maxScroll) * 100)) : 0;
    progressFill.style.width = `${pct.toFixed(1)}%`;

    if (showRail) {
      const thumbPct = scrollHeight > 0 ? Math.max(14, Math.min(100, (clientHeight / scrollHeight) * 100)) : 100;
      const thumbTopPct = maxScroll > 0 ? (scrollTop / maxScroll) * (100 - thumbPct) : 0;
      railThumb.style.height = `${thumbPct.toFixed(1)}%`;
      railThumb.style.top = `${thumbTopPct.toFixed(1)}%`;

      // Active card tracking: first card at top, last card at bottom, otherwise closest to upper third
      let activeIdx = 0;
      if (canScroll && atBottom) {
        activeIdx = Math.max(0, cardEntries.length - 1);
      } else if (!atTop && cardEntries.length > 0) {
        const probeY = scrollTop + Math.min(90, clientHeight * 0.28);
        for (let i = 0; i < cardEntries.length; i++) {
          if (cardEntries[i].cardEl.offsetTop <= probeY) {
            activeIdx = i;
          }
        }
      }
      cardEntries.forEach((entry, idx) => {
        const isActive = idx === activeIdx;
        entry.dotBtn.classList.toggle('active', isActive);
        if (isActive) entry.dotBtn.setAttribute('aria-current', 'true');
        else entry.dotBtn.removeAttribute('aria-current');
      });
    }

    // Count cards still below the bottom edge of the viewport
    const bottomEdge = scrollTop + clientHeight - 18;
    const belowCount = cardEntries.filter((e) => e.cardEl.offsetTop >= bottomEdge).length;
    moreText.textContent = belowCount > 0
      ? `${belowCount} more ${belowCount === 1 ? 'card' : 'cards'} below`
      : 'More below';
  };

  scroller.addEventListener('scroll', () => {
    appState.homeCardsScrollTop = scroller.scrollTop;
    shell.classList.add('is-scrolling');
    scroller.classList.add('is-scrolling');
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => {
      shell.classList.remove('is-scrolling');
      scroller.classList.remove('is-scrolling');
    }, 680);
    updateMetrics();
  }, { passive: true });

  requestAnimationFrame(() => {
    if (appState.homeCardsScrollTop > 0) {
      scroller.scrollTop = appState.homeCardsScrollTop;
    }
    updateMetrics();
    requestAnimationFrame(updateMetrics);
  });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      if (!scroller.isConnected) { ro.disconnect(); return; }
      updateMetrics();
    });
    ro.observe(scroller);
  }

  return shell;
}

export function buildBentoCardsDeck(ctx, cards) {
  const { h, appState } = ctx;
  const grid = h('div', { class: 'ambient-bento-grid', 'data-bento-scroller': 'true' }, ...cards);
  const fadeTop = h('div', { class: 'compact-scroll-fade top', 'aria-hidden': 'true' });
  const fadeBottom = h('div', { class: 'compact-scroll-fade bottom', 'aria-hidden': 'true' });
  const morePill = h('button', {
    class: 'compact-more-pill',
    type: 'button',
    'data-bento-more-pill': 'true',
    'aria-label': 'Scroll down for more cards',
    onclick: () => {
      grid.scrollBy({ top: Math.max(220, grid.clientHeight * 0.65), behavior: 'smooth' });
    },
  },
    h('span', { class: 'compact-more-ico', 'aria-hidden': 'true', text: '↓' }),
    h('span', { class: 'compact-more-text', text: 'More cards below' }),
  );

  const shell = h('div', {
    class: 'bento-scroll-shell',
    'data-bento-scroll-shell': 'true',
    'data-can-scroll': 'false',
    'data-at-top': 'true',
    'data-at-bottom': 'true',
  }, fadeTop, grid, fadeBottom, morePill);

  let idleTimer = null;
  const sync = () => {
    const maxScroll = Math.max(0, grid.scrollHeight - grid.clientHeight);
    const canScroll = maxScroll > 6;
    shell.dataset.canScroll = canScroll ? 'true' : 'false';
    shell.dataset.atTop = grid.scrollTop <= 4 ? 'true' : 'false';
    shell.dataset.atBottom = !canScroll || grid.scrollTop >= maxScroll - 6 ? 'true' : 'false';
  };

  grid.addEventListener('scroll', () => {
    appState.bentoScrollTop = grid.scrollTop;
    grid.classList.add('is-scrolling');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => grid.classList.remove('is-scrolling'), 680);
    sync();
  }, { passive: true });

  requestAnimationFrame(() => {
    if (appState.bentoScrollTop > 0) {
      grid.scrollTop = appState.bentoScrollTop;
    }
    sync();
    requestAnimationFrame(sync);
  });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      if (!grid.isConnected) { ro.disconnect(); return; }
      sync();
    });
    ro.observe(grid);
  }

  return shell;
}

export function wrapMobileScrollDeck(ctx, pageView, pageKey = 'home') {
  const { h, appState } = ctx;
  if (!pageView || !pageView.el) return pageView?.el || null;

  enhanceHorizontalPillScroll(pageView.el);

  const scroller = pageView.scrollEl;
  if (!scroller || !scroller.classList?.contains('mob-content')) {
    return pageView.el;
  }

  const fadeTop = h('div', { class: 'mob-scroll-fade top', 'aria-hidden': 'true' });
  const fadeBottom = h('div', { class: 'mob-scroll-fade bottom', 'aria-hidden': 'true' });
  const thumb = h('div', { class: 'mob-scroll-thumb' });
  const rail = h('div', { class: 'mob-scroll-rail', 'aria-hidden': 'true' }, thumb);

  const shell = h('div', {
    class: 'mob-scroll-shell',
    'data-mob-scroll-shell': pageKey,
    'data-can-scroll': 'false',
    'data-at-top': 'true',
    'data-at-bottom': 'true',
  }, fadeTop, pageView.el, fadeBottom, rail);

  let idleTimer = null;
  const sync = () => {
    const scrollTop = scroller.scrollTop;
    const clientHeight = scroller.clientHeight;
    const scrollHeight = scroller.scrollHeight;
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const canScroll = maxScroll > 8;
    shell.dataset.canScroll = canScroll ? 'true' : 'false';
    shell.dataset.atTop = scrollTop <= 4 ? 'true' : 'false';
    shell.dataset.atBottom = !canScroll || scrollTop >= maxScroll - 6 ? 'true' : 'false';

    if (canScroll) {
      const thumbPct = Math.max(16, Math.min(85, (clientHeight / scrollHeight) * 100));
      const topPct = (scrollTop / maxScroll) * (100 - thumbPct);
      thumb.style.height = `${thumbPct.toFixed(1)}%`;
      thumb.style.top = `${topPct.toFixed(1)}%`;
    }
  };

  scroller.addEventListener('scroll', () => {
    if (!appState.mobileScrollTop) appState.mobileScrollTop = {};
    appState.mobileScrollTop[pageKey] = scroller.scrollTop;
    shell.classList.add('is-scrolling');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => shell.classList.remove('is-scrolling'), 650);
    sync();
  }, { passive: true });

  requestAnimationFrame(() => {
    const saved = appState.mobileScrollTop?.[pageKey] || 0;
    if (saved > 0) scroller.scrollTop = saved;
    sync();
    requestAnimationFrame(sync);
  });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      if (!scroller.isConnected) { ro.disconnect(); return; }
      sync();
    });
    ro.observe(scroller);
  }

  return shell;
}
