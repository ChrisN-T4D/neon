import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ClaudeRunner } from './runners/claude.mjs';
import { CodexRunner } from './runners/codex.mjs';
import { CodexAppRunner } from './runners/codex-app.mjs';
import { OpenCodeRunner } from './runners/opencode.mjs';
import { QwenRunner } from './runners/qwen.mjs';
import { AgyRunner } from './runners/agy.mjs';
import { OpenCodeV2Runner } from './runners/opencode-v2.mjs';
import { DirectLocalRunner, createThreadStore } from './runners/direct-local.mjs';
import { CONTEXT_CAP } from './context-cap.mjs';

const SANDBOX = new URL('./runners/sandbox.sh', import.meta.url).pathname;
const SAFE_PATH = '/usr/local/bin:/usr/bin:/bin';
const onPath = (name) => (process.env.PATH ?? '').split(':').some((d) => d && existsSync(`${d}/${name}`));

export const RUNNER_INFO = {
  'direct-local': { label: 'Local model', klass: 'local', attach: 'vision', note: 'Direct local model connection through the Neon gateway. Sees images; reads text and PDF text.' },
  // attach = how an attached file reaches the engine (see chat/manager.mjs #attachmentBlock): native = image and PDF content blocks,
  // path = images shown, other files at a read-only path inside its sandbox, text = text and PDF text only (cannot see images),
  // vision = like text, but images are shown too; only while the engine runs on the local model (chat/manager.mjs falls back to text otherwise)
  'claude-code': { label: 'Claude', klass: 'cloud', attach: 'native', note: 'Fast. Same tools and access as the others; shows its thinking summary; cannot touch private data. Sees images and PDFs.' },
  codex: { label: 'Codex', klass: 'cloud', attach: 'path', note: 'Cloud. Same tools and access as the others; cannot touch private data. Sees images, reads other files.' },
  opencode: { label: 'OpenCode', klass: 'local', attach: 'vision', note: 'On the local model it is private; with a cloud model picked in Engine roles it counts as cloud. Reads text and PDF text; sees images only on the local model.' },
  qwen: { label: 'Qwen', klass: 'cloud', attach: 'text', note: 'Cloud, or private on a local/ model (it then counts as local, like OpenCode). Runs in the engines container with the same tools and access as the others. Reads text and PDF text; cannot see images.' },
  agy: { label: 'Antigravity', klass: 'cloud', attach: 'path', note: "Google's Antigravity CLI. Cloud only. Runs in the engines container with the same tools and access as the others; its own run_command shows as the shell chip. Sees images, reads other files." },
};

// Every assistant gets exactly ONE MCP server: the shell's gateway (shellMcp = { url, tokens: { claude, codex, opencode } }, one tool-scoped
// token each). Same tools and the same policy for all three, and no upstream credential (Board, registry, memory, ...) sits inside any CLI.
// localModel = { baseUrl, model, apiKey } from config (null = no local model): it becomes OpenCode's `local` provider and the private engine.
// engines = { spawn, status }: Codex and OpenCode run in the `engines` container (Docker). spawn is runner/remote-spawn.mjs; status is the agent's /status.
// Then no namespace sandbox is used: that container holds nothing but the engines' own sign-ins, so it is the sandbox.
export function buildChatRunners({ home, dataDir, cwd, cfgDir, which = {}, shellMcp = null, localModel = null, engines = null }) {
  if (!shellMcp) throw new Error('the gateway (shellMcp) is required: the assistants have no other tools');
  const NODE_MODULES = process.env.NEON_ENGINE_MODULES || `${home}/.local/lib/node_modules`; // where the engine CLIs are installed (the image uses /opt/engines/lib/node_modules)
  const bins = { codex: `${NODE_MODULES}/@openai/codex/bin/codex.js`, opencode: `${NODE_MODULES}/opencode-ai/bin/opencode.exe`, ...which };
  const canNs = engines ? true : spawnSync('unshare', ['-Urm', 'true'], { timeout: 5000, killSignal: 'SIGKILL' }).status === 0; // startup only; bounded so a stuck probe cannot hold the boot
  mkdirSync(cwd, { recursive: true });
  // OpenCode providers: the owner's own opencode.json (if any) plus the local model as provider `local`. Its sign-ins (`opencode auth login`) stay in its own auth.json.
  const ocFile = `${home}/.config/opencode/opencode.json`;
  const ocGlobal = existsSync(ocFile) ? JSON.parse(readFileSync(ocFile, 'utf8')) : {};
  const ocAuth = `${home}/.local/share/opencode/auth.json`;
  const LOCAL_ID = localModel?.model ? `local/${localModel.model}` : null;
  // headerTimeout: false. OpenCode 2.x gives up after 5 minutes without response headers ("fetch failed"), and a local model reading a fresh,
  // tool-heavy prompt can take longer than that. The chat manager's own stall watchdog (stallLocalMs) is the one limit for local runs.
  const ocProviders = { ...(ocGlobal.provider ?? {}), ...(localModel?.model ? { local: { npm: '@ai-sdk/openai-compatible', name: 'Local model', options: { baseURL: localModel.baseUrl, headerTimeout: false, ...(localModel.apiKey ? { apiKey: localModel.apiKey } : {}) }, models: { [localModel.model]: { name: localModel.model } } } } : {}) };
  const ocDefault = LOCAL_ID ?? ocGlobal.model ?? '';

  // One set of engine factories for one set of tokens. The main chat uses the shell's own three tokens; each Writing document session gets its OWN
  // config files and tokens (forSession below), so every tool call an engine makes can be traced to the session it belongs to (a document's
  // tools, approval cards and answers never reach the main chat). A document session also gets its own Codex home, so its model threads are its own.
  const build = (tokens, { suffix = '', codexHome = `${dataDir}/codex-home`, ocConfig = `${dataDir}/opencode-home/opencode.json`, qwenDir = `${dataDir}/qwen-home`, workdir = cwd } = {}) => {
    mkdirSync(workdir, { recursive: true }); // the sandbox's working folder and HOME: one per document session, so no writable folder is shared between conversations
    const shellHeaders = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
    const b64 = (t) => Buffer.from(t).toString('base64');
    // ---- Claude Code: no built-in tools at all; only the gateway
    const claudeMcp = `${cfgDir}/chat-mcp${suffix}.json`;
    writeFileSync(claudeMcp, JSON.stringify({ mcpServers: { shell: { type: 'http', url: shellMcp.url, headers: shellHeaders('claude') } } }), { mode: 0o600 });
    chmodSync(claudeMcp, 0o600);
    const claude = () => new ClaudeRunner({ extraArgs: ['--tools', '', '--strict-mcp-config', '--mcp-config', claudeMcp, '--setting-sources', 'project', '--thinking-display', 'summarized'] });

    // ---- Codex: its own CODEX_HOME, run in the sandbox (home hidden), gateway only
    mkdirSync(codexHome, { recursive: true });
    // Codex runs with approvals off and rejects any MCP call it would have to ask about, so it trusts the gateway as a whole (like Qwen and
    // Antigravity below). What an engine may call is enforced by the gateway on each call. Never list tools by name here: a list built at
    // startup missed pipeline_jobs and hand_off, and any add-on connected later ("MCP tool call requires approval", 2026-12-05).
    const toml = ['approval_policy = "never"', 'sandbox_mode = "read-only"', 'model_reasoning_summary = "auto"', `model_auto_compact_token_limit = ${CONTEXT_CAP}`, '', '[mcp_servers.shell]', `url = ${JSON.stringify(shellMcp.url)}`, `http_headers = { "Authorization" = ${JSON.stringify(shellHeaders('codex').Authorization)} }`, 'default_tools_approval_mode = "approve"'];
    writeFileSync(`${codexHome}/config.toml`, `${toml.join('\n')}\n`, { mode: 0o600 });
    // `files` are this turn's uploads: each one (and only that file, not the upload folder) appears read-only at its real path inside the sandbox.
    // `-C` must name a folder that exists INSIDE the sandbox: a document session's manager cwd (document-chats/<id>/cwd) is not mounted there, so point it at the sandbox workdir.
    const inSandbox = (args) => args.map((a, i) => (args[i - 1] === '-C' ? workdir : a));
    const codexLaunch = (_bin, args, { files = [] } = {}) => ({
      bin: 'sh', args: [SANDBOX, '--cwd', workdir, '--ro', NODE_MODULES, '--rw', codexHome, '--rw', workdir, ...files.flatMap((f) => ['--ro', f]), '--map', `${home}/.codex/auth.json`, `${codexHome}/auth.json`, '--', process.execPath, bins.codex, ...inSandbox(args)],
      env: { PATH: SAFE_PATH, HOME: workdir, CODEX_HOME: codexHome, LANG: 'C.UTF-8' },
    });

    // ---- OpenCode on the local model: own config, built-in tools off, same sandbox, gateway only
    const ocHome = `${dataDir}/opencode-home`; for (const d of ['', '/data', '/config', '/cache']) mkdirSync(`${ocHome}${d}`, { recursive: true });
    const ocCfg = { $schema: 'https://opencode.ai/config.json', ...(ocDefault ? { model: ocDefault } : {}), provider: ocProviders, autoupdate: false, share: 'disabled',
      mcp: { shell: { type: 'remote', url: shellMcp.url, headers: shellHeaders('opencode'), enabled: true } },
      // `question` is OpenCode's own question form: it waits for an answer in OpenCode's UI, which Neon does not show, so a turn that used it
      // hung with the question unseen (2026-11-27). Off, the model asks with the gateway's ask_user card like every other engine.
      permission: { bash: 'deny', edit: 'deny', webfetch: 'deny', question: 'deny' },
      tools: Object.fromEntries(['bash', 'edit', 'write', 'read', 'grep', 'glob', 'list', 'patch', 'webfetch', 'websearch', 'task', 'todowrite', 'todoread', 'skill', 'question'].map((t) => [t, false])) };
    writeFileSync(ocConfig, JSON.stringify(ocCfg), { mode: 0o600 });
    const ocLaunch = (_bin, args) => ({
      bin: 'sh', args: [SANDBOX, '--cwd', workdir, '--ro', NODE_MODULES, '--rw', ocHome, '--rw', workdir, ...(existsSync(ocAuth) ? ['--map', ocAuth, `${ocHome}/data/opencode/auth.json`] : []), '--', bins.opencode, ...args],
      env: { PATH: SAFE_PATH, HOME: workdir, OPENCODE_CONFIG: ocConfig, XDG_DATA_HOME: `${ocHome}/data`, XDG_CONFIG_HOME: `${ocHome}/config`, XDG_CACHE_HOME: `${ocHome}/cache`, LANG: 'C.UTF-8' },
    });

    // ---- Qwen Code: its sign-in and its provider stay in the engines container's own ~/.qwen, as `./neon login qwen` left them (the
    // subscription credential is opened with O_NOFOLLOW, so it cannot be linked into another folder, and the chosen provider lives in that
    // folder's settings.json). Neon adds ONE layer per run: Qwen's system settings (QWEN_CODE_SYSTEM_SETTINGS_PATH, which sits above the
    // user's), holding only the gateway. It is trusted because headless Qwen declines any tool that would need its own confirmation (nobody
    // can answer it), which would leave it with no tools at all; the gateway raises Neon's approval cards itself, the same rule as Codex's
    // approval_mode. QWEN_RUNTIME_DIR keeps each conversation's sessions (and so --resume) apart.
    const qwenSys = `${qwenDir}/system-settings.json`;
    const qwenCfg = { mcpServers: { shell: { httpUrl: shellMcp.url, headers: shellHeaders('qwen'), trust: true, timeout: 900000 } } };
    const qwenLaunch = (_bin, args, { files = [] } = {}) => ({
      bin: 'qwen', args, env: { QWEN_CODE_SYSTEM_SETTINGS_PATH: qwenSys, QWEN_RUNTIME_DIR: `${qwenDir}/runtime`, LANG: 'C.UTF-8' },
      files: [{ path: qwenSys, b64: b64(JSON.stringify(qwenCfg)), keep: true }, ...files.map((f) => ({ path: f }))],
    });

    // ---- Antigravity (agy): its MCP servers live at ONE fixed path (~/.gemini/config/mcp_config.json) with no override, so the file is written
    // for each run and removed after it. Same rule as the others: one server, the shell gateway. That also means two agy runs at once would share it.
    // In print mode agy never asks: a tool its rules do not allow is soft-denied and the run goes on. So the gateway's tools are allowed by
    // name (mcp(shell/*)); every one of them still goes through Neon's own approval cards. agy's built-in tools keep its print-mode default
    // (edits and safe commands inside the engines container, which holds no user files; risky ones refused). Neon owns this settings file.
    const agyMcp = { mcpServers: { shell: { disabled: false, serverUrl: shellMcp.url, headers: shellHeaders('agy'), timeoutSeconds: 900 } } };
    const agySettings = { permissions: { allow: ['mcp(shell/*)', `read_file(${dataDir}/uploads)`] } };
    const agyLaunch = (_bin, args, { files = [] } = {}) => ({ bin: 'agy', args, env: { LANG: 'C.UTF-8' },
      files: [{ path: `${home}/.gemini/config/mcp_config.json`, b64: b64(JSON.stringify(agyMcp)) },
        { path: `${home}/.gemini/antigravity-cli/settings.json`, b64: b64(JSON.stringify(agySettings)), keep: true },
        ...files.map((f) => ({ path: f }))] });

    const directThreads = localModel ? createThreadStore(`${dataDir}/direct-local-threads${suffix}`) : null;
    const direct = () => new DirectLocalRunner({ baseUrl: localModel.baseUrl, model: localModel.model, apiKey: localModel.apiKey, gatewayUrl: shellMcp.url, gatewayToken: tokens.directlocal, threads: directThreads });

    if (engines) { // the same configs, shipped with each run to the engines container; attachments only for that run
      const remote = (make, launchFor) => () => {
        let files = []; const r = make((bin, args, extra) => { const L = launchFor(bin, args, extra ?? {}); files = L.files; return L; });
        const start = r.start.bind(r); r.start = (o) => start({ ...o, spawnImpl: (bin, args, opts) => engines.spawn(bin, args, { ...opts, files }) }); return r;
      };
      const codexToml = readFileSync(`${codexHome}/config.toml`, 'utf8'), ocJson = readFileSync(ocConfig, 'utf8');
      return {
        'direct-local': direct,
        'claude-code': claude,
        codex: remote((launch) => new CodexAppRunner({ launch }), (_bin, args, { files = [] }) => ({ bin: 'codex', args, env: { CODEX_HOME: codexHome, LANG: 'C.UTF-8' },
          files: [{ path: `${codexHome}/config.toml`, b64: b64(codexToml), keep: true }, ...files.map((f) => ({ path: f }))] })),
        // files: this turn's image paths (strings, as the Codex launcher gets them), copied into the engines container for the run and removed after it.
        opencode: remote((launch) => new OpenCodeV2Runner({ launch, model: ocDefault }), (_bin, args, { files = [] } = {}) => ({ bin: 'opencode-bridge', args,
          env: { OPENCODE_CONFIG: ocConfig, XDG_CONFIG_HOME: `${ocHome}/config`, XDG_CACHE_HOME: `${ocHome}/cache`, LANG: 'C.UTF-8' }, files: [{ path: ocConfig, b64: b64(ocJson), keep: true }, ...files.map((f) => ({ path: f }))] })),
        qwen: remote((launch) => new QwenRunner({ launch, model: '' }), qwenLaunch),
        agy: remote((launch) => new AgyRunner({ launch }), agyLaunch),
      };
    }
    return {
      'direct-local': direct,
      'claude-code': claude,
      codex: () => new CodexRunner({ launch: codexLaunch }),
      opencode: () => new OpenCodeRunner({ launch: ocLaunch, model: ocDefault }),
    };
  };
  const factories = build(shellMcp.tokens);
  // Factories for one Writing document session: `id` is the session id (letters, digits, - and _ only), `tokens` its own { claude, codex, opencode }.
  const forSession = (id, tokens) => {
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new Error('bad session id');
    mkdirSync(`${dataDir}/document-runners`, { recursive: true, mode: 0o700 });
    return build(tokens, { suffix: `-${id}`, codexHome: `${dataDir}/document-runners/codex-${id}`, ocConfig: `${dataDir}/document-runners/opencode-${id}.json`, qwenDir: `${dataDir}/document-runners/qwen-${id}`, workdir: `${dataDir}/document-runners/cwd-${id}` });
  };
  // Factories for one pipeline run (core/pipeline/workers.mjs): `tokens` are that run's key for every engine. Its configs live in their own
  // folder, removed with cleanup() when the run ends (the key in them is revoked by then anyway).
  const forRun = (id, tokens) => {
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new Error('bad run id');
    const base = `${dataDir}/pipeline-runs/${id}`; mkdirSync(base, { recursive: true, mode: 0o700 });
    const factories = build(tokens, { suffix: `-run-${id}`, codexHome: `${base}/codex`, ocConfig: `${base}/opencode.json`, qwenDir: `${base}/qwen`, workdir: `${base}/cwd` });
    return { factories, cleanup: () => { rmSync(base, { recursive: true, force: true }); rmSync(`${cfgDir}/chat-mcp-run-${id}.json`, { force: true }); } };
  };
  const remoteAvail = (st) => ({
    codex: !st ? { ok: false, reason: 'the engines container is not answering' } : !st.codex?.installed ? { ok: false, reason: 'codex is not installed' } : !st.codex.loggedIn ? { ok: false, reason: 'codex is not logged in (./neon login codex)' } : { ok: true },
    opencode: !st ? { ok: false, reason: 'the engines container is not answering' } : !st.opencode?.installed ? { ok: false, reason: 'opencode is not installed' } : !ocDefault ? { ok: false, reason: 'no model: turn on the local model add-on or give OpenCode a model in Engine roles' } : { ok: true },
    qwen: !st ? { ok: false, reason: 'the engines container is not answering' } : !st.qwen?.installed ? { ok: false, reason: 'qwen is not installed (rebuild the image)' } : !st.qwen.loggedIn ? { ok: false, reason: 'qwen is not logged in (./neon login qwen)' } : { ok: true },
    agy: !st ? { ok: false, reason: 'the engines container is not answering' } : !st.agy?.installed ? { ok: false, reason: 'agy is not installed (rebuild the image with AGY_URL)' } : !st.agy.loggedIn ? { ok: false, reason: 'agy is not signed in (./neon login agy)' } : { ok: true },
  });
  const available = {
    'direct-local': localModel?.baseUrl && localModel?.model ? { ok: true } : { ok: false, reason: 'configure the local model first' },
    'claude-code': !(onPath('claude') || which.claude) ? { ok: false, reason: 'claude is not installed' }
      : !(which.claude || existsSync(`${home}/.claude/.credentials.json`) || process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN) ? { ok: false, reason: 'claude is not logged in (./neon login claude)' } : { ok: true },
    codex: !canNs ? { ok: false, reason: 'needs user namespaces for its sandbox' } : !existsSync(bins.codex) ? { ok: false, reason: 'codex is not installed' } : !existsSync(`${home}/.codex/auth.json`) ? { ok: false, reason: 'codex is not logged in (./neon login codex)' } : { ok: true },
    opencode: !canNs ? { ok: false, reason: 'needs user namespaces for its sandbox' } : !existsSync(bins.opencode) ? { ok: false, reason: 'opencode is not installed' } : !ocDefault ? { ok: false, reason: 'no model: turn on the local model add-on or give OpenCode a model in Engine roles' } : { ok: true },
    // Qwen and Antigravity live in the engines container only: their CLIs and their sign-ins belong there (engineering uniform with Codex).
    qwen: { ok: false, reason: 'runs in the engines container only' },
    agy: { ok: false, reason: 'runs in the engines container only' },
  };
  if (engines) Object.assign(available, remoteAvail(engines.status));
  const order = localModel?.runner === 'direct' ? ['direct-local', 'claude-code', 'codex', 'opencode', 'qwen', 'agy'] : ['claude-code', 'codex', 'opencode', 'qwen', 'agy', 'direct-local'];
  // Only the engines-container OpenCode (the v2 bridge) hands images to the model; the in-shell OpenCode runner cannot, so it stays text-only.
  const info = order.map((id) => ({ id, ...RUNNER_INFO[id], ...(id === 'opencode' && !engines ? { attach: 'text' } : {}), ...available[id] }));
  // Docker: the engines' sign-ins can change at any time (./neon login codex), so the shell re-reads the agent's status and updates these rows in place.
  const refresh = (st) => { const a = remoteAvail(st); for (const row of info) if (a[row.id]) { delete row.reason; Object.assign(row, a[row.id]); } };
  return { factories, forSession, forRun, info, refresh, claudeTools: ['mcp__shell'] };
}
