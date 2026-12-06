#!/usr/bin/env node
// Runs Neon: the session service, the chat, the one gateway every engine uses, and Home. Everything install-specific comes from config.mjs
// (neon.json in the config folder, written by `./neon setup`, plus environment overrides). Add-ons that are off are simply not built.
import { HOST_DEVICE, HOST_HOME } from '../core/config/host.mjs';
import { readFileSync, existsSync, writeFileSync, appendFileSync, mkdirSync, statfsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { config, addon, localModel, CFG_DIR, DATA_DIR, WORKSPACE, ADDONS, MODULES, OWNER, OWNER_ID, TZ } from '../core/config/index.mjs';
import { createSessionServer } from '../core/server/server.mjs';
import { installCrashGuards, ensurePrivateDir } from '../core/server/safety.mjs';
import { startLoopWatchdog } from '../core/server/loop-guard.mjs';
import { createOidc } from '../core/auth/oidc.mjs';
import { createAutheliaLevel } from '../core/auth/authelia-level.mjs';
import { createProxy, TERMINAL_CSP } from '../core/proxy/proxy.mjs';
import { startTerminal } from '../core/proxy/terminal.mjs';
import { buildChatRunners } from '../core/engines/runners.mjs';
import { createPipeline } from '../core/pipeline/runner.mjs';
import { createHerdrClient } from '../core/pipeline/herdr-client.mjs';
import { createHerdrRunner, createHybridPipelineControl } from '../core/pipeline/herdr-runner.mjs';
import { hostGatewayUrl } from '../core/pipeline/herdr-bridge.mjs';
import { createKeyring } from '../core/pipeline/keys.mjs';
import { createPipelineStore } from '../core/pipeline/config.mjs';
import { createPorts } from '../core/pipeline/ports.mjs';
import { createReportReviewer } from '../core/pipeline/herdr-review.mjs';
import { createQuotaGuard } from '../core/pipeline/quota.mjs';
import { createAgentWorker, createTextWorker } from '../core/pipeline/workers.mjs';
import { createIntake } from '../core/pipeline/intake.mjs';
import { createRecords } from '../core/pipeline/records.mjs';
import { createRegistry } from '../core/projects/registry.mjs';
import { createProjectState } from '../core/projects/state.mjs';
import { createChecklists } from '../core/projects/checklist.mjs';
import { createChecklistKeeper } from '../core/projects/checklist-keeper.mjs';
import { createProjectRouting } from '../core/projects/routing.mjs';
import { createProjectFence } from '../core/projects/fence.mjs';
import { createProjectGrants } from '../core/projects/grants.mjs';
import { createResearch } from '../core/research/research.mjs';
import { pdfText } from '../core/lib/pdftext.mjs';
import { classify as classifyCommand } from '../core/policy/classify.mjs';
import { createShipper } from '../core/pipeline/ship.mjs';
import { createIntakeLabels } from '../core/pipeline/intake-labels.mjs';
import { createSystemOneDecider, deciderFrom } from '../core/pipeline/decider-s1.mjs';
import { ChatManager } from '../core/chat/manager.mjs';
import { makeBrief } from '../core/chat/brief.mjs';
import { createRoutingSnapshot } from '../core/engines/routing-snapshot.mjs';
import { createSlots } from '../core/engines/slots.mjs';
import { createRolesStore, ENGINE_OF, RUNNER_OF } from '../core/engines/engine-roles.mjs';
import { createPersonaStore } from '../core/chat/persona-store.mjs';
import { createRulesStore } from '../core/policy/rules-store.mjs';
import { createElevation } from '../core/policy/elevation.mjs';
import { createAdminCode } from '../core/policy/admin-code.mjs';
import { setElevationCheck, redact, isSecretPath, isStudentPath, setPrivateSites } from '../core/policy/policy.mjs';
import { createConnectionPerms } from '../core/gateway/connection-perms.mjs';
import { describeLogic, describeTools } from '../core/policy/rules-describe.mjs';
import { AttachmentStore } from '../core/chat/attachments.mjs';
import { buildHome } from '../core/home/home.mjs';
import { doneSource } from '../core/home/done.mjs';
import { createLabDevices } from '../core/home/lab-devices.mjs';
import { claudeUsageSource } from '../core/home/claude-usage.mjs';
import { codexUsageSource } from '../core/home/codex-usage.mjs';
import { agyUsageSource } from '../core/home/agy-usage.mjs';
import { createUsageMemory } from '../core/quotas/memory.mjs';
import { createQuotas } from '../core/quotas/quotas.mjs';
import { createHistory } from '../core/quotas/history.mjs';
import { CLI_DEFS, createDetector, serverPlace, statusPlace, nodePlace } from '../core/quotas/detect.mjs';
import { agyReader, claudeReader, codexReader } from '../core/quotas/readers.mjs';
import { createDismissals } from '../core/home/dismissed.mjs';
import { upcomingSource, chatSource, moneySource } from '../core/home/sources.mjs';
import { HomeAssistant, loadHaConfig } from '../core/home/ha.mjs';
import { createActions } from '../core/home/actions.mjs';
import { createGoalsStore, goalsSource } from '../core/home/goals-store.mjs';
import { createPlansBoard } from '../core/home/plans-board.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { mcpCall, mcpTools } from '../core/home/mcp.mjs';
import { createCardGate, createRoutingLog } from '../core/chat/card-gate.mjs';
import { createDevices } from '../devices/devices.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { createCredentials } from '../core/gateway/credentials.mjs';
import { createTokenStore } from '../core/gateway/token-store.mjs';
import { createWeb } from '../core/gateway/web.mjs';
import { createNextcloud } from '../core/gateway/nextcloud.mjs';
import { createBrowser, launchChromium } from '../core/gateway/browser.mjs';
import { Scheduler } from '../jobs/scheduler.mjs';
import { deviceStatus as schedulerDeviceStatus } from '../jobs/device-status.mjs';
import { TASKS } from '../jobs/kinds/index.mjs';
import { haAllowList } from '../core/home/ha-tools.mjs';
import { connectionList, connectionTokenWants } from '../core/gateway/connections.mjs';
import { createMaintenance } from '../core/maintenance.mjs';
import { lookup as dnsLookup } from 'node:dns/promises';
import { createCadFiles } from '../core/cad-files.mjs';
import { createRoomOrg } from '../core/gateway/roomorg.mjs';
import { devApps, createDevProxies } from '../core/proxy/dev-proxy.mjs';
import { createAutoReview } from '../core/policy/auto-review.mjs';
import { createSkills } from '../core/gateway/skills.mjs';
import { createDocumentBridge } from '../core/chat/document-bridge.mjs';
import { createOAuthToken } from '../core/gateway/oauth-upstream.mjs';
import { NodeRegistry, NodeHub } from '../devices/hub.mjs';
import { createPairing } from '../devices/pairing.mjs';
import { createPhoneApprovals } from '../core/chat/phone-approvals.mjs';
import { createCurator } from '../memory/curator.mjs';
import { exportArchive } from '../memory/archive.mjs';
import { createInstructions } from '../memory/instructions.mjs';
import { makeRemoteSpawn, engineStatus } from '../core/engines/runners/remote-spawn.mjs';
import { createEngineControl } from '../core/engines/control.mjs';
import { createAddonControl } from '../core/addons/control.mjs';
import { createProbes } from '../core/addons/probes.mjs';
import { createRailwayCredential } from '../core/addons/railway-credential.mjs';
import { createApkStore } from '../core/addons/apk.mjs';
import { createMoneyMattersSignin } from '../core/addons/mm-signin.mjs';
import { createAccounts as createEmailAccounts } from '../core/email/accounts.mjs';
import { createGoogleSignin } from '../core/email/google-signin.mjs';
import { createGmail } from '../core/email/gmail.mjs';
import { createImporter } from '../memory/ingest.mjs';
import { BINARY, extractText } from '../memory/extract.mjs';
import { createOcr } from '../memory/ocr.mjs';
import { READABLE } from '../memory/structure.mjs';
import { collectDocuments } from '../jobs/kinds/documents.mjs';
import { startContainerRelay, CONTAINER_PORTS } from '../core/relay/container-relay.mjs';

const CFG = CFG_DIR, DATA = DATA_DIR, HOME = homedir();
// Docker: commands, engines, the sandbox and the browser run in their own containers (see compose.yaml); this one holds the config and secrets only.
const DOCKER = process.env.NEON_DOCKER === '1';
const readSecret = (f) => { try { return readFileSync(f, 'utf8').trim(); } catch { return ''; } };
installCrashGuards(); // a malformed request or a closed pipe is logged, not fatal
ensurePrivateDir(CFG); ensurePrivateDir(DATA); // tokens, rules, the chat log and card arguments: owner only
mkdirSync(WORKSPACE, { recursive: true });
const audit = (e) => appendFileSync(`${DATA}/audit.jsonl`, JSON.stringify(e) + '\n');
const lm = localModel(); // { baseUrl, model, visionModel, apiKey } or null
console.log(`neon: owner ${OWNER} (${OWNER_ID}), time zone ${config.timezone}; add-ons on: ${Object.keys(ADDONS).filter(addon).join(', ') || 'none'}`);

// Optional private relay to fixed host-side Board and registry sockets.
if (process.env.NEON_RELAY_DIR) {
  await startContainerRelay({ dir: process.env.NEON_RELAY_DIR, targets: { ...CONTAINER_PORTS } });
  console.log('private host relay listening on loopback');
}

// ---- sign-in. People sign in through the OIDC provider (Authelia in the compose file). Static bearer tokens (tokens.json) are for scripts only.
let tokens = existsSync(`${CFG}/tokens.json`) ? JSON.parse(readFileSync(`${CFG}/tokens.json`, 'utf8')) : {};
const secret = (name) => { const f = process.env[`${name}_FILE`]; return f && existsSync(f) ? readFileSync(f, 'utf8').trim() : process.env[name] || ''; };
const oidcCfg = process.env.NEON_OIDC_ISSUER
  ? { issuer: process.env.NEON_OIDC_ISSUER, internal_issuer: process.env.NEON_OIDC_INTERNAL_ISSUER || null, client_id: process.env.NEON_OIDC_CLIENT_ID || 'neon', client_secret: secret('NEON_OIDC_CLIENT_SECRET'),
    redirect_uri: `${config.publicUrl.replace(/\/$/, '')}/auth/callback`, allowed: (process.env.NEON_ALLOWED_USERS || OWNER_ID).split(',').map((x) => x.trim()).filter(Boolean), enabled: true }
  : existsSync(`${CFG}/oidc.json`) ? JSON.parse(readFileSync(`${CFG}/oidc.json`, 'utf8')) : null;
let oidc = null;
if (oidcCfg?.enabled) {
  if (!oidcCfg.client_secret) throw new Error('OIDC is configured without a client secret (NEON_OIDC_CLIENT_SECRET_FILE)');
  const keyFile = `${CFG}/session.key`;
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
  oidc = createOidc({ issuer: oidcCfg.issuer, internalIssuer: oidcCfg.internal_issuer, clientId: oidcCfg.client_id, clientSecret: oidcCfg.client_secret, redirectUri: oidcCfg.redirect_uri, allowed: oidcCfg.allowed,
    sessionKey: readFileSync(keyFile, 'utf8').trim(), secureCookie: oidcCfg.cookie_secure !== false });
  tokens = Object.fromEntries(Object.entries(tokens).filter(([, v]) => v.kind !== 'ui'));
  console.log(`sign-in: ${oidcCfg.issuer} (allowed: ${oidcCfg.allowed.join(', ')})`);
} else console.log('sign-in: no OIDC provider configured; only static tokens from tokens.json work');
const PORT = Number(process.env.NEON_PORT || 8791);

// Tool-scoped tokens, one per engine: each reaches /mcp/shell (the gateway) and nothing else. Created once, kept in a 600 file.
const ttFile = `${CFG}/tool-tokens.json`;
const tt = existsSync(ttFile) ? JSON.parse(readFileSync(ttFile, 'utf8')) : {};
for (const n of ['claude', 'codex', 'opencode', 'qwen', 'agy', 'directlocal']) tt[n] ??= randomBytes(24).toString('base64url');
writeFileSync(ttFile, JSON.stringify(tt), { mode: 0o600 });
tokens = { ...tokens, [tt.claude]: { user: 'claude', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, [tt.codex]: { user: 'codex', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, [tt.opencode]: { user: 'opencode', kind: 'agent', class: lm ? 'local' : 'cloud', scope: 'mcp-shell' }, [tt.directlocal]: { user: 'directlocal', kind: 'agent', class: 'local', scope: 'mcp-shell' },
  // Qwen and Antigravity sign in to their own cloud accounts, so both are cloud callers (Qwen on a local model would need its own local token first).
  [tt.qwen]: { user: 'qwen', kind: 'agent', class: 'cloud', scope: 'mcp-shell' }, [tt.agy]: { user: 'agy', kind: 'agent', class: 'cloud', scope: 'mcp-shell' } };

// ---- the walls and who may lift them (Settings > Gateway rules, the Admin button, the admin code). All of it lives in the config folder, behind the secret wall.
const gatewayRulesStore = createRulesStore({ file: `${CFG}/gateway-rules.json`, home: HOME, audit });
gatewayRulesStore.read();
setInterval(() => { try { gatewayRulesStore.refresh(); } catch (e) { console.log(`gateway rules: ${e.message}`); } }, 5000).unref();
const elevation = createElevation({ file: `${CFG}/elevation.json`, audit });
setElevationCheck((scope) => elevation.active(scope));
const adminCode = createAdminCode({ file: `${CFG}/admin-code.json`, audit });
setInterval(() => { try { elevation.tick(); } catch (e) { console.log(`elevation: ${e.message}`); } }, 5000).unref();
// Tokens pasted in Settings > Tokens (write-only). Add-ons read theirs by name: homeassistant, nextcloud.
const tokenStore = createTokenStore({ file: `${CFG}/saved-tokens.json`, audit });

// ---- add-on: Home Assistant (to-dos, calendar, lights and media through its own MCP server)
const haCfg = loadHaConfig({ config, tokenStore });
const ha = haCfg ? new HomeAssistant({ ...haCfg, audit, backupDir: `${CFG}/ha-automation-backups` }) : null;
const noHa = { todos: [], calendars: [] }; // what Home and the card executor see when the add-on is off
const goals = createGoalsStore({ dir: DATA }); // Plans and goals: Neon's own store, <data>/goals.json
const actions = createActions({ ha: ha ?? noHa, goals, audit });

async function upstream(name, cfg, allow) { // the tools an upstream MCP server offers that the gateway re-exports (one that is down is skipped, not fatal)
  try { const all = await mcpTools(cfg); return { ...cfg, tools: all.filter((t) => allow[t.name]).map((t) => ({ ...t, upstream: t.name, name: allow[t.name].as ?? t.name, tier: allow[t.name].tier ?? 'read', localOnly: !!allow[t.name].localOnly, approveIf: allow[t.name].approveIf, approveNote: allow[t.name].approveNote })) }; }
  catch (e) { console.log(`gateway: ${name} unavailable (${e.message}); its tools are left out`); return { ...cfg, tools: [] }; }
}
const upstreams = {};
// ---- the Job Board, part of Neon. Its MCP bridge runs in the board container; Neon holds the bridge's token, the board keeps its own API key.
const BOARD_MCP = process.env.NEON_BOARD_MCP_URL || 'http://board:8952/mcp';
const boardTok = readSecret(process.env.NEON_BOARD_MCP_TOKEN_FILE || '/run/secrets/board/mcp_token');
const boardMcp = (name, args, timeoutMs) => mcpCall({ url: BOARD_MCP, token: boardTok, name, args, ...(timeoutMs ? { timeoutMs } : {}) });
const boardCall = async (name, args) => { const t = await boardMcp(name, args); try { const j = JSON.parse(t); return j.id ? `card ${String(j.id).slice(0, 8)}` : 'done'; } catch { return t.slice(0, 200); } };
let projCache; const boardProjects = async () => { if (!projCache || Date.now() - projCache.at > 60000) projCache = { at: Date.now(), v: JSON.parse(await boardMcp('board_projects', {})).map((p) => p.name) }; return projCache.v; };
if (boardTok) {
  const allow = { board_projects: {}, board_list_cards: {}, board_card_events: {}, board_create_card: { tier: 'safe' }, board_update_card: { tier: 'safe' }, board_move_card: { tier: 'safe' }, board_start_card: { tier: 'safe' }, board_create_project: { tier: 'safe' },
    board_delete_card: { tier: 'confirm', approveIf: '.', approveNote: 'Deletes a Board card and its run history for good; the user approves each one.' } };
  for (let i = 0; i < 45; i++) { upstreams.board = await upstream('board', { url: BOARD_MCP, token: boardTok }, allow); if (upstreams.board.tools.length || !DOCKER) break; await new Promise((r) => setTimeout(r, 2000)); } // the board container may still be starting
  const notify = readSecret('/run/secrets/board/notify_token'); // the board tells Neon a card reached Review or failed: POST /hooks/board only
  if (notify) tokens = { ...tokens, [notify]: { user: 'board', kind: 'agent', class: 'cloud', scope: 'board-hook' } };
} else console.log('board: no MCP token (re-run ./neon setup); the Job Board tools are left out');
if (ha && tokenStore.get('homeassistant')) {
  const { allow, problems } = haAllowList(haCfg.extraTools); // ha-tools.mjs: the built-in list, plus your own scripts from modules.json
  for (const p of problems) console.log(`Home Assistant: extra tool skipped: ${p}`);
  upstreams.homeassistant = await upstream('homeassistant', { url: `${haCfg.base}/api/mcp/assist`, token: tokenStore.get('homeassistant'), session: true }, allow);
} else if (ha) console.log('Home Assistant: add-on is on but no "homeassistant" token is saved yet (Settings > Tokens, then restart)');

// ---- devices. Docker: the `workspace` container is the device (a node that dials in), and the two sandbox containers take every sandbox_* call.
// Their tokens are made by ./neon setup; only the hashes are kept here. Without Docker, this machine is the one device (plus ssh remotes in neon.json).
const hub = new NodeHub({ registry: new NodeRegistry({ file: `${DATA}/nodes.json` }) });
if (DOCKER) for (const n of ['workspace', 'sandbox', 'sandbox-net']) { const t = readSecret(`/run/secrets/nodes/${n}.token`); if (t) hub.registry.ensure(n, t); else console.log(`nodes: no token for ${n} (re-run ./neon setup)`); }
// Pairing a PC, a Linux machine or the phone: a one-time code from Settings > Devices (devices/pairing.mjs).
const pairing = createPairing({ registry: hub.registry, reserved: ['workspace', 'sandbox', 'sandbox-net', 'neon'] });
const devices = createDevices({ home: HOME, dataDir: DATA, local: DOCKER ? null : 'neon', remotes: config.remotes ?? {}, hub, sandboxNodes: DOCKER ? { offline: 'sandbox', online: 'sandbox-net' } : null });
let gateway; // approvals created by the gateway are carried out by it, after the owner presses Approve
const APPROVABLE = ['run_command', 'write_file', 'edit_file', 'delete_file', 'read_file', 'list_dir', 'find_files', 'search_files', 'git_info', 'nc_ls', 'nc_cat', 'sandbox_run', 'browser_open'];
const asks = new Asks({ dir: DATA, executor: createExecutor({ actions, ha: ha ?? noHa, ...(upstreams.board?.tools.length ? { board: boardCall, boardProjects } : {}), extra: { gateway_call: {
  followUp: true,
  check: (a) => { if (!(APPROVABLE.includes(a.tool) || gateway?.needsApproval?.(a.tool, a.args)) || !a.caller?.user) throw Object.assign(new Error('not an action that can be approved'), { tool: true }); return { tool: a.tool, args: a.args, caller: { user: a.caller.user, class: a.caller.class, ...(typeof a.caller.projectSession === 'string' ? { projectSession: a.caller.projectSession } : {}), ...(typeof a.caller.docSession === 'string' ? { docSession: a.caller.docSession } : {}), ...(a.caller.herdrJob?.job ? { herdrJob: a.caller.herdrJob } : {}) } }; },
  say: (o) => gateway.describe(o.tool, o.args).say,
  alt: (o) => gateway.describe(o.tool, o.args).alt,
  run: (o, _who, opts) => gateway.executeApproved(o.tool, o.args, o.caller, opts),
} } }) });

// ---- add-on: local model (OpenAI-compatible). Briefs, Auto Review, screenshot descriptions and OpenCode's private engine use it.
const lmAuth = lm?.apiKey ? { authorization: `Bearer ${lm.apiKey}` } : {};
const lmRoot = lm ? lm.baseUrl.replace(/\/$/, '').replace(/\/v1$/, '') : null; // Auto Review appends /v1/chat/completions itself
const probeLocal = async () => { if (!lm) return false; try { return (await fetch(`${lm.baseUrl.replace(/\/$/, '')}/models`, { headers: lmAuth, signal: AbortSignal.timeout(4000) })).ok; } catch { return false; } };
let localSeen = { at: 0, up: null };
const brokerUp = async () => { if (!lm) return false; if (Date.now() - localSeen.at > 10000) localSeen = { at: Date.now(), up: await probeLocal() }; return localSeen.up; };
// Model slots: what models exist and how busy each is. Discovered (the broker's queue and model list, models paired PCs report), re-checked every 20 s and
// whenever a node connects, disconnects or reports; nothing is configured by name (config slots.labels only adds labels).
const slots = createSlots({ broker: lm ? { baseUrl: lm.baseUrl, apiKey: lm.apiKey, ...(lm.queueUrl ? { queueUrl: lm.queueUrl } : {}), ...(lm.gpu?.url ? { gpu: lm.gpu } : {}) } : null, nodes: hub, labels: () => config.slots?.labels, log: (m) => console.log(m) });
slots.start();
const vision = lm?.visionModel ? async (b64, question) => {
  const r = await fetch(`${lm.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(180000), headers: { 'content-type': 'application/json', ...lmAuth },
    body: JSON.stringify({ model: lm.visionModel, temperature: 0, max_tokens: 900, messages: [{ role: 'user', content: [{ type: 'text', text: question || 'Describe this screenshot: which apps and windows are visible, the main text, and the state of the UI (dialogs, buttons, errors). Be specific and brief.' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } }] }] }) });
  if (!r.ok) throw Object.assign(new Error(`vision model answered ${r.status}`), { tool: true });
  return (await r.json()).choices?.[0]?.message?.content ?? '';
} : null;

// ---- the phone (modules/phone): its own gateway container enforces the phone's tiers and the on-phone tap-to-confirm; Neon adds the
// engine rule. Tools that read personal data from the phone (notifications, clipboard, screen) are private-model-only.
// A gateway you already run (Settings > Add-ons > Phone > "I already run it") is given by address and by three tokens saved in Settings > Tokens;
// the bundled one by ./neon setup (its address and token files).
const phoneMod = config.modules?.phone ?? {}, phoneOwn = phoneMod.mode === 'external' && phoneMod.url;
const PHONE_MCP = phoneOwn ? `${String(phoneMod.url).replace(/\/$/, '')}/mcp` : process.env.NEON_PHONE_MCP_URL || 'http://phone-gateway:11410/mcp';
const phoneSecret = (file, saved) => readSecret(file) || tokenStore.get(saved) || '';
const phoneTok = addon('phone') ? phoneSecret('/run/secrets/phone/neon_token', 'phone-neon') : '';
const phoneCall = (name, args, timeoutMs = 15000) => mcpCall({ url: PHONE_MCP, token: phoneTok, name, args, session: true, timeoutMs });
if (phoneTok) {
  const allow = { phone_notify: {}, phone_speak: {}, phone_ring: {}, phone_torch: {}, phone_launch_app: {}, phone_set_timer: {}, phone_set_alarm: {}, phone_battery: {}, phone_location: {}, phone_send_sms: { tier: 'confirm' },
    phone_read_notifications: { tier: 'confirm', localOnly: true }, phone_clipboard_get: { tier: 'confirm', localOnly: true }, phone_screen_context: { tier: 'confirm', localOnly: true } };
  for (let i = 0; i < 20; i++) { upstreams.phone = await upstream('phone', { url: PHONE_MCP, token: phoneTok, session: true, timeoutMs: 75000 }, allow); if (upstreams.phone.tools.length) break; await new Promise((r) => setTimeout(r, 2000)); }
}
// The phone gateway's own token reaches /phone/* only: the phone's questions (/phone/ask) and its taps on approval cards (/phone/answer).
{ const t = addon('phone') ? phoneSecret('/run/secrets/phone/ask_token', 'phone-ask') : ''; if (t) tokens = { ...tokens, [t]: { user: OWNER_ID, kind: 'phone', scope: 'phone' } }; }
// The gateway admin token makes phone pairing codes from Settings > Devices.
const phoneAdmin = addon('phone') ? phoneSecret('/run/secrets/phone/admin_token', 'phone-admin') : '';
const phonePair = phoneAdmin ? async (name) => {
  const r = await fetch(`${PHONE_MCP.replace(/\/mcp$/, '')}/admin/pair`, { method: 'POST', headers: { authorization: `Bearer ${phoneAdmin}`, 'content-type': 'application/json' }, body: JSON.stringify({ name }), signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || `the phone gateway said ${r.status}`), { status: r.status === 401 ? 502 : r.status }); return j;
} : null;
// A notification on the phone (Settings > Devices asks the phone to update itself: Android never installs an app silently).
const phoneNotify = phoneTok ? async ({ title, text }) => { await phoneCall('phone_notify', { title, text }, 10000); } : null;
// Which phones are connected and their app versions (and the gateway's own), for Settings > Devices. Cached 10 s: the tab refreshes every 15 s.
let phoneSeen = { at: 0, value: null };
const phoneStatus = phoneTok ? async () => {
  if (Date.now() - phoneSeen.at < 10000) return phoneSeen.value;
  let value = null;
  try { const j = JSON.parse(await phoneCall('phone_status', {}, 5000)); if (j?.ok && Array.isArray(j.data)) value = { gatewayVersion: typeof j.gateway_version === 'string' ? j.gateway_version : null, phones: j.data }; }
  catch { value = null; } // a gateway that is down, or one that does not let Neon ask: the page says so
  phoneSeen = { at: Date.now(), value }; return value;
} : null;

// ---- memory (modules/memory): the vault every engine can search (qmd) and propose notes to (memq); the owner reviews in Settings > Memory.
// Bundled: the memq and qmd containers and a vault volume. External: an existing vault's servers (neon.json modules.memory).
let memory = null;
if (addon('memory')) {
  const mc = { mode: 'bundled', memqUrl: 'http://memq:8951', qmdUrl: 'http://qmd:8995/mcp', ...(config.modules?.memory ?? {}) };
  // The tokens: files made by setup or by Settings > Add-ons (the bundled vault), or saved in Settings > Tokens (a vault you already run).
  const mcpTok = readSecret('/run/secrets/memory/mcp_token') || tokenStore.get('memory-mcp') || '', curTok = readSecret('/run/secrets/memory/curator_token') || tokenStore.get('memory-curator') || '';
  // Wait for the vault's services to come up (compose starts them beside Neon, and Settings > Add-ons starts them just before it restarts Neon). A name that does not exist on
  // this network at all is not "starting": it was never built, so give up after a few tries and carry on without it instead of holding Neon back for a minute at every start.
  const waitFor = async (what, url, make) => {
    const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    let unknownHost = 0, up = null;
    for (let i = 0; i < 20; i++) {
      up = await make();
      if (up.tools.length || !DOCKER) break;
      if (host && !(await dnsLookup(host).then(() => true, () => false)) && ++unknownHost >= 5) { console.log(`memory: ${host} is not on this network (the vault is not built yet?); carrying on without ${what}. Build it in Settings > Add-ons.`); break; }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return up;
  };
  upstreams.vault = await waitFor('search', mc.qmdUrl, () => upstream('vault', { url: mc.qmdUrl, token: null, timeoutMs: 60000 }, { query: { as: 'vault_query' }, get: { as: 'vault_get' }, multi_get: { as: 'vault_multi_get' } }));
  const memqMcp = `${String(mc.memqUrl).replace(/\/$/, '')}/mcp`;
  if (mcpTok) upstreams.memory = await waitFor('note proposals', memqMcp, () => upstream('memory', { url: memqMcp, token: mcpTok }, { memory_propose: { tier: 'safe' }, memory_pending: {} }));
  if (curTok) {
    const curator = createCurator({ url: mc.curatorUrl ?? mc.memqUrl, token: curTok });
    let last = null;
    const archiveNow = async () => { last = { at: new Date().toISOString(), ...(await exportArchive({ src: `${DATA}/main.jsonl`, curator, stateFile: `${DATA}/chat-archive-sent.json` })) }; audit({ at: last.at, tool: 'memory', op: 'archive', summary: `${last.written} written, ${last.unchanged} unchanged, ${last.failed} failed` }); return last; };
    memory = { mode: mc.mode, curator, archiveNow, lastArchive: () => last, audit: (who, op, id) => audit({ at: new Date().toISOString(), caller: who.user, tool: 'memory', op, summary: id }) };
  }
}

// ---- the Site map module: the owner's guide, in the install's config folder (mounted read-only at /run/neon in Docker)
function siteMapFile() {
  if (!addon('sitemap')) return null;
  const name = String(config.modules?.sitemap?.file ?? 'site-map.md');
  if (!/^[A-Za-z0-9._-]{1,80}\.md$/.test(name)) { console.log('site map: file must be a .md name in the config folder'); return null; }
  return `${DOCKER ? '/run/neon' : CFG}/${name}`;
}

// ---- the Room organizer module: the house data in Neon's data folder, photos read only from room-organizer/photos in the workspace, and the
// local model (never a cloud one) for photos
function roomOrganizer() {
  if (!addon('roomOrganizer')) return null;
  mkdirSync(`${DATA}/room-organizer/jobs`, { recursive: true });
  const vision = lm ? { url: lm.baseUrl.replace(/\/$/, '').replace(/\/v1$/, ''), model: lm.visionModel || lm.model } : null;
  return createRoomOrg({ db: `${DATA}/room-organizer/house.db`, jobsDir: `${DATA}/room-organizer/jobs`, photoDirs: [`${DOCKER ? '/home/neon/workspace' : WORKSPACE}/room-organizer/photos`], vision });
}

// ---- the Connections module: other MCP servers you attach (gateway/connections.mjs), each with its own allow-list of tools
const connectionState = { names: [], problems: [] }; // what Settings > Add-ons needs to say whether Connections is working
if (addon('connections')) {
  const { servers, problems } = connectionList(config.modules?.connections, { tokenOf: (n) => tokenStore.get(n), reserved: ['board', 'homeassistant', 'phone', 'vault', 'memory'] });
  for (const p of problems) console.log(`connections: ${p}`);
  for (const c of servers) { upstreams[c.name] = await upstream(c.name, c.cfg, c.allow); console.log(`connections: ${c.name}: ${upstreams[c.name].tools.length} tools`); }
  connectionState.names = servers.map((c) => c.name); connectionState.problems = problems;
}

// ---- the one set of instructions every CLI reads (Settings > Instructions). In Docker every container links its CLIs to the composed
// file in the shared instructions volume; outside Docker it is written to the data folder for you to link (see docs).
const instructions = createInstructions({ file: `${CFG}/instructions.json`, out: DOCKER ? '/run/neon-instructions/AGENTS.md' : `${DATA}/AGENTS.md`, audit,
  snapshot: memory ? () => memory.curator.snapshot(config.modules?.memory?.snapshotProfile ?? 'code') : null });
await instructions.compose().catch((e) => console.log(`instructions: could not write (${e.message})`));

// ---- Neon's clock. A failing watch shows in Needs you on Home; an "ask" job is sent to Neon only when it is idle.
let srv; // the chat status source needs the server, which is created below
// Housekeeping tasks (jobs/kinds): each gets what it needs from here, and a kind whose part is missing shows as off in Settings > Schedules.
const SIGNAL = '/run/neon-signal', DOCS_OUT = '/run/neon-docs', bundledMemory = memory?.mode === 'bundled' && DOCKER && existsSync(SIGNAL);
const reindex = bundledMemory ? async ({ wait = false } = {}) => { // qmd looks for this file every 10 s, removes it, then re-reads and re-embeds
  writeFileSync(`${SIGNAL}/reindex`, new Date().toISOString());
  if (!wait) return { ok: true, detail: 'asked search to re-index' };
  for (let i = 0; i < 24; i++) { await new Promise((r) => setTimeout(r, 5000)); if (!existsSync(`${SIGNAL}/reindex`)) return { ok: true, detail: 'search is re-indexing' }; }
  return { ok: false, detail: 'search did not pick up the request within 2 minutes (is the qmd container running?)' };
} : null;
// the maintenance channel: Neon links to it and checks it answers (Settings > Maintenance, the health job); it never goes through Neon
const maintenance = addon('maintenance') ? createMaintenance({ mode: config.modules?.maintenance?.mode, url: config.modules?.maintenance?.url }) : null;
const probe = async (name, fn) => { try { const r = await fn(); return { name, ok: r !== false && r?.ok !== false, detail: r?.detail ?? 'answering' }; } catch (e) { return { name, ok: false, detail: String(e.message ?? e).slice(0, 120) }; } };
const healthProbes = async ({ diskPct = 85 } = {}) => Promise.all([
  probe('disk', () => { const f = statfsSync(DATA), used = Math.round(100 - (f.bavail / f.blocks) * 100); return { ok: used < diskPct, detail: `${used}% used` }; }),
  ...(engines ? [probe('engines', async () => ((await engines.poll()) ? { detail: 'answering' } : { ok: false, detail: 'not answering' }))] : []),
  ...(lm ? [probe('local model', async () => ((await brokerUp()) ? { detail: 'answering' } : { ok: false, detail: 'not answering' }))] : []),
  ...(memory ? [probe('memory', async () => { await memory.curator.status(); return { detail: 'answering' }; })] : []),
  ...(upstreams.vault ? [probe('search', async () => { const r = await fetch(config.modules?.memory?.qmdUrl ?? 'http://qmd:8995/mcp', { signal: AbortSignal.timeout(8000) }); return { detail: `HTTP ${r.status}` }; })] : []),
  ...(upstreams.board?.tools.length ? [probe('board', async () => { JSON.parse(await boardMcp('board_projects', {}, 15000)); return { detail: 'answering' }; })] : []),
  ...(maintenance ? [probe('maintenance channel', () => maintenance.probe())] : []),
  ...(DOCKER ? [probe('workspace device', () => (hub.online('workspace') ? { detail: 'online' } : { ok: false, detail: 'offline' }))] : []),
]);
const taskCtx = {
  memory, instructions, reindex, llm: lm ? { url: lm.baseUrl, model: lm.model, apiKey: lm.apiKey } : null, chatLog: `${DATA}/main.jsonl`,
  propose: upstreams.memory ? async (note) => { const r = await gateway.call('memory_propose', note, { user: 'scheduler', class: 'local' }); if (!/^proposed /.test(r?.text ?? '')) throw new Error(String(r?.text ?? 'no answer').slice(0, 200)); return r.text; } : null,
  // null: scheduled jobs neither read nor write the Job Board (per-project checklists replaced it, 2026-12-04). The two jobs that only
  // exist for it (due-scan, board-review) show as off; the others skip their report card.
  board: null,
  documents: bundledMemory && existsSync(DOCS_OUT) ? { root: DOCKER ? '/home/neon/workspace' : WORKSPACE, out: DOCS_OUT, isSecretPath, isStudentPath, extract: extractText, cacheDir: `${DATA}/documents-cache` } : null,
  snapshot: { device: DOCKER ? 'workspace' : 'neon', root: DOCKER ? '/home/neon/workspace' : WORKSPACE, runArgv: (d, argv, o) => devices.runArgv(d, argv, o) },
  health: healthProbes,
};
const scheduler = new Scheduler({ dir: DATA, audit, tasks: TASKS, ctx: taskCtx,
  notify: async (text, urgency) => { console.log(`watch${urgency === 'high' ? ' (needs a look)' : ''}: ${text}`); audit({ at: new Date().toISOString(), tool: 'scheduler', op: 'notify', urgency, summary: redact(String(text).slice(0, 240)) });
    if (phoneTok) await phoneCall('phone_notify', { title: urgency === 'high' ? 'Neon: needs a look' : 'Neon', text: String(text).slice(0, 400), channel: 'agent' }).catch(() => {}); }, // and on the phone, when it is paired
  ask: async (text) => { const c = srv?.chat; if (!c || c.status.running) return false; await c.send(`[Scheduled] ${text}`, { user: OWNER_ID }); return true; },
  deviceStatus: (id) => schedulerDeviceStatus(gateway, id) });
console.log(`schedule: ${scheduler.seed()} built-in jobs added; ${scheduler.list().length} jobs`);
scheduler.start();

const rolesStore = createRolesStore({ file: `${DATA}/engine-roles.json` });
// Credentials the assistants may USE but never read (gateway/credentials.mjs): pointers only, in credentials.json; values come from Settings > Tokens (`store:NAME`).
const credentials = createCredentials({ file: `${CFG}/credentials.json`, home: HOME, devices, tokenStore });
const browserWs = DOCKER && readSecret('/run/secrets/browser/token') ? `${process.env.NEON_BROWSER_URL || 'ws://browser:3000'}/${readSecret('/run/secrets/browser/token')}` : null;
// Settings > Connections (gateway/connection-perms.mjs): who may use each connection and whether it asks. A save applies to the next tool call.
// The user's Nextcloud site's web pages go to cloud engines only while Nextcloud reading is open to all engines there (the nc_ tools, with their per-folder cards, are the way in otherwise).
const ownSites = [config.nextcloud?.url].flatMap((u) => { try { return u ? [new URL(u).host] : []; } catch { return []; } });
const connectionPerms = createConnectionPerms({ file: `${CFG}/connection-perms.json`, audit, onChange: () => setPrivateSites(connectionPerms.whoOf({ key: 'nextcloud.read', defaultWho: 'all' }) === 'all' ? [] : ownSites) });
setPrivateSites(connectionPerms.whoOf({ key: 'nextcloud.read', defaultWho: 'all' }) === 'all' ? [] : ownSites);
setInterval(() => { try { connectionPerms.refresh(); } catch (e) { console.log(`connection settings: ${e.message}`); } }, 5000).unref();
const browser = addon('browser') ? createBrowser({ launch: () => launchChromium({ home: HOME, wsEndpoint: browserWs }) }) : null; // ONE browser: the `browser` tool and the Stage's Website tab share it
const skills = createSkills({ home: HOME, settingsFile: `${DATA}/skills.json`, isSecretPath, isStudentPath,
  // your own skills first (~/workspace/skills wins on a name clash), then the ones Neon ships (the coding-practices pack), then the CLIs' own
  sources: [[`${WORKSPACE}/skills`, 'shared'], [new URL('../skills', import.meta.url).pathname, 'built-in'], ...(addon('roomOrganizer') ? [[new URL('../../modules/roomorg/skills', import.meta.url).pathname, 'built-in']] : []), [`${HOME}/.claude/skills`, 'claude'], [`${HOME}/.codex/skills`, 'codex']] });
const autoReview = addon('autoReview') && lm ? createAutoReview({ file: `${DATA}/auto-review.jsonl`, settingsFile: `${DATA}/auto-review.json`, configFile: `${CFG}/auto-review.json`, redact, audit,
  broker: lmRoot, model: lm.model, apiKey: lm.apiKey, queueUrl: lm.queueUrl || null }) : null; // null: a plain OpenAI-compatible server has no queue to look at
if (autoReview) asks.watch({ answered: (h) => { try { autoReview.decided(h.askId, asks.answerOf(h.askId)); } catch { /* never breaks an answer */ } } });
const nextcloud = addon('nextcloud') && config.nextcloud.url ? createNextcloud({ creds: () => ({ base: config.nextcloud.url.replace(/\/$/, ''), user: config.nextcloud.user, pass: tokenStore.get('nextcloud') ?? '' }) }) : null;
// Shell gate for Board cards: each card's engine and model come from the role table, and the decision ("role → engine/model (reason)") is a card event.
const cardGate = upstreams.board?.tools.length ? createCardGate({ board: (name, args) => boardMcp(name, args, 30000), probeBroker: brokerUp, slots: () => slots.list(), roles: () => rolesStore.config(), engines: () => rr.info,
  log: createRoutingLog(`${DATA}/card-routing.jsonl`), audit }) : null;
// ---- the Money Matters module: its MCP server (OAuth 2.1, ~200 tools) offered through three gateway tools, mm_find / mm_describe / mm_call, so its
// schemas are in no prompt. Neon signs in once: ./neon login moneymatters (the grant is kept in the config folder, behind the secret wall).
// Tools the server marks read-only run at once; every other tool asks; deleting tools are never callable.
const catalogs = {};
// Codebase Memory and REA run in the WORKSPACE container, next to the user's files and away from Neon's secrets (this process holds all of
// them), reached through that container's node (devices/agents/node/ops/mcp-host.mjs). Their tool lists are snapshots taken when the image
// was built (tools/mcp-catalogs.mjs): the workspace node dials in after Neon starts, and one version's tool list does not change.
// Private mode only; a tool that is not read-only asks first, as for every catalog.
const MCP_CATALOGS = process.env.NEON_MCP_CATALOGS || '/opt/neon/mcp-catalogs', WORKSPACE_NODE = process.env.NEON_WORKSPACE_NODE || 'workspace';
const workspaceMcp = (server, label) => {
  const file = `${MCP_CATALOGS}/${server}.json`;
  if (!existsSync(file)) { console.log(`gateway: ${label} unavailable (no tool list at ${file}; rebuild the image)`); return null; }
  let tools; try { tools = JSON.parse(readFileSync(file, 'utf8')).tools; } catch (e) { console.log(`gateway: ${label} tool list unreadable (${e.message})`); return null; }
  if (!Array.isArray(tools) || !tools.length) { console.log(`gateway: ${label} tool list is empty`); return null; }
  const call = async (name, args) => {
    let r;
    try { r = await hub.call(WORKSPACE_NODE, 'mcp', { server, method: 'tools/call', params: { name, arguments: args } }, { timeoutMs: 300000 }); }
    catch (e) { throw new Error(e.nodeOffline ? `${label} runs in the workspace container, which is not connected right now` : e.message); }
    const text = (r?.content ?? []).filter((x) => typeof x?.text === 'string').map((x) => x.text).join('\n') || JSON.stringify(r?.structuredContent ?? r ?? {});
    if (r?.isError) throw new Error(text.slice(0, 500));
    return text;
  };
  return { tools, call };
};
if (addon('codebaseMemory')) {
  const m = workspaceMcp('codebase-memory', 'Codebase Memory');
  if (m) { catalogs.codebaseMemory = { prefix: 'cbm', label: 'Codebase Memory', askNote: 'Changes the local code index; check the project path before approving.', tools: m.tools, localOnly: true, call: m.call };
    console.log(`gateway: Codebase Memory: ${m.tools.length} tools behind cbm_find / cbm_describe / cbm_call (Private mode only, in the workspace container)`); }
}
if (addon('rea')) {
  const m = workspaceMcp('rea', 'REA');
  if (m) { catalogs.rea = { prefix: 'rea', label: 'REA reverse engineering', askNote: 'Investigates a software target; check the target and operation before approving.', tools: m.tools, localOnly: true, call: m.call };
    console.log(`gateway: REA: ${m.tools.length} tools behind rea_find / rea_describe / rea_call (Private mode only, in the workspace container)`); }
}
const mmMod = config.modules?.moneyMatters ?? {}, MM_URL = (mmMod.mode === 'external' && mmMod.url) || process.env.NEON_MONEYMATTERS_URL || ''; // yours (Settings > Add-ons), or the bundled one's
if (addon('moneyMatters') && MM_URL) {
  const cfg = { url: `${MM_URL.replace(/\/$/, '')}/mcp`, token: createOAuthToken({ file: `${CFG}/oauth/moneymatter.json` }).token, session: true, timeoutMs: 60000 };
  const meta = { prefix: 'mm', label: 'Money Matters', askNote: 'Needs the user\'s approval because it changes Money Matters data.' };
  try {
    const token = await cfg.token();
    if (!token) console.log('Money Matters: not signed in yet (./neon login moneymatters, then ./neon restart); its tools are left out');
    else { const tools = await mcpTools({ ...cfg, token }); catalogs.moneymatter = { ...meta, cfg, tools }; console.log(`gateway: Money Matters catalog: ${tools.length} tools behind mm_find / mm_describe / mm_call`); }
  } catch (e) { console.log(`gateway: Money Matters unavailable (${e.message}); its tools are left out`); }
}
// ---- the Writing module: the document workbench in its own container. Neon reaches it with one credential (ui-<owner>-shell): /wb/ for the
// signed-in person, and the document bridge that gives each Writing document its own chat session and document tools.
// A workbench you already run (Settings > Add-ons > Writing > "I already run it"): its address is the saved one and its token is "writing-workbench" in Settings > Tokens.
// The bundled one is reached by its service name with the token ./neon setup mounted.
const wbMod = config.modules?.writing ?? {}, wbOwn = wbMod.mode === 'external' && wbMod.url;
const wbToken = readSecret('/run/secrets/writing/token') || tokenStore.get('writing-workbench') || '';
const WB = addon('writing') && wbToken ? { url: wbOwn ? String(wbMod.url).replace(/\/$/, '') : process.env.NEON_WRITING_URL || 'http://writing:8790', token: wbToken } : null;
const workbench = WB ? createDocumentBridge({ base: WB.url, token: WB.token, scope: (caller) => srv?.documents?.scopeOf(caller) ?? null }) : null;
// Email (the Gmail add-on): the accounts Neon is signed in to, their sign-in, and the client the gateway's email tools use. Accounts are added and switched from Settings
// while Neon runs, so none of this needs a restart; only switching the add-on on or off does.
const emailAccounts = createEmailAccounts({ file: `${CFG}/email/accounts.json` });
const googleSignin = createGoogleSignin({ cfgDir: CFG, accounts: emailAccounts, origin: () => { try { return config.publicUrl ? new URL(config.publicUrl).origin : null; } catch { return null; } },
  client: () => { const id = tokenStore.get('google-client-id'), secret = tokenStore.get('google-client-secret'); return id && secret ? { id, secret } : null; } });
const emailClient = addon('gmail') ? createGmail({ cfgDir: CFG, accounts: emailAccounts }) : null;
let projectFence = null, projectGrants = null, projectsRef = null; // core/projects/registry.mjs, fence.mjs and grants.mjs, set once the project registry exists (below)
let checklistsRef = null, checklistKeeper = null; // each project's task list (core/projects/checklist.mjs) and its bookkeeping, set with the registry (below)
// The research lane (core/research): one card for a whole lookup in one folder; Strata answers from passages Neon's code picks. Its answer goes back to
// the conversation that asked (server.mjs deliverResult), through the engine that asked.
const RESEARCH_RUNNER = { claude: 'claude-code', codex: 'codex', opencode: 'opencode', qwen: 'qwen', agy: 'agy', directlocal: 'direct-local' };
const research = lm ? createResearch({ nextcloud, devices, readPdf: pdfText, llm: () => lm, log: (m) => console.log(m) }) : null;
gateway = createGateway({ mediaDir: `${DATA}/mockup-media`, mockupsDir: `${WORKSPACE}/mockups`, rules: gatewayRulesStore, checklists: () => checklistsRef, research, deliverResearch: (caller, text) => srv?.deliverResult(Asks.session(caller), text, RESEARCH_RUNNER[caller?.user] ?? null), projects: () => projectsRef, openProject: (caller, args, opts) => srv?.openProjectFor?.(caller, args, opts), isSourcePrivate: (caller) => srv?.isSourcePrivate?.(caller) ?? false, projectFence: (n, a, c) => projectFence?.(n, a, c) ?? null, projectGrants: { covers: (...a) => projectGrants?.covers(...a) ?? { ok: false } }, email: emailClient, goals, roomorg: roomOrganizer(), siteMapFile: siteMapFile(), railway: addon('railway'), devices, ha, upstreams, asks, audit, credentials, home: HOME, vision, scheduler, cardGate, workbench, catalogs, web: addon('websearch') ? createWeb({ searxUrl: config.websearch.url }) : null,
  nextcloud, browser, elevation, adminCode, autoReview, skills, slots: () => slots.list(), perms: connectionPerms });
console.log(`gateway: ${gateway.list().length} tools for every engine`);
setInterval(() => devices.sandboxSweep(24).then((r) => r.length && console.log(`sandbox sweep removed: ${r.join(', ')}`)).catch(() => {}), 3600e3).unref();

// ---- CLI quotas: which coding CLIs exist (here, in the engines container, on paired PCs) and their quota windows. See core/quotas/.
// To add a CLI: a definition in core/quotas/detect.mjs, and a reader here if it exposes a quota. One without a reader shows "not reported".
// Shared by Home, the router's snapshot and the pipeline: one cache, one call per 5 min. A reading that cannot be refreshed is remembered until its
// window resets (core/quotas/memory.mjs). In Docker Codex is signed in inside the engines container. Antigravity's reading comes from `agy usage`
// on the build machine (the same account Herdr's agy builds use), read only while Antigravity is signed in here.
const usageMemory = createUsageMemory({ file: `${DATA}/quota-last-known.json`, log: (m) => console.log(m) });
const claudeUsage = usageMemory.wrap('claude', claudeUsageSource()), codexUsage = usageMemory.wrap('codex', codexUsageSource({ remote: DOCKER ? () => engineControl.codexUsage() : null }));
const agyUsage = usageMemory.wrap('agy', agyUsageSource({ enabled: () => { try { return rr.info.some((r) => r.id === 'agy' && r.ok !== false); } catch { return false; } }, // rr is built further down
  run: (cmd) => devices.runCommand(projectsDevice, cmd, { approved: true, timeout: 45000 }) })); // projectsDevice (the build machine) is set further down
const ENGINE_MODULES = process.env.NEON_ENGINE_MODULES || `${HOME}/.local/lib/node_modules`;
const quotas = createQuotas({
  defs: CLI_DEFS, history: createHistory({ file: `${DATA}/quota-history.json` }),
  readers: { claude: [claudeReader(claudeUsage)], codex: [codexReader(codexUsage)], agy: [agyReader(agyUsage)] },
  detector: createDetector({
    defs: CLI_DEFS,
    places: () => [
      serverPlace({ extra: DOCKER ? {} : { codex: [[process.execPath, `${ENGINE_MODULES}/@openai/codex/bin/codex.js`]], opencode: [[`${ENGINE_MODULES}/opencode-ai/bin/opencode.exe`]] } }),
      ...(engines ? [statusPlace({ status: () => engines.poll() })] : []),
      ...devices.known().filter((d) => devices.via(d) === 'node').map((d) => nodePlace({ id: d, nodeOp: (id, op, args, ms) => devices.nodeOp(id, op, args, ms) })),
    ] }),
});


// "Add to memory" (Settings > Memory): the interview, folder and file import, and pasted notes, all filed through memq's own proposals. Only the local model reads the text.
// OCR is shared by Memory import and private chat attachment search; the OCR container never receives model or chat credentials.
const ocrLang = /^[a-z]{3}(\+[a-z]{3})*$/.test(String(config.modules?.memory?.ocrLanguages ?? '')) ? config.modules.memory.ocrLanguages : 'eng';
const ocrToken = readSecret('/run/secrets/memory/ocr_token') || tokenStore.get('memory-ocr') || '';
const ocr = ocrToken ? createOcr({ url: config.modules?.memory?.ocrUrl || 'http://ocr:8795', token: ocrToken, languages: ocrLang }) : null;
if (memory) memory.ocr = ocr;
if (memory && taskCtx.propose) {
  const wsRoot = DOCKER ? '/home/neon/workspace' : WORKSPACE;
  const folderOf = (rel, folders) => folders.filter((f) => rel === f || rel.startsWith(`${f}/`)).sort((a, b) => b.length - a.length)[0] ?? '';
  memory.importer = createImporter({
    extract: (name, buf) => extractText(name, buf, { ocr }),    curator: memory.curator, propose: taskCtx.propose, llm: taskCtx.llm, stateFile: `${DATA}/memory-import.json`,
    collect: ({ folders }) => { // the same walls as Index documents: secrets and paths listed as private are never read, whatever folder they sit in
      const clean = folders.map((f) => String(f).replace(/^\/+|\/+$/g, '')).filter(Boolean), r = collectDocuments({ root: wsRoot, folders: clean, isSecretPath, isStudentPath, pattern: READABLE, maxBytes: 25_000_000 });
      // read each file only when its turn comes (50 big PDFs are not held in memory at once)
      return { refused: r.refused, held: r.held, files: r.files.map((rel) => ({ rel, folder: folderOf(rel, clean), load: async () => (BINARY.test(rel) ? { buffer: readFileSync(join(wsRoot, rel)) } : { text: readFileSync(join(wsRoot, rel), 'utf8') }) })) };
    },
    keepSearchable: bundledMemory ? async (folders) => { // also make the originals searchable: add the folders to the Index documents job and run it
      const job = scheduler.list().find((j) => j.kind === 'index-documents'); if (!job) throw new Error('the Index documents schedule is not available');
      const merged = [...new Set([...(job.settings?.folders ?? []), ...folders.map((f) => String(f).replace(/^\/+|\/+$/g, ''))])].slice(0, 20);
      scheduler.update(job.id, { settings: { folders: merged } }); await scheduler.runNow(job.id);
    } : null,
    afterFiling: async ({ tier0 }) => { await reindex?.().catch(() => {}); if (tier0) await instructions.compose().catch(() => {}); },
  });
  memory.workspaceFolders = () => { // the folders at the top of the workspace a person might import (never a walled one)
    try { return readdirSync(wsRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && !/^\./.test(d.name) && !isSecretPath(`${wsRoot}/${d.name}/`) && !isStudentPath(`${wsRoot}/${d.name}/`))
      .map((d) => ({ name: d.name, files: collectDocuments({ root: wsRoot, folders: [d.name], isSecretPath, isStudentPath, pattern: READABLE, maxBytes: 25_000_000 }).files.length })).filter((d) => d.files).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100); } catch { return []; }
  };
  memory.localModel = !!taskCtx.llm;
}

// ---- Home
const sources = {
  quotas: (ctx) => quotas.snapshot(ctx),
  devices: createLabDevices({ devices, hub }), // Lab card: every known device with live status, last seen, offers, and a paired PC's reported engines
  ...(memory ? { memory: async () => { const items = await memory.curator.list(); return { count: items.length, titles: items.map((x) => x.title), items }; } } : {}),
  done: doneSource({ auditFile: `${DATA}/audit.jsonl`, chatFile: `${DATA}/main.jsonl` }),
  slots: () => slots.read(), // model slots: the local broker's models and what paired PCs serve (core/engines/slots.mjs); [] when there are none
  upcoming: upcomingSource(ha), claude: claudeUsage, codex: codexUsage,
  // The Money card: bills due from Money Matters (Neon's own sign-in) and, when the install names one, a finance "glance" service (modules.moneyMatters.glanceUrl) that
  // answers money_freshness and money_fun. Read-only; the card draws amounts hidden until the owner presses Show.
  ...(addon('moneyMatters') ? { money: moneySource({
    glance: (() => { try { const u = new URL(config.modules?.moneyMatters?.glanceUrl); return /^https?:$/.test(u.protocol) ? (name, args) => mcpCall({ url: u.href, token: null, name, args, session: true, timeoutMs: 20000 }) : null; } catch { return null; } })(),
    bills: catalogs.moneymatter?.cfg ? async () => { const c = catalogs.moneymatter.cfg; return mcpCall({ url: c.url, token: await c.token(), name: 'get_upcoming_subscription_payments', args: { limit: 40 }, session: true, timeoutMs: 30000 }); } : null }) } : {}),
  goals: goalsSource({ store: goals, ha, board: upstreams.board?.tools.length ? (name, args) => boardMcp(name, args, 20000) : null }),
  // No `board` source: Home no longer lists Job Board cards (per-project checklists replaced the Board, 2026-12-04).
  chat: chatSource(() => ({ ...(srv?.chat?.status ?? {}), label: (srv?.chat?.status?.runners ?? []).find((r) => r.id === srv?.chat?.status?.runner)?.label })),
  asks: async () => asks.open(), watches: async () => scheduler.list(),
  addons: async () => Object.entries(ADDONS).map(([id, a]) => ({ id, label: a.label, on: addon(id), note: a.note })),
};

// ---- the chat: three engines, one identity (Neon). Each CLI is sandboxed and holds only its gateway token (see chat/runners.mjs).
const personaStore = createPersonaStore({ defaultFile: new URL('../core/chat/persona.md', import.meta.url).pathname, file: `${CFG}/persona.md`, audit });
const persona = () => personaStore.text();
// Docker: Codex and OpenCode run in the `engines` container and reach the gateway by its service name.
let engines = null;
if (DOCKER && readSecret('/run/secrets/engines/token')) {
  const ec = { url: process.env.NEON_ENGINES_URL || 'http://engines:8792', token: readSecret('/run/secrets/engines/token') };
  let st = null; for (let i = 0; i < 10 && !st; i++) { st = await engineStatus(ec); if (!st) await new Promise((r) => setTimeout(r, 1500)); }
  // Claude Code runs here in the neon container with its own sign-in, never in the engines container, so that container's claude entry is left out (it always read "loggedIn: false").
  console.log(`engines: ${st ? JSON.stringify(Object.fromEntries(Object.entries(st).filter(([k]) => k !== 'claude'))) : 'not answering yet (checked again every 30 s)'} (Claude Code runs in this container)`);
  engines = { ...ec, spawn: makeRemoteSpawn(ec), status: st, poll: () => engineStatus(ec) };
}
const gatewayUrl = process.env.NEON_GATEWAY_URL || `http://127.0.0.1:${PORT}/mcp/shell`;
const rr = buildChatRunners({ home: HOME, dataDir: DATA, cwd: `${DATA}/chat-cwd`, cfgDir: CFG, shellMcp: { url: gatewayUrl, tokens: tt }, localModel: lm, engines });

// ---- the build pipeline (core/pipeline, docs/NEON-PIPELINE-PLAN.md): Neon's code runs jobs, quick fixes and brainstorms; models fill slots.
// Each model run gets its own key (tools + fence); the repos and the jobs' worktrees are on NEON_PIPELINE_DEVICE (the host).
let pipelineRunner = null;
// One Board card's live status (agentStatus, columnId), for dropping stale Board notices (server.mjs): board_list_cards with `card` returns just that card.
const boardCard = upstreams.board?.tools.length ? async (project, card) => {
  const raw = await boardMcp('board_list_cards', { ...(project ? { project } : {}), card }, 8000);
  const v = typeof raw === 'string' ? JSON.parse(raw) : raw, one = Array.isArray(v) ? v.find((c) => String(c.id ?? '').startsWith(card)) ?? null : v;
  return one && typeof one === 'object' ? { agentStatus: one.agentStatus ?? null, columnId: one.columnId ?? null } : null;
} : null;
// board: null — an unfinished job leaves no card on the Job Board; its project's checklist logs it (core/projects/checklist-keeper.mjs).
const pipelineRecords = createRecords({ goals, board: null, file: `${DATA}/pipeline/records.json`, log: (m) => console.log(m) });
// Shipping (core/pipeline/ship.mjs): land when safe, push, deploy by the repo's profile. Deploying Neon itself waits until the chat
// has been idle for 5 minutes (checked every 30 s, for up to 3 hours).
// Quiet = the chat isn't answering and no other pipeline job has a model run going (a restart would cut both off).
const pipelineShipper = createShipper({ devices, device: HOST_DEVICE, log: (m) => console.log(m), note: (text) => srv?.pipelineChat?.note(text),
  waitIdle: async (job) => { for (let quiet = 0, i = 0; i < 360; i += 1) { const busy = srv?.chat?.status?.running || pipelineRunner?.list().some((j) => j.id !== job.id && j.run); quiet = busy ? 0 : quiet + 1; if (quiet >= 10) return true; await new Promise((r) => setTimeout(r, 30000)); } return false; } });
const pipelineQuota = createQuotaGuard({ file: `${DATA}/pipeline/quota-cooldowns.json`, readUsage: { claude: claudeUsage, codex: codexUsage, agy: agyUsage }, tz: TZ, log: (m) => console.log(m) });
const pipelineText = lm ? createTextWorker({ llm: () => lm, readFile: (d, p) => devices.readFile(d, p), submit: (s, n, a) => pipelineRunner.mcp.submit(s, n, a), log: (m) => console.log(m) })
    : { run: () => ({ done: Promise.resolve({ ok: false, error: 'no local model is set up (Settings > Engines)' }), cancel() {} }) };
const pipelineAgent = createAgentWorker({ forRun: rr.forRun, allowedTools: rr.claudeTools, log: (m) => console.log(m) });
// A second model reads each Herdr build's report against what changed before its Ship card (core/pipeline/herdr-review.mjs).
const pipelineReviewer = createReportReviewer({ config: () => pipelineStore.get().config, quota: pipelineQuota, text: pipelineText, agent: pipelineAgent,
  keys: { mint: (a) => pipelineRunner.mcp.keys.mint(a), revokeRun: (r) => pipelineRunner.mcp.keys.revokeRun(r) }, log: (m) => console.log(m) }); // both only used once a job reports
const pipelinePorts = createPorts({ devices, device: HOST_DEVICE, shipper: pipelineShipper, quota: pipelineQuota, credentials,
  rules: gatewayRulesStore, // the permissions card: tokens a plan's credentials need
  log: (m) => console.log(m),
  projectOf: (repo) => projects.byPath(repo)?.id ?? null, // `projects` is made below; this only runs once a job plans
  reviewer: pipelineReviewer,
  text: pipelineText,
  agent: pipelineAgent,
  // A job's cards and progress show in the main chat (core/pipeline/chat.mjs); /pipeline/jobs can answer them too.
  cards: (c) => { console.log(`pipeline ${c.job.id}: ${c.kind} card ${c.id} is waiting`); srv?.pipelineChat?.card(c); },
  progress: (job, change) => {
    srv?.pipelineChat?.progress(job, change);
    checklistKeeper?.progress(job, change); // the project's list: Now, ticks and the log, from the job's own states
    // A job's plan in Plans & objectives, and a sticky-note card with what's left when it ends unfinished (core/pipeline/records.mjs).
    pipelineRecords.sync(job).then((r) => { if (r?.card) srv?.pipelineChat?.note(`I left a card on the ${r.card.project} board with what's left of job ${job.id.replace(/^job-/, '')}, linked to its plan in Plans & objectives.`); });
  },
  report: (job) => console.log(`pipeline ${job.id}: ${job.state}. ${job.outcome?.text ?? ''}`) });
const pipelineStore = createPipelineStore({ file: `${CFG}/pipeline.json` });
// The intake decider (core/pipeline/intake.mjs): in shadow for ordinary chat; a brainstorm thread uses it to tell "build it" and named models.
const pipelineIntake = lm ? createIntake({ llm: () => lm, file: `${DATA}/pipeline/intake-shadow.jsonl`, log: (m) => console.log(m) }) : null;
// The intake decision model (core/pipeline/decider-s1.mjs): a System One model (Kev-4B) on a GPU machine, local, so it may read anything.
// It is the Decision model add-on (modules/decision; set up with its host/install.sh): its address is in config/modules.json, or
// NEON_DECIDER_URL. Without one, Strata decides.
const deciderCfg = deciderFrom({ env: process.env, on: addon('decision'), module: config.modules?.decision });
const pipelineDecider = deciderCfg ? createSystemOneDecider(deciderCfg) : null;
if (deciderCfg) console.log(`intake: decision model ${deciderCfg.model ?? ''} at ${deciderCfg.url} (${deciderCfg.source})`);
pipelineRunner = createPipeline({ dir: `${DATA}/pipeline`, store: pipelineStore, keyring: createKeyring(), ports: pipelinePorts, log: (m) => console.log(m) });
pipelinePorts.bind(pipelineRunner);
// When Herdr's host Unix socket is mounted (NEON_HERDR_SOCKET), /job, /fix, hand_off and builds from /brainstorm run
// in Herdr workspaces on the host (isolated git worktrees + Neon's Review & Ship card); /brainstorm stays on pipelineRunner.
let pipelineControl = pipelineRunner;
let projectRoutingRef = null;
if (process.env.NEON_HERDR_SOCKET) {
  const herdrClient = createHerdrClient({ socketPath: process.env.NEON_HERDR_SOCKET });
  const herdrGatewayUrl = hostGatewayUrl(process.env);
  const herdrRunner = createHerdrRunner({
    dir: `${DATA}/pipeline`,
    herdr: herdrClient,
    devices,
    device: HOST_DEVICE,
    ports: pipelinePorts,
    store: pipelineStore,
    keyring: pipelineRunner.mcp.keys,
    asks,
    gatewayUrl: herdrGatewayUrl,
    localModel: lm,
    sessionFor: (job) => projectRoutingRef?.sessionForJob?.(job) ?? 'main',
    log: (m) => console.log(m),
  });
  pipelineControl = createHybridPipelineControl({ herdr: herdrRunner, legacy: pipelineRunner });
  console.log(`pipeline: Herdr build backend enabled (${process.env.NEON_HERDR_SOCKET}, gateway ${herdrGatewayUrl})`);
}
// The operator key: lets a script inside the container drive /pipeline/* (the server refuses it from anywhere else). Kept like the tool tokens.
{ const f = `${CFG}/pipeline-operator.token`; if (!existsSync(f)) writeFileSync(f, randomBytes(24).toString('base64url'), { mode: 0o600 });
  tokens = { ...tokens, [readFileSync(f, 'utf8').trim()]: { user: 'operator', kind: 'operator', scope: 'pipeline' } }; }
if (engines) setInterval(async () => { rr.refresh(await engines.poll()); }, 30000).unref();
// The project registry (core/projects/registry.mjs; docs/NEON-PROJECTS-PLAN.md): one repo per project, with what belongs to it.
// The owner's own layout is a seed in the install's config folder (side-config/projects-seed.json), imported once per seed version;
// after that projects are edited in Neon. Worktrees are re-read from git a minute after start and every 10 minutes.
const projectsDevice = HOST_DEVICE;
const projects = createRegistry({ file: `${DATA}/projects.json`, devices, device: projectsDevice, jobsDir: `${devices.homeOf?.(projectsDevice) ?? HOST_HOME}/neon-jobs`, log: (m) => console.log(m) });
projectsRef = projects;
{ const seedFile = `${DOCKER ? '/run/neon' : CFG}/projects-seed.json`;
  if (existsSync(seedFile)) { try { const r = projects.importSeed(JSON.parse(readFileSync(seedFile, 'utf8'))); if (!r.already) console.log(`projects: seed imported, ${r.added.length} added${r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped.map((x) => `${x.id}: ${x.why}`).join('; ')})` : ''}`); } catch (e) { console.log(`projects: seed ${seedFile} unreadable: ${e.message}`); } } }
setTimeout(() => { projects.refreshAllWorktrees(); setInterval(() => projects.refreshAllWorktrees(), 600000).unref(); }, 60000).unref();
// Projects routing (off | shadow | on) and the main-chat fence share one switch and one shadow log.
const projectRouting = createProjectRouting({ registry: projects, modeFile: `${CFG}/projects-mode.json`, shadowFile: `${DATA}/projects-routing-shadow.jsonl`, log: (m) => console.log(m) });
projectRoutingRef = projectRouting;
projectGrants = createProjectGrants({ file: `${DATA}/project-grants.json`, registry: projects, home: (d) => devices.homeOf?.(d) ?? HOME, log: (m) => console.log(m) });
projectFence = createProjectFence({ registry: projects, mode: projectRouting.mode, shadowFile: `${DATA}/projects-routing-shadow.jsonl`, classify: (d, c) => (devices.classifyFor ? devices.classifyFor(d, c) : classifyCommand(c)), home: (d) => devices.homeOf?.(d) ?? HOME, log: (m) => console.log(m) });
const engineControl = createEngineControl({ engines, home: HOME, localModel: lm, config, configFile: `${CFG_DIR}/local-model.json`, seenFile: `${CFG_DIR}/engines-seen.json`, addons: config.addons, board: !!boardTok, maintenance: addon('maintenance') });
// "On" is not "connected": Maintenance and Memory are on by default, and an install may have nothing behind them yet (no address, no token file).
// The Settings tabs and the Add-ons page say what is missing instead of calling the module off, which sent people round in a circle.
const moduleSetup = {
  writing: { enabled: addon('writing'), mode: wbMod.mode ?? 'bundled', missing: addon('writing') && !WB ? [
    ...(wbMod.mode === 'external' && !wbMod.url ? ['the address of the workbench'] : []),
    ...(wbToken ? [] : ['the workbench token (the file /run/secrets/writing/token, or "writing-workbench" in Settings > Tokens)'])] : [] },
  maintenance: { enabled: addon('maintenance'), mode: config.modules?.maintenance?.mode ?? 'bundled', missing: addon('maintenance') && !maintenance ? ['the address of a maintenance channel'] : [] },
  memory: { enabled: addon('memory'), mode: config.modules?.memory?.mode ?? 'bundled', missing: addon('memory') && !memory ? [
    ...(readSecret('/run/secrets/memory/curator_token') || tokenStore.get('memory-curator') ? [] : ['the curator token (the file /run/secrets/memory/curator_token, or "memory-curator" in Settings > Tokens)']),
    ...(readSecret('/run/secrets/memory/mcp_token') || tokenStore.get('memory-mcp') ? [] : ['the memory MCP token (the file /run/secrets/memory/mcp_token, or "memory-mcp" in Settings > Tokens)'])] : [] },
};
// Settings > Add-ons: install by clicking, and the guided cards for what connects to something outside Neon (guides.mjs, probes.mjs).
const addonsFile = `${CFG_DIR}/addons.json`;
const railwayCredential = createRailwayCredential({ file: `${CFG}/credentials.json` });
const apkStore = createApkStore({ dirs: [process.env.NEON_APK_DIR || `${DATA}/downloads`, '/opt/neon/downloads'] });
const pcInstallerStore = createApkStore({ dirs: [process.env.NEON_APK_DIR || `${DATA}/downloads`, '/opt/neon/downloads'], name: 'neon-pc-setup.exe' });
const savedOverlay = () => { try { return JSON.parse(readFileSync(addonsFile, 'utf8')); } catch { return {}; } };
const effective = () => { const o = savedOverlay(); return { homeAssistant: { ...config.homeAssistant, ...o.homeAssistant }, nextcloud: { ...config.nextcloud, ...o.nextcloud }, modules: Object.fromEntries([...new Set([...Object.keys(config.modules ?? {}), ...Object.keys(o.modules ?? {})])].map((m) => [m, { ...config.modules?.[m], ...o.modules?.[m] }])) }; };
const ownDevices = () => hub.registry.list().filter((n) => !['workspace', 'sandbox', 'sandbox-net', 'browser', 'engines'].includes(n.id)).map((n) => ({ id: n.id, online: !!hub.online(n.id) }));
// Neon's sign-in to Money Matters by click: the address is the one saved in Settings (a service you run) or the bundled one's.
const mmAddress = () => { const m = effective().modules?.moneyMatters ?? {}; return (m.mode === 'external' && m.url) || process.env.NEON_MONEYMATTERS_URL || ''; };
const moneyMattersSignin = createMoneyMattersSignin({ cfgDir: CFG, address: mmAddress });
// What "Connected" has to mean for the add-ons with nothing to log in to: it is on, and what it needs is there. Functions, because some of this
// (the dev servers, the Connections list) is read later in this file.
const extraSetup = {
  localModel: () => (lm ? [] : ['a model server address and model name (Settings > Engines)']),
  autoReview: () => (lm ? [] : ['the local model it reads with (Settings > Engines)']),
  grading: () => (WB ? [] : ['a working Writing connection (Grading is part of the workbench)']),
  connections: () => (connectionState.names.length || connectionState.problems.length ? [] : ['at least one MCP service listed in modules.json']),
  devPreviews: () => (dev.apps.length || dev.problems.length ? [] : ['at least one development server listed in modules.json']),
  gmail: () => [...(googleSignin.status().configured ? [] : ['the Google client id and secret (steps 1 and 2)']), ...(emailAccounts.list().length ? [] : ['a connected Gmail account (step 2)'])],
  sitemap: () => { const f = siteMapFile(); return f && existsSync(f) ? [] : ['the site map file in the configuration folder']; },
};
const extraProblems = {
  connections: () => [...connectionState.problems, ...connectionState.names.filter((n) => !(upstreams[n]?.tools?.length)).map((n) => `${n} offers no tools: it did not answer when Neon started.`)],
  devPreviews: () => dev.problems,
};
const addonControl = createAddonControl({ signin: moneyMattersSignin, email: googleSignin, catalog: ADDONS, modules: MODULES, config, file: addonsFile, helper: engineControl.helper, setupOf: (id) => moduleSetup[id]?.missing ?? extraSetup[id]?.() ?? [], problemsOf: (id) => extraProblems[id]?.() ?? [],
  tokenHas: (name) => !!tokenStore.get(name), devices: ownDevices, apk: () => apkStore.info(), hooks: { railway: railwayCredential },
  probes: { ...createProbes({ effective, tokenGet: (n) => tokenStore.get(n) ?? '', devices: { known: () => devices.known(), online: (id) => !!hub.online(id), nodeOp: (...a) => devices.nodeOp(...a) }, railwayCredential,
    phone: { tools: () => upstreams.phone?.tools?.length ?? 0, defaultUrl: () => (phoneOwn ? phoneMod.url : (process.env.NEON_PHONE_MCP_URL || 'http://phone-gateway:11410/mcp')) },
    memory: { configured: () => !!memory, status: () => memory.curator.status(), tools: () => upstreams.vault?.tools?.length ?? 0 },
    writing: { connected: () => !!WB, listTools: () => workbench.listTools() },
    gmail: { configured: () => !!googleSignin.status().configured, accounts: () => emailAccounts.list(), profile: (k) => emailClient.profile(k) },
    moneyMatters: { signedIn: () => existsSync(`${CFG}/oauth/moneymatter.json`), tools: () => catalogs.moneymatter?.tools?.length ?? 0, defaultUrl: () => MM_URL } }),
    maintenance: async () => (maintenance ? maintenance.probe() : { ok: false, detail: 'No address saved yet.' }) } }); // the channel's own /health, the same check Settings > Maintenance shows
const attachments = new AttachmentStore({ dir: DATA, ocr }); // possibly-private until marked otherwise, swept after 14 days
setInterval(() => { try { const n = attachments.sweep(14); if (n) console.log(`attachments sweep removed ${n}`); } catch {} }, 3600e3).unref();
const routing = createRoutingSnapshot({ claude: sources.claude, codex: sources.codex, agy: agyUsage, slots: () => slots.list(),
  cooldowns: () => Object.fromEntries(Object.entries(pipelineQuota.active()).map(([engine, c]) => [RUNNER_OF[engine] ?? engine, c])), queue: async () => { if (!(await brokerUp())) throw new Error('local model not answering'); return null; } });
routing.refresh(); setInterval(() => routing.refresh(), 60e3).unref();
const brief = (events) => makeBrief(events, lm ? { url: `${lm.baseUrl.replace(/\/$/, '')}/chat/completions`, model: lm.model, apiKey: lm.apiKey } : { url: null });
// A chat turn that hit a plan limit is remembered with the pipeline's own cooldowns, so Auto, role picks and builds all stay off that engine.
const onLimit = (runner, message) => { const engine = ENGINE_OF[runner]; return engine ? pipelineQuota.recordError(engine, message) : null; };
const chat = ({ publish, history }) => new ChatManager({ onLimit, onRoute: (d) => audit({ at: new Date().toISOString(), tool: 'chat_route', ...d }), roles: () => rolesStore.config(), publish, history, attachments, asks, persona, brief,
  dir: DATA, cwd: `${DATA}/chat-cwd`, allowedTools: rr.claudeTools, runnerFactories: rr.factories, runnerInfo: rr.info, defaultRunner: 'auto', routing: () => routing.read(), sessions: () => null, presence: () => null });

// ---- add-on: the Coding page's terminal (ttyd + tmux) under /term/: a shell as the service user, for the signed-in person only.
const proxies = [];
if (WB) { const u = new URL(WB.url); proxies.push(createProxy({ prefix: '/wb', host: u.hostname, port: Number(u.port || 80), token: WB.token, name: 'the Writing workbench' })); }
// One Writing document session: its own state, working folder, event log, model threads and tool tokens (see chat/document-sessions.mjs).
const documentChat = WB ? ({ publish, history, session, user, path, dir, mintToken }) => {
  mkdirSync(`${dir}/cwd`, { recursive: true });
  let scoped = null; const engines = { 'claude-code': 'claude', codex: 'codex', opencode: 'opencode', qwen: 'qwen', agy: 'agy', 'direct-local': 'directlocal' };
  const runnerFactories = Object.fromEntries(Object.entries(engines).map(([rid, engine]) => [rid, () => { scoped ??= rr.forSession(session, Object.fromEntries(Object.values(engines).map((e) => [e, mintToken(e)]))); return scoped[rid](); }]));
  return new ChatManager({ onLimit, onRoute: (d) => audit({ at: new Date().toISOString(), tool: 'chat_route', ...d }), roles: () => rolesStore.config(), workbench, binding: { path, user }, session, publish, history, attachments, asks, persona, brief, dir, cwd: `${dir}/cwd`, allowedTools: rr.claudeTools, runnerFactories, runnerInfo: rr.info, defaultRunner: 'auto', routing: () => routing.read() });
} : null;
// One project's own conversation (core/projects/sessions.mjs): its own state, working folder, event log, model threads and tool tokens, and a
// project-state block built from git and Neon's records before every turn (core/projects/state.mjs).
const projectState = createProjectState({ registry: projects, devices, jobs: () => pipelineControl?.list() ?? [], goals, grants: { status: (id) => projectGrants?.status(id) ?? { on: false } } });
const checklists = createChecklists({ registry: projects, devices, dir: DATA, tz: TZ });
checklistKeeper = createChecklistKeeper({ lists: checklists, registry: projects, file: `${DATA}/checklist-builds.json`, log: (m) => console.log(m) });
checklistsRef = { ...checklists, renamed: checklistKeeper.renamed };
const projectChat = ({ publish, history, session, project, dir, mintToken }) => {
  mkdirSync(`${dir}/cwd`, { recursive: true });
  let scoped = null; const engines = { 'claude-code': 'claude', codex: 'codex', opencode: 'opencode', qwen: 'qwen', agy: 'agy', 'direct-local': 'directlocal' };
  const runnerFactories = Object.fromEntries(Object.entries(engines).map(([rid, engine]) => [rid, () => { scoped ??= rr.forSession(session, Object.fromEntries(Object.values(engines).map((e) => [e, mintToken(e)]))); return scoped[rid](); }]));
  return new ChatManager({ onLimit, onRoute: (d) => audit({ at: new Date().toISOString(), tool: 'chat_route', ...d }), roles: () => rolesStore.config(), project, projectState: () => projectState(project.id), checklist: () => checklists.brief(project.id), session, publish, history, attachments, asks, persona, brief, dir, cwd: `${dir}/cwd`, allowedTools: rr.claudeTools, runnerFactories, runnerInfo: rr.info, defaultRunner: 'auto', routing: () => routing.read() });
};
// the Dev previews module: your dev servers under /dev/<id>/, behind Neon's sign-in (proxy/dev-proxy.mjs)
const dev = addon('devPreviews') ? devApps(config.modules?.devPreviews, { tokenOf: (n) => tokenStore.get(n), users: [OWNER_ID] }) : { apps: [], problems: [] };
for (const p of dev.problems) console.log(`dev previews: ${p}`);
proxies.push(...createDevProxies(dev.apps));
// the Rental module: its app's address, framed in the Stage
const rentalUrl = (() => { if (!addon('rental')) return ''; try { const u = new URL(config.modules?.rental?.url); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : ''; } catch { return ''; } })();
if (addon('rental') && !rentalUrl) console.log('rental: modules.rental.url is missing or not an http(s) address');
if (addon('terminal') && DOCKER) { // ttyd runs in the workspace container (a shell next to your files, not next to Neon's secrets); its socket is in a shared volume
  proxies.push(createProxy({ prefix: '/term', socketPath: process.env.NEON_TERM_SOCKET || '/run/neon-term/term.sock', name: 'the terminal', csp: TERMINAL_CSP }));
} else if (addon('terminal') && process.env.NEON_TERMINAL !== 'off') {
  const terminal = startTerminal({ dir: `${CFG}/term`, cwd: WORKSPACE });
  proxies.push(createProxy({ prefix: '/term', socketPath: terminal.socketPath, name: 'the terminal', csp: TERMINAL_CSP }));
  process.on('exit', () => terminal.stop());
}
// The Job Board is behind Authelia's forward-auth. To tell whether the browser's Authelia session still lets it through, ask Authelia the same
// question Traefik asks, with the browser's own Authelia cookie (it is set for the parent domain, so it reaches Neon too). Nothing is stored.
const AUTHZ = process.env.NEON_OIDC_INTERNAL_ISSUER ? `${process.env.NEON_OIDC_INTERNAL_ISSUER.replace(/\/$/, '')}/api/authz/forward-auth` : null;
const autheliaLevel = createAutheliaLevel({ issuer: process.env.NEON_OIDC_INTERNAL_ISSUER || process.env.NEON_OIDC_ISSUER });
const ssoCheck = async (req, app) => {
  // Money Matters is not behind forward-auth: it signs people in itself, through Authelia, whose client for it needs the second factor (see core/auth/authelia-level.mjs).
  if (app === 'money') return addon('moneyMatters') ? autheliaLevel.covers(req.headers.cookie, 2) : null;
  const host = app === 'board' && process.env.NEON_BOARD_URL ? new URL(process.env.NEON_BOARD_URL).host : null;
  if (!AUTHZ || !host) return null;
  const m = /(?:^|;\s*)authelia_session=([^;]+)/.exec(req.headers.cookie || ''); if (!m) return false;
  const r = await fetch(AUTHZ, { redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { 'x-forwarded-method': 'GET', 'x-forwarded-proto': 'https', 'x-forwarded-host': host, 'x-forwarded-uri': '/', cookie: `authelia_session=${m[1]}` } });
  return r.status === 200;
};
// Does Money Matters answer at all? The Money tab keeps its bar out of sight unless something is wrong; this is one of the things that can be.
const moneyUp = addon('moneyMatters') && MM_URL ? async () => (await fetch(`${MM_URL.replace(/\/$/, '')}/api/v1/auth/get-session`, { redirect: 'manual', signal: AbortSignal.timeout(5000) })).status < 500 : null;
const dismissals = createDismissals({ file: `${DATA}/home-dismissed.json` });
// Home is built from many sources. When a build takes long, say which ones did (docker logs shows it), so a slow Home can be traced to its source.
const logSlowHome = (ms, total) => { if (total > 2500) console.log(`home: built in ${total} ms; slowest: ${Object.entries(ms).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${v} ms`).join(', ')}`); };
// Approval cards also go to the phone, when it is paired (core/chat/phone-approvals.mjs): best effort, never holds up a card.
const phoneApprovals = phoneTok ? createPhoneApprovals({ asks, log: (m) => console.log(m), call: (name, args) => phoneCall(name, args, 10000) }) : null;
srv = createSessionServer({ onPublish: phoneApprovals, phonePair, phoneStatus, phoneNotify, memory, instructions, jobs: scheduler, audit, maintenance, cadFiles: createCadFiles({ devices, cad: addon('cad') ? config.modules?.cad : null }), dir: DATA, tokens, attachments, autoReview, engineControl, addonControl, apkStore, pcInstallerStore, moneyMattersSignin, googleSignin, emailAccounts, moduleSetup, engineRoles: { store: rolesStore, brokerUp }, elevation, adminCode,
  gatewayRules: { store: gatewayRulesStore, logic: () => describeLogic(), tools: () => describeTools(gateway.describeTools()) }, persona: { store: personaStore },
  tokenVault: { store: tokenStore, wanted: () => {
    const wanted = credentials.storeWants();
    const add = (name, uses) => { wanted[name] = [...new Set([...(wanted[name] ?? []), ...uses])]; };
    if (addon('homeAssistant')) add('homeassistant', ['Home Assistant add-on']);
    if (addon('nextcloud')) add('nextcloud', ['Nextcloud add-on']);
    if (addon('connections')) for (const [name, uses] of Object.entries(connectionTokenWants(config.modules?.connections))) add(name, uses);
    return wanted;
  } },
  dismissals, home: () => buildHome({ sources, dismissed: dismissals, onTimings: logSlowHome }), plans: createPlansBoard({ store: goals, board: upstreams.board?.tools.length ? (name, args) => boardMcp(name, args, 20000) : null, audit }), homeWarmMs: 60000, oidc, chat, documentChat, proxies, stageBrowser: browser, actions, asks, gateway, nodes: hub, pairing, ssoCheck, moneyUp, uiConfig: { boardUrl: upstreams.board?.tools.length ? (process.env.NEON_BOARD_URL || '') : '', writing: !!WB, grading: !!WB && addon('grading'), moneyMattersUrl: addon('moneyMatters') ? MM_URL : '',
    cad: addon('cad') && !!config.modules?.cad?.device, rentalUrl, devApps: dev.apps.map(({ id, label }) => ({ id, label })) }, webDir: new URL('../web/', import.meta.url).pathname, mockupsDir: `${WORKSPACE}/mockups`, mediaDir: `${DATA}/mockup-media`, projects, projectChat, projectRouting, projectState, boardCard, projectGrants, checklists, checklistKeeper, buildDevice: projectsDevice, pipeline: { ...pipelineRunner.mcp, control: pipelineControl, store: pipelineStore, quota: pipelineQuota, engineDown: async () => ({ ...(await pipelineQuota.downMap(pipelineStore.get().config.quota)), ...Object.fromEntries(rr.info.filter((r) => !r.ok).map((r) => [({ 'claude-code': 'claude', 'direct-local': 'local' })[r.id] ?? r.id, r.reason])) }), intake: pipelineIntake, decider: pipelineDecider, intakeModeFile: `${CFG}/pipeline-intake.json`,
    // Settings > Intake: real messages labelled by the owner, to check the decider before it routes anything (core/pipeline/intake-labels.mjs).
    intakeLabels: createIntakeLabels({ chatLog: `${DATA}/main.jsonl`, file: `${DATA}/pipeline/intake-labels.json`, decide: pipelineDecider ? (text, o) => pipelineDecider.decide(text, o) : pipelineIntake ? (text, o) => pipelineIntake.decide(text, o) : null, log: (m) => console.log(m) }),
    // The brainstorm lane (core/pipeline/brainstorm.mjs): engines on pipeline keys, the local model for Strata turns, the decider for "build it" and
    // named models, and memq for /save.
    brainstorm: { forRun: rr.forRun, allowedTools: rr.claudeTools, llm: () => lm, decide: pipelineIntake ? (text) => pipelineIntake.decide(text) : null, propose: taskCtx.propose, dir: `${DATA}/pipeline` } } });
const handler = srv.listeners('request')[0], upgrade = srv.listeners('upgrade')[0]; // upgrade = WebSockets (the terminal)
// Inside the container this listens on the container's own interface; only Traefik on the compose network reaches it (no port is published).
for (const h of (process.env.NEON_HOSTS || '0.0.0.0').split(',')) createServer(handler).on('upgrade', upgrade).listen(PORT, h, () => console.log(`neon listening on ${h}:${PORT}`));
startLoopWatchdog(); // a frozen event loop is killed after 30 s so the container restarts
// Unfinished pipeline jobs pick up where they were; budgets that run out while nothing happens are checked every minute.
pipelineControl.resumeAll().then(() => { const n = pipelineControl.list().filter((j) => !['done', 'failed', 'cancelled', 'stopped'].includes(j.state)).length; if (n) console.log(`pipeline: ${n} unfinished job${n > 1 ? 's' : ''} resumed`); }).catch((e) => console.log(`pipeline: resume failed: ${e.message}`));
setInterval(() => pipelineControl.tick().catch((e) => console.log(`pipeline: tick failed: ${e.message}`)), 60000).unref();
