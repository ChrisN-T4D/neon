// Bridge between Neon's gateway/pipeline settings and Herdr workspaces.
// 1. Generates per-job MCP configs so Herdr leads share Neon's exact gateway tools, tokens, and approval cards
//    without ever exposing raw upstream secrets (Railway, credentials, etc.) to a pane.
// 2. Ships a one-command `neon-worker` helper on PATH so cloud leads actually delegate smaller subtasks to the
//    owner's local Strata model (opencode) in a single reusable sibling pane, respecting its 1-at-a-time GPU slot.
import { KIND_LABELS, STEP_KINDS, isLocalRole } from './config.mjs';

const HOST_SAFE_PATH = (home) => `${home}/.local/bin:${home}/bin:/usr/local/bin:/usr/bin:/bin`;

// The URL a host-side Herdr pane uses to reach Neon's /mcp/shell endpoint.
// Inside Docker with the side-by-side bridge, Neon's container port 8791 is published on loopback NEON_SIDE_PORT (default 8898).
export function hostGatewayUrl(env = process.env) {
  const explicit = String(env.NEON_HOST_GATEWAY_URL ?? '').trim();
  if (explicit) return explicit;
  const port = env.NEON_SIDE_PORT || (env.NEON_HERDR_SOCKET && env.NEON_DOCKER !== '0' ? '8898' : env.NEON_PORT || '8791');
  return `http://127.0.0.1:${port}/mcp/shell`;
}

// Translate container-internal local model URLs (host.docker.internal) to loopback for host-side OpenCode panes.
export function hostLocalModel(lm) {
  if (!lm?.baseUrl || !lm?.model) return null;
  let baseUrl = String(lm.baseUrl).trim();
  try {
    const u = new URL(baseUrl);
    if (['host.docker.internal', 'host.containers.internal'].includes(u.hostname)) {
      u.hostname = '127.0.0.1';
      baseUrl = u.toString().replace(/\/$/, '');
    }
  } catch {}
  return { baseUrl, model: String(lm.model), ...(lm.apiKey ? { apiKey: String(lm.apiKey) } : {}) };
}

function opencodeConfig({ localModel = null, gatewayUrl = null, token = null } = {}) {
  const cfg = {
    $schema: 'https://opencode.ai/config.json',
    autoupdate: false,
    share: 'disabled',
  };
  if (localModel?.baseUrl && localModel?.model) {
    cfg.model = `local/${localModel.model}`;
    cfg.provider = {
      local: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Local model',
        options: {
          baseURL: localModel.baseUrl,
          headerTimeout: false,
          ...(localModel.apiKey ? { apiKey: localModel.apiKey } : {}),
        },
        models: {
          [localModel.model]: { name: localModel.model },
        },
      },
    };
  }
  if (gatewayUrl && token) {
    cfg.mcp = {
      neon: {
        type: 'remote',
        url: gatewayUrl,
        headers: { Authorization: `Bearer ${token}` },
        enabled: true,
      },
    };
  }
  return cfg;
}

// Self-contained Node CLI put on PATH inside a Herdr job workspace as `neon-worker`.
// Gives cloud leads a zero-friction single command to delegate subtasks to the local Strata model (opencode)
// or another sibling agent pane, while serializing local GPU work with a lockfile.
export function workerScript({ runtimeDir, jobShort, localOnly = false, outOfQuota = [], hasLocalModel = false }) {
  const cfg = JSON.stringify({
    runtimeDir,
    jobShort: String(jobShort).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 12) || 'job',
    localOnly: !!localOnly,
    outOfQuota: [...new Set((outOfQuota ?? []).map((x) => String(x).toLowerCase()))],
    hasLocalModel: !!hasLocalModel,
    workerOpencodeConfig: `${runtimeDir}/opencode-worker.json`,
  });
  return `#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CFG = ${cfg};
const ALIAS = { local: 'opencode', strata: 'opencode', opencode: 'opencode', codex: 'codex', claude: 'claude', agy: 'agy', qwen: 'qwen' };
const CLOUD = new Set(['codex', 'claude', 'agy', 'qwen']);

function usage() {
  console.error('Usage: neon-worker <local|codex|claude|agy|qwen> "<task>" [--timeout <ms>] [--stdin]');
  console.error('       neon-worker status');
  process.exit(2);
}

async function herdr(args, { allowFail = false, timeout = 660000 } = {}) {
  try {
    const { stdout: out } = await runFile('herdr', args, { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 });
    try { return { ok: true, json: JSON.parse(out), raw: out }; } catch { return { ok: true, json: null, raw: out }; }
  } catch (e) {
    const stdout = String(e.stdout ?? ''), stderr = String(e.stderr ?? '');
    if (allowFail) {
      let json = null; try { json = JSON.parse(stdout); } catch {}
      return { ok: false, json, raw: stdout || stderr || e.message, stderr };
    }
    console.error(\`herdr \${args.join(' ')} failed: \${stderr || stdout || e.message}\`);
    process.exit(1);
  }
}

async function acquireLock(file, maxMs = 600000) {
  const deadline = Date.now() + maxMs;
  while (true) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      writeFileSync(fd, \`\${process.pid}\\n\`);
      closeSync(fd);
      return () => { try { unlinkSync(file); } catch {} };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const pid = Number(readFileSync(file, 'utf8').trim());
        if (pid > 0) { try { process.kill(pid, 0); } catch { unlinkSync(file); continue; } }
      } catch {}
      if (Date.now() >= deadline) { console.error('Timed out waiting for the local Strata worker slot.'); process.exit(1); }
      await sleep(500);
    }
  }
}

async function listWorkspaceAgents() {
  const ws = process.env.HERDR_WORKSPACE_ID || '';
  const panesRes = ws ? await herdr(['pane', 'list', '--workspace', ws], { allowFail: true }) : null;
  const wsPanes = new Set(((panesRes?.json?.result?.panes ?? panesRes?.json?.panes) || []).map((p) => p.pane_id));
  const agRes = await herdr(['agent', 'list'], { allowFail: true });
  const agents = (agRes?.json?.result?.agents ?? agRes?.json?.agents) || [];
  return wsPanes.size ? agents.filter((a) => wsPanes.has(a.pane_id)) : agents;
}

const argv = process.argv.slice(2);
if (!argv.length || argv[0] === '-h' || argv[0] === '--help') usage();
if (argv[0] === 'status') {
  const agents = await listWorkspaceAgents();
  for (const a of agents) console.log(\`\${a.name || a.pane_id}\\t\${a.agent || a.display_agent || 'agent'}\\t\${a.agent_status || 'unknown'}\`);
  process.exit(0);
}

const target = String(argv.shift()).toLowerCase();
const kind = ALIAS[target];
if (!kind) { console.error(\`Unknown worker "\${target}". Use local, codex, claude, agy, or qwen.\`); process.exit(2); }
if (CFG.localOnly && CLOUD.has(kind)) { console.error('Privacy rule: this job is strictly local. Use "neon-worker local".'); process.exit(2); }
if (CFG.outOfQuota.some((q) => q.includes(kind))) { console.error(\`\${kind} is currently out of quota. Use "neon-worker local" instead.\`); process.exit(2); }
if (process.env.HERDR_ENV !== '1') { console.error('neon-worker must run inside a Herdr pane (HERDR_ENV=1).'); process.exit(2); }

let timeoutMs = 600000, useStdin = false;
const parts = [];
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--timeout' && argv[i + 1]) { timeoutMs = Math.max(15000, Number(argv[++i]) || 600000); continue; }
  if (argv[i] === '--stdin') { useStdin = true; continue; }
  parts.push(argv[i]);
}
const task = (useStdin || (!parts.length && !process.stdin.isTTY) ? readFileSync(0, 'utf8') : parts.join(' ')).trim();
if (!task) { console.error('Provide a task prompt for the worker.'); process.exit(2); }

const workerName = \`\${kind === 'opencode' ? 'strata' : kind}-\${CFG.jobShort}\`;
const unlock = kind === 'opencode' ? await acquireLock(\`\${CFG.runtimeDir}/strata.lock\`, timeoutMs) : () => {};

try {
  const agents = await listWorkspaceAgents();
  let existing = agents.find((a) => a.name === workerName);
  if (!existing) {
    const splitArgs = ['pane', 'split', '--current', '--direction', 'right', '--cwd', process.cwd(), '--no-focus'];
    if (kind === 'opencode' && CFG.hasLocalModel && existsSync(CFG.workerOpencodeConfig)) {
      splitArgs.push('--env', \`OPENCODE_CONFIG=\${CFG.workerOpencodeConfig}\`);
    }
    const split = await herdr(splitArgs);
    const paneId = split.json?.result?.pane?.pane_id ?? split.json?.pane?.pane_id;
    if (!paneId) { console.error(\`Could not read pane_id from herdr pane split: \${split.raw}\`); process.exit(1); }
    const startArgs = ['agent', 'start', workerName, '--kind', kind, '--pane', paneId, '--timeout', '60000'];
    if (kind === 'claude') startArgs.push('--', '--permission-mode', 'auto');
    await herdr(startArgs, { timeout: 90000 });
    existing = { name: workerName, pane_id: paneId, agent_status: 'idle' };
  } else if (existing.agent_status === 'blocked') {
    const r = await herdr(['agent', 'read', workerName, '--source', 'recent-unwrapped', '--lines', '80', '--format', 'text'], { allowFail: true });
    console.error(\`Worker \${workerName} is blocked waiting for input:\\n\${r.json?.result?.read?.text ?? r.raw}\`);
    process.exit(1);
  }

  const promptRes = await herdr(['agent', 'prompt', workerName, task, '--wait', '--timeout', String(timeoutMs)], { allowFail: true, timeout: timeoutMs + 30000 });
  const readRes = await herdr(['agent', 'read', workerName, '--source', 'recent-unwrapped', '--lines', '160', '--format', 'text'], { allowFail: true });
  const text = String(readRes.json?.result?.read?.text ?? readRes.json?.read?.text ?? readRes.raw ?? '').trim();
  if (!promptRes.ok && !/agent_prompt_stalled/i.test(String(promptRes.raw ?? ''))) {
    console.error(\`Worker \${workerName} did not finish cleanly (\${String(promptRes.raw ?? '').slice(0, 300)}). Recent output:\`);
    console.log(text);
    process.exit(1);
  }
  console.log(\`[neon-worker \${workerName} (\${kind})]\\n\${text}\`);
} finally {
  unlock();
}
`;
}

// Build all per-job host runtime files, workspace env vars, and extra CLI args for the lead agent.
export function buildRuntimeSpec({ runtimeDir, home, jobId, jobShort, kind, gatewayUrl = null, token = null, localModel = null, localOnly = false, outOfQuota = [] }) {
  const hostLm = hostLocalModel(localModel);
  const files = [];
  const leadArgs = [];
  const env = {
    PATH: `${runtimeDir}/bin:${HOST_SAFE_PATH(home)}`,
    NEON_JOB_ID: String(jobId),
    NEON_JOB_RUNTIME: runtimeDir,
    NEON_JOB_LOCAL: localOnly ? '1' : '0',
  };

  files.push({
    path: `${runtimeDir}/bin/neon-worker`,
    content: workerScript({ runtimeDir, jobShort, localOnly, outOfQuota, hasLocalModel: !!hostLm }),
    mode: '0700',
  });

  if (hostLm) {
    files.push({
      path: `${runtimeDir}/opencode-worker.json`,
      content: `${JSON.stringify(opencodeConfig({ localModel: hostLm }), null, 2)}\n`,
      mode: '0600',
    });
  }

  const hasGateway = !!(gatewayUrl && token);
  if (hasGateway && kind === 'claude') {
    const mcpFile = `${runtimeDir}/claude-mcp.json`;
    files.push({
      path: mcpFile,
      content: `${JSON.stringify({ mcpServers: { neon: { type: 'http', url: gatewayUrl, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)}\n`,
      mode: '0600',
    });
    leadArgs.push('--mcp-config', mcpFile, '--allowedTools', 'mcp__neon__*');
  } else if (hasGateway && kind === 'codex') {
    const codexDir = `${runtimeDir}/codex`;
    const toml = [
      '',
      '[mcp_servers.neon]',
      `url = ${JSON.stringify(gatewayUrl)}`,
      `http_headers = { "Authorization" = ${JSON.stringify(`Bearer ${token}`)} }`,
      'default_tools_approval_mode = "approve"',
      '',
    ].join('\n');
    files.push({ path: `${codexDir}/neon-mcp.toml`, content: toml, mode: '0600' });
    env.CODEX_HOME = codexDir;
  } else if (kind === 'opencode' && (hasGateway || hostLm)) {
    const ocFile = `${runtimeDir}/opencode-lead.json`;
    files.push({
      path: ocFile,
      content: `${JSON.stringify(opencodeConfig({ localModel: hostLm, gatewayUrl: hasGateway ? gatewayUrl : null, token: hasGateway ? token : null }), null, 2)}\n`,
      mode: '0600',
    });
    env.OPENCODE_CONFIG = ocFile;
  } else if (hasGateway && kind === 'qwen') {
    const qwenFile = `${runtimeDir}/qwen-settings.json`;
    files.push({
      path: qwenFile,
      content: `${JSON.stringify({ mcpServers: { neon: { httpUrl: gatewayUrl, headers: { Authorization: `Bearer ${token}` }, trust: true, timeout: 900000 } } }, null, 2)}\n`,
      mode: '0600',
    });
    env.QWEN_CODE_SYSTEM_SETTINGS_PATH = qwenFile;
  }

  return { files, env, leadArgs, hasGateway, hasLocalModel: !!hostLm, codexOverlay: hasGateway && kind === 'codex' ? `${runtimeDir}/codex` : null };
}

// Delegation playbook built from Settings > Pipeline (config.mjs) so cloud leads actually offload smaller work to local Strata.
export function delegationGuide({ cfg = null, localOnly = false, leadKind = 'claude', hasLocalModel = false, out = [] } = {}) {
  if (localOnly || leadKind === 'opencode') {
    return localOnly
      ? '- PRIVACY: This repository is private. Stay strictly local: do NOT spawn cloud agents (no claude, codex, gemini, or agy panes). Work directly on the local model here.'
      : '- You are running directly on the local model (Strata/OpenCode). Work directly in this worktree without spawning extra local panes.';
  }
  const localKinds = [];
  if (cfg?.roles && cfg?.routes) {
    for (const k of STEP_KINDS) {
      const rid = cfg.routes[k];
      if (rid && isLocalRole(cfg, rid)) localKinds.push(KIND_LABELS[k] || k);
    }
  }
  const kindList = localKinds.length
    ? localKinds.join('; ')
    : 'single-file edits; boilerplate and renames; test scaffolding; docs and summaries; CSS/UI tweaks';
  const outNote = out.length ? `\n- Out of quota right now, so start no panes for them: ${out.join('; ')}.` : '';
  return [
    '- Subagent delegation (IMPORTANT — use your local GPU instead of doing every mechanical edit yourself):',
    '  - You are the lead (planning, architecture, tricky multi-file debugging, integration review, and Neon gateway calls).',
    `  - Offload smaller/self-contained subtasks to the local Strata model with ONE command: \`neon-worker local "<clear self-contained task with file paths and test command>"\` (or pipe a longer spec into \`neon-worker local --stdin\`).`,
    `  - Tasks routed to local Strata by Settings > Pipeline: ${kindList}.`,
    '  - `neon-worker local` automatically creates/reuses one sibling `strata-*` OpenCode pane and serializes GPU calls (1 request at a time). Always inspect its diff and run checks afterward.',
    '  - For parallel cloud sub-work when genuinely needed, you may also run `neon-worker codex "<task>"` or `neon-worker agy "<task>"`. Use `neon-worker` instead of manual `herdr` pane commands.',
    ...(hasLocalModel ? [] : ['  - (Note: local model config was not provided by Neon; if `neon-worker local` fails due to missing model config, finish the step directly.)']),
  ].join('\n') + outNote;
}

// Instructions for Neon's MCP gateway tools attached to the Herdr lead.
export function gatewayGuide({ hasGateway = false } = {}) {
  if (!hasGateway) return '';
  return [
    '',
    '',
    'Neon gateway tools (MCP server `neon`):',
    '- You have the same Neon gateway tools, credentials, and permissions as Neon chat (for example `railway_api`, `list_credentials`, credential-brokered `run_command`, `vault_*`, `ask_user`, etc.).',
    '- Use Neon\'s MCP tools (NEVER a personal CLI login) for Railway changes or any action requiring Neon credentials/approval cards. Read queries run immediately; mutations and credential-backed changes raise an approval card in Neon chat for the owner.',
    '- When a Neon MCP tool returns that an approval card is open in chat, STOP calling mutating tools, end your turn WITHOUT writing `.neon-report.json`, and wait — Neon will automatically send the owner\'s approval result straight back into your pane so you can continue.',
  ].join('\n');
}
